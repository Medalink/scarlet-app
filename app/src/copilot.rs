//! The Co-Pilot page: one character's current run against its earlier runs, for a second monitor, and the
//! window that holds it.

use crate::commands::{state, with_store};
use crate::feats::LocalFeat;
use crate::recap;
use crate::session_groups::{SessionMode, groups};
use crate::store::Store;
use scarlet::agg::net_copper;
use scarlet::featscore;
use scarlet::goals::Pace;
use scarlet::lifetime::Lock;
use serde::Serialize;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindowBuilder, Window, WindowEvent};

const LABEL: &str = "copilot";
const TITLE: &str = "Scarlet Co-Pilot";
const PAGE: &str = "index.html?solo=1#copilot";
const SIZE: (f64, f64) = (440.0, 760.0);
const MIN_SIZE: (f64, f64) = (340.0, 480.0);
const GHOST_RUNS: usize = 20;
const CLOSEST: usize = 3;
const MIN_CONTRIBUTORS: usize = 3;
const MINUTE_MS: i64 = 60_000;

type Point = (u32, i64, i64);

#[derive(Serialize)]
struct Run {
    from: i64,
    to: i64,
    seconds: i64,
    since: Option<i64>,
}

#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
struct Rest {
    resting: Option<bool>,
    rested_xp: Option<i64>,
    xp_max: Option<i64>,
    at: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Copilot {
    character: String,
    class_file: String,
    live: bool,
    run: Run,
    paces: Vec<Pace>,
    curve: Vec<Point>,
    ghost: Vec<Point>,
    axis: usize,
    feats: Vec<LocalFeat>,
    rest: Option<Rest>,
    locks: Vec<Lock>,
}

fn now_ms() -> i64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as i64)
}

fn newest_character(st: &Store) -> Option<u32> {
    st.events.last().map(|r| r.ch)
}

fn field_i64(fields: &[String], at: usize) -> Option<i64> {
    fields.get(at).and_then(|f| f.parse().ok())
}

fn curve_of(st: &Store, ch: u32, from: i64, to: i64) -> Vec<Point> {
    let first = st.events.partition_point(|r| r.ms < from);
    let last = st.events.partition_point(|r| r.ms <= to);
    let minutes = ((to - from) / MINUTE_MS) as usize + 1;
    let mut gained = vec![(0_i64, 0_i64); minutes];
    for r in st.events[first..last].iter().filter(|r| r.ch == ch) {
        let minute = ((r.ms - from) / MINUTE_MS) as usize;
        match r.code.as_str() {
            "X" => gained[minute].0 += field_i64(&r.fields, 0).unwrap_or(0),
            "M" => gained[minute].1 += net_copper(&r.fields),
            _ => {}
        }
    }
    let (mut xp, mut copper) = (0, 0);
    gained
        .into_iter()
        .enumerate()
        .map(|(minute, (x, c))| {
            xp += x;
            copper += c;
            (minute as u32, xp, copper)
        })
        .collect()
}

fn median(mut values: Vec<i64>) -> i64 {
    values.sort_unstable();
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        (values[mid - 1] + values[mid]) / 2
    }
}

fn usual_run(curves: &[Vec<Point>], own_len: usize) -> (Vec<Point>, usize) {
    if curves.is_empty() {
        return (Vec::new(), own_len);
    }
    let mut lengths: Vec<usize> = curves.iter().map(Vec::len).collect();
    lengths.sort_unstable_by(|a, b| b.cmp(a));
    let axis = own_len.max(median(lengths.iter().map(|l| *l as i64).collect()) as usize);
    let needed = MIN_CONTRIBUTORS.min(lengths.len().div_ceil(2));
    let shown = axis.min(lengths[needed - 1]);
    (median_curve(curves, shown), axis)
}

fn median_curve(curves: &[Vec<Point>], length: usize) -> Vec<Point> {
    (0..length)
        .map(|minute| {
            let at = |pick: fn(&Point) -> i64| {
                median(
                    curves
                        .iter()
                        .filter_map(|c| c.get(minute).or(c.last()))
                        .map(pick)
                        .collect(),
                )
            };
            (minute as u32, at(|p| p.1), at(|p| p.2))
        })
        .collect()
}

fn rest_of(st: &Store, ch: u32) -> (Option<Rest>, String) {
    let mut rest = Rest::default();
    let mut class_file = String::new();
    let mut found_class = false;
    for r in st.events.iter().rev().filter(|r| r.ch == ch) {
        let before = (rest.resting, rest.rested_xp);
        match r.code.as_str() {
            "RS" if rest.resting.is_none() => {
                rest.resting = Some(r.fields.first().is_some_and(|f| f == "1"))
            }
            "RX" if rest.rested_xp.is_none() => {
                rest.rested_xp = match r.fields.first().map(String::as_str) {
                    Some("1") => field_i64(&r.fields, 1),
                    Some("0") => Some(0),
                    _ => None,
                }
            }
            "RO" => {
                if rest.rested_xp.is_none() {
                    rest.rested_xp = field_i64(&r.fields, 0);
                }
                if rest.xp_max.is_none() {
                    rest.xp_max = field_i64(&r.fields, 1);
                }
                if rest.resting.is_none() {
                    rest.resting = Some(r.fields.get(2).is_some_and(|f| f == "1"));
                }
            }
            "S" => {
                if !found_class {
                    class_file = r.fields.get(1).cloned().unwrap_or_default();
                    found_class = true;
                }
                if rest.xp_max.is_none() {
                    rest.xp_max = field_i64(&r.fields, 11);
                }
            }
            _ => continue,
        }
        if rest.at == 0 && before != (rest.resting, rest.rested_xp) {
            rest.at = r.ms;
        }
        if found_class
            && rest.resting.is_some()
            && rest.rested_xp.is_some()
            && rest.xp_max.is_some()
        {
            break;
        }
    }
    let known = rest.resting.is_some() || rest.rested_xp.is_some();
    (known.then_some(rest), class_file)
}

fn locks_of(st: &Store, ch: u32, now_ms: i64) -> Vec<Lock> {
    let Some(mut life) = st.lifetimes.get(ch as usize).cloned() else {
        return Vec::new();
    };
    life.keep_current_locks(now_ms / 1000);
    life.locks
}

fn wow_running(app: &AppHandle) -> bool {
    let folders = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .folders();
    crate::launch::running_clients(&folders)
        .iter()
        .sum::<usize>()
        > 0
}

fn open_since(st: &Store, ch: u32) -> Option<i64> {
    st.events
        .iter()
        .rev()
        .filter(|r| r.ch == ch)
        .find(|r| r.code == "S" || r.code == "ES")
        .filter(|r| r.code == "S")
        .map(|r| r.ms)
}

fn build(st: &Store, ch: u32, running: bool, now: i64) -> Option<Copilot> {
    let runs = groups(st, SessionMode::Auto, &[], Some(ch), 0);
    let (this, before) = runs.split_first()?;
    let spans = this.spans_of(ch);
    let before: Vec<Vec<Point>> = before
        .iter()
        .take(GHOST_RUNS)
        .map(|g| curve_of(st, ch, g.from, g.to))
        .collect();
    let curve = curve_of(st, ch, this.from, this.to);
    let (ghost, axis) = usual_run(&before, curve.len());
    let (rest, class_file) = rest_of(st, ch);
    let since = open_since(st, ch).filter(|_| running);
    let scored = featscore::score(&recap::tallies(st, ch));
    Some(Copilot {
        character: st.chars.get(ch as usize)?.clone(),
        class_file,
        live: since.is_some(),
        run: Run {
            from: this.from,
            to: this.to,
            seconds: this.played(),
            since,
        },
        paces: recap::paces(st, ch, &spans),
        curve,
        ghost,
        axis,
        feats: scored
            .closest(CLOSEST)
            .into_iter()
            .map(LocalFeat::of)
            .collect(),
        rest,
        locks: locks_of(st, ch, now),
    })
}

/// The Co-Pilot of `ch`, or of the character with the newest line.
#[tauri::command(async)]
pub fn copilot(app: AppHandle, ch: Option<String>) -> Option<Copilot> {
    let running = wow_running(&app);
    with_store(&app, |st| {
        let index = match ch {
            Some(name) => st.char_index(&name)?,
            None => newest_character(st)?,
        };
        build(st, index, running, now_ms())
    })
}

/// Opens the Co-Pilot in a window of its own, or brings the open one to the front. Only the button on the page calls this.
#[tauri::command(async)]
pub fn open_copilot_window(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        let _ = window.unminimize();
        let _ = window.show();
        return window.set_focus().map_err(|e| e.to_string());
    }
    let mut window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App(PAGE.into()))
        .title(TITLE)
        .decorations(false)
        .shadow(true)
        .background_color(tauri::window::Color(0x14, 0x14, 0x16, 255))
        .inner_size(SIZE.0 * crate::WINDOW_ZOOM, SIZE.1 * crate::WINDOW_ZOOM)
        .min_inner_size(
            MIN_SIZE.0 * crate::WINDOW_ZOOM,
            MIN_SIZE.1 * crate::WINDOW_ZOOM,
        )
        .zoom_hotkeys_enabled(true);
    if let Some(dir) = crate::settings::webview_data() {
        let _ = std::fs::create_dir_all(&dir);
        window = window.data_directory(dir);
    }
    let window = window.build().map_err(|e| e.to_string())?;
    window
        .set_zoom(crate::WINDOW_ZOOM)
        .map_err(|e| e.to_string())
}

/// Keeps the Co-Pilot window above other windows, or lets it go back.
#[tauri::command(async)]
pub fn copilot_on_top(app: AppHandle, on: bool) -> Result<(), String> {
    match app.get_webview_window(LABEL) {
        Some(window) => window.set_always_on_top(on).map_err(|e| e.to_string()),
        None => Ok(()),
    }
}

/// Closing the main window takes the Co-Pilot with it, so no copy of the app is left running behind it.
pub fn on_event(window: &Window, event: &WindowEvent) {
    if window.label() == "main"
        && matches!(event, WindowEvent::Destroyed)
        && let Some(copilot) = window.app_handle().get_webview_window(LABEL)
    {
        let _ = copilot.destroy();
    }
}
