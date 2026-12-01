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
//! is off.

use crate::classpage;
use crate::updater;
use sha2::{Digest, Sha256};
use std::cell::OnceCell;
use std::collections::BTreeMap;
use std::fs;
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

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
}

type Manifest = BTreeMap<u32, Entry>;

struct Held {
    source: Option<(PathBuf, String)>,
    maps: Option<Arc<Manifest>>,
    until: Option<Instant>,
}

static MANIFEST: Mutex<Held> = Mutex::new(Held {
    source: None,
    maps: None,
    until: None,
});

static DOWNLOADS: Mutex<BTreeMap<u32, Arc<Mutex<()>>>> = Mutex::new(BTreeMap::new());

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
    let manifest = manifest(folder, &site)?;
    let entry = manifest.get(&map)?;
    if let Some(bytes) = bundled().filter(|bytes| matches(bytes, entry)) {
        return Some(bytes);
    }
    if let Some(bytes) = cached(folder, entry) {
        return Some(bytes);
    }
    let lock = DOWNLOADS
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .entry(map)
        .or_default()
        .clone();
    let _one_at_a_time = lock.lock().unwrap_or_else(|e| e.into_inner());
    cached(folder, entry).or_else(|| download(&site, folder, map, entry))
}

fn hex(bytes: &[u8]) -> String {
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
    (sha_ok && file == format!("{id}.{}.bin", &sha256[..16])).then(|| Entry {
        bytes,
        sha256: sha256.to_string(),
        file: file.to_string(),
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

fn manifest(folder: &Path, site: &str) -> Option<Arc<Manifest>> {
    let mut held = MANIFEST.lock().unwrap_or_else(|e| e.into_inner());
    let source = (folder.to_path_buf(), site.to_string());
    if held.source.as_ref() != Some(&source) {
        *held = Held {
            source: Some(source),
            maps: None,
            until: None,
        };
    }
    if held.until.is_some_and(|until| until > Instant::now()) {
        return held.maps.clone();
    }
    match fetch_manifest(site) {
        Ok((text, maps)) => {
            let _ = keep(folder, MANIFEST_NAME, &text);
            held.maps = Some(Arc::new(maps));
            held.until = Some(Instant::now() + MANIFEST_FRESH);
        }
        Err(_) => {
            if held.maps.is_none() {
                held.maps = fs::read(folder.join(MANIFEST_NAME))
                    .ok()
                    .filter(|text| text.len() as u64 <= MANIFEST_CAP)
                    .and_then(|text| parse(&text).ok())
                    .map(Arc::new);
            }
            held.until = Some(Instant::now() + MANIFEST_RETRY);
        }
    }
    held.maps.clone()
}
