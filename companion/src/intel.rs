//! What one character's own lines say about danger, creatures, prices and recipes, kept as `intel.json`
//! beside `inventory.json` for `Market.lua` and `World.lua` (docs/OVERVIEW.md in the addon). Owner-only: nothing
//! here is uploaded, and no other player's name is kept.

use crate::events::{Deaths, environmental_killer};
use crate::loot::LootBook;
use crate::overview::Ev;
use scarlet_part::sales_rows::vendor_asks;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

const KEPT_DEATHS: usize = 200;
const KEPT_HITS: u8 = 5;
const HIT_WINDOW_MS: i64 = 5_000;
const RECAP_WINDOW_MS: i64 = 120_000;

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Death {
    pub t: i64,
    pub level: i64,
    pub map: i64,
    pub x: i64,
    pub y: i64,
    pub npc: i64,
    pub killer: String,
    pub spell: i64,
    pub amount: i64,
    pub hits: Vec<[i64; 2]>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Creature {
    pub k: u64,
    pub looted: u64,
    pub items: BTreeMap<i64, u64>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Recipe {
    pub spell: i64,
    pub out: i64,
    pub n: i64,
    pub reagents: Vec<[i64; 2]>,
}

#[derive(Serialize, Deserialize, Default, Clone, Debug, PartialEq, Eq)]
#[serde(default)]
pub struct Intel {
    pub deaths: Vec<Death>,
    pub creatures: BTreeMap<i64, Creature>,
    pub sells: BTreeMap<i64, i64>,
    pub asks: BTreeMap<i64, i64>,
    pub recipes: Vec<Recipe>,
    pub known: BTreeSet<i64>,
}

struct Open {
    at: i64,
    death: Death,
    blow_at: Option<i64>,
    hits: BTreeMap<u8, [i64; 2]>,
}

impl Open {
    fn finish(mut self) -> Death {
        self.death.hits = self.hits.into_iter().rev().map(|(_, hit)| hit).collect();
        self.death
    }
}

fn int(f: &[String], i: usize) -> Option<i64> {
    f.get(i)?.trim().parse::<i64>().ok()
}

fn count(f: &[String], i: usize) -> i64 {
    f.get(i)
        .and_then(|s| s.trim().parse::<f64>().ok())
        .filter(|n| n.is_finite())
        .map_or(0, |n| n.round() as i64)
}

fn grid(f: &[String], i: usize) -> i64 {
    count(f, i).clamp(0, 10_000)
}

fn killing_blow(death: &mut Death, f: &[String]) {
    death.spell = int(f, 0).unwrap_or(0).max(0);
    death.amount = count(f, 1).max(0);
    let kind = f.get(10).map_or("", String::as_str);
    let npc = int(f, 22).filter(|n| *n > 0);
    let source = f
        .get(2)
        .map(String::as_str)
        .filter(|s| !s.is_empty() && *s != "?");
    let creature = kind == "c" || (kind.is_empty() && npc.is_some());
    if let Some(world) = environmental_killer(f) {
        death.killer = world.to_string();
    } else if creature && let Some(name) = source {
        death.killer = name.to_string();
        death.npc = npc.unwrap_or(0);
    }
}

fn recipe(f: &[String]) -> Option<Recipe> {
    let spell = int(f, 0).filter(|n| *n > 0)?;
    let out = int(f, 1).filter(|n| *n > 0)?;
    let (min, max) = (int(f, 2).unwrap_or(0), int(f, 3).unwrap_or(0));
    let reagents = crate::inventory::items(f.get(4).map_or("", String::as_str))
        .filter(|(id, n)| *id > 0 && *n > 0)
        .map(<[i64; 2]>::from)
        .collect();
    Some(Recipe {
        spell,
        out,
        n: if min > 0 { min } else { max.max(1) },
        reagents,
    })
}

/// Reads one character's events, in time order.
pub fn build<'a>(name: &str, events: impl IntoIterator<Item = Ev<'a>>) -> Intel {
    let mut intel = Intel::default();
    let mut book = LootBook::new(name);
    let mut deaths = Deaths::default();
    let mut level = 0i64;
    let mut open: Option<Open> = None;
    let mut done: Vec<Death> = Vec::new();
    let mut recipes: BTreeMap<i64, Recipe> = BTreeMap::new();
    for (ms, code, f) in events {
        book.apply(ms, code, f);
        match code {
            "S" => level = int(f, 3).filter(|n| *n > 0).unwrap_or(level),
            "L" => level = int(f, 0).filter(|n| *n > 0).unwrap_or(level),
            "D" => {
                deaths.died(ms);
            }
            "DL" if !deaths.repeated() => {
                if let Some(old) = open.take() {
                    done.push(old.finish());
                }
                if let Some(map) = int(f, 0).filter(|m| *m > 0) {
                    open = Some(Open {
                        at: ms,
                        death: Death {
                            t: ms.div_euclid(1000),
                            level,
                            map,
                            x: grid(f, 1),
                            y: grid(f, 2),
                            ..Death::default()
                        },
                        blow_at: None,
                        hits: BTreeMap::new(),
                    });
                }
            }
            "DR" => {
                let Some(pos) = int(f, 4).and_then(|p| u8::try_from(p).ok()) else {
                    continue;
                };
                let Some(death) = open.as_mut() else {
                    continue;
                };
                if ms - death.at > RECAP_WINDOW_MS {
                    continue;
                }
                if pos == 1 && death.blow_at.is_none() && deaths.killing_blow(ms) {
                    death.blow_at = Some(ms);
                    killing_blow(&mut death.death, f);
                }
                if (1..=KEPT_HITS).contains(&pos)
                    && death.blow_at.is_some_and(|at| ms - at <= HIT_WINDOW_MS)
                {
                    death
                        .hits
                        .insert(pos, [int(f, 0).unwrap_or(0).max(0), count(f, 1).max(0)]);
                }
            }
            "II" => {
                if let (Some(id), Some(price)) = (int(f, 0), int(f, 6))
                    && id > 0
                    && price > 0
                {
                    intel.sells.insert(id, price);
                }
            }
            "I" if f.get(2).map(String::as_str) == Some("v")
                && f.get(1).is_some_and(|d| d.starts_with('-')) =>
            {
                if let (Some(id), Some(price)) = (int(f, 0), int(f, 4))
                    && id > 0
                    && price > 0
                {
                    intel.sells.insert(id, price);
                }
            }
            "VS" => {
                for (id, each) in vendor_asks(f) {
                    let lowest = intel.asks.entry(id).or_insert(each);
                    *lowest = (*lowest).min(each);
                }
            }
            "RQ" => {
                if let Some(r) = recipe(f) {
                    intel.known.insert(r.spell);
                    recipes.insert(r.spell, r);
                }
            }
            "CB" | "LR" => {
                intel.known.extend(int(f, 0).filter(|n| *n > 0));
            }
            "CR" => {
                intel.known.extend(int(f, 4).filter(|n| *n > 0));
            }
            _ => {}
        }
    }
    if let Some(last) = open.take() {
        done.push(last.finish());
    }
    done.reverse();
    done.truncate(KEPT_DEATHS);
    intel.deaths = done;
    intel.recipes = recipes.into_values().collect();
    intel.creatures = book
        .creature_counts()
        .into_iter()
        .map(|(npc, c)| {
            (
                npc,
                Creature {
                    k: c.kills,
                    looted: c.looted,
                    items: c.items,
                },
            )
        })
        .collect();
    intel
}
