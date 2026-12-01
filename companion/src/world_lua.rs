//! The text of World.lua (`ScarletWorld`, docs/OVERVIEW.md in the addon): where players die and what kills them, from the
//! website's counts when the app has them and from the player's own deaths otherwise, plus the player's own deaths and
//! creature counts.

use crate::intel::{Creature, Death, Intel};
use crate::site;
use serde_json::{Map, Value};
use std::collections::BTreeMap;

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

fn from_site(world: &site::World) -> Map<String, Value> {
    let mut brackets = Map::new();
    for b in &world.brackets {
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
        brackets.insert(b.bracket.to_string(), Value::Object(one));
    }
    brackets
}

type Kills = (i64, BTreeMap<i64, i64>);

#[derive(Default)]
struct Spot {
    deaths: i64,
    cells: BTreeMap<i64, i64>,
    killers: BTreeMap<i64, i64>,
}

fn from_local(deaths: &[(&str, &Death)], levels: &[i64]) -> Map<String, Value> {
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
    let mut brackets = Map::new();
    for (bracket, by_map) in zones {
        let zones: Map<String, Value> = by_map
            .into_iter()
            .map(|(map, s)| (map.to_string(), zone(s.deaths, s.cells, s.killers)))
            .collect();
        let npcs: Map<String, Value> = npcs
            .remove(&bracket)
            .unwrap_or_default()
            .into_iter()
            .map(|(id, (n, spells))| {
                let spell = spells
                    .into_iter()
                    .filter(|(spell, _)| *spell > 0)
                    .max_by_key(|(spell, n)| (*n, std::cmp::Reverse(*spell)))
                    .map_or(0, |(spell, _)| spell);
                (id.to_string(), npc(n, spell))
            })
            .collect();
        let mut one = Map::new();
        one.insert("zones".into(), Value::Object(zones));
        one.insert("npcs".into(), Value::Object(npcs));
        brackets.insert(bracket.to_string(), Value::Object(one));
    }
    brackets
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

fn render(
    made: i64,
    site: Option<&site::World>,
    brackets: &Map<String, Value>,
    mine: &[Value],
    creatures: &Value,
) -> String {
    let mut root = Map::new();
    root.insert("v".into(), Value::from(1));
    root.insert("made".into(), Value::from(made));
    root.insert(
        "from".into(),
        Value::from(if site.is_some() { "site" } else { "local" }),
    );
    if let Some(world) = site {
        root.insert("days".into(), Value::from(world.days));
    }
    root.insert("brackets".into(), Value::Object(brackets.clone()));
    root.insert("mine".into(), Value::Array(mine.to_vec()));
    root.insert("creatures".into(), creatures.clone());
    let mut out = String::from("ScarletWorld = ");
    crate::overview::lua_write(&Value::Object(root), 2, &mut out);
    out.push('\n');
    out
}

/// The text of World.lua. `chars` holds each character with its level; the file is cut to 200 KB by dropping the
/// least killed creatures first, then the oldest deaths.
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
    let brackets = match site {
        Some(world) => from_site(world),
        None => from_local(&all, &levels),
    };
    let mut rows = creatures(chars);
    let mut mine = mine(&deaths);
    loop {
        let text = render(made, site, &brackets, &mine, &creature_value(&rows));
        if text.len() <= LIMIT || (rows.is_empty() && mine.is_empty()) {
            return text;
        }
        if rows.is_empty() {
            mine.truncate(mine.len() / 2);
        } else {
            rows.truncate(rows.len() / 2);
        }
    }
}
