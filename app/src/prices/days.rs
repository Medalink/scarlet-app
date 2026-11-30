//! What items were worth on each past UTC day. The website answers a day value for every day from a start day to
//! yesterday, 200 items to a call. A day that is over does not change, so the answers are kept beside the
//! item values and a refresh asks only from the newest day held; that day is answered again and replaces the held
//! one. Today is never kept: the value of today is today's value.

use crate::settings;
use chrono::NaiveDate;
use scarlet::upload::session::Session;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};

const BATCH: usize = 200;
const FILE: &str = "item-day-values.json";

/// One item's day values as the website last answered them.
#[derive(Clone, Serialize, Deserialize)]
pub struct DayItem {
    /// The first day a market priced the item; none when no market has, so its value is the vendor's every day.
    pub first: Option<String>,
    /// The earliest day asked for, which the held days cover from.
    pub from: String,
    /// The newest day held.
    pub to: String,
    pub days: BTreeMap<String, i64>,
}

/// Every item the website was asked about. An item no day values came back for is held with no days, so it is not
/// asked for again from the start.
#[derive(Clone, Default, Serialize, Deserialize)]
pub struct Days {
    /// The first day any market has a price for.
    pub recorded_from: Option<String>,
    pub items: BTreeMap<i64, DayItem>,
}

fn file() -> PathBuf {
    settings::config_dir().join(FILE)
}

static HELD: Mutex<Option<Arc<Days>>> = Mutex::new(None);

/// The day values held: in memory once read, else the file, else none.
pub fn held() -> Arc<Days> {
    let mut held = HELD.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(done) = held.as_ref() {
        return done.clone();
    }
    let read = std::fs::read_to_string(file())
        .ok()
        .and_then(|text| serde_json::from_str::<Days>(&text).ok())
        .unwrap_or_default();
    let read = Arc::new(read);
    *held = Some(read.clone());
    read
}

fn keep(days: Days) {
    if let Ok(text) = serde_json::to_string(&days) {
        let _ = std::fs::write(file(), text);
    }
    *HELD.lock().unwrap_or_else(|e| e.into_inner()) = Some(Arc::new(days));
}

fn label(day: NaiveDate) -> String {
    day.format("%Y-%m-%d").to_string()
}

/// The ids to ask for, by the day to ask from. An item held from `earliest` or before is asked from its newest day
/// held; any other from `earliest`.
fn asks(held: &Days, ids: &[i64], earliest: &str) -> BTreeMap<String, Vec<i64>> {
    let mut by_from: BTreeMap<String, Vec<i64>> = BTreeMap::new();
    for &id in ids {
        let from = match held.items.get(&id) {
            Some(item) if item.from.as_str() <= earliest => item.to.clone(),
            _ => earliest.to_string(),
        };
        by_from.entry(from).or_default().push(id);
    }
    by_from
}

/// Puts one answer into `into`: for every id asked, the days it came back with, and the range now held.
fn take(json: &serde_json::Value, ids: &[i64], from: &str, into: &mut Days) -> Option<()> {
    let to = json["to"].as_str()?;
    for &id in ids {
        let item = into.items.entry(id).or_insert_with(|| DayItem {
            first: None,
            from: from.to_string(),
            to: to.to_string(),
            days: BTreeMap::new(),
        });
        if from < item.from.as_str() {
            item.from = from.to_string();
        }
        item.to = to.to_string();
    }
    if let Some(recorded) = json.get("recorded_from") {
        into.recorded_from = recorded.as_str().map(str::to_string);
    }
    for answered in json["items"].as_array()? {
        let Some(item) = answered["item_id"]
            .as_i64()
            .and_then(|id| into.items.get_mut(&id))
        else {
            continue;
        };
        item.first = answered["first"].as_str().map(str::to_string);
        for pair in answered["days"].as_array().into_iter().flatten() {
            if let (Some(day), Some(copper)) = (pair[0].as_str(), pair[1].as_i64()) {
                item.days.insert(day.to_string(), copper);
            }
        }
    }
    Some(())
}

/// Asks the website for the day values of `ids` from `earliest` to yesterday, only for what is not held, and keeps
/// what came back. A failed call keeps what is held, and the calls before it.
pub fn refresh(sess: &mut Session, ids: &[i64], earliest: NaiveDate, today: NaiveDate) {
    let yesterday = today.pred_opt().unwrap_or(today);
    if ids.is_empty() || earliest > yesterday {
        return;
    }
    let mut days = (*held()).clone();
    let mut changed = false;
    'asking: for (from, group) in asks(&days, ids, &label(earliest)) {
        for chunk in group.chunks(BATCH) {
            let Ok(json) = sess.item_value_days_from(chunk, &from) else {
                break 'asking;
            };
            if take(&json, chunk, &from, &mut days).is_none() {
                break 'asking;
            }
            changed = true;
        }
    }
    if changed {
        keep(days);
    }
}
