//! The diagnostic file: one zip a player can send with a bug report. It holds versions, settings
//! with every secret removed, folder sizes, counts per character and the log, and no recorded
//! lines or payloads.

use crate::backup::write_zip;
use crate::commands::{blocking, state, with_store};
use crate::settings;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::fs;
use std::io::{self, Write};
use std::path::{Path, PathBuf};
use tauri::AppHandle;
use windows_sys::Win32::System::Registry::HKEY_LOCAL_MACHINE;
use windows_sys::Win32::UI::Shell::FOLDERID_Profile;
use zip::write::SimpleFileOptions;

const REMOVED: &str = "(removed)";
const PROFILE_TOKEN: &str = "%USERPROFILE%";
const APP_FOLDERS: [&str; 6] = [
    "combatlogs",
    "maps",
    "openmap",
    "openmap-dungeons",
    "shots",
    "site",
];
const CHARACTER_FOLDERS: &str = "character folders";
const LOG_TAIL_BYTES: u64 = 1 << 20;
const PREFIX: &str = "Scarlet-diagnostic-";
const SECRET_PARTS: [&str; 10] = [
    "token",
    "secret",
    "password",
    "passphrase",
    "seed",
    "apikey",
    "privatekey",
    "signature",
    "authorization",
    "cookie",
];
const DATA_MAPS: [&str; 2] = ["characters", "groups"];

fn is_secret_name(name: &str) -> bool {
    let name: String = name
        .chars()
        .filter(char::is_ascii_alphanumeric)
        .collect::<String>()
        .to_ascii_lowercase();
    name.ends_with("key") || SECRET_PARTS.iter().any(|p| name.contains(p))
}

fn strip_url(text: &str) -> String {
    let Some((scheme, rest)) = text.split_once("://") else {
        return text.to_string();
    };
    let rest = rest.split(['?', '#']).next().unwrap_or_default();
    let (authority, path) = rest.split_once('/').map_or((rest, ""), |(a, p)| (a, p));
    let host = authority.rsplit('@').next().unwrap_or_default();
    if path.is_empty() {
        format!("{scheme}://{host}")
    } else {
        format!("{scheme}://{host}/{path}")
    }
}

fn scrub(value: &mut Value, names_are_data: bool) {
    match value {
        Value::Object(map) => {
            for (name, child) in map.iter_mut() {
                if !names_are_data && is_secret_name(name) {
                    *child = Value::String(REMOVED.into());
                } else {
                    scrub(child, !names_are_data && DATA_MAPS.contains(&name.as_str()));
                }
            }
        }
        Value::Array(items) => items.iter_mut().for_each(|v| scrub(v, names_are_data)),
        Value::String(text) if text.contains("://") => *text = strip_url(text),
        _ => {}
    }
}

fn profile_prefixes() -> Vec<String> {
    let known = settings::known_folder(&FOLDERID_Profile);
    let env = std::env::var_os("USERPROFILE").map(PathBuf::from);
    let mut out: Vec<String> = Vec::new();
    for profile in [known, env].into_iter().flatten() {
        if profile.parent().and_then(Path::parent).is_none() {
            continue;
        }
        let text = profile
            .to_string_lossy()
            .trim_end_matches(['\\', '/'])
            .to_ascii_lowercase();
        for form in [text.replace('/', "\\"), text.replace('\\', "/")] {
            if !out.contains(&form) {
                out.push(form);
            }
        }
    }
    out.sort_by_key(|p| std::cmp::Reverse(p.len()));
    out
}

fn hide_profile(text: &str, prefixes: &[String]) -> String {
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut at = 0;
    while at < text.len() {
        let hit = prefixes.iter().find(|p| {
            lower[at..].starts_with(p.as_str())
                && lower[at + p.len()..]
                    .chars()
                    .next()
                    .is_none_or(|c| !(c.is_alphanumeric() || c == '_'))
        });
        if let Some(p) = hit {
            out.push_str(PROFILE_TOKEN);
            at += p.len();
        } else if let Some(c) = text[at..].chars().next() {
            out.push(c);
            at += c.len_utf8();
        } else {
            break;
        }
    }
    out
}

fn hide_profile_in(value: &mut Value, prefixes: &[String]) {
    match value {
        Value::String(text) => *text = hide_profile(text, prefixes),
        Value::Array(items) => items.iter_mut().for_each(|v| hide_profile_in(v, prefixes)),
        Value::Object(map) => map.values_mut().for_each(|v| hide_profile_in(v, prefixes)),
        _ => {}
    }
}

fn dir_bytes(dir: &Path) -> u64 {
    let Ok(read) = fs::read_dir(dir) else {
        return 0;
    };
    read.filter_map(Result::ok)
        .map(|e| match e.file_type() {
            Ok(t) if t.is_dir() => dir_bytes(&e.path()),
            Ok(_) => e.metadata().map_or(0, |m| m.len()),
            Err(_) => 0,
        })
        .sum()
}

fn file_bytes(path: &Path) -> u64 {
    fs::metadata(path).map_or(0, |m| m.len())
}

fn os_version() -> String {
    let key = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion";
    let read = |name: &str| settings::reg_string(HKEY_LOCAL_MACHINE, key, name);
    let parts: Vec<String> = [
        read("ProductName"),
        read("DisplayVersion"),
        read("CurrentBuildNumber").map(|b| format!("build {b}")),
    ]
    .into_iter()
    .flatten()
    .collect();
    if parts.is_empty() {
        "Windows".into()
    } else {
        parts.join(" ")
    }
}

fn saved_settings() -> Value {
    let mut value = fs::read_to_string(settings::path())
        .ok()
        .and_then(|text| serde_json::from_str::<Value>(&text).ok())
        .unwrap_or_else(|| Value::String("(unreadable)".into()));
    scrub(&mut value, false);
    value
}

fn folder_sizes(data: &Path) -> Value {
    let mut parts: BTreeMap<String, u64> = BTreeMap::new();
    let mut loose_files = 0;
    if let Ok(read) = fs::read_dir(data) {
        for e in read.filter_map(Result::ok) {
            let name = e.file_name().to_string_lossy().into_owned();
            match e.file_type() {
                Ok(t) if t.is_dir() => {
                    let key = if APP_FOLDERS.contains(&name.as_str()) {
                        name
                    } else {
                        CHARACTER_FOLDERS.to_string()
                    };
                    *parts.entry(key).or_default() += dir_bytes(&e.path());
                }
                Ok(_) => loose_files += e.metadata().map_or(0, |m| m.len()),
                Err(_) => {}
            }
        }
    }
    json!({
        "data_folder": dir_bytes(data),
        "data_subfolders": parts,
        "data_loose_files": loose_files,
        "settings_file": file_bytes(&settings::path()),
        "log_file": file_bytes(&settings::log_path()),
    })
}

fn log_tail(path: &Path) -> Option<Vec<u8>> {
    let mut bytes = fs::read(path).ok()?;
    let keep = LOG_TAIL_BYTES as usize;
    if bytes.len() > keep {
        bytes.drain(..bytes.len() - keep);
    }
    Some(bytes)
}

#[derive(Default)]
struct Seen<'a> {
    codes: BTreeMap<&'a str, u64>,
    first: Option<i64>,
    last: Option<i64>,
}

fn report(app: &AppHandle) -> Value {
    let data = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .data
        .clone();
    let (characters, health) = with_store(app, |st| {
        let mut seen: Vec<Seen> = st.chars.iter().map(|_| Seen::default()).collect();
        for r in st.events.iter().chain(&st.paths) {
            if let Some(s) = seen.get_mut(r.ch as usize) {
                *s.codes.entry(r.code.as_str()).or_default() += 1;
                s.first = Some(s.first.map_or(r.ms, |f| f.min(r.ms)));
                s.last = Some(s.last.map_or(r.ms, |l| l.max(r.ms)));
            }
        }
        let characters: Vec<Value> = st
            .chars
            .iter()
            .zip(&seen)
            .map(|(name, s)| {
                json!({
                    "character": name,
                    "events": s.codes.values().sum::<u64>(),
                    "first_ms": s.first,
                    "last_ms": s.last,
                    "codes": s.codes,
                })
            })
            .collect();
        (characters, serde_json::to_value(crate::health::rows(st)))
    });
    let mut value = json!({
        "app": {
            "version": crate::updater::version(app).to_string(),
            "track": crate::updater::track(app).key(),
        },
        "os": os_version(),
        "made_ms": crate::run::now_ms(),
        "settings": saved_settings(),
        "sizes": folder_sizes(&data),
        "characters": characters,
        "health": health.unwrap_or(Value::Null),
    });
    hide_profile_in(&mut value, &profile_prefixes());
    value
}

fn save(app: &AppHandle, folder: &Path) -> Result<PathBuf, String> {
    let text = serde_json::to_string_pretty(&report(app)).map_err(|e| e.to_string())?;
    let prefixes = profile_prefixes();
    let log = log_tail(&settings::log_path())
        .map(|bytes| hide_profile(&String::from_utf8_lossy(&bytes), &prefixes).into_bytes());
    write_zip(folder, PREFIX, |zip, opts: SimpleFileOptions| {
        let zip_error = |e: zip::result::ZipError| e.to_string();
        zip.start_file("diagnostic.json", opts).map_err(zip_error)?;
        zip.write_all(text.as_bytes())
            .map_err(|e: io::Error| e.to_string())?;
        if let Some(log) = log {
            zip.start_file("scarlet.log", opts).map_err(zip_error)?;
            zip.write_all(&log).map_err(|e| e.to_string())?;
        }
        Ok(())
    })
}

/// Writes `Scarlet-diagnostic-<date>-<time>.zip` into `folder` and returns its path.
#[tauri::command]
pub async fn diagnostic_save(app: AppHandle, folder: String) -> Result<String, String> {
    let folder = PathBuf::from(folder.trim());
    if folder.as_os_str().is_empty() {
        return Err("Choose a folder for the diagnostic file.".into());
    }
    blocking(move || save(&app, &folder).map(|p| p.display().to_string())).await
}
