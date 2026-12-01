//! The Dungeons view: what each character did in every dungeon and raid, and the dungeon catalog and
//! floor pictures from the player's OpenMap install when there is one.

use crate::commands::{blocking, state, with_store};
use crate::dungeon_maps::{self, CatDungeon};
use crate::openmap::Install;
use scarlet::dungeons::{self, DungeonBook};
use scarlet::overview::Ev;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

#[derive(Serialize)]
pub struct DungeonsView {
    /// OpenMap's dungeon tables were read; when not, `reason` says why.
    catalog: bool,
    reason: Option<&'static str>,
    version: Option<String>,
    dungeons: Vec<CatDungeon>,
    book: DungeonBook,
}

/// How many bosses OpenMap's catalog gives each instance.
pub fn boss_counts(catalog: &dungeon_maps::Catalog) -> HashMap<i64, usize> {
    catalog
        .dungeons
        .iter()
        .map(|d| (d.instance, d.bosses.len()))
        .collect()
}

/// The boss counts of the OpenMap install in `wow`, None when there is no install or no dungeon catalog.
pub fn catalog_counts(wow: &Path) -> Option<HashMap<i64, usize>> {
    let install = Install::probe(wow).ok()?;
    dungeon_maps::load(&install).map(|c| boss_counts(&c))
}

pub fn wow(app: &AppHandle) -> (PathBuf, PathBuf) {
    let s = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    (s.wow.clone(), s.data.clone())
}

#[tauri::command]
pub async fn dungeons(app: AppHandle, ch: Option<String>) -> DungeonsView {
    blocking(move || {
        let (wow, _) = wow(&app);
        let found = Install::probe(&wow);
        let loaded = found.as_ref().ok().and_then(dungeon_maps::load);
        let reason = match (&found, &loaded) {
            (Err(why), _) => Some(*why),
            (Ok(_), None) => Some("no-dungeons"),
            _ => None,
        };
        let counts = loaded.as_ref().map(boss_counts).unwrap_or_default();
        let book = with_store(&app, |st| {
            let only = ch.and_then(|n| st.char_index(&n));
            let mut books = Vec::new();
            for (i, name) in st.chars.iter().enumerate() {
                if only.is_some_and(|c| c as usize != i) {
                    continue;
                }
                let events = st
                    .events
                    .iter()
                    .filter(|r| r.ch as usize == i)
                    .map(|r| -> Ev<'_> { (r.ms, r.code.as_str(), r.fields.as_slice()) });
                books.push(dungeons::build(name, events, &st.names, &counts));
            }
            DungeonBook::merge(books)
        });
        DungeonsView {
            catalog: loaded.is_some(),
            reason,
            version: found.ok().map(|i| i.version),
            dungeons: loaded.map(|c| c.dungeons).unwrap_or_default(),
            book,
        }
    })
    .await
}

/// A floor's picture as WebP, empty when OpenMap or the floor is not there.
#[tauri::command]
pub async fn dungeon_floor_image(
    app: AppHandle,
    instance: i64,
    floor: usize,
) -> tauri::ipc::Response {
    let (wow, data) = wow(&app);
    let bytes = blocking(move || {
        let inst = Install::find(&wow)?;
        let catalog = dungeon_maps::load(&inst)?;
        dungeon_maps::floor_image(&inst, &data, &catalog, instance, floor)
    })
    .await;
    tauri::ipc::Response::new(bytes.unwrap_or_default())
}
