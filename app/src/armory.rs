//! What the website's armory answer (`<data>/site/armory.json`, kept by the companion) holds of one character, for
//! the character page: the cached avatar render, and the guild's name and the character's rank in it. Makes no
//! network request.

use crate::commands::blocking;
use crate::settings;
use base64::Engine;
use serde::Serialize;
use serde_json::Value;
use std::fs;
use std::path::Path;

#[derive(Serialize, Default, PartialEq, Eq, Debug)]
pub struct ArmoryCard {
    /// The avatar render as a `data:` address: the page may not load files from disk.
    avatar: Option<String>,
    guild: Option<String>,
    rank: Option<i64>,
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

fn card_of(data: &Path, armory: &Value, name: &str) -> Option<ArmoryCard> {
    let character = armory["characters"]
        .as_array()?
        .iter()
        .find(|c| c["name"].as_str() == Some(name))?;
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
