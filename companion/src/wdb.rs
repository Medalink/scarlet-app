//! The creature names the game client has cached (`Cache/WDB/<locale>/creaturecache.wdb`), kept beside the
//! exports so a creature the addon never named still shows its real name, also after the client's cache is cleared.

use sha2::{Digest, Sha256};
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const FILE: &str = "wdb-creatures.json";
const MAGIC: &[u8; 4] = b"BOMW";
const HEADER: usize = 24;
const RECORD_VERSION: u32 = 4;
const STRINGS: usize = 15;
const MAX_NAME: usize = 128;
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;

pub(crate) fn le32(bytes: &[u8], at: usize) -> Option<u32> {
    let end = at.checked_add(4)?;
    Some(u32::from_le_bytes(bytes.get(at..end)?.try_into().ok()?))
}

pub(crate) fn valid_name(raw: &str) -> Option<&str> {
    let name = raw.trim();
    (!name.is_empty() && name.len() <= MAX_NAME && !name.chars().any(char::is_control))
        .then_some(name)
}

fn creature_name(payload: &[u8]) -> Option<&str> {
    let size = u16::from_le_bytes([*payload.get(4)?, *payload.get(5)?]) & 0x07ff;
    let size = usize::from(size);
    let end = STRINGS.checked_add(size)?;
    if size < 2 || *payload.get(end - 1)? != 0 {
        return None;
    }
    valid_name(std::str::from_utf8(payload.get(STRINGS..end - 1)?).ok()?)
}

/// The creature id and name of every record of one `creaturecache.wdb`. A file of another format or record version
/// gives nothing.
pub fn parse_creature_cache(bytes: &[u8]) -> BTreeMap<u32, String> {
    let mut found = BTreeMap::new();
    if bytes.get(..4) != Some(MAGIC.as_slice()) || le32(bytes, 16) != Some(RECORD_VERSION) {
        return found;
    }
    let mut at = HEADER;
    while let (Some(id), Some(len)) = (le32(bytes, at), le32(bytes, at + 4)) {
        if id == 0 && len == 0 {
            break;
        }
        let Some(start) = at.checked_add(8) else {
            break;
        };
        let Some(end) = usize::try_from(len)
            .ok()
            .and_then(|len| start.checked_add(len))
        else {
            break;
        };
        let Some(payload) = bytes.get(start..end) else {
            break;
        };
        if id > 0
            && payload.len() >= 16
            && let Some(name) = creature_name(payload)
        {
            found.insert(id, name.to_string());
        }
        at = end;
    }
    found
}

fn cache_files(wows: &[PathBuf]) -> Vec<PathBuf> {
    let mut entries: Vec<(bool, PathBuf)> = wows
        .iter()
        .flat_map(|wow| {
            let wdb = crate::gamedir::game_dir(wow).join("Cache").join("WDB");
            crate::gamedir::sorted_dirs(&wdb)
                .into_iter()
                .filter_map(|p| {
                    let en = p
                        .file_name()
                        .is_some_and(|n| n.eq_ignore_ascii_case("enUS"));
                    let file = p.join("creaturecache.wdb");
                    file.is_file().then_some((en, file))
                })
        })
        .collect();
    entries.sort();
    entries.into_iter().map(|(_, file)| file).collect()
}

/// The creature names of every client under the World of Warcraft folders; the `enUS` file wins where two disagree.
pub fn read_creatures(wows: &[PathBuf]) -> BTreeMap<u32, String> {
    let mut all = BTreeMap::new();
    for file in cache_files(wows) {
        if std::fs::metadata(&file).is_ok_and(|m| m.len() <= MAX_CACHE_BYTES)
            && let Ok(bytes) = std::fs::read(&file)
        {
            all.extend(parse_creature_cache(&bytes));
        }
    }
    all
}

/// The names kept under `out`; none when the file is missing or unreadable.
pub fn load_cache(out: &Path) -> BTreeMap<u32, String> {
    std::fs::read_to_string(out.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<BTreeMap<String, String>>(&text).ok())
        .map(|map| {
            map.into_iter()
                .filter_map(|(id, name)| Some((id.parse().ok()?, valid_name(&name)?.to_string())))
                .collect()
        })
        .unwrap_or_default()
}

/// Short hex digest of the kept creature cache, or none when the cache is empty.
pub fn cache_hash(out: &Path) -> Option<String> {
    let map = load_cache(out);
    if map.is_empty() {
        return None;
    }
    let mut h = Sha256::new();
    for (id, name) in &map {
        h.update(id.to_le_bytes());
        h.update(name.as_bytes());
        h.update([0]);
    }
    let sum = h.finalize();
    Some(
        sum[..6]
            .iter()
            .fold(String::with_capacity(12), |mut acc, b| {
                use std::fmt::Write;
                let _ = write!(acc, "{b:02x}");
                acc
            }),
    )
}

/// Keeps `map` under `out` beside what is kept already. Returns true only when the file changed and wrote cleanly.
pub fn save_cache(out: &Path, map: &BTreeMap<u32, String>) -> bool {
    let kept = load_cache(out);
    let mut merged = kept.clone();
    merged.extend(
        map.iter()
            .filter_map(|(id, name)| Some((*id, valid_name(name)?.to_string()))),
    );
    if merged == kept {
        return false;
    }
    let text: BTreeMap<String, &String> =
        merged.iter().map(|(id, n)| (id.to_string(), n)).collect();
    let Ok(json) = serde_json::to_string(&text) else {
        return false;
    };
    std::fs::create_dir_all(out).is_ok()
        && crate::export::write_atomic(&out.join(FILE), &json).is_ok()
}

/// The client's creature names merged into the kept ones; true when the kept ones changed.
pub fn refresh(wows: &[PathBuf], out: &Path) -> bool {
    let seen = read_creatures(wows);
    if seen.is_empty() {
        return false;
    }
    save_cache(out, &seen)
}

/// The kept creature names keyed as `events::name_key('n', id)`, to fill the names the lines do not give.
pub fn fallback(out: &Path) -> HashMap<String, String> {
    load_cache(out)
        .into_iter()
        .map(|(id, name)| (crate::events::name_key('n', &id.to_string()), name))
        .collect()
}

/// `names` with every creature of `fallback` it lacks.
pub fn fill(names: &mut HashMap<String, String>, fallback: &HashMap<String, String>) {
    for (key, name) in fallback {
        names.entry(key.clone()).or_insert_with(|| name.clone());
    }
}
