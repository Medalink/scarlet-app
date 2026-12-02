//! Settings > Addon, Checks: proves an installed addon folder holds the signed files and works.
//!
//! The reference for the files is a record of checksums taken from a zip that passed the updater
//! key (`addon-signed\<version>.json` in the config folder), never the `.scarlet-app.json` marker,
//! which sits in the folder and changes with it.

use crate::addon_sync::{self as sync, Class};
use crate::commands::{state, with_store};
use crate::settings;
use crate::updater::{self, AddonOffer};
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};
use std::fs;
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::UNIX_EPOCH;
use tauri::AppHandle;

const WEEK_MS: i64 = 7 * 24 * 3600 * 1000;
const SHOWN_ERRORS: usize = 3;
const MESSAGE_CHARS: usize = 80;

type Signed = BTreeMap<String, BTreeMap<String, String>>;

#[derive(Serialize)]
#[serde(rename_all = "lowercase")]
enum Level {
    Ok,
    Warn,
    Bad,
    Off,
}

#[derive(Serialize)]
struct Check {
    name: &'static str,
    level: Level,
    text: String,
    ms: Option<i64>,
    items: Vec<String>,
}

#[derive(Serialize)]
pub struct Report {
    folder: String,
    ran_ms: i64,
    checks: Vec<Check>,
}

fn check(name: &'static str, level: Level, text: impl Into<String>, items: Vec<String>) -> Check {
    Check {
        name,
        level,
        text: text.into(),
        ms: None,
        items,
    }
}

fn now_ms() -> i64 {
    chrono::Utc::now().timestamp_millis()
}

fn version_ok(version: &str) -> bool {
    !version.is_empty()
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '+' | '-'))
}

fn record_path(version: &str) -> Option<PathBuf> {
    version_ok(version).then(|| {
        settings::config_dir()
            .join("addon-signed")
            .join(format!("{version}.json"))
    })
}

fn signed_of(packed: &sync::Packed) -> Signed {
    let mut out = Signed::new();
    for (folder, rel, bytes) in &packed.files {
        out.entry(folder.clone())
            .or_default()
            .insert(rel.clone(), sync::file_hash(bytes));
    }
    out
}

pub(crate) fn save_signed(version: &str, packed: &sync::Packed) {
    let _ = write_signed(version, &signed_of(packed));
}

fn write_signed(version: &str, signed: &Signed) -> Option<()> {
    let path = record_path(version)?;
    fs::create_dir_all(path.parent()?).ok()?;
    fs::write(path, serde_json::to_string_pretty(signed).ok()?).ok()
}

fn load_signed(version: &str) -> Option<Signed> {
    serde_json::from_str(&fs::read_to_string(record_path(version)?).ok()?).ok()
}

const RETRY_MS: i64 = 5 * 60 * 1000;

static LAST_FAILED_FETCH: Mutex<Option<(String, i64, String)>> = Mutex::new(None);

fn fetch_signed(app: &AppHandle, offer: &AddonOffer) -> Result<Signed, String> {
    let mut failed = LAST_FAILED_FETCH.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(signed) = load_signed(&offer.version) {
        return Ok(signed);
    }
    if let Some((version, ms, error)) = failed.as_ref()
        && *version == offer.version
        && now_ms() - ms < RETRY_MS
    {
        return Err(error.clone());
    }
    let fetched = sync::download(offer, |_, _| {}).and_then(|zip| {
        sync::verify(app, &zip, offer)?;
        sync::unpack(&zip)
    });
    match fetched {
        Ok(packed) => {
            let signed = signed_of(&packed);
            let _ = write_signed(&offer.version, &signed);
            *failed = None;
            Ok(signed)
        }
        Err(e) => {
            *failed = Some((offer.version.clone(), now_ms(), e.clone()));
            Err(e)
        }
    }
}

fn starts_with_ci(bytes: &[u8], prefix: &str) -> bool {
    bytes.len() >= prefix.len() && bytes[..prefix.len()].eq_ignore_ascii_case(prefix.as_bytes())
}

fn skip_blanks(bytes: &[u8]) -> &[u8] {
    let n = bytes
        .iter()
        .take_while(|b| matches!(**b, b' ' | b'\t'))
        .count();
    &bytes[n..]
}

fn is_store_line(line: &[u8]) -> bool {
    let Some(rest) = line.strip_prefix(b"##") else {
        return false;
    };
    let rest = skip_blanks(rest);
    ["X-Curse-Project-ID", "X-Wago-ID"].iter().any(|key| {
        starts_with_ci(rest, key) && skip_blanks(&rest[key.len()..]).first() == Some(&b':')
    })
}

fn without_store_lines(bytes: &[u8]) -> Vec<u8> {
    bytes
        .split_inclusive(|b| *b == b'\n')
        .filter(|line| !is_store_line(line))
        .flatten()
        .copied()
        .collect()
}

fn files_check(
    app: &AppHandle,
    dir: &Path,
    folder: &str,
    class: &Class,
    offer: Option<&AddonOffer>,
) -> Check {
    const NAME: &str = "Files";
    let off = |text: String| check(NAME, Level::Off, text, Vec::new());
    if *class == Class::Linked {
        return off("Not compared: linked folder".into());
    }
    let Some(version) = sync::installed_version(dir, class) else {
        return off("Not compared: no version".into());
    };
    let feed = offer.filter(|o| o.version == version);
    let signed = match load_signed(&version) {
        Some(s) => s,
        None => match feed {
            Some(o) => match fetch_signed(app, o) {
                Ok(s) => s,
                Err(e) => return off(format!("Not compared: {e}")),
            },
            None => {
                return off(match offer {
                    Some(o) => format!("Not compared: only {} has a signed zip", o.version),
                    None => format!("Not compared: no signed zip for {version}"),
                });
            }
        },
    };
    let Some(record) = signed.get(folder) else {
        return off(format!("Not compared: no signed zip for {version}"));
    };
    let stores = matches!(class, Class::Curse | Class::Wago);
    let toc = format!("{folder}.toc");
    let mut items = Vec::new();
    let canon_dir = fs::canonicalize(dir).ok();
    for (rel, want) in record {
        let bytes = canon_dir
            .as_ref()
            .and_then(|canon| sync::marker_file(dir, canon, rel))
            .and_then(|path| fs::read(path).ok());
        let Some(mut bytes) = bytes else {
            items.push(format!("{rel} missing"));
            continue;
        };
        if stores && rel.eq_ignore_ascii_case(&toc) {
            bytes = without_store_lines(&bytes);
        }
        if sync::file_hash(&bytes) != *want {
            items.push(format!("{rel} changed"));
        }
    }
    let mut extras = Vec::new();
    let _ = sync::collect_extra_code(dir, "", 0, &mut 0, record, &mut extras);
    let extras: BTreeSet<String> = extras
        .iter()
        .filter_map(|p| p.strip_prefix(dir).ok())
        .map(|p| p.to_string_lossy().replace('\\', "/"))
        .collect();
    items.extend(
        extras
            .into_iter()
            .map(|rel| format!("{rel} not part of the addon")),
    );
    if items.is_empty() {
        return check(
            NAME,
            Level::Ok,
            format!("All {} match the signed {version} zip", record.len()),
            items,
        );
    }
    let verb = if items.len() == 1 { "does" } else { "do" };
    check(
        NAME,
        Level::Bad,
        format!("{} {verb} not match the signed {version} zip", items.len()),
        items,
    )
}

fn load_list_check(dir: &Path, folder: &str) -> Check {
    const NAME: &str = "Load list";
    let Ok(bytes) = fs::read(dir.join(format!("{folder}.toc"))) else {
        return check(
            NAME,
            Level::Bad,
            format!("{folder}.toc is missing"),
            Vec::new(),
        );
    };
    let text = String::from_utf8_lossy(&bytes);
    let text = text.strip_prefix('\u{feff}').unwrap_or(&text);
    let mut total = 0;
    let mut missing = Vec::new();
    for line in text.lines().map(str::trim) {
        if line.is_empty() || line.starts_with('#') || line.contains('[') {
            continue;
        }
        total += 1;
        let rel = line.replace('\\', "/");
        let safe = !rel.contains(':') && rel.split('/').all(|p| !matches!(p, "" | "." | ".."));
        if !safe || !dir.join(&rel).is_file() {
            missing.push(rel);
        }
    }
    if missing.is_empty() {
        return check(
            NAME,
            Level::Ok,
            format!("All {total} files the TOC loads are present"),
            missing,
        );
    }
    let text = if missing.len() == 1 {
        "1 file the TOC loads is missing".to_string()
    } else {
        format!("{} files the TOC loads are missing", missing.len())
    };
    check(NAME, Level::Bad, text, missing)
}

fn subdirs(dir: &Path) -> Vec<PathBuf> {
    let mut v: Vec<PathBuf> = fs::read_dir(dir)
        .into_iter()
        .flatten()
        .flatten()
        .map(|e| e.path())
        .filter(|p| p.is_dir())
        .collect();
    v.sort();
    v
}

fn disabled_for(character: &Path, folder: &str) -> bool {
    fs::read_to_string(character.join("AddOns.txt")).is_ok_and(|text| {
        text.lines().any(|line| {
            line.split_once(':').is_some_and(|(k, v)| {
                k.trim().eq_ignore_ascii_case(folder) && v.trim().eq_ignore_ascii_case("disabled")
            })
        })
    })
}

fn enabled_check(accounts: &[PathBuf], folder: &str) -> Check {
    const NAME: &str = "Enabled";
    let mut total = 0;
    let mut off = Vec::new();
    for account in accounts {
        for realm in subdirs(account) {
            if realm.file_name().is_some_and(|n| n == "SavedVariables") {
                continue;
            }
            for character in subdirs(&realm) {
                total += 1;
                if disabled_for(&character, folder) {
                    off.push(
                        character
                            .file_name()
                            .map_or_else(String::new, |n| n.to_string_lossy().into_owned()),
                    );
                }
            }
        }
    }
    if total == 0 {
        return check(NAME, Level::Off, "No characters yet", Vec::new());
    }
    if off.is_empty() {
        let text = if total == 1 {
            "On for 1 character".to_string()
        } else {
            format!("On for all {total} characters")
        };
        return check(NAME, Level::Ok, text, off);
    }
    let level = if off.len() == total {
        Level::Bad
    } else {
        Level::Warn
    };
    check(
        NAME,
        level,
        format!("Off for {} of {total} characters", off.len()),
        off,
    )
}

fn recording_check(accounts: &[PathBuf]) -> Check {
    const NAME: &str = "Recording";
    let newest = accounts
        .iter()
        .filter_map(|a| {
            fs::metadata(a.join("SavedVariables").join("Scarlet.lua"))
                .ok()?
                .modified()
                .ok()?
                .duration_since(UNIX_EPOCH)
                .ok()
        })
        .max();
    let Some(newest) = newest else {
        return check(NAME, Level::Off, "Nothing saved yet", Vec::new());
    };
    let ms = i64::try_from(newest.as_millis()).unwrap_or(0);
    let level = if now_ms() - ms <= WEEK_MS {
        Level::Ok
    } else {
        Level::Warn
    };
    Check {
        ms: Some(ms),
        ..check(NAME, level, "Saved ", Vec::new())
    }
}

#[derive(Default)]
struct Group {
    total: u64,
    run: u64,
}

fn lua_errors_check(app: &AppHandle) -> Check {
    const NAME: &str = "Lua errors";
    let since = now_ms() - WEEK_MS;
    let mut runs: BTreeMap<(String, String, u32), Group> = BTreeMap::new();
    with_store(app, |st| {
        let mut rows: Vec<_> = st
            .events
            .iter()
            .filter(|r| r.code == "ER" && r.ms >= since)
            .collect();
        rows.sort_by_key(|r| r.ms);
        for row in rows {
            let [_, place, count, message, ..] = row.fields.as_slice() else {
                continue;
            };
            let count = count.parse::<u64>().unwrap_or(1);
            let g = runs
                .entry((place.clone(), message.clone(), row.ch))
                .or_default();
            if count <= g.run {
                g.total += g.run;
            }
            g.run = count;
        }
    });
    let mut groups: BTreeMap<(String, String), u64> = BTreeMap::new();
    for ((place, message, _), g) in runs {
        *groups.entry((place, message)).or_default() += g.total + g.run;
    }
    let mut ranked: Vec<(u64, String, String)> = groups
        .into_iter()
        .map(|((place, message), n)| (n, place, message))
        .collect();
    let total: u64 = ranked.iter().map(|g| g.0).sum();
    if total == 0 {
        return check(NAME, Level::Ok, "None in the last 7 days", Vec::new());
    }
    ranked.sort_by(|a, b| b.0.cmp(&a.0).then_with(|| a.1.cmp(&b.1)));
    let items = ranked
        .into_iter()
        .take(SHOWN_ERRORS)
        .map(|(n, place, message)| {
            let message: String = message.chars().take(MESSAGE_CHARS).collect();
            format!("×{n} {place} {message}")
        })
        .collect();
    check(
        NAME,
        Level::Bad,
        format!("{total} in the last 7 days"),
        items,
    )
}

#[tauri::command(async)]
pub fn addon_checks(app: AppHandle) -> Vec<Report> {
    let _no_writes = sync::RUNNING.lock().unwrap_or_else(|e| e.into_inner());
    let wow = state(&app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .wow
        .clone();
    if wow.as_os_str().is_empty() || settings::folder_problem(&wow).is_some() {
        return Vec::new();
    }
    let offer = updater::current_feed().and_then(|f| f.addon);
    let names = offer
        .as_ref()
        .map_or_else(|| vec![sync::MAIN.to_string()], sync::offered_folders);
    let accounts = scarlet::gamedir::account_dirs(&scarlet::gamedir::game_dir(&wow));
    let addons = sync::addons_dir(&wow);
    let mut reports = Vec::new();
    for folder in names {
        let dir = addons.join(&folder);
        let class = sync::classify(&dir);
        if class == Class::Missing {
            continue;
        }
        let mut checks = vec![
            files_check(&app, &dir, &folder, &class, offer.as_ref()),
            load_list_check(&dir, &folder),
            enabled_check(&accounts, &folder),
        ];
        if folder == sync::MAIN {
            checks.push(recording_check(&accounts));
            checks.push(lua_errors_check(&app));
        }
        reports.push(Report {
            folder,
            ran_ms: now_ms(),
            checks,
        });
    }
    reports
}
