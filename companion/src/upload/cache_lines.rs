//! Lines from what the game client has cached, added to a recording before it is uploaded: the name of a creature,
//! object, spell or item a session uses but never names, and, once for a character, what kind of creature a creature
//! is when no sighting of the character's says. Only ids the recording already refers to get a line, and a name or
//! kind the recording has itself is never replaced. A kind is added only where a line of a group that is on shows the
//! player was with the creature.

use crate::clientcache::{Cached, Kind};
use scarlet_part::build::Options;
use scarlet_part::payload::Ev;
use scarlet_part::tables::{Groups, NameRefs};
use std::collections::{BTreeMap, HashMap, HashSet};

const NAMES: [(&str, &str); 4] = [
    ("npc", "N"),
    ("object", "ON"),
    ("spell", "SN"),
    ("item", "IN"),
];
const NPC_SLOT: usize = 0;
const SIGHTING: &str = "NS";
const SIGHTING_TYPE_FIELD: usize = 3;
const KILL: &str = "K";
const KILL_BY_FIELD: usize = 1;
const KILL_BY_THE_PLAYER: [&str; 2] = ["1", "2"];
const PLAYER_WAS_WITH_THE_CREATURE: [&str; 17] = [
    "NS", "X", "LO", "NP", "NI", "NW", "GS", "GO", "QD", "VB", "VS", "TB", "TC", "I", "PN", "DR",
    "DM",
];
const ALWAYS_SENT_GROUPS: [&str; 2] = ["core", "names"];

struct Slot<'a> {
    kind: u8,
    code: &'static str,
    names: &'a BTreeMap<u32, String>,
    named: HashSet<u32>,
    seen: HashSet<u32>,
}

struct Unnamed {
    at: usize,
    slot: usize,
    id: u32,
}

fn sent(on: &Options, code: &str) -> bool {
    let groups = Groups::get();
    groups.of_code(code).is_some_and(|group| {
        let key = groups.key(group);
        ALWAYS_SENT_GROUPS.contains(&key) || on.on.contains(key)
    })
}

fn player_was_with_the_creature(code: &str, fields: &[&str]) -> bool {
    match code {
        KILL => fields
            .get(KILL_BY_FIELD)
            .is_some_and(|by| KILL_BY_THE_PLAYER.contains(by)),
        _ => PLAYER_WAS_WITH_THE_CREATURE.contains(&code),
    }
}

fn typed_sighting(ev: &Ev) -> Option<u32> {
    let mut parts = ev.text.split('\t');
    (parts.next() == Some(SIGHTING)).then_some(())?;
    let id = parts.next()?.parse().ok()?;
    let kind = parts.nth(SIGHTING_TYPE_FIELD - 1)?;
    (!kind.is_empty()).then_some(id)
}

struct Kinds<'a> {
    cached: &'a BTreeMap<u32, Kind>,
    on: &'a Options,
    sightings_sent: bool,
    settled: HashSet<u32>,
}

impl<'a> Kinds<'a> {
    fn new(cached: &'a BTreeMap<u32, Kind>, on: &'a Options, events: &[Ev]) -> Self {
        Kinds {
            cached,
            on,
            sightings_sent: sent(on, SIGHTING),
            settled: events.iter().filter_map(typed_sighting).collect(),
        }
    }

    fn line(&mut self, code: &str, fields: &[&str], id: u32) -> Option<String> {
        if !self.sightings_sent
            || self.settled.contains(&id)
            || !player_was_with_the_creature(code, fields)
            || !sent(self.on, code)
        {
            return None;
        }
        let fields = self.cached.get(&id)?.ns_fields()?;
        self.settled.insert(id);
        Some(format!("{SIGHTING}\t{id}{fields}"))
    }
}

fn name_unnamed(
    slots: &mut [Slot<'_>],
    unnamed: &mut Vec<Unnamed>,
    names_at: &mut BTreeMap<usize, Vec<String>>,
) {
    for u in unnamed.drain(..) {
        let slot = &slots[u.slot];
        if !slot.named.contains(&u.id)
            && let Some(name) = slot.names.get(&u.id)
        {
            names_at
                .entry(u.at)
                .or_default()
                .push(format!("{}\t{}\t{name}", slot.code, u.id));
        }
    }
    for slot in slots {
        slot.named.clear();
        slot.seen.clear();
    }
}

/// `events` with the client-cache lines put in front of the first line that uses the id: a name once a session, a
/// creature's kind once in all of them. `on` is the groups that are sent. Does nothing when the caches are empty.
pub fn inject(
    events: &mut Vec<Ev>,
    cached: &Cached,
    creature_names: &BTreeMap<u32, String>,
    on: &Options,
) {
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
    let mut kinds = Kinds::new(&cached.creatures, on, events);
    let defs: HashMap<&str, usize> = slots.iter().enumerate().map(|(i, s)| (s.code, i)).collect();
    let mut open = false;
    let mut unnamed: Vec<Unnamed> = Vec::new();
    let mut names_at: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    let mut kinds_at: BTreeMap<usize, Vec<String>> = BTreeMap::new();
    for (idx, ev) in events.iter().enumerate() {
        let mut parts = ev.text.split('\t');
        let code = parts.next().unwrap_or_default();
        let fields: Vec<&str> = parts.collect();
        if code == "S" && open {
            name_unnamed(&mut slots, &mut unnamed, &mut names_at);
        }
        if code == "S" {
            open = true;
        }
        if let Some(&slot) = defs.get(code) {
            if let Some(id) = fields.first().and_then(|s| s.parse::<u32>().ok()) {
                slots[slot].named.insert(id);
            }
        } else {
            refs.collect(code, &fields, &mut |kind, raw| {
                let Ok(id) = u32::try_from(raw) else {
                    return;
                };
                let Some(i) = slots.iter().position(|s| s.kind == kind) else {
                    return;
                };
                if slots[i].names.contains_key(&id) && slots[i].seen.insert(id) {
                    unnamed.push(Unnamed {
                        at: idx,
                        slot: i,
                        id,
                    });
                }
                if i == NPC_SLOT
                    && let Some(line) = kinds.line(code, &fields, id)
                {
                    kinds_at.entry(idx).or_default().push(line);
                }
            });
        }
        if code == "ES" {
            name_unnamed(&mut slots, &mut unnamed, &mut names_at);
            open = false;
        }
    }
    name_unnamed(&mut slots, &mut unnamed, &mut names_at);
    if names_at.is_empty() && kinds_at.is_empty() {
        return;
    }
    let added: usize = names_at
        .values()
        .chain(kinds_at.values())
        .map(Vec::len)
        .sum();
    let mut out = Vec::with_capacity(events.len() + added);
    for (idx, ev) in events.drain(..).enumerate() {
        let lines = [names_at.remove(&idx), kinds_at.remove(&idx)];
        for text in lines.into_iter().flatten().flatten() {
            out.push(Ev { ms: ev.ms, text });
        }
        out.push(ev);
    }
    *events = out;
}
