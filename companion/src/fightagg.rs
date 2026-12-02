//! The second half of [`crate::fights::Builder`]: totalling each finished fight and writing its lines.

use crate::fights::{Builder, CInfo, Class, ENV_BASE, GROUP, NPC_FLAG, Pos, UKind};
use crate::fightwin::{Auras, Win};
use crate::store::Fight;
use std::collections::{HashMap, HashSet};

const POSITION_MS: i64 = 30_000;
const RECENT_MS: i64 = 10_000;
const MIN_EVENTS: i64 = 6;
const AURA_MIN_MS: i64 = 5000;
const AURA_FRACTION: f64 = 0.2;
const AURA_CAP: usize = 20;
const NO_EXTRA: u32 = u32::MAX;

type SpellKey = (u8, u32, u32, u32);
type SpellRow = [i64; 6];
type EnemyRow = (HashSet<u32>, i64, i64);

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
    name: HashMap<u32, u32>,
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

    pub(crate) fn root_owner(&self, g: u32, off: u64) -> Option<u32> {
        let (mut cur, mut depth) = (g, 0);
        loop {
            let (o, named) = *self.owner.get(&cur)?;
            if named > off {
                return None;
            }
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

    fn actor(&self, g: u32, off: u64) -> Option<(u32, u32)> {
        if self.is_player(g) {
            Some((g, 0))
        } else {
            self.root_owner(g, off)
                .map(|r| (r, self.units[g as usize].npc))
        }
    }

    fn kind(&self, u: u32) -> UKind {
        self.units[u as usize].kind
    }

    fn level_in(&self, g: u32, w: &Win) -> String {
        let Some(v) = self.pos.get(&g) else {
            return String::new();
        };
        let lo = v.partition_point(|x| x.ms < w.start);
        v[lo..]
            .iter()
            .take_while(|x| x.ms <= w.end)
            .find(|x| x.seg == w.seg && x.level >= 0)
            .map_or(String::new(), |x| x.level.to_string())
    }

    pub(crate) fn build_fight(&self, w: &Win, ci: &[&CInfo], auras: &Auras) -> Option<Fight> {
        let seg = self.segs.get(w.seg as usize)?;
        if seg.logger.is_empty() || seg.known_ms.is_none_or(|k| k > w.end) {
            return None;
        }
        let logger = self.unit_ix.get(&seg.logger).copied();
        let lo = self.recs.partition_point(|r| r.ms < w.start);
        let hi = self.recs.partition_point(|r| r.ms <= w.end);
        let mut ag = Agg::default();
        for i in lo..hi {
            if self.recs[i].seg == w.seg {
                self.take(&mut ag, i);
            }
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
                    ag.name
                        .get(g)
                        .map_or(String::new(), |n| self.pnames.items[*n as usize].clone()),
                    String::new(),
                    info.get(g).map_or(String::new(), |c| c.spec.clone()),
                    self.level_in(*g, w),
                    act,
                    if Some(*g) == logger {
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
                    if r[2] == 0 && r[4] > 0 {
                        String::new()
                    } else {
                        r[0].to_string()
                    },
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
            logger_guid: seg.logger.clone(),
            logger: logger.and_then(|u| ag.name.get(&u)).map_or_else(
                || seg.name.clone(),
                |n| self.pnames.items[*n as usize].clone(),
            ),
            lines,
        })
    }

    fn take(&self, ag: &mut Agg, i: usize) {
        let r = self.recs[i];
        if r.sn != 0 {
            ag.name.entry(r.src).or_insert(r.sn);
        }
        if r.dn != 0 {
            ag.name.entry(r.dst).or_insert(r.dn);
        }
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
                if let Some((p, pet)) = self.actor(r.src, r.off)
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
                }
            }
            Class::Heal if r.ok => {
                ag.evn += 1;
                if let Some((p, pet)) = self.actor(r.src, r.off) {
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
                if let Some((p, pet)) = self.actor(r.src, r.off) {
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
                if let Some((p, pet)) = self.actor(r.other, r.off) {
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
                if let Some((p, pet)) = self.actor(r.src, r.off) {
                    ag.pl(p);
                    *ag.casts.entry((p, pet, r.spell)).or_default() += 1;
                }
            }
            Class::Interrupt | Class::Dispel | Class::Steal if r.ok => {
                if let Some((p, _)) = self.actor(r.src, r.off) {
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
                if let Some((p, _)) = self.actor(r.src, r.off) {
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
                        v[..k]
                            .iter()
                            .rev()
                            .take_while(|x| t - x.ms <= POSITION_MS)
                            .find(|x| x.placed && x.seg == r.seg)
                            .copied()
                    });
                    ag.deaths.push((t, r.dst, hits, pos));
                } else if self.hostile_death(&r) {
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
        let seg = self.recs[i].seg;
        for r in self.recs[..i].iter().rev() {
            if t - r.ms > RECENT_MS || r.seg != seg {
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
