//! The Professions view: what each gathering and crafting profession made, the places that paid best per hour, and
//! each item's worth at today's prices. Everything is computed here from the player's own lines through the same
//! decoder the website runs, so the page only draws. A farming run is the attempts of one profession by one character
//! in one session that each start within ten minutes of the one before. The time of an attempt is its own seconds plus
//! the gap since the previous attempt of its run ended, so a run's total is its span on the clock.

use crate::commands::{blocking, map_name, with_store};
use crate::prices::{self, Local, PriceInfo, Site, Source};
use crate::store::Store;
use chrono::{Datelike, TimeZone};
use scarlet::lifetime::{Reagent, Recipe};
use scarlet::professions::{Decoded, skill_line};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
use std::sync::Arc;
use tauri::AppHandle;

const GATHERING: [(&str, &str); 4] = [
    ("fish", "Fishing"),
    ("herb", "Herbalism"),
    ("ore", "Mining"),
    ("skin", "Skinning"),
];
const CRAFTING: [(i64, &str); 8] = [
    (171, "Alchemy"),
    (164, "Blacksmithing"),
    (333, "Enchanting"),
    (202, "Engineering"),
    (165, "Leatherworking"),
    (197, "Tailoring"),
    (185, "Cooking"),
    (129, "First Aid"),
];
const RUN_GAP_MS: i64 = 600_000;
const MIN_RATE_SECS: f64 = 300.0;
const DAY_MS: i64 = 86_400_000;
const DAILY_SPAN: i32 = 60;

type Cell = (u32, i64, i64);

#[derive(Clone, PartialEq, Eq)]
enum Tab {
    All,
    Gather(String),
    Craft(i64),
}

impl Tab {
    fn parse(key: &str) -> Tab {
        if let Some((kind, _)) = GATHERING.iter().find(|(k, _)| *k == key) {
            return Tab::Gather((*kind).to_string());
        }
        key.strip_prefix('c')
            .and_then(|n| n.parse::<i64>().ok())
            .filter(|n| CRAFTING.iter().any(|(id, _)| id == n))
            .map_or(Tab::All, Tab::Craft)
    }

    fn gathers(&self, kind: &str) -> bool {
        match self {
            Tab::All => true,
            Tab::Gather(k) => k == kind,
            Tab::Craft(_) => false,
        }
    }

    fn crafts(&self, line: i64) -> bool {
        match self {
            Tab::All => true,
            Tab::Craft(l) => *l == line,
            Tab::Gather(_) => false,
        }
    }

    fn key(&self) -> String {
        match self {
            Tab::All => "all".to_string(),
            Tab::Gather(k) => k.clone(),
            Tab::Craft(l) => format!("c{l}"),
        }
    }
}

fn gather_name(kind: &str) -> &'static str {
    GATHERING
        .iter()
        .find(|(k, _)| *k == kind)
        .map_or("", |(_, n)| n)
}

fn item_name(st: &Store, item: i64) -> String {
    st.names
        .get(&format!("i{item}"))
        .cloned()
        .unwrap_or_else(|| format!("Item {item}"))
}

struct Attempt {
    ch: u32,
    kind: String,
    at: i64,
    secs: f64,
    cell: Option<Cell>,
    skill_up: bool,
}

struct Haul {
    ch: u32,
    kind: String,
    at: i64,
    item: i64,
    qty: i64,
    worth: Option<i64>,
    cell: Option<Cell>,
}

struct Made {
    ch: u32,
    line: i64,
    at: i64,
    item: i64,
    qty: i64,
    recipe: Option<i64>,
    known: bool,
    worth: Option<i64>,
    cost: Option<i64>,
    skill_up: bool,
}

impl Made {
    fn profit(&self) -> Option<i64> {
        Some(self.worth? - self.cost?)
    }
}

struct Model<'a> {
    st: &'a Store,
    site: Arc<Site>,
    attempts: Vec<Attempt>,
    hauls: Vec<Haul>,
    made: Vec<Made>,
    recipes: HashMap<i64, Recipe>,
    any: bool,
}

fn cell_of(map: Option<i64>, x: Option<i64>, y: Option<i64>) -> Option<Cell> {
    let (map, x, y) = (map?, x?, y?);
    Some((
        u32::try_from(map).ok()?,
        (x / 100).clamp(0, 99),
        (y / 100).clamp(0, 99),
    ))
}

fn recipes_of(st: &Store) -> HashMap<i64, Recipe> {
    let mut out: HashMap<i64, Recipe> = HashMap::new();
    for r in st
        .lifetimes
        .iter()
        .flat_map(|l| &l.recipes)
        .filter(|r| !r.reagents.is_empty())
    {
        if out.get(&r.spell).is_none_or(|old| r.at > old.at) {
            out.insert(r.spell, r.clone());
        }
    }
    out
}

fn attempts_of(ch: u32, dec: &Decoded) -> Vec<Attempt> {
    let mut ordered: Vec<_> = dec.gathers.iter().collect();
    ordered.sort_by(|a, b| (&a.kind, a.session, a.at).cmp(&(&b.kind, b.session, b.at)));
    let mut out = Vec::with_capacity(ordered.len());
    let mut prev: Option<&scarlet::professions::Gather> = None;
    for g in ordered {
        let own = g.seconds.unwrap_or(0.0).max(0.0);
        let secs = match prev {
            Some(p) if p.kind == g.kind && p.session == g.session && g.at - p.at <= RUN_GAP_MS => {
                let ended = p.at as f64 + p.seconds.unwrap_or(0.0).max(0.0) * 1000.0;
                own + ((g.at as f64 - ended) / 1000.0).max(0.0)
            }
            _ => own,
        };
        out.push(Attempt {
            ch,
            kind: g.kind.clone(),
            at: g.at,
            secs,
            cell: cell_of(g.map, g.x, g.y),
            skill_up: g.skill_up,
        });
        prev = Some(g);
    }
    out
}

impl<'a> Model<'a> {
    fn build(st: &'a Store, scope: &[u32], since: i64) -> Model<'a> {
        let site = prices::site();
        let local = st.local_prices();
        let recipes = recipes_of(st);
        let mut cost_of: HashMap<i64, Option<i64>> = HashMap::new();
        let (mut attempts, mut hauls, mut made) = (vec![], vec![], vec![]);
        let mut any = false;
        for &ch in scope {
            let dec = st.professions(ch);
            any |= !(dec.gathers.is_empty() && dec.items.is_empty() && dec.crafts.is_empty());
            let all = attempts_of(ch, &dec);
            let mut cells: HashMap<&str, Vec<(i64, Option<Cell>)>> = HashMap::new();
            for a in &all {
                cells
                    .entry(a.kind.as_str())
                    .or_default()
                    .push((a.at, a.cell));
            }
            for list in cells.values_mut() {
                list.sort_unstable_by_key(|(at, _)| *at);
            }
            for it in &dec.items {
                let producer = cells.get(it.kind.as_str()).and_then(|list| {
                    let n = list.partition_point(|(at, _)| *at <= it.at);
                    let (at, cell) = list.get(n.checked_sub(1)?)?;
                    (it.at - at <= RUN_GAP_MS).then_some((*at, *cell))
                });
                if producer.map_or(it.at, |(at, _)| at) < since {
                    continue;
                }
                let cell = producer.and_then(|(_, cell)| cell);
                let worth =
                    prices::value_of(it.item_id, &site, local).map(|v| v.copper * it.quantity);
                hauls.push(Haul {
                    ch,
                    kind: it.kind.clone(),
                    at: it.at,
                    item: it.item_id,
                    qty: it.quantity,
                    worth,
                    cell,
                });
            }
            attempts.extend(all.into_iter().filter(|a| a.at >= since));
            for c in dec.crafts.iter().filter(|c| c.at >= since) {
                let (Some(item), Some(line)) = (c.item_id, c.profession_id.map(skill_line)) else {
                    continue;
                };
                if !CRAFTING.iter().any(|(id, _)| *id == line) {
                    continue;
                }
                let qty = c.quantity.unwrap_or(1).max(1);
                let recipe = c.recipe_id.filter(|id| recipes.contains_key(id));
                let cost = recipe.and_then(|id| {
                    *cost_of.entry(id).or_insert_with(|| {
                        recipes
                            .get(&id)
                            .and_then(|r| recipe_cost(&r.reagents, &site, local))
                    })
                });
                made.push(Made {
                    ch,
                    line,
                    at: c.at,
                    item,
                    qty,
                    recipe: c.recipe_id,
                    known: recipe.is_some(),
                    worth: prices::value_of(item, &site, local).map(|v| v.copper * qty),
                    cost,
                    skill_up: c.skill_up,
                });
            }
        }
        Model {
            st,
            site,
            attempts,
            hauls,
            made,
            recipes,
            any,
        }
    }

    fn each(&self, item: i64) -> Option<prices::Value> {
        prices::value_of(item, &self.site, self.st.local_prices())
    }

    fn attempts_in<'m>(&'m self, tab: &'m Tab) -> impl Iterator<Item = &'m Attempt> {
        self.attempts.iter().filter(|a| tab.gathers(&a.kind))
    }

    fn hauls_in<'m>(&'m self, tab: &'m Tab) -> impl Iterator<Item = &'m Haul> {
        self.hauls.iter().filter(|h| tab.gathers(&h.kind))
    }

    fn made_in<'m>(&'m self, tab: &'m Tab) -> impl Iterator<Item = &'m Made> {
        self.made.iter().filter(|m| tab.crafts(m.line))
    }

    fn empty(&self) -> bool {
        self.attempts.is_empty() && self.hauls.is_empty() && self.made.is_empty()
    }
}

fn recipe_cost(reagents: &[Reagent], site: &Site, local: &Local) -> Option<i64> {
    reagents.iter().try_fold(0_i64, |sum, r| {
        Some(sum + r.count * prices::reagent_cost(r.item, site, local)?.copper)
    })
}

#[derive(Serialize, Default, Clone)]
pub struct TopItem {
    item: i64,
    name: String,
    qty: i64,
}

#[derive(Serialize, Clone)]
pub struct PlaceOut {
    id: String,
    kind: String,
    profession: String,
    map: u32,
    zone: String,
    cx: i64,
    cy: i64,
    x: f64,
    y: f64,
    attempts: i64,
    secs: i64,
    worth: i64,
    rate: Option<i64>,
    top: Vec<TopItem>,
}

#[derive(Default)]
struct PlaceAgg {
    secs: f64,
    attempts: i64,
    worth: i64,
    items: HashMap<i64, i64>,
}

type PlaceKey = (String, Cell);

impl Model<'_> {
    fn place_aggs(&self, tab: &Tab) -> HashMap<PlaceKey, PlaceAgg> {
        let mut agg: HashMap<PlaceKey, PlaceAgg> = HashMap::new();
        for a in self.attempts_in(tab) {
            if let Some(cell) = a.cell {
                let p = agg.entry((a.kind.clone(), cell)).or_default();
                p.secs += a.secs;
                p.attempts += 1;
            }
        }
        for h in self.hauls_in(tab) {
            if let Some(cell) = h.cell {
                let p = agg.entry((h.kind.clone(), cell)).or_default();
                p.worth += h.worth.unwrap_or(0);
                *p.items.entry(h.item).or_default() += h.qty;
            }
        }
        agg
    }

    fn place_out(&self, key: &PlaceKey, p: &PlaceAgg) -> PlaceOut {
        let (kind, (map, cx, cy)) = key;
        let mut top: Vec<(i64, i64)> = p.items.iter().map(|(i, q)| (*i, *q)).collect();
        top.sort_by_key(|(item, qty)| {
            (
                std::cmp::Reverse(self.each(*item).map_or(0, |v| v.copper) * qty),
                std::cmp::Reverse(*qty),
                *item,
            )
        });
        PlaceOut {
            id: format!("{kind}:{map}:{cx}:{cy}"),
            kind: kind.clone(),
            profession: gather_name(kind).to_string(),
            map: *map,
            zone: map_name(self.st, *map),
            cx: *cx,
            cy: *cy,
            x: *cx as f64 + 0.5,
            y: *cy as f64 + 0.5,
            attempts: p.attempts,
            secs: p.secs.round() as i64,
            worth: p.worth,
            rate: (p.secs >= MIN_RATE_SECS)
                .then(|| (p.worth as f64 * 3600.0 / p.secs).round() as i64),
            top: top
                .into_iter()
                .take(3)
                .map(|(item, qty)| TopItem {
                    item,
                    name: item_name(self.st, item),
                    qty,
                })
                .collect(),
        }
    }

    fn places(&self, tab: &Tab) -> Vec<PlaceOut> {
        let mut out: Vec<PlaceOut> = self
            .place_aggs(tab)
            .iter()
            .map(|(k, p)| self.place_out(k, p))
            .collect();
        out.sort_by(|a, b| {
            b.rate
                .is_some()
                .cmp(&a.rate.is_some())
                .then(b.rate.cmp(&a.rate))
                .then(b.worth.cmp(&a.worth))
                .then(a.id.cmp(&b.id))
        });
        out
    }
}

#[derive(Serialize, Clone)]
pub struct ItemRow {
    item: i64,
    name: String,
    crafted: bool,
    qty: i64,
    crafts: i64,
    each: Option<i64>,
    worth: i64,
    cost: Option<i64>,
    profit: Option<i64>,
    figure: i64,
    vendor: bool,
}

#[derive(Default)]
struct GatheredAcc {
    qty: i64,
    worth: i64,
}

#[derive(Default)]
struct CraftedAcc {
    qty: i64,
    crafts: i64,
    worth: i64,
    cost: i64,
    profit: i64,
    costed: i64,
}

impl Model<'_> {
    fn item_rows(&self, tab: &Tab) -> Vec<ItemRow> {
        let mut gathered: HashMap<i64, GatheredAcc> = HashMap::new();
        for h in self.hauls_in(tab) {
            let e = gathered.entry(h.item).or_default();
            e.qty += h.qty;
            e.worth += h.worth.unwrap_or(0);
        }
        let mut crafted: HashMap<i64, CraftedAcc> = HashMap::new();
        for m in self.made_in(tab) {
            let e = crafted.entry(m.item).or_default();
            e.qty += m.qty;
            e.crafts += 1;
            e.worth += m.worth.unwrap_or(0);
            if let (Some(cost), Some(profit)) = (m.cost, m.profit()) {
                e.cost += cost;
                e.profit += profit;
                e.costed += 1;
            }
        }
        let mut rows: Vec<ItemRow> = Vec::new();
        for (item, a) in gathered {
            let value = self.each(item);
            rows.push(ItemRow {
                item,
                name: item_name(self.st, item),
                crafted: false,
                qty: a.qty,
                crafts: 0,
                each: value.map(|v| v.copper),
                worth: a.worth,
                cost: None,
                profit: None,
                figure: a.worth,
                vendor: value
                    .is_some_and(|v| matches!(v.source, Source::SiteVendor | Source::OwnVendor)),
            });
        }
        for (item, a) in crafted {
            let value = self.each(item);
            rows.push(ItemRow {
                item,
                name: item_name(self.st, item),
                crafted: true,
                qty: a.qty,
                crafts: a.crafts,
                each: value.map(|v| v.copper),
                worth: a.worth,
                cost: (a.costed > 0).then_some(a.cost),
                profit: (a.costed > 0).then_some(a.profit),
                figure: a.profit,
                vendor: value
                    .is_some_and(|v| matches!(v.source, Source::SiteVendor | Source::OwnVendor)),
            });
        }
        let by_profit = matches!(tab, Tab::Craft(_));
        rows.sort_by(|a, b| {
            let key = |r: &ItemRow| if by_profit { r.profit } else { Some(r.figure) };
            key(b)
                .cmp(&key(a))
                .then(b.worth.cmp(&a.worth))
                .then(a.name.cmp(&b.name))
                .then(a.item.cmp(&b.item))
        });
        rows
    }
}

#[derive(Serialize, Default)]
pub struct Figs {
    /// Gathering: worth of the items. Crafting: worth of what was crafted. All: gathered worth.
    worth: i64,
    cost: i64,
    profit: i64,
    total: i64,
    secs: i64,
    attempts: i64,
    qty: i64,
    rate: Option<i64>,
    skill_ups: i64,
    crafts: i64,
    recipes: i64,
}

impl Model<'_> {
    fn figs(&self, tab: &Tab) -> Figs {
        let mut f = Figs::default();
        let mut secs = 0.0;
        for a in self.attempts_in(tab) {
            f.attempts += 1;
            secs += a.secs;
            f.skill_ups += i64::from(a.skill_up);
        }
        for h in self.hauls_in(tab) {
            f.worth += h.worth.unwrap_or(0);
            f.qty += h.qty;
        }
        let gathered = f.worth;
        let mut recipes = HashSet::new();
        for m in self.made_in(tab) {
            f.crafts += 1;
            f.qty += m.qty;
            if *tab != Tab::All {
                f.worth += m.worth.unwrap_or(0);
            }
            f.skill_ups += i64::from(m.skill_up);
            recipes.extend(m.recipe);
            if let (Some(cost), Some(profit)) = (m.cost, m.profit()) {
                f.cost += cost;
                f.profit += profit;
            }
        }
        f.recipes = recipes.len() as i64;
        f.secs = secs.round() as i64;
        f.rate = (secs >= MIN_RATE_SECS && gathered > 0)
            .then(|| (gathered as f64 * 3600.0 / secs).round() as i64);
        f.total = gathered + f.profit;
        f
    }

    fn no_recipe(&self, tab: &Tab) -> i64 {
        self.made_in(tab).filter(|m| !m.known).count() as i64
    }

    fn unpriced_crafts(&self, tab: &Tab) -> i64 {
        self.made_in(tab)
            .filter(|m| m.known && m.profit().is_none())
            .count() as i64
    }
}

#[derive(Serialize)]
pub struct ProfRow {
    key: String,
    name: String,
    craft: bool,
    figure: i64,
    worth: i64,
    cost: i64,
    secs: i64,
    qty: i64,
    rate: Option<i64>,
}

#[derive(Serialize)]
pub struct CharRow {
    name: String,
    figure: i64,
}

#[derive(Serialize)]
pub struct DayOut {
    day: String,
    value: i64,
}

#[derive(Serialize)]
pub struct Days {
    weekly: bool,
    list: Vec<DayOut>,
}

#[derive(Serialize)]
pub struct BestItem {
    item: i64,
    name: String,
    crafted: bool,
    figure: i64,
}

#[derive(Serialize)]
pub struct Callouts {
    place: Option<PlaceOut>,
    item: Option<BestItem>,
    profession: Option<ProfRow>,
    character: Option<CharRow>,
}

#[derive(Serialize)]
pub struct TabOut {
    key: String,
    name: String,
    craft: bool,
    figure: i64,
}

#[derive(Serialize)]
pub struct ProfessionsView {
    prices: PriceInfo,
    /// `ok`, `no_data` when no profession line was ever recorded, or `empty_period` when none fall in the period.
    state: &'static str,
    chars: Vec<String>,
    tabs: Vec<TabOut>,
    tab: String,
    all_total: i64,
    figs: Figs,
    callouts: Callouts,
    professions: Vec<ProfRow>,
    characters: Vec<CharRow>,
    days: Days,
    places: Vec<PlaceOut>,
    items: Vec<ItemRow>,
    no_recipe: i64,
    unpriced_crafts: i64,
    unpriced_items: i64,
    unplaced: i64,
    has_positions: bool,
}

fn local_day(ms: i64) -> Option<i32> {
    chrono::Local
        .timestamp_millis_opt(ms)
        .single()
        .map(|d| d.date_naive().num_days_from_ce())
}

fn day_label(n: i32) -> String {
    chrono::NaiveDate::from_num_days_from_ce_opt(n)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_default()
}

impl Model<'_> {
    fn days(&self, tab: &Tab, period: Option<i64>, now: i64) -> Days {
        let mut entries: BTreeMap<i32, i64> = BTreeMap::new();
        let mut add = |at: i64, value: i64| {
            if let Some(d) = local_day(at) {
                *entries.entry(d).or_default() += value;
            }
        };
        for h in self.hauls_in(tab) {
            add(h.at, h.worth.unwrap_or(0));
        }
        for m in self.made_in(tab) {
            if let Some(profit) = m.profit() {
                add(m.at, profit);
            }
        }
        let value = |d: i32| entries.get(&d).copied().unwrap_or(0);
        if let (Some(n), Some(today)) = (period, local_day(now)) {
            let from = today - (n as i32 - 1);
            return Days {
                weekly: false,
                list: (from..=today)
                    .map(|d| DayOut {
                        day: day_label(d),
                        value: value(d),
                    })
                    .collect(),
            };
        }
        let (Some(first), Some(last)) = (
            entries.keys().next().copied(),
            entries.keys().next_back().copied(),
        ) else {
            return Days {
                weekly: false,
                list: vec![],
            };
        };
        if last - first < DAILY_SPAN {
            return Days {
                weekly: false,
                list: (first..=last)
                    .map(|d| DayOut {
                        day: day_label(d),
                        value: value(d),
                    })
                    .collect(),
            };
        }
        let weeks = (last - first) / 7;
        Days {
            weekly: true,
            list: (0..=weeks)
                .map(|w| DayOut {
                    day: day_label(first + w * 7),
                    value: (0..7).map(|k| value(first + w * 7 + k)).sum(),
                })
                .collect(),
        }
    }

    fn professions(&self) -> Vec<ProfRow> {
        let mut rows = Vec::new();
        for (kind, name) in GATHERING {
            let tab = Tab::Gather(kind.to_string());
            if self.attempts_in(&tab).next().is_none() && self.hauls_in(&tab).next().is_none() {
                continue;
            }
            let f = self.figs(&tab);
            rows.push(ProfRow {
                key: tab.key(),
                name: name.to_string(),
                craft: false,
                figure: f.worth,
                worth: f.worth,
                cost: 0,
                secs: f.secs,
                qty: f.qty,
                rate: f.rate,
            });
        }
        for (line, name) in CRAFTING {
            let tab = Tab::Craft(line);
            if self.made_in(&tab).next().is_none() {
                continue;
            }
            let f = self.figs(&tab);
            rows.push(ProfRow {
                key: tab.key(),
                name: name.to_string(),
                craft: true,
                figure: f.profit,
                worth: f.worth,
                cost: f.cost,
                secs: 0,
                qty: f.qty,
                rate: None,
            });
        }
        rows.sort_by(|a, b| b.figure.cmp(&a.figure).then(a.name.cmp(&b.name)));
        rows
    }

    fn characters(&self, tab: &Tab) -> Vec<CharRow> {
        let mut by: BTreeMap<u32, (i64, bool)> = BTreeMap::new();
        for h in self.hauls_in(tab) {
            let e = by.entry(h.ch).or_default();
            e.0 += h.worth.unwrap_or(0);
            e.1 = true;
        }
        for m in self.made_in(tab) {
            let e = by.entry(m.ch).or_default();
            e.0 += m.profit().unwrap_or(0);
            e.1 = true;
        }
        for a in self.attempts_in(tab) {
            by.entry(a.ch).or_default().1 = true;
        }
        let mut rows: Vec<CharRow> = by
            .into_iter()
            .filter(|(_, (_, data))| *data)
            .filter_map(|(ch, (figure, _))| {
                Some(CharRow {
                    name: self.st.chars.get(ch as usize)?.clone(),
                    figure,
                })
            })
            .collect();
        rows.sort_by(|a, b| b.figure.cmp(&a.figure).then(a.name.cmp(&b.name)));
        rows
    }
}

fn scope_of(st: &Store, ch: Option<&str>) -> Vec<u32> {
    match ch.and_then(|n| st.char_index(n)) {
        Some(one) => vec![one],
        None => (0..st.chars.len() as u32).collect(),
    }
}

fn since_of(period: &str, now: i64) -> (i64, Option<i64>) {
    let n = match period {
        "7" => 7,
        "30" => 30,
        _ => return (i64::MIN, None),
    };
    (
        local_midnight(now, n - 1).unwrap_or(now - n * DAY_MS),
        Some(n),
    )
}

fn local_midnight(now: i64, days_back: i64) -> Option<i64> {
    let today = chrono::Local
        .timestamp_millis_opt(now)
        .single()?
        .date_naive();
    let from = today.checked_sub_days(chrono::Days::new(days_back as u64))?;
    chrono::Local
        .from_local_datetime(&from.and_hms_opt(0, 0, 0)?)
        .earliest()
        .map(|d| d.timestamp_millis())
}

/// What to ask the website to value: the items gathered or crafted and the reagents of the recipes crafted, and the
/// time of the earliest attempt, haul or craft, in milliseconds, which the day values are asked from.
pub struct PriceWants {
    pub ids: Vec<i64>,
    pub earliest: Option<i64>,
}

pub fn price_ids(st: &Store) -> PriceWants {
    let recipes = recipes_of(st);
    let mut ids: HashSet<i64> = HashSet::new();
    let mut earliest: Option<i64> = None;
    let mut seen = |at: i64| earliest = Some(earliest.map_or(at, |e| e.min(at)));
    for ch in 0..st.chars.len() as u32 {
        let dec = st.professions(ch);
        dec.gathers.iter().for_each(|g| seen(g.at));
        for item in &dec.items {
            ids.insert(item.item_id);
            seen(item.at);
        }
        for c in &dec.crafts {
            ids.extend(c.item_id);
            seen(c.at);
            if let Some(r) = c.recipe_id.and_then(|id| recipes.get(&id)) {
                ids.extend(r.reagents.iter().map(|g| g.item));
            }
        }
    }
    let mut ids: Vec<i64> = ids.into_iter().collect();
    ids.sort_unstable();
    PriceWants { ids, earliest }
}

fn view(st: &Store, ch: Option<&str>, period: &str, tab: &str) -> ProfessionsView {
    let now = chrono::Utc::now().timestamp_millis();
    let (since, days) = since_of(period, now);
    let scope = scope_of(st, ch);
    let model = Model::build(st, &scope, since);
    let professions = model.professions();
    let tabs: Vec<TabOut> = professions
        .iter()
        .map(|p| TabOut {
            key: p.key.clone(),
            name: p.name.clone(),
            craft: p.craft,
            figure: p.figure,
        })
        .collect();
    let tab = Tab::parse(tab);
    let tab = if tabs.iter().any(|t| t.key == tab.key()) {
        tab
    } else {
        Tab::All
    };
    let all = Tab::All;
    let characters = model.characters(&tab);
    let places = model.places(&tab);
    let items = model.item_rows(&tab);
    let best_item = items
        .iter()
        .filter(|r| r.figure > 0)
        .max_by_key(|r| r.figure)
        .map(|r| BestItem {
            item: r.item,
            name: r.name.clone(),
            crafted: r.crafted,
            figure: r.figure,
        });
    let callouts = Callouts {
        place: places.first().filter(|p| p.worth > 0).cloned(),
        item: best_item,
        profession: if tab == all {
            professions.first().map(|p| ProfRow {
                key: p.key.clone(),
                name: p.name.clone(),
                craft: p.craft,
                figure: p.figure,
                worth: p.worth,
                cost: p.cost,
                secs: p.secs,
                qty: p.qty,
                rate: p.rate,
            })
        } else {
            None
        },
        character: if characters.len() > 1 {
            characters.first().map(|c| CharRow {
                name: c.name.clone(),
                figure: c.figure,
            })
        } else {
            None
        },
    };
    let state = if !model.any {
        "no_data"
    } else if model.empty() {
        "empty_period"
    } else {
        "ok"
    };
    let site = prices::site();
    ProfessionsView {
        prices: prices::info(&site),
        state,
        chars: characters.iter().map(|c| c.name.clone()).collect(),
        tabs,
        tab: tab.key(),
        all_total: model.figs(&all).total,
        figs: model.figs(&tab),
        callouts,
        days: model.days(&tab, days, now),
        no_recipe: model.no_recipe(&tab),
        unpriced_crafts: model.unpriced_crafts(&tab),
        unpriced_items: items.iter().filter(|r| r.each.is_none()).count() as i64,
        unplaced: model.hauls_in(&tab).filter(|h| h.cell.is_none()).count() as i64,
        has_positions: model.attempts_in(&tab).any(|a| a.cell.is_some()),
        professions,
        characters,
        places,
        items,
    }
}

/// Everything the Professions view draws for a character (or the whole account), a period and a tab.
#[tauri::command]
pub async fn professions_view(
    app: AppHandle,
    ch: Option<String>,
    period: String,
    tab: String,
) -> ProfessionsView {
    blocking(move || with_store(&app, |st| view(st, ch.as_deref(), &period, &tab))).await
}

#[derive(Serialize)]
pub struct WhereOut {
    id: String,
    kind: String,
    profession: String,
    map: u32,
    zone: String,
    cx: i64,
    cy: i64,
    x: f64,
    y: f64,
    qty: i64,
    secs: i64,
    per_hour: Option<f64>,
    worth: i64,
}

#[derive(Serialize, Default)]
pub struct Flow {
    copper: i64,
    units: i64,
}

#[derive(Serialize, Default)]
pub struct Sold {
    auction: Flow,
    vendor: Flow,
    held: Flow,
}

#[derive(Serialize)]
pub struct ByChar {
    name: String,
    qty: i64,
    worth: i64,
}

#[derive(Serialize)]
pub struct ReagentOut {
    item: i64,
    name: String,
    count: i64,
    each: Option<i64>,
    cost: Option<i64>,
    vendor: bool,
}

#[derive(Serialize)]
pub struct ItemDetail {
    item: i64,
    name: String,
    crafted: bool,
    row: Option<ItemRow>,
    each: Option<i64>,
    best_rate: Option<f64>,
    places: Vec<WhereOut>,
    sold: Sold,
    chars: Vec<ByChar>,
    reagents: Vec<ReagentOut>,
}

fn near(ats: &[i64], ms: i64) -> bool {
    let i = ats.partition_point(|a| *a < ms - 5_000);
    ats.get(i).is_some_and(|a| *a <= ms + 2_000)
}

impl Model<'_> {
    fn detail(&self, tab: &Tab, item: i64, crafted: bool) -> ItemDetail {
        let row = self
            .item_rows(tab)
            .into_iter()
            .find(|r| r.item == item && r.crafted == crafted);
        let each = self.each(item).map(|v| v.copper);
        let mut places: Vec<WhereOut> = Vec::new();
        if !crafted {
            for (key, p) in self.place_aggs(tab) {
                let Some(qty) = p.items.get(&item).copied() else {
                    continue;
                };
                let out = self.place_out(&key, &p);
                places.push(WhereOut {
                    per_hour: (p.secs >= MIN_RATE_SECS).then(|| qty as f64 * 3600.0 / p.secs),
                    worth: each.map_or(0, |e| e * qty),
                    id: out.id,
                    kind: out.kind,
                    profession: out.profession,
                    map: out.map,
                    zone: out.zone,
                    cx: out.cx,
                    cy: out.cy,
                    x: out.x,
                    y: out.y,
                    qty,
                    secs: out.secs,
                });
            }
            places.sort_by(|a, b| {
                b.per_hour
                    .is_some()
                    .cmp(&a.per_hour.is_some())
                    .then(
                        b.per_hour
                            .partial_cmp(&a.per_hour)
                            .unwrap_or(std::cmp::Ordering::Equal),
                    )
                    .then(b.qty.cmp(&a.qty))
                    .then(a.id.cmp(&b.id))
            });
        }
        let best_rate = places
            .iter()
            .filter_map(|p| p.per_hour)
            .fold(None, |best: Option<f64>, r| {
                Some(best.map_or(r, |b| b.max(r)))
            });

        let mut by: BTreeMap<u32, (i64, i64)> = BTreeMap::new();
        let mut origins: HashMap<u32, Vec<i64>> = HashMap::new();
        if crafted {
            for m in self.made_in(tab).filter(|m| m.item == item) {
                let e = by.entry(m.ch).or_default();
                e.0 += m.qty;
                e.1 += m.worth.unwrap_or(0);
                origins.entry(m.ch).or_default().push(m.at);
            }
        } else {
            for h in self.hauls_in(tab).filter(|h| h.item == item) {
                let e = by.entry(h.ch).or_default();
                e.0 += h.qty;
                e.1 += h.worth.unwrap_or(0);
                origins.entry(h.ch).or_default().push(h.at);
            }
        }
        let mut sold = Sold::default();
        for (ch, mut ats) in origins {
            ats.sort_unstable();
            let sales = self.st.sales(ch);
            for c in sales
                .credits()
                .iter()
                .filter(|c| c.item == item && near(&ats, c.origin_ms))
            {
                let flow = match c.via {
                    scarlet::part::sales::Via::Auction => &mut sold.auction,
                    scarlet::part::sales::Via::Vendor => &mut sold.vendor,
                };
                flow.copper += c.copper;
                flow.units += c.units;
            }
            for lot in sales
                .held_lots()
                .iter()
                .filter(|l| l.item == item && near(&ats, l.ms))
            {
                sold.held.units += lot.units;
            }
        }
        sold.held.copper = each.map_or(0, |e| e * sold.held.units);

        let chars = by
            .into_iter()
            .filter_map(|(ch, (qty, worth))| {
                Some(ByChar {
                    name: self.st.chars.get(ch as usize)?.clone(),
                    qty,
                    worth,
                })
            })
            .collect();

        let mut reagents = Vec::new();
        if crafted {
            let mut used: BTreeMap<i64, i64> = BTreeMap::new();
            let costed = self
                .made_in(tab)
                .filter(|m| m.item == item && m.profit().is_some());
            for m in costed {
                let Some(recipe) = m.recipe.and_then(|id| self.recipes.get(&id)) else {
                    continue;
                };
                for r in &recipe.reagents {
                    *used.entry(r.item).or_default() += r.count;
                }
            }
            let local = self.st.local_prices();
            for (reagent, count) in used {
                let each = prices::reagent_cost(reagent, &self.site, local);
                reagents.push(ReagentOut {
                    item: reagent,
                    name: item_name(self.st, reagent),
                    count,
                    each: each.map(|c| c.copper),
                    cost: each.map(|c| c.copper * count),
                    vendor: each.is_some_and(|c| c.vendor),
                });
            }
            reagents.sort_by(|a, b| {
                b.cost
                    .cmp(&a.cost)
                    .then(a.name.cmp(&b.name))
                    .then(a.item.cmp(&b.item))
            });
        }
        ItemDetail {
            item,
            name: item_name(self.st, item),
            crafted,
            row,
            each,
            best_rate,
            places,
            sold,
            chars,
            reagents,
        }
    }
}

/// One item's detail for the chosen scope, period and tab: where it comes from, what became of it, and its reagents.
#[tauri::command]
pub async fn profession_item(
    app: AppHandle,
    ch: Option<String>,
    period: String,
    tab: String,
    item: i64,
    crafted: bool,
) -> ItemDetail {
    blocking(move || {
        with_store(&app, |st| {
            let (since, _) = since_of(&period, chrono::Utc::now().timestamp_millis());
            let scope = scope_of(st, ch.as_deref());
            Model::build(st, &scope, since).detail(&Tab::parse(&tab), item, crafted)
        })
    })
    .await
}

#[derive(Serialize)]
pub struct Pin {
    rank: usize,
    kind: String,
    profession: String,
    x: f64,
    y: f64,
    attempts: i64,
    secs: i64,
    worth: i64,
    rate: Option<i64>,
}

#[derive(Serialize)]
pub struct Pins {
    zone: String,
    tab: String,
    total: usize,
    pins: Vec<Pin>,
}

/// The places of a tab on one map, each numbered by its rank among all the places of that tab.
#[tauri::command]
pub async fn professions_places(
    app: AppHandle,
    ch: Option<String>,
    period: String,
    tab: String,
    map: u32,
) -> Pins {
    blocking(move || {
        with_store(&app, |st| {
            let (since, _) = since_of(&period, chrono::Utc::now().timestamp_millis());
            let scope = scope_of(st, ch.as_deref());
            let tab = Tab::parse(&tab);
            let places = Model::build(st, &scope, since).places(&tab);
            let name = match &tab {
                Tab::All => "All professions",
                Tab::Gather(kind) => gather_name(kind),
                Tab::Craft(_) => "",
            };
            Pins {
                zone: map_name(st, map),
                tab: name.to_string(),
                total: places.len(),
                pins: places
                    .into_iter()
                    .enumerate()
                    .filter(|(_, p)| p.map == map)
                    .map(|(i, p)| Pin {
                        rank: i + 1,
                        kind: p.kind,
                        profession: p.profession,
                        x: p.x,
                        y: p.y,
                        attempts: p.attempts,
                        secs: p.secs,
                        worth: p.worth,
                        rate: p.rate,
                    })
                    .collect(),
            }
        })
    })
    .await
}
