//! The Ledger view: a question about the player's own history, asked as a subject, filters, a grouping and a sort.

use crate::commands::{blocking, with_store};
use crate::session_groups::{self, SessionMode};
use crate::store::{Row as Event, Store};
use chrono::{Datelike, Local, NaiveDate, TimeZone};
use scarlet::events::{Deaths, environmental_killer, name_key};
use scarlet::overview::{Ev, repair_transfers};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use tauri::AppHandle;

const FACT_ROWS: usize = 500;
const MOST_ROWS: usize = 5000;
const OPTIONS_SHOWN: usize = 200;
const DEATH_RECAP_MS: i64 = 15_000;
const QUALITIES: [&str; 6] = ["poor", "common", "uncommon", "rare", "epic", "legendary"];
const METERS: [(&str, &str, &str); 6] = [
    ("d", "Damage done", "Damage"),
    ("h", "Healing done", "Healing"),
    ("t", "Damage taken", "Damage taken"),
    ("a", "Absorbs", "Absorbed"),
    ("i", "Interrupts", "Interrupts"),
    ("x", "Dispels", "Dispels"),
];
const DEFAULT_METER: &str = "d";

/// What a query is about: one table of the history.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Subject {
    Loot,
    Kills,
    Deaths,
    Fights,
    Runs,
    Quests,
    Money,
    Experience,
    Crafts,
}

/// What a row's value counts.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ValueKind {
    Copper,
    Xp,
    Damage,
    Seconds,
    Count,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FilterKind {
    Item,
    MinQuality,
    Creature,
    Zone,
    Member,
    Environmental,
    Meter,
    Level,
    Dates,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GroupBy {
    Item,
    Creature,
    Zone,
    Day,
    Run,
    Member,
    Killer,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SortBy {
    Count,
    Value,
    Time,
    PerSecond,
}

/// One subject of the table: the event codes it reads and the filters, groupings and sorts that make sense for it.
#[derive(Serialize)]
pub struct SubjectSpec {
    pub key: Subject,
    pub label: &'static str,
    #[serde(skip)]
    pub codes: &'static [&'static str],
    pub value: ValueKind,
    pub filters: &'static [FilterKind],
    pub groups: &'static [GroupBy],
    pub sorts: &'static [SortBy],
}

use FilterKind as F;
use GroupBy as G;
use SortBy as S;

pub static SUBJECTS: [SubjectSpec; 9] = [
    SubjectSpec {
        key: Subject::Loot,
        label: "Loot",
        codes: &["O", "IQ"],
        value: ValueKind::Count,
        filters: &[F::Item, F::MinQuality, F::Zone, F::Level, F::Dates],
        groups: &[G::Item, G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Count],
    },
    SubjectSpec {
        key: Subject::Kills,
        label: "Kills",
        codes: &["K"],
        value: ValueKind::Count,
        filters: &[F::Creature, F::Zone, F::Level, F::Dates],
        groups: &[G::Creature, G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Count],
    },
    SubjectSpec {
        key: Subject::Deaths,
        label: "Deaths",
        codes: &["D", "DR"],
        value: ValueKind::Count,
        filters: &[F::Creature, F::Environmental, F::Zone, F::Level, F::Dates],
        groups: &[G::Killer, G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Count],
    },
    SubjectSpec {
        key: Subject::Fights,
        label: "Fights",
        codes: &["DM"],
        value: ValueKind::Damage,
        filters: &[F::Meter, F::Zone, F::Level, F::Dates],
        groups: &[G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Value, S::PerSecond, S::Count],
    },
    SubjectSpec {
        key: Subject::Runs,
        label: "Runs",
        codes: &["GM"],
        value: ValueKind::Seconds,
        filters: &[F::Member, F::Zone, F::Dates],
        groups: &[G::Member, G::Zone, G::Day],
        sorts: &[S::Time, S::Value, S::Count],
    },
    SubjectSpec {
        key: Subject::Quests,
        label: "Quests",
        codes: &["Q"],
        value: ValueKind::Xp,
        filters: &[F::Zone, F::Level, F::Dates],
        groups: &[G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Value, S::Count],
    },
    SubjectSpec {
        key: Subject::Money,
        label: "Money",
        codes: &["M"],
        value: ValueKind::Copper,
        filters: &[F::Zone, F::Level, F::Dates],
        groups: &[G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Value, S::Count],
    },
    SubjectSpec {
        key: Subject::Experience,
        label: "Experience",
        codes: &["X"],
        value: ValueKind::Xp,
        filters: &[F::Creature, F::Zone, F::Level, F::Dates],
        groups: &[G::Creature, G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Value, S::Count],
    },
    SubjectSpec {
        key: Subject::Crafts,
        label: "Crafts",
        codes: &["CR"],
        value: ValueKind::Count,
        filters: &[F::Item, F::Zone, F::Level, F::Dates],
        groups: &[G::Item, G::Zone, G::Day, G::Run],
        sorts: &[S::Time, S::Count],
    },
];

impl Subject {
    pub fn spec(self) -> &'static SubjectSpec {
        SUBJECTS
            .iter()
            .find(|s| s.key == self)
            .unwrap_or(&SUBJECTS[0])
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum Filter {
    Item {
        text: String,
    },
    /// Loot of this quality or better, or of exactly this quality; an item with no quality on record never matches.
    MinQuality {
        quality: i64,
        #[serde(default)]
        exact: bool,
    },
    Creature {
        text: String,
    },
    Zone {
        zone: String,
    },
    Member {
        member: String,
    },
    Environmental {
        kind: String,
    },
    Meter {
        meter: String,
    },
    Level {
        min: Option<i64>,
        max: Option<i64>,
    },
    Dates {
        from: Option<i64>,
        to: Option<i64>,
    },
    MinCount {
        count: i64,
    },
}

impl Filter {
    fn kind(&self) -> Option<FilterKind> {
        Some(match self {
            Filter::Item { .. } => F::Item,
            Filter::MinQuality { .. } => F::MinQuality,
            Filter::Creature { .. } => F::Creature,
            Filter::Zone { .. } => F::Zone,
            Filter::Member { .. } => F::Member,
            Filter::Environmental { .. } => F::Environmental,
            Filter::Meter { .. } => F::Meter,
            Filter::Level { .. } => F::Level,
            Filter::Dates { .. } => F::Dates,
            Filter::MinCount { .. } => return None,
        })
    }
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Sort {
    pub by: SortBy,
    pub desc: bool,
}

impl Default for Sort {
    fn default() -> Self {
        Sort {
            by: SortBy::Time,
            desc: true,
        }
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Query {
    pub ch: Option<String>,
    pub subject: Subject,
    #[serde(default)]
    pub filters: Vec<Filter>,
    #[serde(default)]
    pub group: Option<GroupBy>,
    #[serde(default)]
    pub sort: Sort,
    #[serde(default)]
    pub limit: Option<usize>,
}

#[derive(Serialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Row {
    Fact {
        ms: i64,
        who: String,
        zone: String,
        text: String,
        count: i64,
        value: i64,
        rate: f64,
    },
    Group {
        label: String,
        count: i64,
        value: i64,
        rate: f64,
        first: i64,
        last: i64,
    },
}

#[derive(Serialize)]
pub struct LedgerResult {
    pub rows: Vec<Row>,
    /// How many rows the question has, before the first `limit` of them were kept.
    pub rows_total: usize,
    pub total_count: i64,
    pub total_value: i64,
    pub value_kind: ValueKind,
    /// What the value is called when it depends on the query: the meter a fights query adds up.
    pub value_name: Option<&'static str>,
}

#[derive(Serialize, Default)]
pub struct Options {
    zones: Vec<String>,
    members: Vec<String>,
    creatures: Vec<String>,
    killers: Vec<String>,
    environmental: Vec<String>,
}

#[derive(Serialize)]
pub struct Schema {
    subjects: &'static [SubjectSpec],
    meters: Vec<[&'static str; 3]>,
    qualities: &'static [&'static str],
}

#[derive(Default)]
struct Interner {
    list: Vec<String>,
    index: HashMap<String, u32>,
}

impl Interner {
    fn new() -> Self {
        let mut strings = Self::default();
        strings.intern("");
        strings
    }

    fn intern(&mut self, s: &str) -> u32 {
        if let Some(i) = self.index.get(s) {
            return *i;
        }
        let i = self.list.len() as u32;
        self.list.push(s.to_string());
        self.index.insert(s.to_string(), i);
        i
    }

    fn get(&self, i: u32) -> &str {
        self.list.get(i as usize).map_or("", String::as_str)
    }
}

struct NameBook<'a> {
    st: &'a Store,
    cache: HashMap<(char, i64), String>,
}

impl NameBook<'_> {
    fn shown(&mut self, kind: char, id: i64) -> &str {
        let st = self.st;
        self.cache.entry((kind, id)).or_insert_with(|| {
            st.names
                .get(&name_key(kind, &id.to_string()))
                .cloned()
                .unwrap_or_else(|| {
                    let word = match kind {
                        'i' => "Item",
                        'q' => "Quest",
                        _ => "Creature",
                    };
                    format!("{word} {id}")
                })
        })
    }
}

#[derive(Default)]
struct Raw {
    ms: i64,
    ch: u32,
    zone: u32,
    level: i64,
    id: i64,
    count: i64,
    value: i64,
    secs: i64,
    rate: f64,
    tag: u32,
    env: u32,
    members: Vec<u32>,
}

#[derive(Clone, Copy, Default)]
struct CharState {
    zone: u32,
    level: i64,
    death: Option<(usize, i64)>,
}

struct Plan {
    items: Vec<String>,
    creatures: Vec<String>,
    zones: Vec<String>,
    members: Vec<String>,
    environmental: Vec<String>,
    meters: Vec<String>,
    qualities: Vec<(i64, bool)>,
    level: (i64, i64),
    dates: (i64, i64),
    min_count: i64,
}

impl Plan {
    fn of(spec: &SubjectSpec, filters: &[Filter]) -> Plan {
        let mut plan = Plan {
            items: Vec::new(),
            creatures: Vec::new(),
            zones: Vec::new(),
            members: Vec::new(),
            environmental: Vec::new(),
            meters: Vec::new(),
            qualities: Vec::new(),
            level: (i64::MIN, i64::MAX),
            dates: (i64::MIN, i64::MAX),
            min_count: 0,
        };
        for filter in filters {
            if filter.kind().is_some_and(|k| !spec.filters.contains(&k)) {
                continue;
            }
            match filter {
                Filter::Item { text } => plan.items.push(text.trim().to_lowercase()),
                Filter::MinQuality { quality, exact } => plan.qualities.push((*quality, *exact)),
                Filter::Creature { text } => plan.creatures.push(text.trim().to_lowercase()),
                Filter::Zone { zone } => plan.zones.push(zone.trim().to_lowercase()),
                Filter::Member { member } => plan.members.push(member.trim().to_lowercase()),
                Filter::Environmental { kind } => {
                    plan.environmental.push(kind.trim().to_lowercase());
                }
                Filter::Meter { meter } => plan.meters.push(meter.trim().to_lowercase()),
                Filter::Level { min, max } => {
                    plan.level.0 = plan.level.0.max(min.unwrap_or(i64::MIN));
                    plan.level.1 = plan.level.1.min(max.unwrap_or(i64::MAX));
                }
                Filter::Dates { from, to } => {
                    plan.dates.0 = plan.dates.0.max(from.unwrap_or(i64::MIN));
                    plan.dates.1 = plan.dates.1.min(to.unwrap_or(i64::MAX));
                }
                Filter::MinCount { count } => plan.min_count = plan.min_count.max(*count),
            }
        }
        if spec.key == Subject::Fights && plan.meters.is_empty() {
            plan.meters.push(DEFAULT_METER.to_string());
        }
        plan
    }

    fn value_name(&self, spec: &SubjectSpec) -> Option<&'static str> {
        if spec.key != Subject::Fights {
            return None;
        }
        let meter = self.meters.first()?;
        METERS.iter().find(|m| m.0 == meter).map(|m| m.2)
    }
}

fn field(f: &[String], i: usize) -> &str {
    f.get(i).map_or("", String::as_str)
}

fn int(f: &[String], i: usize) -> Option<i64> {
    let text = field(f, i).trim();
    text.parse::<i64>()
        .ok()
        .or_else(|| text.parse::<f64>().ok().map(|v| v.round() as i64))
}

fn local_day(ms: i64) -> NaiveDate {
    Local
        .timestamp_millis_opt(ms)
        .single()
        .map_or(NaiveDate::MIN, |t| t.date_naive())
}

fn day_label(day: i32) -> String {
    NaiveDate::from_num_days_from_ce_opt(day)
        .map_or_else(String::new, |d| d.format("%Y-%m-%d").to_string())
}

fn per_second(value: i64, secs: i64) -> f64 {
    if secs > 0 {
        value as f64 / secs as f64
    } else {
        0.0
    }
}

fn recorded(f: &[String], i: usize) -> Option<f64> {
    field(f, i)
        .trim()
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}

fn by_rate(rate: f64) -> i64 {
    (rate * 100.0).round() as i64
}

struct Pass<'a> {
    st: &'a Store,
    spec: &'static SubjectSpec,
    scope: Option<u32>,
    strings: Interner,
    names: NameBook<'a>,
    raws: Vec<Raw>,
    quality: HashMap<i64, i64>,
    state: Vec<CharState>,
    gates: Vec<Deaths>,
    moved: Vec<HashMap<usize, i64>>,
    seen: Vec<usize>,
    joined: Vec<(i64, u32, u32)>,
    runs: Vec<(i64, i64)>,
}

impl<'a> Pass<'a> {
    fn new(st: &'a Store, subject: Subject, scope: Option<u32>) -> Pass<'a> {
        Pass {
            st,
            spec: subject.spec(),
            scope,
            strings: Interner::new(),
            names: NameBook {
                st,
                cache: HashMap::new(),
            },
            raws: Vec::new(),
            quality: HashMap::new(),
            state: vec![CharState::default(); st.chars.len()],
            gates: Vec::new(),
            moved: Vec::new(),
            seen: Vec::new(),
            joined: Vec::new(),
            runs: Vec::new(),
        }
    }

    fn begin(&mut self) {
        match self.spec.key {
            Subject::Deaths => self.gates.resize_with(self.st.chars.len(), Deaths::default),
            Subject::Money => self.find_transfers(),
            _ => {}
        }
    }

    fn finish(&mut self) {
        if self.spec.key == Subject::Runs {
            self.read_runs();
        }
    }

    fn walk(&mut self) {
        let st = self.st;
        self.begin();
        for event in &st.events {
            self.read(event);
        }
        self.finish();
    }

    fn find_transfers(&mut self) {
        let st = self.st;
        let own = st.own_names();
        let mut lines: Vec<Vec<Ev<'_>>> = vec![Vec::new(); st.chars.len()];
        for event in &st.events {
            if self.scope.is_some_and(|c| c != event.ch) {
                continue;
            }
            if let Some(list) = lines.get_mut(event.ch as usize) {
                list.push((event.ms, event.code.as_str(), event.fields.as_slice()));
            }
        }
        self.moved = lines
            .iter()
            .zip(&st.chars)
            .map(|(list, me)| repair_transfers(list, me, &own))
            .collect();
        self.seen = vec![0; st.chars.len()];
    }

    fn push(&mut self, event: &Event, mut raw: Raw) -> Option<usize> {
        let state = self.state.get(event.ch as usize)?;
        raw.ms = event.ms;
        raw.ch = event.ch;
        raw.zone = state.zone;
        raw.level = state.level;
        self.raws.push(raw);
        Some(self.raws.len() - 1)
    }

    fn read(&mut self, event: &Event) {
        let f = event.fields.as_slice();
        let code = event.code.as_str();
        if code == "IQ" && self.spec.key == Subject::Loot {
            if let (Some(id), Some(quality)) = (int(f, 0), int(f, 1)) {
                self.quality.insert(id, quality);
            }
            return;
        }
        if self.scope.is_some_and(|c| c != event.ch) {
            return;
        }
        let at = event.ch as usize;
        let line = self.seen.get_mut(at).map(|n| {
            *n += 1;
            *n - 1
        });
        match code {
            "Z" => {
                let zone = self.strings.intern(field(f, 4));
                if let Some(state) = self.state.get_mut(at) {
                    state.zone = zone;
                }
                return;
            }
            "S" | "L" => {
                let level = int(f, if code == "S" { 3 } else { 0 });
                if let (Some(state), Some(level)) = (self.state.get_mut(at), level) {
                    state.level = level;
                }
                return;
            }
            _ => {}
        }
        if !self.spec.codes.contains(&code) {
            return;
        }
        match (self.spec.key, code) {
            (Subject::Loot, "O") | (Subject::Crafts, "CR") => {
                if let Some(id) = int(f, 0) {
                    self.push(
                        event,
                        Raw {
                            id,
                            count: int(f, 1).unwrap_or(1).max(1),
                            ..Raw::default()
                        },
                    );
                }
            }
            (Subject::Kills, "K") => {
                if let Some(id) = int(f, 0) {
                    self.push(
                        event,
                        Raw {
                            id,
                            count: 1,
                            ..Raw::default()
                        },
                    );
                }
            }
            (Subject::Deaths, "D") => {
                if !self.gates.get_mut(at).is_some_and(|g| g.died(event.ms)) {
                    return;
                }
                let made = self.push(
                    event,
                    Raw {
                        count: 1,
                        ..Raw::default()
                    },
                );
                if let Some(state) = self.state.get_mut(at) {
                    state.death = made.map(|i| (i, event.ms));
                }
            }
            (Subject::Deaths, "DR") => self.read_blow(event),
            (Subject::Fights, "DM") => {
                let total = int(f, 1).unwrap_or(0);
                let said = recorded(f, 2).filter(|p| *p > 0.0);
                let mut secs = int(f, 3).unwrap_or(0);
                if secs == 0 {
                    secs = said.map_or(0, |p| (total as f64 / p).round() as i64);
                }
                let tag = self.strings.intern(&field(f, 0).to_lowercase());
                self.push(
                    event,
                    Raw {
                        value: total,
                        secs,
                        rate: said.unwrap_or_else(|| per_second(total, secs)),
                        count: 1,
                        tag,
                        ..Raw::default()
                    },
                );
            }
            (Subject::Runs, "GM") => {
                if field(f, 0) == "1" && !field(f, 1).is_empty() {
                    let name = self.strings.intern(field(f, 1));
                    self.joined.push((event.ms, event.ch, name));
                }
            }
            (Subject::Quests, "Q") => {
                if field(f, 0) == "2"
                    && let Some(id) = int(f, 1)
                {
                    self.push(
                        event,
                        Raw {
                            id,
                            count: 1,
                            value: int(f, 2).unwrap_or(0),
                            ..Raw::default()
                        },
                    );
                }
            }
            (Subject::Money, "M") => {
                let moved = int(f, 1)
                    .filter(|t| *t != 0)
                    .or_else(|| line.and_then(|i| self.moved.get(at)?.get(&i).copied()));
                let net = int(f, 0).unwrap_or(0) - moved.unwrap_or(0);
                if net != 0 {
                    self.push(
                        event,
                        Raw {
                            count: 1,
                            value: net,
                            ..Raw::default()
                        },
                    );
                }
            }
            (Subject::Experience, "X") => {
                let tag = self.strings.intern(field(f, 3));
                self.push(
                    event,
                    Raw {
                        id: int(f, 4).unwrap_or(0),
                        count: 1,
                        value: int(f, 0).unwrap_or(0),
                        tag,
                        ..Raw::default()
                    },
                );
            }
            _ => {}
        }
    }

    fn read_blow(&mut self, event: &Event) {
        let f = event.fields.as_slice();
        if field(f, 4) != "1" {
            return;
        }
        let named = environmental_killer(f).is_some() || !matches!(field(f, 2), "" | "?");
        if named
            && !self
                .gates
                .get_mut(event.ch as usize)
                .is_some_and(|g| g.killing_blow(event.ms))
        {
            return;
        }
        let Some((at, died)) = self
            .state
            .get(event.ch as usize)
            .and_then(|state| state.death)
        else {
            return;
        };
        if event.ms - died > DEATH_RECAP_MS {
            return;
        }
        let killer = self.strings.intern(field(f, 2));
        let env = self.strings.intern(field(f, 17));
        if let Some(raw) = self.raws.get_mut(at) {
            raw.tag = killer;
            raw.env = env;
            raw.id = int(f, 22).unwrap_or(0);
        }
    }

    fn read_runs(&mut self) {
        let st = self.st;
        let mut sessions: HashMap<(u32, i64), &[String]> = HashMap::new();
        for s in &st.sessions {
            sessions.insert((s.ch, s.start), s.zones.as_slice());
        }
        let mut groups = session_groups::groups(st, SessionMode::Auto, &[], self.scope, 0);
        groups.reverse();
        self.joined.sort_by_key(|j| j.0);
        for g in &groups {
            let chars = g.chars();
            let from = self.joined.partition_point(|j| j.0 < g.from);
            let to = self.joined.partition_point(|j| j.0 <= g.to);
            let mut members: Vec<u32> = self
                .joined
                .get(from..to)
                .unwrap_or_default()
                .iter()
                .filter(|j| chars.contains(&j.1))
                .map(|j| j.2)
                .collect();
            members.sort_by(|a, b| self.strings.get(*a).cmp(self.strings.get(*b)));
            members.dedup();
            let first = g.parts.first();
            let zone = first
                .and_then(|p| sessions.get(&(p.ch, p.start)))
                .and_then(|z| z.first())
                .map_or(0, |z| self.strings.intern(z));
            self.runs.push((g.from, g.to));
            self.raws.push(Raw {
                ms: g.from,
                ch: first.map_or(0, |p| p.ch),
                zone,
                count: 1,
                value: g.played(),
                members,
                ..Raw::default()
            });
        }
    }

    fn run_of(&mut self, ms: i64) -> Option<usize> {
        if self.runs.is_empty() {
            let mut groups = session_groups::groups(self.st, SessionMode::Auto, &[], self.scope, 0);
            groups.reverse();
            self.runs = groups.iter().map(|g| (g.from, g.to)).collect();
        }
        let after = self.runs.partition_point(|r| r.0 <= ms);
        let at = after.checked_sub(1)?;
        self.runs.get(at).filter(|r| ms <= r.1).map(|_| at)
    }

    fn creature(&mut self, raw: &Raw) -> Option<String> {
        match self.spec.key {
            Subject::Kills => Some(self.names.shown('n', raw.id).to_string()),
            Subject::Experience if self.strings.get(raw.tag) == "k" => {
                Some(self.names.shown('n', raw.id).to_string())
            }
            Subject::Deaths => Some(self.killer(raw)).filter(|k| !k.is_empty()),
            _ => None,
        }
    }

    fn killer(&mut self, raw: &Raw) -> String {
        let named = self.strings.get(raw.tag);
        if !named.is_empty() {
            return named.to_string();
        }
        if raw.id > 0 {
            return self.names.shown('n', raw.id).to_string();
        }
        self.strings.get(raw.env).to_string()
    }

    fn keeps(&mut self, raw: &Raw, plan: &Plan) -> bool {
        if raw.ms < plan.dates.0 || raw.ms > plan.dates.1 {
            return false;
        }
        if raw.level < plan.level.0 || raw.level > plan.level.1 {
            return false;
        }
        if !plan.zones.is_empty() {
            let zone = self.strings.get(raw.zone).to_lowercase();
            if plan.zones.iter().any(|z| *z != zone) {
                return false;
            }
        }
        if !plan.qualities.is_empty() {
            let have = self.quality.get(&raw.id);
            let fits = |(want, exact): &(i64, bool)| {
                have.is_some_and(|q| if *exact { q == want } else { q >= want })
            };
            if !plan.qualities.iter().all(fits) {
                return false;
            }
        }
        for text in &plan.items {
            let named = self.names.shown('i', raw.id).to_lowercase();
            if !named.contains(text.as_str()) && text.parse::<i64>().ok() != Some(raw.id) {
                return false;
            }
        }
        for text in &plan.creatures {
            let named = self.creature(raw).unwrap_or_default().to_lowercase();
            if !named.contains(text.as_str()) {
                return false;
            }
        }
        let strings = &self.strings;
        let any_member = |text: &String| {
            raw.members
                .iter()
                .any(|m| strings.get(*m).to_lowercase().contains(text.as_str()))
        };
        if !plan.members.iter().all(any_member) {
            return false;
        }
        if !plan.environmental.is_empty() {
            let env = strings.get(raw.env).to_lowercase();
            if plan.environmental.iter().any(|k| *k != env) {
                return false;
            }
        }
        if plan.meters.is_empty() {
            return true;
        }
        let meter = strings.get(raw.tag).to_lowercase();
        plan.meters.iter().all(|m| *m == meter)
    }

    fn matching(&mut self, plan: &Plan) -> Vec<usize> {
        let raws = std::mem::take(&mut self.raws);
        let kept = raws
            .iter()
            .enumerate()
            .filter(|(_, raw)| self.keeps(raw, plan))
            .map(|(i, _)| i)
            .collect();
        self.raws = raws;
        kept
    }

    fn who(&self, raw: &Raw) -> String {
        self.st
            .chars
            .get(raw.ch as usize)
            .cloned()
            .unwrap_or_default()
    }

    fn text(&mut self, raw: &Raw) -> String {
        match self.spec.key {
            Subject::Loot => {
                let name = self.names.shown('i', raw.id).to_string();
                match self
                    .quality
                    .get(&raw.id)
                    .and_then(|q| QUALITIES.get(*q as usize))
                {
                    Some(word) => format!("{name} ({word})"),
                    None => name,
                }
            }
            Subject::Crafts => self.names.shown('i', raw.id).to_string(),
            Subject::Kills => self.names.shown('n', raw.id).to_string(),
            Subject::Deaths => {
                let killer = self.killer(raw);
                if killer.is_empty() {
                    "Died".to_string()
                } else {
                    format!("Killed by {killer}")
                }
            }
            Subject::Fights => {
                let meter = self.strings.get(raw.tag);
                let word = METERS
                    .iter()
                    .find(|m| m.0 == meter)
                    .map_or("Meter", |m| m.1);
                if raw.secs > 0 {
                    format!("{word}, {}s", raw.secs)
                } else {
                    word.to_string()
                }
            }
            Subject::Runs => {
                if raw.members.is_empty() {
                    "Solo".to_string()
                } else {
                    raw.members
                        .iter()
                        .map(|m| self.strings.get(*m))
                        .collect::<Vec<_>>()
                        .join(", ")
                }
            }
            Subject::Quests => self.names.shown('q', raw.id).to_string(),
            Subject::Money => if raw.value >= 0 { "Gained" } else { "Spent" }.to_string(),
            Subject::Experience => match self.strings.get(raw.tag) {
                "k" => format!("Kill: {}", self.names.shown('n', raw.id)),
                "q" => format!("Quest: {}", self.names.shown('q', raw.id)),
                "e" => "Discovery".to_string(),
                _ => "Other".to_string(),
            },
        }
    }
}

#[derive(Clone, Copy, PartialEq, Eq, Hash)]
enum Key {
    Id(i64),
    Str(u32),
    Day(i32),
    Run(usize),
    Unknown,
}

#[derive(Default)]
struct Bucket {
    count: i64,
    value: i64,
    weight: f64,
    rated: f64,
    first: i64,
    last: i64,
}

impl Bucket {
    fn rate(&self) -> f64 {
        if self.weight > 0.0 {
            self.rated / self.weight
        } else {
            0.0
        }
    }
}

impl Pass<'_> {
    fn keys(&mut self, raw: &Raw, by: GroupBy) -> Vec<Key> {
        match by {
            GroupBy::Item => vec![Key::Id(raw.id)],
            GroupBy::Creature => match self.spec.key {
                Subject::Experience if self.strings.get(raw.tag) != "k" => vec![Key::Str(raw.tag)],
                _ => vec![Key::Id(raw.id)],
            },
            GroupBy::Zone => vec![Key::Str(raw.zone)],
            GroupBy::Day => vec![Key::Day(local_day(raw.ms).num_days_from_ce())],
            GroupBy::Run => vec![self.run_of(raw.ms).map_or(Key::Unknown, Key::Run)],
            GroupBy::Member => {
                if raw.members.is_empty() {
                    vec![Key::Unknown]
                } else {
                    raw.members.iter().map(|m| Key::Str(*m)).collect()
                }
            }
            GroupBy::Killer => {
                if self.strings.get(raw.tag).is_empty() && raw.id > 0 {
                    vec![Key::Id(raw.id)]
                } else if self.strings.get(raw.tag).is_empty()
                    && self.strings.get(raw.env).is_empty()
                {
                    vec![Key::Unknown]
                } else if self.strings.get(raw.tag).is_empty() {
                    vec![Key::Str(raw.env)]
                } else {
                    vec![Key::Str(raw.tag)]
                }
            }
        }
    }

    fn label(&mut self, key: Key, by: GroupBy) -> String {
        match (key, by) {
            (Key::Id(id), GroupBy::Item) => self.names.shown('i', id).to_string(),
            (Key::Id(id), _) => self.names.shown('n', id).to_string(),
            (Key::Str(i), GroupBy::Zone) => {
                let zone = self.strings.get(i);
                if zone.is_empty() {
                    "Unknown zone"
                } else {
                    zone
                }
                .to_string()
            }
            (Key::Str(i), GroupBy::Creature) => match self.strings.get(i) {
                "q" => "Quest turn-ins".to_string(),
                "e" => "Discoveries".to_string(),
                _ => "Other".to_string(),
            },
            (Key::Str(i), _) => self.strings.get(i).to_string(),
            (Key::Day(day), _) => day_label(day),
            (Key::Run(at), _) => self.runs.get(at).map_or_else(String::new, |r| {
                Local
                    .timestamp_millis_opt(r.0)
                    .single()
                    .map_or_else(String::new, |t| t.format("%Y-%m-%d %H:%M").to_string())
            }),
            (Key::Unknown, GroupBy::Run) => "Outside a run".to_string(),
            (Key::Unknown, GroupBy::Member) => "Solo".to_string(),
            (Key::Unknown, GroupBy::Zone) => "Unknown zone".to_string(),
            (Key::Unknown, _) => "Unknown".to_string(),
        }
    }
}

fn select<'a>(st: &'a Store, q: &Query) -> Option<(Pass<'a>, Vec<usize>, Plan)> {
    let scope = match q.ch.as_deref() {
        Some(name) => Some(st.char_index(name)?),
        None => None,
    };
    let mut pass = Pass::new(st, q.subject, scope);
    let plan = Plan::of(pass.spec, &q.filters);
    pass.walk();
    let kept = pass.matching(&plan);
    Some((pass, kept, plan))
}

fn empty(subject: Subject) -> LedgerResult {
    LedgerResult {
        rows: Vec::new(),
        rows_total: 0,
        total_count: 0,
        total_value: 0,
        value_kind: subject.spec().value,
        value_name: None,
    }
}

/// Answers `q` in one pass over the store's lines.
pub fn run(st: &Store, q: &Query) -> LedgerResult {
    let Some((mut pass, kept, plan)) = select(st, q) else {
        return empty(q.subject);
    };
    let by = q.group.filter(|g| pass.spec.groups.contains(g));
    let raws = std::mem::take(&mut pass.raws);
    let cap = q.limit.unwrap_or(FACT_ROWS).clamp(1, MOST_ROWS);
    let answer = match by {
        Some(by) => grouped(&mut pass, &raws, &kept, by, &plan, q.sort, cap),
        None => facts(&mut pass, &raws, &kept, q.sort, cap),
    };
    LedgerResult {
        rows: answer.rows,
        rows_total: answer.rows_total,
        total_count: answer.count,
        total_value: answer.value,
        value_kind: pass.spec.value,
        value_name: plan.value_name(pass.spec),
    }
}

fn sorted<T>(rows: &mut [T], sort: Sort, key: impl Fn(&T, SortBy) -> (i64, i64)) {
    rows.sort_by(|a, b| {
        let (x, y) = (key(a, sort.by), key(b, sort.by));
        let order = x.cmp(&y);
        if sort.desc { order.reverse() } else { order }
    });
}

struct Answer {
    rows: Vec<Row>,
    rows_total: usize,
    count: i64,
    value: i64,
}

fn facts(pass: &mut Pass<'_>, raws: &[Raw], kept: &[usize], sort: Sort, cap: usize) -> Answer {
    let mut chosen: Vec<&Raw> = kept.iter().filter_map(|i| raws.get(*i)).collect();
    let count = chosen.iter().map(|r| r.count).sum();
    let value = chosen.iter().map(|r| r.value).sum();
    sorted(&mut chosen, sort, |r, by| match by {
        SortBy::Count => (r.count, r.ms),
        SortBy::Value => (r.value, r.ms),
        SortBy::PerSecond => (by_rate(r.rate), r.ms),
        SortBy::Time => (r.ms, 0),
    });
    let rows_total = chosen.len();
    let rows = chosen
        .into_iter()
        .take(cap)
        .map(|raw| {
            let zone = pass.strings.get(raw.zone).to_string();
            Row::Fact {
                ms: raw.ms,
                who: pass.who(raw),
                zone,
                text: pass.text(raw),
                count: raw.count,
                value: raw.value,
                rate: raw.rate,
            }
        })
        .collect();
    Answer {
        rows,
        rows_total,
        count,
        value,
    }
}

fn grouped(
    pass: &mut Pass<'_>,
    raws: &[Raw],
    kept: &[usize],
    by: GroupBy,
    plan: &Plan,
    sort: Sort,
    cap: usize,
) -> Answer {
    let mut buckets: HashMap<Key, Bucket> = HashMap::new();
    for raw in kept.iter().filter_map(|i| raws.get(*i)) {
        let weight = if raw.secs > 0 { raw.secs as f64 } else { 1.0 };
        for key in pass.keys(raw, by) {
            let b = buckets.entry(key).or_insert_with(|| Bucket {
                first: raw.ms,
                last: raw.ms,
                ..Bucket::default()
            });
            b.count += raw.count;
            b.value += raw.value;
            if raw.rate > 0.0 {
                b.weight += weight;
                b.rated += raw.rate * weight;
            }
            b.first = b.first.min(raw.ms);
            b.last = b.last.max(raw.ms);
        }
    }
    let mut rows: Vec<(Key, Bucket)> = buckets
        .into_iter()
        .filter(|(_, b)| b.count >= plan.min_count)
        .collect();
    let shown: HashSet<Key> = rows.iter().map(|(key, _)| *key).collect();
    let (mut count, mut value) = (0, 0);
    for raw in kept.iter().filter_map(|i| raws.get(*i)) {
        if pass.keys(raw, by).iter().any(|key| shown.contains(key)) {
            count += raw.count;
            value += raw.value;
        }
    }
    sorted(&mut rows, sort, |(_, b), by| match by {
        SortBy::Count => (b.count, b.last),
        SortBy::Value => (b.value, b.last),
        SortBy::PerSecond => (by_rate(b.rate()), b.last),
        SortBy::Time => (b.last, 0),
    });
    let rows_total = rows.len();
    let rows = rows
        .into_iter()
        .take(cap)
        .map(|(key, b)| Row::Group {
            label: pass.label(key, by),
            count: b.count,
            value: b.value,
            rate: b.rate(),
            first: b.first,
            last: b.last,
        })
        .collect();
    Answer {
        rows,
        rows_total,
        count,
        value,
    }
}

/// What each query adds up to (its count, or its value) and when the running total first reached its target, read
/// from one walk over the store's lines shared by the queries of one subject and character; groupings and limits
/// are ignored. A query for a character the store does not have adds up to nothing.
pub fn progress_many(st: &Store, jobs: &[(Query, bool, i64)]) -> Vec<(i64, Option<i64>)> {
    let mut passes: Vec<Pass<'_>> = Vec::new();
    let mut picked: Vec<Option<usize>> = Vec::with_capacity(jobs.len());
    for (q, _, _) in jobs {
        let scope = match q.ch.as_deref() {
            Some(name) => match st.char_index(name) {
                Some(c) => Some(c),
                None => {
                    picked.push(None);
                    continue;
                }
            },
            None => None,
        };
        let at = passes
            .iter()
            .position(|p| p.spec.key == q.subject && p.scope == scope)
            .unwrap_or_else(|| {
                passes.push(Pass::new(st, q.subject, scope));
                passes.len() - 1
            });
        picked.push(Some(at));
    }
    for pass in &mut passes {
        pass.begin();
    }
    for event in &st.events {
        for pass in &mut passes {
            pass.read(event);
        }
    }
    for pass in &mut passes {
        pass.finish();
    }
    jobs.iter()
        .zip(picked)
        .map(|((q, by_value, target), at)| {
            let Some(pass) = at.and_then(|i| passes.get_mut(i)) else {
                return (0, None);
            };
            let kept = pass.matching(&Plan::of(pass.spec, &q.filters));
            let mut chosen: Vec<&Raw> = kept.iter().filter_map(|i| pass.raws.get(*i)).collect();
            chosen.sort_by_key(|r| r.ms);
            let mut total = 0;
            let mut done_at = None;
            for raw in chosen {
                total += if *by_value { raw.value } else { raw.count };
                if done_at.is_none() && *target > 0 && total >= *target {
                    done_at = Some(raw.ms);
                }
            }
            (total, done_at)
        })
        .collect()
}

fn top(counts: HashMap<String, i64>) -> Vec<String> {
    let mut list: Vec<(String, i64)> = counts.into_iter().filter(|(n, _)| !n.is_empty()).collect();
    list.sort_by(|a, b| b.1.cmp(&a.1).then_with(|| a.0.cmp(&b.0)));
    list.into_iter()
        .take(OPTIONS_SHOWN)
        .map(|(name, _)| name)
        .collect()
}

fn options_of(st: &Store, ch: Option<&str>, subject: Subject) -> Options {
    let scope = match ch {
        Some(name) => match st.char_index(name) {
            Some(c) => Some(c),
            None => return Options::default(),
        },
        None => None,
    };
    let mut pass = Pass::new(st, subject, scope);
    pass.walk();
    let raws = std::mem::take(&mut pass.raws);
    let mut zones: HashMap<String, i64> = HashMap::new();
    let mut members: HashMap<String, i64> = HashMap::new();
    let mut creatures: HashMap<String, i64> = HashMap::new();
    let mut killers: HashMap<String, i64> = HashMap::new();
    let mut environmental: HashMap<String, i64> = HashMap::new();
    for raw in &raws {
        *zones
            .entry(pass.strings.get(raw.zone).to_string())
            .or_default() += 1;
        for m in &raw.members {
            *members.entry(pass.strings.get(*m).to_string()).or_default() += 1;
        }
        if subject == Subject::Deaths {
            *killers.entry(pass.killer(raw)).or_default() += 1;
            *environmental
                .entry(pass.strings.get(raw.env).to_string())
                .or_default() += 1;
        } else if let Some(name) = pass.creature(raw) {
            *creatures.entry(name).or_default() += 1;
        }
    }
    Options {
        zones: top(zones),
        members: top(members),
        creatures: top(creatures),
        killers: top(killers),
        environmental: top(environmental),
    }
}

#[tauri::command]
pub async fn ledger_query(app: AppHandle, q: Query) -> LedgerResult {
    blocking(move || with_store(&app, |st| run(st, &q))).await
}

#[tauri::command]
pub async fn ledger_options(app: AppHandle, ch: Option<String>, subject: Subject) -> Options {
    blocking(move || with_store(&app, |st| options_of(st, ch.as_deref(), subject))).await
}

#[tauri::command]
pub fn ledger_schema() -> Schema {
    Schema {
        subjects: &SUBJECTS,
        meters: METERS.iter().map(|m| (*m).into()).collect(),
        qualities: &QUALITIES,
    }
}
