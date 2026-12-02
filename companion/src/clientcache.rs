//! What the game client has cached beyond creature names: object names (`gameobjectcache.wdb`), what kind of creature
//! each cached creature is, and the spell and item names of the client's hotfix cache (`Cache/ADB/<locale>/DBCache.bin`).
//! They are kept beside the exports and sent as ordinary `ON`, `SN`, `IN` and `NS` lines for the ids a session names.

use crate::wdb::{le32, valid_name};
use std::collections::BTreeMap;
use std::path::{Path, PathBuf};

const FILE: &str = "client-cache.json";
const KINDS_WITH_WHOLE_FAMILY_IDS: &str = "kinds";
const MAX_CACHE_BYTES: u64 = 64 * 1024 * 1024;
const WDB_HEADER: usize = 24;
const OBJECT_MAGIC: &[u8; 4] = b"BOGW";
const OBJECT_RECORD_VERSION: u32 = 4;
const CREATURE_MAGIC: &[u8; 4] = b"BOMW";
const CREATURE_RECORD_VERSION: u32 = 4;
const CREATURE_STRINGS: usize = 15;
const ADB_MAGIC: &[u8; 4] = b"XFTH";
const ADB_VERSION: u32 = 9;
const ADB_HEADER: usize = 44;
const ADB_ENTRY: usize = 32;
const ADB_VALID: u8 = 1;
const SPELL_NAME_TABLE: u32 = 0x46c6_6698;
const ITEM_NAME_TABLE: u32 = 0x198e_28b5;

const TYPES: [(u8, &str); 12] = [
    (1, "Beast"),
    (2, "Dragonkin"),
    (3, "Demon"),
    (4, "Elemental"),
    (5, "Giant"),
    (6, "Undead"),
    (7, "Humanoid"),
    (8, "Critter"),
    (9, "Mechanical"),
    (10, "Not specified"),
    (11, "Totem"),
    (12, "Non-combat Pet"),
];

const VERIFIED_FAMILIES: [(u32, &str); 22] = [
    (1, "Wolf"),
    (2, "Cat"),
    (3, "Spider"),
    (4, "Bear"),
    (5, "Boar"),
    (6, "Crocolisk"),
    (7, "Carrion Bird"),
    (8, "Crab"),
    (9, "Gorilla"),
    (11, "Raptor"),
    (12, "Tallstrider"),
    (15, "Felhunter"),
    (16, "Voidwalker"),
    (17, "Succubus"),
    (20, "Scorpid"),
    (21, "Turtle"),
    (23, "Imp"),
    (24, "Bat"),
    (25, "Hyena"),
    (26, "Bird of Prey"),
    (27, "Wind Serpent"),
    (302, "Incubus"),
];

const RANKS: [&str; 5] = ["normal", "elite", "rareelite", "worldboss", "rare"];

/// What the client's creature cache says one creature is: type id, family id and rank, as stored.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Kind {
    pub creature_type: u8,
    pub family: u32,
    pub rank: u8,
}

impl Kind {
    /// The fields of an `NS` line after the npcID that this cache can fill, each led by its tab: level (empty),
    /// classification, creatureType, typeID, family, familyID.
    pub fn ns_fields(self) -> Option<String> {
        let kind = TYPES.iter().find(|(id, _)| *id == self.creature_type);
        let family = VERIFIED_FAMILIES.iter().find(|(id, _)| *id == self.family);
        let rank = RANKS.get(usize::from(self.rank)).copied();
        if kind.is_none() && family.is_none() && rank.is_none() {
            return None;
        }
        Some(format!(
            "\t\t{}\t{}\t{}\t{}\t{}",
            rank.unwrap_or_default(),
            kind.map_or("", |(_, name)| name),
            kind.map_or(String::new(), |(id, _)| id.to_string()),
            family.map_or("", |(_, name)| name),
            family.map_or(String::new(), |(id, _)| id.to_string()),
        ))
    }
}

/// Everything kept from the client's caches.
#[derive(Default, Clone, PartialEq, Eq, Debug)]
pub struct Cached {
    pub objects: BTreeMap<u32, String>,
    pub spells: BTreeMap<u32, String>,
    pub items: BTreeMap<u32, String>,
    pub creatures: BTreeMap<u32, Kind>,
}

impl Cached {
    pub fn is_empty(&self) -> bool {
        self.objects.is_empty()
            && self.spells.is_empty()
            && self.items.is_empty()
            && self.creatures.is_empty()
    }

    fn merge(&mut self, other: Cached) {
        self.objects.extend(other.objects);
        self.spells.extend(other.spells);
        self.items.extend(other.items);
        self.creatures.extend(other.creatures);
    }
}

fn cstr(bytes: &[u8], at: usize) -> Option<&str> {
    let tail = bytes.get(at..)?;
    let end = tail.iter().position(|b| *b == 0)?;
    valid_name(std::str::from_utf8(&tail[..end]).ok()?)
}

fn wdb_records(bytes: &[u8], magic: &[u8; 4], version: u32, mut each: impl FnMut(u32, &[u8])) {
    if bytes.get(..4) != Some(magic.as_slice()) || le32(bytes, 16) != Some(version) {
        return;
    }
    let mut at = WDB_HEADER;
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
        if id > 0 {
            each(id, payload);
        }
        at = end;
    }
}

/// The object id and name of every record of one `gameobjectcache.wdb`. Another format or record version gives nothing.
pub fn parse_object_cache(bytes: &[u8]) -> BTreeMap<u32, String> {
    let mut found = BTreeMap::new();
    wdb_records(bytes, OBJECT_MAGIC, OBJECT_RECORD_VERSION, |id, payload| {
        if let Some(name) = cstr(payload, 8) {
            found.insert(id, name.to_string());
        }
    });
    found
}

/// The type id, family id and rank of every record of one `creaturecache.wdb`. Another format or record version gives
/// nothing.
pub fn parse_creature_kinds(bytes: &[u8]) -> BTreeMap<u32, Kind> {
    let mut found = BTreeMap::new();
    wdb_records(
        bytes,
        CREATURE_MAGIC,
        CREATURE_RECORD_VERSION,
        |id, payload| {
            let Some(size) = payload
                .get(4..6)
                .map(|b| usize::from(u16::from_le_bytes([b[0], b[1]]) & 0x07ff))
            else {
                return;
            };
            let Some(q) = CREATURE_STRINGS.checked_add(size) else {
                return;
            };
            if size < 2 || payload.get(q - 1) != Some(&0) {
                return;
            }
            let (Some(&creature_type), Some(family), Some(&rank)) = (
                payload.get(q + 12),
                le32(payload, q + 13),
                payload.get(q + 17),
            ) else {
                return;
            };
            if creature_type <= 12 && usize::from(rank) < RANKS.len() {
                found.insert(
                    id,
                    Kind {
                        creature_type,
                        family,
                        rank,
                    },
                );
            }
        },
    );
    found
}

/// The spell and item names of one `DBCache.bin`, from its valid entries. Another format or version gives nothing; a
/// damaged entry ends the read and keeps what came before.
pub fn parse_hotfix_cache(bytes: &[u8]) -> (BTreeMap<u32, String>, BTreeMap<u32, String>) {
    let mut spells = BTreeMap::new();
    let mut items = BTreeMap::new();
    if bytes.get(..4) != Some(ADB_MAGIC.as_slice()) || le32(bytes, 4) != Some(ADB_VERSION) {
        return (spells, items);
    }
    let mut at = ADB_HEADER;
    while at + ADB_ENTRY <= bytes.len() && bytes.get(at..at + 4) == Some(ADB_MAGIC.as_slice()) {
        let (Some(table), Some(id), Some(size)) = (
            le32(bytes, at + 16),
            le32(bytes, at + 20),
            le32(bytes, at + 24),
        ) else {
            break;
        };
        let Some(end) = usize::try_from(size)
            .ok()
            .and_then(|size| (at + ADB_ENTRY).checked_add(size))
        else {
            break;
        };
        let Some(data) = bytes.get(at + ADB_ENTRY..end) else {
            break;
        };
        if bytes[at + 28] == ADB_VALID && id > 0 && !data.is_empty() {
            let target = match table {
                SPELL_NAME_TABLE => Some(&mut spells),
                ITEM_NAME_TABLE => Some(&mut items),
                _ => None,
            };
            if let (Some(map), Some(name)) = (target, cstr(data, 0)) {
                map.insert(id, name.to_string());
            }
        }
        at = end;
    }
    (spells, items)
}

fn locale_files(wows: &[PathBuf], area: &str, file: &str) -> Vec<PathBuf> {
    let mut entries: Vec<(bool, PathBuf)> = wows
        .iter()
        .flat_map(|wow| {
            let dir = crate::gamedir::game_dir(wow).join("Cache").join(area);
            crate::gamedir::sorted_dirs(&dir)
                .into_iter()
                .filter_map(|p| {
                    let en = p
                        .file_name()
                        .is_some_and(|n| n.eq_ignore_ascii_case("enUS"));
                    let file = p.join(file);
                    file.is_file().then_some((en, file))
                })
        })
        .collect();
    entries.sort();
    entries.into_iter().map(|(_, file)| file).collect()
}

fn read_capped(file: &Path) -> Option<Vec<u8>> {
    std::fs::metadata(file)
        .ok()
        .filter(|m| m.len() <= MAX_CACHE_BYTES)?;
    std::fs::read(file).ok()
}

/// What every client under the World of Warcraft folders has cached; the `enUS` file wins where two disagree.
pub fn read_clients(wows: &[PathBuf]) -> Cached {
    let mut all = Cached::default();
    for file in locale_files(wows, "WDB", "gameobjectcache.wdb") {
        if let Some(bytes) = read_capped(&file) {
            all.objects.extend(parse_object_cache(&bytes));
        }
    }
    for file in locale_files(wows, "WDB", "creaturecache.wdb") {
        if let Some(bytes) = read_capped(&file) {
            all.creatures.extend(parse_creature_kinds(&bytes));
        }
    }
    for file in locale_files(wows, "ADB", "DBCache.bin") {
        if let Some(bytes) = read_capped(&file) {
            let (spells, items) = parse_hotfix_cache(&bytes);
            all.spells.extend(spells);
            all.items.extend(items);
        }
    }
    all
}

fn names_from(value: &serde_json::Value, key: &str) -> BTreeMap<u32, String> {
    value
        .get(key)
        .and_then(serde_json::Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(id, name)| {
                    Some((id.parse().ok()?, valid_name(name.as_str()?)?.to_string()))
                })
                .collect()
        })
        .unwrap_or_default()
}

/// What is kept under `out`; nothing when the file is missing or unreadable.
pub fn load(out: &Path) -> Cached {
    let Some(value) = std::fs::read_to_string(out.join(FILE))
        .ok()
        .and_then(|text| serde_json::from_str::<serde_json::Value>(&text).ok())
    else {
        return Cached::default();
    };
    let creatures = value
        .get(KINDS_WITH_WHOLE_FAMILY_IDS)
        .and_then(serde_json::Value::as_object)
        .map(|map| {
            map.iter()
                .filter_map(|(id, v)| {
                    let v = v.as_array()?;
                    let number = |i: usize| v.get(i)?.as_u64();
                    Some((
                        id.parse().ok()?,
                        Kind {
                            creature_type: u8::try_from(number(0)?).ok()?,
                            family: u32::try_from(number(1)?).ok()?,
                            rank: u8::try_from(number(2)?).ok()?,
                        },
                    ))
                })
                .collect()
        })
        .unwrap_or_default();
    Cached {
        objects: names_from(&value, "objects"),
        spells: names_from(&value, "spells"),
        items: names_from(&value, "items"),
        creatures,
    }
}

fn save(out: &Path, cached: &Cached) -> bool {
    let names = |map: &BTreeMap<u32, String>| -> BTreeMap<String, String> {
        map.iter()
            .map(|(id, n)| (id.to_string(), n.clone()))
            .collect()
    };
    let creatures: BTreeMap<String, (u8, u32, u8)> = cached
        .creatures
        .iter()
        .map(|(id, k)| (id.to_string(), (k.creature_type, k.family, k.rank)))
        .collect();
    let json = serde_json::json!({
        "objects": names(&cached.objects),
        "spells": names(&cached.spells),
        "items": names(&cached.items),
        KINDS_WITH_WHOLE_FAMILY_IDS: creatures,
    });
    std::fs::create_dir_all(out).is_ok()
        && crate::export::write_atomic(&out.join(FILE), &json.to_string()).is_ok()
}

/// The clients' caches merged into the kept ones; true when the kept ones changed and wrote cleanly.
pub fn refresh(wows: &[PathBuf], out: &Path) -> bool {
    let seen = read_clients(wows);
    if seen.is_empty() {
        return false;
    }
    let kept = load(out);
    let mut merged = kept.clone();
    merged.merge(seen);
    merged != kept && save(out, &merged)
}
