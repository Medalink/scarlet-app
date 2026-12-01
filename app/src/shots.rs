//! The player's own screenshots matched to the moments they were taken for. `moments` lists a
//! character's `SS` and `PN` lines with the file each one belongs to; `screenshot_image` returns one
//! of those files, or a thumbnail of it. Nothing leaves the machine and no picture is kept apart from
//! the thumbnails in the data folder.

use crate::commands::{blocking, state, with_store};
use crate::settings::Settings;
use crate::store::Store;
use chrono::{Duration, Local, NaiveDateTime, TimeZone};
use scarlet::events::name_key;
use serde::Serialize;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::sync::{Condvar, Mutex};
use tauri::AppHandle;

const EXTENSIONS: [&str; 4] = ["jpg", "jpeg", "png", "tga"];
const STEM_FORMAT: &str = "%m%d%y_%H%M%S";
const PREFIX: &str = "WoWScrnShot_";
const PIN_SHOT_MS: i64 = 10_000;
const NEAR_SECS: i64 = 2;
const WRONG_EXT: u32 = 30;
const THUMB_WIDTH: u32 = 480;
pub(crate) const THUMB_DIR: &str = "shots";
const THUMB_CUT: u32 = 1;
const MAX_FILE_BYTES: u64 = 96 * 1024 * 1024;
const MAX_SIDE: u32 = 16_384;
const MAX_DECODE_BYTES: u64 = 256 * 1024 * 1024;
const DECODE_SLOTS: usize = 3;

/// One moment: a screenshot or a pin. `x` and `y` are map coordinates times 10000, as in `P`; the pin
/// fields are null on a shot, and `file` is null when no screenshot file matched.
#[derive(Serialize)]
pub struct Moment {
    pub(crate) ms: i64,
    pub(crate) kind: &'static str,
    pub(crate) moment: String,
    pub(crate) file: Option<String>,
    pub(crate) map: Option<u32>,
    pub(crate) x: Option<i64>,
    pub(crate) y: Option<i64>,
    health: Option<u32>,
    target: Option<String>,
    target_health: Option<u32>,
    pub(crate) note: Option<String>,
}

fn digits(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_digit())
}

fn digits_any(s: &str) -> bool {
    (1..=4).contains(&s.len()) && s.bytes().all(|b| b.is_ascii_digit())
}

fn parts(name: &str) -> Option<(&str, &str)> {
    let rest = name.strip_prefix(PREFIX)?;
    let (stem, ext) = rest.split_once('.')?;
    let (date, time) = stem.split_once('_')?;
    (digits(date, 6) && digits(time, 6) && EXTENSIONS.contains(&ext)).then_some((stem, ext))
}

fn stem_time(stem: &str) -> Option<NaiveDateTime> {
    NaiveDateTime::parse_from_str(stem, STEM_FORMAT).ok()
}

fn stem_of_ms(ms: i64) -> Option<String> {
    Some(
        Local
            .timestamp_millis_opt(ms)
            .earliest()?
            .format(STEM_FORMAT)
            .to_string(),
    )
}

fn settings_now(app: &AppHandle) -> Settings {
    state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .clone()
}

struct Folders {
    shots: Vec<PathBuf>,
    mine: Vec<bool>,
}

fn folders(cfg: &Settings, character: Option<&str>) -> Folders {
    let mut out = Folders {
        shots: Vec::new(),
        mine: Vec::new(),
    };
    for wow in cfg.folders() {
        let game = wow.join(scarlet::gamedir::FOREVER);
        out.mine.push(character.is_some_and(|name| {
            scarlet::gamedir::account_dirs(&game)
                .iter()
                .any(|a| scarlet::gamedir::character_saved_variables(a, name).is_some())
        }));
        out.shots.push(game.join("Screenshots"));
    }
    out
}

fn thumb_source(file: &str) -> Option<&str> {
    let stem = file.strip_suffix(".webp")?;
    let mut it = stem.rsplitn(4, '-');
    let numbers = [it.next()?, it.next()?, it.next()?];
    let base = it.next()?;
    let (head, ext) = base.rsplit_once('_')?;
    let (date, time) = head.strip_prefix(PREFIX)?.split_once('_')?;
    (numbers
        .iter()
        .all(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
        && digits(date, 6)
        && digits(time, 6)
        && EXTENSIONS.contains(&ext))
    .then_some(base)
}

fn prune(cache: &Path, homes: &HashMap<String, Vec<usize>>) {
    let live: std::collections::HashSet<String> =
        homes.keys().map(|n| n.replace('.', "_")).collect();
    for e in std::fs::read_dir(cache).into_iter().flatten().flatten() {
        let name = e.file_name().to_string_lossy().to_string();
        if thumb_source(&name).is_some_and(|base| !live.contains(base)) {
            let _ = std::fs::remove_file(e.path());
        }
    }
}

struct Entry {
    time: NaiveDateTime,
    ext: String,
    name: String,
    dir: usize,
    first: bool,
}

impl Entry {
    fn file(&self) -> String {
        if self.first {
            self.name.clone()
        } else {
            format!("{}/{}", self.dir, self.name)
        }
    }
}

struct Index(Vec<Entry>);

impl Index {
    fn read(dirs: &Folders, cache: &Path) -> Index {
        let mut homes: HashMap<String, Vec<usize>> = HashMap::new();
        let mut complete = true;
        for (d, dir) in dirs.shots.iter().enumerate() {
            let Ok(read) = std::fs::read_dir(dir) else {
                complete = false;
                continue;
            };
            for e in read.flatten() {
                let name = e.file_name().to_string_lossy().to_string();
                if parts(&name).is_some() {
                    homes.entry(name).or_default().push(d);
                }
            }
        }
        if complete && !dirs.shots.is_empty() {
            prune(cache, &homes);
        }
        let mut files: Vec<Entry> = Vec::new();
        for (name, held) in homes {
            let Some((stem, ext)) = parts(&name) else {
                continue;
            };
            let Some(time) = stem_time(stem) else {
                continue;
            };
            let dir = held
                .iter()
                .copied()
                .find(|d| dirs.mine[*d])
                .unwrap_or(held[0]);
            files.push(Entry {
                time,
                ext: ext.to_string(),
                first: dir == held[0],
                dir,
                name,
            });
        }
        files.sort_by_key(|f| {
            (
                f.time,
                !dirs.mine[f.dir],
                EXTENSIONS.iter().position(|x| *x == f.ext),
                f.name.clone(),
            )
        });
        Index(files)
    }

    fn between(&self, from: NaiveDateTime, to: NaiveDateTime) -> &[Entry] {
        let start = self.0.partition_point(|f| f.time < from);
        let end = self.0.partition_point(|f| f.time <= to);
        &self.0[start..end]
    }
}

struct Want {
    time: NaiveDateTime,
    ext: Option<String>,
}

fn want(file: &str, ms: i64) -> Option<Want> {
    if let Some((stem, ext)) = parts(file)
        && let Some(time) = stem_time(stem)
    {
        return Some(Want {
            time,
            ext: Some(ext.to_string()),
        });
    }
    let time = stem_time(&stem_of_ms(ms)?)?;
    Some(Want { time, ext: None })
}

fn price(w: &Want, f: &Entry) -> Option<u32> {
    let gap = (f.time - w.time).num_seconds();
    if gap.abs() > NEAR_SECS {
        return None;
    }
    let off = if w.ext.as_deref().is_some_and(|e| e != f.ext) {
        WRONG_EXT
    } else {
        0
    };
    Some(gap.unsigned_abs() as u32 * 10 + u32::from(gap > 0) + off)
}

fn better(a: (u32, u32), b: (u32, u32)) -> bool {
    a.0 > b.0 || (a.0 == b.0 && a.1 < b.1)
}

fn align(wants: &[&Want], files: &[Entry]) -> Vec<(usize, usize)> {
    let (n, m) = (wants.len(), files.len());
    let at = |a: usize, b: usize| a * (m + 1) + b;
    let mut best = vec![(0u32, 0u32); (n + 1) * (m + 1)];
    let mut paired = vec![false; (n + 1) * (m + 1)];
    for a in 1..=n {
        for b in 1..=m {
            let mut cell = best[at(a - 1, b)];
            if better(best[at(a, b - 1)], cell) {
                cell = best[at(a, b - 1)];
            }
            if let Some(cost) = price(wants[a - 1], &files[b - 1]) {
                let behind = best[at(a - 1, b - 1)];
                let both = (behind.0 + 1, behind.1 + cost);
                if better(both, cell) {
                    cell = both;
                    paired[at(a, b)] = true;
                }
            }
            best[at(a, b)] = cell;
        }
    }
    let (mut a, mut b) = (n, m);
    let mut out = Vec::new();
    while a > 0 && b > 0 {
        if paired[at(a, b)] {
            out.push((a - 1, b - 1));
            a -= 1;
            b -= 1;
        } else if best[at(a - 1, b)] == best[at(a, b)] {
            a -= 1;
        } else {
            b -= 1;
        }
    }
    out.reverse();
    out
}

fn match_files(index: &Index, wants: &[Option<Want>]) -> Vec<Option<String>> {
    let mut out: Vec<Option<String>> = vec![None; wants.len()];
    let mut order: Vec<usize> = (0..wants.len()).filter(|i| wants[*i].is_some()).collect();
    order.sort_by_key(|i| wants[*i].as_ref().map(|w| w.time));
    let reach = Duration::seconds(NEAR_SECS);
    let mut start = 0;
    while start < order.len() {
        let mut end = start + 1;
        while end < order.len() {
            let (Some(prev), Some(next)) = (&wants[order[end - 1]], &wants[order[end]]) else {
                break;
            };
            if next.time - prev.time > reach * 2 {
                break;
            }
            end += 1;
        }
        let group: Vec<&Want> = order[start..end]
            .iter()
            .filter_map(|i| wants[*i].as_ref())
            .collect();
        if let (Some(first), Some(last)) = (group.first(), group.last()) {
            let files = index.between(first.time - reach, last.time + reach);
            for (w, f) in align(&group, files) {
                out[order[start + w]] = Some(files[f].file());
            }
        }
        start = end;
    }
    out
}

fn num<T: std::str::FromStr>(f: &[String], i: usize) -> Option<T> {
    f.get(i)?.trim().parse().ok()
}

fn text(f: &[String], i: usize) -> Option<String> {
    f.get(i)
        .map(|s| s.trim())
        .filter(|s| !s.is_empty())
        .map(String::from)
}

fn collect(
    st: &Store,
    character: &str,
    from: Option<i64>,
    to: Option<i64>,
    index: &Index,
) -> Vec<Moment> {
    let Some(ch) = st.char_index(character) else {
        return Vec::new();
    };
    let lo = from.unwrap_or(i64::MIN);
    let hi = to.map_or(i64::MAX, |t| t.saturating_add(PIN_SHOT_MS));
    let start = st.events.partition_point(|r| r.ms < lo);
    let rows: Vec<_> = st.events[start..]
        .iter()
        .take_while(|r| r.ms <= hi)
        .filter(|r| r.ch == ch && matches!(r.code.as_str(), "SS" | "PN"))
        .collect();
    let wants: Vec<Option<Want>> = rows
        .iter()
        .filter(|r| r.code == "SS")
        .map(|r| want(r.fields.first().map_or("", String::as_str), r.ms))
        .collect();
    let mut files = match_files(index, &wants).into_iter();
    let mut out: Vec<Moment> = Vec::new();
    let mut open_pin: Option<usize> = None;
    for r in rows {
        if r.code == "PN" {
            let f = &r.fields;
            let target = text(f, 4)
                .filter(|id| id != "p")
                .and_then(|id| st.names.get(&name_key('n', &id)).cloned());
            open_pin = Some(out.len());
            out.push(Moment {
                ms: r.ms,
                kind: "pin",
                moment: "pn".into(),
                file: None,
                map: num(f, 0),
                x: num(f, 1),
                y: num(f, 2),
                health: num(f, 3),
                target,
                target_health: num(f, 5),
                note: text(f, 6),
            });
            continue;
        }
        let file = files.next().flatten();
        let moment = r.fields.get(2).cloned().unwrap_or_default();
        let pin = open_pin.filter(|&i| {
            moment == "pn" && out[i].file.is_none() && r.ms - out[i].ms <= PIN_SHOT_MS
        });
        match pin {
            Some(i) => {
                out[i].file = file;
                open_pin = None;
            }
            None => out.push(Moment {
                ms: r.ms,
                kind: "shot",
                moment,
                file,
                map: None,
                x: None,
                y: None,
                health: None,
                target: None,
                target_health: None,
                note: None,
            }),
        }
    }
    out.retain(|m| from.is_none_or(|f| m.ms >= f) && to.is_none_or(|t| m.ms <= t));
    out
}

/// A character's screenshots and pins in `[from_ms, to_ms]` (either end open when absent), in time
/// order, each shot and pin with the screenshot file that matched it.
#[tauri::command]
pub async fn moments(
    app: AppHandle,
    character: String,
    from_ms: Option<i64>,
    to_ms: Option<i64>,
) -> Vec<Moment> {
    let cfg = settings_now(&app);
    blocking(move || {
        let index = Index::read(&folders(&cfg, Some(&character)), &cfg.data.join(THUMB_DIR));
        with_store(&app, |st| collect(st, &character, from_ms, to_ms, &index))
    })
    .await
}

/// Every screenshot and pin of `character`, matched as `moments` matches them, for a caller that holds the store.
pub(crate) fn moments_in(app: &AppHandle, st: &Store, character: &str) -> Vec<Moment> {
    let cfg = settings_now(app);
    let index = Index::read(&folders(&cfg, Some(character)), &cfg.data.join(THUMB_DIR));
    collect(st, character, None, None, &index)
}

fn resolve(dirs: &[PathBuf], file: &str) -> Option<PathBuf> {
    let (dir, name) = match file.split_once('/') {
        Some((d, name)) if digits_any(d) => (Some(d.parse::<usize>().ok()?), name),
        Some(_) => return None,
        None => (None, file),
    };
    parts(name)?;
    match dir {
        Some(d) => Some(dirs.get(d)?.join(name)).filter(|p| p.is_file()),
        None => dirs.iter().map(|d| d.join(name)).find(|p| p.is_file()),
    }
}

struct Gate {
    free: Mutex<usize>,
    freed: Condvar,
}

struct Slot(&'static Gate);

impl Gate {
    fn enter(&'static self) -> Slot {
        let mut free = self.free.lock().unwrap_or_else(|e| e.into_inner());
        while *free == 0 {
            free = self.freed.wait(free).unwrap_or_else(|e| e.into_inner());
        }
        *free -= 1;
        Slot(self)
    }
}

impl Drop for Slot {
    fn drop(&mut self) {
        *self.0.free.lock().unwrap_or_else(|e| e.into_inner()) += 1;
        self.0.freed.notify_one();
    }
}

static DECODES: Gate = Gate {
    free: Mutex::new(DECODE_SLOTS),
    freed: Condvar::new(),
};

fn load(path: &Path) -> Option<image::DynamicImage> {
    if std::fs::metadata(path).ok()?.len() > MAX_FILE_BYTES {
        return None;
    }
    let mut reader = image::ImageReader::open(path)
        .ok()?
        .with_guessed_format()
        .ok()?;
    let mut limits = image::Limits::no_limits();
    limits.max_image_width = Some(MAX_SIDE);
    limits.max_image_height = Some(MAX_SIDE);
    limits.max_alloc = Some(MAX_DECODE_BYTES);
    reader.limits(limits);
    reader.decode().ok()
}

fn thumb(path: &Path, name: &str, cache: &Path) -> Option<Vec<u8>> {
    let meta = std::fs::metadata(path).ok()?;
    let secs = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map_or(0, |d| d.as_secs());
    let key = cache.join(format!(
        "{}-{secs}-{}-{THUMB_CUT}.webp",
        name.replace('.', "_"),
        meta.len()
    ));
    if let Ok(bytes) = std::fs::read(&key) {
        return Some(bytes);
    }
    let _slot = DECODES.enter();
    let img = load(path)?;
    let img = if img.width() > THUMB_WIDTH {
        let h = (u64::from(img.height()) * u64::from(THUMB_WIDTH) / u64::from(img.width())).max(1);
        img.resize_exact(
            THUMB_WIDTH,
            u32::try_from(h).ok()?,
            image::imageops::FilterType::Triangle,
        )
    } else {
        img
    };
    let rgb = img.to_rgb8();
    let bytes = crate::openmap::encode(rgb.as_raw(), rgb.width(), rgb.height());
    if std::fs::create_dir_all(cache).is_ok() {
        let tmp = key.with_extension("tmp");
        if std::fs::write(&tmp, &bytes).is_ok() {
            let _ = std::fs::rename(&tmp, &key);
        }
    }
    Some(bytes)
}

fn full(path: &Path, name: &str) -> Option<Vec<u8>> {
    if parts(name)?.1 != "tga" {
        if std::fs::metadata(path).ok()?.len() > MAX_FILE_BYTES {
            return None;
        }
        return std::fs::read(path).ok();
    }
    let _slot = DECODES.enter();
    let mut out = std::io::Cursor::new(Vec::new());
    load(path)?
        .write_to(&mut out, image::ImageFormat::Png)
        .ok()?;
    Some(out.into_inner())
}

/// One screenshot's bytes: `size` is `thumb` (a WebP about 480 px wide, cached in the data folder) or
/// `full` (JPEG or PNG as they are, TGA as PNG). Takes only a bare file name shaped like the client's
/// (`WoWScrnShot_MMDDYY_HHMMSS.jpg`, `.jpeg`, `.png` or `.tga`) that sits in a configured World of
/// Warcraft folder's `_forever_\Screenshots`; anything else, or a missing file, gives no bytes.
#[tauri::command]
pub async fn screenshot_image(app: AppHandle, file: String, size: String) -> tauri::ipc::Response {
    let cfg = settings_now(&app);
    let bytes = blocking(move || {
        let path = resolve(&folders(&cfg, None).shots, &file)?;
        let name = path.file_name()?.to_string_lossy().into_owned();
        match size.as_str() {
            "thumb" => thumb(&path, &name, &cfg.data.join(THUMB_DIR)),
            "full" => full(&path, &name),
            _ => None,
        }
    })
    .await;
    tauri::ipc::Response::new(bytes.unwrap_or_default())
}
