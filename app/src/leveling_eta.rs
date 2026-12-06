//! The Leveling tab's level estimate under the player's own tuning: the same fit and targets as the Overview
//! estimate, over the levels, hours and rested XP the player picks.

use crate::commands::{blocking, chosen_char, overview_of, with_store};
use crate::store::Row;
use scarlet::overview::{EtaExtras, EtaTuning, LevelBuffs, TENT_POOL_SHARE};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::AppHandle;

const FOOD_AURAS: &[&str] = &[
    "1248406", "1248421", "1248422", "1248420", "1249519", "1249520", "1249521", "1249926",
    "1249927", "1249523", "1248688", "1249907", "1319310", "1243969",
];
const WELL_FED_XP_PERCENT: f64 = 5.0;
const BOOSTED_REST_SPELL: &str = "1229451";
const WELL_RESTED_SPELL: &str = "1225478";

/// One target level: the seconds of play to reach it and the date in epoch seconds (0 when the pace does not
/// reach it within the estimate's range).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EtaRow {
    level: i64,
    secs: i64,
    date: i64,
}

/// An estimate. `growth` is the pace's rise per level as a fraction (0.05 is 5% a level); `hours_per_day` is what
/// the dates use and `own_hours_per_day` the character's own over its last 14 days. The rest echoes what the
/// buff switches assumed: shares are fractions of the levels the pace was fitted to, `food_points` is the XP food's
/// kill XP boost in percent (the client's fixed 5, None before a Well Fed aura gain) and `tent_percent` the share
/// of a level the tent tops the rested pool up to.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelingEta {
    targets: Vec<EtaRow>,
    xp_h: f64,
    growth: f64,
    hours_per_day: f64,
    own_hours_per_day: f64,
    levels_used: i64,
    kill_share: f64,
    rested_share: f64,
    food_uptime: f64,
    food_points: Option<f64>,
    tent_percent: f64,
}

/// What one level's lines held of the buffs: rested bonus XP, seconds the XP food was on, Boosted Rest gains,
/// camp visits and seconds at camp.
#[derive(Default, Clone, Copy)]
pub struct LevelBuff {
    pub rested: i64,
    pub food_secs: i64,
    pub tent_boosts: i64,
    pub camp_visits: i64,
    pub camp_secs: i64,
}

/// The buffs of one character's lines: by level, and whether Well Fed is on after the last line. `food_points` is
/// the XP food's kill XP boost in percent (the client's fixed 5), `Some` once a Well Fed aura gain was recorded.
#[derive(Default)]
pub struct Buffs {
    pub levels: BTreeMap<u32, LevelBuff>,
    pub food_points: Option<f64>,
    pub well_rested: bool,
}

fn add_span(ms: &mut BTreeMap<u32, i64>, level: u32, from: Option<i64>, to: i64) {
    if let Some(from) = from.filter(|f| level > 0 && to > *f) {
        *ms.entry(level).or_default() += to - from;
    }
}

/// The buffs of a character's rows in order, with levels followed through its `S` and `L` lines as `afk_by_level` does.
pub fn buffs_of<'a>(rows: impl IntoIterator<Item = &'a Row>) -> Buffs {
    let mut out = Buffs::default();
    let mut food_ms: BTreeMap<u32, i64> = BTreeMap::new();
    let mut level = 0u32;
    let mut food: Option<i64> = None;
    let mut food_spell: Option<&'static str> = None;
    let mut last = 0i64;
    for r in rows {
        let f = |i: usize| r.fields.get(i).map_or("", String::as_str);
        let field = |i: usize| f(i).parse::<u32>().ok();
        match r.code.as_str() {
            "S" => {
                add_span(&mut food_ms, level, food.take(), last);
                level = field(3).unwrap_or(0);
                out.well_rested = false;
            }
            "L" => {
                if food.is_some() {
                    add_span(&mut food_ms, level, food.replace(r.ms), r.ms);
                }
                level = field(0).unwrap_or(level);
            }
            "ES" => add_span(&mut food_ms, level, food.take(), r.ms),
            "XR" if level > 0 => {
                out.levels.entry(level).or_default().rested += f(0).parse::<i64>().unwrap_or(0);
            }
            "A" => {
                let gained = f(0) == "1";
                let food_spell_of_line = FOOD_AURAS.iter().find(|id| **id == f(1)).copied();
                match (food_spell_of_line, gained) {
                    (Some(id), true) => {
                        if food.is_none() {
                            food = Some(r.ms);
                            food_spell = Some(id);
                        }
                        out.food_points = Some(WELL_FED_XP_PERCENT);
                    }
                    (Some(id), false) if food_spell == Some(id) => {
                        add_span(&mut food_ms, level, food.take(), r.ms);
                        food_spell = None;
                    }
                    _ => {}
                }
                match (f(1), gained) {
                    (BOOSTED_REST_SPELL, true) if f(5) != "s" && level > 0 => {
                        out.levels.entry(level).or_default().tent_boosts += 1;
                    }
                    (WELL_RESTED_SPELL, _) => out.well_rested = gained,
                    _ => {}
                }
            }
            "CP" if level > 0 => {
                if f(0) == "1" {
                    if f(2) != "1" {
                        out.levels.entry(level).or_default().camp_visits += 1;
                    }
                } else {
                    let secs = f(1).parse::<f64>().map_or(0, |s| s.max(0.0).round() as i64);
                    out.levels.entry(level).or_default().camp_secs += secs;
                }
            }
            _ => {}
        }
        last = r.ms;
    }
    add_span(&mut food_ms, level, food.take(), last);
    for (n, ms) in food_ms {
        out.levels.entry(n).or_default().food_secs = ms / 1000;
    }
    out
}

/// The seconds spent AFK on each level, from the `AFK` lines between a character's `S`/`L` and `ES` lines.
pub fn afk_by_level<'a>(rows: impl IntoIterator<Item = &'a Row>) -> BTreeMap<u32, i64> {
    let mut ms: BTreeMap<u32, i64> = BTreeMap::new();
    let mut level = 0u32;
    let mut since: Option<i64> = None;
    let mut last = 0i64;
    let mut close = |level: u32, from: Option<i64>, to: i64| {
        if let Some(from) = from.filter(|f| level > 0 && to > *f) {
            *ms.entry(level).or_default() += to - from;
        }
    };
    for r in rows {
        let field = |i: usize| r.fields.get(i).and_then(|f| f.parse::<u32>().ok());
        match r.code.as_str() {
            "S" => {
                close(level, since.take(), last);
                level = field(3).unwrap_or(0);
            }
            "L" => {
                if since.is_some() {
                    close(level, since.replace(r.ms), r.ms);
                }
                level = field(0).unwrap_or(level);
            }
            "AFK" => match r.fields.first().map(String::as_str) {
                Some("1") => {
                    since.get_or_insert(r.ms);
                }
                _ => close(level, since.take(), r.ms),
            },
            "ES" => close(level, since.take(), r.ms),
            _ => {}
        }
        last = r.ms;
    }
    close(level, since.take(), last);
    ms.into_iter().map(|(n, v)| (n, v / 1000)).collect()
}

/// The estimate for the chosen character under `tuning`; None when the character is unknown, is not leveling or has
/// too few complete levels for the window chosen.
#[tauri::command]
pub async fn leveling_eta(
    app: AppHandle,
    ch: Option<String>,
    tuning: EtaTuning,
) -> Option<LevelingEta> {
    blocking(move || {
        with_store(&app, |st| {
            let c = chosen_char(st, ch)?;
            let (_, ov) = overview_of(st, c)?;
            let buffs = buffs_of(st.events.iter().filter(|r| r.ch == c));
            let extras = EtaExtras {
                afk: afk_by_level(st.events.iter().filter(|r| r.ch == c)),
                rested: ov.rested.as_ref().map_or(0, |r| r.x),
                buffs: buffs
                    .levels
                    .iter()
                    .map(|(n, b)| {
                        (
                            *n,
                            LevelBuffs {
                                rested: b.rested,
                                food_secs: b.food_secs,
                            },
                        )
                    })
                    .collect(),
                food_points: buffs.food_points,
            };
            let now = std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map_or(0, |d| d.as_secs() as i64);
            let plan = ov.eta_tuned(now, &tuning, &extras).ok()?;
            Some(LevelingEta {
                targets: plan
                    .targets
                    .into_iter()
                    .map(|t| EtaRow {
                        level: t.level,
                        secs: t.secs.round() as i64,
                        date: t.date.unwrap_or(0),
                    })
                    .collect(),
                xp_h: plan.xp_h,
                growth: plan.slope.exp_m1(),
                hours_per_day: plan.day_secs / 3600.0,
                own_hours_per_day: plan.own_day_secs / 3600.0,
                levels_used: plan.levels_used as i64,
                kill_share: plan.figures.kill_share,
                rested_share: plan.figures.rested_share,
                food_uptime: plan.figures.food_uptime,
                food_points: plan.figures.food_points,
                tent_percent: TENT_POOL_SHARE * 100.0,
            })
        })
    })
    .await
}
