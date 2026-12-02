//! The second half of [`crate::fights::Builder`]: cutting the lines read so far into fights, deciding which
//! fights can no longer change, and totalling each finished one.

use crate::fights::{Builder, CInfo, Class, ENV_BASE, Fight, GROUP, NPC_FLAG, Pos, UKind};
use std::collections::{HashMap, HashSet};

const GAP_MS: i64 = 15_000;
const STALE_START_MS: i64 = 2 * 3_600_000;
const BACKTRACK_MS: i64 = 30_000;
const POSITION_MS: i64 = 30_000;
const RECENT_MS: i64 = 10_000;
const MIN_EVENTS: i64 = 6;
const AURA_MIN_MS: i64 = 5000;
const AURA_FRACTION: f64 = 0.2;
const AURA_CAP: usize = 20;
const NO_EXTRA: u32 = u32::MAX;

struct EncWin {
    start: i64,
    end: i64,
    id: String,
    name: String,
    diff: String,
    size: String,
    success: String,
    dur: i64,
}

struct Win {
    start: i64,
    end: i64,
    enc: Vec<EncWin>,
}

type Key = (u32, u32);
type SpellKey = (u8, u32, u32, u32);
type SpellRow = [i64; 6];
type EnemyRow = (HashSet<u32>, i64, i64);

#[derive(Default)]
struct Auras {
    ints: HashMap<Key, Vec<(i64, i64)>>,
    order: Vec<Key>,
    applies: HashMap<Key, Vec<i64>>,
    stacks: HashMap<Key, Vec<(i64, i64)>>,
    by_guid: HashMap<u32, Vec<u32>>,
}

impl Auras {
    fn push(&mut self, key: Key, s: i64, e: i64) {
        if !self.ints.contains_key(&key) {
            self.order.push(key);
        }
        self.ints.entry(key).or_default().push((s, e));
    }
}

struct Hit {
    spell: u32,
    amt: i64,
    over: i64,
    src: u32,
}

#[derive(Default)]
struct Agg {
    engaged: HashSet<u32>,
    players: Vec<u32>,
    idx: HashMap<u32, usize>,
    spell: HashMap<SpellKey, SpellRow>,
    enemy: HashMap<u32, EnemyRow>,
    casts: HashMap<(u32, u32, u32), i64>,
    inter: HashMap<SpellKey, i64>,
    deaths: Vec<(i64, u32, Vec<Hit>, Option<Pos>)>,
    first: HashMap<u32, i64>,
    last: HashMap<u32, i64>,
    evn: i64,
}

impl Agg {
    fn pl(&mut self, g: u32) {
        if !self.idx.contains_key(&g) {
            self.players.push(g);
            self.idx.insert(g, self.players.len());
        }
    }

    fn span(&mut self, p: u32, t: i64) {
        self.first.entry(p).or_insert(t);
        self.last.insert(p, t);
    }
}

fn secs(ms: i64) -> String {
    format!("{:.1}", ms as f64 / 1000.0)
}

fn empty0(v: i64) -> String {
    if v == 0 { String::new() } else { v.to_string() }
}

impl Builder {
    fn spell_str(&self, sp: u32) -> String {
        if sp >= ENV_BASE {
            self.envs.items[(sp - ENV_BASE) as usize].clone()
        } else {
            sp.to_string()
        }
    }

    pub(crate) fn root_owner(&self, g: u32) -> Option<u32> {
        let (mut cur, mut depth) = (g, 0);
        loop {
            let o = *self.owner.get(&cur)?;
            if self.is_player(o) {
                return Some(o);
            }
            if depth > 3 {
                return None;
            }
            cur = o;
            depth += 1;
        }
    }

    fn actor(&self, g: u32) -> Option<(u32, u32)> {
        if self.is_player(g) {
            Some((g, 0))
        } else {
            self.root_owner(g).map(|r| (r, self.units[g as usize].npc))
        }
    }

    fn kind(&self, u: u32) -> UKind {
        self.units[u as usize].kind
    }

    pub(crate) fn flush(&mut self, settled: bool) {
        if !self.fed {
            return;
        }
        let h = self.last_ms;
        let b_old = self.b.unwrap_or(i64::MIN);
        let (encw, open_min) = self.encounter_windows(settled, b_old);
        let wins = self.windows(&encw, b_old);
        let hh = open_min.map_or(h, |o| o.min(h));
        let is_final = |w: &Win| {
            settled
                || if w.enc.is_empty() {
                    w.end < hh - GAP_MS
                } else {
                    open_min.is_none_or(|o| w.end < o)
                }
        };
        let n = wins.iter().position(|w| !is_final(w)).unwrap_or(wins.len());
        let mut b_new = if n < wins.len() {
            wins[n].start.min(open_min.unwrap_or(i64::MAX))
        } else if let Some(o) = open_min {
            o.min(h)
        } else if settled {
            h + 1
        } else {
            h
        };
        b_new = b_new.max(b_old);
        let cut = b_new.saturating_sub(BACKTRACK_MS);
        let mi = self.marks.partition_point(|m| m.0 <= cut).saturating_sub(1);
        let (r_ms, r_new) = self
            .marks
            .get(mi)
            .copied()
            .unwrap_or((i64::MIN, self.resume));
        let auras = self.aura_pass(r_new);
        let ci_floor = self.commit_end;
        let mut per: HashMap<usize, Vec<&CInfo>> = HashMap::new();
        for c in &self.cinfo {
            if ci_floor.is_some_and(|e| c.ms <= e) {
                continue;
            }
            let at = wins.partition_point(|w| w.start <= c.ms);
            let wi = if at > 0 && c.ms <= wins[at - 1].end {
                Some(at - 1)
            } else {
                let j = wins.partition_point(|w| w.start < c.ms);
                (j < wins.len() && wins[j].start - c.ms <= 2000).then_some(j)
            };
            if let Some(wi) = wi
                && wi < n
            {
                per.entry(wi).or_default().push(c);
            }
        }
        let mut made = Vec::new();
        let mut end = self.commit_end;
        for (i, w) in wins[..n].iter().enumerate() {
            end = Some(end.map_or(w.end, |e| e.max(w.end)));
            let empty: Vec<&CInfo> = Vec::new();
            if let Some(f) = self.build_fight(w, per.get(&i).unwrap_or(&empty), &auras) {
                made.push(f);
            }
        }
        self.fights.extend(made);
        self.commit_end = end;
        self.b = Some(b_new);
        if self.marks.get(mi).is_some() {
            self.resume = r_new;
            self.marks.drain(..mi);
            let k = self.recs.partition_point(|r| r.off < r_new);
            self.recs.drain(..k);
            let k = self.votes.partition_point(|v| v.ms < b_new);
            self.votes.drain(..k);
            self.encs.retain(|e| e.off >= r_new);
            self.cinfo.retain(|c| c.off >= r_new);
            for p in self.pos.values_mut() {
                p.retain(|x| x.ms >= r_ms);
            }
            self.pos.retain(|_, p| !p.is_empty());
        }
    }

    fn encounter_windows(&self, settled: bool, b_old: i64) -> (Vec<EncWin>, Option<i64>) {
        let mut open: HashMap<&str, usize> = HashMap::new();
        let mut found = Vec::new();
        for (i, e) in self.encs.iter().enumerate() {
            if e.start {
                open.insert(&e.id, i);
            } else if let Some(si) = open.remove(e.id.as_str()) {
                let s = &self.encs[si];
                found.push(EncWin {
                    start: s.ms,
                    end: e.ms,
                    id: e.id.clone(),
                    name: e.name.clone(),
                    diff: s.diff.clone(),
                    size: s.size.clone(),
                    success: e.success.clone(),
                    dur: e.dur,
                });
            }
        }
        found.retain(|w| w.start >= b_old);
        found.sort_by_key(|w| (w.start, w.end));
        let open_min = if settled {
            None
        } else {
            open.values()
                .map(|i| self.encs[*i].ms)
                .filter(|ms| self.last_ms - ms <= STALE_START_MS && *ms >= b_old)
                .min()
        };
        (found, open_min)
    }

    fn windows(&self, encw: &[EncWin], b_old: i64) -> Vec<Win> {
        let mut merged: Vec<Win> = Vec::new();
        for w in encw {
            let one = EncWin {
                start: w.start,
                end: w.end,
                id: w.id.clone(),
                name: w.name.clone(),
                diff: w.diff.clone(),
                size: w.size.clone(),
                success: w.success.clone(),
                dur: w.dur,
            };
            match merged.last_mut() {
                Some(m) if w.start <= m.end => {
                    m.end = m.end.max(w.end);
                    m.enc.push(one);
                }
                _ => merged.push(Win {
                    start: w.start,
                    end: w.end,
                    enc: vec![one],
                }),
            }
        }
        let starts: Vec<i64> = merged.iter().map(|w| w.start).collect();
        let mut trash: Vec<(i64, i64)> = Vec::new();
        let mut cur: Option<(i64, i64)> = None;
        let lo = self.recs.partition_point(|r| r.ms < b_old);
        for r in self.recs[lo..].iter().filter(|r| r.act) {
            let t = r.ms;
            let i = starts.partition_point(|s| *s <= t);
            if i > 0 && t <= merged[i - 1].end {
                if let Some(c) = cur.take() {
                    trash.push(c);
                }
                continue;
            }
            match cur {
                Some(c) if t - c.1 <= GAP_MS => cur = Some((c.0, t)),
                _ => {
                    if let Some(c) = cur {
                        trash.push(c);
                    }
                    cur = Some((t, t));
                }
            }
        }
        trash.extend(cur);
        let mut all = merged;
        all.extend(trash.into_iter().map(|(start, end)| Win {
            start,
            end,
            enc: Vec::new(),
        }));
        all.sort_by_key(|w| (w.start, w.end));
        all
    }

    fn aura_pass(&mut self, r_new: u64) -> Auras {
        let mut state: HashMap<Key, (usize, i64)> = self
            .aura_base
            .iter()
            .enumerate()
            .map(|(i, (g, s, t))| ((*g, *s), (i, *t)))
            .collect();
        let mut seq = self.aura_base.len();
        let mut atype = self.aura_type.clone();
        let mut a = Auras::default();
        let mut snap: Option<Vec<(Key, (usize, i64))>> = None;
        for r in &self.recs {
            if !matches!(
                r.class,
                Class::AuraOn | Class::AuraOff | Class::AuraDose | Class::AuraRefresh
            ) {
                continue;
            }
            if snap.is_none() && r.off >= r_new {
                snap = Some(state.iter().map(|(k, v)| (*k, *v)).collect());
            }
            let key = (r.dst, r.spell);
            let started = |state: &mut HashMap<Key, (usize, i64)>, seq: &mut usize| {
                state.entry(key).or_insert_with(|| {
                    *seq += 1;
                    (*seq - 1, r.ms)
                });
            };
            match r.class {
                Class::AuraOn => {
                    atype.insert(r.spell, r.extra == 1);
                    started(&mut state, &mut seq);
                    a.applies.entry(key).or_default().push(r.ms);
                }
                Class::AuraOff => {
                    if let Some((_, s)) = state.remove(&key) {
                        a.push(key, s, r.ms);
                    }
                }
                Class::AuraDose => {
                    if r.a >= 0 {
                        a.stacks.entry(key).or_default().push((r.ms, r.a));
                    }
                    started(&mut state, &mut seq);
                }
                _ => started(&mut state, &mut seq),
            }
        }
        let snap = snap.unwrap_or_else(|| state.iter().map(|(k, v)| (*k, *v)).collect());
        let mut open: Vec<(Key, (usize, i64))> = state.into_iter().collect();
        open.sort_by_key(|(_, (s, _))| *s);
        for (key, (_, s)) in open {
            a.push(key, s, self.last_ms);
        }
        for key in &a.order {
            a.by_guid.entry(key.0).or_default().push(key.1);
        }
        let mut snap = snap;
        snap.sort_by_key(|(_, (s, _))| *s);
        self.aura_base = snap.into_iter().map(|(k, (_, t))| (k.0, k.1, t)).collect();
        self.aura_type = atype;
        a
    }

    fn logger_at(&self, start: i64) -> Option<u32> {
        let i = self.segs.partition_point(|s| s.start <= start);
        let seg = self.segs.get(i.checked_sub(1)?)?;
        let mut best: Option<(u32, u32)> = None;
        for (u, c) in &seg.counts {
            if best.is_none_or(|b| *c > b.1) {
                best = Some((*u, *c));
            }
        }
        best.map(|b| b.0)
    }

    fn build_fight(&self, w: &Win, ci: &[&CInfo], auras: &Auras) -> Option<Fight> {
        let logger = self.logger_at(w.start)?;
        let lo = self.recs.partition_point(|r| r.ms < w.start);
        let hi = self.recs.partition_point(|r| r.ms <= w.end);
        let mut ag = Agg::default();
        for i in lo..hi {
            self.take(&mut ag, i);
        }
        let mut info: HashMap<u32, &CInfo> = HashMap::new();
        for c in ci {
            info.insert(c.unit, c);
            ag.pl(c.unit);
        }
        if ag.players.is_empty() && ag.spell.is_empty() {
            return None;
        }
        let trash = w.enc.is_empty();
        if trash && (ag.engaged.is_empty() || ag.evn < MIN_EVENTS) {
            return None;
        }
        let mut lines: Vec<(String, String)> = Vec::new();
        let mut push = |code: &str, fields: Vec<String>| {
            lines.push((code.to_string(), fields.join("\t")));
        };
        let vlo = self.votes.partition_point(|v| v.ms < w.start);
        let vhi = self.votes.partition_point(|v| v.ms <= w.end);
        let mut counts: Vec<(u32, u32)> = Vec::new();
        for v in &self.votes[vlo..vhi] {
            for k in [v.a, v.b] {
                if k == 0 {
                    continue;
                }
                match counts.iter_mut().find(|c| c.0 == k) {
                    Some(c) => c.1 += 1,
                    None => counts.push((k, 1)),
                }
            }
        }
        let mut top: Option<(u32, u32)> = None;
        for c in &counts {
            if top.is_none_or(|t| c.1 > t.1) {
                top = Some(*c);
            }
        }
        let inst = top.map_or(String::new(), |t| self.insts.items[t.0 as usize].clone());
        if trash {
            push(
                "FT",
                vec![
                    "t".into(),
                    String::new(),
                    String::new(),
                    String::new(),
                    String::new(),
                    secs(w.end - w.start),
                    inst,
                    ag.evn.to_string(),
                    String::new(),
                ],
            );
        } else {
            let ids: Vec<&str> = w.enc.iter().map(|e| e.id.as_str()).collect();
            let names: Vec<&str> = w.enc.iter().map(|e| e.name.as_str()).collect();
            let ok = w.enc.iter().all(|e| e.success == "1");
            let dur = w.enc.iter().map(|e| e.dur).max().unwrap_or(0);
            push(
                "FT",
                vec![
                    "e".into(),
                    ids.join(","),
                    w.enc[0].diff.clone(),
                    w.enc[0].size.clone(),
                    if ok { "1" } else { "0" }.into(),
                    secs(dur),
                    inst,
                    ag.evn.to_string(),
                    names.join(" + "),
                ],
            );
        }
        for g in &ag.players {
            let p = ag.idx[g];
            let act = match (ag.first.get(g), ag.last.get(g)) {
                (Some(a), Some(b)) => secs(b - a),
                _ => String::new(),
            };
            push(
                "FP",
                vec![
                    p.to_string(),
                    self.units[*g as usize].guid.clone(),
                    self.names.get(g).cloned().unwrap_or_default(),
                    String::new(),
                    info.get(g).map_or(String::new(), |c| c.spec.clone()),
                    self.levels.get(g).cloned().unwrap_or_default(),
                    act,
                    if *g == logger {
                        "1".into()
                    } else {
                        String::new()
                    },
                ],
            );
        }
        for g in &ag.players {
            if let Some(c) = info.get(g) {
                push(
                    "FZ",
                    vec![
                        ag.idx[g].to_string(),
                        c.stats.clone(),
                        c.talents.clone(),
                        c.gear.clone(),
                        c.auras.clone(),
                    ],
                );
            }
        }
        let mut rows: Vec<(&SpellKey, &SpellRow)> = ag.spell.iter().collect();
        rows.sort_by(|a, b| {
            let (ka, kb) = (a.0, b.0);
            (
                ka.0,
                ag.idx[&ka.1],
                &self.npcs.items[ka.2 as usize],
                self.spell_str(ka.3),
            )
                .cmp(&(
                    kb.0,
                    ag.idx[&kb.1],
                    &self.npcs.items[kb.2 as usize],
                    self.spell_str(kb.3),
                ))
        });
        let mut done: HashSet<(u32, u32, u32)> = HashSet::new();
        for ((k, g, by, sp), r) in rows {
            if matches!(k, b'd' | b'h' | b'a') {
                done.insert((*g, *by, *sp));
            }
            push(
                "FS",
                vec![
                    char::from(*k).to_string(),
                    ag.idx[g].to_string(),
                    self.npcs.items[*by as usize].clone(),
                    self.spell_str(*sp),
                    r[0].to_string(),
                    empty0(r[1]),
                    empty0(r[2]),
                    empty0(r[3]),
                    empty0(r[4]),
                    empty0(r[5]),
                ],
            );
        }
        let mut casts: Vec<(&(u32, u32, u32), &i64)> = ag.casts.iter().collect();
        casts.sort_by(|a, b| {
            let key = |k: &(u32, u32, u32)| {
                (
                    &self.units[k.0 as usize].guid,
                    &self.npcs.items[k.1 as usize],
                    self.spell_str(k.2),
                )
            };
            key(a.0).cmp(&key(b.0))
        });
        for ((g, by, sp), n) in casts {
            if !done.contains(&(*g, *by, *sp)) {
                push(
                    "FS",
                    vec![
                        "c".into(),
                        ag.idx[g].to_string(),
                        self.npcs.items[*by as usize].clone(),
                        self.spell_str(*sp),
                        String::new(),
                        String::new(),
                        n.to_string(),
                        String::new(),
                        String::new(),
                        String::new(),
                    ],
                );
            }
        }
        let mut enemies: Vec<(&u32, &EnemyRow)> = ag.enemy.iter().collect();
        enemies.sort_by(|a, b| self.npcs.items[*a.0 as usize].cmp(&self.npcs.items[*b.0 as usize]));
        for (n, (seen, died, taken)) in enemies {
            push(
                "FE",
                vec![
                    self.npcs.items[*n as usize].clone(),
                    seen.len().to_string(),
                    empty0(*died),
                    empty0(*taken),
                ],
            );
        }
        let mut inter: Vec<(&SpellKey, &i64)> = ag.inter.iter().collect();
        inter.sort_by(|a, b| {
            let key = |k: &(u8, u32, u32, u32)| {
                (
                    k.0,
                    &self.units[k.1 as usize].guid,
                    k.2.to_string(),
                    if k.3 == NO_EXTRA {
                        String::new()
                    } else {
                        k.3.to_string()
                    },
                )
            };
            key(a.0).cmp(&key(b.0))
        });
        for ((k, g, sp, ex), n) in inter {
            push(
                "FI",
                vec![
                    char::from(*k).to_string(),
                    ag.idx[g].to_string(),
                    sp.to_string(),
                    if *ex == NO_EXTRA {
                        String::new()
                    } else {
                        ex.to_string()
                    },
                    n.to_string(),
                ],
            );
        }
        for (t, g, hits, pos) in &ag.deaths {
            let hs: Vec<String> = hits
                .iter()
                .map(|h| {
                    let by = &self.npcs.items[self.units[h.src as usize].npc as usize];
                    let by = if self.is_player(h.src) {
                        String::new()
                    } else {
                        by.clone()
                    };
                    let by = if by.is_empty() {
                        ag.idx
                            .get(&h.src)
                            .map_or(String::new(), |p| format!("p{p}"))
                    } else {
                        by
                    };
                    let over = if h.over != 0 {
                        h.over.to_string()
                    } else {
                        String::new()
                    };
                    format!("{}:{}:{}:{}", self.spell_str(h.spell), h.amt, over, by)
                        .trim_end_matches(':')
                        .to_string()
                })
                .collect();
            let (x, y, m) = pos.map_or((String::new(), String::new(), String::new()), |p| {
                (p.x.to_string(), p.y.to_string(), p.map.to_string())
            });
            push(
                "FD",
                vec![
                    ag.idx[g].to_string(),
                    secs(t - w.start),
                    x,
                    y,
                    m,
                    hs.join(","),
                ],
            );
        }
        let dur = (w.end - w.start).max(1);
        for g in &ag.players {
            let mut rows: Vec<(u32, i64, usize, Option<i64>)> = Vec::new();
            for sp in auras.by_guid.get(g).into_iter().flatten() {
                let key = (*g, *sp);
                let up: i64 = auras.ints[&key]
                    .iter()
                    .map(|(s, e)| {
                        let (a, b) = ((*s).max(w.start), (*e).min(w.end));
                        if b > a { b - a } else { 0 }
                    })
                    .sum();
                if up <= 0 {
                    continue;
                }
                let apps = auras.applies.get(&key).map_or(0, |v| {
                    v.iter().filter(|x| **x >= w.start && **x <= w.end).count()
                });
                let mx = auras.stacks.get(&key).and_then(|v| {
                    v.iter()
                        .filter(|(t, _)| *t >= w.start && *t <= w.end)
                        .map(|x| x.1)
                        .max()
                });
                rows.push((*sp, up, apps, mx));
            }
            let mut keep: Vec<_> = rows
                .into_iter()
                .filter(|(_, up, apps, _)| {
                    *apps != 0 && *up >= AURA_MIN_MS && *up as f64 / dur as f64 >= AURA_FRACTION
                })
                .collect();
            keep.sort_by_key(|r| (std::cmp::Reverse(r.1), r.0));
            keep.truncate(AURA_CAP);
            for (sp, up, apps, mx) in keep {
                let debuff = self.aura_type.get(&sp).copied().unwrap_or(false);
                push(
                    "FA",
                    vec![
                        ag.idx[g].to_string(),
                        if debuff { "d" } else { "b" }.into(),
                        sp.to_string(),
                        secs(up),
                        if apps == 0 {
                            String::new()
                        } else {
                            apps.to_string()
                        },
                        mx.map_or(String::new(), |m| m.to_string()),
                    ],
                );
            }
        }
        Some(Fight {
            start: w.start,
            logger_guid: self.units[logger as usize].guid.clone(),
            logger: self.names.get(&logger).cloned().unwrap_or_default(),
            lines,
        })
    }

    fn take(&self, ag: &mut Agg, i: usize) {
        let r = self.recs[i];
        let (sgrp, dgrp) = (r.sf & GROUP != 0, r.df & GROUP != 0);
        let creature = |u: u32, grp: bool, fl: u32| {
            matches!(self.kind(u), UKind::Creature | UKind::Vehicle) && !grp && fl & NPC_FLAG != 0
        };
        let mut qual = sgrp || dgrp;
        if matches!(r.class, Class::Damage | Class::Miss) {
            if sgrp && creature(r.dst, dgrp, r.df) {
                ag.engaged.insert(r.dst);
            }
            if dgrp && creature(r.src, sgrp, r.sf) {
                ag.engaged.insert(r.src);
            }
            if ag.engaged.contains(&r.src) || ag.engaged.contains(&r.dst) {
                qual = true;
            }
        }
        if r.class == Class::Died {
            qual = qual || ag.engaged.contains(&r.dst) || self.is_player(r.dst);
        }
        if !qual {
            return;
        }
        let dst_player = self.is_player(r.dst);
        let t = r.ms;
        match r.class {
            Class::Damage if r.ok => {
                ag.evn += 1;
                let dk = self.kind(r.dst);
                if let Some((p, pet)) = self.actor(r.src)
                    && (r.df & NPC_FLAG != 0
                        || matches!(dk, UKind::Creature | UKind::Vehicle | UKind::Pet)
                        || (dst_player && r.dst != r.src))
                {
                    ag.pl(p);
                    let row = ag.spell.entry((b'd', p, pet, r.spell)).or_default();
                    row[0] += r.a;
                    row[1] += r.b;
                    row[2] += 1;
                    row[3] += i64::from(r.crit);
                    row[5] += r.c;
                    ag.span(p, t);
                    if matches!(dk, UKind::Creature | UKind::Vehicle) && !dgrp {
                        let en = ag.enemy.entry(self.units[r.dst as usize].npc).or_default();
                        en.0.insert(r.dst);
                        en.2 += (r.a - r.b).max(0);
                    }
                }
                if dst_player {
                    ag.pl(r.dst);
                    let by = self.units[r.src as usize].npc;
                    let row = ag.spell.entry((b't', r.dst, by, r.spell)).or_default();
                    row[0] += r.a;
                    row[1] += r.b;
                    row[2] += 1;
                    row[3] += i64::from(r.crit);
                    row[5] += r.c;
                }
            }
            Class::Env if r.ok => {
                ag.evn += 1;
                if dst_player {
                    ag.pl(r.dst);
                    let row = ag.spell.entry((b't', r.dst, 0, r.spell)).or_default();
                    row[0] += r.a;
                    row[1] += r.b;
                    row[2] += 1;
                    row[5] += r.c;
                }
            }
            Class::Heal if r.ok => {
                ag.evn += 1;
                if let Some((p, pet)) = self.actor(r.src) {
                    ag.pl(p);
                    let row = ag.spell.entry((b'h', p, pet, r.spell)).or_default();
                    row[0] += (r.a - r.b).max(0);
                    row[1] += r.b;
                    row[2] += 1;
                    row[3] += i64::from(r.crit);
                    ag.span(p, t);
                }
                if dst_player {
                    ag.pl(r.dst);
                }
            }
            Class::Miss if r.ok => {
                ag.evn += 1;
                if let Some((p, pet)) = self.actor(r.src) {
                    ag.pl(p);
                    ag.spell.entry((b'd', p, pet, r.spell)).or_default()[4] += 1;
                }
                if dst_player {
                    ag.pl(r.dst);
                    let by = self.units[r.src as usize].npc;
                    ag.spell.entry((b't', r.dst, by, r.spell)).or_default()[4] += 1;
                }
            }
            Class::Absorbed if r.ok => {
                ag.evn += 1;
                if let Some((p, pet)) = self.actor(r.other) {
                    ag.pl(p);
                    let row = ag.spell.entry((b'a', p, pet, r.spell)).or_default();
                    row[0] += r.a;
                    row[2] += 1;
                }
                if dst_player {
                    ag.pl(r.dst);
                }
            }
            Class::Cast if r.ok => {
                if let Some((p, pet)) = self.actor(r.src) {
                    ag.pl(p);
                    *ag.casts.entry((p, pet, r.spell)).or_default() += 1;
                }
            }
            Class::Interrupt | Class::Dispel | Class::Steal if r.ok => {
                if let Some((p, _)) = self.actor(r.src) {
                    ag.pl(p);
                    let k = match r.class {
                        Class::Interrupt => b'i',
                        Class::Dispel => b'x',
                        _ => b's',
                    };
                    *ag.inter.entry((k, p, r.spell, r.extra)).or_default() += 1;
                }
            }
            Class::Resurrect if r.ok => {
                if let Some((p, _)) = self.actor(r.src) {
                    ag.pl(p);
                    *ag.inter.entry((b'r', p, r.spell, NO_EXTRA)).or_default() += 1;
                }
                if dst_player {
                    ag.pl(r.dst);
                }
            }
            Class::Died => {
                if dst_player {
                    ag.pl(r.dst);
                    let hits = self.last_hits(i, r.dst);
                    let pos = self.pos.get(&r.dst).and_then(|v| {
                        let k = v.partition_point(|x| x.ms <= t);
                        v.get(k.checked_sub(1)?)
                            .filter(|x| t - x.ms <= POSITION_MS)
                            .copied()
                    });
                    ag.deaths.push((t, r.dst, hits, pos));
                } else if matches!(self.kind(r.dst), UKind::Creature | UKind::Vehicle) {
                    let en = ag.enemy.entry(self.units[r.dst as usize].npc).or_default();
                    en.0.insert(r.dst);
                    en.1 += 1;
                }
                ag.evn += 1;
            }
            _ => {}
        }
    }

    fn last_hits(&self, i: usize, player: u32) -> Vec<Hit> {
        let t = self.recs[i].ms;
        let mut hits = Vec::new();
        for r in self.recs[..i].iter().rev() {
            if t - r.ms > RECENT_MS {
                break;
            }
            if r.dst == player && r.ok && matches!(r.class, Class::Damage | Class::Env) {
                hits.push(Hit {
                    spell: r.spell,
                    amt: r.a,
                    over: r.b,
                    src: r.src,
                });
                if hits.len() >= 5 {
                    break;
                }
            }
        }
        hits
    }
}
