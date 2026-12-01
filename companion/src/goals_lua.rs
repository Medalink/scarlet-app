//! The text of Goals.lua (`ScarletGoals`): the Ledger's custom goals with their progress, as the app wrote them to
//! `goals.json` in the data folder.

use crate::overview::lua_str;
use serde::{Deserialize, Serialize};
use std::fmt::Write;

const UNITS: [&str; 5] = ["count", "copper", "xp", "damage", "seconds"];

/// One goal as `goals.json` holds it. `under` is only set for a dungeon clear.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GoalRow {
    pub title: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ch: Option<String>,
    pub unit: String,
    pub current: i64,
    pub target: i64,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub under: bool,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub at: Option<i64>,
}

/// The content of `goals.json`.
#[derive(Clone, Debug, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct GoalsFile {
    #[serde(default)]
    pub made: i64,
    #[serde(default)]
    pub goals: Vec<GoalRow>,
}

/// Where the app keeps the goals, in the data folder.
pub const GOALS_FILE: &str = "goals.json";

/// Reads `goals.json` from the data folder; None when it is missing or unreadable.
pub fn read_goals(out: &std::path::Path) -> Option<GoalsFile> {
    serde_json::from_str(&std::fs::read_to_string(out.join(GOALS_FILE)).ok()?).ok()
}

/// The text of Goals.lua. Without `goals.json` the list is empty, so the addon file always exists.
pub fn goals_lua(goals: Option<&GoalsFile>, made: i64) -> String {
    let mut s = format!("ScarletGoals = {{\nv = 1, made = {made},\ngoals = {{\n");
    for g in goals
        .into_iter()
        .flat_map(|f| &f.goals)
        .filter(|g| UNITS.contains(&g.unit.as_str()))
    {
        s.push_str("{ title = ");
        lua_str(&g.title, &mut s);
        if let Some(ch) = &g.ch {
            s.push_str(", ch = ");
            lua_str(ch, &mut s);
        }
        let _ = write!(
            s,
            ", unit = \"{}\", current = {}, target = {}",
            g.unit, g.current, g.target
        );
        if g.under {
            s.push_str(", under = true");
        }
        let _ = write!(s, ", done = {}", g.done);
        if let Some(at) = g.at.filter(|_| g.done) {
            let _ = write!(s, ", at = {at}");
        }
        s.push_str(" },\n");
    }
    s.push_str("},\n}\n");
    s
}
