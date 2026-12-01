//! The superlatives of the journey book. Each one is `None` when the recording does not back it with enough lines.

use crate::digest::{field, miles};
use crate::store::Store;
use chrono::{Local, TimeZone, Timelike};
use scarlet::agg::Agg;
use scarlet::events::{Deaths, environmental_killer, name_key};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};

const MIN_NEMESIS_KILLS: i64 = 2;
const MIN_COMPANION_SECS: i64 = 60;
const MIN_CASTS: i64 = 3;
const MIN_HOUR_SECS: i64 = 600;
const RARE_QUALITY: i64 = 3;
const MS_PER_HOUR: i64 = 3_600_000;
const NOT_CASTS: [&str; 7] = [
    "attack",
    "auto attack",
    "auto shot",
    "shoot",
    "throw",
    "melee",
    "loginEffect",
];

#[derive(Serialize)]
pub struct Named {
    pub name: String,
    pub n: i64,
}

#[derive(Serialize)]
pub struct Lucky {
    hour: u32,
    items: i64,
    secs: i64,
    per_hour: f64,
}

#[derive(Serialize)]
pub struct Campfire {
    name: String,
    secs: i64,
    camps: i64,
}

#[derive(Serialize)]
pub struct Purchase {
    item: Option<String>,
    count: i64,
    copper: i64,
    via: &'static str,
}

#[derive(Serialize)]
pub struct Miles {
    walked: f64,
    mounted: f64,
    flown: f64,
}

#[derive(Serialize)]
pub struct Superlatives {
    nemesis: Option<Named>,
    companion: Option<Named>,
    luckiest_hour: Option<Lucky>,
    campfire: Option<Campfire>,
    spell: Option<Named>,
    purchase: Option<Purchase>,
    miles: Option<Miles>,
}

/// The biggest entries first, ties by name, empty counts dropped.
pub fn ranked(items: impl Iterator<Item = (String, i64)>, limit: usize) -> Vec<Named> {
    let mut all: Vec<Named> = items
        .filter(|(_, n)| *n > 0)
        .map(|(name, n)| Named { name, n })
        .collect();
    all.sort_by(|a, b| b.n.cmp(&a.n).then_with(|| a.name.cmp(&b.name)));
    all.truncate(limit);
    all
}

pub struct Killer {
    pub name: String,
    creature: bool,
}

/// Who or what a killing-blow `DR` line names. Only a source the line marks as a creature (kind `c`) or whose
/// creature id has a recorded name is a creature; a source the client could not classify is named as the line has it.
pub fn killer(st: &Store, f: &[String]) -> Option<Killer> {
    if let Some(world) = environmental_killer(f) {
        return Some(Killer {
            name: world.to_string(),
            creature: false,
        });
    }
    if field(f, 10) == "p" {
        return Some(Killer {
            name: "Another player".to_string(),
            creature: false,
        });
    }
    let id = field(f, 22);
    let named = (!id.is_empty())
        .then(|| st.names.get(&name_key('n', id)))
        .flatten();
    let creature = field(f, 10) == "c" || named.is_some();
    let name = named.map_or_else(|| field(f, 2).to_string(), Clone::clone);
    (!name.is_empty()).then_some(Killer { name, creature })
}

fn place(zone: &str, sub: &str) -> String {
    if sub.is_empty() || sub == zone {
        zone.to_string()
    } else {
        format!("{sub}, {zone}")
    }
}

fn hour_of(ms: i64) -> Option<u32> {
    Some(Local.timestamp_millis_opt(ms).single()?.hour())
}

fn hours_played(st: &Store, ch: u32) -> [i64; 24] {
    let mut secs = [0_i64; 24];
    for s in st.sessions.iter().filter(|s| s.ch == ch) {
        let mut t = s.start;
        while t < s.end {
            let Some(d) = Local.timestamp_millis_opt(t).single() else {
                break;
            };
            let into = i64::from(d.minute()) * 60_000 + i64::from(d.second()) * 1000;
            let next = (t + MS_PER_HOUR - into).min(s.end).max(t + 1);
            if let Some(slot) = secs.get_mut(d.hour() as usize) {
                *slot += (next - t) / 1000;
            }
            t = next;
        }
    }
    secs
}

#[derive(Default)]
struct Pass<'a> {
    nemesis: BTreeMap<String, i64>,
    casts_by_spell: HashMap<&'a str, i64>,
    camps: BTreeMap<String, (i64, i64)>,
    rare_by_hour: [i64; 24],
    best_buy: Option<Purchase>,
}

fn pass(st: &Store, ch: u32) -> Pass<'_> {
    let mut quality: HashMap<&str, i64> = HashMap::new();
    for r in st.events.iter().filter(|r| r.ch == ch && r.code == "IQ") {
        quality.insert(
            field(&r.fields, 0),
            field(&r.fields, 1).parse().unwrap_or(0),
        );
    }
    let mut p = Pass::default();
    let mut blows = Deaths::default();
    let (mut zone, mut sub, mut camp) = (String::new(), String::new(), String::new());
    for r in st.events.iter().filter(|r| r.ch == ch) {
        let f = &r.fields;
        match r.code.as_str() {
            "Z" => {
                zone = field(f, 4).to_string();
                sub = field(f, 5).to_string();
            }
            "DR" if field(f, 4) == "1" && blows.killing_blow(r.ms) => {
                if let Some(k) = killer(st, f).filter(|k| k.creature) {
                    *p.nemesis.entry(k.name).or_default() += 1;
                }
            }
            "C" => *p.casts_by_spell.entry(field(f, 0)).or_default() += 1,
            "CP" if field(f, 0) == "1" => {
                camp = place(&zone, &sub);
                if !camp.is_empty() && field(f, 2) != "1" {
                    p.camps.entry(camp.clone()).or_default().1 += 1;
                }
            }
            "CP" if !camp.is_empty() => {
                p.camps.entry(camp.clone()).or_default().0 +=
                    field(f, 1).parse().unwrap_or(0).max(0);
            }
            "O" if quality.get(field(f, 0)).is_some_and(|q| *q >= RARE_QUALITY) => {
                let n: i64 = field(f, 1).parse().unwrap_or(1);
                if let Some(slot) = hour_of(r.ms).and_then(|h| p.rare_by_hour.get_mut(h as usize)) {
                    *slot += n.max(1);
                }
            }
            "VB" | "AU" => {
                let (bought, id, count, copper, via) = if r.code == "VB" {
                    (
                        field(f, 0) == "b",
                        field(f, 1),
                        field(f, 2),
                        field(f, 3),
                        "Vendor",
                    )
                } else {
                    (
                        field(f, 0) == "y",
                        field(f, 2),
                        field(f, 3),
                        field(f, 4),
                        "Auction",
                    )
                };
                let copper: i64 = copper.parse().unwrap_or(0);
                if bought && copper > p.best_buy.as_ref().map_or(0, |b| b.copper) {
                    p.best_buy = Some(Purchase {
                        item: st.names.get(&name_key('i', id)).cloned(),
                        count: count.parse().unwrap_or(1).max(1),
                        copper,
                        via,
                    });
                }
            }
            _ => {}
        }
    }
    p
}

fn lucky(p: &Pass, played: &[i64; 24]) -> Option<Lucky> {
    let mut best: Option<Lucky> = None;
    for (h, (&items, &secs)) in p.rare_by_hour.iter().zip(played).enumerate() {
        if items == 0 || secs < MIN_HOUR_SECS {
            continue;
        }
        let beats = best
            .as_ref()
            .is_none_or(|b| items * b.secs > b.items * secs);
        if beats {
            best = Some(Lucky {
                hour: h as u32,
                items,
                secs,
                per_hour: items as f64 * 3600.0 / secs as f64,
            });
        }
    }
    best
}

fn top(items: impl Iterator<Item = (String, i64)>, min: i64) -> Option<Named> {
    ranked(items, 1).into_iter().next().filter(|n| n.n >= min)
}

fn cast_counts(st: &Store, p: &Pass) -> BTreeMap<String, i64> {
    let mut by_name: BTreeMap<String, i64> = BTreeMap::new();
    for (id, n) in &p.casts_by_spell {
        let name = st
            .names
            .get(&name_key('s', id))
            .map_or_else(|| format!("Spell {id}"), Clone::clone);
        if !NOT_CASTS.iter().any(|x| x.eq_ignore_ascii_case(&name)) {
            *by_name.entry(name).or_default() += n;
        }
    }
    by_name
}

pub fn superlatives(st: &Store, ch: u32, whole: &Agg) -> Superlatives {
    let p = pass(st, ch);
    let own = st.own_names();
    let mi = Miles {
        walked: miles(whole.foot_yd + whole.walk_yd),
        mounted: miles(whole.mount_yd),
        flown: miles(whole.fly_yd),
    };
    let moved = mi.walked + mi.mounted + mi.flown > 0.0;
    let fire = p
        .camps
        .iter()
        .map(|(name, (secs, camps))| Campfire {
            name: name.clone(),
            secs: *secs,
            camps: *camps,
        })
        .filter(|c| c.secs > 0)
        .max_by(|a, b| a.secs.cmp(&b.secs).then_with(|| b.name.cmp(&a.name)));
    Superlatives {
        nemesis: top(
            p.nemesis.iter().map(|(k, v)| (k.clone(), *v)),
            MIN_NEMESIS_KILLS,
        ),
        companion: top(
            whole
                .mate_s
                .iter()
                .filter(|(k, _)| !own.contains(k))
                .map(|(k, v)| (k.clone(), *v)),
            MIN_COMPANION_SECS,
        ),
        luckiest_hour: lucky(&p, &hours_played(st, ch)),
        campfire: fire,
        spell: top(cast_counts(st, &p).into_iter(), MIN_CASTS),
        purchase: p.best_buy,
        miles: moved.then_some(mi),
    }
}
