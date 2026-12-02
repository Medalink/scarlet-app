//! Lines from what the game client has cached, added to a recording before it is uploaded: the name of a creature,
//! object, spell or item the session uses but never names, and what kind of creature a creature is. Only ids the
//! session already refers to get a line, and a name or kind the session has itself is never replaced.

use crate::clientcache::Cached;
use scarlet_part::payload::Ev;
use scarlet_part::tables::NameRefs;
use std::collections::{BTreeMap, HashMap, HashSet};

const NAMES: [(&str, &str); 4] = [
    ("npc", "N"),
    ("object", "ON"),
    ("spell", "SN"),
    ("item", "IN"),
];
const ENEMIES_FIELD: usize = 5;
const ENEMIES_MAX: usize = 15;

struct Slot<'a> {
    kind: u8,
    code: &'static str,
    names: &'a BTreeMap<u32, String>,
    named: HashSet<u32>,
    seen: HashSet<u32>,
}

#[derive(Default)]
struct Creatures {
    typed: HashSet<u32>,
    listed: HashSet<u32>,
}

struct Pending {
    at: usize,
    slot: usize,
    id: u32,
}

fn leading_id(token: &str) -> Option<u32> {
    let digits: String = token.chars().take_while(char::is_ascii_digit).collect();
    digits.parse().ok()
}

fn flush(
    slots: &mut [Slot<'_>],
    creatures: &mut Creatures,
    kinds: &BTreeMap<u32, crate::clientcache::Kind>,
    pending: &mut Vec<Pending>,
    inserts: &mut BTreeMap<usize, Vec<String>>,
) {
    for p in pending.drain(..) {
        let slot = &slots[p.slot];
        let lines = inserts.entry(p.at).or_default();
        if !slot.named.contains(&p.id)
            && let Some(name) = slot.names.get(&p.id)
        {
            lines.push(format!("{}\t{}\t{name}", slot.code, p.id));
        }
        if p.slot == 0
            && !creatures.typed.contains(&p.id)
            && !creatures.listed.contains(&p.id)
            && let Some(fields) = kinds.get(&p.id).and_then(|k| k.ns_fields())
        {
            lines.push(format!("NS\t{}{fields}", p.id));
        }
    }
    for slot in slots {
        slot.named.clear();
        slot.seen.clear();
    }
    *creatures = Creatures::default();
}

/// `events` with the client-cache lines of each session put in front of the first line that uses the id. Does
/// nothing when the cache is empty.
pub fn inject(events: &mut Vec<Ev>, cached: &Cached, creature_names: &BTreeMap<u32, String>) {
    let refs = NameRefs::get();
    if events.is_empty() || (cached.is_empty() && creature_names.is_empty()) {
        return;
    }
    let sources = [
        creature_names,
        &cached.objects,
        &cached.spells,
        &cached.items,
    ];
    let mut slots: Vec<Slot> = NAMES
        .iter()
        .zip(sources)
        .filter_map(|((kind, code), names)| {
            Some(Slot {
                kind: refs.kind_index(kind)?,
                code,
                names,
                named: HashSet::new(),
                seen: HashSet::new(),
            })
        })
        .collect();
    if slots.len() != NAMES.len() {
        return;
    }
    events.sort_by_key(|ev| ev.ms);
    let defs: HashMap<&str, usize> = slots.iter().enumerate().map(|(i, s)| (s.code, i)).collect();
    let mut creatures = Creatures::default();
    let mut open = false;
    let mut pending: Vec<Pending> = Vec::new();
    let mut inserts: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for (idx, ev) in events.iter().enumerate() {
        let mut parts = ev.text.split('\t');
        let code = parts.next().unwrap_or_default();
        let fields: Vec<&str> = parts.collect();
        if code == "S" && open {
            flush(
                &mut slots,
                &mut creatures,
                &cached.creatures,
                &mut pending,
                &mut inserts,
            );
        }
        if code == "S" {
            open = true;
        }
        if let Some(&slot) = defs.get(code) {
            if let Some(id) = fields.first().and_then(|s| s.parse::<u32>().ok()) {
                slots[slot].named.insert(id);
            }
        } else {
            match code {
                "NS" => {
                    if let (Some(id), Some(kind)) = (
                        fields.first().and_then(|s| s.parse::<u32>().ok()),
                        fields.get(3),
                    ) && !kind.is_empty()
                    {
                        creatures.typed.insert(id);
                    }
                }
                "DM" if fields.first() == Some(&"e") => {
                    creatures.listed.extend(
                        fields
                            .get(ENEMIES_FIELD)
                            .into_iter()
                            .flat_map(|list| list.split(',').take(ENEMIES_MAX))
                            .filter_map(|token| leading_id(token.split(':').next()?)),
                    );
                }
                _ => {}
            }
            refs.collect(code, &fields, &mut |kind, raw| {
                let Ok(id) = u32::try_from(raw) else {
                    return;
                };
                let Some(i) = slots.iter().position(|s| s.kind == kind) else {
                    return;
                };
                let known = slots[i].names.contains_key(&id)
                    || (i == 0 && cached.creatures.contains_key(&id));
                if known && slots[i].seen.insert(id) {
                    pending.push(Pending {
                        at: idx,
                        slot: i,
                        id,
                    });
                }
            });
        }
        if code == "ES" {
            flush(
                &mut slots,
                &mut creatures,
                &cached.creatures,
                &mut pending,
                &mut inserts,
            );
            open = false;
        }
    }
    flush(
        &mut slots,
        &mut creatures,
        &cached.creatures,
        &mut pending,
        &mut inserts,
    );
    inserts.retain(|_, lines| !lines.is_empty());
    if inserts.is_empty() {
        return;
    }
    let added: usize = inserts.values().map(Vec::len).sum();
    let mut out = Vec::with_capacity(events.len() + added);
    for (idx, ev) in events.drain(..).enumerate() {
        for text in inserts.remove(&idx).into_iter().flatten() {
            out.push(Ev { ms: ev.ms, text });
        }
        out.push(ev);
    }
    *events = out;
}
