//! The text of Market.lua (`ScarletMarket`, docs/OVERVIEW.md in the addon): the website's prices and recipes when the
//! app has them, with the player's own vendor lines and recipes under them.

use crate::intel::Intel;
use crate::site;
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};

const LIMIT: usize = 600_000;

type Row = (i64, [i64; 4]);

struct Entry {
    spell: i64,
    n: i64,
    reagents: Vec<[i64; 2]>,
}

fn items_of(
    site: Option<&site::Market>,
    chars: &[(String, Intel, i64)],
) -> BTreeMap<i64, [i64; 4]> {
    let mut items: BTreeMap<i64, [i64; 4]> = BTreeMap::new();
    for item in site.into_iter().flat_map(site::Market::items) {
        items.insert(
            item.id,
            [item.market, item.sold.unwrap_or(-1), item.sell, item.buy],
        );
    }
    for (_, intel, _) in chars {
        for (id, price) in &intel.sells {
            let row = items.entry(*id).or_insert([0, -1, 0, 0]);
            if row[2] == 0 {
                row[2] = *price;
            }
        }
        for (id, ask) in &intel.asks {
            let row = items.entry(*id).or_insert([0, -1, 0, 0]);
            row[3] = if row[3] > 0 { row[3].min(*ask) } else { *ask };
        }
    }
    items
}

fn recipes_of(
    site: Option<&site::Market>,
    chars: &[(String, Intel, i64)],
) -> BTreeMap<i64, (Entry, BTreeSet<String>)> {
    let mut out: BTreeMap<i64, (Entry, BTreeSet<String>)> = BTreeMap::new();
    let knowers = |spell: i64| -> BTreeSet<String> {
        chars
            .iter()
            .filter(|(_, intel, _)| intel.known.contains(&spell))
            .map(|(name, ..)| name.clone())
            .collect()
    };
    let mut local: Vec<(i64, i64, i64, &Vec<[i64; 2]>)> = chars
        .iter()
        .flat_map(|(_, intel, _)| &intel.recipes)
        .map(|r| (r.spell, r.out, r.n, &r.reagents))
        .collect();
    local.sort_by_key(|r| r.0);
    for (spell, out_item, n, reagents) in local {
        out.entry(out_item).or_insert_with(|| {
            (
                Entry {
                    spell,
                    n,
                    reagents: reagents.clone(),
                },
                knowers(spell),
            )
        });
    }
    let mut remote: Vec<site::Recipe> = site
        .into_iter()
        .flat_map(site::Market::recipes)
        .filter(|r| {
            chars
                .iter()
                .any(|(_, intel, _)| intel.known.contains(&r.spell))
        })
        .collect();
    remote.sort_by_key(|r| r.spell);
    for r in remote {
        out.entry(r.out).or_insert_with(|| {
            (
                Entry {
                    spell: r.spell,
                    n: r.n,
                    reagents: r.reagents.clone(),
                },
                knowers(r.spell),
            )
        });
    }
    out
}

fn render(
    made: i64,
    site: Option<&site::Market>,
    items: &[(i64, [i64; 4])],
    recipes: &Value,
) -> String {
    let mut root = Map::new();
    root.insert("v".into(), Value::from(1));
    root.insert("made".into(), Value::from(made));
    if let Some(site) = site {
        let scanned = site.scanned();
        if scanned > 0 {
            root.insert("scanned".into(), Value::from(scanned));
        }
        if let Some(credit) = site.credit.as_ref().filter(|c| !c.name.is_empty()) {
            let mut c = Map::new();
            c.insert("name".into(), Value::from(credit.name.as_str()));
            c.insert("url".into(), Value::from(credit.url.as_str()));
            root.insert("credit".into(), Value::Object(c));
        }
    }
    root.insert(
        "items".into(),
        Value::Object(
            items
                .iter()
                .map(|(id, row)| {
                    (
                        id.to_string(),
                        Value::Array(row.iter().map(|n| Value::from(*n)).collect()),
                    )
                })
                .collect(),
        ),
    );
    root.insert("recipes".into(), recipes.clone());
    let mut out = String::from("ScarletMarket = ");
    crate::overview::lua_write(&Value::Object(root), 2, &mut out);
    out.push('\n');
    out
}

/// The text of Market.lua. `held` is every item a character carries: those, and the reagents and outputs of the
/// recipes, are always kept; the rest are cut by units sold when the file would pass 600 KB.
pub fn market_lua(
    made: i64,
    site: Option<&site::Market>,
    chars: &[(String, Intel, i64)],
    held: &BTreeSet<i64>,
) -> String {
    let items = items_of(site, chars);
    let recipes = recipes_of(site, chars);
    let mut keep: BTreeSet<i64> = held.clone();
    for (out, (entry, _)) in &recipes {
        keep.insert(*out);
        keep.extend(entry.reagents.iter().map(|r| r[0]));
    }
    let recipes = Value::Object(
        recipes
            .iter()
            .map(|(out, (entry, by))| {
                let mut r = Map::new();
                r.insert("spell".into(), Value::from(entry.spell));
                r.insert("n".into(), Value::from(entry.n));
                r.insert(
                    "r".into(),
                    Value::Array(
                        entry
                            .reagents
                            .iter()
                            .flat_map(|[id, n]| [Value::from(*id), Value::from(*n)])
                            .collect(),
                    ),
                );
                r.insert(
                    "by".into(),
                    Value::Array(by.iter().map(|n| Value::from(n.as_str())).collect()),
                );
                (out.to_string(), Value::Object(r))
            })
            .collect(),
    );
    let (mut kept, mut rest): (Vec<Row>, Vec<Row>) =
        items.into_iter().partition(|(id, _)| keep.contains(id));
    rest.sort_by_key(|(id, row)| (std::cmp::Reverse(row[1]), *id));
    let fixed = kept.len();
    kept.extend(rest);
    let mut shown = kept.len();
    loop {
        let text = render(made, site, &kept[..shown], &recipes);
        if text.len() <= LIMIT || shown <= fixed {
            return text;
        }
        let each = text.len() / shown.max(1) + 1;
        let cut = (text.len() - LIMIT) / each + 1;
        shown = shown.saturating_sub(cut).max(fixed);
    }
}
