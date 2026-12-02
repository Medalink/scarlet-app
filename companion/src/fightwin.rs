//! The first half of [`crate::fights::Builder`]: cutting the lines read so far into windows, deciding which windows
//! can no longer change, and committing the finished ones.

use crate::fights::{Builder, CInfo, Class};
use std::collections::HashMap;

const GAP_MS: i64 = 15_000;
const MAX_FIGHT_MS: i64 = 30 * 60_000;
const LAST_KILL_MS: i64 = 1000;
const BACKTRACK_MS: i64 = 30_000;

pub(crate) struct EncWin {
    pub(crate) seg: u32,
    pub(crate) start: i64,
    pub(crate) end: i64,
    pub(crate) id: String,
    pub(crate) name: String,
    pub(crate) diff: String,
    pub(crate) size: String,
    pub(crate) success: String,
    pub(crate) dur: i64,
}

pub(crate) struct Win {
    pub(crate) seg: u32,
    pub(crate) start: i64,
    pub(crate) end: i64,
    pub(crate) enc: Vec<EncWin>,
}

pub(crate) type Key = (u32, u32);

#[derive(Default)]
pub(crate) struct Auras {
    pub(crate) ints: HashMap<Key, Vec<(i64, i64)>>,
    pub(crate) order: Vec<Key>,
    pub(crate) applies: HashMap<Key, Vec<i64>>,
    pub(crate) stacks: HashMap<Key, Vec<(i64, i64)>>,
    pub(crate) by_guid: HashMap<u32, Vec<u32>>,
}

impl Auras {
    fn push(&mut self, key: Key, s: i64, e: i64) {
        if !self.ints.contains_key(&key) {
            self.order.push(key);
        }
        self.ints.entry(key).or_default().push((s, e));
    }
}

impl Builder {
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
            }
            .filter(|i| wins[*i].seg == c.seg);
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
            } else if let Some(si) = open.remove(e.id.as_str())
                && self.encs[si].seg == e.seg
                && e.ms - self.encs[si].ms <= MAX_FIGHT_MS
            {
                let s = &self.encs[si];
                found.push(EncWin {
                    seg: s.seg,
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
        let last_seg = u32::try_from(self.segs.len().saturating_sub(1)).unwrap_or(u32::MAX);
        let open_min = if settled {
            None
        } else {
            open.values()
                .map(|i| &self.encs[*i])
                .filter(|e| {
                    e.seg == last_seg && self.last_ms - e.ms <= MAX_FIGHT_MS && e.ms >= b_old
                })
                .map(|e| e.ms)
                .min()
        };
        (found, open_min)
    }

    fn windows(&self, encw: &[EncWin], b_old: i64) -> Vec<Win> {
        let mut merged: Vec<Win> = Vec::new();
        for w in encw {
            let one = EncWin {
                seg: w.seg,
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
                Some(m) if w.start <= m.end && w.seg == m.seg => {
                    m.end = m.end.max(w.end);
                    m.enc.push(one);
                }
                _ => merged.push(Win {
                    seg: w.seg,
                    start: w.start,
                    end: w.end,
                    enc: vec![one],
                }),
            }
        }
        let starts: Vec<i64> = merged.iter().map(|w| w.start).collect();
        let inside = |t: i64| {
            let i = starts.partition_point(|s| *s <= t);
            i > 0 && t <= merged[i - 1].end
        };
        let mut trash: Vec<(u32, i64, i64)> = Vec::new();
        let mut cur: Option<(u32, i64, i64)> = None;
        let lo = self.recs.partition_point(|r| r.ms < b_old);
        for r in &self.recs[lo..] {
            let t = r.ms;
            if r.act {
                if inside(t) {
                    if let Some(c) = cur.take() {
                        trash.push(c);
                    }
                    continue;
                }
                match cur {
                    Some(c) if c.0 == r.seg && t - c.2 <= GAP_MS && t - c.1 < MAX_FIGHT_MS => {
                        cur = Some((c.0, c.1, t));
                    }
                    _ => {
                        if let Some(c) = cur {
                            trash.push(c);
                        }
                        cur = Some((r.seg, t, t));
                    }
                }
            } else if let Some(c) = cur
                && c.0 == r.seg
                && t >= c.2
                && t - c.2 <= LAST_KILL_MS
                && !inside(t)
                && self.hostile_death(r)
            {
                cur = Some((c.0, c.1, t));
            }
        }
        trash.extend(cur);
        let mut all = merged;
        all.extend(trash.into_iter().map(|(seg, start, end)| Win {
            seg,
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
}
