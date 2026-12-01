//! The Impact view: measured fights before and after each gear, enchant, talent and Legacy change, and what a
//! character wore and had at each level it reached.

use crate::commands::with_store;
use crate::store::Store;
use scarlet::events::name_key;
use scarlet::talents::{self, Build, Line};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use tauri::AppHandle;

const MERGE_MS: i64 = 120_000;
const BASELINE_MS: i64 = 20_000;
const SWAP_MS: i64 = 2_000;
const MAX_GAP_SECS: f64 = 300.0;
const WINDOW: usize = 20;

const SLOTS: [&str; 19] = [
    "Head",
    "Neck",
    "Shoulder",
    "Shirt",
    "Chest",
    "Waist",
    "Legs",
    "Feet",
    "Wrist",
    "Hands",
    "Finger",
    "Finger",
    "Trinket",
    "Trinket",
    "Back",
    "Main hand",
    "Off hand",
    "Ranged",
    "Tabard",
];

fn slot_name(slot: u32) -> String {
    match slot {
        1..=19 => SLOTS[slot as usize - 1].to_string(),
        n => format!("Slot {n}"),
    }
}

fn field(fields: &[String], at: usize) -> &str {
    fields.get(at).map_or("", String::as_str)
}

fn number<T: std::str::FromStr>(fields: &[String], at: usize) -> Option<T> {
    field(fields, at).parse().ok()
}

fn name_of(st: &Store, kind: char, id: &str, fallback: &str) -> String {
    st.names
        .get(&name_key(kind, id))
        .cloned()
        .unwrap_or_else(|| format!("{fallback} {id}"))
}

fn gems_text(st: &Store, gems: &str) -> String {
    gems.split(',')
        .filter(|g| !g.is_empty())
        .map(|g| name_of(st, 'i', g, "item"))
        .collect::<Vec<_>>()
        .join(", ")
}

/// One fight of the character, from `F 1` to `F 0`.
#[derive(Serialize, Clone)]
pub struct Fight {
    pub start_ms: i64,
    pub end_ms: i64,
    pub seconds: f64,
    pub dps: Option<f64>,
    pub kills: u32,
    /// Seconds since the previous fight ended, only inside one session with no death, flight or zone change between.
    pub gap_before: Option<f64>,
    pub level: u32,
}

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Gear,
    Enchant,
    Talents,
    Legacy,
}

#[derive(Serialize, Clone)]
pub struct Change {
    pub ms: i64,
    pub kind: Kind,
    pub label: String,
}

/// Medians over the fights of one side of a milestone, each with the number of fights behind it.
#[derive(Serialize, Default)]
pub struct Window {
    pub fights: usize,
    pub dps_median: Option<f64>,
    pub dps_n: usize,
    pub ttk_median: Option<f64>,
    pub ttk_n: usize,
    pub downtime_median: Option<f64>,
    pub downtime_n: usize,
    pub levels: Option<(u32, u32)>,
}

#[derive(Serialize)]
pub struct Milestone {
    pub ms: i64,
    pub level: u32,
    pub changes: Vec<Change>,
    pub before: Window,
    pub after: Window,
}

#[derive(Serialize)]
pub struct Impact {
    pub fights: usize,
    pub milestones: Vec<Milestone>,
}

struct Raw {
    level: u32,
    change: Change,
}

#[derive(Default)]
struct Worn {
    item: u32,
    enchant: String,
    gems: String,
}

struct Pass {
    fights: Vec<Fight>,
    raw: Vec<Raw>,
}

fn walk(st: &Store, character: u32) -> Pass {
    let mut fights: Vec<Fight> = Vec::new();
    let mut raw: Vec<Raw> = Vec::new();
    let mut level = 0u32;
    let mut session_ms = i64::MIN;
    let mut open: Option<(i64, u32, bool)> = None;
    let mut broken = true;
    let mut worn: HashMap<u32, Worn> = HashMap::new();
    let mut displaced: Vec<(i64, u32)> = Vec::new();
    for r in st.events.iter().filter(|r| r.ch == character) {
        let f = r.fields.as_slice();
        let baseline = r.ms.saturating_sub(session_ms) <= BASELINE_MS;
        match r.code.as_str() {
            "S" => {
                session_ms = r.ms;
                level = number(f, 3).unwrap_or(level);
                open = None;
                broken = true;
            }
            "ES" => {
                open = None;
                broken = true;
            }
            "L" => level = number(f, 0).unwrap_or(level),
            "Z" | "T" | "TF" | "D" => broken = true,
            "F" if field(f, 0) == "1" => open = Some((r.ms, 0, !broken)),
            "F" => {
                if let Some((start, kills, clean)) = open.take() {
                    let seconds = number(f, 1).unwrap_or((r.ms - start) as f64 / 1000.0);
                    let gap = fights
                        .last()
                        .filter(|_| clean)
                        .map(|p| (start - p.end_ms) as f64 / 1000.0)
                        .filter(|g| (0.0..MAX_GAP_SECS).contains(g));
                    fights.push(Fight {
                        start_ms: start,
                        end_ms: r.ms,
                        seconds,
                        dps: None,
                        kills,
                        gap_before: gap,
                        level,
                    });
                    broken = false;
                }
            }
            "K" if matches!(field(f, 1), "1" | "2") => {
                if let Some((_, kills, _)) = open.as_mut() {
                    *kills += 1;
                }
            }
            "DM" if field(f, 0) == "d" => {
                if let Some(last) = fights.last_mut()
                    && last.dps.is_none()
                    && last.end_ms >= session_ms
                    && r.ms - last.end_ms <= 30_000
                {
                    last.dps = number(f, 2);
                }
            }
            "G" => {
                let slot: u32 = number(f, 0).unwrap_or(0);
                let item: u32 = number(f, 1).unwrap_or(0);
                if item == 0 {
                    if let Some(old) = worn.remove(&slot) {
                        displaced.retain(|(at, _)| r.ms - at <= SWAP_MS);
                        displaced.push((r.ms, old.item));
                    }
                    continue;
                }
                if worn.get(&slot).is_some_and(|w| w.item == item) {
                    continue;
                }
                let swapped = worn.iter().any(|(s, w)| *s != slot && w.item == item)
                    || displaced
                        .iter()
                        .any(|(at, i)| *i == item && r.ms - at <= SWAP_MS);
                if let Some(old) = worn.get(&slot) {
                    displaced.retain(|(at, _)| r.ms - at <= SWAP_MS);
                    displaced.push((r.ms, old.item));
                }
                worn.insert(
                    slot,
                    Worn {
                        item,
                        ..Worn::default()
                    },
                );
                if !baseline && !swapped {
                    raw.push(Raw {
                        level,
                        change: Change {
                            ms: r.ms,
                            kind: Kind::Gear,
                            label: format!(
                                "{}: {}",
                                slot_name(slot),
                                name_of(st, 'i', &item.to_string(), "item")
                            ),
                        },
                    });
                }
            }
            "EN" => {
                let slot: u32 = number(f, 0).unwrap_or(0);
                let (enchant, gems) = (field(f, 2), field(f, 3));
                let changed_enchant = enchant != field(f, 4);
                let changed_gems = gems != field(f, 5);
                let entry = worn.entry(slot).or_default();
                entry.item = number(f, 1).unwrap_or(entry.item);
                entry.enchant = enchant.to_string();
                entry.gems = gems.to_string();
                if baseline || !(changed_enchant || changed_gems) {
                    continue;
                }
                let mut parts = Vec::new();
                if changed_enchant {
                    parts.push(if enchant.is_empty() || enchant == "0" {
                        "enchant removed".to_string()
                    } else {
                        format!("enchant {enchant}")
                    });
                }
                if changed_gems {
                    parts.push(if gems.is_empty() {
                        "gems removed".to_string()
                    } else {
                        format!("gems {}", gems_text(st, gems))
                    });
                }
                raw.push(Raw {
                    level,
                    change: Change {
                        ms: r.ms,
                        kind: Kind::Enchant,
                        label: format!("{}: {}", slot_name(slot), parts.join("; ")),
                    },
                });
            }
            "TA" if field(f, 8) == "c" => {
                let rank: u32 = number(f, 3).unwrap_or(0);
                let old: u32 = number(f, 4).unwrap_or(0);
                let max: u32 = number(f, 5).unwrap_or(0);
                let name = name_of(st, 's', field(f, 6), "spell");
                raw.push(Raw {
                    level,
                    change: Change {
                        ms: r.ms,
                        kind: Kind::Talents,
                        label: if rank == old {
                            format!("{name}: choice changed")
                        } else {
                            format!("{name}: rank {old} to {rank} of {max}")
                        },
                    },
                });
            }
            "TQ" if field(f, 1) != "1" && matches!(field(f, 0), "r" | "i") => {
                raw.push(Raw {
                    level,
                    change: Change {
                        ms: r.ms,
                        kind: Kind::Talents,
                        label: if field(f, 0) == "r" {
                            "Talents reset".into()
                        } else {
                            "Spec change".into()
                        },
                    },
                });
            }
            "LN" if field(f, 8) != "s" => {
                let rank: u32 = number(f, 3).unwrap_or(0);
                let old: u32 = number(f, 4).unwrap_or(0);
                if rank == old {
                    continue;
                }
                let name = match field(f, 9) {
                    "" => name_of(st, 's', field(f, 7), "spell"),
                    n => n.to_string(),
                };
                raw.push(Raw {
                    level,
                    change: Change {
                        ms: r.ms,
                        kind: Kind::Legacy,
                        label: format!(
                            "{name}: rank {old} to {rank} of {}",
                            number::<u32>(f, 6).unwrap_or(0)
                        ),
                    },
                });
            }
            _ => {}
        }
    }
    Pass { fights, raw }
}

fn median(mut values: Vec<f64>) -> Option<f64> {
    values.sort_by(f64::total_cmp);
    let n = values.len();
    match n {
        0 => None,
        _ if n % 2 == 1 => Some(values[n / 2]),
        _ => Some((values[n / 2 - 1] + values[n / 2]) / 2.0),
    }
}

fn window(fights: &[&Fight]) -> Window {
    let dps: Vec<f64> = fights.iter().filter_map(|f| f.dps).collect();
    let ttk: Vec<f64> = fights
        .iter()
        .filter(|f| f.kills > 0)
        .map(|f| f.seconds / f64::from(f.kills))
        .collect();
    let down: Vec<f64> = fights.iter().filter_map(|f| f.gap_before).collect();
    let levels = fights.iter().map(|f| f.level).filter(|l| *l > 0);
    Window {
        fights: fights.len(),
        dps_n: dps.len(),
        dps_median: median(dps),
        ttk_n: ttk.len(),
        ttk_median: median(ttk),
        downtime_n: down.len(),
        downtime_median: median(down),
        levels: levels.clone().min().zip(levels.max()),
    }
}

fn milestones(pass: Pass) -> Vec<Milestone> {
    let mut groups: Vec<Vec<Raw>> = Vec::new();
    for r in pass.raw {
        match groups.last_mut() {
            Some(g)
                if g.last()
                    .is_some_and(|l| r.change.ms - l.change.ms <= MERGE_MS) =>
            {
                g.push(r);
            }
            _ => groups.push(vec![r]),
        }
    }
    let span = |g: &[Raw]| (g[0].change.ms, g[g.len() - 1].change.ms);
    let mut out: Vec<Milestone> = Vec::with_capacity(groups.len());
    for (i, g) in groups.iter().enumerate() {
        let (first, last) = span(g);
        let floor = i.checked_sub(1).map_or(i64::MIN, |p| span(&groups[p]).1);
        let ceiling = groups.get(i + 1).map_or(i64::MAX, |n| span(n).0);
        let from = pass.fights.partition_point(|f| f.start_ms < floor);
        let to = pass.fights.partition_point(|f| f.start_ms < first);
        let before: Vec<&Fight> = pass.fights[from..to]
            .iter()
            .filter(|f| f.end_ms <= first)
            .collect();
        let from = pass.fights.partition_point(|f| f.start_ms < last);
        let to = pass.fights.partition_point(|f| f.start_ms <= ceiling);
        let after: Vec<&Fight> = pass.fights[from..to]
            .iter()
            .filter(|f| f.end_ms <= ceiling)
            .collect();
        out.push(Milestone {
            ms: first,
            level: g[0].level,
            changes: g.iter().map(|r| r.change.clone()).collect(),
            before: window(&before[before.len().saturating_sub(WINDOW)..]),
            after: window(&after[..after.len().min(WINDOW)]),
        });
    }
    out.reverse();
    out
}

/// Before-and-after fight medians around every gear, enchant, talent and Legacy change of the character, newest first.
#[tauri::command(async)]
pub fn impact(app: AppHandle, ch: Option<String>) -> Option<Impact> {
    with_store(&app, |st| {
        let character = ch.and_then(|n| st.char_index(&n))?;
        let pass = walk(st, character);
        Some(Impact {
            fights: pass.fights.len(),
            milestones: milestones(pass),
        })
    })
}

#[derive(Serialize)]
pub struct Stop {
    pub level: u32,
    pub ms: i64,
}

fn stops(st: &Store, character: u32) -> Vec<Stop> {
    let mut out: Vec<Stop> = Vec::new();
    for r in st.events.iter().filter(|r| r.ch == character) {
        let level = match r.code.as_str() {
            "S" if out.is_empty() => number(&r.fields, 3),
            "L" => number(&r.fields, 0),
            _ => None,
        };
        if let Some(level) = level.filter(|l| *l > 0 && !out.iter().any(|s| s.level == *l)) {
            out.push(Stop { level, ms: r.ms });
        }
    }
    out
}

/// Every level the character reached, with when.
#[tauri::command(async)]
pub fn impact_levels(app: AppHandle, ch: Option<String>) -> Vec<Stop> {
    with_store(&app, |st| {
        ch.and_then(|n| st.char_index(&n))
            .map(|c| stops(st, c))
            .unwrap_or_default()
    })
}

#[derive(Serialize)]
pub struct Slot {
    pub slot: u32,
    pub name: String,
    pub item_id: u32,
    pub item: String,
    pub enchant: Option<String>,
    pub gems: Vec<String>,
}

#[derive(Serialize)]
pub struct Snapshot {
    pub ms: i64,
    pub copper: Option<i64>,
    pub str: Option<i64>,
    pub agi: Option<i64>,
    pub sta: Option<i64>,
    pub int: Option<i64>,
    pub spi: Option<i64>,
    pub armor: Option<i64>,
    pub max_health: Option<i64>,
    pub max_power: Option<i64>,
    pub item_level: Option<i64>,
}

#[derive(Serialize)]
pub struct Stat {
    pub key: String,
    pub value: f64,
}

#[derive(Serialize)]
pub struct LegacyRank {
    pub tree: &'static str,
    pub name: String,
    pub rank: u32,
    pub max_ranks: u32,
}

#[derive(Serialize)]
pub struct Moment {
    pub level: u32,
    pub ms: i64,
    pub gear: Vec<Slot>,
    pub snapshot: Option<Snapshot>,
    pub stats: Vec<Stat>,
    pub talents: Option<Build>,
    pub legacy: Vec<LegacyRank>,
}

fn legacy_tree(id: &str) -> &'static str {
    match id {
        "1187" => "Professions",
        "1188" => "Adventure",
        "1189" => "Progression",
        _ => "Other",
    }
}

fn moment(st: &Store, character: u32, level: u32) -> Option<Moment> {
    let reached = stops(st, character);
    let index = reached.iter().rposition(|s| s.level <= level).unwrap_or(0);
    let stop = reached.get(index)?;
    let at = reached
        .get(index + 1)
        .map_or(i64::MAX, |next| next.ms - 1)
        .min(stop.ms + BASELINE_MS);
    let mut worn: BTreeMap<u32, Worn> = BTreeMap::new();
    let mut snapshot: Option<Snapshot> = None;
    let mut stats: BTreeMap<String, f64> = BTreeMap::new();
    let mut ranks: BTreeMap<(String, String), LegacyRank> = BTreeMap::new();
    let mut lines: Vec<Line> = Vec::new();
    for r in st.events.iter().filter(|r| r.ch == character) {
        let f = r.fields.as_slice();
        let code = r.code.as_str();
        if snapshot.is_none() && code == "ST" && number::<u32>(f, 0) == Some(stop.level) {
            let n = |i| number::<i64>(f, i);
            snapshot = Some(Snapshot {
                ms: r.ms,
                copper: n(1),
                str: n(2),
                agi: n(3),
                sta: n(4),
                int: n(5),
                spi: n(6),
                armor: n(7),
                max_health: n(8),
                max_power: n(9),
                item_level: n(10),
            });
        }
        let known = r.ms <= at;
        if talents::CODES.contains(&code) && (known || matches!(code, "SN" | "TY" | "TV" | "TD")) {
            lines.push(Line {
                ms: r.ms,
                code,
                fields: f,
            });
        }
        if !known {
            continue;
        }
        match code {
            "G" => {
                let slot: u32 = number(f, 0).unwrap_or(0);
                match number::<u32>(f, 1).unwrap_or(0) {
                    0 => {
                        worn.remove(&slot);
                    }
                    item if worn.get(&slot).is_none_or(|w| w.item != item) => {
                        worn.insert(
                            slot,
                            Worn {
                                item,
                                ..Worn::default()
                            },
                        );
                    }
                    _ => {}
                }
            }
            "EN" => {
                let entry = worn.entry(number(f, 0).unwrap_or(0)).or_default();
                entry.item = number(f, 1).unwrap_or(entry.item);
                entry.enchant = field(f, 2).to_string();
                entry.gems = field(f, 3).to_string();
            }
            "SC" => {
                if let Some(v) = number(f, 2) {
                    stats.insert(field(f, 1).to_string(), v);
                }
            }
            "LN" => {
                let rank: u32 = number(f, 3).unwrap_or(0);
                let key = (field(f, 0).to_string(), field(f, 1).to_string());
                if rank == 0 {
                    ranks.remove(&key);
                } else {
                    let name = match field(f, 9) {
                        "" => name_of(st, 's', field(f, 7), "spell"),
                        n => n.to_string(),
                    };
                    ranks.insert(
                        key,
                        LegacyRank {
                            tree: legacy_tree(field(f, 0)),
                            name,
                            rank,
                            max_ranks: number(f, 6).unwrap_or(0),
                        },
                    );
                }
            }
            _ => {}
        }
    }
    let mut legacy: Vec<LegacyRank> = ranks.into_values().collect();
    legacy.sort_by(|a, b| a.tree.cmp(b.tree).then_with(|| a.name.cmp(&b.name)));
    Some(Moment {
        level: stop.level,
        ms: stop.ms,
        gear: worn
            .into_iter()
            .map(|(slot, w)| Slot {
                slot,
                name: slot_name(slot),
                item_id: w.item,
                item: name_of(st, 'i', &w.item.to_string(), "item"),
                enchant: (!w.enchant.is_empty() && w.enchant != "0")
                    .then(|| format!("enchant {}", w.enchant)),
                gems: w
                    .gems
                    .split(',')
                    .filter(|g| !g.is_empty())
                    .map(|g| name_of(st, 'i', g, "item"))
                    .collect(),
            })
            .collect(),
        snapshot,
        stats: stats
            .into_iter()
            .map(|(key, value)| Stat { key, value })
            .collect(),
        talents: talents::build(lines).build,
        legacy,
    })
}

/// What the character wore and had when it reached `level`, or the nearest level it reached below. Lines up to 20
/// seconds after the level was reached count, so the stats and gear logged on arrival are included.
#[tauri::command(async)]
pub fn impact_moment(app: AppHandle, ch: Option<String>, level: u32) -> Option<Moment> {
    with_store(&app, |st| {
        moment(st, ch.and_then(|n| st.char_index(&n))?, level)
    })
}
