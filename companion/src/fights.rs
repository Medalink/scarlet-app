//! Fights read from the combat log: the lines `FT`, `FP`, `FZ`, `FS`, `FE`, `FI`, `FD` and `FA` of docs/FORMAT.md
//! ("Combat log fights"). A [`Builder`] is fed the lines of the one scan `combatlog` makes, keeps what a fight
//! still open needs, and turns every finished fight into lines. [`Store`] is what is kept between scans, so a
//! growing log is read on from where the open part starts and a finished fight is never built twice.

use std::collections::HashMap;

pub(crate) const GROUP: u32 = 0x7;
pub(crate) const NPC_FLAG: u32 = 0x800;
pub(crate) const ENV_BASE: u32 = 1 << 31;
const ZEROS: &str = "0000000000000000";
const MAX_RECS: usize = 1_500_000;
const MARK_MS: i64 = 1000;
const MAGIC: &str = "scarletfights\t1";

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum UKind {
    Player,
    Creature,
    Vehicle,
    Pet,
    GameObject,
    Other,
}

pub(crate) struct Unit {
    pub guid: String,
    pub kind: UKind,
    pub npc: u32,
    pub inst: u32,
}

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub(crate) enum Class {
    Damage,
    Env,
    Heal,
    Miss,
    Absorbed,
    Cast,
    Interrupt,
    Dispel,
    Steal,
    Resurrect,
    Died,
    AuraOn,
    AuraOff,
    AuraDose,
    AuraRefresh,
}

#[derive(Clone, Copy)]
pub(crate) struct Rec {
    pub ms: i64,
    pub off: u64,
    pub src: u32,
    pub dst: u32,
    pub other: u32,
    pub sf: u32,
    pub df: u32,
    pub spell: u32,
    pub extra: u32,
    pub a: i64,
    pub b: i64,
    pub c: i64,
    pub class: Class,
    pub ok: bool,
    pub act: bool,
    pub crit: bool,
}

#[derive(Clone, Copy)]
pub(crate) struct Pos {
    pub ms: i64,
    pub x: i64,
    pub y: i64,
    pub map: i64,
}

#[derive(Clone, Copy)]
pub(crate) struct Vote {
    pub ms: i64,
    pub a: u32,
    pub b: u32,
}

pub(crate) struct Enc {
    pub off: u64,
    pub ms: i64,
    pub start: bool,
    pub id: String,
    pub name: String,
    pub diff: String,
    pub size: String,
    pub success: String,
    pub dur: i64,
}

pub(crate) struct CInfo {
    pub off: u64,
    pub ms: i64,
    pub unit: u32,
    pub spec: String,
    pub stats: String,
    pub talents: String,
    pub gear: String,
    pub auras: String,
}

pub(crate) struct Seg {
    pub start: i64,
    pub counts: Vec<(u32, u32)>,
}

pub(crate) struct Interner {
    pub items: Vec<String>,
    ix: HashMap<String, u32>,
}

impl Interner {
    fn new() -> Interner {
        Interner {
            items: vec![String::new()],
            ix: HashMap::new(),
        }
    }

    fn get(&mut self, s: &str) -> u32 {
        if s.is_empty() {
            return 0;
        }
        if let Some(i) = self.ix.get(s) {
            return *i;
        }
        let i = u32::try_from(self.items.len()).unwrap_or(u32::MAX);
        self.items.push(s.to_string());
        self.ix.insert(s.to_string(), i);
        i
    }
}

/// One finished fight of one logging character, with its lines as `(code, fields after the fight number)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fight {
    /// The fight's start, epoch milliseconds.
    pub start: i64,
    /// The logging character's GUID.
    pub logger_guid: String,
    /// The logging character's `Name-Surname`.
    pub logger: String,
    /// `(code, tab-joined fields without the fight number)`, in the order of the format.
    pub lines: Vec<(String, String)>,
}

pub(crate) type Candidate = (String, String, u32);

/// What is kept of one combat log between scans.
#[derive(Default)]
pub struct Store {
    /// Length of the log when it was read.
    pub len: u64,
    /// Offset after the last full line read.
    pub scanned: u64,
    /// Offset the next read starts from.
    pub resume: u64,
    pub(crate) commit_ms: Option<i64>,
    pub(crate) commit_end: Option<i64>,
    /// True when the read took the log as complete.
    pub settled: bool,
    /// True when the read was of the `.zst` copy.
    pub copy: bool,
    pub(crate) segs: Vec<(i64, Vec<Candidate>)>,
    pub(crate) owners: Vec<(String, String)>,
    pub(crate) auras: Vec<(String, u32, i64)>,
    pub(crate) aura_types: Vec<(u32, bool)>,
    /// The finished fights.
    pub fights: Vec<Fight>,
}

impl Store {
    /// The text kept on disk.
    pub fn render(&self) -> String {
        let mut t = format!(
            "{MAGIC}\nstate\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            self.len,
            self.scanned,
            self.resume,
            self.commit_ms.map_or(String::new(), |v| v.to_string()),
            self.commit_end.map_or(String::new(), |v| v.to_string()),
            u8::from(self.settled),
            u8::from(self.copy)
        );
        for (start, cands) in &self.segs {
            t.push_str(&format!("seg\t{start}"));
            for (g, n, c) in cands {
                t.push_str(&format!("\t{g}\t{n}\t{c}"));
            }
            t.push('\n');
        }
        for (g, o) in &self.owners {
            t.push_str(&format!("own\t{g}\t{o}\n"));
        }
        for (g, s, start) in &self.auras {
            t.push_str(&format!("aura\t{g}\t{s}\t{start}\n"));
        }
        for (s, d) in &self.aura_types {
            t.push_str(&format!("atype\t{s}\t{}\n", u8::from(*d)));
        }
        for f in &self.fights {
            t.push_str(&format!(
                "fight\t{}\t{}\t{}\n",
                f.start, f.logger_guid, f.logger
            ));
            for (code, rest) in &f.lines {
                t.push_str(&format!("l\t{code}\t{rest}\n"));
            }
        }
        t
    }

    /// Reads what [`Store::render`] wrote; `None` for another format.
    pub fn parse(text: &str) -> Option<Store> {
        let mut lines = text.lines();
        if lines.next()? != MAGIC {
            return None;
        }
        let mut s = Store::default();
        let mut state = lines.next()?.split('\t');
        if state.next()? != "state" {
            return None;
        }
        s.len = state.next()?.parse().ok()?;
        s.scanned = state.next()?.parse().ok()?;
        s.resume = state.next()?.parse().ok()?;
        s.commit_ms = state.next()?.parse().ok();
        s.commit_end = state.next()?.parse().ok();
        s.settled = state.next()? == "1";
        s.copy = state.next()? == "1";
        for line in lines {
            let mut p = line.split('\t');
            match p.next() {
                Some("seg") => {
                    let start = p.next()?.parse().ok()?;
                    let rest: Vec<&str> = p.collect();
                    let cands = rest
                        .as_chunks::<3>()
                        .0
                        .iter()
                        .filter_map(|c| {
                            Some((c[0].to_string(), c[1].to_string(), c[2].parse().ok()?))
                        })
                        .collect();
                    s.segs.push((start, cands));
                }
                Some("own") => {
                    if let (Some(g), Some(o)) = (p.next(), p.next()) {
                        s.owners.push((g.to_string(), o.to_string()));
                    }
                }
                Some("aura") => {
                    if let (Some(g), Some(sp), Some(st)) = (p.next(), p.next(), p.next())
                        && let (Ok(sp), Ok(st)) = (sp.parse(), st.parse())
                    {
                        s.auras.push((g.to_string(), sp, st));
                    }
                }
                Some("atype") => {
                    if let (Some(sp), Some(d)) = (p.next(), p.next())
                        && let Ok(sp) = sp.parse()
                    {
                        s.aura_types.push((sp, d == "1"));
                    }
                }
                Some("fight") => {
                    let start = p.next()?.parse().ok()?;
                    s.fights.push(Fight {
                        start,
                        logger_guid: p.next()?.to_string(),
                        logger: p.next()?.to_string(),
                        lines: Vec::new(),
                    });
                }
                Some("l") => {
                    let mut q = line.splitn(3, '\t');
                    q.next();
                    let code = q.next()?.to_string();
                    let rest = q.next().unwrap_or("").to_string();
                    s.fights.last_mut()?.lines.push((code, rest));
                }
                _ => {}
            }
        }
        Some(s)
    }
}

/// Epoch milliseconds of the log's time stamps, `M/D/YYYY H:MM:SS.mmm-6`, with the date and offset parsed once.
#[derive(Default)]
pub struct Clock {
    date: String,
    day_ms: i64,
    offset: String,
    offset_ms: i64,
}

impl Clock {
    /// The time stamp in epoch milliseconds, `None` when it is not one.
    pub fn ms(&mut self, stamp: &str) -> Option<i64> {
        let (date, time) = stamp.split_once(' ')?;
        if self.date != date {
            let mut d = date.split('/');
            let (month, day, year) = (d.next()?, d.next()?, d.next()?);
            self.day_ms = chrono::NaiveDate::from_ymd_opt(
                year.parse().ok()?,
                month.parse().ok()?,
                day.parse().ok()?,
            )?
            .and_hms_opt(0, 0, 0)?
            .and_utc()
            .timestamp_millis();
            self.date = date.to_string();
        }
        let sign = time.find(['-', '+'])?;
        let (clock, offset) = time.split_at(sign);
        let mut c = clock.split(':');
        let (hour, minute, second) = (c.next()?, c.next()?, c.next()?);
        let (second, milli) = second.split_once('.')?;
        if self.offset != offset {
            let hours: f64 = offset.parse().ok()?;
            self.offset_ms = (hours * 3_600_000.0).round() as i64;
            self.offset = offset.to_string();
        }
        let h: i64 = hour.parse().ok()?;
        let m: i64 = minute.parse().ok()?;
        let s: i64 = second.parse().ok()?;
        let ms: i64 = milli.parse().ok()?;
        Some(self.day_ms + ((h * 60 + m) * 60 + s) * 1000 + ms - self.offset_ms)
    }
}

/// Splits a log line after its time stamp at the commas outside quotes and brackets, dropping the quotes around
/// a field.
pub fn split_fields(s: &str) -> Vec<&str> {
    let mut out = Vec::with_capacity(48);
    let (mut quoted, mut depth, mut from) = (false, 0i32, 0);
    for (i, b) in s.bytes().enumerate() {
        match b {
            b'"' => quoted = !quoted,
            b'[' | b'(' if !quoted => depth += 1,
            b']' | b')' if !quoted => depth -= 1,
            b',' if !quoted && depth <= 0 => {
                out.push(unquote(&s[from..i]));
                from = i + 1;
            }
            _ => {}
        }
    }
    out.push(unquote(&s[from..]));
    out
}

fn unquote(s: &str) -> &str {
    s.strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(s)
}

pub(crate) fn flags(s: &str) -> u32 {
    s.strip_prefix("0x")
        .and_then(|h| u32::from_str_radix(h, 16).ok())
        .unwrap_or(0)
}

fn short(name: &str) -> &str {
    match name.match_indices('-').nth(1) {
        Some((i, _)) => &name[..i],
        None => name,
    }
}

fn int(s: Option<&&str>) -> Option<i64> {
    s?.parse().ok()
}

fn tenths(v: &str) -> Option<i64> {
    let yards: f64 = v.parse().ok()?;
    (yards.is_finite() && yards.abs() < 1.0e6).then(|| (yards * 10.0).round() as i64)
}

fn classify(e: &str) -> Option<Class> {
    Some(match e {
        "SPELL_DAMAGE"
        | "SPELL_PERIODIC_DAMAGE"
        | "RANGE_DAMAGE"
        | "DAMAGE_SHIELD"
        | "SWING_DAMAGE" => Class::Damage,
        "ENVIRONMENTAL_DAMAGE" => Class::Env,
        "SPELL_HEAL" | "SPELL_PERIODIC_HEAL" => Class::Heal,
        "SPELL_MISSED"
        | "SPELL_PERIODIC_MISSED"
        | "RANGE_MISSED"
        | "DAMAGE_SHIELD_MISSED"
        | "SWING_MISSED" => Class::Miss,
        "SPELL_ABSORBED" => Class::Absorbed,
        "SPELL_CAST_SUCCESS" => Class::Cast,
        "SPELL_INTERRUPT" => Class::Interrupt,
        "SPELL_DISPEL" => Class::Dispel,
        "SPELL_STOLEN" => Class::Steal,
        "SPELL_RESURRECT" => Class::Resurrect,
        "UNIT_DIED" => Class::Died,
        "SPELL_AURA_APPLIED" => Class::AuraOn,
        "SPELL_AURA_REMOVED" => Class::AuraOff,
        "SPELL_AURA_APPLIED_DOSE" => Class::AuraDose,
        "SPELL_AURA_REFRESH" => Class::AuraRefresh,
        _ => return None,
    })
}

fn advanced_at(e: &str) -> Option<usize> {
    match e {
        "SPELL_DAMAGE"
        | "SPELL_PERIODIC_DAMAGE"
        | "RANGE_DAMAGE"
        | "DAMAGE_SHIELD"
        | "SPELL_HEAL"
        | "SPELL_PERIODIC_HEAL"
        | "SPELL_CAST_SUCCESS"
        | "SPELL_ENERGIZE"
        | "SPELL_PERIODIC_ENERGIZE"
        | "SPELL_DRAIN"
        | "DAMAGE_SPLIT" => Some(12),
        "SWING_DAMAGE" | "SWING_DAMAGE_LANDED" | "ENVIRONMENTAL_DAMAGE" => Some(9),
        _ => None,
    }
}

pub(crate) enum Node {
    S(String),
    L(Vec<Node>),
}

fn parse_list(s: &[char], i: &mut usize, close: Option<char>) -> Vec<Node> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut have = false;
    while *i < s.len() {
        let c = s[*i];
        if c == '"' {
            let j = s[*i + 1..]
                .iter()
                .position(|&x| x == '"')
                .map_or(s.len(), |p| p + *i + 1);
            buf = s[*i + 1..j].iter().collect();
            *i = (j + 1).min(s.len());
            have = true;
            continue;
        }
        if c == '[' || c == '(' {
            *i += 1;
            let inner = parse_list(s, i, Some(if c == '[' { ']' } else { ')' }));
            out.push(Node::L(inner));
            have = false;
            buf.clear();
            if *i < s.len() && s[*i] == ',' {
                *i += 1;
            }
            continue;
        }
        if Some(c) == close {
            *i += 1;
            if have || !buf.is_empty() {
                out.push(Node::S(buf));
            }
            return out;
        }
        if c == ',' {
            out.push(Node::S(std::mem::take(&mut buf)));
            have = false;
            *i += 1;
            continue;
        }
        buf.push(c);
        have = true;
        *i += 1;
    }
    if have || !buf.is_empty() {
        out.push(Node::S(buf));
    }
    out
}

fn first_list(s: &str) -> Vec<Node> {
    if s.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    match parse_list(&chars, &mut i, None).into_iter().next() {
        Some(Node::L(l)) => l,
        _ => Vec::new(),
    }
}

fn text(n: Option<&Node>) -> &str {
    match n {
        Some(Node::S(s)) => s,
        _ => "",
    }
}

fn texts(n: Option<&Node>) -> Vec<&str> {
    match n {
        Some(Node::L(l)) => l
            .iter()
            .filter_map(|x| {
                if let Node::S(s) = x {
                    Some(s.as_str())
                } else {
                    None
                }
            })
            .collect(),
        _ => Vec::new(),
    }
}

/// Builds the fights of one log from its lines, in order.
pub struct Builder {
    pub(crate) units: Vec<Unit>,
    unit_ix: HashMap<String, u32>,
    pub(crate) insts: Interner,
    pub(crate) npcs: Interner,
    pub(crate) envs: Interner,
    pub(crate) owner: HashMap<u32, u32>,
    pub(crate) names: HashMap<u32, String>,
    pub(crate) levels: HashMap<u32, String>,
    pub(crate) pos: HashMap<u32, Vec<Pos>>,
    pub(crate) recs: Vec<Rec>,
    pub(crate) votes: Vec<Vote>,
    pub(crate) encs: Vec<Enc>,
    pub(crate) cinfo: Vec<CInfo>,
    pub(crate) marks: Vec<(i64, u64)>,
    pub(crate) segs: Vec<Seg>,
    pub(crate) aura_base: Vec<(u32, u32, i64)>,
    pub(crate) aura_type: HashMap<u32, bool>,
    pub(crate) fights: Vec<Fight>,
    pub(crate) counted_from: u64,
    pub(crate) last_ms: i64,
    pub(crate) b: Option<i64>,
    pub(crate) commit_end: Option<i64>,
    pub(crate) resume: u64,
    pub(crate) fed: bool,
}

impl Builder {
    /// A builder that goes on from `store`; an empty store starts a log.
    pub fn resume(store: Store) -> Builder {
        let mut b = Builder {
            units: Vec::new(),
            unit_ix: HashMap::new(),
            insts: Interner::new(),
            npcs: Interner::new(),
            envs: Interner::new(),
            owner: HashMap::new(),
            names: HashMap::new(),
            levels: HashMap::new(),
            pos: HashMap::new(),
            recs: Vec::new(),
            votes: Vec::new(),
            encs: Vec::new(),
            cinfo: Vec::new(),
            marks: Vec::new(),
            segs: Vec::new(),
            aura_base: Vec::new(),
            aura_type: HashMap::new(),
            fights: store.fights,
            counted_from: store.scanned,
            last_ms: 0,
            b: store.commit_ms,
            commit_end: store.commit_end,
            resume: store.resume,
            fed: false,
        };
        for (start, cands) in store.segs {
            let counts = cands
                .into_iter()
                .map(|(g, n, c)| {
                    let u = b.unit(&g);
                    b.names.insert(u, n);
                    (u, c)
                })
                .collect();
            b.segs.push(Seg { start, counts });
        }
        for (g, o) in store.owners {
            let (g, o) = (b.unit(&g), b.unit(&o));
            b.owner.insert(g, o);
        }
        for (g, s, start) in store.auras {
            let g = b.unit(&g);
            b.aura_base.push((g, s, start));
        }
        b.aura_type = store.aura_types.into_iter().collect();
        b
    }

    pub(crate) fn unit(&mut self, guid: &str) -> u32 {
        if let Some(i) = self.unit_ix.get(guid) {
            return *i;
        }
        let kind = if guid.starts_with("Player-") {
            UKind::Player
        } else if guid.starts_with("Creature-") {
            UKind::Creature
        } else if guid.starts_with("Vehicle-") {
            UKind::Vehicle
        } else if guid.starts_with("Pet-") {
            UKind::Pet
        } else if guid.starts_with("GameObject-") {
            UKind::GameObject
        } else {
            UKind::Other
        };
        let (mut npc, mut inst) = (0, 0);
        if matches!(
            kind,
            UKind::Creature | UKind::Vehicle | UKind::Pet | UKind::GameObject
        ) {
            let p: Vec<&str> = guid.split('-').collect();
            if p.len() >= 7 {
                if kind != UKind::GameObject {
                    npc = self.npcs.get(p[5]);
                }
                inst = self.insts.get(&format!("{}-{}-{}", p[2], p[3], p[4]));
            }
        }
        let i = u32::try_from(self.units.len()).unwrap_or(u32::MAX);
        self.units.push(Unit {
            guid: guid.to_string(),
            kind,
            npc,
            inst,
        });
        self.unit_ix.insert(guid.to_string(), i);
        i
    }

    pub(crate) fn is_player(&self, u: u32) -> bool {
        self.units[u as usize].kind == UKind::Player
    }

    /// Takes one line of the log: `off` is where it starts, `ms` its time, `f` its fields.
    pub fn feed(&mut self, off: u64, ms: i64, f: &[&str]) {
        self.last_ms = ms;
        self.fed = true;
        if self.marks.last().is_none_or(|m| ms - m.0 >= MARK_MS) {
            self.marks.push((ms, off));
        }
        let fresh = off >= self.counted_from;
        let e = f[0];
        match e {
            "COMBAT_LOG_VERSION" => {
                if fresh {
                    self.segs.push(Seg {
                        start: ms,
                        counts: Vec::new(),
                    });
                }
                return;
            }
            "ENCOUNTER_START" if f.len() >= 5 => {
                self.encs.push(Enc {
                    off,
                    ms,
                    start: true,
                    id: f[1].to_string(),
                    name: f[2].to_string(),
                    diff: f[3].to_string(),
                    size: f[4].to_string(),
                    success: String::new(),
                    dur: 0,
                });
                return;
            }
            "ENCOUNTER_END" if f.len() >= 7 => {
                self.encs.push(Enc {
                    off,
                    ms,
                    start: false,
                    id: f[1].to_string(),
                    name: f[2].to_string(),
                    diff: f[3].to_string(),
                    size: f[4].to_string(),
                    success: f[5].to_string(),
                    dur: f[6].parse().unwrap_or(0),
                });
                return;
            }
            "COMBATANT_INFO" => {
                self.combatant(off, ms, f);
                return;
            }
            _ => {}
        }
        if f.len() < 9 {
            return;
        }
        let (src, dst) = (self.unit(f[1]), self.unit(f[5]));
        let (sf, df) = (flags(f[3]), flags(f[7]));
        for (u, name, fl) in [(src, f[2], sf), (dst, f[6], df)] {
            if self.is_player(u) {
                let n = short(name);
                if self.names.get(&u).map(String::as_str) != Some(n) {
                    self.names.insert(u, n.to_string());
                }
                if fresh
                    && fl & 1 != 0
                    && let Some(seg) = self.segs.last_mut()
                {
                    match seg.counts.iter_mut().find(|c| c.0 == u) {
                        Some(c) => c.1 += 1,
                        None => seg.counts.push((u, 1)),
                    }
                }
            }
        }
        if e == "SPELL_SUMMON" && self.is_player(src) && !self.is_player(dst) {
            self.owner.entry(dst).or_insert(src);
        }
        if let Some(a) = advanced_at(e)
            && f.len() >= a + 19
        {
            self.advanced(ms, &f[a..a + 19]);
        }
        let (ia, ib) = (self.units[src as usize].inst, self.units[dst as usize].inst);
        if ia != 0 || ib != 0 {
            self.votes.push(Vote { ms, a: ia, b: ib });
        }
        if let Some(rec) = self.record(off, ms, e, f, src, dst, sf, df) {
            self.recs.push(rec);
            if self.recs.len() >= MAX_RECS {
                self.flush(false);
            }
        }
    }

    fn advanced(&mut self, ms: i64, a: &[&str]) {
        let info = self.unit(a[0]);
        if a[1] != ZEROS && a[0] != a[1] && !self.is_player(info) {
            let own = self.unit(a[1]);
            self.owner.insert(info, own);
        }
        if self.is_player(info) {
            if let (Some(x), Some(y), Some(map)) = (tenths(a[14]), tenths(a[15]), int(a.get(16))) {
                self.pos
                    .entry(info)
                    .or_default()
                    .push(Pos { ms, x, y, map });
            }
            self.levels.entry(info).or_insert_with(|| a[18].to_string());
        }
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "one log line's already split parts"
    )]
    fn record(
        &mut self,
        off: u64,
        ms: i64,
        e: &str,
        f: &[&str],
        src: u32,
        dst: u32,
        sf: u32,
        df: u32,
    ) -> Option<Rec> {
        let class = classify(e)?;
        let swing = e.starts_with("SWING_");
        let n = f.len();
        let mut r = Rec {
            ms,
            off,
            src,
            dst,
            other: 0,
            sf,
            df,
            spell: 0,
            extra: 0,
            a: 0,
            b: 0,
            c: 0,
            class,
            ok: false,
            act: false,
            crit: false,
        };
        let spell = |s: Option<&&str>| s?.parse::<u32>().ok();
        match class {
            Class::Damage => {
                let (i, need) = if swing { (28, 38) } else { (31, 42) };
                if !swing {
                    r.spell = spell(f.get(9)).unwrap_or(0);
                }
                if let (true, Some(a), Some(b), Some(c)) = (
                    n >= need && (swing || spell(f.get(9)).is_some()),
                    int(f.get(i)),
                    int(f.get(i + 2)),
                    int(f.get(i + 6)),
                ) {
                    (r.a, r.b, r.c) = (a, b.max(0), c);
                    r.crit = f[i + 7] == "1";
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Env => {
                if n >= 39
                    && let (Some(a), Some(b), Some(c)) =
                        (int(f.get(29)), int(f.get(31)), int(f.get(35)))
                {
                    r.spell = ENV_BASE + self.envs.get(f[28]);
                    (r.a, r.b, r.c) = (a, b.max(0), c);
                    r.ok = true;
                }
            }
            Class::Heal => {
                if n >= 36
                    && let (Some(sp), Some(a), Some(b)) =
                        (spell(f.get(9)), int(f.get(31)), int(f.get(33)))
                {
                    (r.spell, r.a, r.b) = (sp, a, b);
                    r.crit = f[35] == "1";
                    r.ok = true;
                }
            }
            Class::Miss => {
                if swing {
                    r.ok = n >= 10;
                } else if n >= 13
                    && let Some(sp) = spell(f.get(9))
                {
                    r.spell = sp;
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Absorbed => {
                let (g, amt, shield) = if n == 19 { (9, 16, 13) } else { (12, 19, 16) };
                if n > amt
                    && let (Some(a), Some(sp)) = (int(f.get(amt)), spell(f.get(shield)))
                {
                    let other = self.unit(f[g]);
                    (r.other, r.a, r.spell) = (other, a, sp);
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Cast | Class::Resurrect => {
                if n >= 10
                    && let Some(sp) = spell(f.get(9))
                {
                    r.spell = sp;
                    r.ok = true;
                }
            }
            Class::Interrupt | Class::Dispel | Class::Steal => {
                if n >= 13
                    && let (Some(sp), Some(x)) = (spell(f.get(9)), spell(f.get(12)))
                {
                    (r.spell, r.extra) = (sp, x);
                    r.ok = true;
                }
            }
            Class::Died => {
                r.ok = true;
                r.act = self.is_player(dst) || df & GROUP != 0;
            }
            Class::AuraOn | Class::AuraOff | Class::AuraDose | Class::AuraRefresh => {
                if !self.is_player(dst) || n < 10 {
                    return None;
                }
                r.spell = spell(f.get(9))?;
                r.ok = true;
                match class {
                    Class::AuraOn => {
                        if n < 13 {
                            return None;
                        }
                        r.extra = u32::from(f[12] == "DEBUFF");
                    }
                    Class::AuraDose => r.a = int(f.get(13)).unwrap_or(-1),
                    _ => {}
                }
            }
        }
        Some(r)
    }

    fn combatant(&mut self, off: u64, ms: i64, f: &[&str]) {
        if f.len() < 30 {
            return;
        }
        let unit = self.unit(f[1]);
        let stats = f[3..25]
            .iter()
            .map(|x| if *x == "0" { "" } else { x })
            .collect::<Vec<_>>()
            .join(",");
        let tal = first_list(f[26]);
        let talents = if matches!(tal.first(), Some(Node::L(_))) {
            tal.iter()
                .map(|x| {
                    let Node::L(l) = x else {
                        return String::new();
                    };
                    l.iter()
                        .take(3)
                        .map(|n| text(Some(n)))
                        .collect::<Vec<_>>()
                        .join(":")
                })
                .collect::<Vec<_>>()
                .join(",")
        } else {
            String::new()
        };
        let mut gear = Vec::new();
        for (slot, it) in first_list(f[28]).iter().enumerate() {
            let Node::L(it) = it else {
                continue;
            };
            let id = text(it.first());
            if id == "0" {
                continue;
            }
            let ench = texts(it.get(2)).first().copied().unwrap_or("");
            let ench = if ench == "0" { "" } else { ench };
            let gems = texts(it.get(4)).join("+");
            let bonus = texts(it.get(3)).join("+");
            let line = [
                (slot + 1).to_string(),
                id.to_string(),
                ench.to_string(),
                gems,
                bonus,
            ]
            .join(":");
            gear.push(line.trim_end_matches(':').to_string());
        }
        let flat = first_list(f[29]);
        let mut auras = Vec::new();
        let mut i = 0;
        while i + 2 < flat.len() {
            let (sp, st) = (text(flat.get(i + 1)), text(flat.get(i + 2)));
            auras.push(if st == "1" {
                sp.to_string()
            } else {
                format!("{sp}:{st}")
            });
            i += 3;
        }
        self.cinfo.push(CInfo {
            off,
            ms,
            unit,
            spec: f[25].to_string(),
            stats,
            talents,
            gear: gear.join(","),
            auras: auras.join(","),
        });
    }

    /// Finishes the read: the fights still open stay open unless the log is `settled`, and what the next read
    /// needs is returned with the finished fights.
    pub fn finish(mut self, len: u64, scanned: u64, settled: bool, copy: bool) -> Store {
        self.flush(settled);
        let mut segs = Vec::new();
        for s in &self.segs {
            let cands = s
                .counts
                .iter()
                .map(|(u, c)| {
                    (
                        self.units[*u as usize].guid.clone(),
                        self.names.get(u).cloned().unwrap_or_default(),
                        *c,
                    )
                })
                .collect();
            segs.push((s.start, cands));
        }
        let mut owners: Vec<(String, String)> = self
            .owner
            .keys()
            .filter_map(|g| {
                let r = self.root_owner(*g)?;
                Some((
                    self.units[*g as usize].guid.clone(),
                    self.units[r as usize].guid.clone(),
                ))
            })
            .collect();
        owners.sort();
        Store {
            len,
            scanned,
            resume: self.resume,
            commit_ms: self.b,
            commit_end: self.commit_end,
            settled,
            copy,
            segs,
            owners,
            auras: self
                .aura_base
                .iter()
                .map(|(g, s, t)| (self.units[*g as usize].guid.clone(), *s, *t))
                .collect(),
            aura_types: {
                let mut v: Vec<(u32, bool)> =
                    self.aura_type.iter().map(|(k, d)| (*k, *d)).collect();
                v.sort_unstable();
                v
            },
            fights: self.fights,
        }
    }
}
