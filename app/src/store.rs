//! The in-memory store: every .scl payload under the data folder, merged,
//! sorted by time, with name and zone maps, sessions, timeline lines and map
//! polylines. Loaded once, swapped atomically after an export.

use crate::layers::{self, Layers};
use scarlet::addons;
use scarlet::archive::{self, Event};
use scarlet::events::{self, Ev};
use scarlet::goals::Goals;
use scarlet::lifetime::{self, Lifetime};
use scarlet::part::sales::Sales;
use scarlet::professions::Decoded;
use scarlet::recap::Tally;
use scarlet::renames::Book;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};

/// One event with its character index.
pub struct Row {
    pub ms: i64,
    pub ch: u32,
    pub code: String,
    pub fields: Vec<String>,
}

/// A timeline line: everything except P, SN and IN, rendered like
/// scarlet.txt (`word` + `text`, timestamp added by the UI).
pub struct TLine {
    pub ms: i64,
    pub ch: u32,
    pub code: String,
    pub word: String,
    pub text: String,
}

#[derive(Clone)]
pub struct Session {
    pub ch: u32,
    pub start: i64,
    pub end: i64,
    pub zones: Vec<String>,
    pub kills: u64,
    pub xp: i64,
    pub money: i64,
    pub casts: u64,
}

pub struct MapLine {
    pub map: u32,
    pub session: u32,
    pub pts: Vec<(f32, f32)>,
    /// A teleport on one map: two points drawn as a dashed jump, never merged into a path.
    pub dash: bool,
}

pub struct Store {
    pub data_dir: PathBuf,
    /// The characters shown: a character renamed and joined to its new name appears once, under the new name.
    pub chars: Vec<String>,
    /// The folders each character reads from, the shown name's own first.
    pub dirs: Vec<Vec<PathBuf>>,
    /// The names folded into each character.
    pub former: Vec<Vec<String>>,
    pub events: Vec<Row>,
    /// The `P` positions (map, x, y) of every character in time order, kept apart from `events` for the recap's route.
    pub paths: Vec<Row>,
    /// The facing of each `paths` row: one of 16 directions, or -1 when the line had none.
    pub path_facing: Vec<i8>,
    tallies: Mutex<HashMap<u32, Arc<[Tally]>>>,
    goals: Mutex<HashMap<u32, Arc<Goals>>>,
    sales: Mutex<HashMap<u32, Arc<Sales>>>,
    professions: Mutex<HashMap<u32, Arc<Decoded>>>,
    worth: Mutex<HashMap<Option<u32>, crate::items::Worth>>,
    dungeon_books: Mutex<Option<Arc<crate::ledger_goals::DungeonBooks>>>,
    goal_progress: Mutex<HashMap<String, crate::ledger_goals::GoalProgress>>,
    treasury: Mutex<HashMap<Option<u32>, Arc<crate::treasury::Base>>>,
    planner: Mutex<crate::planner::Held>,
    local_prices: OnceLock<crate::prices::Local>,
    spotlight: OnceLock<crate::spotlight::Index>,
    pub lifetimes: Vec<Lifetime>,
    /// Formatted timeline rows, built lazily on first Timeline access.
    lines: OnceLock<Vec<TLine>>,
    pub line_count: usize,
    pub sessions: Vec<Session>,
    /// uiMapID -> name, from Z lines.
    pub zones: BTreeMap<u32, String>,
    /// uiMapID -> (name, image file), cached once from `maps/index.json`.
    pub map_index: HashMap<u32, (String, String)>,
    /// Name map: `n`/`s`/`i` + id -> name.
    pub names: HashMap<String, String>,
    /// Polylines grouped by map, in time order.
    pub polylines: Vec<MapLine>,
    /// The Survey look's layers per (character, map).
    pub layers: Layers,
    /// Code -> count, for the filter chips.
    pub code_counts: BTreeMap<String, u64>,
    pub first_ms: i64,
    pub last_ms: i64,
}

fn load_map_index(data_dir: &Path) -> HashMap<u32, (String, String)> {
    let maps_dir = data_dir.parent().unwrap_or(data_dir).join("maps");
    let Ok(text) = std::fs::read_to_string(maps_dir.join("index.json")) else {
        return HashMap::new();
    };
    let Ok(json) = serde_json::from_str::<serde_json::Value>(&text) else {
        return HashMap::new();
    };
    json["maps"]
        .as_array()
        .into_iter()
        .flatten()
        .filter_map(|m| {
            let id = u32::try_from(m["id"].as_u64()?).ok()?;
            Some((
                id,
                (
                    m["name"].as_str()?.to_string(),
                    m["file"].as_str()?.to_string(),
                ),
            ))
        })
        .collect()
}

impl Store {
    /// Read every payload for every character under `dir`.
    pub fn load(dir: &Path) -> Store {
        let mut chars: Vec<String> = Vec::new();
        let mut rows: Vec<Row> = Vec::new();
        let mut paths: Vec<(Row, i8)> = Vec::new();
        let mut names: HashMap<String, String> = HashMap::new();
        let mut zones: BTreeMap<u32, String> = BTreeMap::new();
        let mut code_counts: BTreeMap<String, u64> = BTreeMap::new();
        let mut sessions: Vec<Session> = Vec::new();
        let mut polylines: Vec<MapLine> = Vec::new();
        let mut layer_data = Layers::new();

        let Ok(entries) = std::fs::read_dir(dir) else {
            return Store::empty(dir);
        };
        let mut char_dirs: Vec<PathBuf> = entries
            .filter_map(|e| e.ok())
            .map(|e| e.path())
            .filter(|p| p.is_dir() && p.join("payloads").is_dir())
            .collect();
        char_dirs.sort();

        let book = Book::load(dir);
        let held: BTreeSet<String> = char_dirs
            .iter()
            .filter(|cd| archive::char_payloads(cd).is_ok_and(|p| !p.is_empty()))
            .filter_map(|cd| cd.file_name().map(|n| n.to_string_lossy().to_string()))
            .collect();
        let mut groups: BTreeMap<String, Vec<String>> = BTreeMap::new();
        for name in &held {
            let shown = book.resolve_joined(name);
            let shown = if held.contains(&shown) {
                shown
            } else {
                name.clone()
            };
            groups.entry(shown).or_default().push(name.clone());
        }
        let mut dirs: Vec<Vec<PathBuf>> = Vec::new();
        let mut former: Vec<Vec<String>> = Vec::new();

        for (name, mut folded) in groups {
            folded.retain(|f| *f != name);
            let mut own_dirs = vec![dir.join(&name)];
            own_dirs.extend(folded.iter().map(|f| dir.join(f)));
            let ch = chars.len() as u32;
            chars.push(name);
            former.push(folded);

            // Pass 1: names and zones, so pass 2 renders with them.
            let mut parsed: Vec<Event> = Vec::new();
            let mut fishing: HashSet<String> = HashSet::new();
            let read = own_dirs
                .iter()
                .filter_map(|cd| archive::char_payloads(cd).ok())
                .flatten()
                .filter_map(|p| archive::read_payload(&p).ok())
                .map(|pl| pl.events);
            for e in archive::merge(read) {
                if e.code == "SN"
                    && let [id, name, ..] = e.fields.as_slice()
                    && name == "Fishing"
                {
                    fishing.insert(id.clone());
                }
                if let Some((kind, id, n)) = archive::name_of(&e) {
                    names.insert(events::name_key(kind, &id), n);
                } else if e.code == "Z"
                    && let (Some(map), Some(zone)) =
                        (e.fields.first(), e.fields.get(4).filter(|z| !z.is_empty()))
                    && let Ok(m) = map.parse::<u32>()
                {
                    zones.entry(m).or_insert_with(|| zone.clone());
                }
                parsed.push(e);
            }

            parsed.sort_by_key(|e| e.ms);

            // Pass 2: rows, sessions and polylines.
            let mut cur_session: u32 = u32::MAX;
            let mut open: Option<usize> = None;
            let mut feed = layers::Feed::new(ch, fishing);
            for mut e in parsed {
                feed.line(&mut layer_data, e.ms, &e.code, &e.fields);
                if !matches!(e.code.as_str(), "P" | "SN" | "IN") {
                    *code_counts.entry(e.code.clone()).or_default() += 1;
                }
                match e.code.as_str() {
                    "P" => {
                        if let [map, x, y, ..] = e.fields.as_slice()
                            && let (Ok(m), Ok(x), Ok(y)) =
                                (map.parse::<u32>(), x.parse::<i64>(), y.parse::<i64>())
                        {
                            let pt = (x as f32 / 100.0, y as f32 / 100.0);
                            match polylines.last_mut() {
                                Some(last)
                                    if !last.dash
                                        && last.map == m
                                        && last.session == cur_session =>
                                {
                                    last.pts.push(pt);
                                }
                                _ => polylines.push(MapLine {
                                    map: m,
                                    session: cur_session,
                                    pts: vec![pt],
                                    dash: false,
                                }),
                            }
                        }
                        let facing = e
                            .fields
                            .get(3)
                            .and_then(|f| f.parse::<i8>().ok())
                            .filter(|f| (0..16).contains(f))
                            .unwrap_or(-1);
                        e.fields.truncate(3);
                        paths.push((
                            Row {
                                ms: e.ms,
                                ch,
                                code: std::mem::take(&mut e.code),
                                fields: std::mem::take(&mut e.fields),
                            },
                            facing,
                        ));
                        continue;
                    }
                    // TE fromMap fromX fromY toMap toX toY: a teleport inside one map is a dashed jump.
                    "TE" => {
                        if let [_, _, _, fm, fx, fy, tm, tx, ty, ..] = e.fields.as_slice()
                            && fm == tm
                            && let (Ok(m), Ok(fx), Ok(fy), Ok(tx), Ok(ty)) = (
                                fm.parse::<u32>(),
                                fx.parse::<f32>(),
                                fy.parse::<f32>(),
                                tx.parse::<f32>(),
                                ty.parse::<f32>(),
                            )
                        {
                            polylines.push(MapLine {
                                map: m,
                                session: cur_session,
                                pts: vec![(fx / 100.0, fy / 100.0), (tx / 100.0, ty / 100.0)],
                                dash: true,
                            });
                        }
                    }
                    "S" => {
                        cur_session = sessions.len() as u32;
                        open = Some(sessions.len());
                        sessions.push(Session {
                            ch,
                            start: e.ms,
                            end: e.ms,
                            zones: vec![],
                            kills: 0,
                            xp: 0,
                            money: 0,
                            casts: 0,
                        });
                    }
                    "ES" => {
                        if let Some(i) = open.take() {
                            sessions[i].end = e.ms;
                        }
                        cur_session = u32::MAX;
                    }
                    _ => {}
                }
                if let Some(i) = open {
                    let s = &mut sessions[i];
                    // A session cut off without ES ends at its last event.
                    s.end = s.end.max(e.ms);
                    match e.code.as_str() {
                        "K" => s.kills += 1,
                        "C" => s.casts += 1,
                        "X" => s.xp += e.fields.first().and_then(|f| f.parse().ok()).unwrap_or(0),
                        "M" => {
                            s.money += e.fields.first().and_then(|f| f.parse().ok()).unwrap_or(0)
                        }
                        "Z" => {
                            if let Some(z) = e.fields.get(4).filter(|z| !z.is_empty()) {
                                let last = s.zones.last();
                                if last != Some(z) {
                                    s.zones.push(z.clone());
                                }
                            }
                        }
                        _ => {}
                    }
                }
                rows.push(Row {
                    ms: e.ms,
                    ch,
                    code: std::mem::take(&mut e.code),
                    fields: std::mem::take(&mut e.fields),
                });
            }
            for cd in &own_dirs {
                for ev in addons::read_payloads(cd) {
                    feed.addon(&mut layer_data, &ev.key, &ev.code, &ev.fields);
                }
            }
            dirs.push(own_dirs);
        }

        rows.sort_by_key(|r| r.ms);
        paths.sort_by_key(|p| p.0.ms);
        let (paths, path_facing): (Vec<Row>, Vec<i8>) = paths.into_iter().unzip();
        polylines.sort_by_key(|p| p.session);

        // Merge consecutive P points into one polyline per (map, session).
        let mut merged: Vec<MapLine> = Vec::new();
        for pl in polylines {
            match merged.last_mut() {
                Some(last)
                    if !last.dash
                        && !pl.dash
                        && last.map == pl.map
                        && last.session == pl.session =>
                {
                    last.pts.extend(pl.pts);
                }
                _ => merged.push(pl),
            }
        }

        scarlet::wdb::fill(&mut names, &scarlet::wdb::fallback(dir));

        let first_ms = rows.first().map(|r| r.ms).unwrap_or(0);
        let last_ms = rows.last().map(|r| r.ms).unwrap_or(0);
        let line_count = rows
            .iter()
            .filter(|r| !matches!(r.code.as_str(), "P" | "SN" | "IN" | "PR"))
            .count();

        let lifetimes = (0..chars.len() as u32)
            .map(|ch| {
                lifetime::build(
                    rows.iter()
                        .filter(|r| r.ch == ch)
                        .map(|r| (r.ms, r.code.as_str(), r.fields.as_slice())),
                )
            })
            .collect();

        Store {
            map_index: load_map_index(dir),
            data_dir: dir.to_path_buf(),
            chars,
            dirs,
            former,
            events: rows,
            paths,
            path_facing,
            tallies: Mutex::default(),
            goals: Mutex::default(),
            sales: Mutex::default(),
            professions: Mutex::default(),
            worth: Mutex::default(),
            dungeon_books: Mutex::default(),
            goal_progress: Mutex::default(),
            treasury: Mutex::default(),
            planner: Mutex::default(),
            local_prices: OnceLock::new(),
            spotlight: OnceLock::new(),
            lifetimes,
            lines: OnceLock::new(),
            line_count,
            sessions,
            zones,
            names,
            polylines: merged,
            layers: layer_data,
            code_counts,
            first_ms,
            last_ms,
        }
    }

    /// Timeline lines: formatted once on first Timeline access.
    pub fn lines(&self) -> &[TLine] {
        self.lines.get_or_init(|| {
            let mut out = Vec::with_capacity(self.line_count);
            for r in &self.events {
                if matches!(r.code.as_str(), "P" | "SN" | "IN" | "PR") {
                    continue;
                }
                let ev = Ev {
                    cs: r.ms / 10,
                    code: r.code.clone(),
                    fields: r.fields.clone(),
                };
                let (word, text) = events::event_parts(&ev, &self.names);
                out.push(TLine {
                    ms: r.ms,
                    ch: r.ch,
                    code: ev.code,
                    word,
                    text,
                });
            }
            out
        })
    }

    fn empty(dir: &Path) -> Store {
        Store {
            map_index: load_map_index(dir),
            data_dir: dir.to_path_buf(),
            chars: vec![],
            dirs: vec![],
            former: vec![],
            events: vec![],
            paths: vec![],
            path_facing: vec![],
            tallies: Mutex::default(),
            goals: Mutex::default(),
            sales: Mutex::default(),
            professions: Mutex::default(),
            worth: Mutex::default(),
            dungeon_books: Mutex::default(),
            goal_progress: Mutex::default(),
            treasury: Mutex::default(),
            planner: Mutex::default(),
            local_prices: OnceLock::new(),
            spotlight: OnceLock::new(),
            lifetimes: vec![],
            lines: OnceLock::new(),
            line_count: 0,
            sessions: vec![],
            zones: BTreeMap::new(),
            names: HashMap::new(),
            polylines: vec![],
            layers: Layers::new(),
            code_counts: BTreeMap::new(),
            first_ms: 0,
            last_ms: 0,
        }
    }

    pub fn tallies(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Arc<[Tally]>>> {
        self.tallies.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn goals(&self) -> std::sync::MutexGuard<'_, HashMap<u32, Arc<Goals>>> {
        self.goals.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What character `ch`'s sales credit to the sessions of its haul, built once from its lines and its imported history.
    pub fn sales(&self, ch: u32) -> Arc<Sales> {
        if let Some(done) = self
            .sales
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&ch)
        {
            return done.clone();
        }
        let imports: Vec<Event> = self
            .dirs
            .get(ch as usize)
            .into_iter()
            .flatten()
            .flat_map(|d| scarlet::sales::import_events(d))
            .collect();
        let own = self
            .events
            .iter()
            .filter(|r| r.ch == ch)
            .map(|r| (r.ms, r.code.as_str(), r.fields.as_slice()));
        let made = Arc::new(Sales::build(
            own.chain(
                imports
                    .iter()
                    .map(|e| (e.ms, e.code.as_str(), e.fields.as_slice())),
            ),
        ));
        self.sales
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(ch, made.clone());
        made
    }

    /// What character `ch`'s lines say it gathered and crafted, decoded once with its positions in place.
    pub fn professions(&self, ch: u32) -> Arc<Decoded> {
        if let Some(done) = self
            .professions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .get(&ch)
        {
            return done.clone();
        }
        let mut own = self
            .events
            .iter()
            .filter(|r| r.ch == ch && (r.code == "S" || scarlet::professions::reads(&r.code)))
            .peekable();
        let mut paths = self.paths.iter().filter(|r| r.ch == ch).peekable();
        let mut lines: Vec<(i64, &str, &[String])> = Vec::new();
        loop {
            let take_path = match (own.peek(), paths.peek()) {
                (Some(e), Some(p)) => p.ms <= e.ms,
                (None, Some(_)) => true,
                (_, None) => false,
            };
            let next = if take_path { paths.next() } else { own.next() };
            let Some(r) = next else { break };
            lines.push((r.ms, r.code.as_str(), r.fields.as_slice()));
        }
        let made = Arc::new(scarlet::professions::decode(lines));
        self.professions
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .insert(ch, made.clone());
        made
    }

    /// The item spotlight's index, built from the inventories on first use after a load.
    pub fn spotlight(&self, accounts: &[(String, Vec<String>)]) -> &crate::spotlight::Index {
        self.spotlight
            .get_or_init(|| crate::spotlight::Index::build(self, accounts))
    }

    /// The prices the player's own lines hold, built once.
    pub fn local_prices(&self) -> &crate::prices::Local {
        self.local_prices
            .get_or_init(|| crate::prices::Local::build(self))
    }

    pub fn worth(&self) -> std::sync::MutexGuard<'_, HashMap<Option<u32>, crate::items::Worth>> {
        self.worth.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn dungeon_books(
        &self,
    ) -> std::sync::MutexGuard<'_, Option<Arc<crate::ledger_goals::DungeonBooks>>> {
        self.dungeon_books.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn goal_progress(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<String, crate::ledger_goals::GoalProgress>> {
        self.goal_progress.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn treasury(
        &self,
    ) -> std::sync::MutexGuard<'_, HashMap<Option<u32>, Arc<crate::treasury::Base>>> {
        self.treasury.lock().unwrap_or_else(|e| e.into_inner())
    }

    pub fn planner(&self) -> std::sync::MutexGuard<'_, crate::planner::Held> {
        self.planner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// Every name the player's own characters go by: the shown names and the names folded into them.
    pub fn own_names(&self) -> Vec<String> {
        self.chars
            .iter()
            .chain(self.former.iter().flatten())
            .cloned()
            .collect()
    }

    /// The character shown for `name`, which may be a name folded into another character.
    pub fn char_index(&self, name: &str) -> Option<u32> {
        self.chars
            .iter()
            .position(|c| c == name)
            .or_else(|| self.former.iter().position(|f| f.iter().any(|n| n == name)))
            .map(|i| i as u32)
    }
}
