//! The Next hour view: for the selected character's level and a chosen goal, the zones, dungeons and gathering loops
//! the player's own recordings show pay best, each with its best recorded stretch drawn on the map.
//!
//! Every character's lines are read once into time buckets inside stints (an unbroken stay in one zone at one level).
//! Evidence is the whole store, limited to the character's level band.

use crate::commands::{blocking, map_name, with_store};
use crate::prices::{self, Local, Site};
use crate::store::{Row, Store};
use scarlet::dungeons::{self, Dungeon};
use scarlet::overview::Ev;
use serde::Serialize;
use std::collections::{BTreeSet, HashMap};
use std::sync::Arc;
use tauri::AppHandle;

const AFK_MS: i64 = 300_000;
const LOOP_GAP_MS: i64 = 300_000;
const LEVEL_XP_MS: i64 = 2_000;
const BUCKET_MS: i64 = 30_000;
const BAND: i64 = 2;
const WIDE_BAND: i64 = 5;
const BAND_MIN_MS: i64 = 7_200_000;
const MIN_MS: i64 = 600_000;
const SAFE_MIN_MS: i64 = 1_800_000;
const BEST_MIN_MS: i64 = 600_000;
const MS_HOUR: f64 = 3_600_000.0;
const TOP: usize = 8;
const BEST_TOP: usize = 3;
const PATH_POINTS: usize = 400;
const PLACES_TOP: usize = 3;
const SHEET: f64 = 1000.0;
const MAP_ASPECT: f64 = 1.5;
const SQUARE_MAPS: [u32; 2] = [1463, 1464];
const MIN_SPAN_SHARE: f64 = 0.12;
const MIN_SHEET_ASPECT: f64 = 0.4;
const MAX_SHEET_ASPECT: f64 = 2.5;

#[derive(Clone, Copy)]
struct Rates {
    xp: f64,
    gold: f64,
    deaths: f64,
}

#[derive(Default)]
struct Part {
    ms: i64,
    xp: i64,
    gold: i64,
    deaths: i64,
}

impl Part {
    fn shift(&mut self, other: &Part, sign: i64) {
        self.ms += sign * other.ms;
        self.xp += sign * other.xp;
        self.gold += sign * other.gold;
        self.deaths += sign * other.deaths;
    }

    fn rates(&self) -> Rates {
        let hours = self.ms as f64 / MS_HOUR;
        Rates {
            xp: self.xp as f64 / hours,
            gold: self.gold as f64 / hours,
            deaths: self.deaths as f64 / hours,
        }
    }
}

struct Goal {
    id: &'static str,
    label: &'static str,
    ranks: bool,
    gathering: bool,
    min_ms: i64,
    key: fn(&Rates) -> (f64, f64),
    headline: fn(&Rates) -> f64,
}

const GOALS: [Goal; 4] = [
    Goal {
        id: "xp",
        label: "Fastest XP",
        ranks: true,
        gathering: false,
        min_ms: MIN_MS,
        key: |r| (r.xp, 0.0),
        headline: |r| r.xp,
    },
    Goal {
        id: "safe",
        label: "Safest XP",
        ranks: true,
        gathering: false,
        min_ms: SAFE_MIN_MS,
        key: |r| (-r.deaths, r.xp),
        headline: |r| r.deaths,
    },
    Goal {
        id: "gold",
        label: "Best gold an hour",
        ranks: true,
        gathering: true,
        min_ms: MIN_MS,
        key: |r| (r.gold, 0.0),
        headline: |r| r.gold,
    },
    Goal {
        id: "feats",
        label: "Closest feats",
        ranks: false,
        gathering: false,
        min_ms: MIN_MS,
        key: |_| (0.0, 0.0),
        headline: |_| 0.0,
    },
];

fn goal_of(id: &str) -> &'static Goal {
    GOALS.iter().find(|g| g.id == id).unwrap_or(&GOALS[0])
}

struct Bucket {
    start: i64,
    end: i64,
    active_ms: i64,
    xp: i64,
    gold: i64,
    gather: i64,
    gathers: u32,
    looping: bool,
    deaths: u32,
    stint: usize,
}

struct Stint {
    map: u32,
    level: i64,
    instance: Option<i64>,
    first: usize,
    count: usize,
    loops: bool,
}

#[derive(Default)]
struct Walk {
    buckets: Vec<Bucket>,
    stints: Vec<Stint>,
    loots: Vec<i64>,
    kills: HashMap<u32, u32>,
    quests: HashMap<u32, u32>,
    level: i64,
}

fn int(fields: &[String], at: usize) -> Option<i64> {
    fields.get(at)?.trim().parse().ok()
}

struct Walker<'a> {
    site: &'a Site,
    local: &'a Local,
    walk: Walk,
    map: u32,
    instance: Option<i64>,
    in_session: bool,
    taxi: bool,
    last: Option<i64>,
    open: bool,
    levelled: Option<(i64, usize)>,
}

impl Walker<'_> {
    fn active(&self) -> bool {
        self.in_session && !self.taxi && self.map != 0
    }

    fn tick(&mut self, ms: i64) {
        let gap = self.last.map_or(0, |last| ms - last);
        self.last = Some(ms);
        if gap > AFK_MS || !self.active() {
            self.open = false;
        }
        if !self.active() {
            return;
        }
        if !self.open {
            self.begin(ms);
            return;
        }
        let stint = self.walk.stints.len() - 1;
        let Some(bucket) = self.walk.buckets.last_mut() else {
            return;
        };
        bucket.active_ms += gap;
        bucket.end = ms;
        if ms - bucket.start >= BUCKET_MS {
            self.walk.buckets.push(Bucket::at(ms, stint));
            self.walk.stints[stint].count += 1;
        }
    }

    fn begin(&mut self, ms: i64) {
        let stint = self.walk.stints.len();
        self.walk.stints.push(Stint {
            map: self.map,
            level: self.walk.level,
            instance: self.instance,
            first: self.walk.buckets.len(),
            count: 1,
            loops: false,
        });
        self.walk.buckets.push(Bucket::at(ms, stint));
        self.open = true;
    }

    fn gain(&mut self, apply: impl FnOnce(&mut Bucket)) {
        if self.open
            && let Some(bucket) = self.walk.buckets.last_mut()
        {
            apply(bucket);
        }
    }

    fn line(&mut self, ms: i64, code: &str, f: &[String]) {
        self.tick(ms);
        match code {
            "S" => {
                if let Some(level) = int(f, 3) {
                    self.walk.level = level;
                }
                self.in_session = true;
                self.taxi = false;
                self.map = 0;
                self.instance = None;
                self.open = false;
                self.levelled = None;
            }
            "ES" => {
                self.in_session = false;
                self.open = false;
            }
            "Z" => {
                let map = int(f, 0).and_then(|m| u32::try_from(m).ok()).unwrap_or(0);
                let instanced = matches!(f.get(2).map(String::as_str), Some("party" | "raid"));
                let instance = if instanced { int(f, 1) } else { None };
                if (map, instance) != (self.map, self.instance) {
                    self.open = false;
                }
                self.map = map;
                self.instance = instance;
            }
            "L" => {
                if let Some(level) = int(f, 0) {
                    self.walk.level = level;
                }
                self.levelled = self.open.then(|| (ms, self.walk.buckets.len() - 1));
                self.open = false;
            }
            "T" => {
                self.taxi = f.first().is_some_and(|s| s == "1");
                self.open = false;
            }
            "X" => {
                let xp = int(f, 0).unwrap_or(0);
                match self.levelled {
                    Some((at, bucket)) if ms - at <= LEVEL_XP_MS => {
                        self.walk.buckets[bucket].xp += xp
                    }
                    _ => self.gain(|b| b.xp += xp),
                }
            }
            "M" => {
                let copper = int(f, 0).unwrap_or(0) - int(f, 1).unwrap_or(0);
                self.gain(|b| b.gold += copper);
            }
            "O" => {
                let worth = int(f, 0)
                    .and_then(|item| prices::value_of(item, self.site, self.local))
                    .map_or(0, |v| v.copper * int(f, 1).unwrap_or(1));
                self.gain(|b| b.gold += worth);
            }
            "D" => self.gain(|b| b.deaths += 1),
            "K" if matches!(f.get(1).map(String::as_str), Some("1" | "2")) => {
                *self.walk.kills.entry(self.map).or_default() += 1;
            }
            "Q" if f.first().is_some_and(|s| s == "2") => {
                *self.walk.quests.entry(self.map).or_default() += 1;
            }
            "LO" => self.walk.loots.push(ms),
            _ => {}
        }
    }
}

impl Bucket {
    fn at(ms: i64, stint: usize) -> Bucket {
        Bucket {
            start: ms,
            end: ms,
            active_ms: 0,
            xp: 0,
            gold: 0,
            gather: 0,
            gathers: 0,
            looping: false,
            deaths: 0,
            stint,
        }
    }

    fn part(&self, gathering: bool) -> Part {
        match (gathering, self.looping) {
            (false, _) => Part {
                ms: self.active_ms,
                xp: self.xp,
                gold: self.gold,
                deaths: i64::from(self.deaths),
            },
            (true, true) => Part {
                ms: self.active_ms,
                xp: 0,
                gold: self.gather,
                deaths: 0,
            },
            (true, false) => Part::default(),
        }
    }
}

fn walk_char(site: &Site, local: &Local, events: &[&Row], paths: &[&Row]) -> Walk {
    let mut walker = Walker {
        site,
        local,
        walk: Walk::default(),
        map: 0,
        instance: None,
        in_session: false,
        taxi: false,
        last: None,
        open: false,
        levelled: None,
    };
    let (mut e, mut p) = (0, 0);
    while e < events.len() || p < paths.len() {
        let take_path = match (events.get(e), paths.get(p)) {
            (Some(ev), Some(pt)) => pt.ms <= ev.ms,
            (None, Some(_)) => true,
            _ => false,
        };
        if take_path {
            walker.tick(paths[p].ms);
            p += 1;
        } else {
            let row = events[e];
            walker.line(row.ms, &row.code, &row.fields);
            e += 1;
        }
    }
    walker.walk
}

fn bucket_at(walk: &Walk, ms: i64) -> Option<usize> {
    let at = walk
        .buckets
        .partition_point(|b| b.start <= ms)
        .checked_sub(1)?;
    let stint = &walk.stints[walk.buckets[at].stint];
    let end = walk.buckets[stint.first + stint.count - 1].end;
    (ms <= end).then_some(at)
}

fn attach_gathers(st: &Store, ch: u32, site: &Site, local: &Local, walk: &mut Walk) {
    let decoded = st.professions(ch);
    for g in &decoded.gathers {
        if let Some(at) = bucket_at(walk, g.at) {
            walk.buckets[at].gathers += 1;
        }
    }
    for item in &decoded.items {
        let worth =
            prices::value_of(item.item_id, site, local).map_or(0, |v| v.copper * item.quantity);
        if let Some(at) = bucket_at(walk, item.at) {
            walk.buckets[at].gather += worth;
        }
    }
    mark_loops(walk);
}

fn mark_loops(walk: &mut Walk) {
    for stint in &mut walk.stints {
        let range = stint.first..stint.first + stint.count;
        let mut prev: Option<usize> = None;
        for i in range {
            if walk.buckets[i].gathers == 0 && walk.buckets[i].gather == 0 {
                continue;
            }
            let from = match prev {
                Some(p) if walk.buckets[i].start - walk.buckets[p].end <= LOOP_GAP_MS => p,
                _ => i,
            };
            for b in &mut walk.buckets[from..=i] {
                b.looping = true;
            }
            prev = Some(i);
        }
        stint.loops = prev.is_some();
    }
}

#[derive(Default)]
struct Totals {
    sum: Part,
    chars: BTreeSet<u32>,
}

impl Totals {
    fn add(&mut self, ch: u32, part: &Part) {
        self.sum.shift(part, 1);
        self.chars.insert(ch);
    }
}

#[derive(Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Kind {
    Zone,
    Dungeon,
    Gathering,
}

#[derive(Clone, Copy)]
enum Source {
    Zone(u32),
    Gathering(u32),
    Dungeon(i64),
}

struct Candidate {
    kind: Kind,
    name: String,
    map_id: Option<u32>,
    source: Source,
    totals: Totals,
}

pub(crate) struct Evidence {
    walks: Vec<Walk>,
    dungeons: Vec<Vec<Dungeon>>,
}

pub(crate) type Held = Option<(Arc<Site>, Arc<Evidence>)>;

impl Evidence {
    fn new(st: &Store, site: &Site) -> Evidence {
        let local = st.local_prices();
        let mut events: Vec<Vec<&Row>> = vec![Vec::new(); st.chars.len()];
        let mut paths: Vec<Vec<&Row>> = vec![Vec::new(); st.chars.len()];
        for r in &st.events {
            events[r.ch as usize].push(r);
        }
        for r in &st.paths {
            paths[r.ch as usize].push(r);
        }
        let none = HashMap::new();
        let mut walks = Vec::with_capacity(st.chars.len());
        let mut dungeon_books = Vec::with_capacity(st.chars.len());
        for (i, name) in st.chars.iter().enumerate() {
            let mut walk = walk_char(site, local, &events[i], &paths[i]);
            attach_gathers(st, i as u32, site, local, &mut walk);
            let book = dungeons::build(
                name,
                events[i]
                    .iter()
                    .map(|r| -> Ev<'_> { (r.ms, r.code.as_str(), r.fields.as_slice()) }),
                &st.names,
                &none,
            );
            dungeon_books.push(book.dungeons);
            walks.push(walk);
        }
        Evidence {
            walks,
            dungeons: dungeon_books,
        }
    }

    fn of(st: &Store) -> Arc<Evidence> {
        let site = prices::site();
        let mut held = st.planner();
        if let Some((built_on, evidence)) = held.as_ref()
            && Arc::ptr_eq(built_on, &site)
        {
            return evidence.clone();
        }
        let evidence = Arc::new(Evidence::new(st, &site));
        *held = Some((site, evidence.clone()));
        evidence
    }
}

fn in_band(level: i64, band: (i64, i64)) -> bool {
    level >= band.0 && level <= band.1
}

fn band_ms(walks: &[Walk], band: (i64, i64)) -> i64 {
    walks
        .iter()
        .flat_map(|w| {
            w.buckets
                .iter()
                .filter(|b| in_band(w.stints[b.stint].level, band))
        })
        .map(|b| b.active_ms)
        .sum()
}

fn zones_and_gathering(
    st: &Store,
    ev: &Evidence,
    band: (i64, i64),
    goal: &Goal,
    found: &mut Vec<Candidate>,
) {
    let mut zones: HashMap<u32, Totals> = HashMap::new();
    let mut gathering: HashMap<u32, Totals> = HashMap::new();
    for (ch, walk) in ev.walks.iter().enumerate() {
        let ch = ch as u32;
        for b in &walk.buckets {
            let stint = &walk.stints[b.stint];
            if stint.instance.is_some() || !in_band(stint.level, band) {
                continue;
            }
            zones.entry(stint.map).or_default().add(ch, &b.part(false));
            if goal.gathering && b.looping {
                gathering
                    .entry(stint.map)
                    .or_default()
                    .add(ch, &b.part(true));
            }
        }
    }
    for (map, totals) in zones {
        found.push(Candidate {
            kind: Kind::Zone,
            name: map_name(st, map),
            map_id: Some(map),
            source: Source::Zone(map),
            totals,
        });
    }
    for (map, totals) in gathering {
        found.push(Candidate {
            kind: Kind::Gathering,
            name: map_name(st, map),
            map_id: Some(map),
            source: Source::Gathering(map),
            totals,
        });
    }
}

fn window_sums(walk: &Walk, from_ms: i64, to_ms: i64) -> (i64, i64) {
    let first = walk.buckets.partition_point(|b| b.start < from_ms);
    walk.buckets[first..]
        .iter()
        .take_while(|b| b.start < to_ms)
        .fold((0, 0), |(xp, gold), b| (xp + b.xp, gold + b.gold))
}

fn instance_map(walks: &[Walk], instance: i64) -> Option<u32> {
    let mut seen: HashMap<u32, i64> = HashMap::new();
    for walk in walks {
        for b in &walk.buckets {
            let stint = &walk.stints[b.stint];
            if stint.instance == Some(instance) {
                *seen.entry(stint.map).or_default() += b.active_ms;
            }
        }
    }
    seen.into_iter()
        .max_by_key(|&(map, ms)| (ms, std::cmp::Reverse(map)))
        .map(|(map, _)| map)
}

fn dungeon_candidates(ev: &Evidence, band: (i64, i64), found: &mut Vec<Candidate>) {
    let mut seen: HashMap<i64, Candidate> = HashMap::new();
    for (ch, dungeons) in ev.dungeons.iter().enumerate() {
        for d in dungeons {
            for run in d.runs.iter().filter(|r| in_band(r.level, band)) {
                let (xp, gold) = window_sums(&ev.walks[ch], run.start * 1000, run.end * 1000);
                let entry = seen.entry(d.instance).or_insert_with(|| Candidate {
                    kind: Kind::Dungeon,
                    name: d.name.clone(),
                    map_id: instance_map(&ev.walks, d.instance),
                    source: Source::Dungeon(d.instance),
                    totals: Totals::default(),
                });
                entry.totals.add(
                    ch as u32,
                    &Part {
                        ms: run.secs * 1000,
                        xp,
                        gold,
                        deaths: run.deaths,
                    },
                );
            }
        }
    }
    found.extend(seen.into_values());
}

#[derive(Serialize)]
struct Sheet {
    map: u32,
    frame: [f64; 4],
    aspect: f64,
    points: Vec<i64>,
}

fn sheet_of(map: u32, path: &[(f32, f32)]) -> Option<Sheet> {
    let aspect = if SQUARE_MAPS.contains(&map) {
        1.0
    } else {
        MAP_ASPECT
    };
    if path.len() < 2 {
        return None;
    }
    let all: Vec<(f64, f64)> = path
        .iter()
        .map(|&(x, y)| (f64::from(x) * aspect, f64::from(y)))
        .collect();
    let extent = |pick: fn(&(f64, f64)) -> f64| {
        let lo = all.iter().map(pick).fold(f64::MAX, f64::min);
        let hi = all.iter().map(pick).fold(f64::MIN, f64::max);
        (lo, hi, (hi - lo).max(1.0))
    };
    let (mut left, _, mut w) = extent(|p| p.0);
    let (_, mut top, mut h) = extent(|p| p.1);
    let min_span = 100.0 * aspect * MIN_SPAN_SHARE;
    let longest = w.max(h);
    if longest < min_span {
        let grow = min_span / longest;
        left -= (w * grow - w) / 2.0;
        top += (h * grow - h) / 2.0;
        w *= grow;
        h *= grow;
    }
    if w > h * MAX_SHEET_ASPECT {
        let grown = w / MAX_SHEET_ASPECT;
        top += (grown - h) / 2.0;
        h = grown;
    } else if w < h * MIN_SHEET_ASPECT {
        let grown = h * MIN_SHEET_ASPECT;
        left -= (grown - w) / 2.0;
        w = grown;
    }
    let scale = SHEET / w.max(h);
    let points = all
        .iter()
        .flat_map(|(x, y)| {
            [
                ((x - left) * scale).round() as i64,
                ((top - y) * scale).round() as i64,
            ]
        })
        .collect();
    Some(Sheet {
        map,
        frame: [
            left / aspect / 100.0,
            (top - h) / 100.0,
            (left + w) / aspect / 100.0,
            top / 100.0,
        ],
        aspect: w / h,
        points,
    })
}

#[derive(Serialize)]
struct BestRun {
    character: String,
    start_ms: i64,
    end_ms: i64,
    rate: f64,
    path: Vec<(f32, f32)>,
    loot: Vec<(f32, f32)>,
    sheet: Sheet,
}

struct Stretch {
    ch: u32,
    start_ms: i64,
    end_ms: i64,
    rates: Rates,
}

fn better(goal: &Goal, new: &Rates, old: Option<&Stretch>) -> bool {
    old.is_none_or(|o| (goal.key)(new) > (goal.key)(&o.rates))
}

fn best_window(
    ev: &Evidence,
    band: (i64, i64),
    goal: &Goal,
    pick: impl Fn(&Stint) -> bool,
    gathering: bool,
) -> Option<Stretch> {
    let mut best: Option<Stretch> = None;
    for (ch, walk) in ev.walks.iter().enumerate() {
        for stint in walk
            .stints
            .iter()
            .filter(|s| in_band(s.level, band) && pick(s))
        {
            let buckets = &walk.buckets[stint.first..stint.first + stint.count];
            let mut window = Part::default();
            let mut j = 0;
            for first in buckets {
                while j < buckets.len() && window.ms < BEST_MIN_MS {
                    window.shift(&buckets[j].part(gathering), 1);
                    j += 1;
                }
                if window.ms < BEST_MIN_MS {
                    break;
                }
                let leaving = first.part(gathering);
                if !(gathering && leaving.ms == 0) {
                    let rates = window.rates();
                    if better(goal, &rates, best.as_ref()) {
                        best = Some(Stretch {
                            ch: ch as u32,
                            start_ms: first.start,
                            end_ms: buckets[j - 1].end,
                            rates,
                        });
                    }
                }
                window.shift(&leaving, -1);
            }
        }
    }
    best
}

fn best_run_of(ev: &Evidence, band: (i64, i64), goal: &Goal, source: Source) -> Option<Stretch> {
    match source {
        Source::Zone(map) => best_window(
            ev,
            band,
            goal,
            |s| s.map == map && s.instance.is_none(),
            false,
        ),
        Source::Gathering(map) => best_window(
            ev,
            band,
            goal,
            |s| s.map == map && s.instance.is_none() && s.loops,
            true,
        ),
        Source::Dungeon(instance) => {
            let mut best: Option<Stretch> = None;
            for (ch, dungeons) in ev.dungeons.iter().enumerate() {
                for run in dungeons
                    .iter()
                    .filter(|d| d.instance == instance)
                    .flat_map(|d| &d.runs)
                    .filter(|r| in_band(r.level, band) && r.secs * 1000 >= BEST_MIN_MS)
                {
                    let (xp, gold) = window_sums(&ev.walks[ch], run.start * 1000, run.end * 1000);
                    let hours = run.secs as f64 / 3600.0;
                    let rates = Rates {
                        xp: xp as f64 / hours,
                        gold: gold as f64 / hours,
                        deaths: run.deaths as f64 / hours,
                    };
                    if better(goal, &rates, best.as_ref()) {
                        best = Some(Stretch {
                            ch: ch as u32,
                            start_ms: run.start * 1000,
                            end_ms: run.end * 1000,
                            rates,
                        });
                    }
                }
            }
            best
        }
    }
}

type Points = Vec<(f32, f32)>;

fn route_of(st: &Store, walk: &Walk, stretch: &Stretch, map: u32) -> Option<(Points, Points)> {
    let from = st.paths.partition_point(|r| r.ms < stretch.start_ms);
    let timed: Vec<(i64, (f32, f32))> = st.paths[from..]
        .iter()
        .take_while(|r| r.ms <= stretch.end_ms)
        .filter(|r| r.ch == stretch.ch && int(&r.fields, 0) == Some(i64::from(map)))
        .filter_map(|r| {
            let x = int(&r.fields, 1)? as f32 / 100.0;
            let y = int(&r.fields, 2)? as f32 / 100.0;
            Some((r.ms, (x, y)))
        })
        .collect();
    let stride = timed.len().div_ceil(PATH_POINTS).max(1);
    let mut kept: Vec<(i64, (f32, f32))> = timed.iter().step_by(stride).copied().collect();
    if let Some(last) = timed.last()
        && kept.last() != Some(last)
    {
        kept.push(*last);
    }
    if kept.len() < 2 {
        return None;
    }
    let lo = walk.loots.partition_point(|&ms| ms < stretch.start_ms);
    let mut loot: Vec<(f32, f32)> = Vec::new();
    for &ms in walk.loots[lo..]
        .iter()
        .take_while(|&&ms| ms <= stretch.end_ms)
    {
        let after = kept.partition_point(|(t, _)| *t < ms);
        let near = [after.checked_sub(1), Some(after)]
            .into_iter()
            .flatten()
            .filter_map(|i| kept.get(i))
            .min_by_key(|(t, _)| (t - ms).abs());
        if let Some((_, point)) = near
            && loot.last() != Some(point)
        {
            loot.push(*point);
        }
    }
    Some((kept.into_iter().map(|(_, p)| p).collect(), loot))
}

fn best_run(
    st: &Store,
    ev: &Evidence,
    band: (i64, i64),
    goal: &Goal,
    c: &Candidate,
) -> Option<BestRun> {
    let map = c.map_id?;
    let stretch = best_run_of(ev, band, goal, c.source)?;
    let (path, loot) = route_of(st, &ev.walks[stretch.ch as usize], &stretch, map)?;
    let sheet = sheet_of(map, &path)?;
    Some(BestRun {
        character: st.chars[stretch.ch as usize].clone(),
        start_ms: stretch.start_ms,
        end_ms: stretch.end_ms,
        rate: round2((goal.headline)(&stretch.rates)),
        path,
        loot,
        sheet,
    })
}

#[derive(Serialize)]
struct Pick {
    kind: Kind,
    name: String,
    map_id: Option<u32>,
    hours: f64,
    characters: usize,
    xp_per_hour: Option<i64>,
    gold_per_hour: i64,
    deaths_per_hour: Option<f64>,
    best: Option<BestRun>,
}

#[derive(Serialize)]
struct GoalInfo {
    id: &'static str,
    label: &'static str,
    min_minutes: i64,
}

#[derive(Serialize)]
struct Counted {
    map_id: u32,
    name: String,
    count: u32,
}

#[derive(Serialize, Default)]
struct Counts {
    slayer: Vec<Counted>,
    questing: Vec<Counted>,
    gatherer: Vec<Counted>,
}

#[derive(Serialize)]
pub struct PlanView {
    character: Option<String>,
    level: Option<i64>,
    band: Option<(i64, i64)>,
    widened: bool,
    band_hours: f64,
    goal: &'static str,
    goals: Vec<GoalInfo>,
    options: Vec<Pick>,
    counts: Counts,
}

fn counted(st: &Store, by_map: impl IntoIterator<Item = (u32, u32)>) -> Vec<Counted> {
    let mut list: Vec<(u32, u32)> = by_map
        .into_iter()
        .filter(|&(map, n)| map != 0 && n > 0)
        .collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then(a.0.cmp(&b.0)));
    list.into_iter()
        .take(PLACES_TOP)
        .map(|(map_id, count)| Counted {
            map_id,
            name: map_name(st, map_id),
            count,
        })
        .collect()
}

fn counts_of(st: &Store, ch: u32, walk: &Walk) -> Counts {
    let mut gathered: HashMap<u32, u32> = HashMap::new();
    for g in &st.professions(ch).gathers {
        if let Some(map) = g.map.and_then(|m| u32::try_from(m).ok()) {
            *gathered.entry(map).or_default() += 1;
        }
    }
    Counts {
        slayer: counted(st, walk.kills.iter().map(|(m, n)| (*m, *n))),
        questing: counted(st, walk.quests.iter().map(|(m, n)| (*m, *n))),
        gatherer: counted(st, gathered),
    }
}

fn goals_info() -> Vec<GoalInfo> {
    GOALS
        .iter()
        .map(|g| GoalInfo {
            id: g.id,
            label: g.label,
            min_minutes: g.min_ms / 60_000,
        })
        .collect()
}

fn plan(st: &Store, ch: Option<u32>, goal: &'static Goal) -> PlanView {
    let mut view = PlanView {
        character: ch.map(|c| st.chars[c as usize].clone()),
        level: None,
        band: None,
        widened: false,
        band_hours: 0.0,
        goal: goal.id,
        goals: goals_info(),
        options: Vec::new(),
        counts: Counts::default(),
    };
    let Some(ch) = ch else {
        return view;
    };
    let ev = Evidence::of(st);
    let ev = &*ev;
    view.counts = counts_of(st, ch, &ev.walks[ch as usize]);
    let level = ev.walks[ch as usize].level;
    if level <= 0 {
        return view;
    }
    let mut band = (level - BAND, level + BAND);
    let mut held_ms = band_ms(&ev.walks, band);
    if held_ms < BAND_MIN_MS {
        band = (level - WIDE_BAND, level + WIDE_BAND);
        held_ms = band_ms(&ev.walks, band);
        view.widened = true;
    }
    view.level = Some(level);
    view.band = Some(band);
    view.band_hours = round2(held_ms as f64 / MS_HOUR);
    if !goal.ranks {
        return view;
    }
    let mut found = Vec::new();
    zones_and_gathering(st, ev, band, goal, &mut found);
    dungeon_candidates(ev, band, &mut found);
    found.retain(|c| c.totals.sum.ms >= goal.min_ms);
    found.sort_by(|a, b| {
        let (ka, kb) = (
            (goal.key)(&a.totals.sum.rates()),
            (goal.key)(&b.totals.sum.rates()),
        );
        kb.0.total_cmp(&ka.0)
            .then(kb.1.total_cmp(&ka.1))
            .then_with(|| a.name.cmp(&b.name))
    });
    found.truncate(TOP);
    view.options = found
        .iter()
        .enumerate()
        .map(|(rank, c)| {
            let rates = c.totals.sum.rates();
            let earns_xp = c.kind != Kind::Gathering;
            Pick {
                kind: c.kind,
                name: c.name.clone(),
                map_id: c.map_id,
                hours: round2(c.totals.sum.ms as f64 / MS_HOUR),
                characters: c.totals.chars.len(),
                xp_per_hour: earns_xp.then(|| rates.xp.round() as i64),
                gold_per_hour: rates.gold.round() as i64,
                deaths_per_hour: earns_xp.then(|| round2(rates.deaths)),
                best: if rank < BEST_TOP {
                    best_run(st, ev, band, goal, c)
                } else {
                    None
                },
            }
        })
        .collect();
    view
}

fn round2(n: f64) -> f64 {
    (n * 100.0).round() / 100.0
}

/// The ranked places to play next for `goal` (`xp`, `safe`, `gold` or `feats`), from every character's recordings at
/// the selected character's level band, with the counts of kills, quests and gathers by zone the feats goal lists.
#[tauri::command]
pub async fn plan_view(app: AppHandle, ch: Option<String>, goal: String) -> PlanView {
    blocking(move || {
        with_store(&app, |st| {
            let ch = ch.and_then(|n| st.char_index(&n));
            plan(st, ch, goal_of(&goal))
        })
    })
    .await
}
