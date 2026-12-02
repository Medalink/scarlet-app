//! The combat log's fights as lines of a character's own history.
//!
//! The fights the log reader finished (`combatlog::load_fights`) each belong to the character that logged them. For
//! one character folder they are kept in one derived payload per payload header, `payloads/fl-<header>.scl`: every
//! fight goes into the session of that header whose `S` to `ES` span holds its start, is numbered in the session
//! from 1, and takes the `classFile` of its players from the session's `DP` and `DX` lines. The payload is rebuilt
//! whole from the fights and the character's own lines and rewritten only when its bytes change. The archived
//! payloads are never rewritten.

use crate::archive::{self, Event};
use crate::fights::Fight;
use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};

const PREFIX: &str = "fl-";
const LEVEL: i32 = 9;
const FP_NAME: usize = 2;
const FP_CLASS: usize = 3;

struct Session {
    start: i64,
    end: i64,
    classes: HashMap<String, String>,
}

fn sessions(events: &[Event]) -> Vec<Session> {
    let mut out: Vec<Session> = Vec::new();
    let mut open = false;
    for ev in events {
        match ev.code.as_str() {
            "S" => {
                if let Some(last) = out.last_mut()
                    && open
                {
                    last.end = ev.ms;
                }
                out.push(Session {
                    start: ev.ms,
                    end: i64::MAX,
                    classes: HashMap::new(),
                });
                open = true;
            }
            "ES" => {
                if let Some(last) = out.last_mut()
                    && open
                {
                    last.end = ev.ms;
                }
                open = false;
            }
            "DP" | "DX" => {
                let (name, class) = if ev.code == "DP" {
                    (ev.fields.get(1), ev.fields.get(2))
                } else {
                    (ev.fields.first(), ev.fields.get(1))
                };
                if let (Some(name), Some(class), Some(s)) = (name, class, out.last_mut())
                    && open
                    && !class.is_empty()
                {
                    s.classes
                        .entry(name.replace(' ', "-"))
                        .or_insert_with(|| class.clone());
                }
            }
            _ => {}
        }
    }
    out
}

fn holder(sessions: &[Session], ms: i64) -> Option<usize> {
    sessions.iter().rposition(|s| s.start <= ms && ms <= s.end)
}

fn lines_of(fights: &[&Fight], sessions: &[Session]) -> String {
    let mut by_session: BTreeMap<Option<usize>, Vec<&Fight>> = BTreeMap::new();
    for f in fights {
        by_session
            .entry(holder(sessions, f.start))
            .or_default()
            .push(f);
    }
    let mut numbered: Vec<(&Fight, usize, Option<usize>)> = Vec::new();
    let mut loose_from = 0;
    for (s, group) in &by_session {
        for (i, f) in group.iter().enumerate() {
            numbered.push((f, i + 1, *s));
        }
        if s.is_some() {
            loose_from = loose_from.max(group.len());
        }
    }
    for (_, n, s) in &mut numbered {
        if s.is_none() {
            *n += loose_from;
        }
    }
    numbered.sort_by_key(|(f, n, s)| (f.start, s.is_none(), *n));
    let mut text = String::new();
    for (f, n, s) in numbered {
        let classes = s.map(|i| &sessions[i].classes);
        for (code, rest) in &f.lines {
            text.push_str(&format!("{}\t{code}\t{n}", f.start));
            if code == "FP" {
                let mut p: Vec<&str> = rest.split('\t').collect();
                let class = classes
                    .and_then(|c| p.get(FP_NAME).and_then(|name| c.get(*name)))
                    .map(String::as_str)
                    .unwrap_or("");
                if let Some(slot) = p.get_mut(FP_CLASS) {
                    *slot = class;
                }
                text.push('\t');
                text.push_str(&p.join("\t"));
            } else if !rest.is_empty() {
                text.push('\t');
                text.push_str(rest);
            }
            text.push('\n');
        }
    }
    text
}

/// Rebuilds the fight payloads of one character folder from the fights `logged` by that character. Returns true
/// when a file was written or removed.
pub fn rebuild(dir: &Path, name: &str, logged: &[Fight]) -> std::io::Result<bool> {
    let files = archive::char_payloads(dir)?;
    let (derived, own): (Vec<PathBuf>, Vec<PathBuf>) =
        files.into_iter().partition(|p| archive::is_derived(p));
    let derived: Vec<PathBuf> = derived
        .into_iter()
        .filter(|p| {
            p.file_name()
                .and_then(|n| n.to_str())
                .is_some_and(|n| n.starts_with(PREFIX))
        })
        .collect();
    let mut mine: Vec<&Fight> = logged.iter().filter(|f| f.logger == name).collect();
    mine.sort_by_key(|f| f.start);
    if mine.is_empty() && derived.is_empty() {
        return Ok(false);
    }
    let mut by_header: BTreeMap<String, Vec<Vec<Event>>> = BTreeMap::new();
    for path in &own {
        if let Ok(payload) = archive::read_payload(path) {
            by_header
                .entry(payload.character)
                .or_default()
                .push(payload.events);
        }
    }
    let mut heads: Vec<(String, Vec<Session>)> = Vec::new();
    for (header, parts) in by_header {
        if header.is_empty() {
            continue;
        }
        let mut events = archive::merge(parts);
        events.sort_by_key(|e| e.ms);
        heads.push((header, sessions(&events)));
    }
    let mut placed: Vec<Vec<&Fight>> = vec![Vec::new(); heads.len()];
    for f in &mine {
        let home = heads
            .iter()
            .position(|(_, s)| holder(s, f.start).is_some())
            .or_else(|| {
                heads
                    .iter()
                    .rposition(|(_, s)| s.first().is_some_and(|x| x.start <= f.start))
            })
            .or(if heads.is_empty() { None } else { Some(0) });
        if let Some(h) = home {
            placed[h].push(f);
        }
    }
    let mut changed = false;
    let mut wanted: Vec<PathBuf> = Vec::new();
    for ((header, sessions), fights) in heads.iter().zip(&placed) {
        if fights.is_empty() {
            continue;
        }
        let path = archive::derived_path(dir, PREFIX, header);
        let text = format!("scarlet\t1\t{header}\n{}", lines_of(fights, sessions));
        changed |= archive::write_derived(&path, &text, LEVEL)?;
        wanted.push(path);
    }
    for path in derived {
        if !wanted.contains(&path) {
            std::fs::remove_file(&path)?;
            changed = true;
        }
    }
    Ok(changed)
}
