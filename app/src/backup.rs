//! Backups of the data folder and the settings file: one zip in a folder the player chose, made on
//! request or, when automatic backups are on, once the newest is older than the chosen number of days.

use crate::commands::{blocking, state};
use crate::settings;
use chrono::{Local, NaiveDateTime, TimeZone};
use serde::{Deserialize, Serialize};
use std::fs::{self, File};
use std::io::{self, ErrorKind};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, Ordering};
use tauri::{AppHandle, Emitter};
use zip::write::SimpleFileOptions;
use zip::{CompressionMethod, ZipWriter};

const DEFAULT_KEEP: u32 = 10;
const DEFAULT_EVERY_DAYS: u32 = 1;
const MAX_KEEP: u32 = 100;
const MAX_EVERY_DAYS: u32 = 90;
const DAY_MS: i64 = 86_400_000;
const RETRY_AFTER_FAILURE_MS: i64 = 3_600_000;
const PREFIX: &str = "Scarlet-backup-";
const STAMP: &str = "%Y%m%d-%H%M%S";
const ZIP: &str = ".zip";
const PART: &str = ".zip.part";
const NO_FOLDER: &str = "Choose a folder for backups first.";
const OUTSIDE_DATA: &str = "Choose a folder outside the data folder.";
const CHANGED: &str = "backup-changed";

/// What the player chose for backups. `last_ms` is when the newest one finished.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Backup {
    pub folder: PathBuf,
    #[serde(default)]
    pub auto: bool,
    #[serde(default = "default_keep")]
    pub keep: u32,
    #[serde(default = "default_every_days")]
    pub every_days: u32,
    #[serde(default)]
    pub last_ms: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub failure: Option<Failure>,
}

/// The last automatic backup that failed, kept until a backup succeeds or the folder changes.
#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Failure {
    pub ms: i64,
    pub message: String,
}

fn default_keep() -> u32 {
    DEFAULT_KEEP
}

fn default_every_days() -> u32 {
    DEFAULT_EVERY_DAYS
}

impl Backup {
    fn new(folder: PathBuf) -> Self {
        Self {
            folder,
            auto: false,
            keep: DEFAULT_KEEP,
            every_days: DEFAULT_EVERY_DAYS,
            last_ms: 0,
            failure: None,
        }
    }

    fn due(&self, now: i64) -> bool {
        let every = i64::from(self.every_days.clamp(1, MAX_EVERY_DAYS)) * DAY_MS;
        self.auto
            && now - self.last_ms >= every
            && self
                .failure
                .as_ref()
                .is_none_or(|f| now - f.ms >= RETRY_AFTER_FAILURE_MS)
    }
}

#[derive(Serialize)]
pub struct BackupItem {
    name: String,
    bytes: u64,
    ms: i64,
}

#[derive(Serialize)]
pub struct BackupView {
    backup: Option<Backup>,
    items: Vec<BackupItem>,
    running: bool,
}

static RUNNING: AtomicBool = AtomicBool::new(false);

struct Running;

impl Running {
    fn take() -> Option<Running> {
        RUNNING
            .compare_exchange(false, true, Ordering::SeqCst, Ordering::SeqCst)
            .is_ok()
            .then_some(Running)
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        RUNNING.store(false, Ordering::SeqCst);
    }
}

static PARTS: Mutex<Vec<PathBuf>> = Mutex::new(Vec::new());

fn parts() -> std::sync::MutexGuard<'static, Vec<PathBuf>> {
    PARTS.lock().unwrap_or_else(|e| e.into_inner())
}

/// Removes the zips being written, for the moment the app quits.
pub fn remove_unfinished() {
    for part in parts().drain(..) {
        let _ = fs::remove_file(part);
    }
}

fn announce(app: &AppHandle) {
    let _ = app.emit(CHANGED, ());
}

fn zip_error(e: zip::result::ZipError) -> String {
    e.to_string()
}

fn resolved(path: &Path) -> PathBuf {
    let mut rest = Vec::new();
    let mut at = path;
    loop {
        if let Ok(real) = at.canonicalize() {
            return rest.iter().rev().fold(real, |p, name| p.join(name));
        }
        match (at.parent(), at.file_name()) {
            (Some(parent), Some(name)) => {
                rest.push(name.to_owned());
                at = parent;
            }
            _ => return path.to_path_buf(),
        }
    }
}

fn folded(path: &Path) -> PathBuf {
    PathBuf::from(resolved(path).to_string_lossy().to_lowercase())
}

fn inside_data(folder: &Path, data: &Path) -> bool {
    folded(folder).starts_with(folded(data))
}

fn options() -> SimpleFileOptions {
    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated)
}

fn free_path(folder: &Path, prefix: &str) -> PathBuf {
    let mut at = Local::now();
    loop {
        let path = folder.join(format!("{prefix}{}.zip", at.format(STAMP)));
        if !path.exists() && !path.with_extension("zip.part").exists() {
            return path;
        }
        at += chrono::Duration::seconds(1);
    }
}

/// Writes a zip named `<prefix><date>-<time>.zip` into `folder`: under a temporary name first, and
/// renamed once `fill` has finished, so a reader never sees half a file.
pub fn write_zip(
    folder: &Path,
    prefix: &str,
    fill: impl FnOnce(&mut ZipWriter<File>, SimpleFileOptions) -> Result<(), String>,
) -> Result<PathBuf, String> {
    fs::create_dir_all(folder).map_err(|e| format!("{}: {e}", folder.display()))?;
    let path = free_path(folder, prefix);
    let part = path.with_extension("zip.part");
    parts().push(part.clone());
    let built = File::create(&part)
        .map_err(|e| format!("{}: {e}", part.display()))
        .and_then(|file| {
            let mut zip = ZipWriter::new(file);
            fill(&mut zip, options())?;
            zip.finish().map(drop).map_err(zip_error)
        })
        .and_then(|()| fs::rename(&part, &path).map_err(|e| e.to_string()));
    parts().retain(|p| *p != part);
    if let Err(e) = built {
        let _ = fs::remove_file(&part);
        return Err(e);
    }
    Ok(path)
}

fn add_tree(
    zip: &mut ZipWriter<File>,
    dir: &Path,
    name: &str,
    opts: SimpleFileOptions,
) -> Result<(), String> {
    zip.add_directory(format!("{name}/"), opts)
        .map_err(zip_error)?;
    let mut entries: Vec<fs::DirEntry> = match fs::read_dir(dir) {
        Ok(read) => read.filter_map(Result::ok).collect(),
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(format!("{}: {e}", dir.display())),
    };
    entries.sort_by_key(fs::DirEntry::file_name);
    for entry in entries {
        let path = entry.path();
        let file_name = entry.file_name().to_string_lossy().into_owned();
        let child = format!("{name}/{file_name}");
        let Ok(kind) = entry.file_type() else {
            continue;
        };
        let thumbnails = name == "out" && file_name == crate::shots::THUMB_DIR;
        if file_name.starts_with(PREFIX) || kind.is_symlink() || thumbnails {
            continue;
        }
        if kind.is_dir() {
            add_tree(zip, &path, &child, opts)?;
        } else {
            let mut file = match File::open(&path) {
                Ok(f) => f,
                Err(e) if e.kind() == ErrorKind::NotFound => continue,
                Err(e) => return Err(format!("{}: {e}", path.display())),
            };
            let big = file
                .metadata()
                .is_ok_and(|m| m.len() >= u64::from(u32::MAX));
            zip.start_file(child, opts.large_file(big))
                .map_err(zip_error)?;
            io::copy(&mut file, zip).map_err(|e| format!("{}: {e}", path.display()))?;
        }
    }
    Ok(())
}

fn stamp_of(name: &str, suffix: &str) -> Option<i64> {
    let stem = name.strip_prefix(PREFIX)?.strip_suffix(suffix)?;
    let at = NaiveDateTime::parse_from_str(stem, STAMP).ok()?;
    Some(
        Local
            .from_local_datetime(&at)
            .earliest()
            .map_or(0, |d| d.timestamp_millis()),
    )
}

fn list_items(folder: &Path) -> Vec<BackupItem> {
    let Ok(read) = fs::read_dir(folder) else {
        return Vec::new();
    };
    let mut items: Vec<BackupItem> = read
        .filter_map(Result::ok)
        .filter_map(|e| {
            let name = e.file_name().to_string_lossy().into_owned();
            let ms = stamp_of(&name, ZIP)?;
            let meta = e.metadata().ok().filter(fs::Metadata::is_file)?;
            Some(BackupItem {
                name,
                bytes: meta.len(),
                ms,
            })
        })
        .collect();
    items.sort_by(|a, b| b.name.cmp(&a.name));
    items
}

fn prune(folder: &Path, keep: u32, made: &Path) {
    let made = made.file_name().unwrap_or_default().to_string_lossy();
    let older = list_items(folder)
        .into_iter()
        .filter(|item| item.name != made)
        .skip((keep.max(1) - 1) as usize);
    for old in older {
        let _ = fs::remove_file(folder.join(old.name));
    }
}

fn remove_stale_parts(folder: &Path) {
    let Ok(read) = fs::read_dir(folder) else {
        return;
    };
    for entry in read.filter_map(Result::ok) {
        if stamp_of(&entry.file_name().to_string_lossy(), PART).is_some() {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn mirror(app: &AppHandle, cur: settings::Settings) {
    *state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = cur;
}

fn run(app: &AppHandle, automatic: bool) -> Result<(), String> {
    let busy = Running::take().ok_or("A backup is already running.")?;
    announce(app);
    let made = make(app);
    if let (true, Err(message)) = (automatic, &made) {
        let failure = Failure {
            ms: crate::run::now_ms(),
            message: message.clone(),
        };
        let recorded = settings::update(|c| {
            if let Some(b) = c.backup.as_mut() {
                b.failure = Some(failure);
            }
        });
        if let Ok(cur) = recorded {
            mirror(app, cur);
        }
    }
    drop(busy);
    announce(app);
    made
}

fn make(app: &AppHandle) -> Result<(), String> {
    let (cfg, data) = {
        let st = state(app)
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner());
        (st.backup.clone().ok_or(NO_FOLDER)?, st.data.clone())
    };
    if !data.is_dir() {
        return Err(format!(
            "The data folder {} does not exist.",
            data.display()
        ));
    }
    if inside_data(&cfg.folder, &data) {
        return Err(OUTSIDE_DATA.into());
    }
    fs::create_dir_all(&cfg.folder).map_err(|e| format!("{}: {e}", cfg.folder.display()))?;
    remove_stale_parts(&cfg.folder);
    let made = write_zip(&cfg.folder, PREFIX, |zip, opts| {
        add_tree(zip, &data, "out", opts)?;
        if let Ok(text) = fs::read(settings::path()) {
            zip.start_file("settings.json", opts).map_err(zip_error)?;
            io::Write::write_all(zip, &text).map_err(|e| e.to_string())?;
        }
        Ok(())
    })?;
    prune(&cfg.folder, cfg.keep, &made);
    let now = crate::run::now_ms();
    let cur = settings::update(|c| {
        if let Some(b) = c.backup.as_mut() {
            b.last_ms = now;
            b.failure = None;
        }
    })?;
    mirror(app, cur);
    Ok(())
}

/// Starts a backup in the background when they are on and the newest is older than the chosen
/// number of days. Called after the app starts and after each reload of the store.
pub fn maybe_auto(app: &AppHandle) {
    let due = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .backup
        .as_ref()
        .is_some_and(|b| b.due(crate::run::now_ms()));
    if !due || RUNNING.load(Ordering::SeqCst) {
        return;
    }
    let app = app.clone();
    std::thread::spawn(move || {
        let _ = run(&app, true);
    });
}

fn view(app: &AppHandle) -> BackupView {
    let backup = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .backup
        .clone();
    let items = backup
        .as_ref()
        .map(|b| list_items(&b.folder))
        .unwrap_or_default();
    BackupView {
        backup,
        items,
        running: RUNNING.load(Ordering::SeqCst),
    }
}

/// The backup settings and the backups in the chosen folder, newest first.
#[tauri::command]
pub async fn backup_get(app: AppHandle) -> BackupView {
    blocking(move || view(&app)).await
}

/// Changes the folder, automatic backups on or off, how often and how many to keep; a value left
/// out stays. Turning automatic backups on makes one at once when none is recent.
#[tauri::command]
pub async fn backup_set(
    app: AppHandle,
    folder: Option<String>,
    auto: Option<bool>,
    keep: Option<u32>,
    every_days: Option<u32>,
) -> Result<BackupView, String> {
    blocking(move || {
        let folder = folder
            .map(|f| PathBuf::from(f.trim()))
            .filter(|p| !p.as_os_str().is_empty());
        let known = state(&app)
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .backup
            .is_some();
        if folder.is_none() && !known {
            return Err(NO_FOLDER.to_string());
        }
        if let Some(f) = &folder {
            if settings::portable() && !settings::not_on_c(f) {
                return Err("The backup folder must not be on C:.".into());
            }
            let data = state(&app)
                .settings
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .data
                .clone();
            if inside_data(f, &data) {
                return Err(OUTSIDE_DATA.into());
            }
            fs::create_dir_all(f).map_err(|e| format!("{}: {e}", f.display()))?;
        }
        let cur = settings::update(|c| {
            let b = c
                .backup
                .get_or_insert_with(|| Backup::new(folder.clone().unwrap_or_default()));
            if let Some(f) = folder {
                if b.folder != f {
                    b.last_ms = 0;
                    b.failure = None;
                }
                b.folder = f;
            }
            if let Some(a) = auto {
                b.auto = a;
            }
            if let Some(k) = keep {
                b.keep = k.clamp(1, MAX_KEEP);
            }
            if let Some(d) = every_days {
                b.every_days = d.clamp(1, MAX_EVERY_DAYS);
            }
        })?;
        mirror(&app, cur);
        maybe_auto(&app);
        Ok(view(&app))
    })
    .await
}

/// Makes a backup now and returns the settings and the list as they are afterwards.
#[tauri::command]
pub async fn backup_now(app: AppHandle) -> Result<BackupView, String> {
    blocking(move || {
        run(&app, false)?;
        Ok(view(&app))
    })
    .await
}
