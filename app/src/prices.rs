//! What an item is worth today. The website's value comes over the install's signed request, in
//! batches, and the last answer is kept in the app's settings folder so the Professions view opens at
//! once and works offline. Without a website value an item takes the newest auction price the player
//! saw, then the vendor price on the player's own lines. With uploading off, or before this install
//! has registered, nothing here makes a network request.

use crate::commands::{blocking, with_store};
use crate::feats::registered_session;
use crate::settings;
use crate::store::Store;
use crate::upload::open_url;
use scarlet::part::sales_rows::vendor_asks;
use scarlet::upload::session::Session;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use tauri::AppHandle;

pub mod basis;
pub mod book;
mod days;

const BATCH: usize = 500;
const FILE: &str = "item-values.json";

/// Where a value comes from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Source {
    /// The website's market value.
    Market,
    /// The website's vendor price, for an item the market has no value for.
    SiteVendor,
    /// The newest auction price the player saw.
    Seen,
    /// The vendor sell price on the player's own lines.
    OwnVendor,
}

#[derive(Clone, Copy, Debug, Serialize)]
pub struct Value {
    pub copper: i64,
    pub source: Source,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Credit {
    pub name: String,
    pub url: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Entry {
    copper: i64,
    from: Source,
}

/// The website's last answer, as kept on disk.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Site {
    scanned_at: Option<String>,
    credit: Option<Credit>,
    /// When the app read it, in milliseconds.
    read_at: i64,
    values: BTreeMap<i64, Entry>,
    /// The lowest price a vendor asked for one of an item, whether or not the item has a value.
    #[serde(default)]
    asks: BTreeMap<i64, i64>,
}

/// What the player's own lines say, by item: the newest auction price seen, the newest vendor price and the lowest
/// price a vendor asked.
#[derive(Default)]
pub struct Local {
    seen: HashMap<i64, i64>,
    vendor: HashMap<i64, i64>,
    asks: HashMap<i64, i64>,
}

impl Local {
    pub fn build(st: &Store) -> Local {
        let mut seen: HashMap<i64, (i64, i64)> = HashMap::new();
        for price in st.lifetimes.iter().flat_map(|life| &life.prices) {
            if price.copper > 0 && seen.get(&price.item).is_none_or(|(_, at)| price.at > *at) {
                seen.insert(price.item, (price.copper, price.at));
            }
        }
        let mut vendor = HashMap::new();
        let mut asks: HashMap<i64, i64> = HashMap::new();
        for row in &st.events {
            if row.code == "VS" {
                for (id, each) in vendor_asks(&row.fields) {
                    let lowest = asks.entry(id).or_insert(each);
                    *lowest = (*lowest).min(each);
                }
                continue;
            }
            let sold = match (row.code.as_str(), row.fields.as_slice()) {
                ("II", [id, _, _, _, _, _, price, ..]) => Some((id, price)),
                ("I", [id, delta, place, _, price, ..])
                    if place == "v" && delta.starts_with('-') =>
                {
                    Some((id, price))
                }
                _ => None,
            };
            if let Some((id, price)) = sold
                && let (Ok(id), Ok(price)) = (id.parse::<i64>(), price.parse::<i64>())
                && price > 0
            {
                vendor.insert(id, price);
            }
        }
        Local {
            seen: seen.into_iter().map(|(k, (c, _))| (k, c)).collect(),
            vendor,
            asks,
        }
    }
}

/// What a reagent costs per unit, and whether a vendor sets it.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Cost {
    pub copper: i64,
    pub vendor: bool,
}

fn ask_of(item: i64, site: &Site, local: &Local) -> Option<i64> {
    site.asks
        .get(&item)
        .into_iter()
        .chain(local.asks.get(&item))
        .copied()
        .min()
}

fn vendor_value(item: i64, site: &Site, local: &Local) -> Option<Value> {
    match site.values.get(&item) {
        Some(e) if e.from == Source::SiteVendor => Some(Value {
            copper: e.copper,
            source: Source::SiteVendor,
        }),
        _ => local.vendor.get(&item).map(|copper| Value {
            copper: *copper,
            source: Source::OwnVendor,
        }),
    }
}

fn cheapest(value: Option<i64>, ask: Option<i64>) -> Option<Cost> {
    match (value, ask) {
        (Some(value), Some(ask)) if ask < value => Some(Cost {
            copper: ask,
            vendor: true,
        }),
        (Some(value), _) => Some(Cost {
            copper: value,
            vendor: false,
        }),
        (None, Some(ask)) => Some(Cost {
            copper: ask,
            vendor: true,
        }),
        (None, None) => None,
    }
}

/// An item's value: the website's, else a price the player saw, else the vendor's, else none.
pub fn value_of(item: i64, site: &Site, local: &Local) -> Option<Value> {
    if let Some(e) = site.values.get(&item) {
        return Some(Value {
            copper: e.copper,
            source: e.from,
        });
    }
    if let Some(copper) = local.seen.get(&item) {
        return Some(Value {
            copper: *copper,
            source: Source::Seen,
        });
    }
    local.vendor.get(&item).map(|copper| Value {
        copper: *copper,
        source: Source::OwnVendor,
    })
}

fn file() -> PathBuf {
    settings::config_dir().join(FILE)
}

static SITE: Mutex<Option<Arc<Site>>> = Mutex::new(None);

/// The website's last answer: in memory once read, else the file, else empty.
pub fn site() -> Arc<Site> {
    let mut held = SITE.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(done) = held.as_ref() {
        return done.clone();
    }
    let read = std::fs::read_to_string(file())
        .ok()
        .and_then(|text| serde_json::from_str::<Site>(&text).ok())
        .unwrap_or_default();
    let read = Arc::new(read);
    *held = Some(read.clone());
    read
}

fn keep(site: Site) {
    if let Ok(text) = serde_json::to_string(&site) {
        let _ = std::fs::write(file(), text);
    }
    *SITE.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(site));
}

/// What the page says about the prices it was drawn with.
#[derive(Serialize)]
pub struct PriceInfo {
    /// When the website scanned the market, as it said.
    pub scanned_at: Option<String>,
    pub credit: Option<Credit>,
    /// How many items have a website value.
    pub from_site: usize,
    /// When the app last read the website, in milliseconds; 0 when it never has.
    pub read_at: i64,
}

pub fn info(site: &Site) -> PriceInfo {
    PriceInfo {
        scanned_at: site.scanned_at.clone(),
        credit: site.credit.clone(),
        from_site: site.values.len(),
        read_at: site.read_at,
    }
}

fn answer(json: &serde_json::Value, into: &mut Site) -> Option<()> {
    for v in json.get("values")?.as_array()? {
        let Some(item) = v["item_id"].as_i64() else {
            continue;
        };
        if let Some(ask) = v["vendor_buy"].as_i64().filter(|ask| *ask > 0) {
            into.asks.insert(item, ask);
        }
        let Some(copper) = v["copper"].as_i64() else {
            continue;
        };
        let from = match v["from"].as_str() {
            Some("market") => Source::Market,
            Some("vendor") => Source::SiteVendor,
            _ => continue,
        };
        into.values.insert(item, Entry { copper, from });
    }
    Some(())
}

fn fetch(sess: &mut Session, ids: &[i64]) -> Option<Site> {
    let mut got = Site {
        read_at: chrono::Utc::now().timestamp_millis(),
        ..Site::default()
    };
    for (n, chunk) in ids.chunks(BATCH).enumerate() {
        let json = sess.item_values(chunk).ok()?;
        answer(&json, &mut got)?;
        if n == 0 {
            got.scanned_at = json["scanned_at"].as_str().map(str::to_string);
            got.credit = serde_json::from_value(json["credit"].clone()).ok();
        }
    }
    Some(got)
}

/// Reads today's values from the website and keeps them, then the day values the page has not got; the answer says
/// what the page now holds.
#[tauri::command]
pub async fn prices_refresh(app: AppHandle) -> PriceInfo {
    let wants = blocking({
        let app = app.clone();
        move || with_store(&app, crate::professions::price_ids)
    })
    .await;
    blocking(move || {
        if !wants.ids.is_empty()
            && let Some(mut sess) = registered_session().ok().flatten()
        {
            if let Some(got) = fetch(&mut sess, &wants.ids) {
                keep(got);
            }
            if let Some(earliest) = wants.earliest.and_then(utc_day) {
                days::refresh(&mut sess, &wants.ids, earliest, utc_today());
            }
        }
        info(&site())
    })
    .await
}

/// The UTC day of a time in milliseconds.
pub fn utc_day(ms: i64) -> Option<chrono::NaiveDate> {
    chrono::DateTime::from_timestamp_millis(ms).map(|t| t.date_naive())
}

pub fn utc_today() -> chrono::NaiveDate {
    chrono::Utc::now().date_naive()
}

/// What the page holds, with no request.
#[tauri::command]
pub async fn prices_info() -> PriceInfo {
    blocking(|| info(&site())).await
}

/// Opens the address the website credited its prices to, in the default browser.
#[tauri::command]
pub async fn open_prices_credit() -> Result<(), String> {
    blocking(|| {
        let credit = site().credit.clone().ok_or("The prices name no source.")?;
        open_url(&credit.url)
    })
    .await
}

/// The value of each of `ids` that has one, with where it comes from.
#[tauri::command]
pub async fn item_values_get(app: AppHandle, ids: Vec<i64>) -> HashMap<i64, Value> {
    blocking(move || {
        let site = site();
        with_store(&app, |st| {
            let local = st.local_prices();
            ids.into_iter()
                .filter_map(|id| Some((id, value_of(id, &site, local)?)))
                .collect()
        })
    })
    .await
}

#[derive(Serialize)]
pub struct Day {
    pub day: String,
    pub copper: i64,
}

/// An item's website value on each of the last 30 days, or none when the website has no history for it.
#[tauri::command]
pub async fn item_value_days(item: i64) -> Vec<Day> {
    blocking(move || {
        let Some(mut sess) = registered_session().ok().flatten() else {
            return vec![];
        };
        let Ok(json) = sess.item_value_days(item) else {
            return vec![];
        };
        json["days"]
            .as_array()
            .into_iter()
            .flatten()
            .filter_map(|d| {
                Some(Day {
                    day: d["day"].as_str()?.to_string(),
                    copper: d["copper"].as_i64()?,
                })
            })
            .collect()
    })
    .await
}
