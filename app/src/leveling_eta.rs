//! The Leveling tab's level estimate under the player's own tuning: the same fit and targets as the Overview
//! estimate, over the levels, hours and rested XP the player picks.

use crate::commands::{blocking, chosen_char, overview_of, with_store};
use crate::store::Row;
use scarlet::overview::{EtaExtras, EtaTuning};
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::AppHandle;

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
/// the dates use and `own_hours_per_day` the character's own over its last 14 days.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LevelingEta {
    targets: Vec<EtaRow>,
    xp_h: f64,
    growth: f64,
    hours_per_day: f64,
    own_hours_per_day: f64,
    levels_used: i64,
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
            let extras = EtaExtras {
                afk: afk_by_level(st.events.iter().filter(|r| r.ch == c)),
                rested: ov.rested.as_ref().map_or(0, |r| r.x),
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
            })
        })
    })
    .await
}
