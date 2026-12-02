//! Uploading to the Scarlet website, from Settings. The work is `scarlet::upload`; this file
//! holds the app's switches, runs an upload in the background after each export, and answers the
//! Settings view. With uploading off nothing here makes a network request.

use crate::commands::{blocking, state, with_store};
use crate::settings::{self, Settings};
use crate::store::Store;
use scarlet::upload::api::jitter;
use scarlet::upload::config::{self, UploadConfig};
use scarlet::upload::keys;
use scarlet::upload::session::{self, Session};
use scarlet::upload::state as ustate;
use serde::Serialize;
use std::collections::BTreeMap;
use std::path::Path;
use std::sync::Mutex;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Emitter};

static OPEN_LOCK: Mutex<()> = Mutex::new(());

fn open_session_locked(
    cfg: &UploadConfig,
    out: &Path,
    store: &dyn keys::KeyStore,
    create: bool,
) -> scarlet::upload::Result<Option<Session>> {
    let _one = OPEN_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    Session::open(cfg, out, store, create)
}

/// True while an upload runs. A second request while one runs sets `PENDING`, and the running
/// thread goes round once more, so uploads never overlap and none is lost.
static BUSY: AtomicBool = AtomicBool::new(false);
static PENDING: AtomicBool = AtomicBool::new(false);
const RETRY_SECS: [u64; 4] = [30, 120, 600, 1800];
const LAUNCH_SPREAD_MS: u64 = 60_000;
static RETRY_STEP: AtomicUsize = AtomicUsize::new(0);
static SYNCS_ASKED: AtomicU64 = AtomicU64::new(0);
/// The one quiet line the last upload left, if it failed.
static LAST_ERROR: Mutex<Option<String>> = Mutex::new(None);
/// What the website removed behind the player's back, said once.
static LAST_NOTE: Mutex<Option<String>> = Mutex::new(None);

#[derive(Serialize)]
pub struct GroupRow {
    key: String,
    label: String,
    switchable: bool,
    on: bool,
}

#[derive(Serialize)]
pub struct CharRow {
    name: String,
    on: bool,
    /// Epoch seconds of the last finished sync, 0 for never.
    last_sync: u64,
    sessions: u64,
    parts: usize,
    last_sent: u64,
    total_sent: u64,
}

#[derive(Serialize)]
pub struct UploadView {
    enabled: bool,
    server: String,
    /// Why uploading cannot be turned on; None when the address is usable.
    problem: Option<String>,
    groups: Vec<GroupRow>,
    characters: Vec<CharRow>,
    /// True once anything was uploaded from this PC, so a switched-off group has something to keep
    /// or remove.
    uploaded: bool,
    /// The link code `upload_link` issued last, for the code box, until a newer one replaces it.
    link_code: Option<String>,
    busy: bool,
    error: Option<String>,
    note: Option<String>,
    /// The last uploads, newest first.
    log: Vec<ustate::LogEntry>,
    log_total: usize,
    encrypted: bool,
    linked: bool,
}

/// What the connection check found, for the strip at the top of Settings > Scarletweb.io.
#[derive(Serialize, Clone)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum ConnectionStatus {
    Off {
        server: String,
        encrypted: bool,
    },
    InvalidServer {
        server: String,
        problem: String,
    },
    Connected {
        server: String,
        encrypted: bool,
        linked: bool,
        characters: u64,
        latency_ms: u64,
        checked_at: u64,
    },
    Error {
        server: String,
        encrypted: bool,
        code: Option<String>,
        message: String,
        checked_at: u64,
    },
}

static LINK_CODE: Mutex<Option<String>> = Mutex::new(None);
static LINKED: AtomicBool = AtomicBool::new(false);
static LINK_KNOWN: AtomicBool = AtomicBool::new(false);
static SYNCING: AtomicBool = AtomicBool::new(false);

/// Whether a sync is running now.
pub fn is_busy() -> bool {
    SYNCING.load(Ordering::Acquire)
}

/// Whether the app has checked link status with the website since startup or server change.
pub fn is_link_known() -> bool {
    LINK_KNOWN.load(Ordering::Acquire)
}

/// Whether the last link check found the app linked to the website.
pub fn is_linked() -> bool {
    LINKED.load(Ordering::Acquire)
}

/// The last upload error, if the last attempt failed.
pub fn last_error() -> Option<String> {
    LAST_ERROR.lock().ok().and_then(|e| e.clone())
}

fn web_digest(s: &Settings) -> scarlet::overview::WebDigest {
    let cfg = &s.upload;
    let on = cfg.enabled && cfg.server_problem().is_none();
    let site = config::site(&cfg.server);
    let host = site
        .strip_prefix("https://")
        .or_else(|| site.strip_prefix("http://"))
        .unwrap_or(&site)
        .to_string();
    scarlet::overview::WebDigest {
        upload: on,
        linked: on && LINKED.load(Ordering::Relaxed),
        host,
        shared: session::list_characters(&s.data)
            .into_iter()
            .map(|name| {
                let shared = cfg.character_on(&name);
                (name, shared)
            })
            .collect(),
        ..Default::default()
    }
}

/// Tells the digest what uploading is, before the first export of a launch.
pub fn init_web() {
    let s = settings::load();
    let web = web_digest(&s);
    use_site_cache(&s, web.upload);
    scarlet::overview::set_web(Some(web));
}

fn publish_web(s: &Settings) {
    let web = web_digest(s);
    use_site_cache(s, web.upload);
    scarlet::export::set_web(&s.folders(), &s.data, Some(web));
}

fn use_site_cache(s: &Settings, on: bool) {
    scarlet::site::set_use_cache(on);
    if !on {
        scarlet::site::clear(&s.data);
    }
}

fn is_encrypted(server: &str) -> bool {
    config::site(server).starts_with("https://")
}

fn view() -> UploadView {
    let s = settings::load();
    let cfg = s.upload.clone();
    let st = ustate::load(&s.data);
    let groups = config::all_groups()
        .into_iter()
        .filter(|g| g.key != "names")
        .map(|g| GroupRow {
            on: cfg.group_on(&g.key),
            key: g.key,
            label: g.label,
            switchable: g.switchable,
        })
        .collect();
    let characters = session::list_characters(&s.data)
        .into_iter()
        .map(|name| {
            let c = st.characters.get(&name).cloned().unwrap_or_default();
            CharRow {
                on: cfg.character_on(&name),
                last_sync: c.last_sync,
                sessions: c.sessions,
                parts: c.acked.len(),
                last_sent: c.last_sent,
                total_sent: c.total_sent,
                name,
            }
        })
        .collect();
    UploadView {
        encrypted: is_encrypted(&cfg.server),
        linked: cfg.enabled && LINKED.load(Ordering::Relaxed),
        log_total: st.log.len(),
        enabled: cfg.enabled,
        problem: cfg.server_problem(),
        server: cfg.server,
        groups,
        characters,
        uploaded: st.characters.values().any(|c| c.last_sync > 0),
        link_code: LINK_CODE.lock().ok().and_then(|c| c.clone()),
        busy: BUSY.load(Ordering::Relaxed),
        error: LAST_ERROR.lock().ok().and_then(|e| e.clone()),
        note: LAST_NOTE.lock().ok().and_then(|e| e.clone()),
        log: st.log.iter().rev().take(20).cloned().collect(),
    }
}

/// Change the upload settings on disk and in the running app.
fn change(app: &AppHandle, f: impl FnOnce(&mut UploadConfig)) -> Result<Settings, String> {
    let cur = settings::update(|s| f(&mut s.upload))?;
    state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .upload = cur.upload.clone();
    Ok(cur)
}

/// A character that was renamed keeps the upload choice made for its old name.
pub fn follow_renames(app: &AppHandle, renamed: &BTreeMap<String, String>) {
    if settings::load()
        .upload
        .characters
        .keys()
        .any(|name| renamed.contains_key(name))
    {
        let _ = change(app, |c| {
            c.follow_renames(renamed);
        });
    }
}

fn set_error(e: Option<String>) {
    if let Ok(mut l) = LAST_ERROR.lock() {
        *l = e;
    }
}

fn set_note(n: Option<String>) {
    if let Ok(mut l) = LAST_NOTE.lock() {
        *l = n;
    }
}

/// Uploads in the background when uploading is on: after an export wrote new lines, when the app
/// opens, and when uploading is switched on.
pub fn start_if_on(app: &AppHandle) {
    let cfg = settings::load().upload;
    if cfg.enabled && cfg.server_problem().is_none() {
        start(app);
    }
}

/// `start_if_on` after a random wait of up to a minute, so apps a release restarts together do not sync together.
pub fn start_if_on_after_launch(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(
            jitter(LAUNCH_SPREAD_MS).saturating_sub(Duration::from_millis(LAUNCH_SPREAD_MS / 2)),
        );
        start_if_on(&app);
    });
}

fn start(app: &AppHandle) {
    RETRY_STEP.store(0, Ordering::Release);
    SYNCS_ASKED.fetch_add(1, Ordering::AcqRel);
    spawn_sync(app);
}

fn retry_later(app: &AppHandle) {
    let step = RETRY_STEP.fetch_add(1, Ordering::AcqRel);
    let Some(secs) = RETRY_SECS.get(step) else {
        return;
    };
    let asked = SYNCS_ASKED.load(Ordering::Acquire);
    let app = app.clone();
    let wait = jitter(secs * 1000);
    std::thread::spawn(move || {
        std::thread::sleep(wait);
        if SYNCS_ASKED.load(Ordering::Acquire) == asked {
            spawn_sync(&app);
        }
    });
}

fn spawn_sync(app: &AppHandle) {
    if BUSY.swap(true, Ordering::AcqRel) {
        PENDING.store(true, Ordering::Release);
        return;
    }
    SYNCING.store(true, Ordering::Release);
    let _ = app.emit("live-status", ());
    let app = app.clone();
    std::thread::spawn(move || {
        loop {
            PENDING.store(false, Ordering::Release);
            if run_once(&app) && !PENDING.load(Ordering::Acquire) {
                retry_later(&app);
            }
            if !PENDING.load(Ordering::Acquire) {
                break;
            }
        }
        SYNCING.store(false, Ordering::Release);
        BUSY.store(false, Ordering::Release);
        let _ = app.emit("live-status", ());
    });
}

fn run_once(app: &AppHandle) -> bool {
    let s = settings::load();
    let cfg = s.upload.clone();
    if !cfg.enabled {
        return false;
    }
    let mut sess = match open_session_locked(&cfg, &s.data, keys::system_store().as_ref(), true) {
        Ok(Some(sess)) => sess,
        Ok(None) => return false,
        Err(e) => {
            let _ = ustate::record(
                &s.data,
                ustate::LogEntry {
                    at: ustate::now(),
                    error: Some(e.to_string()),
                    ..Default::default()
                },
            );
            set_error(Some(e.to_string()));
            return e.transient();
        }
    };
    let reports = sess.sync_all(None);
    let mut refused: Vec<String> = Vec::new();
    for r in &reports {
        refused.extend(r.refused.iter().cloned());
    }
    refused.sort();
    refused.dedup();
    if !refused.is_empty() {
        let _ = change(app, |c| {
            for g in &refused {
                c.groups.insert(g.clone(), false);
            }
        });
        let all = config::all_groups();
        let names: Vec<String> = refused
            .iter()
            .map(|k| {
                all.iter()
                    .find(|g| g.key == *k)
                    .map(|g| g.label.clone())
                    .unwrap_or_else(|| k.clone())
            })
            .collect();
        let pronoun = if names.len() == 1 {
            "It is"
        } else {
            "They are"
        };
        set_note(Some(format!(
            "The website removed {}. {pronoun} switched off here.",
            names.join(", ")
        )));
    }
    if reports.iter().all(|r| !r.failed) {
        send_feats_seen(&mut sess, &s);
    }
    let failed = reports.iter().find(|r| r.failed);
    set_error(failed.and_then(|r| r.note.clone()));
    publish_web(&settings::load());
    reports.iter().any(|r| r.retry)
}

fn set_linked(linked: bool) -> bool {
    LINK_KNOWN.store(true, Ordering::Release);
    LINKED.swap(linked, Ordering::AcqRel) != linked
}

fn send_feats_seen(sess: &mut Session, s: &Settings) {
    let Ok(linked) = sess.me().map(|m| !m.offers_link()) else {
        return;
    };
    set_linked(linked);
    if !linked {
        return;
    }
    for (character, shown) in scarlet::export::feats_seen_unsent(&s.folders(), &s.data) {
        if s.upload.character_on(&character) {
            send_shown(sess, &s.data, &character, &shown);
        }
    }
}

fn send_shown(sess: &mut Session, data: &Path, character: &str, shown: &BTreeMap<String, u8>) {
    match sess.feats_seen(character, shown) {
        Ok(()) => scarlet::export::feats_seen_sent(data, character, shown),
        Err(scarlet::upload::Error::Api { status: 422, .. }) if shown.len() > 1 => {
            for (key, tier) in shown {
                let one = BTreeMap::from([(key.clone(), *tier)]);
                send_shown(sess, data, character, &one);
            }
        }
        Err(scarlet::upload::Error::Api { status: 422, .. }) => {
            scarlet::export::feats_seen_sent(data, character, shown);
        }
        Err(_) => {}
    }
}

#[tauri::command]
pub async fn upload_get() -> UploadView {
    blocking(view).await
}

#[tauri::command]
pub async fn upload_set_enabled(app: AppHandle, on: bool) -> Result<UploadView, String> {
    blocking(move || {
        if on && let Some(p) = settings::load().upload.server_problem() {
            return Err(format!("{p} Uploading cannot be turned on."));
        }
        let cur = change(&app, |c| c.enabled = on)?;
        set_error(None);
        set_note(None);
        publish_web(&cur);
        if on {
            start_if_on(&app);
        }
        Ok(view())
    })
    .await
}

#[tauri::command]
pub async fn upload_set_server(app: AppHandle, server: String) -> Result<UploadView, String> {
    blocking(move || {
        let server = match server.trim() {
            "" => config::DEFAULT_SERVER.to_string(),
            s => s.to_string(),
        };
        if let Some(p) = config::server_problem(&server) {
            return Err(p);
        }
        let cur = change(&app, |c| c.server = server)?;
        LINK_KNOWN.store(false, Ordering::Release);
        LINKED.store(false, Ordering::Release);
        set_error(None);
        publish_web(&cur);
        let _ = app.emit("live-status", ());
        Ok(view())
    })
    .await
}

/// Switch a group. Turning one on tells the website to take it again when this PC has uploaded
/// before; the next upload then sends only that group's parts.
#[tauri::command]
pub async fn upload_set_group(app: AppHandle, key: String, on: bool) -> Result<UploadView, String> {
    blocking(move || {
        if !config::is_switchable(&key) {
            return Err(format!("{key} cannot be switched."));
        }
        let cur = change(&app, |c| {
            c.groups.insert(key.clone(), on);
        })?;
        if on && cur.upload.enabled && cur.upload.server_problem().is_none() {
            let told =
                open_session_locked(&cur.upload, &cur.data, keys::system_store().as_ref(), false)
                    .and_then(|s| s.map_or(Ok(()), |mut s| s.restore_group(&key)));
            if let Err(e) = told {
                set_error(Some(e.to_string()));
            }
        }
        Ok(view())
    })
    .await
}

/// Remove what the website holds for a group that was switched off.
#[tauri::command]
pub async fn upload_remove_group(app: AppHandle, key: String) -> Result<String, String> {
    blocking(move || {
        if !config::is_switchable(&key) {
            return Err(format!("{key} cannot be removed."));
        }
        let cur = change(&app, |c| {
            c.groups.insert(key.clone(), false);
        })?;
        let Some(mut s) =
            open_session_locked(&cur.upload, &cur.data, keys::system_store().as_ref(), false)
                .map_err(|e| e.to_string())?
        else {
            return Ok("The website holds nothing from this PC.".into());
        };
        let (parts, rows) = s.remove_group(&key).map_err(|e| e.to_string())?;
        Ok(format!(
            "Removed {parts} {} and {rows} {} from the website.",
            if parts == 1 { "part" } else { "parts" },
            if rows == 1 { "row" } else { "rows" },
        ))
    })
    .await
}

#[tauri::command]
pub async fn upload_set_character(
    app: AppHandle,
    name: String,
    on: bool,
) -> Result<UploadView, String> {
    blocking(move || {
        let cur = change(&app, |c| {
            c.characters.insert(name, on);
        })?;
        publish_web(&cur);
        Ok(view())
    })
    .await
}

#[tauri::command]
pub async fn upload_delete_all() -> Result<String, String> {
    blocking(|| {
        let s = settings::load();
        let Some(mut sess) =
            open_session_locked(&s.upload, &s.data, keys::system_store().as_ref(), false)
                .map_err(|e| e.to_string())?
        else {
            return Ok("The website holds nothing from this PC.".into());
        };
        let (chars, parts, rows) = sess.delete_all().map_err(|e| e.to_string())?;
        Ok(format!(
            "Removed {chars} {}, {parts} {} and {rows} {} from the website.",
            if chars == 1 {
                "character"
            } else {
                "characters"
            },
            if parts == 1 { "part" } else { "parts" },
            if rows == 1 { "row" } else { "rows" },
        ))
    })
    .await
}

#[tauri::command]
pub async fn upload_now(app: AppHandle) -> Result<UploadView, String> {
    blocking(move || {
        let cfg = settings::load().upload;
        if !cfg.enabled {
            return Err("Uploading is off.".into());
        }
        if let Some(p) = cfg.server_problem() {
            return Err(p);
        }
        set_error(None);
        start(&app);
        Ok(view())
    })
    .await
}

#[derive(Serialize)]
pub struct LinkView {
    linked: bool,
}

/// Whether this install belongs to an account. Asks the website only when uploading is on and this
/// PC has an install key.
#[tauri::command]
pub async fn upload_linked() -> Result<bool, String> {
    blocking(|| {
        let s = settings::load();
        if !s.upload.enabled || s.upload.server_problem().is_some() {
            return Ok(false);
        }
        let linked =
            match open_session_locked(&s.upload, &s.data, keys::system_store().as_ref(), false)
                .map_err(|e| e.to_string())?
            {
                Some(mut sess) => sess
                    .me()
                    .map(|m| !m.offers_link())
                    .map_err(|e| e.to_string())?,
                None => false,
            };
        if set_linked(linked) {
            publish_web(&s);
        }
        Ok(linked)
    })
    .await
}

#[tauri::command]
pub async fn upload_check() -> ConnectionStatus {
    blocking(|| {
        let s = settings::load();
        let cfg = &s.upload;
        let server = config::site(&cfg.server);
        let encrypted = is_encrypted(&cfg.server);
        if !cfg.enabled {
            return ConnectionStatus::Off { server, encrypted };
        }
        if let Some(problem) = cfg.server_problem() {
            return ConnectionStatus::InvalidServer { server, problem };
        }
        let began = Instant::now();
        let me = open_session_locked(cfg, &s.data, keys::system_store().as_ref(), true)
            .and_then(|sess| sess.ok_or_else(|| scarlet::upload::Error::local("no install key")))
            .and_then(|mut sess| sess.me());
        match me {
            Ok(me) => {
                let latency_ms = u64::try_from(began.elapsed().as_millis()).unwrap_or(u64::MAX);
                if set_linked(!me.offers_link()) {
                    publish_web(&s);
                }
                ConnectionStatus::Connected {
                    server,
                    encrypted,
                    linked: !me.offers_link(),
                    characters: me.characters,
                    latency_ms,
                    checked_at: ustate::now(),
                }
            }
            Err(e) => ConnectionStatus::Error {
                server,
                encrypted,
                code: e.code().map(str::to_string),
                message: e.to_string(),
                checked_at: ustate::now(),
            },
        }
    })
    .await
}

struct BusyGuard(Option<AppHandle>);

impl BusyGuard {
    fn try_lock(app: Option<AppHandle>) -> Result<Self, String> {
        if BUSY.swap(true, Ordering::AcqRel) {
            return Err("Wait for the current upload to finish first.".into());
        }
        Ok(Self(app))
    }
}

impl Drop for BusyGuard {
    fn drop(&mut self) {
        let pending = PENDING.swap(false, Ordering::AcqRel);
        BUSY.store(false, Ordering::Release);
        if let Some(app) = self.0.as_ref() {
            let _ = app.emit("live-status", ());
            if pending {
                start_if_on(app);
            }
        }
    }
}

/// This PC leaves its Scarletweb.io account and turns uploading off. What was uploaded stays on the account.
#[tauri::command]
pub async fn upload_unlink_account(app: AppHandle) -> Result<String, String> {
    blocking(move || {
        let _busy = BusyGuard::try_lock(Some(app.clone()))?;
        let s = settings::load();
        let unlinked =
            match open_session_locked(&s.upload, &s.data, keys::system_store().as_ref(), false)
                .map_err(|e| e.to_string())?
            {
                Some(mut sess) => sess.unlink_account().map_err(|e| e.to_string())?,
                None => false,
            };
        set_linked(false);
        if let Ok(mut c) = LINK_CODE.lock() {
            *c = None;
        }
        let cur = change(&app, |c| c.enabled = false)?;
        publish_web(&cur);
        Ok(if unlinked {
            "Unlinked this PC from your Scarletweb.io account and turned uploading off. Data already uploaded stays on your account."
        } else {
            "This PC is not linked to an account. Uploading is now off."
        }
        .into())
    })
    .await
}

/// Removes one character's uploads from Scarletweb.io and turns uploading off for it.
#[tauri::command]
pub async fn upload_unlink_character(app: AppHandle, name: String) -> Result<String, String> {
    blocking(move || {
        let _busy = BusyGuard::try_lock(Some(app.clone()))?;
        let s = settings::load();
        let shown = name.replacen('-', " ", 1);
        let held =
            match open_session_locked(&s.upload, &s.data, keys::system_store().as_ref(), false)
                .map_err(|e| e.to_string())?
            {
                Some(mut sess) => Some(sess.remove_character(&name).map_err(|e| e.to_string())?),
                None => {
                    let mut st = ustate::load(&s.data);
                    if st.characters.remove(&name).is_some() {
                        ustate::save(&s.data, &st).map_err(|e| e.to_string())?;
                    }
                    None
                }
            };
        let cur = change(&app, |c| {
            c.characters.insert(name.clone(), false);
        })?;
        publish_web(&cur);
        Ok(match held {
            Some((true, parts, rows)) => format!(
                "Removed {shown} from Scarletweb.io ({parts} {} and {rows} {}). Uploading is off for {shown}.",
                if parts == 1 { "part" } else { "parts" },
                if rows == 1 { "row" } else { "rows" },
            ),
            _ => format!("Scarletweb.io held nothing for {shown}. Uploading is off for {shown}."),
        })
    })
    .await
}

/// Every upload run kept, newest first.
#[tauri::command]
pub async fn upload_log() -> Vec<ustate::LogEntry> {
    blocking(|| {
        let s = settings::load();
        ustate::load(&s.data).log.into_iter().rev().collect()
    })
    .await
}

#[tauri::command]
pub async fn open_web_upload_history() -> Result<(), String> {
    blocking(|| {
        let s = settings::load();
        if let Some(p) = s.upload.server_problem() {
            return Err(p);
        }
        open_url(&format!(
            "{}/account/storage/history",
            config::site(&s.upload.server)
        ))
    })
    .await
}

fn percent_encoded(text: &str) -> String {
    text.bytes()
        .map(|b| match b {
            b'0'..=b'9' | b'A'..=b'Z' | b'a'..=b'z' | b'-' | b'.' | b'_' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

fn session_page(st: &Store, character: &str, start: i64, end: i64) -> Option<String> {
    let s = settings::load();
    let linked = s.upload.enabled
        && s.upload.server_problem().is_none()
        && LINKED.load(Ordering::Relaxed)
        && s.upload.character_on(character);
    if !linked {
        return None;
    }
    let synced = ustate::load(&s.data).characters.get(character)?.last_sync;
    let run = crate::session_groups::run_secs(st, st.char_index(character)?, start)?;
    (i64::try_from(synced).ok()? >= end && run == (start, end)).then(|| {
        format!(
            "{}/c/{}/sessions/{start}",
            config::site(&s.upload.server),
            percent_encoded(character)
        )
    })
}

/// The website's address of the session a recap shows, so the recap can link there: the one run of this character that
/// starts at `start` and ends at `end` (seconds), once it is uploaded. None when the website shows a different stretch.
#[tauri::command]
pub async fn session_on_web(
    app: AppHandle,
    character: String,
    start: i64,
    end: i64,
) -> Result<Option<String>, String> {
    blocking(move || {
        Ok(with_store(&app, |st| {
            session_page(st, &character, start, end)
        }))
    })
    .await
}

#[tauri::command]
pub async fn open_session_on_web(
    app: AppHandle,
    character: String,
    start: i64,
    end: i64,
) -> Result<(), String> {
    blocking(move || {
        let url = with_store(&app, |st| session_page(st, &character, start, end))
            .ok_or("This session is not on the website.")?;
        open_url(&url)
    })
    .await
}

/// Issues a link code, signs the redeem line the app builds from it with the install key and opens
/// the confirm page in the browser, where the person types the code. Only the status comes back;
/// the code itself reaches the UI through `upload_get`, so no webview reply carries it.
#[tauri::command]
pub async fn upload_link() -> Result<LinkView, String> {
    blocking(|| {
        let s = settings::load();
        if !s.upload.enabled {
            return Err("Uploading is off.".into());
        }
        let mut sess = open_session_locked(&s.upload, &s.data, keys::system_store().as_ref(), true)
            .map_err(|e| e.to_string())?
            .ok_or("This install is not set up for uploading yet.")?;
        if !sess.me().map_err(|e| e.to_string())?.offers_link() {
            if set_linked(true) {
                publish_web(&s);
            }
            return Ok(LinkView { linked: true });
        }
        let link = sess.link().map_err(|e| e.to_string())?;
        open_url(&link.url)?;
        if let Ok(mut c) = LINK_CODE.lock() {
            *c = Some(link.code);
        }
        Ok(LinkView { linked: false })
    })
    .await
}

pub(crate) fn open_url(url: &str) -> Result<(), String> {
    use windows_sys::Win32::System::Com::{
        COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE, CoInitializeEx, CoUninitialize,
    };
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let local = url
        .strip_prefix("http://127.0.0.1")
        .is_some_and(|rest| rest.is_empty() || rest.starts_with([':', '/']));
    if !(url.starts_with("https://") || local) {
        return Err("The link address is not safe to open.".into());
    }
    let wide = |s: &str| {
        s.encode_utf16()
            .chain(std::iter::once(0))
            .collect::<Vec<u16>>()
    };
    // SAFETY: ShellExecute wants COM on the calling thread; a success code is paired with an
    // uninitialize below, on the same thread.
    let com = unsafe {
        CoInitializeEx(
            std::ptr::null(),
            (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as u32,
        )
    } >= 0;
    // SAFETY: both strings are NUL-terminated and outlive the call; the other arguments are null.
    let rc = unsafe {
        ShellExecuteW(
            std::ptr::null_mut(),
            wide("open").as_ptr(),
            wide(url).as_ptr(),
            std::ptr::null(),
            std::ptr::null(),
            SW_SHOWNORMAL,
        )
    } as usize;
    if com {
        // SAFETY: pairs the successful CoInitializeEx above.
        unsafe { CoUninitialize() };
    }
    if rc > 32 {
        Ok(())
    } else {
        Err(format!("Windows could not open the page (code {rc})."))
    }
}
