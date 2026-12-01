//! Custom goals of the Ledger: a count or sum of a query, a net worth, or a dungeon clear time.

use crate::commands::{blocking, state, with_store};
use crate::items;
use crate::ledger::{self, Query};
use crate::settings;
use crate::store::Store;
use scarlet::dungeons::{self, DungeonBook};
use scarlet::overview::Ev;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use tauri::AppHandle;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GoalKind {
    Count { query: Query, target: i64 },
    Sum { query: Query, target: i64 },
    NetWorth { target_copper: i64 },
    DungeonClear { instance: i64, under_secs: i64 },
}

/// A goal the player set; `ch` is the character it counts for, None for every character.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CustomGoal {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub ch: Option<String>,
    pub kind: GoalKind,
}

/// Whether a goal can be shown with progress.
#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "snake_case")]
pub enum GoalState {
    Ready,
    /// Written by a newer Scarlet; kept in the file as it is and offered only for removal.
    Newer,
}

/// A goal with where it stands. For a dungeon clear `current` is the best complete run in seconds, 0 for none yet.
/// `goal` is None for a goal this build cannot read; `id` and `title` are what the file says.
#[derive(Serialize)]
pub struct GoalProgress {
    id: String,
    title: String,
    goal: Option<CustomGoal>,
    state: GoalState,
    current: i64,
    target: i64,
    done: bool,
    done_at: Option<i64>,
}

impl GoalProgress {
    fn unreadable(raw: &Value) -> Self {
        let text = |key| raw.get(key).and_then(Value::as_str).unwrap_or_default();
        GoalProgress {
            id: text("id").into(),
            title: text("title").into(),
            goal: None,
            state: GoalState::Newer,
            current: 0,
            target: 0,
            done: false,
            done_at: None,
        }
    }
}

#[derive(Serialize)]
pub struct DungeonChoice {
    instance: i64,
    name: String,
    runs: usize,
    best_secs: Option<i64>,
}

fn book(st: &Store, scope: Option<u32>) -> DungeonBook {
    let counts = HashMap::new();
    let books = st
        .chars
        .iter()
        .enumerate()
        .filter(|(i, _)| scope.is_none_or(|c| c as usize == *i))
        .map(|(i, name)| {
            let events = st
                .events
                .iter()
                .filter(|r| r.ch as usize == i)
                .map(|r| -> Ev<'_> { (r.ms, r.code.as_str(), r.fields.as_slice()) });
            dungeons::build(name, events, &st.names, &counts)
        })
        .collect();
    DungeonBook::merge(books)
}

fn clear_progress(
    st: &Store,
    scope: Option<u32>,
    instance: i64,
    under_secs: i64,
) -> (i64, bool, Option<i64>) {
    let book = book(st, scope);
    let Some(dungeon) = book.dungeons.iter().find(|d| d.instance == instance) else {
        return (0, false, None);
    };
    let complete = || dungeon.runs.iter().filter(|r| r.complete);
    let best = complete().map(|r| r.secs).min().unwrap_or(0);
    let first = complete()
        .filter(|r| r.secs <= under_secs)
        .map(|r| r.end)
        .min();
    (best, first.is_some(), first.map(|s| s * 1000))
}

fn progress_of(st: &Store, goal: &CustomGoal) -> GoalProgress {
    let scope = goal.ch.as_deref().and_then(|n| st.char_index(n));
    let counted = |query: &Query, by_value: bool, target: i64| {
        let mut q = query.clone();
        q.ch.clone_from(&goal.ch);
        let (current, done_at) = ledger::progress(st, &q, by_value, target);
        (current, target, current >= target, done_at)
    };
    let (current, target, done, done_at) = match &goal.kind {
        GoalKind::Count { query, target } => counted(query, false, *target),
        GoalKind::Sum { query, target } => counted(query, true, *target),
        GoalKind::NetWorth { target_copper } => {
            let worth = items::worth_of(st, scope);
            let reached = worth.best().filter(|(best, _)| best >= target_copper);
            (
                worth.value(),
                *target_copper,
                worth.value() >= *target_copper || reached.is_some(),
                reached.map(|(_, at)| at * 1000),
            )
        }
        GoalKind::DungeonClear {
            instance,
            under_secs,
        } => {
            let (best, done, at) = clear_progress(st, scope, *instance, *under_secs);
            (best, *under_secs, done, at)
        }
    };
    GoalProgress {
        id: goal.id.clone(),
        title: goal.title.clone(),
        goal: Some(goal.clone()),
        state: GoalState::Ready,
        current,
        target,
        done,
        done_at,
    }
}

fn goals_of(app: &AppHandle) -> Vec<Value> {
    state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .custom_goals
        .clone()
}

fn id_of(raw: &Value) -> Option<&str> {
    raw.get("id").and_then(Value::as_str)
}

fn save(app: &AppHandle, change: impl FnOnce(&mut Vec<Value>)) -> Result<(), String> {
    settings::update_then(
        |c| change(&mut c.custom_goals),
        |cur| {
            *state(app)
                .settings
                .lock()
                .unwrap_or_else(|e| e.into_inner()) = cur.clone();
        },
    )?;
    Ok(())
}

fn made_id() -> String {
    let ms = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis());
    format!("g{ms:x}")
}

/// The goals of one character and of every character, with where each stands.
#[tauri::command]
pub async fn ledger_goals(app: AppHandle, ch: Option<String>) -> Vec<GoalProgress> {
    let goals = goals_of(&app);
    blocking(move || {
        with_store(&app, |st| {
            goals
                .iter()
                .filter(|raw| {
                    let own = raw.get("ch").and_then(Value::as_str);
                    ch.is_none() || own.is_none() || own == ch.as_deref()
                })
                .map(
                    |raw| match serde_json::from_value::<CustomGoal>(raw.clone()) {
                        Ok(goal) => progress_of(st, &goal),
                        Err(_) => GoalProgress::unreadable(raw),
                    },
                )
                .collect()
        })
    })
    .await
}

/// Adds the goal, or replaces the one with its id; a goal without an id gets one. Returns the id.
#[tauri::command(async)]
pub fn ledger_goal_save(app: AppHandle, goal: CustomGoal) -> Result<String, String> {
    let mut goal = goal;
    goal.title = goal.title.trim().to_string();
    if goal.title.is_empty() {
        return Err("A goal needs a title".into());
    }
    if goal.id.is_empty() {
        goal.id = made_id();
    }
    let id = goal.id.clone();
    let value = serde_json::to_value(&goal).map_err(|e| e.to_string())?;
    save(&app, |goals| {
        match goals.iter_mut().find(|g| id_of(g) == Some(id.as_str())) {
            Some(have) => *have = value,
            None => goals.push(value),
        }
    })?;
    Ok(id)
}

#[tauri::command(async)]
pub fn ledger_goal_remove(app: AppHandle, id: String) -> Result<(), String> {
    save(&app, |goals| {
        goals.retain(|g| id_of(g) != Some(id.as_str()))
    })
}

/// The dungeons the character has run, for a dungeon clear goal.
#[tauri::command]
pub async fn ledger_dungeons(app: AppHandle, ch: Option<String>) -> Vec<DungeonChoice> {
    blocking(move || {
        with_store(&app, |st| {
            let scope = ch.as_deref().and_then(|n| st.char_index(n));
            book(st, scope)
                .dungeons
                .into_iter()
                .map(|d| DungeonChoice {
                    instance: d.instance,
                    name: d.name,
                    runs: d.runs.len(),
                    best_secs: d.runs.iter().filter(|r| r.complete).map(|r| r.secs).min(),
                })
                .collect()
        })
    })
    .await
}
