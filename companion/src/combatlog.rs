//! Creature deaths and where they stood, read from the game's combat log files
//! (`<game>/Logs/WoWCombatLog-*.txt`). The client hides the player's own position inside an instance, but
//! the log with advanced logging on carries every creature's position. Only creatures are read: a player's
//! position is never read, kept or written.
//!
//! Each log has a store `<out>/combatlogs/<log name>.deaths` that records how far the log was read and the
//! deaths found, so a growing log is read on from there, a log that has not changed is not opened, and the
//! deaths stay after the game's own log is deleted. A log whose `.txt` is gone but whose `.zst` copy
//! (`export::logs_all`) is kept is read from the copy once, from where the reading of the `.txt` stopped.

use crate::export::write_atomic;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Seek, SeekFrom};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// One creature that died inside an instance. `ms` is epoch milliseconds, `x` and `y` are world yards times
/// 10, rounded (x north, y west, the same as a `KP` line).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Death {
    pub ms: i64,
    pub instance: i64,
    pub npc: i64,
    pub x: i64,
    pub y: i64,
}

const DIR: &str = "combatlogs";
const STORE_EXT: &str = "deaths";
const MAGIC: &str = "scarletdeaths\t1";
const FIRST_INSTANCE_MAP: i64 = 2;
const OVERLAP_BYTES: u64 = 4 << 20;
const MAX_TRACKED: usize = 200_000;
const CONTROLLED_BY_SERVER: i64 = 0x200;
const HOSTILE_OR_NEUTRAL: i64 = 0x60;
const POSITION_AFTER_INFO_GUID: usize = 14;
const FIRST_INFO_FIELD: usize = 9;

static FAILED: Mutex<Vec<(PathBuf, u64)>> = Mutex::new(Vec::new());

struct Record {
    offset: u64,
    len: u64,
    copy_read: bool,
    deaths: Vec<Death>,
}

const COPY_READ: &str = "copy";

impl Record {
    fn parse(text: &str) -> Option<Record> {
        let mut lines = text.lines();
        if lines.next()? != MAGIC {
            return None;
        }
        let mut head = lines.next()?.split('\t');
        if head.next()? != "read" {
            return None;
        }
        let offset = head.next()?.parse().ok()?;
        let len = head.next()?.parse().ok()?;
        let copy_read = head.next() == Some(COPY_READ);
        let deaths = lines.filter_map(parse_death).collect();
        Some(Record {
            offset,
            len,
            copy_read,
            deaths,
        })
    }

    fn render(&self) -> String {
        let mut text = format!("{MAGIC}\nread\t{}\t{}", self.offset, self.len);
        if self.copy_read {
            text.push('\t');
            text.push_str(COPY_READ);
        }
        text.push('\n');
        for d in &self.deaths {
            text.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\n",
                d.ms, d.instance, d.npc, d.x, d.y
            ));
        }
        text
    }
}

fn parse_death(line: &str) -> Option<Death> {
    let mut f = line.split('\t').map(|v| v.parse::<i64>().ok());
    Some(Death {
        ms: f.next()??,
        instance: f.next()??,
        npc: f.next()??,
        x: f.next()??,
        y: f.next()??,
    })
}

enum Source {
    Log {
        name: String,
        path: PathBuf,
        len: u64,
    },
    Copy {
        name: String,
        path: PathBuf,
        len: u64,
    },
}

impl Source {
    fn parts(&self) -> (&str, &Path, u64) {
        match self {
            Source::Log { name, path, len } | Source::Copy { name, path, len } => {
                (name, path, *len)
            }
        }
    }
}

fn store_path(out: &Path, name: &str) -> PathBuf {
    out.join(DIR).join(format!("{name}.{STORE_EXT}"))
}

fn load_record(out: &Path, name: &str) -> Option<Record> {
    Record::parse(&fs::read_to_string(store_path(out, name)).ok()?)
}

fn sources(wows: &[PathBuf], out: &Path) -> Vec<Source> {
    let mut found = Vec::new();
    let mut names: HashSet<String> = HashSet::new();
    for wow in wows {
        let dir = crate::gamedir::game_dir(wow).join("Logs");
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(String::from) else {
                continue;
            };
            if !name.starts_with("WoWCombatLog")
                || path.extension().and_then(|e| e.to_str()) != Some("txt")
            {
                continue;
            }
            let len = entry.metadata().map_or(0, |m| m.len());
            if len > 0 && names.insert(name.clone()) {
                found.push(Source::Log { name, path, len });
            }
        }
    }
    for entry in fs::read_dir(out.join(DIR)).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(file) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(name) = file.strip_suffix(".zst")
            && name.starts_with("WoWCombatLog")
            && !names.contains(name)
        {
            let len = entry.metadata().map_or(0, |m| m.len());
            found.push(Source::Copy {
                name: name.to_string(),
                path,
                len,
            });
        }
    }
    found
}

fn failed_at(path: &Path, len: u64) -> bool {
    FAILED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(p, l)| p == path && *l == len)
}

fn fail(path: &Path, len: u64) {
    FAILED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push((path.to_path_buf(), len));
}

/// True when a combat log, or the `.zst` copy of one whose `.txt` is gone, has no store yet. A log that only
/// grew is read by the next export and starts none. Two stats per log. A log that could not be read, or
/// whose store could not be written, at its present length is not asked about again until it changes or
/// the program starts again.
pub fn stale(wows: &[PathBuf], out: &Path) -> bool {
    sources(wows, out).iter().any(|s| {
        let (name, path, len) = s.parts();
        !failed_at(path, len) && !store_path(out, name).is_file()
    })
}

/// Reads what is new in every combat log and keeps it in the stores. Returns true when the deaths held changed.
pub fn refresh(wows: &[PathBuf], out: &Path) -> bool {
    let mut changed = false;
    let mut made_dir = false;
    for source in sources(wows, out) {
        let (name, path, len) = source.parts();
        let copy = matches!(source, Source::Copy { .. });
        let held = load_record(out, name);
        let read_already = held
            .as_ref()
            .is_some_and(|r| if copy { r.copy_read } else { r.len == len });
        if failed_at(path, len) || read_already {
            continue;
        }
        let (mut deaths, resume) = match held {
            Some(r) if copy || r.offset <= len => (r.deaths, r.offset),
            _ => (Vec::new(), 0),
        };
        let before = deaths.len();
        let read = if copy {
            read_copy(path, resume, &mut deaths)
        } else {
            read_log(path, resume, &mut deaths)
        };
        let offset = match read {
            Ok(o) => o.max(resume),
            Err(e) => {
                crate::err!("scarlet: combat log {name}: {e}");
                fail(path, len);
                continue;
            }
        };
        if !made_dir {
            if let Err(e) = fs::create_dir_all(out.join(DIR)) {
                crate::err!("scarlet: {}: {e}", out.join(DIR).display());
                fail(path, len);
                continue;
            }
            made_dir = true;
        }
        let record = Record {
            offset,
            len,
            copy_read: copy,
            deaths,
        };
        let dest = store_path(out, name);
        if let Err(e) = write_atomic(&dest, &record.render()) {
            crate::err!("scarlet: {}: {e}", dest.display());
            fail(path, len);
            continue;
        }
        if record.deaths.len() != before {
            changed = true;
            crate::out!(
                "{name}: {} creature deaths with a place",
                record.deaths.len() - before
            );
        }
    }
    changed
}

/// Every death in every store under `<out>/combatlogs`, oldest first.
pub fn load(out: &Path) -> Vec<Death> {
    let mut all = Vec::new();
    for entry in fs::read_dir(out.join(DIR)).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(STORE_EXT) {
            continue;
        }
        if let Some(r) = fs::read_to_string(&path)
            .ok()
            .and_then(|t| Record::parse(&t))
        {
            all.extend(r.deaths);
        }
    }
    all.sort_by_key(|d| (d.ms, d.instance, d.npc, d.x, d.y));
    all.dedup();
    all
}

fn read_log(path: &Path, resume: u64, found: &mut Vec<Death>) -> std::io::Result<u64> {
    let mut file = File::open(path)?;
    let begin = resume.saturating_sub(OVERLAP_BYTES);
    file.seek(SeekFrom::Start(begin))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut start = begin;
    if begin > 0 {
        let mut skipped = Vec::new();
        start += reader.read_until(b'\n', &mut skipped)? as u64;
    }
    scan(reader, start, resume, found)
}

fn read_copy(path: &Path, resume: u64, found: &mut Vec<Death>) -> std::io::Result<u64> {
    let decoder = zstd::stream::read::Decoder::new(File::open(path)?)?;
    scan(BufReader::with_capacity(1 << 20, decoder), 0, resume, found)
}

fn scan(
    mut reader: impl BufRead,
    start: u64,
    resume: u64,
    found: &mut Vec<Death>,
) -> std::io::Result<u64> {
    let mut at = start;
    let mut buf = Vec::new();
    let mut seen: HashMap<String, (i64, i64)> = HashMap::new();
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 || buf.last() != Some(&b'\n') {
            return Ok(at);
        }
        let record = at >= resume;
        at += n as u64;
        if seen.len() > MAX_TRACKED {
            seen.clear();
        }
        note_line(
            String::from_utf8_lossy(&buf).trim_end(),
            record,
            &mut seen,
            found,
        );
    }
}

fn note_line(
    line: &str,
    record: bool,
    seen: &mut HashMap<String, (i64, i64)>,
    found: &mut Vec<Death>,
) {
    if !line.contains("Creature-") {
        return;
    }
    let Some((stamp, rest)) = line.split_once("  ") else {
        return;
    };
    let f = fields(rest);
    if f.first() == Some(&"UNIT_DIED") {
        let (Some(guid), Some(flags)) = (f.get(5), f.get(7)) else {
            return;
        };
        let place = seen.remove(*guid);
        let Some((instance, npc)) = creature(guid) else {
            return;
        };
        if let Some((x, y)) = place
            && record
            && hostile_npc(flags)
            && let Some(ms) = epoch_ms(stamp)
        {
            found.push(Death {
                ms,
                instance,
                npc,
                x,
                y,
            });
        }
        return;
    }
    let Some(info) = (FIRST_INFO_FIELD..f.len()).find(|i| f[*i].starts_with("Creature-")) else {
        return;
    };
    let (Some(x), Some(y)) = (
        f.get(info + POSITION_AFTER_INFO_GUID)
            .and_then(|v| tenths(v)),
        f.get(info + POSITION_AFTER_INFO_GUID + 1)
            .and_then(|v| tenths(v)),
    ) else {
        return;
    };
    if creature(f[info]).is_some_and(|(instance, _)| instance >= FIRST_INSTANCE_MAP) {
        match seen.get_mut(f[info]) {
            Some(at) => *at = (x, y),
            None => {
                seen.insert(f[info].to_string(), (x, y));
            }
        }
    }
}

fn fields(s: &str) -> Vec<&str> {
    let mut out = Vec::with_capacity(48);
    let (mut quoted, mut from) = (false, 0);
    for (i, b) in s.bytes().enumerate() {
        match b {
            b'"' => quoted = !quoted,
            b',' if !quoted => {
                out.push(&s[from..i]);
                from = i + 1;
            }
            _ => {}
        }
    }
    out.push(&s[from..]);
    out
}

fn creature(guid: &str) -> Option<(i64, i64)> {
    let mut p = guid.split('-');
    if p.next()? != "Creature" {
        return None;
    }
    p.next()?;
    p.next()?;
    let instance = p.next()?.parse().ok()?;
    p.next()?;
    let npc = p.next()?.parse().ok()?;
    Some((instance, npc))
}

fn hostile_npc(flags: &str) -> bool {
    i64::from_str_radix(flags.trim_start_matches("0x"), 16)
        .is_ok_and(|f| f & CONTROLLED_BY_SERVER != 0 && f & HOSTILE_OR_NEUTRAL != 0)
}

fn tenths(v: &str) -> Option<i64> {
    if v.is_empty()
        || !v
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-' || b == b'.')
    {
        return None;
    }
    let yards: f64 = v.parse().ok()?;
    (yards.is_finite() && yards.abs() < 1.0e6).then(|| (yards * 10.0).round() as i64)
}

fn epoch_ms(stamp: &str) -> Option<i64> {
    let (date, time) = stamp.split_once(' ')?;
    let mut d = date.split('/');
    let (month, day, year) = (d.next()?, d.next()?, d.next()?);
    let sign = time.find(['-', '+'])?;
    let (clock, offset) = time.split_at(sign);
    let mut c = clock.split(':');
    let (hour, minute, second) = (c.next()?, c.next()?, c.next()?);
    let (second, milli) = second.split_once('.')?;
    let local = chrono::NaiveDate::from_ymd_opt(
        year.parse().ok()?,
        month.parse().ok()?,
        day.parse().ok()?,
    )?
    .and_hms_milli_opt(
        hour.parse().ok()?,
        minute.parse().ok()?,
        second.parse().ok()?,
        milli.parse().ok()?,
    )?
    .and_utc()
    .timestamp_millis();
    let hours: f64 = offset.parse().ok()?;
    Some(local - (hours * 3_600_000.0).round() as i64)
}
