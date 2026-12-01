//! Keeps `<out>/site/market.json` and `world.json` current with the website's market and world answers, for
//! `Market.lua` and `World.lua`. A failed or unchanged request leaves the files as they are.

use super::session::{Fetched, Session};
use crate::site;
use serde_json::Value;
use std::fs;
use std::path::Path;

fn is_market(json: &Value) -> bool {
    json.get("items").is_some_and(Value::is_array)
}

fn is_world(json: &Value) -> bool {
    json.get("brackets").is_some_and(Value::is_array)
}

fn refresh_market(session: &mut Session, out: &Path) -> bool {
    let path = site::market_path(out);
    let etag_path = site::market_etag_path(out);
    let etag = if path.is_file() {
        fs::read_to_string(&etag_path)
            .ok()
            .map(|t| t.trim().to_string())
            .filter(|t| !t.is_empty())
    } else {
        None
    };
    let (json, tag) = match session.market(etag.as_deref()) {
        Ok(Fetched::Fresh(json, tag)) => (json, tag),
        Ok(Fetched::Unchanged) => {
            site::touch(&path);
            return false;
        }
        Err(_) => return false,
    };
    if !is_market(&json) {
        return false;
    }
    let Ok(bytes) = serde_json::to_vec(&json) else {
        return false;
    };
    let Ok(changed) = site::write_cache(&path, &bytes) else {
        return false;
    };
    match tag {
        Some(tag) => {
            let _ = site::write_cache(&etag_path, tag.as_bytes());
        }
        None => {
            let _ = fs::remove_file(&etag_path);
        }
    }
    changed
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
    market || world
}
