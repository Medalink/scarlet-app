//! The text of World.lua (`ScarletWorld`, docs/OVERVIEW.md in the addon): where players die and what kills them, from the
//! website's counts when the app has them and from the player's own deaths otherwise, plus the player's own deaths and
//! creature counts.

use crate::intel::{Creature, Death, Intel};
use crate::site;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 200_000;
const CELLS: usize = 8;
const KILLERS: usize = 5;
const MINE: usize = 200;
const CREATURES: usize = 1500;
const DROPS: usize = 6;
const GRID: i64 = 20;
const CELL_SIZE: i64 = 500;

/// The grid cell of a spot: row times 20 plus column, over a 20 by 20 grid of the map.
pub fn cell_of(x: i64, y: i64) -> i64 {
    let at = |v: i64| (v.max(0) / CELL_SIZE).min(GRID - 1);
    at(y) * GRID + at(x)
}

pub fn bracket_of(level: i64) -> i64 {
    level.max(0) / 10 * 10
}

fn flat(pairs: impl IntoIterator<Item = [i64; 2]>) -> Value {
    Value::Array(pairs.into_iter().flatten().map(Value::from).collect())
}

fn top(counts: BTreeMap<i64, i64>, cap: usize) -> Vec<[i64; 2]> {
    let mut rows: Vec<[i64; 2]> = counts
        .into_iter()
        .filter(|(_, n)| *n > 0)
        .map(<[i64; 2]>::from)
        .collect();
    rows.sort_by_key(|[k, n]| (std::cmp::Reverse(*n), *k));
    rows.truncate(cap);
    rows
}

fn zone(deaths: i64, cells: BTreeMap<i64, i64>, killers: BTreeMap<i64, i64>) -> Value {
    let mut z = Map::new();
    z.insert("deaths".into(), Value::from(deaths));
    z.insert("cells".into(), flat(top(cells, CELLS)));
    z.insert("killers".into(), flat(top(killers, KILLERS)));
    Value::Object(z)
}

fn npc(n: i64, spell: i64) -> Value {
    let mut o = Map::new();
    o.insert("n".into(), Value::from(n));
    o.insert("spell".into(), Value::from(spell));
    Value::Object(o)
}

fn bracket_value(b: &site::Bracket, local: bool) -> Value {
    let mut zones = Map::new();
    for z in b.zones.iter().filter(|z| z.map > 0) {
        zones.insert(
            z.map.to_string(),
            zone(
                z.deaths.max(0),
                z.cells.iter().map(|[c, n]| (*c, *n)).collect(),
                z.killers.iter().map(|[k, n]| (*k, *n)).collect(),
            ),
        );
    }
    let mut npcs = Map::new();
    for n in b.npcs.iter().filter(|n| n.npc > 0) {
        npcs.insert(n.npc.to_string(), npc(n.n.max(0), n.spell.max(0)));
    }
    let mut one = Map::new();
    one.insert("zones".into(), Value::Object(zones));
    one.insert("npcs".into(), Value::Object(npcs));
    if local {
        one.insert("from".into(), Value::from("local"));
    }
    Value::Object(one)
}

type Kills = (i64, BTreeMap<i64, i64>);

#[derive(Default)]
struct Spot {
    deaths: i64,
    cells: BTreeMap<i64, i64>,
    killers: BTreeMap<i64, i64>,
}

fn from_local(deaths: &[(&str, &Death)], levels: &[i64]) -> Vec<site::Bracket> {
    let mut zones: BTreeMap<i64, BTreeMap<i64, Spot>> = BTreeMap::new();
    let mut npcs: BTreeMap<i64, BTreeMap<i64, Kills>> = BTreeMap::new();
    for bracket in levels.iter().map(|l| bracket_of(*l)) {
        zones.entry(bracket).or_default();
        npcs.entry(bracket).or_default();
    }
    for (_, d) in deaths.iter().filter(|(_, d)| d.level > 0) {
        let bracket = bracket_of(d.level);
        let Some(by_map) = zones.get_mut(&bracket) else {
            continue;
        };
        let spot = by_map.entry(d.map).or_default();
        spot.deaths += 1;
        *spot.cells.entry(cell_of(d.x, d.y)).or_default() += 1;
        if d.npc > 0 {
            *spot.killers.entry(d.npc).or_default() += 1;
            let (n, spells) = npcs.entry(bracket).or_default().entry(d.npc).or_default();
            *n += 1;
            *spells.entry(d.spell).or_default() += 1;
        }
    }
    let pairs = |m: BTreeMap<i64, i64>| m.into_iter().map(<[i64; 2]>::from).collect();
    zones
        .into_iter()
        .map(|(bracket, by_map)| site::Bracket {
            bracket,
            zones: by_map
                .into_iter()
                .map(|(map, s)| site::Zone {
                    map,
                    deaths: s.deaths,
                    cells: pairs(s.cells),
                    killers: pairs(s.killers),
                })
                .collect(),
            npcs: npcs
                .remove(&bracket)
                .unwrap_or_default()
                .into_iter()
                .map(|(id, (n, spells))| site::Npc {
                    npc: id,
                    n,
                    spell: spells
                        .into_iter()
                        .filter(|(spell, _)| *spell > 0)
                        .max_by_key(|(spell, n)| (*n, std::cmp::Reverse(*spell)))
                        .map_or(0, |(spell, _)| spell),
                })
                .collect(),
        })
        .collect()
}

fn mine(deaths: &[(&str, &Death)]) -> Vec<Value> {
    deaths
        .iter()
        .map(|(name, d)| {
            let mut o = Map::new();
            o.insert("t".into(), Value::from(d.t));
            o.insert("char".into(), Value::from(*name));
            o.insert("level".into(), Value::from(d.level));
            o.insert("map".into(), Value::from(d.map));
            o.insert("x".into(), Value::from(d.x));
            o.insert("y".into(), Value::from(d.y));
            o.insert("npc".into(), Value::from(d.npc));
            o.insert("killer".into(), Value::from(d.killer.as_str()));
            o.insert("spell".into(), Value::from(d.spell));
            o.insert("amount".into(), Value::from(d.amount));
            o.insert(
                "hits".into(),
                Value::Array(
                    d.hits
                        .iter()
                        .map(|h| Value::Array(h.iter().map(|n| Value::from(*n)).collect()))
                        .collect(),
                ),
            );
            Value::Object(o)
        })
        .collect()
}

fn creatures(chars: &[(String, Intel, i64)]) -> Vec<(i64, i64, i64, Vec<[i64; 2]>)> {
    let mut all: BTreeMap<i64, Creature> = BTreeMap::new();
    for (_, intel, _) in chars {
        for (id, c) in &intel.creatures {
            let one = all.entry(*id).or_default();
            one.k += c.k;
            one.looted += c.looted;
            for (item, n) in &c.items {
                *one.items.entry(*item).or_default() += n;
            }
        }
    }
    let to_i = |n: u64| i64::try_from(n).unwrap_or(i64::MAX);
    let mut rows: Vec<(i64, i64, i64, Vec<[i64; 2]>)> = all
        .into_iter()
        .filter(|(_, c)| c.k > 0 || c.looted > 0)
        .map(|(id, c)| {
            let items = top(
                c.items.into_iter().map(|(i, n)| (i, to_i(n))).collect(),
                DROPS,
            );
            (id, to_i(c.k), to_i(c.looted), items)
        })
        .collect();
    rows.sort_by_key(|(id, k, ..)| (std::cmp::Reverse(*k), *id));
    rows.truncate(CREATURES);
    rows
}

fn creature_value(rows: &[(i64, i64, i64, Vec<[i64; 2]>)]) -> Value {
    Value::Object(
        rows.iter()
            .map(|(id, k, looted, items)| {
                let mut o = Map::new();
                o.insert("k".into(), Value::from(*k));
                o.insert("looted".into(), Value::from(*looted));
                o.insert("items".into(), flat(items.iter().copied()));
                (id.to_string(), Value::Object(o))
            })
            .collect(),
    )
}

struct Picked {
    bracket: site::Bracket,
    local: bool,
}

fn pick(
    site: Option<&site::World>,
    local: Vec<site::Bracket>,
    levels: &[i64],
) -> (Vec<Picked>, bool) {
    let wanted: BTreeSet<i64> = levels.iter().map(|l| bracket_of(*l)).collect();
    let mut picked: BTreeMap<i64, Picked> = BTreeMap::new();
    for b in site.into_iter().flat_map(|w| &w.brackets) {
        if b.zones.iter().any(|z| z.map > 0) || !wanted.contains(&b.bracket) {
            picked.insert(
                b.bracket,
                Picked {
                    bracket: b.clone(),
                    local: false,
                },
            );
        }
    }
    let has_site = !picked.is_empty();
    for b in local {
        picked.entry(b.bracket).or_insert(Picked {
            bracket: b,
            local: has_site,
        });
    }
    (picked.into_values().collect(), has_site)
}

fn shrink(picked: &mut [Picked]) -> bool {
    let mut cut = false;
    for p in picked.iter_mut().filter(|p| !p.local) {
        let b = &mut p.bracket;
        if !b.npcs.is_empty() {
            b.npcs.sort_by_key(|n| (std::cmp::Reverse(n.n), n.npc));
            b.npcs.truncate(b.npcs.len() * 3 / 4);
            cut = true;
        }
    }
    if cut {
        return true;
    }
    for p in picked.iter_mut().filter(|p| !p.local) {
        let b = &mut p.bracket;
        if !b.zones.is_empty() {
            b.zones
                .sort_by_key(|z| (std::cmp::Reverse(z.deaths), z.map));
            b.zones.truncate(b.zones.len() * 3 / 4);
            cut = true;
        }
    }
    cut
}

fn render(
    made: i64,
    days: Option<i64>,
    picked: &[Picked],
    mine: &[Value],
    creatures: &Value,
) -> String {
    let mut root = Map::new();
    root.insert("v".into(), Value::from(1));
    root.insert("made".into(), Value::from(made));
    root.insert(
        "from".into(),
        Value::from(if days.is_some() { "site" } else { "local" }),
    );
    if let Some(days) = days {
        root.insert("days".into(), Value::from(days));
    }
    let brackets: Map<String, Value> = picked
        .iter()
        .map(|p| {
            (
                p.bracket.bracket.to_string(),
                bracket_value(&p.bracket, p.local),
            )
        })
        .collect();
    root.insert("brackets".into(), Value::Object(brackets));
    root.insert("mine".into(), Value::Array(mine.to_vec()));
    root.insert("creatures".into(), creatures.clone());
    let mut out = String::from("ScarletWorld = ");
    crate::overview::lua_write(&Value::Object(root), 2, &mut out);
    out.push('\n');
    out
}

/// The text of World.lua. `chars` holds each character with its level. `from` is "site" when a bracket carries the
/// website's figures; a bracket of a character's that the website gave no zones for holds the player's own counts and
/// `from="local"`. The file is cut to 200 KB by dropping the website's least killing npcs and quietest zones first, then
/// the least killed creatures, then the oldest deaths.
pub fn world_lua(made: i64, site: Option<&site::World>, chars: &[(String, Intel, i64)]) -> String {
    let mut deaths: Vec<(&str, &Death)> = chars
        .iter()
        .flat_map(|(name, intel, _)| intel.deaths.iter().map(move |d| (name.as_str(), d)))
        .collect();
    deaths.sort_by_key(|(name, d)| (std::cmp::Reverse(d.t), *name));
    deaths.truncate(MINE);
    let levels: Vec<i64> = chars.iter().map(|(_, _, level)| *level).collect();
    let all: Vec<(&str, &Death)> = chars
        .iter()
        .flat_map(|(name, intel, _)| intel.deaths.iter().map(move |d| (name.as_str(), d)))
        .collect();
    let (mut picked, has_site) = pick(site, from_local(&all, &levels), &levels);
    let days = site.filter(|_| has_site).map(|w| w.days);
    let mut rows = creatures(chars);
    let mut mine = mine(&deaths);
    loop {
        let text = render(made, days, &picked, &mine, &creature_value(&rows));
        if text.len() <= LIMIT {
            return text;
        }
        if shrink(&mut picked) {
            continue;
        }
        if !rows.is_empty() {
            rows.truncate(rows.len() / 2);
        } else if !mine.is_empty() {
            mine.truncate(mine.len() / 2);
        } else {
            return text;
        }
    }
}
