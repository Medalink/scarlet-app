//! Map detail files for the live Map view: the `map-detail` folder beside the data folder holds them, and
//! with `live_maps` on a missing one is downloaded once from the Scarlet website and kept.
//!
//! The website lists every file in `/map-tiles/detail/manifest.json` with its length and SHA-256, and a file's
//! name carries the start of its hash, so a name never changes bytes. A cached file is read only when it is
//! the one the manifest names and both checks pass; a download is written under a `.part` name and renamed
//! once it passes them. The last manifest is kept in the folder, so a cached map opens offline. A release
//! build carries the files of a few maps in the app's `detail` resource folder: one that is the file the
//! manifest names is answered from there, never downloaded and never copied into the folder, and with no
//! manifest at all it is answered as it is. Nothing in here makes a request or writes a file while `live_maps`
//! is off, except what Settings > Map is asked to do: check the manifest now, download zones, install the in-game
//! maps (`ingame_maps`), or open the folder.

use crate::classpage;
use crate::openmap;
use crate::updater;
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::cell::OnceCell;
use std::collections::{BTreeMap, HashMap};
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

const DETAIL_CAP: u64 = 64 * 1024 * 1024;
const MANIFEST_CAP: u64 = 1024 * 1024;
const MANIFEST_NAME: &str = "manifest.json";
const MANIFEST_FRESH: Duration = Duration::from_secs(6 * 60 * 60);
const MANIFEST_RETRY: Duration = Duration::from_secs(60);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(10 * 60);
const MANIFEST_TIMEOUT: Duration = Duration::from_secs(15);

struct Entry {
    bytes: u64,
    sha256: String,
    file: String,
    continent: Option<u32>,
}

type Manifest = BTreeMap<u32, Entry>;

struct Held {
    source: Option<(PathBuf, String)>,
    maps: Option<Arc<Manifest>>,
    until: Option<Instant>,
    checked_ms: Option<u64>,
    next_check_ms: Option<u64>,
    error: Option<String>,
}

impl Held {
    const EMPTY: Held = Held {
        source: None,
        maps: None,
        until: None,
        checked_ms: None,
        next_check_ms: None,
        error: None,
    };
}

type HashCache = HashMap<(PathBuf, u64, u128), String>;

static MANIFEST: Mutex<Held> = Mutex::new(Held::EMPTY);
static BULK: Mutex<BulkDownloadState> = Mutex::new(BulkDownloadState::Idle);
static CANCEL: AtomicBool = AtomicBool::new(false);
static ACTIVE_DOWNLOADS: AtomicUsize = AtomicUsize::new(0);
static BUNDLED_HASHES: Mutex<Option<HashCache>> = Mutex::new(None);

static DOWNLOADS: Mutex<BTreeMap<u32, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());

struct ActiveDownload;

impl ActiveDownload {
    fn enter() -> Self {
        ACTIVE_DOWNLOADS.fetch_add(1, Ordering::SeqCst);
        Self
    }
}

impl Drop for ActiveDownload {
    fn drop(&mut self) {
        ACTIVE_DOWNLOADS.fetch_sub(1, Ordering::SeqCst);
    }
}

fn read_capped(path: &Path) -> Option<Vec<u8>> {
    (fs::metadata(path).ok()?.len() <= DETAIL_CAP)
        .then(|| fs::read(path).ok())
        .flatten()
}

/// A map's detail file: a `<map>.detail` placed by hand in `folder`; with `live`, the file the website's
/// manifest names for the map, from the `<map>.detail` the installer carries in `resources` when that is the
/// same file, else from `folder` or downloaded into it; then a `<map>.detail` in `resources` as it is.
/// Empty-handed when none of them has it.
pub fn detail(folder: &Path, resources: Option<&Path>, live: bool, map: u32) -> Option<Vec<u8>> {
    let placed = format!("{map}.detail");
    let read = OnceCell::new();
    let bundled = || {
        read.get_or_init(|| read_capped(&resources?.join(&placed)))
            .clone()
    };
    read_capped(&folder.join(&placed))
        .or_else(|| live.then(|| listed(folder, map, &bundled)).flatten())
        .or_else(bundled)
}

fn listed(folder: &Path, map: u32, bundled: &dyn Fn() -> Option<Vec<u8>>) -> Option<Vec<u8>> {
    let site = classpage::site();
    let manifest = load(folder, &site, false).0?;
    let entry = manifest.get(&map)?;
    if let Some(bytes) = bundled().filter(|bytes| matches(bytes, entry)) {
        return Some(bytes);
    }
    if let Some(bytes) = cached(folder, entry) {
        return Some(bytes);
    }
    fetch(&site, folder, map, entry)
}

fn fetch(site: &str, folder: &Path, map: u32, entry: &Entry) -> Option<Vec<u8>> {
    let _active = ActiveDownload::enter();
    let lock = DOWNLOADS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(map)
        .or_default()
        .clone();
    let _one_at_a_time = lock.lock().unwrap_or_else(|e| e.into_inner());
    cached(folder, entry).or_else(|| download(site, folder, map, entry))
}

pub(crate) fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn matches(bytes: &[u8], entry: &Entry) -> bool {
    bytes.len() as u64 == entry.bytes && hex(&Sha256::digest(bytes)) == entry.sha256
}

fn cached(folder: &Path, entry: &Entry) -> Option<Vec<u8>> {
    let path = folder.join(&entry.file);
    let bytes = read_capped(&path);
    match bytes {
        Some(bytes) if matches(&bytes, entry) => Some(bytes),
        _ => {
            if path.exists() {
                let _ = fs::remove_file(&path);
            }
            None
        }
    }
}

fn download(site: &str, folder: &Path, map: u32, entry: &Entry) -> Option<Vec<u8>> {
    let mut resp = updater::http_agent()
        .get(&format!("{site}/map-tiles/detail/{}", entry.file))
        .config()
        .timeout_global(Some(DOWNLOAD_TIMEOUT))
        .build()
        .call()
        .ok()?;
    let mut bytes = Vec::new();
    resp.body_mut()
        .with_config()
        .limit(entry.bytes)
        .reader()
        .read_to_end(&mut bytes)
        .ok()?;
    if !matches(&bytes, entry) {
        return None;
    }
    if keep(folder, &entry.file, &bytes).is_ok() {
        prune(folder, map, &entry.file);
    }
    Some(bytes)
}

fn keep(folder: &Path, name: &str, bytes: &[u8]) -> std::io::Result<()> {
    fs::create_dir_all(folder)?;
    let part = folder.join(format!("{name}.part"));
    let done = fs::write(&part, bytes).and_then(|()| fs::rename(&part, folder.join(name)));
    if done.is_err() {
        let _ = fs::remove_file(&part);
    }
    done
}

fn prune(folder: &Path, map: u32, keep: &str) {
    let Ok(files) = fs::read_dir(folder) else {
        return;
    };
    for file in files.flatten() {
        let name = file.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        let whole = name.strip_suffix(".part").unwrap_or(name);
        if whole != keep && listed_name(whole).is_some_and(|(id, _)| id == map) {
            let _ = fs::remove_file(file.path());
        }
    }
}

fn is_hex16(text: &str) -> bool {
    text.len() == 16
        && text
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

fn plain_id(text: &str) -> Option<u32> {
    (!text.starts_with('0') && text.bytes().all(|b| b.is_ascii_digit()))
        .then(|| text.parse().ok())
        .flatten()
}

fn listed_name(name: &str) -> Option<(u32, &str)> {
    let (id, rest) = name.strip_suffix(".bin")?.split_once('.')?;
    is_hex16(rest).then_some(())?;
    Some((plain_id(id)?, rest))
}

fn entry(id: u32, value: &serde_json::Value) -> Option<Entry> {
    let bytes = value
        .get("bytes")?
        .as_u64()
        .filter(|n| (1..=DETAIL_CAP).contains(n))?;
    let sha256 = value.get("sha256")?.as_str()?;
    let file = value.get("file")?.as_str()?;
    let sha_ok = sha256.len() == 64
        && sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
    let continent = value
        .get("continent")
        .and_then(serde_json::Value::as_u64)
        .and_then(|c| u32::try_from(c).ok());
    (sha_ok && file == format!("{id}.{}.bin", &sha256[..16])).then(|| Entry {
        bytes,
        sha256: sha256.to_string(),
        file: file.to_string(),
        continent,
    })
}

fn parse(text: &[u8]) -> Result<Manifest, String> {
    let json: serde_json::Value =
        serde_json::from_slice(text).map_err(|e| format!("The manifest is not readable: {e}"))?;
    if json.get("format").and_then(serde_json::Value::as_u64) != Some(1) {
        return Err("The manifest is not format 1.".into());
    }
    let maps = json
        .get("maps")
        .and_then(serde_json::Value::as_object)
        .ok_or("The manifest lists no maps object.")?;
    Ok(maps
        .iter()
        .filter_map(|(id, value)| {
            let id = plain_id(id)?;
            Some((id, entry(id, value)?))
        })
        .collect())
}

fn fetch_manifest(site: &str) -> Result<(Vec<u8>, Manifest), String> {
    let mut resp = updater::http_agent()
        .get(&format!("{site}/map-tiles/detail/{MANIFEST_NAME}"))
        .config()
        .timeout_global(Some(MANIFEST_TIMEOUT))
        .build()
        .call()
        .map_err(|e| e.to_string())?;
    let mut text = Vec::new();
    resp.body_mut()
        .with_config()
        .limit(MANIFEST_CAP)
        .reader()
        .read_to_end(&mut text)
        .map_err(|e| e.to_string())?;
    let maps = parse(&text)?;
    if maps.is_empty() {
        return Err("The manifest lists no map.".into());
    }
    Ok((text, maps))
}

fn now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn manifest_mtime_ms(folder: &Path) -> Option<u64> {
    fs::metadata(folder.join(MANIFEST_NAME))
        .ok()?
        .modified()
        .ok()?
        .duration_since(UNIX_EPOCH)
        .ok()
        .map(|d| d.as_millis() as u64)
}

fn read_cached_manifest(folder: &Path) -> Option<Arc<Manifest>> {
    fs::read(folder.join(MANIFEST_NAME))
        .ok()
        .filter(|text| text.len() as u64 <= MANIFEST_CAP)
        .and_then(|text| parse(&text).ok())
        .map(Arc::new)
}

fn refresh(held: &mut Held, folder: &Path, site: &str) {
    match fetch_manifest(site) {
        Ok((text, maps)) => {
            let _ = keep(folder, MANIFEST_NAME, &text);
            let now = now_ms();
            held.maps = Some(Arc::new(maps));
            held.until = Some(Instant::now() + MANIFEST_FRESH);
            held.checked_ms = Some(now);
            held.next_check_ms = Some(now + MANIFEST_FRESH.as_millis() as u64);
            held.error = None;
        }
        Err(error) => {
            if held.maps.is_none() {
                held.maps = read_cached_manifest(folder);
            }
            held.until = Some(Instant::now() + MANIFEST_RETRY);
            held.next_check_ms = Some(now_ms() + MANIFEST_RETRY.as_millis() as u64);
            held.error = Some(error);
        }
    }
}

fn load(folder: &Path, site: &str, force: bool) -> (Option<Arc<Manifest>>, ManifestState) {
    let mut held = MANIFEST.lock().unwrap_or_else(|e| e.into_inner());
    let source = (folder.to_path_buf(), site.to_string());
    if held.source.as_ref() != Some(&source) {
        *held = Held {
            source: Some(source),
            ..Held::EMPTY
        };
    }
    if force || !held.until.is_some_and(|until| until > Instant::now()) {
        refresh(&mut held, folder, site);
    }
    let state = match (&held.maps, &held.error) {
        (Some(_), None) => ManifestState::Fresh {
            checked_ms: held.checked_ms.unwrap_or_default(),
            next_check_ms: held.next_check_ms.unwrap_or_default(),
        },
        (Some(_), Some(error)) => ManifestState::OfflineCached {
            cached_ms: manifest_mtime_ms(folder),
            error: Some(error.clone()),
        },
        (None, error) => ManifestState::Unavailable {
            error: error.clone().unwrap_or_else(|| "No manifest.".into()),
        },
    };
    (held.maps.clone(), state)
}

/// How current the website's map list is, as Settings > Map shows it.
#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ManifestState {
    Fresh {
        checked_ms: u64,
        next_check_ms: u64,
    },
    OfflineCached {
        cached_ms: Option<u64>,
        error: Option<String>,
    },
    Paused {
        cached_ms: Option<u64>,
    },
    Unavailable {
        error: String,
    },
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub enum ZoneState {
    Bundled,
    Placed,
    Cached,
    UpdateReady,
    NotDownloaded,
}

#[derive(Serialize)]
pub struct ZoneDetailRow {
    id: u32,
    name: String,
    continent_id: Option<u32>,
    continent_name: String,
    bytes: u64,
    local_bytes: u64,
    sha256_prefix: String,
    state: ZoneState,
}

#[derive(Serialize, Default)]
pub struct BundledSummary {
    sheets_count: u32,
    sheets_bytes: u64,
    around_count: u32,
    around_bytes: u64,
    dungeon_instances: u32,
    dungeon_floors: u32,
    dungeon_bytes: u64,
    city_detail_count: u32,
    city_detail_bytes: u64,
}

#[derive(Serialize, Default)]
pub struct CachedSummary {
    zones_count: u32,
    bytes: u64,
    placed_count: u32,
    placed_bytes: u64,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum BulkDownloadState {
    Idle,
    Running {
        done: u32,
        total: u32,
        bytes_done: u64,
        bytes_total: u64,
        current_zone: String,
    },
}

/// Result emitted with `map-detail-changed` after a bulk download finishes.
#[derive(Serialize, Default)]
pub struct BulkSummary {
    pub downloaded: u32,
    pub failed: u32,
    pub cancelled: bool,
    pub error: Option<String>,
}

#[derive(Serialize)]
pub struct MapDataInventory {
    live_maps: bool,
    detail_dir: String,
    manifest: ManifestState,
    bundled: BundledSummary,
    cached: CachedSummary,
    legacy_openmap_bytes: u64,
    download: BulkDownloadState,
    zones: Vec<ZoneDetailRow>,
}

/// Where the map art lives: the `map-detail` cache folder, the app's resource folder and the data folder.
pub struct Paths {
    pub folder: PathBuf,
    pub resources: Option<PathBuf>,
    pub data: PathBuf,
    pub live: bool,
}

impl Paths {
    fn detail(&self) -> Option<PathBuf> {
        self.resources.as_ref().map(|r| r.join("detail"))
    }

    fn legacy(&self) -> PathBuf {
        self.data.join("openmap")
    }
}

pub(crate) fn dir_bytes(path: &Path) -> u64 {
    fs::read_dir(path)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| match e.metadata() {
            Ok(m) if m.is_dir() => dir_bytes(&e.path()),
            Ok(m) => m.len(),
            Err(_) => 0,
        })
        .sum()
}

fn files_with(dir: &Path, ext: &str) -> Vec<(String, u64)> {
    fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .filter_map(|e| {
            let meta = e.metadata().ok().filter(|m| m.is_file())?;
            let name = e.file_name().into_string().ok()?;
            name.ends_with(ext).then_some((name, meta.len()))
        })
        .collect()
}

fn bundled_summary(paths: &Paths) -> BundledSummary {
    let mut out = BundledSummary::default();
    let Some(resources) = &paths.resources else {
        return out;
    };
    for (name, len) in files_with(&resources.join("dark"), ".webp") {
        if name.ends_with("-around.webp") {
            out.around_count += 1;
            out.around_bytes += len;
        } else {
            out.sheets_count += 1;
            out.sheets_bytes += len;
        }
    }
    let instances = resources.join("dark").join("instances");
    out.dungeon_floors = files_with(&instances, ".webp").len() as u32;
    out.dungeon_bytes = dir_bytes(&instances);
    out.dungeon_instances = fs::read(instances.join("plans.json"))
        .ok()
        .and_then(|raw| serde_json::from_slice::<BTreeMap<String, serde_json::Value>>(&raw).ok())
        .map_or(0, |plans| plans.len() as u32);
    for (_, len) in files_with(&resources.join("detail"), ".detail") {
        out.city_detail_count += 1;
        out.city_detail_bytes += len;
    }
    out
}

struct FolderSnap {
    files: HashMap<String, u64>,
    by_map: HashMap<u32, Vec<(String, u64)>>,
}

impl FolderSnap {
    fn read(folder: &Path) -> Self {
        let mut files = HashMap::new();
        let mut by_map: HashMap<u32, Vec<(String, u64)>> = HashMap::new();
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let Ok(meta) = entry.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            let Ok(name) = entry.file_name().into_string() else {
                continue;
            };
            let len = meta.len();
            if let Some((id, _)) = listed_name(&name) {
                by_map.entry(id).or_default().push((name.clone(), len));
            }
            files.insert(name, len);
        }
        Self { files, by_map }
    }

    fn cached_summary(&self) -> CachedSummary {
        let mut out = CachedSummary::default();
        for (name, &len) in &self.files {
            if listed_name(name).is_some() {
                out.zones_count += 1;
                out.bytes += len;
            } else if name.strip_suffix(".detail").and_then(plain_id).is_some() && len <= DETAIL_CAP
            {
                out.placed_count += 1;
                out.placed_bytes += len;
            }
        }
        out
    }

    fn other_version(&self, id: u32, current: &str) -> Option<u64> {
        self.by_map
            .get(&id)?
            .iter()
            .find(|(name, _)| name != current)
            .map(|(_, len)| *len)
    }
}

pub(crate) fn bundled_sha256(path: &Path) -> Option<(u64, String)> {
    let meta = fs::metadata(path).ok().filter(|m| m.is_file())?;
    let len = meta.len();
    if len > DETAIL_CAP {
        return None;
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_nanos());
    let key = (path.to_path_buf(), len, mtime);
    {
        let cache = BUNDLED_HASHES.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(hash) = cache.as_ref().and_then(|m| m.get(&key)) {
            return Some((len, hash.clone()));
        }
    }
    let bytes = fs::read(path).ok()?;
    if bytes.len() as u64 != len {
        return None;
    }
    let hash = hex(&Sha256::digest(&bytes));
    let mut cache = BUNDLED_HASHES.lock().unwrap_or_else(|e| e.into_inner());
    cache
        .get_or_insert_with(HashMap::new)
        .insert(key, hash.clone());
    Some((len, hash))
}

fn classify(paths: &Paths, snap: &FolderSnap, id: u32, entry: &Entry) -> (ZoneState, u64) {
    let placed = format!("{id}.detail");
    if let Some(&len) = snap.files.get(&placed).filter(|&&l| l <= DETAIL_CAP) {
        return (ZoneState::Placed, len);
    }
    let carried = paths.detail().map(|d| d.join(&placed));
    let bundled = carried.as_deref().and_then(bundled_sha256);
    if let Some((len, hash)) = &bundled
        && *len == entry.bytes
        && *hash == entry.sha256
    {
        return (ZoneState::Bundled, *len);
    }
    if snap.files.get(&entry.file).copied() == Some(entry.bytes) {
        return (ZoneState::Cached, entry.bytes);
    }
    let older = snap
        .other_version(id, &entry.file)
        .or_else(|| bundled.map(|(len, _)| len));
    match older {
        Some(len) => (ZoneState::UpdateReady, len),
        None => (ZoneState::NotDownloaded, 0),
    }
}

pub(crate) fn zone_name(id: u32) -> String {
    if id == 2521 {
        return "Zephras Isle".into();
    }
    openmap::maps()
        .iter()
        .find(|e| e.id == id)
        .map_or_else(|| format!("Map {id}"), |e| e.name.clone())
}

fn continent_name(id: Option<u32>) -> String {
    match id {
        Some(0) => "Eastern Kingdoms".into(),
        Some(1) => "Kalimdor".into(),
        Some(2991) => "Zephras Isle".into(),
        Some(c) => format!("Continent {c}"),
        None => "Other".into(),
    }
}

fn zone_row(paths: &Paths, snap: &FolderSnap, id: u32, entry: &Entry) -> ZoneDetailRow {
    let continent_id = entry.continent.or_else(|| {
        let found = openmap::maps().iter().find(|e| e.id == id)?;
        openmap::place(found).map(|(c, _)| c)
    });
    let (state, local_bytes) = classify(paths, snap, id, entry);
    ZoneDetailRow {
        id,
        name: zone_name(id),
        continent_id,
        continent_name: continent_name(continent_id),
        bytes: entry.bytes,
        local_bytes,
        sha256_prefix: entry.sha256[..8].to_string(),
        state,
    }
}

fn site_manifest(paths: &Paths, force: bool) -> (Option<Arc<Manifest>>, ManifestState) {
    if !paths.live && !force {
        return (
            read_cached_manifest(&paths.folder),
            ManifestState::Paused {
                cached_ms: manifest_mtime_ms(&paths.folder),
            },
        );
    }
    load(&paths.folder, &classpage::site(), force)
}

/// Everything Settings > Map shows. With `live_maps` off and no `force_refresh` it reads files only: no request, no write.
pub fn inventory(paths: &Paths, force_refresh: bool) -> MapDataInventory {
    let (maps, manifest) = site_manifest(paths, force_refresh);
    let maps = maps.unwrap_or_default();
    let snap = FolderSnap::read(&paths.folder);
    MapDataInventory {
        live_maps: paths.live,
        detail_dir: paths.folder.display().to_string(),
        manifest,
        bundled: bundled_summary(paths),
        cached: snap.cached_summary(),
        legacy_openmap_bytes: dir_bytes(&paths.legacy()),
        download: BULK.lock().unwrap_or_else(|e| e.into_inner()).clone(),
        zones: maps
            .iter()
            .map(|(id, e)| zone_row(paths, &snap, *id, e))
            .collect(),
    }
}

#[derive(Clone)]
pub(crate) struct Planned {
    pub sha256: String,
    pub bytes: u64,
    pub state: ZoneState,
}

fn plan_one(paths: &Paths, snap: &FolderSnap, maps: &Manifest, id: u32) -> Option<Planned> {
    let placed = paths.folder.join(format!("{id}.detail"));
    if let Some((bytes, sha256)) = bundled_sha256(&placed) {
        return Some(Planned {
            sha256,
            bytes,
            state: ZoneState::Placed,
        });
    }
    if let Some(entry) = maps.get(&id) {
        return Some(Planned {
            sha256: entry.sha256.clone(),
            bytes: entry.bytes,
            state: classify(paths, snap, id, entry).0,
        });
    }
    let carried = paths.detail()?.join(format!("{id}.detail"));
    let (bytes, sha256) = bundled_sha256(&carried)?;
    Some(Planned {
        sha256,
        bytes,
        state: ZoneState::Bundled,
    })
}

pub(crate) fn plan(paths: &Paths, ids: &[u32], online: bool) -> BTreeMap<u32, Planned> {
    let maps = if online {
        load(&paths.folder, &classpage::site(), false).0
    } else {
        read_cached_manifest(&paths.folder)
    }
    .unwrap_or_default();
    let snap = FolderSnap::read(&paths.folder);
    ids.iter()
        .filter_map(|&id| Some((id, plan_one(paths, &snap, &maps, id)?)))
        .collect()
}

pub(crate) fn fetch_zone(paths: &Paths, id: u32) -> bool {
    let site = classpage::site();
    let Some(maps) = load(&paths.folder, &site, false).0 else {
        return false;
    };
    maps.get(&id)
        .is_some_and(|entry| fetch(&site, &paths.folder, id, entry).is_some())
}

pub(crate) fn read_zone(paths: &Paths, id: u32) -> Option<Vec<u8>> {
    let placed = format!("{id}.detail");
    let bundled = || read_capped(&paths.detail()?.join(&placed));
    read_capped(&paths.folder.join(&placed))
        .or_else(|| {
            let maps = read_cached_manifest(&paths.folder)?;
            let entry = maps.get(&id)?;
            bundled()
                .filter(|bytes| matches(bytes, entry))
                .or_else(|| cached(&paths.folder, entry))
        })
        .or_else(bundled)
}

/// Downloads or updates one zone's file, then returns the page's data.
pub fn download_one(paths: &Paths, map: u32) -> Result<MapDataInventory, String> {
    let site = classpage::site();
    let maps = load(&paths.folder, &site, false)
        .0
        .ok_or("The website's map list is not available.")?;
    let entry = maps
        .get(&map)
        .ok_or("The website lists no detail file for that map.")?;
    let snap = FolderSnap::read(&paths.folder);
    let fixed = matches!(
        classify(paths, &snap, map, entry).0,
        ZoneState::Bundled | ZoneState::Placed
    );
    if !fixed && fetch(&site, &paths.folder, map, entry).is_none() {
        return Err(format!("Could not download {}.", zone_name(map)));
    }
    Ok(inventory(paths, false))
}

/// Holds the active bulk download slot until dropped, resetting state to `Idle`.
pub struct BulkGuard;

impl Drop for BulkGuard {
    fn drop(&mut self) {
        *BULK.lock().unwrap_or_else(|e| e.into_inner()) = BulkDownloadState::Idle;
    }
}

/// Claims the one bulk download; `None` when one is already running.
pub fn begin_bulk() -> Option<BulkGuard> {
    let mut state = BULK.lock().unwrap_or_else(|e| e.into_inner());
    if matches!(*state, BulkDownloadState::Running { .. }) {
        return None;
    }
    CANCEL.store(false, Ordering::SeqCst);
    *state = BulkDownloadState::Running {
        done: 0,
        total: 0,
        bytes_done: 0,
        bytes_total: 0,
        current_zone: String::new(),
    };
    Some(BulkGuard)
}

pub fn cancel_bulk() {
    CANCEL.store(true, Ordering::SeqCst);
}

fn bulk_running() -> bool {
    matches!(
        *BULK.lock().unwrap_or_else(|e| e.into_inner()),
        BulkDownloadState::Running { .. }
    )
}

/// Runs the download `begin_bulk` claimed: every missing zone, or with `only_stale` the zones with a newer file,
/// reporting each step to `report`. The state is idle again when it returns.
pub fn run_bulk(
    _guard: BulkGuard,
    paths: &Paths,
    only_stale: bool,
    report: impl Fn(&BulkDownloadState),
) -> BulkSummary {
    let mut summary = BulkSummary::default();
    let site = classpage::site();
    let (maps, manifest_state) = load(&paths.folder, &site, false);
    let Some(maps) = maps else {
        summary.error = Some(match manifest_state {
            ManifestState::Unavailable { error } => error,
            _ => "The website's map list is not available.".into(),
        });
        return summary;
    };
    let snap = FolderSnap::read(&paths.folder);
    let todo: Vec<(u32, &Entry)> = maps
        .iter()
        .filter(|(id, e)| match classify(paths, &snap, **id, e).0 {
            ZoneState::UpdateReady => true,
            ZoneState::NotDownloaded => !only_stale,
            _ => false,
        })
        .map(|(id, e)| (*id, e))
        .collect();
    let total = todo.len() as u32;
    let bytes_total = todo.iter().map(|(_, e)| e.bytes).sum();
    let mut bytes_done = 0;
    for (id, entry) in todo {
        if CANCEL.load(Ordering::SeqCst) {
            summary.cancelled = true;
            break;
        }
        let step = |done: u32, bytes_done: u64| {
            let state = BulkDownloadState::Running {
                done,
                total,
                bytes_done,
                bytes_total,
                current_zone: zone_name(id),
            };
            *BULK.lock().unwrap_or_else(|e| e.into_inner()) = state.clone();
            report(&state);
        };
        step(summary.downloaded, bytes_done);
        if fetch(&site, &paths.folder, id, entry).is_some() {
            summary.downloaded += 1;
            bytes_done += entry.bytes;
        } else {
            summary.failed += 1;
        }
        step(summary.downloaded, bytes_done);
    }
    summary
}

/// Deletes the downloaded files and unfinished downloads; the manifest, hand-placed files and unrelated files stay.
pub fn clear_cache(paths: &Paths) -> Result<MapDataInventory, String> {
    if bulk_running()
        || ACTIVE_DOWNLOADS.load(Ordering::SeqCst) > 0
        || crate::ingame_maps::is_running()
    {
        return Err(
            "A map detail download or in-game map install is running. Cancel or wait for it before clearing the cache."
                .into(),
        );
    }
    let mut failed = Vec::new();
    for entry in fs::read_dir(&paths.folder).into_iter().flatten().flatten() {
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        let Ok(name) = entry.file_name().into_string() else {
            continue;
        };
        let whole = name.strip_suffix(".part").unwrap_or(&name);
        if listed_name(whole).is_some()
            && let Err(e) = fs::remove_file(entry.path())
        {
            failed.push(format!("{name}: {e}"));
        }
    }
    if !failed.is_empty() {
        return Err(format!("Could not delete {}", failed.join("; ")));
    }
    Ok(inventory(paths, false))
}

/// Deletes OpenMap's old world-map image cache from the data folder.
pub fn remove_legacy(paths: &Paths) -> Result<MapDataInventory, String> {
    let dir = paths.legacy();
    if dir.is_dir() {
        fs::remove_dir_all(&dir).map_err(|e| format!("Could not delete {}: {e}", dir.display()))?;
    }
    Ok(inventory(paths, false))
}
