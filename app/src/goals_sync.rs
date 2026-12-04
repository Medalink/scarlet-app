//! Writes the Ledger's goal progress to `goals.json` in the data folder, and has the companion carry it into the
//! addon's `Goals.lua`.

use crate::commands::{state, with_store};
use crate::ledger_goals::{self, CustomGoal, GoalKind, GoalProgress, GoalState};
use crate::store::Store;
use scarlet::goals_lua::{GOALS_FILE, GoalRow, GoalsFile};
use serde_json::Value;
use std::path::Path;
use std::sync::Mutex;
use std::time::{SystemTime, UNIX_EPOCH};
use tauri::AppHandle;

static WRITING: Mutex<()> = Mutex::new(());

fn row_of(st: &Store, p: &GoalProgress) -> Option<GoalRow> {
    let goal: &CustomGoal = p
        .goal
        .as_ref()
        .filter(|_| matches!(p.state, GoalState::Ready))?;
    let (unit, under) = match &goal.kind {
        GoalKind::Count { .. } => ("count".to_string(), false),
        GoalKind::Sum { query, .. } => (
            serde_json::to_value(query.subject.spec().value)
                .ok()?
                .as_str()?
                .to_string(),
            false,
        ),
        GoalKind::NetWorth { .. } => ("copper".to_string(), false),
        GoalKind::LevelBy { .. } => ("xp".to_string(), false),
        GoalKind::DungeonClear { .. } => ("seconds".to_string(), true),
    };
    Some(GoalRow {
        title: p.title.clone(),
        ch: match goal.ch.as_deref() {
            None => None,
            Some(name) => Some(st.chars.get(st.char_index(name)? as usize)?.clone()),
        },
        unit,
        current: p.current,
        target: p.target,
        under,
        done: p.done,
        at: p.done_at.map(|ms| ms / 1000),
    })
}

fn rows(app: &AppHandle) -> Vec<GoalRow> {
    let goals = ledger_goals::goals_of(app);
    let clears = goals.iter().any(|g| {
        g.pointer("/kind/type")
            .and_then(Value::as_str)
            .is_some_and(|t| t == "dungeon_clear")
    });
    let counts = if clears {
        crate::dungeons::catalog_counts(&crate::dungeons::wow(app).0)
    } else {
        None
    };
    let all: Vec<&Value> = goals.iter().collect();
    with_store(app, |st| {
        ledger_goals::progress_all(st, &all, &counts)
            .iter()
            .filter_map(|p| row_of(st, p))
            .collect()
    })
}

fn write_atomic(dest: &Path, text: &str) -> std::io::Result<()> {
    let tmp = dest.with_extension("json.tmp");
    std::fs::write(&tmp, text)?;
    std::fs::rename(&tmp, dest).inspect_err(|_| {
        let _ = std::fs::remove_file(&tmp);
    })
}

/// Computes every goal's progress and, when it differs from `goals.json`, writes the file and the addon's `Goals.lua`.
pub fn sync(app: &AppHandle) {
    let _one = WRITING.lock().unwrap_or_else(|e| e.into_inner());
    let rows = rows(app);
    let cur = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone();
    let have = scarlet::goals_lua::read_goals(&cur.data).map(|f| f.goals);
    if have.as_deref().unwrap_or_default() == rows.as_slice() {
        return;
    }
    let made = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_secs() as i64);
    let file = GoalsFile { made, goals: rows };
    let Ok(text) = serde_json::to_string_pretty(&file) else {
        return;
    };
    if std::fs::create_dir_all(&cur.data).is_err()
        || write_atomic(&cur.data.join(GOALS_FILE), &format!("{text}\n")).is_err()
    {
        return;
    }
    scarlet::export::refresh_goals(&cur.folders(), &cur.data);
}

/// `sync` on a thread of its own, so no caller waits for the progress or holds a lock over it.
pub fn spawn(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || sync(&app));
}
