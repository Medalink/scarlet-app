//! Character renames. The addon keeps a character's player GUID in `ScarletDB.chars[name].guid` and moves the
//! table, and every chunk's `c`, to the new name when the character is renamed. This module remembers which name
//! held each GUID, and when a GUID turns up under another name it moves what this PC keeps by name.

use crate::lua::Lua;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::fs;
use std::path::Path;

pub const FILE: &str = "characters.json";
const SEEN_SENT: &str = "feats-seen-sent.json";
const PAYLOAD_DIRS: [&str; 3] = ["imports", "fishing", "counts"];

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Held {
    pub name: String,
    pub at: u64,
}

/// `<out>/characters.json`.
#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
pub struct Book {
    #[serde(default)]
    pub v: u32,
    /// Player GUID to the name that held it when last seen.
    #[serde(default)]
    pub guids: BTreeMap<String, Held>,
    /// Old name to the name it was renamed to, for every rename followed here.
    #[serde(default)]
    pub renamed: BTreeMap<String, String>,
}

/// A rename whose data was moved.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Rename {
    pub from: String,
    pub to: String,
}

/// One key of `ScarletDB.chars` that holds a GUID.
#[derive(Clone, Debug)]
pub struct Seen {
    pub name: String,
    pub guid: String,
    pub played: i64,
}

/// `Player-<digits>-<8 upper-case hex digits>`.
pub fn is_guid(s: &str) -> bool {
    let mut p = s.split('-');
    p.next() == Some("Player")
        && p.next()
            .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        && p.next().is_some_and(|h| {
            h.len() == 8 && h.bytes().all(|b| matches!(b, b'0'..=b'9' | b'A'..=b'F'))
        })
        && p.next().is_none()
}

/// The keys of `ScarletDB.chars` that hold a GUID, one for each GUID: when an older addon left two keys with the
/// same GUID, the one played most recently (its newest `ov.sess` row), then the smaller name.
pub fn seen(db: &Lua) -> Vec<Seen> {
    let mut best: BTreeMap<String, Seen> = BTreeMap::new();
    for (name, ch) in db.get("chars").and_then(Lua::items).unwrap_or_default() {
        let Some(guid) = ch.get("guid").and_then(Lua::as_str).filter(|g| is_guid(g)) else {
            continue;
        };
        let played = ch
            .get("ov")
            .and_then(|o| o.get("sess"))
            .and_then(Lua::items)
            .unwrap_or_default()
            .iter()
            .filter_map(|(_, row)| row.get("t").and_then(Lua::as_num))
            .fold(0, |m, t| m.max(t as i64));
        let cand = Seen {
            name: name.clone(),
            guid: guid.to_string(),
            played,
        };
        match best.get(guid) {
            Some(b)
                if (b.played, std::cmp::Reverse(&b.name))
                    >= (cand.played, std::cmp::Reverse(&cand.name)) => {}
            _ => {
                best.insert(guid.to_string(), cand);
            }
        }
    }
    best.into_values().collect()
}

impl Book {
    pub fn load(out: &Path) -> Book {
        fs::read_to_string(out.join(FILE))
            .ok()
            .and_then(|t| serde_json::from_str(&t).ok())
            .unwrap_or_default()
    }

    pub fn save(&self, out: &Path) -> std::io::Result<()> {
        let mut book = self.clone();
        book.v = 1;
        let mut json = serde_json::to_string_pretty(&book).map_err(std::io::Error::other)?;
        json.push('\n');
        fs::create_dir_all(out)?;
        let path = out.join(FILE);
        let tmp = path.with_extension("json.tmp");
        fs::write(&tmp, json)?;
        fs::rename(&tmp, &path)
    }

    /// The name a character is called now: `name` followed through every rename.
    pub fn resolve(&self, name: &str) -> String {
        let mut now = name;
        for _ in 0..=self.renamed.len() {
            match self.renamed.get(now) {
                Some(next) => now = next,
                None => break,
            }
        }
        now.to_string()
    }

    /// The GUID of the character called `name`: the one seen under that name most recently.
    pub fn guid_of(&self, name: &str) -> Option<&str> {
        self.guids
            .iter()
            .filter(|(_, h)| h.name == name)
            .max_by(|a, b| (a.1.at, a.0).cmp(&(b.1.at, b.0)))
            .map(|(g, _)| g.as_str())
    }

    /// Takes in the GUIDs a SavedVariables file holds. A GUID that was under another name is a rename: what this PC
    /// keeps for the old name moves to the new one (see `follow`). `at` is when the name took the GUID; the caller
    /// saves the book when it changed.
    pub fn observe(&mut self, out: &Path, seen: &[Seen], now: u64) -> Vec<Rename> {
        let mut moved = Vec::new();
        for s in seen {
            self.renamed.remove(&s.name);
            let from = match self.guids.get(&s.guid) {
                Some(h) if h.name == s.name => continue,
                Some(h) => Some(h.name.clone()),
                None => None,
            };
            if let Some(from) = from
                && let Some(here) = follow(out, &from, &s.name)
            {
                for to in self.renamed.values_mut().filter(|t| **t == from) {
                    *to = s.name.clone();
                }
                self.renamed.insert(from.clone(), s.name.clone());
                if here {
                    moved.push(Rename {
                        from,
                        to: s.name.clone(),
                    });
                }
            }
            self.guids.insert(
                s.guid.clone(),
                Held {
                    name: s.name.clone(),
                    at: now,
                },
            );
        }
        moved
    }
}

/// Moves what this PC keeps by character name from `from` to `to`. `None` when `to` already has data of its own (a
/// different character took the name): both stay as they are. `Some(false)` when `from` had nothing to move.
fn follow(out: &Path, from: &str, to: &str) -> Option<bool> {
    let (src, dst) = (out.join(from), out.join(to));
    if dst.join("payloads").is_dir() {
        return None;
    }
    let held = src.join("payloads").is_dir();
    if held {
        if dst.exists() && fs::remove_dir(&dst).is_err() {
            return None;
        }
        if fs::rename(&src, &dst).is_err() {
            return None;
        }
        for dir in PAYLOAD_DIRS {
            rename_in_headers(&dst.join(dir).join("payloads"), from, to);
        }
    }
    move_upload_state(out, from, to);
    move_seen_sent(out, from, to);
    Some(held)
}

/// Payloads that are rewritten whole on every export (imported history, fishing, counts) name the character in their
/// header line; they follow the rename. The main and addon payloads keep theirs: a part's id is a hash of its text,
/// and its text starts with the name the character had when the session was recorded.
fn rename_in_headers(dir: &Path, from: &str, to: &str) {
    let Ok(files) = fs::read_dir(dir) else { return };
    for file in files.filter_map(|f| f.ok()).map(|f| f.path()) {
        if file.extension().and_then(|e| e.to_str()) != Some("scl") {
            continue;
        }
        let Ok(raw) = fs::read(&file) else { continue };
        let Ok(bytes) = zstd::stream::decode_all(&raw[..]) else {
            continue;
        };
        let Ok(text) = String::from_utf8(bytes) else {
            continue;
        };
        let (head, rest) = text.split_once('\n').unwrap_or((&text, ""));
        let mut fields: Vec<&str> = head.split('\t').collect();
        if fields.get(2) != Some(&from) {
            continue;
        }
        fields[2] = to;
        let text = format!("{}\n{rest}", fields.join("\t"));
        if let Ok(packed) = zstd::stream::encode_all(text.as_bytes(), 19) {
            let tmp = file.with_extension("scl.tmp");
            if fs::write(&tmp, packed).is_ok() {
                let _ = fs::rename(&tmp, &file);
            }
        }
    }
}

fn move_upload_state(out: &Path, from: &str, to: &str) {
    let mut state = crate::upload::state::load(out);
    let Some(held) = state.characters.remove(from) else {
        return;
    };
    state.characters.entry(to.to_string()).or_insert(held);
    let _ = crate::upload::state::save(out, &state);
}

fn move_seen_sent(out: &Path, from: &str, to: &str) {
    let path = out.join(SEEN_SENT);
    let Some(mut sent) = fs::read_to_string(&path)
        .ok()
        .and_then(|t| serde_json::from_str::<BTreeMap<String, BTreeMap<String, u8>>>(&t).ok())
    else {
        return;
    };
    let Some(held) = sent.remove(from) else {
        return;
    };
    sent.entry(to.to_string()).or_insert(held);
    if let Ok(text) = serde_json::to_string(&sent) {
        let _ = fs::write(&path, text);
    }
}
