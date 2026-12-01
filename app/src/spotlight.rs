//! Item spotlight: one search box over every item every character holds, answered from an index
//! built from the inventories on the first search after the store loads.

use crate::commands::{blocking, state, with_store};
use crate::items::{self, GUILD_BANK};
use crate::store::Store;
use serde::Serialize;
use std::collections::{BTreeMap, HashMap};
use tauri::AppHandle;

const MAX_HITS: usize = 30;

#[derive(Serialize, Clone, Copy)]
#[serde(rename_all = "lowercase")]
enum Place {
    Bags,
    Bank,
    Warband,
    Guild,
    Mail,
    Auctions,
}

#[derive(Serialize, Clone)]
#[serde(tag = "kind", rename_all = "lowercase")]
enum Holder {
    Character {
        name: String,
    },
    Bank {
        scope: String,
        account_unknown: bool,
        several: bool,
    },
}

impl Holder {
    fn sort_key(&self) -> &str {
        match self {
            Holder::Character { name } => name,
            Holder::Bank { scope, .. } => scope,
        }
    }
}

/// How many of an item one character or one shared bank holds in one place.
#[derive(Serialize, Clone)]
pub struct Spot {
    #[serde(flatten)]
    holder: Holder,
    place: Place,
    count: i64,
}

/// An item with everything held of it across characters and places.
#[derive(Serialize, Clone)]
pub struct Hit {
    item_id: i64,
    name: String,
    quality: Option<u8>,
    total: i64,
    places: Vec<Spot>,
    #[serde(skip)]
    lower: String,
}

/// Every held item, ready to search.
pub struct Index {
    entries: Vec<Hit>,
}

impl Index {
    pub fn build(st: &Store, accounts: &[(String, Vec<String>)]) -> Index {
        let loaded = items::load_inventories(&st.data_dir, st.chars.iter().cloned());
        let mut names: HashMap<i64, &str> = HashMap::new();
        for (_, inv) in &loaded {
            for (id, name) in inv.names.iter().filter(|(_, name)| !name.is_empty()) {
                names.entry(*id).or_insert(name);
            }
        }
        for (key, name) in &st.names {
            if let Some(id) = key.strip_prefix('i').and_then(|id| id.parse().ok()) {
                names.entry(id).or_insert(name);
            }
        }
        let quality: HashMap<i64, u8> = st
            .events
            .iter()
            .filter(|r| r.code == "IQ")
            .filter_map(|r| {
                Some((
                    r.fields.first()?.parse().ok()?,
                    r.fields.get(1)?.parse().ok()?,
                ))
            })
            .collect();
        let mut by_item: BTreeMap<i64, Hit> = BTreeMap::new();
        let mut add = |id: i64, holder: Holder, place: Place, count: i64| {
            if count <= 0 {
                return;
            }
            let hit = by_item.entry(id).or_insert_with(|| {
                let known = names.get(&id).copied();
                Hit {
                    item_id: id,
                    name: known.map_or_else(|| format!("Item {id}"), str::to_string),
                    quality: quality.get(&id).copied(),
                    total: 0,
                    places: Vec::new(),
                    lower: known.map(str::to_lowercase).unwrap_or_default(),
                }
            });
            hit.total += count;
            hit.places.push(Spot {
                holder,
                place,
                count,
            });
        };
        for (character, inv) in &loaded {
            let carried = [
                (Place::Bags, &inv.bags),
                (Place::Bank, &inv.bank),
                (Place::Mail, &inv.mail),
                (Place::Auctions, &inv.auctions),
            ];
            for (place, list) in carried {
                for (id, count) in list {
                    let holder = Holder::Character {
                        name: character.clone(),
                    };
                    add(*id, holder, place, *count);
                }
            }
        }
        let banks = items::shared_banks(&loaded, accounts);
        for bank in &banks {
            let place = if bank.place == GUILD_BANK {
                Place::Guild
            } else {
                Place::Warband
            };
            let several = banks.iter().filter(|b| b.place == bank.place).count() > 1;
            for (id, count) in bank.list {
                let holder = Holder::Bank {
                    scope: bank.scope.clone(),
                    account_unknown: bank.account_unknown,
                    several,
                };
                add(*id, holder, place, *count);
            }
        }
        let mut entries: Vec<Hit> = by_item.into_values().collect();
        for hit in &mut entries {
            hit.places.sort_by(|a, b| {
                b.count
                    .cmp(&a.count)
                    .then(a.holder.sort_key().cmp(b.holder.sort_key()))
            });
        }
        Index { entries }
    }

    fn search(&self, query: &str) -> Vec<Hit> {
        let q = query.trim().to_lowercase();
        if q.is_empty() {
            return Vec::new();
        }
        let mut found: Vec<(u8, &Hit)> = self
            .entries
            .iter()
            .filter_map(|hit| {
                let rank = if hit.lower.starts_with(&q) || hit.item_id.to_string() == q {
                    0
                } else if hit.lower.contains(&q) {
                    1
                } else {
                    return None;
                };
                Some((rank, hit))
            })
            .collect();
        found.sort_by(|(ra, a), (rb, b)| {
            ra.cmp(rb)
                .then(b.total.cmp(&a.total))
                .then(a.name.cmp(&b.name))
        });
        found
            .into_iter()
            .take(MAX_HITS)
            .map(|(_, hit)| hit.clone())
            .collect()
    }
}

/// Up to 30 items whose name starts with, then contains, the text typed, or whose id it is.
#[tauri::command]
pub async fn spotlight(app: AppHandle, query: String) -> Vec<Hit> {
    blocking(move || {
        let folders = state(&app)
            .settings
            .lock()
            .unwrap_or_else(|e| e.into_inner())
            .folders();
        let accounts = items::account_characters(&folders);
        with_store(&app, |st| st.spotlight(&accounts).search(&query))
    })
    .await
}
