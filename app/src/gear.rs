//! The gear a character wore: one replay of the `G`, `EN` and `GT` lines that the Impact view and the Gear
//! section share, and the Gear section's command.

use crate::commands::with_store;
use crate::impact::Stat;
use crate::store::Store;
use scarlet::events::name_key;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use tauri::AppHandle;

pub fn field(fields: &[String], at: usize) -> &str {
    fields.get(at).map_or("", String::as_str)
}

pub fn number<T: std::str::FromStr>(fields: &[String], at: usize) -> Option<T> {
    field(fields, at).parse().ok()
}

/// What one equipment slot holds.
#[derive(Default)]
pub struct Worn {
    pub item: u32,
    pub enchant: String,
    pub gems: String,
    pub tooltip: Option<String>,
}

/// What a `G` line did to its slot.
pub enum Put {
    /// It named the item the slot already holds.
    Same,
    Emptied {
        old: Option<u32>,
    },
    Placed {
        old: Option<u32>,
        elsewhere: bool,
    },
}

/// The worn state of every slot after the lines replayed so far.
#[derive(Default)]
pub struct Replay {
    slots: BTreeMap<u32, Worn>,
}

impl Replay {
    /// `G`: itemID 0 empties the slot, a new item replaces it and clears its tooltip. The enchant and gems of a line
    /// that has them are set, also when the item is the one already worn.
    pub fn put(&mut self, f: &[String]) -> Put {
        let slot: u32 = number(f, 0).unwrap_or(0);
        let item: u32 = number(f, 1).unwrap_or(0);
        if item == 0 {
            return Put::Emptied {
                old: self.slots.remove(&slot).map(|w| w.item),
            };
        }
        let read = f.len() > 5;
        let held = self.slots.get(&slot).map(|w| w.item);
        if held == Some(item) {
            if read && let Some(w) = self.slots.get_mut(&slot) {
                w.enchant = field(f, 5).to_string();
                w.gems = field(f, 6).to_string();
            }
            return Put::Same;
        }
        let elsewhere = self.slots.iter().any(|(s, w)| *s != slot && w.item == item);
        let worn = Worn {
            item,
            enchant: field(f, 5).to_string(),
            gems: field(f, 6).to_string(),
            tooltip: None,
        };
        self.slots.insert(slot, worn);
        Put::Placed {
            old: held,
            elsewhere,
        }
    }

    /// `EN`: the enchant and gems of the slot's item.
    pub fn enchant(&mut self, f: &[String]) {
        let entry = self.slots.entry(number(f, 0).unwrap_or(0)).or_default();
        let item = number(f, 1).unwrap_or(entry.item);
        if item != entry.item {
            entry.tooltip = None;
        }
        entry.item = item;
        entry.enchant = field(f, 2).to_string();
        entry.gems = field(f, 3).to_string();
    }

    /// `GT`: the tooltip of the slot's item.
    pub fn tooltip(&mut self, f: &[String]) {
        let item: u32 = number(f, 1).unwrap_or(0);
        if let Some(w) = self.slots.get_mut(&number(f, 0).unwrap_or(0))
            && w.item == item
        {
            w.tooltip = Some(field(f, 2).to_string());
        }
    }

    pub fn into_slots(self) -> BTreeMap<u32, Worn> {
        self.slots
    }
}

#[derive(Serialize)]
pub struct GearSlot {
    pub slot: u32,
    pub item_id: u32,
    pub name: String,
    pub quality: Option<u8>,
    pub item_level: Option<u32>,
    pub required_level: Option<u32>,
    pub equip_loc: String,
    pub class_id: Option<u32>,
    pub subclass_id: Option<u32>,
    pub bind_type: Option<u8>,
    pub sell_price: Option<i64>,
    pub enchant: Option<String>,
    pub gems: Vec<String>,
    pub tooltip: Vec<String>,
}

#[derive(Serialize)]
pub struct Gear {
    pub slots: Vec<GearSlot>,
    pub stats: Vec<Stat>,
    pub read_ms: i64,
}

fn item_name(st: &Store, id: &str) -> Option<String> {
    st.names.get(&name_key('i', id)).cloned()
}

fn lines(text: &str) -> Vec<String> {
    text.split(" | ")
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .map(str::to_string)
        .collect()
}

fn enchant_text(worn: &Worn, tooltip: &[String]) -> Option<String> {
    if worn.enchant.is_empty() || worn.enchant == "0" {
        return None;
    }
    tooltip
        .iter()
        .find_map(|l| l.strip_prefix("Enchanted: "))
        .map(str::to_string)
        .or_else(|| Some(format!("Enchant {}", worn.enchant)))
}

fn read(st: &Store, character: u32) -> Option<Gear> {
    let mut worn = Replay::default();
    let mut read_ms: Option<i64> = None;
    let mut stats: BTreeMap<String, f64> = BTreeMap::new();
    let mut quality: HashMap<u32, u8> = HashMap::new();
    let mut info: HashMap<u32, &[String]> = HashMap::new();
    let mut texts: HashMap<u32, &str> = HashMap::new();
    for r in st.events.iter().filter(|r| r.ch == character) {
        let f = r.fields.as_slice();
        match r.code.as_str() {
            "G" => {
                worn.put(f);
                read_ms = Some(r.ms);
            }
            "EN" => {
                worn.enchant(f);
                read_ms = Some(r.ms);
            }
            "GT" => {
                worn.tooltip(f);
                read_ms = Some(r.ms);
            }
            "SC" => {
                if let Some(v) = number(f, 2) {
                    stats.insert(field(f, 1).to_string(), v);
                }
            }
            "IQ" => {
                if let (Some(id), Some(q)) = (number(f, 0), number(f, 1)) {
                    quality.insert(id, q);
                }
            }
            "II" => {
                if let Some(id) = number(f, 0) {
                    info.insert(id, f);
                }
            }
            "IT" => {
                if let Some(id) = number(f, 0) {
                    texts.insert(id, field(f, 1));
                }
            }
            _ => {}
        }
    }
    let read_ms = read_ms?;
    let slots =
        worn.into_slots()
            .into_iter()
            .filter(|(_, w)| w.item != 0)
            .map(|(slot, w)| {
                let facts = info.get(&w.item).copied().unwrap_or_default();
                let tooltip = lines(
                    w.tooltip
                        .as_deref()
                        .or_else(|| texts.get(&w.item).copied())
                        .unwrap_or(""),
                );
                let name = match (w.tooltip.is_some(), tooltip.first()) {
                    (true, Some(first)) => first.clone(),
                    _ => item_name(st, &w.item.to_string())
                        .unwrap_or_else(|| format!("Item {}", w.item)),
                };
                GearSlot {
                    slot,
                    item_id: w.item,
                    name,
                    quality: quality.get(&w.item).copied(),
                    item_level: number(facts, 4),
                    required_level: number(facts, 5),
                    equip_loc: field(facts, 3).to_string(),
                    class_id: number(facts, 1),
                    subclass_id: number(facts, 2),
                    bind_type: number(facts, 7),
                    sell_price: number(facts, 6),
                    enchant: enchant_text(&w, &tooltip),
                    gems: w
                        .gems
                        .split(',')
                        .filter(|g| !g.is_empty())
                        .map(|g| item_name(st, g).unwrap_or_else(|| format!("Gem {g}")))
                        .collect(),
                    tooltip,
                }
            })
            .collect();
    Some(Gear {
        slots,
        stats: stats
            .into_iter()
            .map(|(key, value)| Stat { key, value })
            .collect(),
        read_ms,
    })
}

/// What the character wore after its last line, with its stats, or nothing when no gear line was recorded.
#[tauri::command(async)]
pub fn gear(app: AppHandle, ch: Option<String>) -> Option<Gear> {
    with_store(&app, |st| read(st, ch.and_then(|n| st.char_index(&n))?))
}
