//! Data health: for each character, the time Scarlet recorded and the stretches of play it did not
//! (another PC, the addon off, a lost SavedVariables), found by the same rule as the overview's.

use crate::commands::{blocking, with_store};
use crate::store::Store;
use scarlet::overview::build_among;
use serde::Serialize;
use tauri::AppHandle;

#[derive(Serialize)]
pub struct Gap {
    from_ms: i64,
    to_ms: i64,
    secs: i64,
}

#[derive(Serialize)]
pub struct HealthRow {
    pub character: String,
    pub recorded_s: i64,
    pub gap_s: i64,
    pub gaps: Vec<Gap>,
    first_ms: i64,
    last_ms: i64,
    sessions: Vec<(i64, i64)>,
}

pub fn rows(st: &Store) -> Vec<HealthRow> {
    let own = st.own_names();
    let mut rows: Vec<HealthRow> = (0..st.chars.len() as u32)
        .map(|ch| {
            let name = st.chars[ch as usize].clone();
            let mine: Vec<_> = st.events.iter().filter(|r| r.ch == ch).collect();
            let ov = build_among(
                &name,
                mine.iter()
                    .map(|r| (r.ms, r.code.as_str(), r.fields.as_slice())),
                &own,
            );
            HealthRow {
                character: name,
                recorded_s: ov.recorded,
                gap_s: ov.gap_secs,
                gaps: ov
                    .gap_spans
                    .iter()
                    .map(|g| Gap {
                        from_ms: g.from_ms,
                        to_ms: g.to_ms,
                        secs: g.secs,
                    })
                    .collect(),
                first_ms: mine.first().map_or(0, |r| r.ms),
                last_ms: mine.last().map_or(0, |r| r.ms),
                sessions: st
                    .sessions
                    .iter()
                    .filter(|s| s.ch == ch)
                    .map(|s| (s.start, s.end))
                    .collect(),
            }
        })
        .collect();
    rows.sort_by_key(|r| std::cmp::Reverse(r.last_ms));
    rows
}

/// One row per character, the most recently played first.
#[tauri::command]
pub async fn data_health(app: AppHandle) -> Vec<HealthRow> {
    blocking(move || with_store(&app, rows)).await
}
