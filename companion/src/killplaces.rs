//! Kill places the addon cannot record inside an instance, taken from the combat log's creature deaths.
//!
//! For one character, each `K` inside an instance that has no `KP` of its own gets a `KP` when the death store
//! holds a death of that creature in that instance within `WINDOW_MS` of the `K`. They are kept in one derived
//! payload per payload header, `payloads/kp-<header>.scl`, rebuilt whole from the character's own lines and the
//! deaths and rewritten only when its bytes change. The archived payloads are never rewritten.

use crate::archive::{self, Event};
use crate::combatlog::Death;
use std::collections::BTreeMap;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

const WINDOW_MS: i64 = 5000;
const OWN_PLACE_MS: i64 = 1;
const UNNAMED_CREATURE: &str = "?";
const PREFIX: &str = "kp-";
const LEVEL: i32 = 9;

fn is_derived(path: &Path) -> bool {
    path.file_name()
        .and_then(|n| n.to_str())
        .is_some_and(|n| n.starts_with(PREFIX))
}

fn derived_path(dir: &Path, header: &str) -> PathBuf {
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
    dir.join("payloads").join(format!("{PREFIX}{safe}.scl"))
}

/// The `KP` events for the lines of one header, oldest first.
pub fn derive(events: &[Event], deaths: &[Death]) -> Vec<Event> {
    let mut used = vec![false; deaths.len()];
    let mut inside: Option<i64> = None;
    let mut out = Vec::new();
    let mut ordered: Vec<&Event> = events.iter().collect();
    ordered.sort_by_key(|e| e.ms);
    let own = own_places(&ordered);
    let mut in_instance: HashMap<i64, Vec<usize>> = HashMap::new();
    for (i, d) in deaths.iter().enumerate() {
        in_instance.entry(d.instance).or_default().push(i);
    }
    for ev in &ordered {
        match ev.code.as_str() {
            "Z" => {
                let map = ev.fields.get(1).and_then(|v| v.parse::<i64>().ok());
                let kind = ev.fields.get(2).map_or("none", String::as_str);
                inside = if kind == "none" { None } else { map };
            }
            "K" => {
                let Some(map) = inside else {
                    continue;
                };
                let named = match ev.fields.first().map(String::as_str) {
                    Some(UNNAMED_CREATURE) => None,
                    Some(id) => match id.parse::<i64>() {
                        Ok(npc) => Some(npc),
                        Err(_) => continue,
                    },
                    None => continue,
                };
                if own.iter().any(|(npc, ms)| {
                    named.is_none_or(|n| n == *npc)
                        && ms.iter().any(|m| (m - ev.ms).abs() <= OWN_PLACE_MS)
                }) {
                    continue;
                }
                let nearest = in_instance
                    .get(&map)
                    .into_iter()
                    .flatten()
                    .map(|i| (*i, &deaths[*i]))
                    .filter(|(i, d)| {
                        !used[*i]
                            && named.is_none_or(|n| n == d.npc)
                            && (d.ms - ev.ms).abs() <= WINDOW_MS
                    })
                    .min_by_key(|(_, d)| ((d.ms - ev.ms).abs(), d.ms));
                if let Some((i, d)) = nearest {
                    used[i] = true;
                    out.push(Event {
                        ms: ev.ms + 1,
                        code: "KP".to_string(),
                        fields: vec![
                            d.npc.to_string(),
                            map.to_string(),
                            d.x.to_string(),
                            d.y.to_string(),
                            String::new(),
                        ],
                    });
                }
            }
            _ => {}
        }
    }
    out
}

fn own_places(events: &[&Event]) -> HashMap<i64, Vec<i64>> {
    let mut places: HashMap<i64, Vec<i64>> = HashMap::new();
    for e in events.iter().filter(|e| e.code == "KP") {
        if let Some(npc) = e.fields.first().and_then(|v| v.parse::<i64>().ok()) {
            places.entry(npc).or_default().push(e.ms);
        }
    }
    places
}

/// Rebuilds the derived payloads of one character folder from `deaths`. Returns true when a file was
/// written or removed.
pub fn rebuild(dir: &Path, deaths: &[Death]) -> std::io::Result<bool> {
    let files = archive::char_payloads(dir)?;
    let (derived, own): (Vec<PathBuf>, Vec<PathBuf>) =
        files.into_iter().partition(|p| is_derived(p));
    if deaths.is_empty() && derived.is_empty() {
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
    let mut changed = false;
    let mut wanted: Vec<PathBuf> = Vec::new();
    for (header, parts) in by_header {
        if header.is_empty() {
            continue;
        }
        let events = archive::merge(parts);
        let places = derive(&events, deaths);
        if places.is_empty() {
            continue;
        }
        let path = derived_path(dir, &header);
        let mut text = format!("scarlet\t1\t{header}\n");
        for ev in &places {
            text.push_str(&format!(
                "{}\t{}\t{}\n",
                ev.ms,
                ev.code,
                ev.fields.join("\t")
            ));
        }
        let bytes = zstd::stream::encode_all(text.as_bytes(), LEVEL)?;
        if fs::read(&path).ok().as_deref() != Some(bytes.as_slice()) {
            let mut tmp = path.as_os_str().to_owned();
            tmp.push(".tmp");
            let tmp = PathBuf::from(tmp);
            fs::write(&tmp, &bytes)?;
            fs::rename(&tmp, &path).inspect_err(|_| {
                let _ = fs::remove_file(&tmp);
            })?;
            changed = true;
        }
        wanted.push(path);
    }
    for path in derived {
        if !wanted.contains(&path) {
            fs::remove_file(&path)?;
            changed = true;
        }
    }
    Ok(changed)
}
