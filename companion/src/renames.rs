//! Character renames. The addon keeps a character's player GUID in `ScarletDB.chars[name].guid`, the names it held
//! before in `.was`, and moves the table, and every chunk's `c`, to the new name when the character is renamed. This
//! module remembers which name held each GUID, and when a GUID or a former name turns up under another name it moves
//! what this PC keeps by name. A rename never changes an exported payload's id: payload files keep the header they
//! were written with.

use crate::export::folder_name;
use crate::lua::Lua;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::Path;

pub const FILE: &str = "characters.json";
const SEEN_SENT: &str = "feats-seen-sent.json";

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
    /// Former name to the name it is shown as. Both folders stay and keep their own uploads; only what is shown and
    /// totalled folds. Separate from `renamed`, which routes exports.
    #[serde(default, skip_serializing_if = "BTreeMap::is_empty")]
    pub joined: BTreeMap<String, String>,
    /// Pairs of names the player separated, each in name order: a rename seen later never joins them again on its own.
    #[serde(default, skip_serializing_if = "BTreeSet::is_empty")]
    pub separated: BTreeSet<[String; 2]>,
    /// New name to the old name whose folder could not be moved yet: until it moves, the character keeps being
    /// recorded under the old name. Not saved; every export tries the move again.
    #[serde(skip)]
    pending: BTreeMap<String, String>,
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
    /// The names the addon says this character held before, oldest first.
    pub was: Vec<String>,
}

fn pair(a: &str, b: &str) -> [String; 2] {
    let (a, b) = (a.to_string(), b.to_string());
    if a <= b { [a, b] } else { [b, a] }
}

/// What `Book::observe` did.
#[derive(Default)]
pub struct Observed {
    pub moved: Vec<Rename>,
    pub joined: Vec<Rename>,
}

enum Followed {
    Moved,
    Nothing,
    Conflict,
    Failed,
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

/// Every key of `ScarletDB.chars`.
pub fn live(db: &Lua) -> BTreeSet<String> {
    db.get("chars")
        .and_then(Lua::items)
        .unwrap_or_default()
        .iter()
        .map(|(name, _)| name.clone())
        .collect()
}

/// Every key of `ScarletDB.chars` whose table holds a GUID.
pub fn guided(db: &Lua) -> BTreeSet<String> {
    db.get("chars")
        .and_then(Lua::items)
        .unwrap_or_default()
        .iter()
        .filter(|(_, ch)| ch.get("guid").and_then(Lua::as_str).is_some_and(is_guid))
        .map(|(name, _)| name.clone())
        .collect()
}

/// The keys of `ScarletDB.chars` that hold a GUID and can name a folder, one for each GUID: when an older addon left
/// two keys with the same GUID, the one played most recently (its newest `ov.sess` row), then the smaller name.
pub fn seen(db: &Lua) -> Vec<Seen> {
    let mut best: BTreeMap<String, Seen> = BTreeMap::new();
    for (name, ch) in db.get("chars").and_then(Lua::items).unwrap_or_default() {
        if !folder_name(name) {
            continue;
        }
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
        let was = ch
            .get("was")
            .and_then(Lua::items)
            .unwrap_or_default()
            .iter()
            .filter_map(|(_, w)| w.as_str().map(str::to_string))
            .collect();
        let cand = Seen {
            name: name.clone(),
            guid: guid.to_string(),
            played,
            was,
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

/// The character a payload file names in its header line.
pub fn header_name(file: &Path) -> Option<String> {
    let raw = fs::read(file).ok()?;
    let bytes = zstd::stream::decode_all(&raw[..]).ok()?;
    let head = bytes.split(|b| *b == b'\n').next()?;
    let head = std::str::from_utf8(head).ok()?;
    head.split('\t').nth(2).map(str::to_string)
}

/// The name a payload that is rewritten whole keeps in its header: the one the file already has, so a rename leaves
/// its part ids as they were; `name` for a file that is not there yet.
pub fn kept_name(file: &Path, name: &str) -> String {
    header_name(file).unwrap_or_else(|| name.to_string())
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

    /// The folder a character is recorded under: `name` followed through every rename, and back to the old name
    /// while its folder has not moved.
    pub fn resolve(&self, name: &str) -> String {
        let mut now = name;
        for _ in 0..=self.renamed.len() {
            match self.renamed.get(now) {
                Some(next) => now = next,
                None => break,
            }
        }
        self.pending
            .get(now)
            .map_or(now, String::as_str)
            .to_string()
    }

    /// The GUID of the character called `name`: the one seen under that name most recently.
    pub fn guid_of(&self, name: &str) -> Option<&str> {
        self.guids
            .iter()
            .filter(|(_, h)| h.name == name)
            .max_by(|a, b| (a.1.at, a.0).cmp(&(b.1.at, b.0)))
            .map(|(g, _)| g.as_str())
    }

    /// The name a character is shown as: `name` followed through every join.
    pub fn resolve_joined(&self, name: &str) -> String {
        let mut now = name;
        for _ in 0..=self.joined.len() {
            match self.joined.get(now) {
                Some(next) => now = next,
                None => break,
            }
        }
        now.to_string()
    }

    /// Shows `former` as `current`. `current` may itself be joined: the join lands on the name it is shown as. A
    /// name joined into `former` follows it. Returns the name `former` is shown as.
    pub fn join(&mut self, out: &Path, former: &str, current: &str) -> Result<String, String> {
        for name in [former, current] {
            if !folder_name(name) || !out.join(name).join("payloads").is_dir() {
                return Err(format!("{name} has no folder here"));
            }
        }
        let shown = self.resolve_joined(current);
        if shown == former {
            return Err(if current == former {
                format!("{former} cannot be joined to itself")
            } else {
                format!("{current} is already shown as {former}")
            });
        }
        if let Some(own) = self.guid_of(former)
            && [current, shown.as_str()]
                .iter()
                .any(|n| self.guid_of(n).is_some_and(|g| g != own))
        {
            return Err(format!(
                "{former} and {shown} are two characters: each has a GUID of its own"
            ));
        }
        self.separated.remove(&pair(former, current));
        self.separated.remove(&pair(former, &shown));
        for to in self.joined.values_mut().filter(|t| **t == former) {
            *to = shown.clone();
        }
        self.joined.insert(former.to_string(), shown.clone());
        Ok(shown)
    }

    /// Shows `former` as its own character again.
    pub fn separate(&mut self, former: &str) -> Result<(), String> {
        let shown = self
            .joined
            .remove(former)
            .ok_or_else(|| format!("{former} is not joined"))?;
        self.separated.insert(pair(former, &shown));
        Ok(())
    }

    /// Takes in the GUIDs and former names a SavedVariables file holds. A GUID that was under another name, or a name
    /// in `was` that this PC kept data for, is a rename: what this PC keeps for the old name moves to the new one
    /// (see `follow`). A name that is a live key of `chars` is another character and stays. The GUID is recorded
    /// under the new name only once everything moved, so a move that failed is tried again by the next export; until
    /// then the character keeps being recorded under the old name. When the new name already holds data of its own,
    /// or the old name is still a key of `chars` that holds no GUID, the old name is joined to the new one instead
    /// and the GUID settles, unless the player separated the two names or they are already shown as one. A former name
    /// known only from `was` that the book saw holding another GUID is another character and is left alone. A name seen
    /// holding a GUID is never the one folded away: joined to a name of the same GUID, the join turns round; joined to a
    /// name of another GUID, it is dropped. `at` is when the name took the GUID; the caller saves the book when it
    /// changed.
    pub fn observe(
        &mut self,
        out: &Path,
        seen: &[Seen],
        live: &BTreeSet<String>,
        guided: &BTreeSet<String>,
        now: u64,
    ) -> Observed {
        let mut done = Observed::default();
        for s in seen {
            self.renamed.remove(&s.name);
            self.pending.remove(&s.name);
            if let Some(to) = self.joined.get(&s.name) {
                let shown = self.resolve_joined(to);
                match self.guid_of(&shown) {
                    Some(g) if g == s.guid => {
                        self.joined.remove(&s.name);
                        for to in self.joined.values_mut().filter(|t| **t == shown) {
                            *to = s.name.clone();
                        }
                        self.joined.insert(shown, s.name.clone());
                    }
                    Some(_) => {
                        self.joined.remove(&s.name);
                    }
                    None => {}
                }
            }
            let mut former: Vec<(String, bool)> = Vec::new();
            if let Some(h) = self.guids.get(&s.guid)
                && h.name != s.name
            {
                former.push((h.name.clone(), true));
            }
            for was in s.was.iter().rev() {
                if !former.iter().any(|(f, _)| f == was) {
                    former.push((was.clone(), false));
                }
            }
            let mut settled = true;
            for (from, by_guid) in former {
                if from == s.name
                    || self.resolve(&from) == s.name
                    || self.resolve_joined(&from) == self.resolve_joined(&s.name)
                    || (!by_guid && self.guid_of(&from).is_some_and(|g| g != s.guid))
                {
                    continue;
                }
                if live.contains(&from) {
                    if by_guid
                        && !self.separated.contains(&pair(&from, &s.name))
                        && !guided.contains(&from)
                        && out.join(&from).join("payloads").is_dir()
                    {
                        self.joined.insert(from.clone(), s.name.clone());
                        done.joined.push(Rename {
                            from,
                            to: s.name.clone(),
                        });
                    }
                    continue;
                }
                let followed = follow(out, &from, &s.name);
                match followed {
                    Followed::Moved | Followed::Nothing => {
                        for to in self.renamed.values_mut().filter(|t| **t == from) {
                            *to = s.name.clone();
                        }
                        for to in self.joined.values_mut().filter(|t| **t == from) {
                            *to = s.name.clone();
                        }
                        self.joined.remove(&from);
                        self.renamed.insert(from.clone(), s.name.clone());
                        if matches!(followed, Followed::Moved) {
                            done.moved.push(Rename {
                                from,
                                to: s.name.clone(),
                            });
                        }
                    }
                    Followed::Conflict => {
                        if !self.separated.contains(&pair(&from, &s.name)) {
                            self.joined.insert(from.clone(), s.name.clone());
                            done.joined.push(Rename {
                                from,
                                to: s.name.clone(),
                            });
                        }
                    }
                    Followed::Failed => {
                        settled = false;
                        self.pending.insert(s.name.clone(), from);
                    }
                }
            }
            if settled && self.guids.get(&s.guid).is_none_or(|h| h.name != s.name) {
                self.guids.insert(
                    s.guid.clone(),
                    Held {
                        name: s.name.clone(),
                        at: now,
                    },
                );
            }
        }
        self.joined.retain(|from, to| from != to);
        done
    }
}

/// Shows `former` as `current` and saves the book, with exports held off. Returns the name `former` is shown as.
pub fn join_names(out: &Path, former: &str, current: &str) -> Result<String, String> {
    let _exclusive = crate::export::hold_exports();
    let mut book = Book::load(out);
    let shown = book.join(out, former, current)?;
    book.save(out).map_err(|e| format!("{FILE}: {e}"))?;
    Ok(shown)
}

/// Shows `former` as its own character again and saves the book, with exports held off.
pub fn separate_name(out: &Path, former: &str) -> Result<(), String> {
    let _exclusive = crate::export::hold_exports();
    let mut book = Book::load(out);
    book.separate(former)?;
    book.save(out).map_err(|e| format!("{FILE}: {e}"))
}

fn follow(out: &Path, from: &str, to: &str) -> Followed {
    let (src, dst) = (out.join(from), out.join(to));
    let held = src.join("payloads").is_dir();
    if held {
        if dst.join("payloads").is_dir() {
            return Followed::Conflict;
        }
        if dst.exists() && fs::remove_dir(&dst).is_err() {
            return Followed::Failed;
        }
        if fs::rename(&src, &dst).is_err() {
            return Followed::Failed;
        }
    }
    move_upload_state(out, from, to);
    move_seen_sent(out, from, to);
    if held {
        Followed::Moved
    } else {
        Followed::Nothing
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
