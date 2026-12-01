//! The Map view's route replay: every point a character recorded on one map, in time order and in columns, with
//! the marks and the run figures the replay shows over it.

use crate::commands::{blocking, with_store};
use crate::session_groups::{SessionMode, groups};
use crate::store::{Row, Store};
use serde::Serialize;
use tauri::AppHandle;

/// A track past this many points is thinned evenly; the times of the kept points stay as recorded.
const MAX_POINTS: usize = 150_000;
/// A mark is placed at the last point at most this long before its event.
const MARK_AGE_MS: i64 = 600_000;
/// A second death event this close to the last is the same death.
const SAME_DEATH_MS: i64 = 3_000;
/// The map's own coordinate range, as P writes it (map coordinates times 10000).
const MAP_SPAN: i64 = 10_000;

#[derive(Serialize)]
pub struct Replay {
    tracks: Vec<Track>,
}

#[derive(Serialize)]
pub struct Track {
    character: String,
    class_file: String,
    /// Milliseconds of each point; `x`, `y` and `facing` run in step with it.
    t: Vec<i64>,
    x: Vec<u16>,
    y: Vec<u16>,
    /// One of 16 directions, 0 north and counting counter-clockwise; -1 when the line had none.
    facing: Vec<i8>,
    /// The indexes (past the first) where a new stretch starts: a new session, a teleport, a flight, another map between.
    breaks: Vec<u32>,
    marks: Vec<Mark>,
    sessions: Vec<RunStat>,
    /// The level the character had from each time on, from its session starts and level-ups.
    levels: Vec<(i64, u32)>,
}

#[derive(Serialize, Clone, Copy, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum MarkKind {
    Combat,
    Loot,
    Death,
    Level,
}

#[derive(Serialize)]
pub struct Mark {
    t: i64,
    kind: MarkKind,
    x: u16,
    y: u16,
}

/// One WoW run of the character that has points on the map, with its figures over the whole run.
#[derive(Serialize)]
pub struct RunStat {
    from: i64,
    to: i64,
    seconds: i64,
    xp: i64,
    copper: i64,
    kills: u64,
    items: u64,
    xp_h: i64,
    copper_h: i64,
}

struct Walk {
    ms: i64,
    map: u32,
    x: i64,
    y: i64,
    facing: i8,
}

fn int(f: &[String], i: usize) -> Option<i64> {
    f.get(i)?.parse().ok()
}

fn coord(v: i64) -> u16 {
    u16::try_from(v.clamp(0, MAP_SPAN)).unwrap_or(0)
}

fn walk_of(r: &Row) -> Option<Walk> {
    let map = u32::try_from(int(&r.fields, 0)?).ok()?;
    Some(Walk {
        ms: r.ms,
        map,
        x: int(&r.fields, 1)?,
        y: int(&r.fields, 2)?,
        facing: int(&r.fields, 3)
            .filter(|f| (0..16).contains(f))
            .and_then(|f| i8::try_from(f).ok())
            .unwrap_or(-1),
    })
}

/// The last point of `walk` at or before `ms`, when it is on `map` and recent.
fn point_at(walk: &[Walk], map: u32, ms: i64) -> Option<(i64, i64)> {
    let at = walk.partition_point(|w| w.ms <= ms);
    let w = walk.get(at.checked_sub(1)?)?;
    (w.map == map && ms - w.ms <= MARK_AGE_MS).then_some((w.x, w.y))
}

fn marks_of(map: u32, walk: &[Walk], lines: &[&Row]) -> Vec<Mark> {
    let mut marks = Vec::new();
    let mut last_death = i64::MIN;
    for (i, r) in lines.iter().enumerate() {
        let kind = match r.code.as_str() {
            "F" if r.fields.first().is_some_and(|f| f == "1") => MarkKind::Combat,
            "O" => MarkKind::Loot,
            "L" => MarkKind::Level,
            "D" if r.ms - last_death > SAME_DEATH_MS => {
                last_death = r.ms;
                MarkKind::Death
            }
            _ => continue,
        };
        let at = if kind == MarkKind::Death {
            let spot = lines
                .iter()
                .skip(i + 1)
                .take_while(|n| n.ms - r.ms <= SAME_DEATH_MS)
                .find(|n| n.code == "DL")
                .and_then(|n| {
                    Some((
                        u32::try_from(int(&n.fields, 0)?).ok()?,
                        int(&n.fields, 1)?,
                        int(&n.fields, 2)?,
                    ))
                });
            match spot {
                Some((m, x, y)) => (m == map).then_some((x, y)),
                None => point_at(walk, map, r.ms),
            }
        } else {
            point_at(walk, map, r.ms)
        };
        if let Some((x, y)) = at {
            marks.push(Mark {
                t: r.ms,
                kind,
                x: coord(x),
                y: coord(y),
            });
        }
    }
    marks
}

fn levels_of(lines: &[&Row], first: i64) -> Vec<(i64, u32)> {
    let mut all: Vec<(i64, u32)> = lines
        .iter()
        .filter_map(|r| {
            let at = match r.code.as_str() {
                "S" => 3,
                "L" => 0,
                _ => return None,
            };
            Some((r.ms, u32::try_from(int(&r.fields, at)?).ok()?))
        })
        .collect();
    all.dedup_by_key(|l| l.1);
    let from = all.partition_point(|l| l.0 <= first).saturating_sub(1);
    all.split_off(from)
}

fn run_stats(st: &Store, ch: u32, t: &[i64], lines: &[&Row]) -> Vec<RunStat> {
    let mut runs: Vec<RunStat> = groups(st, SessionMode::Auto, &[], Some(ch), 0)
        .iter()
        .filter(|g| {
            let first = t.partition_point(|&ms| ms < g.from);
            t.get(first).is_some_and(|&ms| ms <= g.to)
        })
        .map(|g| {
            let spans = scarlet::recap::union_spans(&g.spans_of(ch));
            let seconds: i64 = spans.iter().map(|s| (s.1 - s.0) / 1000).sum();
            let start = lines.partition_point(|r| r.ms < g.from);
            let mut run = RunStat {
                from: g.from,
                to: g.to,
                seconds,
                xp: 0,
                copper: 0,
                kills: 0,
                items: 0,
                xp_h: 0,
                copper_h: 0,
            };
            for r in lines.iter().skip(start).take_while(|r| r.ms <= g.to) {
                match r.code.as_str() {
                    "K" => run.kills += 1,
                    "O" => run.items += u64::try_from(int(&r.fields, 1).unwrap_or(1)).unwrap_or(0),
                    "X" => run.xp += int(&r.fields, 0).unwrap_or(0),
                    "M" => {
                        run.copper +=
                            int(&r.fields, 0).unwrap_or(0) - int(&r.fields, 1).unwrap_or(0)
                    }
                    _ => {}
                }
            }
            if seconds > 0 {
                run.xp_h = run.xp * 3600 / seconds;
                run.copper_h = run.copper * 3600 / seconds;
            }
            run
        })
        .collect();
    runs.sort_by_key(|r| r.from);
    runs
}

/// The ms of every line that cuts a path in two: a session start, a teleport, a flight start or end.
fn cuts_of(lines: &[&Row]) -> Vec<i64> {
    lines
        .iter()
        .filter(|r| matches!(r.code.as_str(), "S" | "TE" | "T"))
        .map(|r| r.ms)
        .collect()
}

fn thin<T>(v: &mut Vec<T>, stride: usize) {
    let mut i = 0;
    v.retain(|_| {
        i += 1;
        (i - 1) % stride == 0
    });
}

fn track(st: &Store, ch: u32, map: u32, walk: &[Walk], lines: &[&Row]) -> Option<Track> {
    let cuts = cuts_of(lines);
    let mut t = Vec::new();
    let mut x = Vec::new();
    let mut y = Vec::new();
    let mut facing = Vec::new();
    let mut breaks = Vec::new();
    for (i, w) in walk.iter().enumerate().filter(|(_, w)| w.map == map) {
        if let Some(prev) = i.checked_sub(1).and_then(|p| walk.get(p))
            && !t.is_empty()
        {
            let cut = cuts
                .get(cuts.partition_point(|&c| c <= prev.ms))
                .is_some_and(|&c| c <= w.ms);
            if cut || prev.map != map {
                breaks.push(u32::try_from(t.len()).ok()?);
            }
        }
        t.push(w.ms);
        x.push(coord(w.x));
        y.push(coord(w.y));
        facing.push(w.facing);
    }
    if t.is_empty() {
        return None;
    }
    let marks = marks_of(map, walk, lines);
    let sessions = run_stats(st, ch, &t, lines);
    let levels = levels_of(lines, t[0]);
    if t.len() > MAX_POINTS {
        let stride = t.len().div_ceil(MAX_POINTS);
        thin(&mut t, stride);
        thin(&mut x, stride);
        thin(&mut y, stride);
        thin(&mut facing, stride);
        breaks = breaks
            .iter()
            .filter_map(|&b| u32::try_from((b as usize).div_ceil(stride)).ok())
            .collect();
        breaks.dedup();
        breaks.retain(|&b| b > 0 && (b as usize) < t.len());
    }
    let class_file = lines
        .iter()
        .find(|r| r.code == "S")
        .and_then(|r| r.fields.get(1).cloned())
        .unwrap_or_default();
    Some(Track {
        character: st.chars.get(ch as usize).cloned().unwrap_or_default(),
        class_file,
        t,
        x,
        y,
        facing,
        breaks,
        marks,
        sessions,
        levels,
    })
}

/// The tracks of `chars` (every character when empty) that have points on `map`.
pub fn collect(st: &Store, map: u32, chars: &[String]) -> Replay {
    let count = st.chars.len();
    let mut want = vec![chars.is_empty(); count];
    for name in chars {
        if let Some(slot) = st.char_index(name).and_then(|c| want.get_mut(c as usize)) {
            *slot = true;
        }
    }
    let mut walks: Vec<Vec<Walk>> = (0..count).map(|_| Vec::new()).collect();
    for r in &st.paths {
        if let Some(own) = want
            .get(r.ch as usize)
            .filter(|w| **w)
            .and(walks.get_mut(r.ch as usize))
            && let Some(w) = walk_of(r)
        {
            own.push(w);
        }
    }
    let mut lines: Vec<Vec<&Row>> = (0..count).map(|_| Vec::new()).collect();
    for r in &st.events {
        if matches!(
            r.code.as_str(),
            "S" | "TE" | "T" | "F" | "O" | "D" | "DL" | "L" | "K" | "X" | "M"
        ) && let Some(own) = want
            .get(r.ch as usize)
            .filter(|w| **w)
            .and(lines.get_mut(r.ch as usize))
        {
            own.push(r);
        }
    }
    let tracks = walks
        .iter()
        .zip(&lines)
        .enumerate()
        .filter_map(|(ch, (walk, lines))| track(st, u32::try_from(ch).ok()?, map, walk, lines))
        .collect();
    Replay { tracks }
}

/// Every point the characters recorded on `map`; `chars` empty means every character.
#[tauri::command]
pub async fn map_replay(app: AppHandle, map: u32, chars: Vec<String>) -> Replay {
    blocking(move || with_store(&app, |st| collect(st, map, &chars))).await
}
