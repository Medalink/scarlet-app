//! The Digest view: a character's week against the week before, and its journey book by level band, all counted
//! from the player's own lines through the same aggregator the Stats page uses. The superlatives are `digest_book`.

use crate::agg::Agg;
use crate::commands::{blocking, with_store};
use crate::digest_book::{self, Named, Superlatives};
use crate::store::Store;
use chrono::{Days, Local, TimeZone};
use scarlet::events::Deaths;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use tauri::AppHandle;

/// The recording's distance unit is the yard.
pub const YARDS_PER_MILE: f64 = 1760.0;
const MS_PER_WEEK: i64 = 7 * 86_400_000;
const BAND_WIDTH: i64 = 10;
const LAST_BAND: usize = 5;
const LEVEL_CAP: i64 = 60;
const TOP_ZONES: usize = 5;
const TOP_NAMES: usize = 3;

pub fn miles(yards: i64) -> f64 {
    yards as f64 / YARDS_PER_MILE
}

pub fn field(fields: &[String], i: usize) -> &str {
    fields.get(i).map_or("", String::as_str)
}

/// What one stretch of play adds up to. Distances are in miles, time in seconds, money in copper.
#[derive(Serialize, Default)]
pub struct Totals {
    secs: i64,
    levels: u64,
    kills: u64,
    deaths: u64,
    gold_in: i64,
    gold_out: i64,
    quests: u64,
    walked_mi: f64,
    mounted_mi: f64,
    flown_mi: f64,
    swum_mi: f64,
    jumps: u64,
    shots: u64,
    pins: u64,
}

impl Totals {
    fn of(a: &Agg, secs: i64) -> Totals {
        Totals {
            secs,
            levels: a.levels,
            kills: a.kills,
            deaths: a.deaths,
            gold_in: a.earned,
            gold_out: a.spent,
            quests: a.completed,
            walked_mi: miles(a.foot_yd + a.walk_yd),
            mounted_mi: miles(a.mount_yd),
            flown_mi: miles(a.fly_yd),
            swum_mi: miles(a.swim_yd),
            jumps: a.jumps,
            shots: a.screenshots,
            pins: a.pins,
        }
    }
}

#[derive(Serialize)]
pub struct WeekView {
    name: String,
    from: i64,
    to: i64,
    now: Totals,
    before: Totals,
}

fn week_edge(from: i64, weeks_later: i64) -> i64 {
    let days = Days::new(7 * weeks_later.unsigned_abs());
    Local
        .timestamp_millis_opt(from)
        .single()
        .and_then(|d| {
            if weeks_later < 0 {
                d.checked_sub_days(days)
            } else {
                d.checked_add_days(days)
            }
        })
        .map_or(from + weeks_later * MS_PER_WEEK, |d| d.timestamp_millis())
}

fn played_ms(st: &Store, ch: u32, from: i64, to: i64) -> i64 {
    st.sessions
        .iter()
        .filter(|s| s.ch == ch)
        .map(|s| (s.end.min(to) - s.start.max(from)).max(0))
        .sum()
}

fn period(st: &Store, ch: u32, from: i64, to: i64) -> Totals {
    let first = st.events.partition_point(|r| r.ms < from);
    let mut agg = Agg::new();
    for r in st.events[first..]
        .iter()
        .take_while(|r| r.ms < to)
        .filter(|r| r.ch == ch)
    {
        agg.apply(ch, &r.code, &r.fields, r.ms);
    }
    Totals::of(&agg, played_ms(st, ch, from, to) / 1000)
}

/// The week that starts at `from` (local Monday midnight, ms) against the week before it.
#[tauri::command]
pub async fn digest_week(app: AppHandle, ch: Option<String>, from: i64) -> Option<WeekView> {
    blocking(move || {
        with_store(&app, |st| {
            let c = st.char_index(ch.as_deref()?)?;
            let (before, to) = (week_edge(from, -1), week_edge(from, 1));
            Some(WeekView {
                name: st.chars.get(c as usize)?.clone(),
                from,
                to,
                now: period(st, c, from, to),
                before: period(st, c, before, from),
            })
        })
    })
    .await
}

#[derive(Serialize)]
pub struct Chapter {
    from_level: i64,
    to_level: i64,
    #[serde(flatten)]
    totals: Totals,
    zones: Vec<Named>,
    companions: Vec<Named>,
    camps: u64,
    camp_secs: i64,
    emotes: i64,
    emote_top: Vec<Named>,
    words: Vec<Named>,
    killers: Vec<Named>,
    trades: u64,
}

#[derive(Serialize)]
pub struct JourneyView {
    name: String,
    chapters: Vec<Chapter>,
    superlatives: Superlatives,
}

#[derive(Default)]
struct Band {
    agg: Agg,
    ms: i64,
    camp_ms: i64,
    zone_ms: BTreeMap<String, i64>,
    mate_ms: BTreeMap<String, i64>,
    killers: BTreeMap<String, i64>,
}

fn add_ms(times: &mut BTreeMap<String, i64>, name: &str, ms: i64) {
    match times.get_mut(name) {
        Some(total) => *total += ms,
        None => {
            times.insert(name.to_string(), ms);
        }
    }
}

fn band_of(level: i64) -> usize {
    ((level / BAND_WIDTH) as usize).min(LAST_BAND)
}

fn chapter(band: usize, b: &Band) -> Chapter {
    let a = &b.agg;
    let zones = b.zone_ms.iter().map(|(k, v)| (k.clone(), v / 1000));
    Chapter {
        from_level: (band as i64 * BAND_WIDTH).max(1),
        to_level: if band == LAST_BAND {
            LEVEL_CAP
        } else {
            band as i64 * BAND_WIDTH + BAND_WIDTH - 1
        },
        totals: Totals::of(a, b.ms / 1000),
        zones: digest_book::ranked(zones, TOP_ZONES),
        companions: digest_book::ranked(
            b.mate_ms.iter().map(|(k, v)| (k.clone(), v / 1000)),
            TOP_NAMES,
        ),
        camps: a.camps,
        camp_secs: b.camp_ms / 1000,
        emotes: a.emotes as i64,
        emote_top: digest_book::ranked(
            a.emote_uses.iter().map(|(k, v)| (k.clone(), *v)),
            TOP_NAMES,
        ),
        words: digest_book::ranked(a.words.iter().map(|(k, v)| (k.clone(), *v)), TOP_NAMES),
        killers: digest_book::ranked(b.killers.iter().map(|(k, v)| (k.clone(), *v)), TOP_NAMES),
        trades: a.trades,
    }
}

fn journey(st: &Store, ch: u32) -> (Vec<Chapter>, Agg) {
    let mut bands: BTreeMap<usize, Band> = BTreeMap::new();
    let mut whole = Agg::new();
    let mut blows = Deaths::default();
    let (mut level, mut open, mut prev) = (0_i64, false, 0_i64);
    let (mut zone, mut camping) = (String::new(), false);
    let own = st.own_names();
    let mut mates: BTreeSet<String> = BTreeSet::new();
    for r in st.events.iter().filter(|r| r.ch == ch) {
        if r.code == "S" {
            open = false;
        }
        if open && level > 0 {
            let b = bands.entry(band_of(level)).or_default();
            let gap = (r.ms - prev).max(0);
            b.ms += gap;
            if camping {
                b.camp_ms += gap;
            }
            if !zone.is_empty() {
                add_ms(&mut b.zone_ms, &zone, gap);
            }
            for mate in &mates {
                add_ms(&mut b.mate_ms, mate, gap);
            }
        }
        prev = r.ms;
        match r.code.as_str() {
            "S" => {
                open = true;
                zone.clear();
                camping = false;
                mates.clear();
                level = field(&r.fields, 3).parse().unwrap_or(level);
            }
            "ES" => {
                open = false;
                camping = false;
                mates.clear();
            }
            "Z" => {
                let name = field(&r.fields, 4);
                if !name.is_empty() {
                    zone = name.to_string();
                }
            }
            "CP" => camping = field(&r.fields, 0) == "1",
            "GM" => {
                let name = field(&r.fields, 1);
                if !own.iter().any(|o| o == name) {
                    match field(&r.fields, 0) {
                        "1" => {
                            mates.insert(name.to_string());
                        }
                        "0" => {
                            mates.remove(name);
                        }
                        _ => {}
                    }
                }
            }
            _ => {}
        }
        whole.apply(ch, &r.code, &r.fields, r.ms);
        if level > 0 {
            let b = bands.entry(band_of(level)).or_default();
            b.agg.apply(ch, &r.code, &r.fields, r.ms);
            if r.code == "DR"
                && field(&r.fields, 4) == "1"
                && blows.killing_blow(r.ms)
                && let Some(name) = digest_book::killer(st, &r.fields).map(|k| k.name)
            {
                *b.killers.entry(name).or_default() += 1;
            }
        }
        if r.code == "L" {
            level = field(&r.fields, 0).parse().unwrap_or(level);
        }
    }
    let chapters = bands.iter().map(|(i, b)| chapter(*i, b)).collect();
    (chapters, whole)
}

/// The chapters of the character's journey by level band, and its superlatives.
#[tauri::command]
pub async fn digest_journey(app: AppHandle, ch: Option<String>) -> Option<JourneyView> {
    blocking(move || {
        with_store(&app, |st| {
            let c = st.char_index(ch.as_deref()?)?;
            let (chapters, whole) = journey(st, c);
            Some(JourneyView {
                name: st.chars.get(c as usize)?.clone(),
                chapters,
                superlatives: digest_book::superlatives(st, c, &whole),
            })
        })
    })
    .await
}
