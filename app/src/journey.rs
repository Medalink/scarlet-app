//! The Play Journey view's data: one character's whole trail as a few thousand points per map in order, and the
//! stops it pauses on (level-ups, deaths, boss kills, epic items, pins), each with the screenshot `shots` matched.

use crate::commands::{blocking, map_name, with_store};
use crate::digest::field;
use crate::digest_book::killer;
use crate::shots::{Moment, moments_in};
use crate::store::Store;
use scarlet::events::{Deaths, environmental_killer, name_key};
use serde::Serialize;
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

const SOFT_POINT_BUDGET: usize = 3_000;
const MAP_SPAN: i64 = 10_000;
const GAP_MS: i64 = 600_000;
const HERE_MS: i64 = 600_000;
const RECAP_MS: i64 = 3_000;
const SHOT_NEAR_MS: i64 = 15_000;
const EPIC: u8 = 4;
const FIRST_STEP: i64 = 10;
const MAX_STEP: i64 = 150;
const FLICKER_POINTS: usize = 3;

/// A run of path points on one map. `t`, `x` and `y` run in step; `x` and `y` are map coordinates times 10000.
#[derive(Serialize)]
pub struct Segment {
    map: u32,
    zone: String,
    t: Vec<i64>,
    x: Vec<u16>,
    y: Vec<u16>,
    /// The indexes (past the first) where the pen lifts: the character was away for ten minutes or more.
    breaks: Vec<u32>,
}

/// A moment the journey pauses on. `moment` is the screenshot code (`lv`, `de`, `bk`, `ep`, `pn`); `zone` is the
/// zone the character was in (null before any zone line); `map`, `x` and `y` are null when the moment has no place
/// of its own on a map the trail was on; `file` is null when no picture matched.
#[derive(Serialize)]
pub struct Stop {
    ms: i64,
    moment: &'static str,
    label: String,
    zone: Option<String>,
    map: Option<u32>,
    x: Option<u16>,
    y: Option<u16>,
    file: Option<String>,
}

#[derive(Serialize)]
pub struct Journey {
    segments: Vec<Segment>,
    stops: Vec<Stop>,
    /// The level the character had from each time on, from its session starts and level-ups.
    levels: Vec<(i64, u32)>,
}

struct Point {
    ms: i64,
    map: u32,
    x: u16,
    y: u16,
}

fn int(f: &[String], i: usize) -> Option<i64> {
    f.get(i)?.trim().parse().ok()
}

fn coord(v: i64) -> u16 {
    u16::try_from(v.clamp(0, MAP_SPAN)).unwrap_or(0)
}

fn points_of(st: &Store, ch: u32) -> Vec<Point> {
    st.paths
        .iter()
        .filter(|r| r.ch == ch)
        .filter_map(|r| {
            Some(Point {
                ms: r.ms,
                map: u32::try_from(int(&r.fields, 0)?).ok()?,
                x: coord(int(&r.fields, 1)?),
                y: coord(int(&r.fields, 2)?),
            })
        })
        .collect()
}

fn visits(points: &[Point]) -> Vec<(usize, usize)> {
    let mut runs: Vec<(usize, usize)> = Vec::new();
    for (i, p) in points.iter().enumerate() {
        match runs.last_mut() {
            Some((s, e)) if points[*s].map == p.map => *e = i + 1,
            _ => runs.push((i, i + 1)),
        }
    }
    runs
}

fn without_flicker(points: &[Point]) -> Vec<&Point> {
    let runs = visits(points);
    let mut kept: Vec<(usize, usize)> = Vec::new();
    for (k, &(s, e)) in runs.iter().enumerate() {
        let sandwiched = kept
            .last()
            .zip(runs.get(k + 1))
            .is_some_and(|(&(before, _), &(after, _))| points[before].map == points[after].map);
        if e - s > FLICKER_POINTS || !sandwiched {
            kept.push((s, e));
        }
    }
    kept.into_iter().flat_map(|(s, e)| &points[s..e]).collect()
}

fn segments_of(st: &Store, points: &[Point]) -> Vec<Segment> {
    let mut out: Vec<Segment> = Vec::new();
    let mut prev_ms = 0;
    for p in without_flicker(points) {
        if out.last().is_none_or(|s| s.map != p.map) {
            out.push(Segment {
                map: p.map,
                zone: map_name(st, p.map),
                t: Vec::new(),
                x: Vec::new(),
                y: Vec::new(),
                breaks: Vec::new(),
            });
        } else if p.ms - prev_ms > GAP_MS
            && let Some(s) = out.last_mut()
        {
            s.breaks.push(u32::try_from(s.t.len()).unwrap_or(u32::MAX));
        }
        prev_ms = p.ms;
        if let Some(s) = out.last_mut() {
            s.t.push(p.ms);
            s.x.push(p.x);
            s.y.push(p.y);
        }
    }
    out
}

fn thinned(s: &Segment, step: i64) -> Segment {
    let opens: HashSet<usize> = s.breaks.iter().map(|&b| b as usize).collect();
    let mut keep: Vec<usize> = Vec::new();
    let mut breaks = Vec::new();
    for i in 0..s.t.len() {
        let starts = i == 0 || opens.contains(&i);
        let ends = i + 1 == s.t.len() || opens.contains(&(i + 1));
        let far = keep.last().is_none_or(|&k| {
            let dx = i64::from(s.x[i]) - i64::from(s.x[k]);
            let dy = i64::from(s.y[i]) - i64::from(s.y[k]);
            dx * dx + dy * dy >= step * step
        });
        if starts || ends || far {
            if starts && i > 0 {
                breaks.push(u32::try_from(keep.len()).unwrap_or(u32::MAX));
            }
            keep.push(i);
        }
    }
    Segment {
        map: s.map,
        zone: s.zone.clone(),
        t: keep.iter().map(|&i| s.t[i]).collect(),
        x: keep.iter().map(|&i| s.x[i]).collect(),
        y: keep.iter().map(|&i| s.y[i]).collect(),
        breaks,
    }
}

fn walked(s: &Segment) -> i64 {
    let opens: HashSet<usize> = s.breaks.iter().map(|&b| b as usize).collect();
    (1..s.t.len())
        .filter(|i| !opens.contains(i))
        .map(|i| {
            let dx = f64::from(s.x[i]) - f64::from(s.x[i - 1]);
            let dy = f64::from(s.y[i]) - f64::from(s.y[i - 1]);
            dx.hypot(dy) as i64
        })
        .sum()
}

fn decimate(segments: Vec<Segment>) -> Vec<Segment> {
    let forced: usize = segments.iter().map(|s| 2 + 2 * s.breaks.len()).sum();
    let room = i64::try_from(SOFT_POINT_BUDGET.saturating_sub(forced).max(1)).unwrap_or(1);
    let length: i64 = segments.iter().map(walked).sum();
    let step = (length / room).clamp(FIRST_STEP, MAX_STEP);
    segments.iter().map(|s| thinned(s, step)).collect()
}

struct Walker<'a> {
    points: &'a [Point],
    seen: usize,
    floor: i64,
}

impl Walker<'_> {
    fn at(&mut self, ms: i64, map: Option<u32>) -> Option<&Point> {
        while self.points.get(self.seen).is_some_and(|p| p.ms <= ms) {
            self.seen += 1;
        }
        let behind = self.points.get(..self.seen)?;
        let newest = behind.last()?;
        let near = behind.get(behind.len().saturating_sub(FLICKER_POINTS + 1)..)?;
        let found = match map {
            Some(m) => near.iter().rev().find(|p| p.map == m),
            None => Some(newest),
        };
        found.filter(|p| p.ms >= self.floor && ms - p.ms <= HERE_MS)
    }
}

fn blow_caption(st: &Store, f: &[String]) -> Option<String> {
    if let Some(world) = environmental_killer(f) {
        let said = match world {
            "Fall" => "Fell",
            "Drowning" => "Drowned",
            "Fatigue" => "Died of fatigue",
            "Fire" => "Burned to death",
            "Lava" => "Died in lava",
            "Slime" => "Died in slime",
            _ => "Died to the environment",
        };
        return Some(said.to_string());
    }
    if field(f, 10) == "p" {
        return Some("Killed by a player".to_string());
    }
    killer(st, f).map(|k| format!("Killed by {}", k.name))
}

fn item_name(st: &Store, id: i64) -> String {
    st.names
        .get(&name_key('i', &id.to_string()))
        .cloned()
        .unwrap_or_else(|| format!("Item {id}"))
}

struct Cursor {
    map: Option<u32>,
    zone: Option<String>,
    stops: Vec<Stop>,
    levels: Vec<(i64, u32)>,
    quality: HashMap<i64, u8>,
    unsure: Vec<(i64, Stop)>,
    deaths: Deaths,
    last_death: Option<usize>,
    place_open: bool,
}

impl Cursor {
    fn stop(&self, walker: &mut Walker, ms: i64, moment: &'static str, label: String) -> Stop {
        let at = walker.at(ms, self.map);
        Stop {
            ms,
            moment,
            label,
            zone: self.zone.clone(),
            map: at.map(|p| p.map),
            x: at.map(|p| p.x),
            y: at.map(|p| p.y),
            file: None,
        }
    }

    fn level(&mut self, ms: i64, level: Option<i64>) {
        if let Some(l) = level.and_then(|l| u32::try_from(l).ok())
            && self.levels.last().is_none_or(|last| last.1 != l)
        {
            self.levels.push((ms, l));
        }
    }

    fn death_of(&mut self, ms: i64) -> Option<&mut Stop> {
        let i = self.last_death?;
        let stop = self.stops.get_mut(i)?;
        (ms - stop.ms <= RECAP_MS).then_some(stop)
    }
}

fn events(st: &Store, ch: u32, points: &[Point]) -> Cursor {
    let mut cur = Cursor {
        map: None,
        zone: None,
        stops: Vec::new(),
        levels: Vec::new(),
        quality: HashMap::new(),
        unsure: Vec::new(),
        deaths: Deaths::default(),
        last_death: None,
        place_open: false,
    };
    let mut walker = Walker {
        points,
        seen: 0,
        floor: i64::MIN,
    };
    for r in st.events.iter().filter(|r| r.ch == ch) {
        match r.code.as_str() {
            "S" => {
                walker.floor = r.ms;
                cur.map = None;
                cur.zone = None;
                cur.level(r.ms, int(&r.fields, 3));
            }
            "Z" => {
                cur.map = int(&r.fields, 0).and_then(|m| u32::try_from(m).ok());
                cur.zone = Some(field(&r.fields, 4).to_string()).filter(|z| !z.is_empty());
            }
            "L" => {
                cur.level(r.ms, int(&r.fields, 0));
                let label = int(&r.fields, 0).map_or("Level up".into(), |l| format!("Level {l}"));
                let stop = cur.stop(&mut walker, r.ms, "lv", label);
                cur.stops.push(stop);
            }
            "B" => {
                let label = field(&r.fields, 1);
                let label = if label.is_empty() { "Boss" } else { label };
                let stop = cur.stop(&mut walker, r.ms, "bk", label.to_string());
                cur.stops.push(stop);
            }
            "D" => {
                if cur.deaths.died(r.ms) {
                    cur.last_death = Some(cur.stops.len());
                    cur.place_open = true;
                    let stop = cur.stop(&mut walker, r.ms, "de", "Died".into());
                    cur.stops.push(stop);
                }
            }
            "DL" if std::mem::take(&mut cur.place_open) => {
                if let (Some(map), Some(x), Some(y)) = (
                    int(&r.fields, 0).and_then(|m| u32::try_from(m).ok()),
                    int(&r.fields, 1),
                    int(&r.fields, 2),
                ) && let Some(s) = cur.death_of(r.ms)
                {
                    s.map = Some(map);
                    s.x = Some(coord(x));
                    s.y = Some(coord(y));
                    s.zone = Some(map_name(st, map));
                }
            }
            "DR" if field(&r.fields, 4) == "1" => {
                if cur.deaths.killing_blow(r.ms)
                    && let (Some(said), Some(s)) = (blow_caption(st, &r.fields), cur.death_of(r.ms))
                {
                    s.label = said;
                }
            }
            "IQ" => {
                if let (Some(id), Some(q)) = (int(&r.fields, 0), int(&r.fields, 1)) {
                    cur.quality.insert(id, u8::try_from(q).unwrap_or(0));
                }
            }
            "O" => {
                let Some(id) = int(&r.fields, 0) else {
                    continue;
                };
                match cur.quality.get(&id) {
                    Some(&q) if q >= EPIC => {
                        let stop = cur.stop(&mut walker, r.ms, "ep", item_name(st, id));
                        cur.stops.push(stop);
                    }
                    Some(_) => {}
                    None => {
                        let held = cur.stop(&mut walker, r.ms, "ep", String::new());
                        cur.unsure.push((id, held));
                    }
                }
            }
            _ => {}
        }
    }
    cur
}

fn claim(stops: &mut [Stop], shots: &[Moment]) {
    let mut pairs: Vec<(i64, usize, usize)> = Vec::new();
    for (i, s) in stops.iter().enumerate().filter(|(_, s)| s.moment != "pn") {
        for (j, m) in shots.iter().enumerate() {
            let gap = (m.ms - s.ms).abs();
            if m.kind == "shot" && m.file.is_some() && m.moment == s.moment && gap <= SHOT_NEAR_MS {
                pairs.push((gap, i, j));
            }
        }
    }
    pairs.sort_unstable();
    let mut taken = vec![false; shots.len()];
    for (_, i, j) in pairs {
        if let (Some(s), Some(m), Some(t)) = (stops.get_mut(i), shots.get(j), taken.get_mut(j))
            && s.file.is_none()
            && !*t
        {
            s.file.clone_from(&m.file);
            *t = true;
        }
    }
}

fn pins<'a>(st: &'a Store, shots: &'a [Moment]) -> impl Iterator<Item = Stop> + 'a {
    shots.iter().filter(|m| m.kind == "pin").map(|m| Stop {
        ms: m.ms,
        moment: "pn",
        label: m.note.clone().unwrap_or_else(|| "Pinned moment".into()),
        zone: m.map.map(|id| map_name(st, id)),
        map: m.map,
        x: m.x.map(coord),
        y: m.y.map(coord),
        file: m.file.clone(),
    })
}

fn build(app: &AppHandle, st: &Store, character: &str) -> Option<Journey> {
    let ch = st.char_index(character)?;
    let points = points_of(st, ch);
    if points.is_empty() {
        return None;
    }
    let mut cur = events(st, ch, &points);
    for (id, mut held) in std::mem::take(&mut cur.unsure) {
        if cur.quality.get(&id).is_some_and(|&q| q >= EPIC) {
            held.label = item_name(st, id);
            cur.stops.push(held);
        }
    }
    let shots = moments_in(app, st, character);
    cur.stops.extend(pins(st, &shots));
    cur.stops.sort_by_key(|s| s.ms);
    claim(&mut cur.stops, &shots);
    if cur.levels.is_empty() {
        cur.levels.push((points.first().map_or(0, |p| p.ms), 1));
    }
    Some(Journey {
        segments: decimate(segments_of(st, &points)),
        stops: cur.stops,
        levels: cur.levels,
    })
}

/// One character's journey: its path points in order as segments per map, decimated to about three thousand, and
/// the stops with the screenshot each one matched; null when the character recorded no path.
#[tauri::command]
pub async fn journey(app: AppHandle, character: String) -> Option<Journey> {
    blocking(move || with_store(&app, |st| build(&app, st, &character))).await
}
