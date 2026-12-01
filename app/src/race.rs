//! The leveling race: for each picked character the level, the gold balance and the experience by source against the
//! time played, so characters of different dates line up on one axis.

use crate::commands::{blocking, with_store};
use crate::store::{Row, Store};
use scarlet::events::Deaths;
use scarlet::overview::{Ev, balances};
use serde::Serialize;
use tauri::AppHandle;

const GOLD_POINTS: usize = 300;

type Mark = (i64, i64, i64);

#[derive(Serialize)]
pub struct RaceCharacter {
    character: String,
    class_file: String,
    level: i64,
    hardcore: bool,
}

#[derive(Serialize)]
pub struct RaceLine {
    character: String,
    class_file: String,
    hardcore: bool,
    estimated: bool,
    start: Option<Mark>,
    end: Option<Mark>,
    dings: Vec<Mark>,
    deaths: Vec<Mark>,
    gold: Vec<(i64, i64)>,
    xp_by_source: Vec<(String, i64)>,
}

struct Anchor {
    ms: i64,
    total: i64,
    recorded: i64,
}

struct Sample<'a> {
    row: &'a Row,
    recorded: i64,
}

fn num(fields: &[String], at: usize) -> Option<i64> {
    fields.get(at)?.parse().ok()
}

fn is_hardcore(rows: &[&Row]) -> bool {
    rows.iter().any(|r| {
        r.code == "GR" && matches!(r.fields.get(1).map(String::as_str), Some("1" | "true"))
    })
}

fn class_of(rows: &[&Row]) -> String {
    rows.iter()
        .rev()
        .find(|r| r.code == "S")
        .and_then(|r| r.fields.get(1))
        .cloned()
        .unwrap_or_default()
}

fn level_of(rows: &[&Row]) -> i64 {
    rows.iter()
        .rev()
        .find_map(|r| match r.code.as_str() {
            "L" => num(&r.fields, 0),
            "S" => num(&r.fields, 3),
            _ => None,
        })
        .unwrap_or(0)
}

fn rows_of(st: &Store, ch: u32) -> Vec<&Row> {
    st.events.iter().filter(|r| r.ch == ch).collect()
}

fn sampled<'a>(rows: &[&'a Row]) -> Vec<Sample<'a>> {
    let mut closed = 0i64;
    let mut open: Option<i64> = None;
    let mut last = 0i64;
    let mut out = Vec::with_capacity(rows.len());
    for &row in rows {
        match row.code.as_str() {
            "S" => {
                if let Some(from) = open {
                    closed += last - from;
                }
                open = Some(row.ms);
            }
            "ES" => {
                if let Some(from) = open.take() {
                    closed += row.ms - from;
                }
            }
            _ => {}
        }
        last = row.ms;
        let running = open.map_or(0, |from| row.ms - from);
        out.push(Sample {
            row,
            recorded: (closed + running) / 1000,
        });
    }
    out
}

fn played_at(anchors: &[Anchor], ms: i64, recorded: i64) -> i64 {
    let before = anchors.partition_point(|a| a.ms <= ms);
    match anchors.get(before.saturating_sub(1)) {
        Some(a) => (a.total + recorded - a.recorded).max(0),
        None => recorded,
    }
}

fn thinned(points: Vec<(i64, i64)>) -> Vec<(i64, i64)> {
    if points.len() <= GOLD_POINTS {
        return points;
    }
    let step = points.len().div_ceil(GOLD_POINTS);
    let last = points.len() - 1;
    points
        .into_iter()
        .enumerate()
        .filter(|(i, _)| i % step == 0 || *i == last)
        .map(|(_, p)| p)
        .collect()
}

const SOURCES: [&str; 4] = ["k", "q", "e", "o"];

fn source_at(code: &str) -> usize {
    SOURCES.iter().position(|s| *s == code).unwrap_or(3)
}

fn line_of(st: &Store, ch: u32) -> RaceLine {
    let rows = rows_of(st, ch);
    let samples = sampled(&rows);
    let anchors: Vec<Anchor> = samples
        .iter()
        .filter(|s| s.row.code == "TP")
        .filter_map(|s| {
            Some(Anchor {
                ms: s.row.ms,
                total: num(&s.row.fields, 0)?,
                recorded: s.recorded,
            })
        })
        .collect();
    let evs: Vec<Ev> = rows
        .iter()
        .map(|r| (r.ms, r.code.as_str(), r.fields.as_slice()))
        .collect();
    let balance = balances(&evs);
    let mut level = 0i64;
    let mut same_death = Deaths::default();
    let mut dings = Vec::new();
    let mut deaths = Vec::new();
    let mut gold = Vec::new();
    let mut by_source: [i64; 4] = [0; 4];
    let mut start = None;
    let mut end = None;
    for (i, s) in samples.iter().enumerate() {
        let r = s.row;
        let played = played_at(&anchors, r.ms, s.recorded);
        match r.code.as_str() {
            "S" => {
                level = num(&r.fields, 3).unwrap_or(level);
                start.get_or_insert((played, level, r.ms));
            }
            "L" => {
                level = num(&r.fields, 0).unwrap_or(level);
                dings.push((played, level, r.ms));
            }
            "D" if same_death.died(r.ms) => deaths.push((played, level, r.ms)),
            "X" => {
                let at = source_at(r.fields.get(3).map_or("", String::as_str));
                by_source[at] += num(&r.fields, 0).unwrap_or(0);
            }
            _ => {}
        }
        if matches!(r.code.as_str(), "S" | "M" | "ST")
            && let Some(b) = balance.get(i).copied().flatten()
        {
            gold.push((played, b));
        }
        end = Some((played, level, r.ms));
    }
    let xp_by_source = SOURCES
        .iter()
        .zip(by_source)
        .filter(|(_, xp)| *xp > 0)
        .map(|(k, xp)| ((*k).to_string(), xp))
        .collect();
    RaceLine {
        character: st.chars.get(ch as usize).cloned().unwrap_or_default(),
        class_file: class_of(&rows),
        hardcore: is_hardcore(&rows),
        estimated: anchors.is_empty(),
        start,
        end,
        dings,
        deaths,
        gold: thinned(gold),
        xp_by_source,
    }
}

/// Every character, the most recently played first, with what the picker shows.
#[tauri::command]
pub async fn race_characters(app: AppHandle) -> Vec<RaceCharacter> {
    blocking(move || {
        with_store(&app, |st| {
            let mut list: Vec<(i64, RaceCharacter)> = (0..st.chars.len() as u32)
                .map(|ch| {
                    let rows = rows_of(st, ch);
                    let last = rows.last().map_or(0, |r| r.ms);
                    (
                        last,
                        RaceCharacter {
                            character: st.chars[ch as usize].clone(),
                            class_file: class_of(&rows),
                            level: level_of(&rows),
                            hardcore: is_hardcore(&rows),
                        },
                    )
                })
                .collect();
            list.sort_by_key(|(last, _)| std::cmp::Reverse(*last));
            list.into_iter().map(|(_, c)| c).collect()
        })
    })
    .await
}

/// One line per named character, in the order asked; a name the store does not know is left out.
#[tauri::command]
pub async fn level_race(app: AppHandle, chars: Vec<String>) -> Vec<RaceLine> {
    blocking(move || {
        with_store(&app, |st| {
            chars
                .iter()
                .filter_map(|name| st.char_index(name))
                .map(|ch| line_of(st, ch))
                .collect()
        })
    })
    .await
}
