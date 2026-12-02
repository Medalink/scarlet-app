//! Settings > Storage: what Scarlet keeps on disk by kind, and the clears that lose nothing the user did not choose.

use crate::commands::{blocking, reload, state};
use scarlet::combatlog::{self, Kept};
use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};
use tauri::AppHandle;

#[derive(Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
enum Group {
    Recorded,
    Rebuilt,
    Cache,
    Game,
}

const GROUPS: [(Group, &str); 4] = [
    (Group::Recorded, "Recordings"),
    (Group::Rebuilt, "Rebuilt on export"),
    (Group::Cache, "Caches"),
    (Group::Game, "In the game folder"),
];

struct Ctx {
    out: PathBuf,
    wows: Vec<PathBuf>,
    logs: Vec<Kept>,
}

impl Ctx {
    fn new(out: PathBuf, wows: Vec<PathBuf>) -> Self {
        let logs = combatlog::kept(&wows, &out);
        Self { out, wows, logs }
    }

    fn characters(&self) -> Vec<PathBuf> {
        let Ok(read) = fs::read_dir(&self.out) else {
            return Vec::new();
        };
        let mut dirs: Vec<PathBuf> = read
            .filter_map(Result::ok)
            .map(|e| e.path())
            .filter(|p| p.join("payloads").is_dir())
            .collect();
        dirs.sort();
        dirs
    }

    fn inside(&self, path: &Path) -> bool {
        path.starts_with(&self.out)
            || self
                .wows
                .iter()
                .any(|w| path.starts_with(scarlet::gamedir::game_dir(w)))
    }

    fn has_source(&self, name: &str) -> bool {
        let log_len = self.logs.iter().find(|l| l.name == name).map(|l| l.len);
        combatlog::covers_stores(&self.out, name, log_len)
    }
}

enum Rule {
    Keep,
    Delete {
        label: &'static str,
        note: fn(&Ctx, &[PathBuf]) -> String,
    },
}

struct Kind {
    key: &'static str,
    label: &'static str,
    group: Group,
    find: fn(&Ctx) -> Vec<PathBuf>,
    rule: Rule,
    deletable: fn(&Ctx, &Path) -> bool,
}

fn always(_: &Ctx, _: &Path) -> bool {
    true
}

fn children(dir: PathBuf) -> Vec<PathBuf> {
    let mut paths: Vec<PathBuf> = fs::read_dir(dir)
        .map(|read| read.filter_map(Result::ok).map(|e| e.path()).collect())
        .unwrap_or_default();
    paths.sort();
    paths
}

fn files_named(ctx: &Ctx, names: &[&str]) -> Vec<PathBuf> {
    names
        .iter()
        .map(|n| ctx.out.join(n))
        .filter(|p| p.is_file())
        .collect()
}

fn find_payloads(ctx: &Ctx) -> Vec<PathBuf> {
    ctx.characters()
        .into_iter()
        .map(|c| c.join("payloads"))
        .collect()
}

fn find_text(ctx: &Ctx) -> Vec<PathBuf> {
    ctx.characters()
        .into_iter()
        .map(|c| c.join("scarlet.txt"))
        .filter(|p| p.is_file())
        .collect()
}

fn text_files(ctx: &Ctx) -> Vec<PathBuf> {
    ctx.characters()
        .into_iter()
        .flat_map(|c| [c.join("tables").join("events.csv"), c.join("scarlet.txt")])
        .filter(|p| p.is_file())
        .collect()
}

fn find_copies(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("combatlogs"))
        .into_iter()
        .filter(|p| p.extension().is_some_and(|e| e == "zst"))
        .collect()
}

fn find_client(ctx: &Ctx) -> Vec<PathBuf> {
    files_named(ctx, &["client-cache.json", "wdb-creatures.json"])
}

fn find_tables(ctx: &Ctx) -> Vec<PathBuf> {
    let mut found: Vec<PathBuf> = ctx
        .characters()
        .into_iter()
        .map(|c| c.join("tables"))
        .filter(|p| p.is_dir())
        .collect();
    if !found.is_empty() {
        found.extend(files_named(ctx, &["tables.rev"]));
    }
    found
}

fn find_stores(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("combatlogs"))
        .into_iter()
        .filter(|p| {
            p.extension()
                .is_some_and(|e| e == "deaths" || e == "fights")
        })
        .collect()
}

fn store_name(path: &Path) -> Option<&str> {
    path.file_name()?.to_str()?.rsplit_once('.').map(|(n, _)| n)
}

fn store_has_source(ctx: &Ctx, path: &Path) -> bool {
    store_name(path).is_some_and(|n| ctx.has_source(n))
}

fn find_shots(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("shots"))
}

fn find_openmap(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("openmap"))
}

fn find_dungeons(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("openmap-dungeons"))
}

fn find_site(ctx: &Ctx) -> Vec<PathBuf> {
    children(ctx.out.join("site"))
}

fn find_variables(ctx: &Ctx) -> Vec<PathBuf> {
    scarlet::export::find_sv_all(&ctx.wows).unwrap_or_default()
}

fn find_logs(ctx: &Ctx) -> Vec<PathBuf> {
    ctx.logs.iter().map(|l| l.path.clone()).collect()
}

fn log_is_copied(ctx: &Ctx, path: &Path) -> bool {
    ctx.logs.iter().any(|l| {
        l.path == path
            && l.settled
            && l.copied
            && fs::metadata(path).is_ok_and(|m| m.len() == l.len)
    })
}

fn note_copies(ctx: &Ctx, paths: &[PathBuf]) -> String {
    let only = paths
        .iter()
        .filter(|p| store_name(p).is_some_and(|n| !ctx.logs.iter().any(|l| l.name == n)))
        .count();
    match only {
        0 => "Each log is still in the game folder, so the next export copies it again.".into(),
        1 => {
            "1 copy is the only copy left of a log whose .txt is gone. Deleting it loses that log."
                .into()
        }
        n => format!(
            "{n} copies are the only copy left of a log whose .txt is gone. Deleting them loses those logs."
        ),
    }
}

fn note_tables(_: &Ctx, _: &[PathBuf]) -> String {
    "The next export writes them again from the recordings.".into()
}

fn note_stores(_: &Ctx, _: &[PathBuf]) -> String {
    "The next export reads each log again, from the log or its copy. A store whose log and copy are gone stays.".into()
}

fn note_text(_: &Ctx, _: &[PathBuf]) -> String {
    "A new scarlet.txt starts with the next events.".into()
}

fn note_logs(_: &Ctx, _: &[PathBuf]) -> String {
    "Only logs that stopped growing and have a full copy are deleted. The copy stays in Scarlet's data folder.".into()
}

fn note_cache(_: &Ctx, _: &[PathBuf]) -> String {
    "Made again when needed.".into()
}

const KINDS: &[Kind] = &[
    Kind {
        key: "payloads",
        label: "Recordings",
        group: Group::Recorded,
        find: find_payloads,
        rule: Rule::Keep,
        deletable: always,
    },
    Kind {
        key: "copies",
        label: "Combat log copies",
        group: Group::Recorded,
        find: find_copies,
        rule: Rule::Delete {
            label: "Delete copies",
            note: note_copies,
        },
        deletable: always,
    },
    Kind {
        key: "client",
        label: "Game client names",
        group: Group::Recorded,
        find: find_client,
        rule: Rule::Keep,
        deletable: always,
    },
    Kind {
        key: "text",
        label: "scarlet.txt",
        group: Group::Recorded,
        find: find_text,
        rule: Rule::Delete {
            label: "Delete scarlet.txt",
            note: note_text,
        },
        deletable: always,
    },
    Kind {
        key: "tables",
        label: "Tables",
        group: Group::Rebuilt,
        find: find_tables,
        rule: Rule::Delete {
            label: "Delete tables",
            note: note_tables,
        },
        deletable: always,
    },
    Kind {
        key: "stores",
        label: "Combat log stores",
        group: Group::Rebuilt,
        find: find_stores,
        rule: Rule::Delete {
            label: "Delete stores",
            note: note_stores,
        },
        deletable: store_has_source,
    },
    Kind {
        key: "shots",
        label: "Screenshot thumbnails",
        group: Group::Cache,
        find: find_shots,
        rule: Rule::Delete {
            label: "Delete thumbnails",
            note: note_cache,
        },
        deletable: always,
    },
    Kind {
        key: "openmap",
        label: "OpenMap zone art",
        group: Group::Cache,
        find: find_openmap,
        rule: Rule::Delete {
            label: "Delete zone art",
            note: note_cache,
        },
        deletable: always,
    },
    Kind {
        key: "openmap-dungeons",
        label: "OpenMap dungeon art",
        group: Group::Cache,
        find: find_dungeons,
        rule: Rule::Delete {
            label: "Delete dungeon art",
            note: note_cache,
        },
        deletable: always,
    },
    Kind {
        key: "site",
        label: "Website answers",
        group: Group::Cache,
        find: find_site,
        rule: Rule::Delete {
            label: "Delete answers",
            note: note_cache,
        },
        deletable: always,
    },
    Kind {
        key: "variables",
        label: "SavedVariables",
        group: Group::Game,
        find: find_variables,
        rule: Rule::Keep,
        deletable: always,
    },
    Kind {
        key: "logs",
        label: "Combat logs",
        group: Group::Game,
        find: find_logs,
        rule: Rule::Delete {
            label: "Delete copied logs",
            note: note_logs,
        },
        deletable: log_is_copied,
    },
];

#[derive(Default, Clone, Copy)]
struct Size {
    bytes: u64,
    files: u64,
}

impl Size {
    fn add(&mut self, other: Size) {
        self.bytes += other.bytes;
        self.files += other.files;
    }
}

fn measure(path: &Path, skip: &HashSet<PathBuf>) -> Size {
    let mut size = Size::default();
    if skip.contains(path) {
        return size;
    }
    let Ok(meta) = fs::symlink_metadata(path) else {
        return size;
    };
    if meta.is_file() {
        size.bytes = meta.len();
        size.files = 1;
    } else if meta.is_dir()
        && let Ok(read) = fs::read_dir(path)
    {
        for entry in read.filter_map(Result::ok) {
            size.add(measure(&entry.path(), skip));
        }
    }
    size
}

fn measure_all(paths: &[PathBuf]) -> Size {
    let none = HashSet::new();
    let mut size = Size::default();
    for p in paths {
        size.add(measure(p, &none));
    }
    size
}

#[derive(Serialize)]
struct ClearView {
    label: &'static str,
    frees_bytes: u64,
    note: String,
}

#[derive(Serialize)]
struct Row {
    key: &'static str,
    label: &'static str,
    group: Group,
    bytes: u64,
    files: u64,
    clear: Option<ClearView>,
}

#[derive(Serialize)]
struct GroupView {
    group: Group,
    label: &'static str,
    bytes: u64,
    files: u64,
}

#[derive(Serialize)]
struct TextExports {
    on: bool,
    bytes: u64,
}

#[derive(Serialize)]
struct Folder {
    path: String,
    bytes: u64,
}

/// What Settings > Storage shows: every kind with its size, the totals per group, the two folders, and the
/// watcher switch and store notes the page shows beside them. `freed` is the bytes a clear just freed.
#[derive(Serialize)]
pub struct StorageView {
    rows: Vec<Row>,
    groups: Vec<GroupView>,
    data_folder: Folder,
    game_folder: Folder,
    freed: u64,
    watch: bool,
    text_exports: TextExports,
    notes: scarlet::marks::StoreNotes,
}

fn build(ctx: &Ctx, freed: u64) -> StorageView {
    let mut rows = Vec::new();
    let mut claimed: HashSet<PathBuf> = HashSet::new();
    for kind in KINDS {
        let paths = (kind.find)(ctx);
        let size = measure_all(&paths);
        claimed.extend(paths.iter().cloned());
        let clear = match &kind.rule {
            Rule::Keep => None,
            Rule::Delete { label, note } => {
                let targets: Vec<PathBuf> = paths
                    .into_iter()
                    .filter(|p| (kind.deletable)(ctx, p))
                    .collect();
                let frees = measure_all(&targets);
                (frees.files > 0).then(|| ClearView {
                    label,
                    frees_bytes: frees.bytes,
                    note: note(ctx, &targets),
                })
            }
        };
        rows.push(Row {
            key: kind.key,
            label: kind.label,
            group: kind.group,
            bytes: size.bytes,
            files: size.files,
            clear,
        });
    }
    let other = measure(&ctx.out, &claimed);
    rows.insert(
        KINDS
            .iter()
            .position(|k| k.group != Group::Recorded)
            .unwrap_or(rows.len()),
        Row {
            key: "other",
            label: "Other files",
            group: Group::Recorded,
            bytes: other.bytes,
            files: other.files,
            clear: None,
        },
    );
    let groups: Vec<GroupView> = GROUPS
        .iter()
        .map(|&(group, label)| {
            let mut total = Size::default();
            for r in rows.iter().filter(|r| r.group == group) {
                total.add(Size {
                    bytes: r.bytes,
                    files: r.files,
                });
            }
            GroupView {
                group,
                label,
                bytes: total.bytes,
                files: total.files,
            }
        })
        .collect();
    let of = |wanted: &[Group]| -> u64 {
        groups
            .iter()
            .filter(|g| wanted.contains(&g.group))
            .map(|g| g.bytes)
            .sum()
    };
    let game_path = ctx
        .wows
        .first()
        .map(|w| scarlet::gamedir::game_dir(w).display().to_string())
        .unwrap_or_default();
    StorageView {
        data_folder: Folder {
            path: ctx.out.display().to_string(),
            bytes: of(&[Group::Recorded, Group::Rebuilt, Group::Cache]),
        },
        game_folder: Folder {
            path: game_path,
            bytes: of(&[Group::Game]),
        },
        groups,
        rows,
        freed,
        watch: crate::watch::WATCH_ON.load(std::sync::atomic::Ordering::Relaxed),
        text_exports: TextExports {
            on: scarlet::export::text_exports(&ctx.out),
            bytes: measure_all(&text_files(ctx)).bytes,
        },
        notes: scarlet::export::store_notes(&ctx.out),
    }
}

fn context(app: &AppHandle) -> Ctx {
    let s = state(app);
    let st = s.settings.lock().unwrap_or_else(|e| e.into_inner());
    Ctx::new(st.data.clone(), st.folders())
}

#[tauri::command]
pub async fn storage(app: AppHandle) -> StorageView {
    blocking(move || build(&context(&app), 0)).await
}

fn remove(path: &Path) -> Result<(), String> {
    let meta = fs::symlink_metadata(path).map_err(|e| format!("{}: {e}", path.display()))?;
    let done = if meta.is_dir() {
        fs::remove_dir_all(path)
    } else if meta.is_file() {
        fs::remove_file(path)
    } else {
        return Ok(());
    };
    done.map_err(|e| format!("{}: {e}", path.display()))
}

fn clear_kind(app: &AppHandle, key: &str) -> Result<StorageView, String> {
    let kind = KINDS
        .iter()
        .find(|k| k.key == key)
        .ok_or_else(|| format!("Nothing to clear for {key}."))?;
    if matches!(kind.rule, Rule::Keep) {
        return Err(format!("{} cannot be cleared.", kind.label));
    }
    let (freed, failed) = {
        let _one = scarlet::export::hold_exports();
        let ctx = context(app);
        let targets: Vec<PathBuf> = (kind.find)(&ctx)
            .into_iter()
            .filter(|p| ctx.inside(p) && (kind.deletable)(&ctx, p))
            .collect();
        let mut freed = 0;
        let mut failed: Vec<String> = Vec::new();
        for path in &targets {
            let size = measure(path, &HashSet::new());
            match remove(path) {
                Ok(()) => freed += size.bytes,
                Err(e) => failed.push(e),
            }
        }
        (freed, failed)
    };
    reload(app);
    if let Some(first) = failed.first() {
        return Err(format!(
            "Could not delete {} {}: {first}",
            failed.len(),
            if failed.len() == 1 { "item" } else { "items" }
        ));
    }
    Ok(build(&context(app), freed))
}

#[tauri::command]
pub async fn storage_clear(app: AppHandle, key: String) -> Result<StorageView, String> {
    blocking(move || clear_kind(&app, &key)).await
}

fn apply_text_exports(app: &AppHandle, on: bool, delete: bool) -> Result<StorageView, String> {
    let (freed, failed) = {
        let _one = scarlet::export::hold_exports();
        let ctx = context(app);
        scarlet::export::set_text_exports(&ctx.out, on)
            .map_err(|e| format!("{}: {e}", ctx.out.display()))?;
        let mut freed = 0;
        let mut failed: Vec<String> = Vec::new();
        if !on && delete {
            for path in text_files(&ctx) {
                let size = measure(&path, &HashSet::new());
                match remove(&path) {
                    Ok(()) => freed += size.bytes,
                    Err(e) => failed.push(e),
                }
            }
            let _ = fs::remove_file(ctx.out.join("tables.rev"));
        }
        (freed, failed)
    };
    if !on && delete {
        reload(app);
    }
    if let Some(first) = failed.first() {
        return Err(format!(
            "Could not delete {} {}: {first}",
            failed.len(),
            if failed.len() == 1 { "file" } else { "files" }
        ));
    }
    Ok(build(&context(app), freed))
}

#[tauri::command]
pub async fn set_text_exports(
    app: AppHandle,
    on: bool,
    delete: bool,
) -> Result<StorageView, String> {
    blocking(move || apply_text_exports(&app, on, delete)).await
}
