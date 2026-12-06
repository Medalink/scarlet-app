//! The Leveling tab's facts about one character, from one scan of its rows, and the website's figures of the
//! character's peers. With uploading off, or before this install has registered with the website, nothing here makes
//! a network request.

use crate::commands::{blocking, chosen_char, overview_of, with_store};
use crate::feats::registered_session;
use crate::leveling_eta::{afk_by_level, buffs_of};
use crate::leveling_options;
use crate::store::{Row, Store};
use scarlet::events::Deaths;
use scarlet::options_lua::{CAMP_WHEN, OptionsSet};
use scarlet::overview::{FALLBACK_CAP, TENT_COOLDOWN_SECS, TENT_POOL_SHARE, xp_to_reach};
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, HashMap, HashSet};
use tauri::AppHandle;

const BANDS: usize = 5;
const MINUTE_MS: i64 = 60_000;

/// Quests in the log that are ready to turn in, and the XP they reward (the latest `QT` line).
#[derive(Serialize)]
pub struct QuestsReady {
    count: i64,
    xp: i64,
    t: i64,
}

/// The addon's leveling options as it last reported them (the latest `XO` line); `applied` is the `made` stamp of the
/// `Options.lua` it last applied, 0 for none.
#[derive(Serialize)]
pub struct AddonOptions {
    bar: bool,
    pace: String,
    ticks: i64,
    summary: bool,
    danger: bool,
    tooltips: bool,
    remind_food: bool,
    remind_camp: bool,
    camp_when: String,
    applied: i64,
}

/// The XP earned in the last 15 and in the last 60 minutes played before the character's last line.
#[derive(Serialize, Default)]
pub struct Recent {
    xp15: i64,
    xp60: i64,
}

/// Kills of mobs of one colour against the player's level: how many, the XP they gave and the seconds of combat they
/// took (a fight's seconds split evenly among the kills you made in it). `LevelFacts::mobs` lists gray, green, yellow,
/// orange and red as the client's `GetRelativeDifficultyColor` (Blizzard's `DifficultyUtil.lua`) colours a mob: 5 or
/// more levels above is red (and a level the client hides), 3 or 4 orange, 4 below to 2 above yellow, green while it is
/// no further below than the level's `trivial_range`, gray beyond. On a level with no recorded `trivial_range`, green
/// holds the gray kills too. The mob's level is the one the last `NS` line before the kill gave, or the character's last
/// `NS` line of it when none came before; a mob no `NS` line gave a level for is left out.
#[derive(Serialize, Default, Clone)]
pub struct MobBand {
    kills: i64,
    xp: i64,
    fight: i64,
}

/// What one level held. Seconds are played time on the level; `solo` and `group` add up to the level's played seconds
/// the Overview shows for the sessions the addon recorded.
#[derive(Serialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct LevelFacts {
    level: i64,
    fight: i64,
    mount: i64,
    flight: i64,
    afk: i64,
    corpse: i64,
    rested_xp: i64,
    /// Seconds a Well Fed aura (the XP food's aura set, `docs/FORMAT.md` `A` row) was on while the level was played.
    food_secs: i64,
    /// Camp Tent top-ups: Boosted Rest (spell 1229451) gains on the level.
    tent_boosts: i64,
    /// The rested XP one Camp Tent top-up raises the pool to on this level; 0 past level 60.
    tent_top_up: i64,
    camp_visits: i64,
    camp_secs: i64,
    solo: i64,
    group: i64,
    solo_xp: i64,
    group_xp: i64,
    ilvl: Option<i64>,
    health: Option<i64>,
    hearths: i64,
    mobs: [MobBand; BANDS],
    /// How many levels below the player a mob stays green (the `ST` line's last field on this level); None before the
    /// addon recorded it.
    trivial_range: Option<i64>,
    quests_above: i64,
    quests_below: i64,
    quests_group: i64,
    quests_abandoned: i64,
}

/// The seconds, XP and deaths of one zone on one level.
#[derive(Serialize, Default)]
pub struct ZoneLevel {
    zone: String,
    level: i64,
    p: i64,
    x: i64,
    dd: i64,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Leveling {
    name: String,
    level: i64,
    cap: i64,
    at_cap: bool,
    preset: Option<String>,
    hardcore: bool,
    hearth: Option<String>,
    quests_ready: Option<QuestsReady>,
    options: Option<AddonOptions>,
    options_pending: bool,
    well_rested: bool,
    /// Seconds between two Camp Tent top-ups.
    tent_cooldown: i64,
    recent: Recent,
    levels: Vec<LevelFacts>,
    zones: Vec<ZoneLevel>,
}

fn level_need(level: i64) -> Option<i64> {
    let to = xp_to_reach(level + 1)?;
    Some(to - xp_to_reach(level).unwrap_or(0))
}

fn num(fields: &[String], at: usize) -> Option<i64> {
    fields.get(at)?.trim().parse().ok()
}

fn whole(fields: &[String], at: usize) -> Option<i64> {
    let v = fields.get(at)?.trim().parse::<f64>().ok()?;
    v.is_finite().then(|| v.round() as i64)
}

fn mob_level(fields: &[String]) -> Option<(i64, i64)> {
    Some((
        num(fields, 0)?,
        num(fields, 1).filter(|l| *l > 0 || *l == -1)?,
    ))
}

fn seconds(fields: &[String], at: usize) -> Option<f64> {
    fields
        .get(at)?
        .trim()
        .parse::<f64>()
        .ok()
        .map(|s| s.max(0.0))
}

fn flag(fields: &[String], at: usize) -> bool {
    matches!(fields.get(at).map(String::as_str), Some("1" | "true"))
}

fn text(fields: &[String], at: usize) -> String {
    fields.get(at).cloned().unwrap_or_default()
}

fn camp_when(fields: &[String], at: usize) -> String {
    let value = text(fields, at);
    if CAMP_WHEN.contains(&value.as_str()) {
        value
    } else {
        CAMP_WHEN[0].to_string()
    }
}

/// The leveling options the addon last reported on any character (the newest `XO` line), as a setting the app could
/// write; None before any was recorded.
pub fn reported_options(st: &Store) -> Option<OptionsSet> {
    let row = st
        .events
        .iter()
        .filter(|r| r.code == "XO")
        .max_by_key(|r| r.ms)?;
    let f = &row.fields;
    Some(OptionsSet {
        bar: flag(f, 0),
        pace: text(f, 1),
        ticks: num(f, 2).unwrap_or(0),
        summary: flag(f, 3),
        danger: flag(f, 4),
        tooltips: flag(f, 5),
        remind_food: flag(f, 7),
        remind_camp: flag(f, 8),
        camp_when: camp_when(f, 9),
    })
}

fn round_s(ms: i64) -> i64 {
    (ms + 500).div_euclid(1000)
}

const HIDDEN_LEVEL: i64 = i64::MAX;

fn colour(diff: i64, trivial_range: Option<i64>) -> usize {
    match diff {
        5.. => 4,
        3..=4 => 3,
        -4..=2 => 2,
        _ if trivial_range.is_none_or(|t| -diff <= t) => 1,
        _ => 0,
    }
}

#[derive(Default)]
struct Tally {
    kills: i64,
    xp: i64,
    fight: f64,
}

#[derive(Default)]
struct Spent {
    fight: f64,
    mount: f64,
    flight: f64,
    corpse: f64,
}

#[derive(Default)]
struct Session {
    ms: BTreeMap<i64, (i64, i64)>,
    zone_ms: BTreeMap<(i64, String), i64>,
}

struct Scan<'a> {
    npc_levels: &'a HashMap<i64, i64>,
    npc_seen: HashMap<i64, i64>,
    by_diff: BTreeMap<(i64, i64), Tally>,
    trivial_ranges: BTreeMap<i64, i64>,
    levels: BTreeMap<i64, LevelFacts>,
    spent: BTreeMap<i64, Spent>,
    zones: BTreeMap<(i64, String), ZoneLevel>,
    session: Session,
    level: i64,
    zone: String,
    grouped: bool,
    open: bool,
    charged: i64,
    last: i64,
    played_ms: i64,
    xp_marks: Vec<(i64, i64)>,
    mounted: Option<i64>,
    dead: Option<i64>,
    deaths: Deaths,
    fight_kills: Vec<i64>,
    ding: Option<i64>,
    seen_quests: HashSet<i64>,
    cap: Option<i64>,
    preset: Option<String>,
    hardcore: bool,
    hearth: Option<String>,
    ready: Option<QuestsReady>,
    options: Option<AddonOptions>,
}

impl<'a> Scan<'a> {
    fn new(npc_levels: &'a HashMap<i64, i64>) -> Self {
        Scan {
            npc_levels,
            npc_seen: HashMap::new(),
            by_diff: BTreeMap::new(),
            trivial_ranges: BTreeMap::new(),
            levels: BTreeMap::new(),
            spent: BTreeMap::new(),
            zones: BTreeMap::new(),
            session: Session::default(),
            level: 0,
            zone: String::new(),
            grouped: false,
            open: false,
            charged: 0,
            last: 0,
            played_ms: 0,
            xp_marks: Vec::new(),
            mounted: None,
            dead: None,
            deaths: Deaths::default(),
            fight_kills: Vec::new(),
            ding: None,
            seen_quests: HashSet::new(),
            cap: None,
            preset: None,
            hardcore: false,
            hearth: None,
            ready: None,
            options: None,
        }
    }

    fn facts(&mut self, level: i64) -> &mut LevelFacts {
        self.levels.entry(level).or_insert_with(|| LevelFacts {
            level,
            ..LevelFacts::default()
        })
    }

    fn here(&mut self) -> Option<&mut LevelFacts> {
        let level = self.level;
        (level > 0).then(|| self.facts(level))
    }

    fn spent_here(&mut self) -> Option<&mut Spent> {
        (self.level > 0).then(|| self.spent.entry(self.level).or_default())
    }

    fn zone_here(&mut self) -> Option<&mut ZoneLevel> {
        if self.level <= 0 || self.zone.is_empty() {
            return None;
        }
        let (level, zone) = (self.level, self.zone.clone());
        Some(
            self.zones
                .entry((level, zone.clone()))
                .or_insert_with(|| ZoneLevel {
                    zone,
                    level,
                    ..ZoneLevel::default()
                }),
        )
    }

    fn diff_of_npc(&self, npc: i64) -> Option<i64> {
        let mob = *self
            .npc_seen
            .get(&npc)
            .or_else(|| self.npc_levels.get(&npc))?;
        (self.level > 0).then(|| {
            if mob < 0 {
                HIDDEN_LEVEL
            } else {
                mob - self.level
            }
        })
    }

    fn tally(&mut self, diff: i64) -> &mut Tally {
        self.by_diff.entry((self.level, diff)).or_default()
    }

    fn charge(&mut self, ms: i64) {
        let dt = (ms - self.charged).max(0);
        self.charged = self.charged.max(ms);
        if !self.open || dt == 0 || self.level <= 0 {
            return;
        }
        let alone = !self.grouped;
        let slot = self.session.ms.entry(self.level).or_default();
        slot.0 += dt;
        if alone {
            slot.1 += dt;
        }
        if !self.zone.is_empty() {
            *self
                .session
                .zone_ms
                .entry((self.level, self.zone.clone()))
                .or_default() += dt;
        }
        self.played_ms += dt;
    }

    fn start(&mut self, ms: i64, f: &[String]) {
        if self.open {
            self.finish(self.last);
        }
        if let Some(level) = num(f, 3).filter(|l| *l > 0) {
            self.level = level;
            self.facts(level);
        }
        if let Some(cap) = num(f, 13).filter(|c| *c > 0) {
            self.cap = Some(cap);
        }
        self.open = true;
        self.charged = ms;
        self.zone.clear();
        self.grouped = false;
        self.ding = None;
        self.fight_kills.clear();
    }

    fn finish(&mut self, end: i64) {
        if !self.open {
            return;
        }
        self.charge(end);
        if let Some(from) = self.mounted.take()
            && let Some(s) = self.spent_here()
        {
            s.mount += (end - from).max(0) as f64 / 1000.0;
        }
        if let Some(from) = self.dead.take()
            && let Some(s) = self.spent_here()
        {
            s.corpse += (end - from).max(0) as f64 / 1000.0;
        }
        let session = std::mem::take(&mut self.session);
        for (level, (total, alone)) in session.ms {
            let total = round_s(total);
            let alone = round_s(alone).min(total);
            let f = self.facts(level);
            f.solo += alone;
            f.group += total - alone;
        }
        for ((level, zone), ms) in session.zone_ms {
            self.zones
                .entry((level, zone.clone()))
                .or_insert_with(|| ZoneLevel {
                    zone,
                    level,
                    ..ZoneLevel::default()
                })
                .p += round_s(ms);
        }
        self.open = false;
    }

    fn row(&mut self, r: &Row) {
        let f = r.fields.as_slice();
        match r.code.as_str() {
            "S" => self.start(r.ms, f),
            "ES" => self.finish(r.ms),
            code => {
                self.charge(r.ms);
                self.event(r.ms, code, f);
            }
        }
        self.last = r.ms;
    }

    fn event(&mut self, ms: i64, code: &str, f: &[String]) {
        match code {
            "L" => {
                if let Some(level) = num(f, 0).filter(|l| *l > 0) {
                    self.level = level;
                    self.facts(level);
                    self.ding = Some(level);
                }
            }
            "Z" => {
                if let Some(zone) = f.get(4).filter(|z| !z.is_empty()) {
                    self.zone.clone_from(zone);
                }
            }
            "X" => self.gained(f),
            "XR" => {
                let amount = num(f, 0).unwrap_or(0);
                if let Some(l) = self.here() {
                    l.rested_xp += amount;
                }
            }
            "NS" => {
                if let Some((npc, level)) = mob_level(f) {
                    self.npc_seen.insert(npc, level);
                }
            }
            "K" => self.killed(f),
            "F" => self.fought(f),
            "MO" => self.mount(ms, f),
            "T" => {
                if f.first().map(String::as_str) == Some("0") {
                    let s = seconds(f, 4).unwrap_or(0.0);
                    if let Some(spent) = self.spent_here() {
                        spent.flight += s;
                    }
                }
            }
            "D" => {
                if self.deaths.died(ms) {
                    self.dead = Some(ms);
                    if let Some(z) = self.zone_here() {
                        z.dd += 1;
                    }
                }
            }
            "U" => {
                if let Some(from) = self.dead.take()
                    && let Some(s) = self.spent_here()
                {
                    s.corpse += (ms - from).max(0) as f64 / 1000.0;
                }
            }
            "GP" => self.grouped = flag(f, 0),
            "ST" => self.snapshot(f),
            "TE" => {
                if f.first().map(String::as_str) == Some("i")
                    && let Some(l) = self.here()
                {
                    l.hearths += 1;
                }
            }
            "QI" => self.quest_seen(f),
            "Q" => {
                if f.first().map(String::as_str) == Some("3")
                    && let Some(l) = self.here()
                {
                    l.quests_abandoned += 1;
                }
            }
            "GR" => {
                self.preset = Some(text(f, 0)).filter(|p| !p.is_empty());
                self.hardcore = flag(f, 1);
            }
            "HB" => self.hearth = Some(text(f, 0)).filter(|p| !p.is_empty()),
            "QT" => {
                self.ready = Some(QuestsReady {
                    count: num(f, 0).unwrap_or(0),
                    xp: num(f, 1).unwrap_or(0),
                    t: ms.div_euclid(1000),
                });
            }
            "XO" => {
                self.options = Some(AddonOptions {
                    bar: flag(f, 0),
                    pace: text(f, 1),
                    ticks: num(f, 2).unwrap_or(0),
                    summary: flag(f, 3),
                    danger: flag(f, 4),
                    tooltips: flag(f, 5),
                    remind_food: flag(f, 7),
                    remind_camp: flag(f, 8),
                    camp_when: camp_when(f, 9),
                    applied: num(f, 6).unwrap_or(0),
                });
            }
            _ => {}
        }
    }

    fn gained(&mut self, f: &[String]) {
        let amount = num(f, 0).unwrap_or(0);
        let grouped = self.grouped;
        let diff = (f.get(3).map(String::as_str) == Some("k"))
            .then(|| num(f, 4).and_then(|npc| self.diff_of_npc(npc)))
            .flatten();
        if let Some(l) = self.here() {
            if grouped {
                l.group_xp += amount;
            } else {
                l.solo_xp += amount;
            }
        }
        if let Some(d) = diff {
            self.tally(d).xp += amount;
        }
        if let Some(z) = self.zone_here() {
            z.x += amount;
        }
        self.xp_marks.push((self.played_ms, amount));
    }

    fn killed(&mut self, f: &[String]) {
        let Some(diff) = num(f, 0).and_then(|npc| self.diff_of_npc(npc)) else {
            return;
        };
        self.tally(diff).kills += 1;
        if matches!(num(f, 1), Some(1 | 2)) {
            self.fight_kills.push(diff);
        }
    }

    fn fought(&mut self, f: &[String]) {
        match f.first().map(String::as_str) {
            Some("1") => self.fight_kills.clear(),
            Some("0") => {
                let s = seconds(f, 1).unwrap_or(0.0);
                let kills = std::mem::take(&mut self.fight_kills);
                if let Some(spent) = self.spent_here() {
                    spent.fight += s;
                }
                if self.level > 0 {
                    for diff in &kills {
                        self.tally(*diff).fight += s / kills.len() as f64;
                    }
                }
            }
            _ => {}
        }
    }

    fn mount(&mut self, ms: i64, f: &[String]) {
        match f.first().map(String::as_str) {
            Some("1") => {
                self.mounted.get_or_insert(ms);
            }
            Some("0") => {
                let from = self.mounted.take();
                let s = seconds(f, 3)
                    .or_else(|| from.map(|from| (ms - from).max(0) as f64 / 1000.0))
                    .unwrap_or(0.0);
                if let Some(spent) = self.spent_here() {
                    spent.mount += s;
                }
            }
            _ => {}
        }
    }

    fn snapshot(&mut self, f: &[String]) {
        let Some(level) = num(f, 0).filter(|l| *l > 0) else {
            return;
        };
        let at_ding = self.ding == Some(level);
        let ilvl = whole(f, 10).filter(|v| *v > 0);
        let health = whole(f, 8).filter(|v| *v > 0);
        if let Some(range) = num(f, 11).filter(|r| *r >= 0) {
            self.trivial_ranges.insert(level, range);
        }
        let facts = self.facts(level);
        if at_ding || (facts.ilvl.is_none() && facts.health.is_none()) {
            facts.ilvl = ilvl;
            facts.health = health;
        }
        if at_ding {
            self.ding = None;
        }
    }

    fn quest_seen(&mut self, f: &[String]) {
        let Some(id) = num(f, 0) else { return };
        if !self.seen_quests.insert(id) {
            return;
        }
        let level = self.level;
        let quest = num(f, 1).filter(|q| *q > 0);
        let group = num(f, 5).is_some_and(|g| g > 1);
        if let Some(l) = self.here() {
            match quest.map(|q| q.cmp(&level)) {
                Some(std::cmp::Ordering::Greater) => l.quests_above += 1,
                Some(std::cmp::Ordering::Less) => l.quests_below += 1,
                _ => {}
            }
            if group {
                l.quests_group += 1;
            }
        }
    }
}

fn rows_of(st: &Store, ch: u32) -> Vec<&Row> {
    st.events.iter().filter(|r| r.ch == ch).collect()
}

fn npc_levels(rows: &[&Row]) -> HashMap<i64, i64> {
    rows.iter()
        .filter(|r| r.code == "NS")
        .filter_map(|r| mob_level(&r.fields))
        .collect()
}

fn recent_xp(marks: &[(i64, i64)], played_ms: i64, minutes: i64) -> i64 {
    marks
        .iter()
        .filter(|(at, _)| played_ms - at <= minutes * MINUTE_MS)
        .map(|(_, xp)| xp)
        .sum()
}

fn leveling_of(st: &Store, ch: u32, made: i64) -> Leveling {
    let rows = rows_of(st, ch);
    let npcs = npc_levels(&rows);
    let afk = afk_by_level(rows.iter().copied());
    let buffs = buffs_of(rows.iter().copied());
    let mut scan = Scan::new(&npcs);
    for r in &rows {
        scan.row(r);
    }
    scan.finish(scan.last);
    let cap = scan
        .cap
        .or_else(|| overview_of(st, ch).and_then(|(_, ov)| ov.cap_level()))
        .unwrap_or(FALLBACK_CAP);
    let at_cap = scan.level >= cap;
    let levels: Vec<LevelFacts> = std::mem::take(&mut scan.levels)
        .into_iter()
        .map(|(level, mut f)| {
            f.afk = u32::try_from(level)
                .ok()
                .and_then(|l| afk.get(&l).copied())
                .unwrap_or(0);
            if let Some(s) = scan.spent.get(&level) {
                f.fight = s.fight.round() as i64;
                f.mount = s.mount.round() as i64;
                f.flight = s.flight.round() as i64;
                f.corpse = s.corpse.round() as i64;
            }
            if let Some(b) = u32::try_from(level).ok().and_then(|l| buffs.levels.get(&l)) {
                f.food_secs = b.food_secs;
                f.tent_boosts = b.tent_boosts;
                f.camp_visits = b.camp_visits;
                f.camp_secs = b.camp_secs;
            }
            f.tent_top_up =
                level_need(level).map_or(0, |need| (TENT_POOL_SHARE * need as f64).round() as i64);
            f.trivial_range = scan.trivial_ranges.get(&level).copied();
            let mut fight = [0.0; BANDS];
            for ((_, diff), t) in scan.by_diff.range((level, i64::MIN)..=(level, i64::MAX)) {
                let c = colour(*diff, f.trivial_range);
                f.mobs[c].kills += t.kills;
                f.mobs[c].xp += t.xp;
                fight[c] += t.fight;
            }
            for (band, secs) in f.mobs.iter_mut().zip(fight) {
                band.fight = secs.round() as i64;
            }
            f
        })
        .collect();
    let applied = scan.options.as_ref().map_or(0, |o| o.applied);
    Leveling {
        name: st.chars.get(ch as usize).cloned().unwrap_or_default(),
        level: scan.level,
        cap,
        at_cap,
        preset: scan.preset.take(),
        hardcore: scan.hardcore,
        hearth: scan.hearth.take(),
        quests_ready: scan.ready.take().filter(|_| !at_cap),
        options_pending: made > applied,
        well_rested: buffs.well_rested,
        tent_cooldown: TENT_COOLDOWN_SECS as i64,
        options: scan.options.take(),
        recent: Recent {
            xp15: recent_xp(&scan.xp_marks, scan.played_ms, 15),
            xp60: recent_xp(&scan.xp_marks, scan.played_ms, 60),
        },
        levels,
        zones: std::mem::take(&mut scan.zones).into_values().collect(),
    }
}

/// The facts of the chosen character's levels; None when the character is unknown.
#[tauri::command]
pub async fn leveling(app: AppHandle, ch: Option<String>) -> Option<Leveling> {
    let made = leveling_options::made(&app);
    blocking(move || {
        with_store(&app, |st| {
            let c = chosen_char(st, ch)?;
            Some(leveling_of(st, c, made))
        })
    })
    .await
}

/// Where a character stands toward a level: the XP it has earned since level 1, the XP reaching the level takes, and
/// when it got there (epoch milliseconds). None for a level outside 2 to 60.
pub fn toward(st: &Store, ch: u32, goal: i64) -> Option<(i64, i64, Option<i64>)> {
    let target = xp_to_reach(goal)?;
    let (mut level, mut bar, mut reached) = (0i64, 0i64, None);
    for r in rows_of(st, ch) {
        let f = r.fields.as_slice();
        match r.code.as_str() {
            "S" => {
                if let Some(l) = num(f, 3).filter(|l| *l > 0) {
                    match num(f, 10) {
                        Some(xp) => bar = xp,
                        None if l != level => bar = 0,
                        None => {}
                    }
                    level = l;
                }
            }
            "L" => {
                if let Some(l) = num(f, 0).filter(|l| *l > 0) {
                    level = l;
                    bar = 0;
                    if l >= goal && reached.is_none() {
                        reached = Some(r.ms);
                    }
                }
            }
            "X" => bar = num(f, 1).unwrap_or(bar),
            _ => {}
        }
    }
    let current = if level >= goal {
        target
    } else {
        (xp_to_reach(level).unwrap_or(0) + bar).min(target)
    };
    Some((current, target, reached))
}

/// What the peers figures draw from.
#[derive(Serialize)]
#[serde(tag = "state", rename_all = "snake_case")]
pub enum PeersState {
    /// Uploading is off, or this install has not registered with the website.
    Off,
    /// The website has nothing for the character.
    None,
    /// The website's answer for the character, as it gave it.
    Peers {
        peers: Value,
    },
    Error {
        message: String,
    },
}

/// The website's leveling figures of one character of this install, as it answered.
#[tauri::command]
pub async fn leveling_peers(character: String) -> PeersState {
    blocking(move || {
        let mut sess = match registered_session() {
            Ok(Some(sess)) => sess,
            Ok(None) => return PeersState::Off,
            Err(message) => return PeersState::Error { message },
        };
        match sess.levelling(&character) {
            Ok(v) if v.get("character").is_some_and(Value::is_null) => PeersState::None,
            Ok(peers) => PeersState::Peers { peers },
            Err(e) => PeersState::Error {
                message: e.to_string(),
            },
        }
    })
    .await
}
