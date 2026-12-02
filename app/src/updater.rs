//! Self-update from the GitHub releases of Medalink/scarlet-app.
//!
//! Two tracks, both read from a `latest.json` that `scripts/release.ps1` publishes:
//! - Release: the asset of the latest release (`releases/latest/download/latest.json`).
//! - Beta: the asset of the fixed `beta-channel` release, which the script replaces on every
//!   publish with the newer of the newest beta and the latest release.
//!
//! The plugin downloads the installer and checks its minisign signature against the key in
//! `tauri.conf.json`. The shared `fleet-updater` crate carries the tracks, the dev-build rule,
//! the override base, the feed URLs, the notes cleaning and the feed check; this module passes
//! Scarlet's names and URLs in and keeps what is Scarlet's own: the addon entry of the feed,
//! the release-notes list, restart-rebuilt, and the install and UI commands. A build whose
//! version is the placeholder `0.0.0-dev` (a plain `cargo build`) reads the feed to show the
//! latest versions, but never offers the installer or syncs the addon, unless
//! `SCARLET_UPDATE_BASE` points it at a test server: `<base>/<release|beta>/latest.json` and
//! `<base>/releases.json`.

use crate::commands::state;
use crate::settings;
use fleet_updater::{is_dev, override_base};
use semver::Version;
use serde::{Deserialize, Serialize};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant, SystemTime};
use tauri::{AppHandle, Emitter};
use tauri_plugin_updater::Update;

pub use fleet_updater::Track;

const FEEDS: &str = "https://github.com/Medalink/scarlet-app/releases";
const RELEASES_API: &str = "https://api.github.com/repos/Medalink/scarlet-app/releases?per_page=40";
/// Test servers: where the feeds and the release list come from instead of GitHub.
pub const BASE_ENV: &str = "SCARLET_UPDATE_BASE";
const RECHECK: Duration = Duration::from_secs(15 * 60);
const NOTES_KEPT: usize = 8;
const NOTES_CACHE: Duration = Duration::from_secs(600);
const REBUILT_POLL: Duration = Duration::from_secs(120);

const NOTES_DROP_PREFIXES: &[&str] = &[
    "Install:",
    "App commit:",
    "Addon commit:",
    "Beta of ",
    "Built from the same commits",
];

fn config() -> fleet_updater::UpdaterConfig {
    fleet_updater::UpdaterConfig {
        base_env: BASE_ENV,
        feed_base: FEEDS.into(),
        beta_channel: "beta-channel".into(),
        notes_drop_prefixes: NOTES_DROP_PREFIXES,
    }
}

/// The app's version, from the shared crate.
pub fn version(app: &AppHandle) -> Version {
    fleet_updater::version(app)
}

/// The app offers to install a newer build of itself and keeps the addon current: released
/// builds only. Every build reads the feed.
pub fn enabled(app: &AppHandle) -> bool {
    fleet_updater::enabled(&version(app), BASE_ENV)
}

/// The saved track; unset follows the installed build, so a beta build keeps getting betas.
pub fn track(app: &AppHandle) -> Track {
    let saved = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .track
        .clone();
    Track::resolve(saved.as_deref(), &version(app))
}

/// What a feed's `addon` entry says: the zip to keep the WoW addon on. Its signature is the
/// `.sig` of the zip, made with the same key as the installer's.
#[derive(Clone, Deserialize)]
pub struct AddonOffer {
    pub version: String,
    pub url: String,
    pub signature: String,
    /// The top-level folders in the zip, when it carries more than `Scarlet`.
    #[serde(default)]
    pub folders: Vec<String>,
}

#[derive(Clone)]
pub struct FeedInfo {
    pub version: Version,
    pub addon: Option<AddonOffer>,
}

struct Shared {
    update: Option<Update>,
    feed: Option<FeedInfo>,
    notes: String,
    date: Option<String>,
    checked_ms: Option<i64>,
    ok_ms: Option<i64>,
    error: Option<String>,
    checking: bool,
    installing: bool,
    pending: bool,
}

static SHARED: Mutex<Shared> = Mutex::new(Shared {
    update: None,
    feed: None,
    notes: String::new(),
    date: None,
    checked_ms: None,
    ok_ms: None,
    error: None,
    checking: false,
    installing: false,
    pending: false,
});

fn shared() -> std::sync::MutexGuard<'static, Shared> {
    SHARED.lock().unwrap_or_else(|e| e.into_inner())
}

/// The feed read by the last successful check (whatever its version).
pub fn current_feed() -> Option<FeedInfo> {
    shared().feed.clone()
}

struct Found {
    update: Option<Update>,
    feed: Option<FeedInfo>,
    notes: String,
    date: Option<String>,
}

async fn fetch(app: &AppHandle) -> Result<Found, String> {
    let current = version(app);
    let found = fleet_updater::check(app, &config(), track(app), &current).await?;
    let addon = found
        .raw_json
        .as_ref()
        .and_then(|feed| feed.get("addon"))
        .and_then(|a| serde_json::from_value::<AddonOffer>(a.clone()).ok());
    Ok(Found {
        update: found.update,
        feed: found.version.map(|remote| FeedInfo {
            version: remote,
            addon,
        }),
        notes: found.notes,
        date: found.date,
    })
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

/// Reads the feed of the chosen track, keeps the update it offers, then lets the addon follow it.
/// A check that started on the old track, or that was overtaken by a track switch, runs again so
/// the answer that lands is always the answer of the track chosen now.
pub async fn refresh(app: &AppHandle) {
    loop {
        {
            let mut s = shared();
            if s.installing {
                return;
            }
            if s.checking {
                s.pending = true;
                return;
            }
            s.checking = true;
        }
        let start_track = track(app);
        let result = fetch(app).await;
        let stale = track(app) != start_track;
        let again;
        {
            let mut s = shared();
            s.checking = false;
            again = std::mem::take(&mut s.pending) || stale;
            if !stale {
                s.checked_ms = Some(now_ms());
                match result {
                    Ok(f) => {
                        s.ok_ms = s.checked_ms;
                        s.error = None;
                        s.update = f.update;
                        s.feed = f.feed;
                        s.notes = f.notes;
                        s.date = f.date;
                    }
                    Err(e) => s.error = Some(e),
                }
            }
        }
        if !stale {
            crate::addon_sync::run(app);
            let _ = app.emit("update-changed", info(app));
        }
        if !again {
            return;
        }
    }
}

/// A check in the background, e.g. after the WoW folder changed.
pub fn kick(app: AppHandle) {
    std::thread::spawn(move || tauri::async_runtime::block_on(refresh(&app)));
}

/// Checks a little after start and every 15 minutes while the app is open.
pub fn spawn(app: AppHandle) {
    let watcher = app.clone();
    std::thread::spawn(move || {
        while !rebuilt() {
            std::thread::sleep(REBUILT_POLL);
        }
        let _ = watcher.emit("update-changed", info(&watcher));
    });
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_secs(10));
        loop {
            tauri::async_runtime::block_on(refresh(&app));
            std::thread::sleep(RECHECK);
        }
    });
}

static STARTED_AS: OnceLock<Option<(u64, SystemTime)>> = OnceLock::new();

fn exe_stamp() -> Option<(u64, SystemTime)> {
    let meta = std::fs::metadata(std::env::current_exe().ok()?).ok()?;
    Some((meta.len(), meta.modified().ok()?))
}

/// Records the exe this process runs, for [`rebuilt`]. Call before anything can replace it.
pub fn note_start() {
    STARTED_AS.get_or_init(exe_stamp);
}

/// True once a newer build has replaced this exe on disk, as the edge builder does to the dev
/// copy while it runs.
pub fn rebuilt() -> bool {
    let start = STARTED_AS.get_or_init(exe_stamp);
    start.is_some() && exe_stamp().is_some_and(|now| Some(now) != *start)
}

/// Starts the exe on disk and closes this window; the new process waits for this one to exit.
#[tauri::command]
pub fn restart_rebuilt(app: AppHandle) -> Result<(), String> {
    use std::os::windows::process::CommandExt;
    use windows_sys::Win32::System::Threading::DETACHED_PROCESS;
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    let mut cmd = std::process::Command::new(&exe);
    cmd.args(
        std::env::args_os()
            .skip(1)
            .filter(|a| a != crate::launch::RESTARTED),
    )
    .arg(crate::launch::RESTARTED)
    .creation_flags(DETACHED_PROCESS);
    if let Some(dir) = exe.parent() {
        cmd.current_dir(dir);
    }
    cmd.spawn()
        .map_err(|e| format!("Scarlet could not restart: {e}"))?;
    crate::placement::save_now(&app);
    app.exit(0);
    Ok(())
}

#[derive(Serialize, Clone)]
pub struct Offered {
    version: String,
    notes: String,
    date: Option<String>,
}

#[derive(Serialize, Clone)]
pub struct Info {
    /// The build's version; "0.0.0-dev" for a build nobody released.
    version: String,
    dev: bool,
    enabled: bool,
    track: &'static str,
    checking: bool,
    installing: bool,
    checked_ms: Option<i64>,
    ok_ms: Option<i64>,
    error: Option<String>,
    /// The newest version on the chosen track, when it has one.
    latest: Option<String>,
    offered: Option<Offered>,
    /// On a beta of a release that is not out yet while on the Release track.
    ahead_of_track: bool,
    /// A newer build replaced this exe on disk; a restart runs it.
    rebuilt: bool,
}

pub fn info(app: &AppHandle) -> Info {
    let v = version(app);
    let track = track(app);
    let s = shared();
    let ahead = s.feed.as_ref().is_some_and(|f| f.version < v) && !is_dev(&v);
    Info {
        version: v.to_string(),
        dev: is_dev(&v),
        enabled: enabled(app),
        track: track.key(),
        checking: s.checking,
        installing: s.installing,
        checked_ms: s.checked_ms,
        ok_ms: s.ok_ms,
        error: s.error.clone(),
        latest: s.feed.as_ref().map(|f| f.version.to_string()),
        offered: s.update.as_ref().map(|u| Offered {
            version: u.version.clone(),
            notes: s.notes.clone(),
            date: s.date.clone(),
        }),
        ahead_of_track: ahead,
        rebuilt: rebuilt(),
    }
}

#[tauri::command]
pub fn update_info(app: AppHandle) -> Info {
    info(&app)
}

#[tauri::command]
pub async fn update_check(app: AppHandle) -> Info {
    refresh(&app).await;
    info(&app)
}

#[tauri::command]
pub async fn set_track(app: AppHandle, track: String) -> Result<Info, String> {
    let t = Track::parse(&track).ok_or("Update track must be release or beta.")?;
    let cur = settings::update(|c| c.track = Some(t.key().to_string()))?;
    *state(&app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner()) = cur;
    {
        // What the old track offered is not an offer on this one.
        let mut s = shared();
        s.update = None;
        s.feed = None;
        s.notes.clear();
        s.error = None;
    }
    NOTES.lock().unwrap_or_else(|e| e.into_inner()).take();
    refresh(&app).await;
    Ok(info(&app))
}

/// Downloads the offered installer, checks its signature and runs it. On Windows the installer
/// takes over: this process exits and the new version starts.
#[tauri::command]
pub async fn update_install(app: AppHandle) -> Result<(), String> {
    let update = {
        let mut s = shared();
        if s.installing {
            return Err("An update is already installing.".into());
        }
        let u = s.update.clone().ok_or("There is no update to install.")?;
        s.installing = true;
        u
    };
    let _ = app.emit("update-changed", info(&app));
    crate::placement::save_now(&app);
    let emitter = app.clone();
    let mut done = 0u64;
    let result = update
        .download_and_install(
            move |chunk, total| {
                done += chunk as u64;
                let _ = emitter.emit("update-progress", (done, total));
            },
            || {},
        )
        .await;
    // Past here the install failed: a successful one has already ended the process.
    shared().installing = false;
    let _ = app.emit("update-changed", info(&app));
    match result {
        Ok(()) => Ok(()),
        Err(e) => Err(format!("The update was not installed: {e}")),
    }
}

#[derive(Serialize, Clone)]
pub struct Note {
    tag: String,
    version: String,
    prerelease: bool,
    date: String,
    body: String,
}

#[derive(Deserialize)]
struct ApiRelease {
    tag_name: String,
    #[serde(default)]
    draft: bool,
    #[serde(default)]
    prerelease: bool,
    #[serde(default)]
    published_at: Option<String>,
    #[serde(default)]
    body: Option<String>,
}

static NOTES: Mutex<Option<(Instant, Track, Vec<Note>)>> = Mutex::new(None);

pub fn http_agent() -> ureq::Agent {
    ureq::Agent::config_builder()
        .timeout_global(Some(Duration::from_secs(60)))
        .user_agent(concat!("scarlet-app/", env!("CARGO_PKG_VERSION")))
        .build()
        .into()
}

fn notes_from(json: &str, track: Track) -> Result<Vec<Note>, String> {
    let releases: Vec<ApiRelease> =
        serde_json::from_str(json).map_err(|e| format!("The release list is not readable: {e}"))?;
    let mut out: Vec<(Version, Note)> = Vec::new();
    for r in releases {
        // Only the releases the script made: vX.Y.Z and vX.Y.Z-beta.N, not the feed's own release.
        let Some(v) = r
            .tag_name
            .strip_prefix('v')
            .and_then(|t| Version::parse(t).ok())
        else {
            continue;
        };
        let plain = v.pre.is_empty();
        let beta = v.pre.as_str().starts_with("beta.");
        if r.draft || !(plain || beta) || (r.prerelease && track == Track::Release) {
            continue;
        }
        out.push((
            v.clone(),
            Note {
                tag: r.tag_name,
                version: v.to_string(),
                prerelease: !plain,
                date: r.published_at.unwrap_or_default(),
                body: fleet_updater::clean_notes(
                    r.body.as_deref().unwrap_or(""),
                    NOTES_DROP_PREFIXES,
                ),
            },
        ));
    }
    out.sort_by(|a, b| b.0.cmp(&a.0));
    Ok(out.into_iter().take(NOTES_KEPT).map(|(_, n)| n).collect())
}

/// The notes of the newest releases on the chosen track, from their GitHub release bodies.
#[tauri::command(async)]
pub fn release_notes(app: AppHandle) -> Result<Vec<Note>, String> {
    let track = track(&app);
    if let Some((at, t, notes)) = NOTES.lock().unwrap_or_else(|e| e.into_inner()).as_ref()
        && *t == track
        && at.elapsed() < NOTES_CACHE
    {
        return Ok(notes.clone());
    }
    let url = match override_base(BASE_ENV) {
        Some(base) => format!("{base}/releases.json"),
        None => RELEASES_API.to_string(),
    };
    let mut resp = http_agent()
        .get(&url)
        .header("Accept", "application/vnd.github+json")
        .call()
        .map_err(|e| format!("Could not read the release notes: {e}"))?;
    let text = resp
        .body_mut()
        .read_to_string()
        .map_err(|e| format!("Could not read the release notes: {e}"))?;
    let notes = notes_from(&text, track)?;
    *NOTES.lock().unwrap_or_else(|e| e.into_inner()) = Some((Instant::now(), track, notes.clone()));
    Ok(notes)
}
