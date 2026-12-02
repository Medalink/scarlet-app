//! What a character did in each dungeon and raid: runs, bosses, creatures, drops and the places
//! creatures died. One pass over the character's events in time order. Runs are cut by
//! `overview::RunSplit`, the same rule the overview counts runs with; drops come from one
//! `LootBook` per instance.

use crate::events::{Deaths, name_key};
use crate::loot::LootBook;
use crate::overview::{Ev, RunSplit};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, VecDeque};

const PLACE_MERGE_RADIUS_TENTH_YARDS: i64 = 20;
const WORLD_EDGE_TENTH_YARDS: i64 = 1_000_000;
const MAX_KILL_PLACES_PER_DUNGEON: usize = 4000;
const MAX_SEEN_KEYS: usize = 2000;
const KP_AFTER_K_MS: i64 = 1;

#[derive(Serialize, Default, Clone, Debug)]
pub struct DungeonBook {
    pub dungeons: Vec<Dungeon>,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct Dungeon {
    pub instance: i64,
    pub name: String,
    /// `party` or `raid`, the `Z` line's instance type.
    pub kind: String,
    /// Oldest first.
    pub runs: Vec<Run>,
    /// In the order they were first met.
    pub bosses: Vec<BossStat>,
    /// Most killed first.
    pub creatures: Vec<CreatureStat>,
    pub loot: Vec<DropRow>,
    pub deaths: i64,
    pub kill_places: Vec<KillPlace>,
}

/// One run: epoch seconds for `start` and `end`, `secs` the time spent inside, summed over the
/// stretches when the instance was left and entered again within the rejoin window.
#[derive(Serialize, Default, Clone, Debug)]
pub struct Run {
    pub start: i64,
    pub end: i64,
    pub secs: i64,
    pub bosses: i64,
    pub kills: i64,
    pub deaths: i64,
    /// Every boss the dungeon is known to have was killed in the run.
    pub complete: bool,
    pub group_size: i64,
    pub level: i64,
    #[serde(skip)]
    inside_ms: i64,
    #[serde(skip)]
    killed: Vec<i64>,
    #[serde(skip)]
    rejoin: Option<Rejoin>,
}

#[derive(Default, Clone, Debug)]
struct Rejoin {
    ms: i64,
    inside_ms: i64,
    bosses: i64,
    kills: i64,
    deaths: i64,
    killed: usize,
    level: i64,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct BossStat {
    pub encounter: i64,
    pub name: String,
    pub kills: i64,
    pub wipes: i64,
    pub best_secs: Option<i64>,
    pub loot: Vec<DropRow>,
}

#[derive(Serialize, Default, Clone, Debug)]
pub struct CreatureStat {
    pub npc: String,
    pub name: String,
    pub kills: i64,
    pub level: Option<i64>,
    pub classification: String,
    pub creature_type: String,
}

/// An item and how often a creature or boss dropped it. `rate` is `drops` per `looted`.
#[derive(Serialize, Default, Clone, Debug)]
pub struct DropRow {
    pub npc: String,
    pub npc_name: String,
    pub item: String,
    pub item_name: String,
    pub quality: Option<u8>,
    pub kills: u64,
    pub looted: u64,
    pub drops: u64,
    pub quantity: u64,
    pub rate: Option<f64>,
}

/// Where the player stood when `npc` died, in world yards times 10. `n` counts the deaths kept at
/// this place. `name` is the creature's name, empty when no line or creature cache gives one.
#[derive(Serialize, Default, Clone, Debug)]
pub struct KillPlace {
    pub npc: String,
    pub name: String,
    pub x: i64,
    pub y: i64,
    pub z: Option<i64>,
    pub n: u32,
}

#[derive(Default)]
struct NameVote {
    name: String,
    not_stay_first: u32,
    lines: u32,
}

#[derive(Default)]
struct Acc {
    names: Vec<NameVote>,
    kind: String,
    runs: Vec<Run>,
    bosses: Vec<BossStat>,
    creatures: BTreeMap<String, i64>,
    boss_loot: BTreeMap<(i64, String), (u64, u64)>,
    corpse_loot: BTreeMap<(i64, String), (u64, u64)>,
    corpse_looted: BTreeMap<i64, u64>,
    pending_boss_units: HashMap<String, i64>,
    secret_kills: i64,
    recent_kills: VecDeque<(i64, Option<String>)>,
    placed_unkeyed: HashMap<String, i64>,
    plain_keys: VecDeque<String>,
    recovered_keys: VecDeque<String>,
    deaths: i64,
    places: Vec<KillPlace>,
    cells: HashMap<(String, i64, i64), usize>,
    book: Option<LootBook>,
}

impl Acc {
    fn vote(&mut self, name: &str, stay_first: bool) {
        if name.is_empty() {
            return;
        }
        let at = match self.names.iter().position(|v| v.name == name) {
            Some(i) => i,
            None => {
                self.names.push(NameVote {
                    name: name.to_string(),
                    ..NameVote::default()
                });
                self.names.len() - 1
            }
        };
        let v = &mut self.names[at];
        v.not_stay_first += u32::from(!stay_first);
        v.lines += 1;
    }

    fn most_voted(&self) -> Option<&str> {
        let mut best: Option<&NameVote> = None;
        for v in &self.names {
            if best.is_none_or(|b| (v.not_stay_first, v.lines) > (b.not_stay_first, b.lines)) {
                best = Some(v);
            }
        }
        best.map(|v| v.name.as_str())
    }

    fn boss(&mut self, encounter: i64) -> &mut BossStat {
        let at = match self.bosses.iter().position(|b| b.encounter == encounter) {
            Some(i) => i,
            None => {
                self.bosses.push(BossStat {
                    encounter,
                    ..BossStat::default()
                });
                self.bosses.len() - 1
            }
        };
        &mut self.bosses[at]
    }

    fn run(&mut self) -> Option<&mut Run> {
        self.runs.last_mut()
    }

    fn note_kill(&mut self, ms: i64, npc: Option<&str>) {
        self.recent_kills.retain(|(t, _)| ms - t <= KP_AFTER_K_MS);
        self.recent_kills.push_back((ms, npc.map(str::to_string)));
    }

    fn take_recent_kill(&mut self, ms: i64, npc: Option<&str>) -> bool {
        let found = self
            .recent_kills
            .iter()
            .position(|(t, n)| ms - t == KP_AFTER_K_MS && n.as_deref() == npc);
        found.is_some_and(|at| self.recent_kills.remove(at).is_some())
    }
}

#[derive(Default, Clone, Copy)]
struct Counts {
    kills: u64,
    looted: u64,
    drops: u64,
    quantity: u64,
}

#[derive(Default, Clone)]
struct Seen {
    level: Option<i64>,
    classification: String,
    creature_type: String,
}

struct Reader<'a> {
    me: &'a str,
    names: &'a HashMap<String, String>,
    boss_counts: &'a HashMap<i64, usize>,
    split: RunSplit,
    acc: BTreeMap<i64, Acc>,
    in_session: bool,
    last_ms: i64,
    since: i64,
    level: i64,
    group: i64,
    deaths: Deaths,
    quality: HashMap<String, u8>,
    seen: HashMap<String, Seen>,
    boss_names: HashMap<i64, String>,
    encounter_of: HashMap<i64, i64>,
    rule_lines: Vec<(i64, String, Vec<String>)>,
}

fn num(f: &[String], i: usize) -> Option<i64> {
    let s = f.get(i)?.trim();
    s.parse::<i64>().ok().or_else(|| {
        s.parse::<f64>()
            .ok()
            .filter(|x| x.is_finite() && x.abs() < 9.0e15)
            .map(|x| x.round() as i64)
    })
}

fn text(f: &[String], i: usize) -> &str {
    f.get(i).map_or("", String::as_str)
}

impl Reader<'_> {
    fn current(&mut self) -> Option<(i64, &mut Acc)> {
        let inst = self.split.inside()?;
        self.acc.get_mut(&inst).map(|a| (inst, a))
    }

    fn leave(&mut self, inst: i64, ms: i64) {
        let since = self.since;
        if let Some(run) = self.acc.get_mut(&inst).and_then(Acc::run) {
            run.inside_ms += (ms - since).max(0);
            run.end = ms.div_euclid(1000);
            run.secs = (run.inside_ms + 500).div_euclid(1000);
        }
    }

    fn enter(&mut self, ms: i64, inst: i64, started: bool, f: &[String]) {
        self.since = ms;
        let (level, group) = (self.level, self.group);
        let a = self.acc.entry(inst).or_default();
        a.kind = text(f, 2).to_string();
        if started || a.runs.is_empty() {
            a.runs.push(Run {
                start: ms.div_euclid(1000),
                end: ms.div_euclid(1000),
                group_size: group,
                level,
                ..Run::default()
            });
        } else if let Some(run) = a.runs.last_mut() {
            run.rejoin = Some(Rejoin {
                ms,
                inside_ms: run.inside_ms,
                bosses: run.bosses,
                kills: run.kills,
                deaths: run.deaths,
                killed: run.killed.len(),
                level,
            });
        }
    }

    fn split_run(&mut self, inst: i64, ms: i64) {
        let Some(run) = self.acc.get_mut(&inst).and_then(Acc::run) else {
            return;
        };
        let Some(back) = run.rejoin.take() else {
            return;
        };
        let next = Run {
            start: back.ms.div_euclid(1000),
            end: ms.div_euclid(1000),
            group_size: run.group_size,
            level: back.level,
            bosses: run.bosses - back.bosses,
            kills: run.kills - back.kills,
            deaths: run.deaths - back.deaths,
            killed: run.killed.split_off(back.killed),
            ..Run::default()
        };
        run.bosses = back.bosses;
        run.kills = back.kills;
        run.deaths = back.deaths;
        run.inside_ms = back.inside_ms;
        run.secs = (run.inside_ms + 500).div_euclid(1000);
        if let Some(a) = self.acc.get_mut(&inst) {
            a.runs.push(next);
        }
    }

    fn zone(&mut self, ms: i64, f: &[String]) {
        let before = self.split.inside();
        let started = self.split.zone(ms, f);
        let after = self.split.inside();
        if let Some(inst) = after {
            self.acc
                .entry(inst)
                .or_default()
                .vote(text(f, 4), before != after);
        }
        if before == after {
            return;
        }
        if let Some(inst) = before {
            self.leave(inst, ms);
        }
        if let Some(inst) = after {
            self.enter(ms, inst, started.is_some(), f);
        }
    }

    fn end_session(&mut self) {
        if self.in_session {
            if let Some(inst) = self.split.inside() {
                self.leave(inst, self.last_ms);
            }
            self.split.session_ended(self.last_ms);
        }
        self.in_session = false;
    }

    fn book(&mut self, inst: i64) -> &mut LootBook {
        let me = self.me;
        let lines = self.rule_lines.clone();
        self.acc
            .entry(inst)
            .or_default()
            .book
            .get_or_insert_with(|| {
                let mut book = LootBook::new(me);
                for (ms, code, f) in &lines {
                    book.apply(*ms, code, f);
                }
                book
            })
    }

    fn event(&mut self, ms: i64, code: &str, f: &[String]) {
        match code {
            "S" => {
                self.end_session();
                self.in_session = true;
                self.rule_lines.clear();
                self.group = 0;
                self.level = num(f, 3).filter(|l| *l > 0).unwrap_or(self.level);
                for a in self.acc.values_mut() {
                    if let Some(b) = a.book.as_mut() {
                        b.apply(ms, code, f);
                    }
                }
                self.last_ms = ms;
                return;
            }
            "IQ" => {
                if let Ok(q) = text(f, 1).parse::<u8>() {
                    self.quality.insert(text(f, 0).to_string(), q);
                }
                return;
            }
            "NS" => {
                let seen = self.seen.entry(text(f, 0).to_string()).or_default();
                let level = num(f, 1).filter(|l| *l >= 0);
                if level.is_some() || seen.level.is_none() {
                    seen.level = level.or(seen.level);
                }
                if !text(f, 2).is_empty() {
                    seen.classification = text(f, 2).to_string();
                }
                if !text(f, 3).is_empty() {
                    seen.creature_type = text(f, 3).to_string();
                }
                return;
            }
            _ => {}
        }
        if !self.in_session {
            return;
        }
        self.last_ms = self.last_ms.max(ms);
        match code {
            "ES" => self.end_session(),
            "Z" => self.zone(ms, f),
            "L" => self.level = num(f, 0).filter(|l| *l > 0).unwrap_or(self.level),
            "GP" | "LM" => {
                if code == "GP" {
                    self.group = if text(f, 0) == "1" {
                        num(f, 1).unwrap_or(self.group)
                    } else {
                        0
                    };
                }
                self.rule_lines.retain(|(_, c, _)| c != code);
                self.rule_lines.push((ms, code.to_string(), f.to_vec()));
                for a in self.acc.values_mut() {
                    if let Some(b) = a.book.as_mut() {
                        b.apply(ms, code, f);
                    }
                }
                let group = self.group;
                if let Some((_, a)) = self.current()
                    && let Some(run) = a.run()
                {
                    run.group_size = run.group_size.max(group);
                }
            }
            "K" => self.kill(ms, f),
            "KP" => self.place(ms, f),
            "E" => self.encounter(ms, f),
            "IX" => self.split.reset(),
            "B" => self.boss_killed(ms, f),
            "EL" => self.boss_loot(f),
            "D" => {
                if self.deaths.died(ms)
                    && let Some((_, a)) = self.current()
                {
                    a.deaths += 1;
                    if let Some(run) = a.run() {
                        run.deaths += 1;
                    }
                }
            }
            "LO" | "LW" => {
                let kind = if code == "LO" { text(f, 0) } else { text(f, 1) };
                if kind != "c" {
                    return;
                }
                if let Some(inst) = self.split.inside() {
                    self.book(inst).apply(ms, code, f);
                    let shared = code == "LW";
                    let from = f.get(usize::from(shared)..).unwrap_or(&[]);
                    self.recover(ms, inst, from, shared);
                }
            }
            _ => {}
        }
    }

    fn remember_key(seen: &mut VecDeque<String>, key: &str) {
        if key.is_empty() || seen.iter().any(|k| k == key) {
            return;
        }
        if seen.len() >= MAX_SEEN_KEYS {
            seen.pop_front();
        }
        seen.push_back(key.to_string());
    }

    fn kill(&mut self, ms: i64, f: &[String]) {
        let Some(inst) = self.split.inside() else {
            return;
        };
        if matches!(text(f, 0), "?" | "") {
            if let Some((_, a)) = self.current() {
                a.secret_kills += 1;
                a.note_kill(ms, None);
                if let Some(run) = a.run() {
                    run.kills += 1;
                }
            }
            return;
        }
        let key = text(f, 2);
        self.book(inst).apply(ms, "K", f);
        if let Some((_, a)) = self.current() {
            Self::remember_key(&mut a.plain_keys, key);
            a.note_kill(ms, Some(text(f, 0)));
            *a.creatures.entry(text(f, 0).to_string()).or_default() += 1;
            if let Some(run) = a.run() {
                run.kills += 1;
            }
        }
    }

    fn recover(&mut self, ms: i64, inst: i64, g: &[String], shared: bool) {
        let (npc, items, again) = (text(g, 1), text(g, 3), text(g, 4));
        let key = text(g, 5 + usize::from(shared));
        if text(g, 0) != "c" || again == "1" || key.is_empty() || num(g, 1).is_none_or(|n| n <= 0) {
            return;
        }
        let recover_kill = {
            let Some(a) = self.acc.get_mut(&inst) else {
                return;
            };
            if a.recovered_keys.iter().any(|k| k == key) {
                return;
            }
            Self::remember_key(&mut a.recovered_keys, key);
            if a.plain_keys.iter().any(|k| k == key) {
                false
            } else if let Some(n) = a.placed_unkeyed.get_mut(npc).filter(|n| **n > 0) {
                *n -= 1;
                false
            } else if a.secret_kills > 0 {
                a.secret_kills -= 1;
                *a.creatures.entry(npc.to_string()).or_default() += 1;
                true
            } else {
                false
            }
        };
        if recover_kill {
            let kill = [npc.to_string(), String::new(), key.to_string()];
            self.book(inst).apply(ms, "K", &kill);
        }
        let Some(a) = self.acc.get_mut(&inst) else {
            return;
        };
        if let Some(id) = a.pending_boss_units.remove(npc) {
            let mut per_item: BTreeMap<&str, u64> = BTreeMap::new();
            for tok in items.split(',') {
                let (item, qty) = tok.split_once('x').unwrap_or((tok, ""));
                if item.starts_with(|c: char| c.is_ascii_digit()) {
                    *per_item.entry(item).or_default() += qty.parse().unwrap_or(1);
                }
            }
            if !per_item.is_empty() {
                *a.corpse_looted.entry(id).or_default() += 1;
                for (item, qty) in per_item {
                    let e = a.corpse_loot.entry((id, item.to_string())).or_default();
                    e.0 += 1;
                    e.1 += qty;
                }
            }
        }
    }

    fn place(&mut self, ms: i64, f: &[String]) {
        let (Some(map), Some(x), Some(y)) = (num(f, 1), num(f, 2), num(f, 3)) else {
            return;
        };
        let npc = text(f, 0).to_string();
        let name = self.name('n', &npc);
        let Some((inst, a)) = self.current() else {
            return;
        };
        if map != inst {
            return;
        }
        if !a.take_recent_kill(ms, Some(&npc))
            && a.secret_kills > 0
            && npc.parse::<i64>().is_ok_and(|n| n > 0)
            && a.take_recent_kill(ms, None)
        {
            a.secret_kills -= 1;
            *a.creatures.entry(npc.clone()).or_default() += 1;
            *a.placed_unkeyed.entry(npc.clone()).or_default() += 1;
            let kill = [npc.clone(), String::new(), String::new()];
            self.book(inst).apply(ms - KP_AFTER_K_MS, "K", &kill);
        }
        let Some((_, a)) = self.current() else {
            return;
        };
        if x.abs() > WORLD_EDGE_TENTH_YARDS || y.abs() > WORLD_EDGE_TENTH_YARDS {
            return;
        }
        let key = (
            npc.clone(),
            x.div_euclid(PLACE_MERGE_RADIUS_TENTH_YARDS),
            y.div_euclid(PLACE_MERGE_RADIUS_TENTH_YARDS),
        );
        if let Some(&at) = a.cells.get(&key) {
            a.places[at].n += 1;
        } else if a.places.len() < MAX_KILL_PLACES_PER_DUNGEON {
            a.cells.insert(key, a.places.len());
            a.places.push(KillPlace {
                npc,
                name,
                x,
                y,
                z: num(f, 4),
                n: 1,
            });
        }
    }

    fn encounter(&mut self, ms: i64, f: &[String]) {
        let Some(id) = num(f, 1) else { return };
        let start = text(f, 0) == "1";
        if !start && text(f, 0) != "0" {
            return;
        }
        let name = start.then(|| text(f, 4)).filter(|n| !n.is_empty());
        if let Some(n) = name {
            self.boss_names.insert(id, n.to_string());
        }
        let group = if start { num(f, 3).unwrap_or(0) } else { 0 };
        let Some(inst) = self.split.inside() else {
            return;
        };
        self.encounter_of.insert(id, inst);
        if start {
            if let Some(a) = self.acc.get_mut(&inst) {
                a.boss(id);
                if let Some(run) = a.run() {
                    run.group_size = run.group_size.max(group);
                }
            }
            return;
        }
        match num(f, 2) {
            Some(1) => {
                self.record_boss_kill(ms, inst, id);
                if let Some(a) = self.acc.get_mut(&inst) {
                    if let Some(secs) = num(f, 3).filter(|s| *s >= 0) {
                        let boss = a.boss(id);
                        boss.best_secs = Some(boss.best_secs.map_or(secs, |b| b.min(secs)));
                    }
                    for unit in text(f, 4).split(',') {
                        if let Some((creature, left)) = unit.split_once(':')
                            && creature.parse::<i64>().is_ok_and(|c| c > 0)
                            && left.parse::<f64>().is_ok_and(|p| p <= 0.0)
                        {
                            a.pending_boss_units.insert(creature.to_string(), id);
                        }
                    }
                }
            }
            Some(0) => {
                if let Some(a) = self.acc.get_mut(&inst) {
                    a.boss(id).wipes += 1;
                }
            }
            _ => {}
        }
    }

    fn record_boss_kill(&mut self, ms: i64, inst: i64, id: i64) {
        let Some(split) = self.split.boss(ms, id) else {
            return;
        };
        if split {
            self.split_run(inst, ms);
        }
        self.encounter_of.insert(id, inst);
        let Some(a) = self.acc.get_mut(&inst) else {
            return;
        };
        a.boss(id).kills += 1;
        if let Some(run) = a.run() {
            run.bosses += 1;
            if !run.killed.contains(&id) {
                run.killed.push(id);
            }
        }
    }

    fn boss_killed(&mut self, ms: i64, f: &[String]) {
        let Some(id) = num(f, 0) else { return };
        if !text(f, 1).is_empty() {
            self.boss_names.insert(id, text(f, 1).to_string());
        }
        let Some(inst) = self.split.inside() else {
            return;
        };
        self.record_boss_kill(ms, inst, id);
    }

    fn boss_loot(&mut self, f: &[String]) {
        let (Some(id), item) = (num(f, 0), text(f, 1)) else {
            return;
        };
        if item.is_empty() {
            return;
        }
        let Some(inst) = self
            .split
            .inside()
            .or_else(|| self.encounter_of.get(&id).copied())
        else {
            return;
        };
        let qty = num(f, 2).unwrap_or(1).max(1) as u64;
        let Some(a) = self.acc.get_mut(&inst) else {
            return;
        };
        let e = a.boss_loot.entry((id, item.to_string())).or_default();
        e.0 += 1;
        e.1 += qty;
    }

    fn name(&self, kind: char, id: &str) -> String {
        self.names
            .get(&name_key(kind, id))
            .cloned()
            .unwrap_or_default()
    }

    fn finish(mut self) -> DungeonBook {
        self.end_session();
        let accs = std::mem::take(&mut self.acc);
        let mut dungeons: Vec<Dungeon> = accs
            .into_iter()
            .map(|(instance, a)| self.dungeon(instance, a))
            .collect();
        dungeons.sort_by(|a, b| {
            let last = |d: &Dungeon| d.runs.last().map_or(0, |r| r.start);
            last(b).cmp(&last(a)).then(a.instance.cmp(&b.instance))
        });
        DungeonBook { dungeons }
    }

    fn drop_row(&self, npc: &str, item: &str, c: Counts) -> DropRow {
        DropRow {
            npc: npc.to_string(),
            npc_name: self.name('n', npc),
            item: item.to_string(),
            item_name: self.name('i', item),
            quality: self.quality.get(item).copied(),
            kills: c.kills,
            looted: c.looted,
            drops: c.drops,
            quantity: c.quantity,
            rate: (c.looted > 0).then(|| c.drops as f64 / c.looted as f64),
        }
    }

    fn dungeon(&self, instance: i64, mut a: Acc) -> Dungeon {
        let known = self
            .boss_counts
            .get(&instance)
            .copied()
            .unwrap_or(0)
            .max(a.bosses.iter().filter(|b| b.kills > 0).count());
        for run in &mut a.runs {
            run.complete = known > 0 && run.killed.len() >= known;
        }

        let mut sums: BTreeMap<(String, String), Counts> = BTreeMap::new();
        if let Some(book) = &a.book {
            for r in book.drop_rows(self.names) {
                let e = sums.entry((r.npc, r.item)).or_default();
                e.kills += r.kills;
                e.looted += r.looted;
                e.drops += r.drops;
                e.quantity += r.quantity;
            }
        }
        let mut loot: Vec<DropRow> = sums
            .iter()
            .map(|((npc, item), c)| self.drop_row(npc, item, *c))
            .collect();
        loot.sort_by(|x, y| y.drops.cmp(&x.drops).then(x.item.cmp(&y.item)));

        for boss in &mut a.bosses {
            if let Some(n) = self.boss_names.get(&boss.encounter) {
                boss.name = n.clone();
            }
            let kills = boss.kills.max(0) as u64;
            let received = a.boss_loot.keys().any(|(enc, _)| *enc == boss.encounter);
            let (source, looted) = if received {
                (&a.boss_loot, kills)
            } else {
                (
                    &a.corpse_loot,
                    a.corpse_looted.get(&boss.encounter).copied().unwrap_or(0),
                )
            };
            let mut rows: Vec<DropRow> = source
                .iter()
                .filter(|((enc, _), _)| *enc == boss.encounter)
                .map(|((enc, item), (drops, quantity))| {
                    let counts = Counts {
                        kills,
                        looted,
                        drops: *drops,
                        quantity: *quantity,
                    };
                    let mut row = self.drop_row(&enc.to_string(), item, counts);
                    row.npc_name.clone_from(&boss.name);
                    row
                })
                .collect();
            rows.sort_by(|x, y| y.drops.cmp(&x.drops).then(x.item.cmp(&y.item)));
            boss.loot = rows;
        }

        if a.secret_kills > 0 {
            *a.creatures.entry("?".to_string()).or_default() += a.secret_kills;
        }

        let mut creatures: Vec<CreatureStat> = a
            .creatures
            .iter()
            .map(|(npc, kills)| {
                let seen = self.seen.get(npc).cloned().unwrap_or_default();
                CreatureStat {
                    npc: npc.clone(),
                    name: self.name('n', npc),
                    kills: *kills,
                    level: seen.level,
                    classification: seen.classification,
                    creature_type: seen.creature_type,
                }
            })
            .collect();
        creatures.sort_by(|x, y| y.kills.cmp(&x.kills).then(x.npc.cmp(&y.npc)));

        Dungeon {
            instance,
            name: a.most_voted().unwrap_or_default().to_string(),
            kind: a.kind,
            runs: a.runs,
            bosses: a.bosses,
            creatures,
            loot,
            deaths: a.deaths,
            kill_places: a.places,
        }
    }
}

/// Build one character's dungeons from their events in time order. `boss_counts` holds how many
/// bosses a known instance has; a run is complete when it killed that many, or as many as the
/// character has ever seen die there.
pub fn build<'a>(
    me: &str,
    events: impl IntoIterator<Item = Ev<'a>>,
    names: &HashMap<String, String>,
    boss_counts: &HashMap<i64, usize>,
) -> DungeonBook {
    let mut r = Reader {
        me,
        names,
        boss_counts,
        split: RunSplit::default(),
        acc: BTreeMap::new(),
        in_session: false,
        last_ms: 0,
        since: 0,
        level: 0,
        group: 0,
        deaths: Deaths::default(),
        quality: HashMap::new(),
        seen: HashMap::new(),
        boss_names: HashMap::new(),
        encounter_of: HashMap::new(),
        rule_lines: Vec::new(),
    };
    for (ms, code, f) in events {
        r.event(ms, code, f);
    }
    r.finish()
}

fn merge_drops(into: &mut Vec<DropRow>, from: Vec<DropRow>) {
    let mut seen: HashMap<String, [(u64, u64); 2]> = HashMap::new();
    for (side, rows) in [(0, &*into), (1, &from)] {
        for r in rows {
            let have = &mut seen.entry(r.npc.clone()).or_default()[side];
            *have = (have.0.max(r.kills), have.1.max(r.looted));
        }
    }
    for row in from {
        match into
            .iter_mut()
            .find(|r| r.npc == row.npc && r.item == row.item)
        {
            Some(r) => {
                r.drops += row.drops;
                r.quantity += row.quantity;
                if r.quality.is_none() {
                    r.quality = row.quality;
                }
            }
            None => into.push(row),
        }
    }
    for r in into.iter_mut() {
        if let Some([a, b]) = seen.get(&r.npc) {
            r.kills = a.0 + b.0;
            r.looted = a.1 + b.1;
        }
        r.rate = (r.looted > 0).then(|| r.drops as f64 / r.looted as f64);
    }
    into.sort_by(|x, y| y.drops.cmp(&x.drops).then(x.item.cmp(&y.item)));
}

impl Dungeon {
    fn absorb(&mut self, other: Dungeon) {
        if !other.name.is_empty() {
            self.name = other.name;
        }
        self.runs.extend(other.runs);
        self.runs.sort_by_key(|r| r.start);
        for b in other.bosses {
            match self.bosses.iter_mut().find(|x| x.encounter == b.encounter) {
                Some(x) => {
                    x.kills += b.kills;
                    x.wipes += b.wipes;
                    x.best_secs = match (x.best_secs, b.best_secs) {
                        (Some(a), Some(c)) => Some(a.min(c)),
                        (a, c) => a.or(c),
                    };
                    merge_drops(&mut x.loot, b.loot);
                    for r in &mut x.loot {
                        r.kills = x.kills.max(0) as u64;
                        r.looted = x.kills.max(0) as u64;
                        r.rate = (r.looted > 0).then(|| r.drops as f64 / r.looted as f64);
                    }
                }
                None => self.bosses.push(b),
            }
        }
        for c in other.creatures {
            match self.creatures.iter_mut().find(|x| x.npc == c.npc) {
                Some(x) => x.kills += c.kills,
                None => self.creatures.push(c),
            }
        }
        self.creatures
            .sort_by(|x, y| y.kills.cmp(&x.kills).then(x.npc.cmp(&y.npc)));
        let known = self.bosses.len() as i64;
        for r in &mut self.runs {
            r.complete = r.complete && r.bosses >= known;
        }
        merge_drops(&mut self.loot, other.loot);
        self.deaths += other.deaths;
        for p in other.kill_places {
            let near = self.kill_places.iter().position(|x| {
                x.npc == p.npc
                    && (x.x - p.x).abs() < PLACE_MERGE_RADIUS_TENTH_YARDS
                    && (x.y - p.y).abs() < PLACE_MERGE_RADIUS_TENTH_YARDS
            });
            match near {
                Some(i) => {
                    self.kill_places[i].n += p.n;
                    if self.kill_places[i].name.is_empty() {
                        self.kill_places[i].name = p.name;
                    }
                }
                None if self.kill_places.len() < MAX_KILL_PLACES_PER_DUNGEON => {
                    self.kill_places.push(p)
                }
                None => {}
            }
        }
    }
}

impl DungeonBook {
    /// One book from several characters' books: runs side by side, counts added.
    pub fn merge(books: Vec<DungeonBook>) -> DungeonBook {
        let mut out: BTreeMap<i64, Dungeon> = BTreeMap::new();
        for book in books {
            for d in book.dungeons {
                match out.get_mut(&d.instance) {
                    Some(have) => have.absorb(d),
                    None => {
                        out.insert(d.instance, d);
                    }
                }
            }
        }
        let mut dungeons: Vec<Dungeon> = out.into_values().collect();
        dungeons.sort_by(|a, b| {
            let last = |d: &Dungeon| d.runs.last().map_or(0, |r| r.start);
            last(b).cmp(&last(a)).then(a.instance.cmp(&b.instance))
        });
        DungeonBook { dungeons }
    }
}

pub const RUNS_HEADER: &str =
    "instance,name,kind,start,end,secs,bosses,kills,deaths,complete,group_size,level\n";

pub fn runs_csv(book: &DungeonBook) -> String {
    let mut s = String::from(RUNS_HEADER);
    for d in &book.dungeons {
        for r in &d.runs {
            s.push_str(&crate::tables::csv(&[
                d.instance.to_string(),
                d.name.clone(),
                d.kind.clone(),
                r.start.to_string(),
                r.end.to_string(),
                r.secs.to_string(),
                r.bosses.to_string(),
                r.kills.to_string(),
                r.deaths.to_string(),
                if r.complete { "1" } else { "0" }.to_string(),
                r.group_size.to_string(),
                r.level.to_string(),
            ]));
        }
    }
    s
}
