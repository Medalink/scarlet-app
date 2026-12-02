//! Reading .scl payload files: zstd text with a one-line header, then one
//! event per line (`<epoch ms>\t<code>\t<fields...>`), the inverse of
//! export's payload writer.

use crate::events;
use std::collections::HashMap;
use std::fs;
use std::hash::{BuildHasherDefault, Hasher};
use std::io::Read;
use std::path::Path;

/// A fast 64-bit hasher for line identity, mixing eight bytes at a time.
pub struct LineHasher(u64);

const MIX: u64 = 0x9E37_79B9_7F4A_7C15;

impl Default for LineHasher {
    fn default() -> Self {
        Self(0xA076_1D64_78BD_642F)
    }
}

impl LineHasher {
    fn add(&mut self, word: u64) {
        let p = u128::from(self.0 ^ word) * u128::from(MIX);
        self.0 = (p as u64) ^ ((p >> 64) as u64);
    }
}

impl Hasher for LineHasher {
    fn write(&mut self, bytes: &[u8]) {
        let (words, tail) = bytes.as_chunks::<8>();
        for w in words {
            self.add(u64::from_le_bytes(*w));
        }
        if !tail.is_empty() {
            let mut last = [0u8; 8];
            last[..tail.len()].copy_from_slice(tail);
            self.add(u64::from_le_bytes(last) ^ ((tail.len() as u64) << 56));
        }
    }

    fn write_u8(&mut self, i: u8) {
        self.add(u64::from(i));
    }

    fn write_u64(&mut self, i: u64) {
        self.add(i);
    }

    fn write_i64(&mut self, i: i64) {
        self.add(i as u64);
    }

    fn write_usize(&mut self, i: usize) {
        self.add(i as u64);
    }

    fn finish(&self) -> u64 {
        let mut z = self.0;
        z ^= z >> 32;
        z = z.wrapping_mul(0xD6E8_FEB8_6659_FD93);
        z ^= z >> 32;
        z = z.wrapping_mul(0xD6E8_FEB8_6659_FD93);
        z ^ (z >> 32)
    }
}

/// Passes through keys that are already well mixed hashes.
#[derive(Default)]
pub struct KeyHasher(u64);

impl Hasher for KeyHasher {
    fn write(&mut self, bytes: &[u8]) {
        for b in bytes {
            self.0 = (self.0 << 8) | u64::from(*b);
        }
    }

    fn write_u64(&mut self, i: u64) {
        self.0 = i;
    }

    fn finish(&self) -> u64 {
        self.0
    }
}

pub type HashedKeys<V> = HashMap<u64, V, BuildHasherDefault<KeyHasher>>;

/// The identity of one line: the same for two lines whose fields join to the same tab separated text.
pub fn line_hash(ms: i64, code: &str, fields: &[String]) -> u64 {
    let mut h = LineHasher::default();
    h.write_i64(ms);
    h.write(code.as_bytes());
    h.write_u8(0xff);
    for (i, f) in fields.iter().enumerate() {
        if i > 0 {
            h.write_u8(b'\t');
        }
        h.write(f.as_bytes());
    }
    h.write_u8(0xff);
    h.finish()
}

/// One event as stored in a payload. `ms` is epoch milliseconds.
pub struct Event {
    pub ms: i64,
    pub code: String,
    pub fields: Vec<String>,
}

pub struct Payload {
    pub character: String,
    pub events: Vec<Event>,
}

/// Decode one .scl file. The header is `scarlet\t1\t<Name-Surname>`.
pub fn read_payload(path: &Path) -> std::io::Result<Payload> {
    let raw = fs::read(path)?;
    let mut decoder = zstd::stream::Decoder::new(&raw[..])?;
    let mut text = String::new();
    decoder.read_to_string(&mut text)?;
    Ok(parse_payload_text(&text))
}

/// Parse decoded payload text. Lines that do not start with a decimal
/// millisecond are skipped, so a truncated tail never panics.
pub fn parse_payload_text(text: &str) -> Payload {
    let mut it = text.split('\n');
    let header = it.next().unwrap_or("");
    let mut parts = header.split('\n').next().unwrap_or("").split('\t');
    let character = parts
        .nth(2)
        .unwrap_or("")
        .trim_end_matches('\r')
        .to_string();

    let mut events = Vec::with_capacity(text.len() / 48);
    for line in it {
        let line = line.trim_end_matches('\r');
        if line.is_empty() {
            continue;
        }
        let mut f = line.splitn(3, '\t');
        let Ok(ms) = f.next().unwrap_or("").parse::<i64>() else {
            continue;
        };
        let code = f.next().unwrap_or("").to_string();
        let fields = match f.next() {
            Some(rest) if !rest.is_empty() => {
                let mut fields =
                    Vec::with_capacity(rest.bytes().filter(|&b| b == b'\t').count() + 1);
                fields.extend(rest.split('\t').map(str::to_string));
                fields
            }
            _ => Vec::new(),
        };
        events.push(Event { ms, code, fields });
    }
    events.shrink_to_fit();
    Payload { character, events }
}

/// The events of `payloads` in the order given, leaving out each event a payload holds again from an earlier one: an
/// export that lost its state reads the whole recording a second time and writes it as one more payload. An event that
/// repeats inside one payload stays; it is only a repeat when an earlier payload held it as often.
pub fn merge(payloads: impl IntoIterator<Item = Vec<Event>>) -> Vec<Event> {
    merge_with(
        payloads,
        |e| line_hash(e.ms, &e.code, &e.fields),
        |a, b| {
            a.ms == b.ms
                && a.code == b.code
                && (a.fields == b.fields || a.fields.join("\t") == b.fields.join("\t"))
        },
    )
}

/// `merge` for any line type, with `identity` hashing what makes two lines the same line and `same` confirming it
/// when two hashes match.
pub fn merge_by<T>(
    payloads: impl IntoIterator<Item = Vec<T>>,
    identity: impl Fn(&T, &mut LineHasher),
    same: impl Fn(&T, &T) -> bool,
) -> Vec<T> {
    merge_with(
        payloads,
        |e| {
            let mut h = LineHasher::default();
            identity(e, &mut h);
            h.finish()
        },
        same,
    )
}

struct Class {
    first: usize,
    held: usize,
    here: usize,
}

enum Slot {
    One(usize),
    Many(Vec<usize>),
}

fn merge_with<T>(
    payloads: impl IntoIterator<Item = Vec<T>>,
    hashed: impl Fn(&T) -> u64,
    same: impl Fn(&T, &T) -> bool,
) -> Vec<T> {
    let mut slots: HashedKeys<Slot> = HashedKeys::default();
    let mut classes: Vec<Class> = Vec::new();
    let mut touched: Vec<usize> = Vec::new();
    let mut out: Vec<T> = Vec::new();
    for events in payloads {
        for e in events {
            let key = hashed(&e);
            let found = match slots.get(&key) {
                Some(Slot::One(c)) => same(&out[classes[*c].first], &e).then_some(*c),
                Some(Slot::Many(cs)) => cs
                    .iter()
                    .copied()
                    .find(|&c| same(&out[classes[c].first], &e)),
                None => None,
            };
            let c = match found {
                Some(c) => c,
                None => {
                    let c = classes.len();
                    classes.push(Class {
                        first: out.len(),
                        held: 0,
                        here: 0,
                    });
                    match slots.entry(key) {
                        std::collections::hash_map::Entry::Vacant(v) => {
                            v.insert(Slot::One(c));
                        }
                        std::collections::hash_map::Entry::Occupied(mut o) => {
                            let slot = o.get_mut();
                            match slot {
                                Slot::One(first) => *slot = Slot::Many(vec![*first, c]),
                                Slot::Many(cs) => cs.push(c),
                            }
                        }
                    }
                    c
                }
            };
            let class = &mut classes[c];
            class.here += 1;
            if class.here == 1 {
                touched.push(c);
            }
            if class.here > class.held {
                out.push(e);
            }
        }
        for &c in &touched {
            let class = &mut classes[c];
            class.held = class.held.max(class.here);
            class.here = 0;
        }
        touched.clear();
    }
    out
}

/// Every .scl payload for one character directory (`<out>/<Name-Surname>/payloads`).
pub fn char_payloads(char_dir: &Path) -> std::io::Result<Vec<std::path::PathBuf>> {
    let mut out = Vec::new();
    let dir = char_dir.join("payloads");
    if let Ok(entries) = fs::read_dir(&dir) {
        for e in entries {
            let p = e?.path();
            if p.extension().and_then(|s| s.to_str()) == Some("scl") {
                out.push(p);
            }
        }
    }
    out.sort();
    Ok(out)
}

const DERIVED_PREFIXES: [&str; 2] = ["kp-", "fl-"];

/// True for a payload the companion derives from the combat log (`kp-<header>.scl`, `fl-<header>.scl`) and rewrites
/// whole, as opposed to one exported from the game's saved store.
pub fn is_derived(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| DERIVED_PREFIXES.iter().any(|p| n.starts_with(p)))
}

/// `<char_dir>/payloads/<prefix><header>.scl`, with anything in the header that is not a letter, digit or `-` as `_`.
pub fn derived_path(char_dir: &Path, prefix: &str, header: &str) -> std::path::PathBuf {
    let safe: String = header
        .chars()
        .map(|c| {
            if c.is_alphanumeric() || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    char_dir
        .join("payloads")
        .join(format!("{prefix}{safe}.scl"))
}

/// Compresses `text` to `path` through a `.tmp` file and a rename, unless the file already decompresses to that
/// text, which costs no compression. Returns true when it wrote.
pub fn write_derived(path: &Path, text: &str, level: i32) -> std::io::Result<bool> {
    let held = fs::read(path)
        .ok()
        .and_then(|b| zstd::stream::decode_all(b.as_slice()).ok());
    if held.as_deref() == Some(text.as_bytes()) {
        return Ok(false);
    }
    let bytes = zstd::stream::encode_all(text.as_bytes(), level)?;
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    fs::write(&tmp, &bytes)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;
    Ok(true)
}

/// Writes one run's payload into `dir` as `<first_q>-<last_q>.scl`. When that name holds other
/// bytes, which a store that started over makes by numbering its chunks again, the name gains
/// the run's first chunk time (`<first_q>-<last_q>-<first_t>.scl`, then `-2`, `-3`) so nothing
/// already exported is overwritten. A file holding the same bytes is left as it is.
pub fn write_payload(
    dir: &Path,
    first_q: u64,
    last_q: u64,
    first_t: i64,
    bytes: &[u8],
) -> std::io::Result<std::path::PathBuf> {
    fs::create_dir_all(dir)?;
    let base = format!("{first_q}-{last_q}");
    let names = std::iter::once(format!("{base}.scl"))
        .chain(std::iter::once(format!("{base}-{first_t}.scl")))
        .chain((2..).map(|n| format!("{base}-{first_t}-{n}.scl")));
    for name in names {
        let dest = dir.join(name);
        match fs::read(&dest) {
            Ok(held) if held == bytes || same_text(&held, bytes) => return Ok(dest),
            Ok(_) => continue,
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                let tmp = dest.with_extension("scl.tmp");
                fs::write(&tmp, bytes)?;
                fs::rename(&tmp, &dest)?;
                return Ok(dest);
            }
            Err(e) => return Err(e),
        }
    }
    unreachable!("the name list never ends")
}

fn same_text(a: &[u8], b: &[u8]) -> bool {
    let decode = |raw: &[u8]| zstd::stream::decode_all(raw).ok();
    matches!((decode(a), decode(b)), (Some(x), Some(y)) if x == y)
}

/// `Name-Surname` from the payload header, without decoding the body. Used to
/// group payloads by character before a full read.
pub fn payload_character(path: &Path) -> Option<String> {
    let raw = fs::read(path).ok()?;
    let mut decoder = zstd::stream::Decoder::new(&raw[..]).ok()?;
    let mut head = [0u8; 256];
    let n = decoder.read(&mut head).unwrap_or(0);
    let head = String::from_utf8_lossy(&head[..n]);
    head.split('\t').nth(2).map(|s| s.trim().to_string())
}

/// Names defined by an event's code, if it is a name line (N, SN, IN).
pub fn name_of(ev: &Event) -> Option<(char, String, String)> {
    let kind = events::name_kind(&ev.code)?;
    let id = ev.fields.first()?;
    let name = ev.fields.get(1)?;
    Some((kind, id.clone(), name.clone()))
}
