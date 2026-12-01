//! The website's last answers about the market and the world, kept in `<output>/site/` by the app and the command and read
//! by the export for `Market.lua` and `World.lua`.

use serde::Deserialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};

const FOLDER: &str = "site";
const MARKET_FILE: &str = "market.json";
const WORLD_FILE: &str = "world.json";
const MARKET_ETAG_FILE: &str = "market.etag";
const MAX_BRACKETS: usize = 7;

pub fn market_path(out: &Path) -> PathBuf {
    out.join(FOLDER).join(MARKET_FILE)
}

pub fn world_path(out: &Path) -> PathBuf {
    out.join(FOLDER).join(WORLD_FILE)
}

/// Where the market answer's `ETag` is kept, beside `market.json`.
pub fn market_etag_path(out: &Path) -> PathBuf {
    out.join(FOLDER).join(MARKET_ETAG_FILE)
}

/// The level brackets (a level rounded down to a ten) of the characters under `out`, lowest first, at most seven.
pub fn brackets(out: &Path) -> Vec<i64> {
    let mut found: Vec<i64> = crate::upload::session::list_characters(out)
        .iter()
        .filter_map(|name| {
            let text = fs::read_to_string(out.join(name).join("overview.json")).ok()?;
            let level = serde_json::from_str::<Value>(&text)
                .ok()?
                .get("level")
                .and_then(Value::as_i64)?;
            (level > 0).then(|| crate::world_lua::bracket_of(level))
        })
        .collect();
    found.sort_unstable();
    found.dedup();
    found.truncate(MAX_BRACKETS);
    found
}

/// Writes `bytes` to `path` through a temporary file; true when the file now differs from before.
pub fn write_cache(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        return Ok(false);
    }
    if let Some(dir) = path.parent() {
        fs::create_dir_all(dir)?;
    }
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    fs::write(&tmp, bytes)?;
    fs::rename(&tmp, path).inspect_err(|_| {
        let _ = fs::remove_file(&tmp);
    })?;
    Ok(true)
}

fn whole(v: &Value) -> Option<i64> {
    v.as_i64().or_else(|| {
        v.as_f64()
            .filter(|f| f.is_finite())
            .map(|f| f.round() as i64)
    })
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Credit {
    pub name: String,
    pub url: String,
}

/// One row of the market answer: `[item_id, market_copper, sold_x10 | null, vendor_sell, vendor_buy]`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Item {
    pub id: i64,
    pub market: i64,
    pub sold: Option<i64>,
    pub sell: i64,
    pub buy: i64,
}

/// One recipe of the market answer: `[recipe_spell_id, output_item_id, made_per_craft, [[reagent_item_id, count], ...]]`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Recipe {
    pub spell: i64,
    pub out: i64,
    pub n: i64,
    pub reagents: Vec<[i64; 2]>,
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Market {
    pub scanned_at: Value,
    pub credit: Option<Credit>,
    items: Vec<Vec<Value>>,
    recipes: Vec<Vec<Value>>,
}

impl Market {
    /// Epoch seconds of the newest scan, 0 when the answer gives none.
    pub fn scanned(&self) -> i64 {
        match &self.scanned_at {
            Value::String(text) => {
                chrono::DateTime::parse_from_rfc3339(text).map_or(0, |t| t.timestamp())
            }
            Value::Number(n) => n
                .as_i64()
                .map_or(0, |n| if n > 100_000_000_000 { n / 1000 } else { n }),
            _ => 0,
        }
    }

    pub fn items(&self) -> impl Iterator<Item = Item> + '_ {
        self.items.iter().filter_map(|row| {
            let n = |i: usize| row.get(i).and_then(whole);
            Some(Item {
                id: n(0).filter(|id| *id > 0)?,
                market: n(1).unwrap_or(0).max(0),
                sold: n(2).filter(|v| *v >= 0),
                sell: n(3).unwrap_or(0).max(0),
                buy: n(4).unwrap_or(0).max(0),
            })
        })
    }

    pub fn recipes(&self) -> impl Iterator<Item = Recipe> + '_ {
        self.recipes.iter().filter_map(|row| {
            let n = |i: usize| row.get(i).and_then(whole);
            let reagents = row
                .get(3)
                .and_then(Value::as_array)
                .into_iter()
                .flatten()
                .filter_map(|pair| {
                    let pair = pair.as_array()?;
                    let (id, count) = (whole(pair.first()?)?, whole(pair.get(1)?)?);
                    (id > 0 && count > 0).then_some([id, count])
                })
                .collect();
            Some(Recipe {
                spell: n(0).filter(|v| *v > 0)?,
                out: n(1).filter(|v| *v > 0)?,
                n: n(2).unwrap_or(1).max(1),
                reagents,
            })
        })
    }
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Zone {
    pub map: i64,
    pub deaths: i64,
    pub cells: Vec<[i64; 2]>,
    pub killers: Vec<[i64; 2]>,
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Npc {
    pub npc: i64,
    pub n: i64,
    pub spell: i64,
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct Bracket {
    pub bracket: i64,
    pub zones: Vec<Zone>,
    pub npcs: Vec<Npc>,
}

#[derive(Deserialize, Default, Clone, Debug)]
#[serde(default)]
pub struct World {
    pub days: i64,
    pub brackets: Vec<Bracket>,
}

fn read<T: for<'de> Deserialize<'de>>(path: &Path) -> Option<T> {
    serde_json::from_str(&fs::read_to_string(path).ok()?).ok()
}

pub fn read_market(out: &Path) -> Option<Market> {
    read(&market_path(out))
}

pub fn read_world(out: &Path) -> Option<World> {
    read(&world_path(out))
}
