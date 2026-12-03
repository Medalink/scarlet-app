//! The website's last answers about the market and the world, kept in `<output>/site/` by the app and the command and read
//! by the export for `Market.lua` and `World.lua`.

use serde::Deserialize;
use serde_json::Value;
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, SystemTime};

const FOLDER: &str = "site";
const MARKET_FILE: &str = "market.json";
const WORLD_FILE: &str = "world.json";
const MARKET_ETAG_FILE: &str = "market.etag";
const ARMORY_FILE: &str = "armory.json";
const ARMORY_ETAG_FILE: &str = "armory.etag";
const RENDERS_FOLDER: &str = "renders";
const RENDERS_URL: &str = "/game-art/renders/";
const MAX_BRACKETS: usize = 7;
const MARKET_DAYS: u32 = 7;
const WORLD_DAYS: i64 = 7;
const DAY: Duration = Duration::from_secs(86_400);

static USE_CACHE: AtomicBool = AtomicBool::new(false);

/// Whether the export may use the cached website figures: true only while uploading is on.
pub fn set_use_cache(on: bool) {
    USE_CACHE.store(on, Ordering::Relaxed);
}

/// Deletes the cached website figures, for when uploading is turned off.
pub fn clear(out: &Path) {
    for path in [
        market_path(out),
        world_path(out),
        market_etag_path(out),
        armory_path(out),
        armory_etag_path(out),
    ] {
        let _ = fs::remove_file(path);
    }
    let _ = fs::remove_dir_all(renders_dir(out));
}

fn younger_than(path: &Path, limit: Duration) -> bool {
    fs::metadata(path)
        .and_then(|m| m.modified())
        .ok()
        .and_then(|t| {
            SystemTime::now()
                .duration_since(t)
                .ok()
                .or(Some(Duration::ZERO))
        })
        .is_some_and(|age| age <= limit)
}

/// Marks the cached file as confirmed by the website just now.
pub fn touch(path: &Path) {
    if let Ok(f) = fs::File::options().write(true).open(path) {
        let _ = f.set_modified(SystemTime::now());
    }
}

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

/// The website's armory answer for this install's characters, as it sent it.
pub fn armory_path(out: &Path) -> PathBuf {
    out.join(FOLDER).join(ARMORY_FILE)
}

/// Where the armory answer's `ETag` is kept, beside `armory.json`.
pub fn armory_etag_path(out: &Path) -> PathBuf {
    out.join(FOLDER).join(ARMORY_ETAG_FILE)
}

/// The folder of cached renders the armory answer names, one file per image.
pub fn renders_dir(out: &Path) -> PathBuf {
    out.join(FOLDER).join(RENDERS_FOLDER)
}

/// The file name of a render path the website names (`/game-art/renders/<40 hex>.<png|jpg>`), or None for any other
/// path, so a name is checked before it is joined to a folder.
pub fn render_name(path: &str) -> Option<&str> {
    let name = path.strip_prefix(RENDERS_URL)?;
    let (stem, ext) = name.split_once('.')?;
    let hex = stem.len() == 40 && stem.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'));
    (hex && matches!(ext, "png" | "jpg")).then_some(name)
}

/// The cached render of `path` (a site path as the armory answer gives it), when it is a valid render path and the
/// file is there.
pub fn render_file(out: &Path, path: &str) -> Option<PathBuf> {
    let file = renders_dir(out).join(render_name(path)?);
    file.is_file().then_some(file)
}

/// The level brackets (a level rounded down to a ten) of the characters under `out` that `on` accepts, lowest first,
/// at most seven.
pub fn brackets(out: &Path, on: impl Fn(&str) -> bool) -> Vec<i64> {
    let mut found: Vec<i64> = crate::upload::session::list_characters(out)
        .iter()
        .filter(|name| on(name))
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

/// Writes `bytes` to `path` through a temporary file; true when the file now differs from before. The same bytes
/// leave the file as it is and renew its time.
pub fn write_cache(path: &Path, bytes: &[u8]) -> std::io::Result<bool> {
    if fs::read(path).is_ok_and(|old| old == bytes) {
        touch(path);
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

/// The cached market answer; None unless uploading is on and the website confirmed it in the last seven days.
pub fn read_market(out: &Path) -> Option<Market> {
    let path = market_path(out);
    if !USE_CACHE.load(Ordering::Relaxed) || !younger_than(&path, DAY * MARKET_DAYS) {
        return None;
    }
    read(&path)
}

/// The cached world answer; None unless uploading is on and the website confirmed it within twice its `days`.
pub fn read_world(out: &Path) -> Option<World> {
    let path = world_path(out);
    if !USE_CACHE.load(Ordering::Relaxed) {
        return None;
    }
    let world: World = read(&path)?;
    let days = if world.days > 0 {
        world.days
    } else {
        WORLD_DAYS
    };
    younger_than(
        &path,
        DAY * u32::try_from(days.saturating_mul(2)).unwrap_or(u32::MAX),
    )
    .then_some(world)
}
