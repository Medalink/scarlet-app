//! Custom goals of the Ledger: a count or sum of a query, a net worth, or a dungeon clear time.

use crate::commands::{blocking, state, with_store};
use crate::items;
use crate::ledger::{self, Query};
use crate::leveling;
use crate::settings;
use crate::store::Store;
use scarlet::dungeons::{self, DungeonBook};
use scarlet::overview::{Ev, xp_to_reach};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::sync::Arc;
use tauri::AppHandle;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum GoalKind {
    Count {
        query: Query,
        target: i64,
    },
    Sum {
        query: Query,
        target: i64,
    },
    NetWorth {
        target_copper: i64,
    },
    DungeonClear {
        instance: i64,
        under_secs: i64,
    },
    /// Reach `level` of the goal's character by `by` (epoch seconds), counted in the XP earned since level 1.
    LevelBy {
        level: i64,
        by: i64,
    },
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
    /// A dungeon clear that needs OpenMap's dungeon catalog to say when a run is complete.
    NoCatalog,
    /// The goal names a character the history does not have.
    NoCharacter,
}

/// A goal with where it stands. For a dungeon clear `current` is the best complete run in seconds, 0 for none yet.
/// `goal` is None for a goal this build cannot read; `id` and `title` are what the file says.
#[derive(Serialize, Clone)]
pub struct GoalProgress {
    pub(crate) id: String,
    pub(crate) title: String,
    pub(crate) goal: Option<CustomGoal>,
    pub(crate) state: GoalState,
    pub(crate) current: i64,
    pub(crate) target: i64,
    pub(crate) done: bool,
    pub(crate) done_at: Option<i64>,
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

type Counts = Option<HashMap<i64, usize>>;

fn judged(counts: &Counts, instance: i64) -> Option<&HashMap<i64, usize>> {
    counts
        .as_ref()
        .filter(|c| c.get(&instance).is_some_and(|n| *n > 0))
}

/// Every character's dungeons, and the characters together, read once per store and per set of boss counts.
pub struct DungeonBooks {
    counts: Vec<(i64, usize)>,
    per_char: Vec<DungeonBook>,
    all: DungeonBook,
}

impl DungeonBooks {
    fn of(&self, scope: Option<u32>) -> &DungeonBook {
        scope
            .and_then(|c| self.per_char.get(c as usize))
            .unwrap_or(&self.all)
    }
}

fn books(st: &Store, counts: &HashMap<i64, usize>) -> Arc<DungeonBooks> {
    let mut key: Vec<(i64, usize)> = counts.iter().map(|(i, n)| (*i, *n)).collect();
    key.sort_unstable();
    let mut cached = st.dungeon_books();
    if let Some(have) = cached.as_ref().filter(|b| b.counts == key) {
        return Arc::clone(have);
    }
    let mut lines: Vec<Vec<Ev<'_>>> = vec![Vec::new(); st.chars.len()];
    for r in &st.events {
        if let Some(list) = lines.get_mut(r.ch as usize) {
            list.push((r.ms, r.code.as_str(), r.fields.as_slice()));
        }
    }
    let per_char: Vec<DungeonBook> = lines
        .into_iter()
        .zip(&st.chars)
        .map(|(events, name)| dungeons::build(name, events, &st.names, counts))
        .collect();
    let made = Arc::new(DungeonBooks {
        counts: key,
        all: DungeonBook::merge(per_char.clone()),
        per_char,
    });
    *cached = Some(Arc::clone(&made));
    made
}

fn clear_progress(book: &DungeonBook, instance: i64, under_secs: i64) -> (i64, bool, Option<i64>) {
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

fn withheld(goal: &CustomGoal, state: GoalState) -> GoalProgress {
    let target = match &goal.kind {
        GoalKind::Count { target, .. } | GoalKind::Sum { target, .. } => *target,
        GoalKind::NetWorth { target_copper } => *target_copper,
        GoalKind::DungeonClear { under_secs, .. } => *under_secs,
        GoalKind::LevelBy { level, .. } => xp_to_reach(*level).unwrap_or(0),
    };
    GoalProgress {
        id: goal.id.clone(),
        title: goal.title.clone(),
        goal: Some(goal.clone()),
        state,
        current: 0,
        target,
        done: false,
        done_at: None,
    }
}

fn scope_of(st: &Store, goal: &CustomGoal) -> Option<Option<u32>> {
    match goal.ch.as_deref() {
        None => Some(None),
        Some(name) => st.char_index(name).map(Some),
    }
}

fn tally_of(goal: &CustomGoal) -> Option<(Query, bool, i64)> {
    let (query, by_value, target) = match &goal.kind {
        GoalKind::Count { query, target } => (query, false, *target),
        GoalKind::Sum { query, target } => (query, true, *target),
        _ => return None,
    };
    let mut q = query.clone();
    q.ch.clone_from(&goal.ch);
    Some((q, by_value, target))
}

fn progress_of(
    st: &Store,
    goal: &CustomGoal,
    counts: &Counts,
    tallied: Option<(i64, Option<i64>)>,
) -> GoalProgress {
    let Some(scope) = scope_of(st, goal) else {
        return withheld(goal, GoalState::NoCharacter);
    };
    let (current, target, done, done_at) = match &goal.kind {
        GoalKind::Count { target, .. } | GoalKind::Sum { target, .. } => {
            let (current, done_at) = tallied.unwrap_or_default();
            (current, *target, current >= *target, done_at)
        }
        GoalKind::NetWorth { target_copper } => {
            let worth = items::worth_of(st, scope);
            let reached = worth.first_reaching(*target_copper);
            (
                worth.value(),
                *target_copper,
                worth.value() >= *target_copper || reached.is_some(),
                reached.map(|at| at * 1000),
            )
        }
        GoalKind::DungeonClear {
            instance,
            under_secs,
        } => {
            let Some(counts) = judged(counts, *instance) else {
                return withheld(goal, GoalState::NoCatalog);
            };
            let (best, done, at) =
                clear_progress(books(st, counts).of(scope), *instance, *under_secs);
            (best, *under_secs, done, at)
        }
        GoalKind::LevelBy { level, .. } => {
            let Some(character) = scope else {
                return withheld(goal, GoalState::NoCharacter);
            };
            let Some((current, target, reached)) = leveling::toward(st, character, *level) else {
                return withheld(goal, GoalState::Newer);
            };
            (current, target, current >= target, reached)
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

pub(crate) fn goals_of(app: &AppHandle) -> Vec<Value> {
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
    crate::goals_sync::spawn(app);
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
        let clears = goals.iter().any(|g| {
            g.pointer("/kind/type")
                .and_then(Value::as_str)
                .is_some_and(|t| t == "dungeon_clear")
        });
        let counts: Counts = if clears {
            crate::dungeons::catalog_counts(&crate::dungeons::wow(&app).0)
        } else {
            None
        };
        let shown: Vec<&Value> = goals
            .iter()
            .filter(|raw| {
                let own = raw.get("ch").and_then(Value::as_str);
                ch.is_none() || own.is_none() || own == ch.as_deref()
            })
            .collect();
        with_store(&app, |st| progress_all(st, &shown, &counts))
    })
    .await
}

pub(crate) fn progress_all(st: &Store, raws: &[&Value], counts: &Counts) -> Vec<GoalProgress> {
    let parsed: Vec<Option<CustomGoal>> = raws
        .iter()
        .map(|raw| serde_json::from_value((*raw).clone()).ok())
        .collect();
    let keys: Vec<String> = raws
        .iter()
        .zip(&parsed)
        .map(|(raw, goal)| {
            let bosses = goal.as_ref().and_then(|g| match &g.kind {
                GoalKind::DungeonClear { instance, .. } => counts.as_ref()?.get(instance).copied(),
                _ => None,
            });
            format!("{raw}|{bosses:?}")
        })
        .collect();
    let mut cache = st.goal_progress();
    let mut jobs = Vec::new();
    let mut job_of: HashMap<usize, usize> = HashMap::new();
    for (i, goal) in parsed.iter().enumerate() {
        if cache.contains_key(&keys[i]) {
            continue;
        }
        let Some(goal) = goal.as_ref().filter(|g| scope_of(st, g).is_some()) else {
            continue;
        };
        if let Some(job) = tally_of(goal) {
            job_of.insert(i, jobs.len());
            jobs.push(job);
        }
    }
    let tallied = ledger::progress_many(st, &jobs);
    raws.iter()
        .enumerate()
        .map(|(i, raw)| {
            if let Some(have) = cache.get(&keys[i]) {
                return have.clone();
            }
            let made = match &parsed[i] {
                Some(goal) => {
                    let done = job_of.get(&i).and_then(|j| tallied.get(*j)).copied();
                    progress_of(st, goal, counts, done)
                }
                None => GoalProgress::unreadable(raw),
            };
            cache.insert(keys[i].clone(), made.clone());
            made
        })
        .collect()
}

/// Adds the goal, or replaces the one with its id; a goal without an id gets one. Returns the id.
#[tauri::command(async)]
pub fn ledger_goal_save(app: AppHandle, goal: CustomGoal) -> Result<String, String> {
    let mut goal = goal;
    goal.title = goal.title.trim().to_string();
    if goal.title.is_empty() {
        return Err("A goal needs a title".into());
    }
    if let GoalKind::LevelBy { level, by } = &goal.kind {
        if goal.ch.as_deref().is_none_or(str::is_empty) {
            return Err("A level goal needs a character".into());
        }
        if xp_to_reach(*level).is_none() {
            return Err("A level goal needs a level from 2 to 60".into());
        }
        if *by <= 0 {
            return Err("A level goal needs a date".into());
        }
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
        let counts = crate::dungeons::catalog_counts(&crate::dungeons::wow(&app).0);
        with_store(&app, |st| {
            let scope = ch.as_deref().and_then(|n| st.char_index(n));
            let all = counts.clone().unwrap_or_default();
            books(st, &all)
                .of(scope)
                .dungeons
                .iter()
                .map(|d| DungeonChoice {
                    instance: d.instance,
                    name: d.name.clone(),
                    runs: d.runs.len(),
                    best_secs: judged(&counts, d.instance)
                        .and_then(|_| d.runs.iter().filter(|r| r.complete).map(|r| r.secs).min()),
                })
                .collect()
        })
    })
    .await
}
