//! What the website's armory answer (`<data>/site/armory.json`, kept by the companion) holds of one character, for
//! the character page: the cached avatar render, the guild's name and the character's rank in it, the website's
//! unified history (lifetime totals and milestones), and the lifetime record Battle.net keeps (points, achievements,
//! statistics, professions, reputations, titles and counts). Makes no network request.

use crate::commands::blocking;
use crate::professions::craft_name;
use crate::settings;
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::collections::HashMap;
use std::fs;
use std::path::Path;

/// One of kills, quests or deaths over the character's whole life, as the website counts it: `scarlet`, `before_scarlet`
/// and `uncounted` add up to `total`.
#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct LifetimeRow {
    key: String,
    total: i64,
    scarlet: i64,
    before_scarlet: i64,
    uncounted: i64,
}

/// A dated moment of the character's life; `at` is the website's UTC ISO-8601 time, and `from` is set when the website
/// saw it only between two logins, `from` and `at`.
#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Milestone {
    at: String,
    from: Option<String>,
    label: String,
}

/// The website's unified accounting of a character: its lifetime figures and its latest milestones.
#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct History {
    lifetime: Vec<LifetimeRow>,
    milestones: Vec<Milestone>,
}

#[derive(Serialize, Default, PartialEq, Eq, Debug)]
pub struct ArmoryCard {
    /// The avatar render as a `data:` address: the page may not load files from disk.
    avatar: Option<String>,
    guild: Option<String>,
    rank: Option<i64>,
    /// Left out by a website that predates it.
    history: Option<History>,
}

const LIFETIME_KEYS: [&str; 3] = ["kills", "quests", "deaths"];

fn history_of(character: &Value) -> Option<History> {
    let history = character["history"].as_object()?;
    let lifetime: Vec<LifetimeRow> = history
        .get("lifetime")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|row| {
            let key = row["key"].as_str().filter(|k| LIFETIME_KEYS.contains(k))?;
            Some(LifetimeRow {
                key: key.to_string(),
                total: row["total"].as_i64()?,
                scarlet: row["scarlet"].as_i64().unwrap_or(0),
                before_scarlet: row["before_scarlet"].as_i64().unwrap_or(0),
                uncounted: row["uncounted"].as_i64().unwrap_or(0),
            })
        })
        .collect();
    let milestones: Vec<Milestone> = history
        .get("milestones")
        .and_then(Value::as_array)
        .into_iter()
        .flatten()
        .filter_map(|m| {
            Some(Milestone {
                at: m["at"].as_str()?.to_string(),
                from: m["from"].as_str().map(str::to_string),
                label: m["label"].as_str()?.to_string(),
            })
        })
        .collect();
    (!lifetime.is_empty() || !milestones.is_empty()).then_some(History {
        lifetime,
        milestones,
    })
}

fn avatar(data: &Path, character: &Value) -> Option<String> {
    let path = character["art"]["avatar"].as_str()?;
    let file = scarlet::site::render_file(data, path)?;
    let mime = match path.rsplit_once('.') {
        Some((_, "png")) => "image/png",
        _ => "image/jpeg",
    };
    let bytes = fs::read(file).ok()?;
    Some(format!(
        "data:{mime};base64,{}",
        base64::engine::general_purpose::STANDARD.encode(bytes)
    ))
}

fn character_of<'a>(armory: &'a Value, name: &str) -> Option<&'a Value> {
    armory["characters"]
        .as_array()?
        .iter()
        .find(|c| c["name"].as_str() == Some(name))
}

fn card_of(data: &Path, armory: &Value, name: &str) -> Option<ArmoryCard> {
    let character = character_of(armory, name)?;
    let id = character["guild"]["id"].as_i64();
    let guild = id.and_then(|id| {
        armory["guilds"]
            .as_array()?
            .iter()
            .find(|g| g["id"].as_i64() == Some(id))?["name"]
            .as_str()
            .map(str::to_string)
    });
    let card = ArmoryCard {
        avatar: avatar(data, character),
        rank: guild.as_ref().and(character["guild"]["rank"].as_i64()),
        guild,
        history: history_of(character),
    };
    (card != ArmoryCard::default()).then_some(card)
}

/// The armory card of a character, or nothing when the answer is not cached or does not hold the character.
#[tauri::command]
pub async fn armory_card(ch: String) -> Option<ArmoryCard> {
    blocking(move || {
        let data = settings::load().data;
        let text = fs::read_to_string(scarlet::site::armory_path(&data)).ok()?;
        card_of(&data, &serde_json::from_str(&text).ok()?, &ch)
    })
    .await
}

#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Earned {
    name: String,
    at: i64,
}

#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Counted {
    name: String,
    value: i64,
}

#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Skill {
    id: i64,
    name: Option<&'static str>,
    skill: i64,
    max: i64,
}

#[derive(Serialize, PartialEq, Eq, Debug)]
pub struct Standing {
    name: String,
    tier: i64,
}

/// The lifetime facts Battle.net holds of a character. A fact the answer lacks is `None` or empty.
#[derive(Serialize, Default, PartialEq, Eq, Debug)]
pub struct ArmoryRecord {
    points: Option<i64>,
    /// How many achievements are completed, named or not.
    achievements: Option<usize>,
    /// The completed achievements the answer names, newest first, `at` in milliseconds.
    earned: Vec<Earned>,
    stats: Vec<Counted>,
    quests: Option<i64>,
    professions: Vec<Skill>,
    recipes: Option<usize>,
    reputations: Vec<Standing>,
    titles: Vec<String>,
    title: Option<String>,
    kills: Option<i64>,
    mounts: Option<usize>,
    pets: Option<usize>,
    toys: Option<usize>,
    last_login: Option<i64>,
}

fn names(armory: &Value, kind: &str) -> HashMap<String, String> {
    armory["names"][kind]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(id, name)| Some((id.clone(), name.as_str()?.to_string())))
        .collect()
}

fn count(character: &Value, key: &str) -> Option<i64> {
    character[key].as_i64().filter(|n| *n > 0)
}

fn size(character: &Value, key: &str) -> Option<usize> {
    character[key].as_array().map(Vec::len).filter(|n| *n > 0)
}

fn skills(character: &Value) -> Vec<Skill> {
    let mut best: Vec<Skill> = Vec::new();
    for row in character["profs"].as_array().into_iter().flatten() {
        let (Some(id), Some(skill), Some(max)) =
            (row[0].as_i64(), row[2].as_i64(), row[3].as_i64())
        else {
            continue;
        };
        let row = Skill {
            id,
            name: craft_name(id),
            skill,
            max,
        };
        match best.iter_mut().find(|s| s.id == id) {
            Some(held) if (row.max, row.skill) > (held.max, held.skill) => *held = row,
            Some(_) => {}
            None => best.push(row),
        }
    }
    best
}

fn record_of(armory: &Value, name: &str) -> Option<ArmoryRecord> {
    let character = character_of(armory, name)?;
    let (ach, stat, rep, title) = (
        names(armory, "ach"),
        names(armory, "stat"),
        names(armory, "rep"),
        names(armory, "title"),
    );
    let done: Vec<(i64, i64)> = character["ach"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| Some((row[0].as_i64()?, row[1].as_i64()?)))
        .collect();
    let mut earned: Vec<Earned> = done
        .iter()
        .filter_map(|(id, at)| {
            Some(Earned {
                name: ach.get(&id.to_string())?.clone(),
                at: at * 1000,
            })
        })
        .collect();
    earned.sort_by(|a, b| b.at.cmp(&a.at).then_with(|| a.name.cmp(&b.name)));
    let mut stats: Vec<Counted> = character["stats"]
        .as_object()
        .into_iter()
        .flatten()
        .filter_map(|(id, value)| {
            Some(Counted {
                name: stat.get(id)?.clone(),
                value: value.as_i64().filter(|n| *n > 0)?,
            })
        })
        .collect();
    stats.sort_by(|a, b| b.value.cmp(&a.value).then_with(|| a.name.cmp(&b.name)));
    let mut reputations: Vec<Standing> = character["rep"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|row| {
            Some(Standing {
                name: rep.get(&row[0].as_i64()?.to_string())?.clone(),
                tier: row[2].as_i64()?,
            })
        })
        .collect();
    reputations.sort_by(|a, b| b.tier.cmp(&a.tier).then_with(|| a.name.cmp(&b.name)));
    let mut titles: Vec<String> = character["titles"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|id| title.get(&id.as_i64()?.to_string()).cloned())
        .collect();
    titles.sort();
    let record = ArmoryRecord {
        points: count(character, "points"),
        achievements: (!done.is_empty()).then_some(done.len()),
        earned,
        stats,
        quests: count(character, "quests_done"),
        professions: skills(character),
        recipes: size(character, "recipes"),
        reputations,
        titles,
        title: character["title"]
            .as_i64()
            .and_then(|id| title.get(&id.to_string()).cloned()),
        kills: count(character, "kills"),
        mounts: size(character, "mounts"),
        pets: size(character, "pets"),
        toys: size(character, "toys"),
        last_login: character["last_login"]
            .as_str()
            .and_then(|at| chrono::DateTime::parse_from_rfc3339(at).ok())
            .map(|at| at.timestamp_millis()),
    };
    (record != ArmoryRecord::default()).then_some(record)
}

/// The lifetime record of a character, or nothing when the answer is not cached, does not hold the character or
/// holds none of these facts of it.
#[tauri::command]
pub async fn armory_record(ch: String) -> Option<ArmoryRecord> {
    blocking(move || {
        let data = settings::load().data;
        let text = fs::read_to_string(scarlet::site::armory_path(&data)).ok()?;
        record_of(&serde_json::from_str(&text).ok()?, &ch)
    })
    .await
}
