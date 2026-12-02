//! The Dungeons view: what each character did in every dungeon and raid, the floor plans the app
//! carries for most of them, and the dungeon catalog and floor pictures from the player's OpenMap
//! install when there is one.

use crate::commands::{blocking, state, with_store};
use crate::dungeon_maps::{self, CatDungeon};
use crate::openmap::Install;
use scarlet::dungeons::{self, DungeonBook};
use scarlet::overview::Ev;
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use tauri::{AppHandle, Manager};

#[derive(Serialize, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
struct Frame {
    x_north: f64,
    x_south: f64,
    y_west: f64,
    y_east: f64,
}

#[derive(Serialize, Deserialize, Clone)]
struct Mask {
    cell: u32,
    width: u32,
    height: u32,
    bits: String,
}

/// One floor plan of an instance, from `dark/instances/plans.json` in the app's resources: its `frame`
/// in world yards, the `cut` height in yards it is drawn at and its floor `mask`, none for a ground plan
/// that has floor everywhere in its frame. The Dungeons view decides which plan a point belongs to from
/// these. A missing or unreadable `plans.json` means no plans.
#[derive(Serialize, Deserialize, Clone)]
pub struct Plan {
    key: String,
    name: String,
    #[serde(skip_serializing)]
    file: String,
    frame: Frame,
    cut: f64,
    low: Option<f64>,
    mask: Option<Mask>,
}

#[derive(Deserialize)]
struct PlanRow {
    plans: Vec<Plan>,
}

/// A boss's place on a plan from the game's encounter journal, `dark/instances/bosses.json`
/// (tools/terrain/bosses.mjs): the journal's `name`, matched to the instance's own boss names and never
/// shown, the `plan` key, and the share of that plan's picture across `x` and down `y` in thousandths.
/// A missing or unreadable `bosses.json` means none.
#[derive(Serialize, Deserialize, Clone)]
pub struct JournalBoss {
    name: String,
    plan: String,
    x: f64,
    y: f64,
}

fn plans_dir(app: &AppHandle) -> Option<PathBuf> {
    app.path()
        .resource_dir()
        .ok()
        .map(|d| d.join("dark").join("instances"))
}

fn by_instance<T: DeserializeOwned>(app: &AppHandle, file: &str) -> HashMap<i64, T> {
    let Some(raw) = plans_dir(app).and_then(|d| std::fs::read(d.join(file)).ok()) else {
        return HashMap::new();
    };
    let rows: HashMap<String, T> = serde_json::from_slice(&raw).unwrap_or_default();
    rows.into_iter()
        .filter_map(|(id, row)| Some((id.parse().ok()?, row)))
        .collect()
}

fn load_plans(app: &AppHandle) -> HashMap<i64, Vec<Plan>> {
    by_instance::<PlanRow>(app, "plans.json")
        .into_iter()
        .map(|(id, row)| (id, row.plans))
        .collect()
}

#[derive(Serialize)]
pub struct DungeonsView {
    /// OpenMap's dungeon tables were read; when not, `reason` says why.
    catalog: bool,
    reason: Option<&'static str>,
    version: Option<String>,
    dungeons: Vec<CatDungeon>,
    book: DungeonBook,
    /// The floor plans of each instance by map id, in the order they are listed.
    plans: HashMap<i64, Vec<Plan>>,
    /// The journal's boss places on those plans, by map id.
    bosses: HashMap<i64, Vec<JournalBoss>>,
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
            plans: load_plans(&app),
            bosses: by_instance(&app, "bosses.json"),
        }
    })
    .await
}

/// One floor plan's picture as WebP; empty when `plans.json` has no plan `key` for `instance` or the
/// file is not there. Only a file `plans.json` names is read.
#[tauri::command(async)]
pub fn dungeon_plan_image(app: AppHandle, instance: i64, key: String) -> tauri::ipc::Response {
    let bytes = plans_dir(&app).and_then(|dir| {
        let plan = load_plans(&app)
            .remove(&instance)?
            .into_iter()
            .find(|p| p.key == key)?;
        let plain = Path::new(&plan.file).file_name()? == plan.file.as_str();
        plain.then(|| std::fs::read(dir.join(&plan.file)).ok())?
    });
    tauri::ipc::Response::new(bytes.unwrap_or_default())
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
