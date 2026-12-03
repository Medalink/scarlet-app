//! Keeps `<out>/site/market.json` and `world.json` current with the website's market and world answers, for
//! `Market.lua` and `World.lua`, and `armory.json` with the characters' Battle.net facts and the renders it names in
//! `site/renders/`, for the app. A failed or unchanged request leaves the files as they are.

use super::session::{Fetched, Session};
use crate::site;
use serde_json::Value;
use std::fs;
use std::path::Path;

fn is_market(json: &Value) -> bool {
    json.get("items").is_some_and(Value::is_array)
}

fn is_armory(json: &Value) -> bool {
    json.get("v").and_then(Value::as_i64) == Some(1)
        && json.get("characters").is_some_and(Value::is_array)
}

fn is_world(json: &Value) -> bool {
    json.get("brackets").is_some_and(Value::is_array)
}

fn refresh_cached(
    session: &mut Session,
    path: &Path,
    etag_path: &Path,
    fetch: fn(&mut Session, Option<&str>) -> super::Result<Fetched>,
    valid: fn(&Value) -> bool,
) -> Option<(Value, bool)> {
    let etag = if path.is_file() {
        fs::read_to_string(etag_path)
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
    } else {
        None
    };
    let (json, tag) = match fetch(session, etag.as_deref()) {
        Ok(Fetched::Fresh(json, tag)) => (json, tag),
        Ok(Fetched::Unchanged) => {
            site::touch(path);
            let json = serde_json::from_str(&fs::read_to_string(path).ok()?).ok()?;
            return Some((json, false));
        }
        Err(_) => return None,
    };
    if !valid(&json) {
        return None;
    }
    let bytes = serde_json::to_vec(&json).ok()?;
    let changed = site::write_cache(path, &bytes).ok()?;
    match tag {
        Some(tag) => {
            let _ = site::write_cache(etag_path, tag.as_bytes());
        }
        None => {
            let _ = fs::remove_file(etag_path);
        }
    }
    Some((json, changed))
}

fn refresh_market(session: &mut Session, out: &Path) -> bool {
    refresh_cached(
        session,
        &site::market_path(out),
        &site::market_etag_path(out),
        Session::market,
        is_market,
    )
    .is_some_and(|(_, changed)| changed)
}

const MAX_RENDER: u64 = 4 << 20;

fn render_paths(armory: &Value) -> Vec<&str> {
    armory["characters"]
        .as_array()
        .into_iter()
        .flatten()
        .flat_map(|c| ["main", "avatar"].map(|k| c["art"][k].as_str()))
        .flatten()
        .filter(|p| site::render_name(p).is_some())
        .collect()
}

fn render_kind_ok(name: &str, kind: &str) -> bool {
    match name.rsplit_once('.') {
        Some((_, "png")) => kind == "image/png",
        _ => kind == "image/jpeg",
    }
}

fn sync_renders(session: &mut Session, out: &Path, armory: &Value) {
    let dir = site::renders_dir(out);
    let wanted = render_paths(armory);
    let _ = fs::create_dir_all(&dir);
    for path in &wanted {
        let Some(name) = site::render_name(path) else {
            continue;
        };
        let file = dir.join(name);
        if file.is_file() {
            continue;
        }
        let Ok((bytes, kind)) = session.render(path, MAX_RENDER) else {
            continue;
        };
        if !bytes.is_empty() && render_kind_ok(name, &kind) {
            let _ = site::write_cache(&file, &bytes);
        }
    }
    let keep: std::collections::BTreeSet<&str> =
        wanted.iter().filter_map(|p| site::render_name(p)).collect();
    for entry in fs::read_dir(&dir).into_iter().flatten().flatten() {
        let name = entry.file_name();
        if !name.to_str().is_some_and(|n| keep.contains(n)) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn refresh_armory(session: &mut Session, out: &Path) {
    let Some((json, _)) = refresh_cached(
        session,
        &site::armory_path(out),
        &site::armory_etag_path(out),
        Session::armory,
        is_armory,
    ) else {
        return;
    };
    sync_renders(session, out, &json);
}

fn refresh_world(session: &mut Session, out: &Path) -> bool {
    let brackets = site::brackets(out, |name| session.cfg.character_on(name));
    if brackets.is_empty() {
        return false;
    }
    let Ok(json) = session.world(&brackets) else {
        return false;
    };
    if !is_world(&json) {
        return false;
    }
    let Ok(bytes) = serde_json::to_vec(&json) else {
        return false;
    };
    site::write_cache(&site::world_path(out), &bytes).unwrap_or(false)
}

/// Asks the website for its market and world answers and caches them under `out`. True when a cached file changed,
/// so the caller rewrites the digest. Makes no change on a 404, a refusal or no answer. The world request names only
/// the level brackets of characters whose uploading is on, and is not made when none is.
pub fn refresh(session: &mut Session, out: &Path) -> bool {
    let market = refresh_market(session, out);
    let world = refresh_world(session, out);
    refresh_armory(session, out);
    market || world
}
