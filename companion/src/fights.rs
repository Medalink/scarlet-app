//! The fights of the combat log: the lines `FT`, `FP`, `FZ`, `FS`, `FE`, `FI`, `FD` and `FA` of docs/FORMAT.md
//! ("Combat log fights"). A [`Builder`] is fed the lines of the one scan `combatlog` makes, keeps what a fight
//! still open needs, and turns every finished fight into lines. [`crate::store::Store`] is what is kept between
//! scans, so a growing log is read on from where the open part starts and a finished fight is never built twice.

use crate::logline::{advanced_at, flags, short};
use crate::store::{Fight, SegState, Store};
use std::collections::HashMap;

pub(crate) const GROUP: u32 = 0x7;
pub(crate) const NPC_FLAG: u32 = 0x800;
pub(crate) const ENV_BASE: u32 = 1 << 31;
const MINE: u32 = 0x1;
const MAX_RECS: usize = 1_500_000;
const MARK_MS: i64 = 1000;
const LOG_VERSION: &str = "22";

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
    pub seg: u32,
    pub sn: u32,
    pub dn: u32,
}

#[derive(Clone, Copy)]
pub(crate) struct Pos {
    pub ms: i64,
    pub x: i32,
    pub y: i32,
    pub map: i32,
    pub level: i16,
    pub seg: u32,
    pub placed: bool,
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
    pub seg: u32,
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
    pub seg: u32,
    pub unit: u32,
    pub spec: String,
    pub stats: String,
    pub talents: String,
    pub gear: String,
    pub auras: String,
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

    pub(crate) fn get(&mut self, s: &str) -> u32 {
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

/// Builds the fights of one log from its lines, in order.
pub struct Builder {
    pub(crate) units: Vec<Unit>,
    pub(crate) unit_ix: HashMap<String, u32>,
    pub(crate) insts: Interner,
    pub(crate) npcs: Interner,
    pub(crate) envs: Interner,
    pub(crate) pnames: Interner,
    pub(crate) owner: HashMap<u32, (u32, u64)>,
    pub(crate) pos: HashMap<u32, Vec<Pos>>,
    pub(crate) recs: Vec<Rec>,
    pub(crate) votes: Vec<Vote>,
    pub(crate) encs: Vec<Enc>,
    pub(crate) cinfo: Vec<CInfo>,
    pub(crate) marks: Vec<(i64, u64)>,
    pub(crate) segs: Vec<SegState>,
    cur: Option<usize>,
    flush_at: usize,
    pub(crate) aura_base: Vec<(u32, u32, i64)>,
    pub(crate) aura_type: HashMap<u32, bool>,
    pub(crate) fights: Vec<Fight>,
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
            pnames: Interner::new(),
            owner: HashMap::new(),
            pos: HashMap::new(),
            recs: Vec::new(),
            votes: Vec::new(),
            encs: Vec::new(),
            cinfo: Vec::new(),
            marks: Vec::new(),
            segs: store.segs,
            cur: None,
            flush_at: MAX_RECS,
            aura_base: Vec::new(),
            aura_type: HashMap::new(),
            fights: store.fights,
            last_ms: 0,
            b: store.commit_ms,
            commit_end: store.commit_end,
            resume: store.resume,
            fed: false,
        };
        for (g, o, off) in store.owners {
            let (g, o) = (b.unit(&g), b.unit(&o));
            b.owner.entry(g).or_insert((o, off));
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

    fn header(&mut self, off: u64, f: &[&str]) {
        let read = f.get(1) == Some(&LOG_VERSION)
            && f.get(2) == Some(&"ADVANCED_LOG_ENABLED")
            && f.get(3) == Some(&"1");
        let i = match self.segs.binary_search_by_key(&off, |s| s.off) {
            Ok(i) => i,
            Err(i) if i == self.segs.len() => {
                self.segs.push(SegState {
                    off,
                    read,
                    logger: String::new(),
                    name: String::new(),
                    known_ms: None,
                });
                i
            }
            Err(_) => return,
        };
        self.cur = Some(i);
    }

    fn segment(&mut self, off: u64) -> Option<usize> {
        if self.cur.is_none() {
            self.cur = self.segs.partition_point(|s| s.off <= off).checked_sub(1);
        }
        self.cur
    }

    fn player_name(&mut self, u: u32, name: &str) -> u32 {
        let n = short(name);
        if self.is_player(u) && n != "Unknown" {
            self.pnames.get(n)
        } else {
            0
        }
    }

    pub(crate) fn hostile_death(&self, r: &Rec) -> bool {
        r.class == Class::Died
            && matches!(
                self.units[r.dst as usize].kind,
                UKind::Creature | UKind::Vehicle
            )
            && r.df & GROUP == 0
            && self.root_owner(r.dst, r.off).is_none()
    }

    /// Takes one line of the log: `off` is where it starts, `ms` its time, `f` its fields.
    pub fn feed(&mut self, off: u64, ms: i64, f: &[&str]) {
        let e = f[0];
        if e == "COMBAT_LOG_VERSION" {
            self.header(off, f);
            return;
        }
        let Some(si) = self.segment(off) else {
            return;
        };
        if !self.segs[si].read {
            return;
        }
        let seg = u32::try_from(si).unwrap_or(u32::MAX);
        self.last_ms = ms;
        self.fed = true;
        if self.marks.last().is_none_or(|m| ms - m.0 >= MARK_MS) {
            self.marks.push((ms, off));
        }
        match e {
            "ENCOUNTER_START" if f.len() >= 5 => {
                self.encs.push(Enc {
                    off,
                    ms,
                    seg,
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
                    seg,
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
                self.combatant(off, ms, seg, f);
                return;
            }
            _ => {}
        }
        if f.len() < 9 {
            return;
        }
        let (src, dst) = (self.unit(f[1]), self.unit(f[5]));
        let (sf, df) = (flags(f[3]), flags(f[7]));
        if self.segs[si].logger.is_empty() {
            for (u, name, fl) in [(src, f[2], sf), (dst, f[6], df)] {
                if self.is_player(u) && fl & MINE != 0 {
                    let s = &mut self.segs[si];
                    s.logger = self.units[u as usize].guid.clone();
                    s.name = short(name).to_string();
                    s.known_ms = Some(ms);
                    break;
                }
            }
        }
        let (sn, dn) = (self.player_name(src, f[2]), self.player_name(dst, f[6]));
        if e == "SPELL_SUMMON" && self.is_player(src) && !self.is_player(dst) {
            self.owner.entry(dst).or_insert((src, off));
        }
        if let Some(a) = advanced_at(e)
            && f.len() >= a + 19
        {
            self.advanced(off, ms, seg, &f[a..a + 19]);
        }
        let (ia, ib) = (self.units[src as usize].inst, self.units[dst as usize].inst);
        if ia != 0 || ib != 0 {
            self.votes.push(Vote { ms, a: ia, b: ib });
        }
        if let Some(mut rec) = self.record(off, ms, e, f, src, dst, sf, df) {
            (rec.seg, rec.sn, rec.dn) = (seg, sn, dn);
            self.recs.push(rec);
            if self.recs.len() >= self.flush_at {
                self.flush(false);
                self.flush_at = MAX_RECS.max(self.recs.len() + MAX_RECS / 2);
            }
        }
    }

    /// Finishes the read: the fights still open stay open unless the log is `settled`, and what the next read
    /// needs is returned with the finished fights.
    pub fn finish(mut self, len: u64, scanned: u64, settled: bool, copy: bool) -> Store {
        self.flush(settled);
        let mut owners: Vec<(String, String, u64)> = self
            .owner
            .iter()
            .map(|(g, (o, off))| {
                (
                    self.units[*g as usize].guid.clone(),
                    self.units[*o as usize].guid.clone(),
                    *off,
                )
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
            rev: crate::combatlog::PARSER_REV,
            segs: self.segs,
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
