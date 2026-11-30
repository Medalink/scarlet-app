//! The Professions view: what each gathering and crafting profession made, the places that paid best per hour, and
//! each item's worth, at today's prices or at the prices of the UTC day it was gathered or crafted. Everything is
//! computed here from the player's own lines through the same decoder the website runs, so the page only draws. A
//! farming run is the attempts of one profession by one character in one session that each start within ten minutes
//! of the one before. The time of an attempt is its own seconds plus the gap since the previous attempt of its run
//! ended, so a run's total is its span on the clock. Every figure that follows prices is worked out at both bases in
//! one pass and leaves as a `Pair` of the chosen basis and the other one.

use crate::commands::{blocking, map_name, with_store};
use crate::prices::basis::{Basis, Both, Pair};
use crate::prices::book::{Book, Found, Priced};
use crate::prices::{self, PriceInfo, Source};
use crate::store::Store;
use chrono::{Datelike, NaiveDate, TimeZone};
use scarlet::lifetime::{Reagent, Recipe};
use scarlet::professions::{Decoded, skill_line};
use serde::Serialize;
use std::collections::{BTreeMap, HashMap, HashSet};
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

fn worth_of(found: Priced, qty: i64) -> Both<Option<i64>> {
    found.map(|f| f.map(|f| f.value.copper * qty))
}

fn is_vendor(found: Option<Found>) -> bool {
    found.is_some_and(|f| matches!(f.value.source, Source::SiteVendor | Source::OwnVendor))
}

fn average(total: i64, units: i64) -> Option<i64> {
    (units > 0).then(|| (total as f64 / units as f64).round() as i64)
}

fn utc_day_of(ms: i64) -> NaiveDate {
    prices::utc_day(ms).unwrap_or_else(prices::utc_today)
}

struct Haul {
    ch: u32,
    kind: String,
    at: i64,
    day: NaiveDate,
    item: i64,
    qty: i64,
    found: Priced,
    cell: Option<Cell>,
}

impl Haul {
    fn worth(&self) -> Both<Option<i64>> {
        worth_of(self.found, self.qty)
    }

    fn first_record(&self) -> bool {
        self.found.then.is_some_and(|f| f.first_record)
    }
}

struct Made {
    ch: u32,
    line: i64,
    at: i64,
    day: NaiveDate,
    item: i64,
    qty: i64,
    recipe: Option<i64>,
    known: bool,
    found: Priced,
    cost: Both<Option<i64>>,
    skill_up: bool,
}

impl Made {
    fn worth(&self) -> Both<Option<i64>> {
        worth_of(self.found, self.qty)
    }

    fn profit(&self) -> Both<Option<i64>> {
        self.worth().zip(self.cost, |w, c| Some(w? - c?))
    }

    fn costing(&self) -> Both<Option<(i64, i64)>> {
        self.cost.zip(self.profit(), |c, p| Some((c?, p?)))
    }

    fn first_record(&self) -> bool {
        self.found.then.is_some_and(|f| f.first_record)
    }
}

struct Model<'a> {
    st: &'a Store,
    book: Book<'a>,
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
        let book = Book::new(st.local_prices());
        let recipes = recipes_of(st);
        let mut cost_of: HashMap<(i64, NaiveDate), Both<Option<i64>>> = HashMap::new();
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
                let origin = producer.map_or(it.at, |(at, _)| at);
                if origin < since {
                    continue;
                }
                let cell = producer.and_then(|(_, cell)| cell);
                let day = utc_day_of(origin);
                hauls.push(Haul {
                    ch,
                    kind: it.kind.clone(),
                    at: it.at,
                    day,
                    item: it.item_id,
                    qty: it.quantity,
                    found: book.each(it.item_id, day),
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
                let day = utc_day_of(c.at);
                let recipe = c.recipe_id.filter(|id| recipes.contains_key(id));
                let cost = recipe.map_or(Both::default(), |id| {
                    *cost_of.entry((id, day)).or_insert_with(|| {
                        recipes
                            .get(&id)
                            .map_or(Both::default(), |r| recipe_cost(&r.reagents, &book, day))
                    })
                });
                made.push(Made {
                    ch,
                    line,
                    at: c.at,
                    day,
                    item,
                    qty,
                    recipe: c.recipe_id,
                    known: recipe.is_some(),
                    found: book.each(item, day),
                    cost,
                    skill_up: c.skill_up,
                });
            }
        }
        Model {
            st,
            book,
            attempts,
            hauls,
            made,
            recipes,
            any,
        }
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

fn recipe_cost(reagents: &[Reagent], book: &Book, day: NaiveDate) -> Both<Option<i64>> {
    let nothing = Both {
        now: Some(0),
        then: Some(0),
    };
    reagents.iter().fold(nothing, |sum, r| {
        sum.zip(book.cost(r.item, day), |sum, cost| {
            Some(sum? + r.count * cost?.copper)
        })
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
    worth: Pair<i64>,
    rate: Pair<Option<i64>>,
    /// The place's 1-based rank among the places of the tab at the other basis.
    rank_other: usize,
    top: Vec<TopItem>,
}

#[derive(Default)]
struct LotAgg {
    qty: i64,
    worth: Both<i64>,
}

#[derive(Default)]
struct PlaceAgg {
    secs: f64,
    attempts: i64,
    worth: Both<i64>,
    items: HashMap<i64, LotAgg>,
}

type PlaceKey = (String, Cell);

fn place_order(a: &PlaceOut, b: &PlaceOut, chosen: bool) -> std::cmp::Ordering {
    let standing = |p: &PlaceOut| {
        if chosen {
            (p.rate.chosen, p.worth.chosen)
        } else {
            (p.rate.other, p.worth.other)
        }
    };
    let ((ar, aw), (br, bw)) = (standing(a), standing(b));
    br.is_some()
        .cmp(&ar.is_some())
        .then(br.cmp(&ar))
        .then(bw.cmp(&aw))
        .then(a.id.cmp(&b.id))
}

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
                let worth = h.worth().or(0);
                let p = agg.entry((h.kind.clone(), cell)).or_default();
                p.worth += worth;
                let lot = p.items.entry(h.item).or_default();
                lot.qty += h.qty;
                lot.worth += worth;
            }
        }
        agg
    }

    fn place_out(&self, key: &PlaceKey, p: &PlaceAgg, basis: Basis) -> PlaceOut {
        let (kind, (map, cx, cy)) = key;
        let mut top: Vec<(i64, i64, i64)> = p
            .items
            .iter()
            .map(|(i, lot)| (*i, lot.qty, lot.worth.get(basis)))
            .collect();
        top.sort_by_key(|(item, qty, worth)| {
            (std::cmp::Reverse(*worth), std::cmp::Reverse(*qty), *item)
        });
        let enough = p.secs >= MIN_RATE_SECS;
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
            worth: p.worth.pair(basis),
            rate: p
                .worth
                .map(|w| enough.then(|| (w as f64 * 3600.0 / p.secs).round() as i64))
                .pair(basis),
            rank_other: 0,
            top: top
                .into_iter()
                .take(3)
                .map(|(item, qty, _)| TopItem {
                    item,
                    name: item_name(self.st, item),
                    qty,
                })
                .collect(),
        }
    }

    fn places(&self, tab: &Tab, basis: Basis) -> Vec<PlaceOut> {
        let mut out: Vec<PlaceOut> = self
            .place_aggs(tab)
            .iter()
            .map(|(k, p)| self.place_out(k, p, basis))
            .collect();
        out.sort_by(|a, b| place_order(a, b, true));
        let mut by_other: Vec<usize> = (0..out.len()).collect();
        by_other.sort_by(|&a, &b| place_order(&out[a], &out[b], false));
        for (rank, i) in by_other.into_iter().enumerate() {
            out[i].rank_other = rank + 1;
        }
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
    /// The value of one: today's, and the average over the units at the value of the day each was gathered or crafted.
    each: Pair<Option<i64>>,
    worth: Pair<i64>,
    cost: Pair<Option<i64>>,
    profit: Pair<Option<i64>>,
    figure: Pair<i64>,
    vendor: bool,
}

#[derive(Default)]
struct GatheredAcc {
    qty: i64,
    worth: Both<i64>,
    priced: Both<i64>,
    vendor: Both<bool>,
}

#[derive(Default)]
struct CraftedAcc {
    qty: i64,
    crafts: i64,
    worth: Both<i64>,
    priced: Both<i64>,
    cost: Both<i64>,
    profit: Both<i64>,
    costed: Both<i64>,
    vendor: Both<bool>,
}

fn priced_units(worth: Both<Option<i64>>, qty: i64) -> Both<i64> {
    worth.map(|w| if w.is_some() { qty } else { 0 })
}

impl Model<'_> {
    fn item_rows(&self, tab: &Tab, basis: Basis) -> Vec<ItemRow> {
        let mut gathered: HashMap<i64, GatheredAcc> = HashMap::new();
        for h in self.hauls_in(tab) {
            let e = gathered.entry(h.item).or_default();
            e.qty += h.qty;
            e.worth += h.worth().or(0);
            e.priced += priced_units(h.worth(), h.qty);
            e.vendor = h.found.map(is_vendor);
        }
        let mut crafted: HashMap<i64, CraftedAcc> = HashMap::new();
        for m in self.made_in(tab) {
            let e = crafted.entry(m.item).or_default();
            e.qty += m.qty;
            e.crafts += 1;
            e.worth += m.worth().or(0);
            e.priced += priced_units(m.worth(), m.qty);
            e.vendor = m.found.map(is_vendor);
            let costing = m.costing();
            e.cost += costing.map(|c| c.map_or(0, |(cost, _)| cost));
            e.profit += costing.map(|c| c.map_or(0, |(_, profit)| profit));
            e.costed += costing.map(|c| i64::from(c.is_some()));
        }
        let each = |worth: Both<i64>, priced: Both<i64>| worth.zip(priced, average).pair(basis);
        let mut rows: Vec<ItemRow> = Vec::new();
        for (item, a) in gathered {
            rows.push(ItemRow {
                item,
                name: item_name(self.st, item),
                crafted: false,
                qty: a.qty,
                crafts: 0,
                each: each(a.worth, a.priced),
                worth: a.worth.pair(basis),
                cost: Pair::default(),
                profit: Pair::default(),
                figure: a.worth.pair(basis),
                vendor: a.vendor.get(basis),
            });
        }
        for (item, a) in crafted {
            let costed = a.cost.zip(a.costed, |c, n| (n > 0).then_some(c));
            let profit = a.profit.zip(a.costed, |p, n| (n > 0).then_some(p));
            rows.push(ItemRow {
                item,
                name: item_name(self.st, item),
                crafted: true,
                qty: a.qty,
                crafts: a.crafts,
                each: each(a.worth, a.priced),
                worth: a.worth.pair(basis),
                cost: costed.pair(basis),
                profit: profit.pair(basis),
                figure: a.profit.pair(basis),
                vendor: a.vendor.get(basis),
            });
        }
        let by_profit = matches!(tab, Tab::Craft(_));
        rows.sort_by(|a, b| {
            let key = |r: &ItemRow| {
                if by_profit {
                    r.profit.chosen
                } else {
                    Some(r.figure.chosen)
                }
            };
            key(b)
                .cmp(&key(a))
                .then(b.worth.chosen.cmp(&a.worth.chosen))
                .then(a.name.cmp(&b.name))
                .then(a.item.cmp(&b.item))
        });
        rows
    }
}

#[derive(Serialize, Default)]
pub struct Figs {
    /// Gathering: worth of the items. Crafting: worth of what was crafted. All: gathered worth.
    worth: Pair<i64>,
    cost: Pair<i64>,
    profit: Pair<i64>,
    total: Pair<i64>,
    secs: i64,
    attempts: i64,
    qty: i64,
    rate: Pair<Option<i64>>,
    skill_ups: i64,
    crafts: i64,
    recipes: i64,
}

impl Model<'_> {
    fn figs(&self, tab: &Tab, basis: Basis) -> Figs {
        let mut f = Figs::default();
        let mut secs = 0.0;
        let (mut worth, mut cost, mut profit) = (
            Both::<i64>::default(),
            Both::<i64>::default(),
            Both::<i64>::default(),
        );
        for a in self.attempts_in(tab) {
            f.attempts += 1;
            secs += a.secs;
            f.skill_ups += i64::from(a.skill_up);
        }
        for h in self.hauls_in(tab) {
            worth += h.worth().or(0);
            f.qty += h.qty;
        }
        let gathered = worth;
        let mut recipes = HashSet::new();
        for m in self.made_in(tab) {
            f.crafts += 1;
            f.qty += m.qty;
            if *tab != Tab::All {
                worth += m.worth().or(0);
            }
            f.skill_ups += i64::from(m.skill_up);
            recipes.extend(m.recipe);
            let costing = m.costing();
            cost += costing.map(|c| c.map_or(0, |(cost, _)| cost));
            profit += costing.map(|c| c.map_or(0, |(_, profit)| profit));
        }
        f.recipes = recipes.len() as i64;
        f.secs = secs.round() as i64;
        f.rate = gathered
            .map(|g| {
                (secs >= MIN_RATE_SECS && g > 0).then(|| (g as f64 * 3600.0 / secs).round() as i64)
            })
            .pair(basis);
        f.worth = worth.pair(basis);
        f.cost = cost.pair(basis);
        f.profit = profit.pair(basis);
        f.total = (gathered + profit).pair(basis);
        f
    }

    fn no_recipe(&self, tab: &Tab) -> i64 {
        self.made_in(tab).filter(|m| !m.known).count() as i64
    }

    fn unpriced_crafts(&self, tab: &Tab, basis: Basis) -> i64 {
        self.made_in(tab)
            .filter(|m| m.known && m.profit().get(basis).is_none())
            .count() as i64
    }

    fn before_record(&self, tab: &Tab) -> Option<Record> {
        let from = self.book.recorded_from()?;
        let earlier = |day: &NaiveDate| day.format("%Y-%m-%d").to_string().as_str() < from;
        let earlier = self.hauls_in(tab).filter(|h| earlier(&h.day)).count()
            + self.made_in(tab).filter(|m| earlier(&m.day)).count();
        Some(Record {
            from: from.to_string(),
            earlier: earlier as i64,
        })
    }
}

/// The first day any market has a price for, and how many hauls and crafts of the tab are priced before it.
#[derive(Serialize)]
pub struct Record {
    from: String,
    earlier: i64,
}

#[derive(Serialize, Clone)]
pub struct ProfRow {
    key: String,
    name: String,
    craft: bool,
    figure: Pair<i64>,
    worth: Pair<i64>,
    cost: Pair<i64>,
    secs: i64,
    qty: i64,
    rate: Pair<Option<i64>>,
}

#[derive(Serialize, Clone)]
pub struct CharRow {
    name: String,
    figure: Pair<i64>,
}

#[derive(Serialize)]
pub struct DayOut {
    day: String,
    value: Pair<i64>,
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
    figure: Pair<i64>,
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
    figure: Pair<i64>,
}

#[derive(Serialize)]
pub struct ProfessionsView {
    prices: PriceInfo,
    /// The first day on record and how many hauls and crafts are priced before it; none before the website has said.
    record: Option<Record>,
    /// `ok`, `no_data` when no profession line was ever recorded, or `empty_period` when none fall in the period.
    state: &'static str,
    chars: Vec<String>,
    tabs: Vec<TabOut>,
    tab: String,
    all_total: Pair<i64>,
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
    fn days(&self, tab: &Tab, period: Option<i64>, now: i64, basis: Basis) -> Days {
        let mut entries: BTreeMap<i32, Both<i64>> = BTreeMap::new();
        let mut add = |at: i64, value: Both<i64>| {
            if let Some(d) = local_day(at) {
                *entries.entry(d).or_default() += value;
            }
        };
        for h in self.hauls_in(tab) {
            add(h.at, h.worth().or(0));
        }
        for m in self.made_in(tab) {
            let profit = m.profit();
            if profit.now.is_some() || profit.then.is_some() {
                add(m.at, profit.or(0));
            }
        }
        let value = |d: i32| entries.get(&d).copied().unwrap_or_default();
        let out = |d: i32, v: Both<i64>| DayOut {
            day: day_label(d),
            value: v.pair(basis),
        };
        if let (Some(n), Some(today)) = (period, local_day(now)) {
            let from = today - (n as i32 - 1);
            return Days {
                weekly: false,
                list: (from..=today).map(|d| out(d, value(d))).collect(),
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
                list: (first..=last).map(|d| out(d, value(d))).collect(),
            };
        }
        let weeks = (last - first) / 7;
        Days {
            weekly: true,
            list: (0..=weeks)
                .map(|w| {
                    let sum = (0..7).fold(Both::default(), |sum, k| sum + value(first + w * 7 + k));
                    out(first + w * 7, sum)
                })
                .collect(),
        }
    }

    fn professions(&self, basis: Basis) -> Vec<ProfRow> {
        let mut rows = Vec::new();
        for (kind, name) in GATHERING {
            let tab = Tab::Gather(kind.to_string());
            if self.attempts_in(&tab).next().is_none() && self.hauls_in(&tab).next().is_none() {
                continue;
            }
            let f = self.figs(&tab, basis);
            rows.push(ProfRow {
                key: tab.key(),
                name: name.to_string(),
                craft: false,
                figure: f.worth,
                worth: f.worth,
                cost: Pair::default(),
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
            let f = self.figs(&tab, basis);
            rows.push(ProfRow {
                key: tab.key(),
                name: name.to_string(),
                craft: true,
                figure: f.profit,
                worth: f.worth,
                cost: f.cost,
                secs: 0,
                qty: f.qty,
                rate: Pair::default(),
            });
        }
        rows.sort_by(|a, b| {
            b.figure
                .chosen
                .cmp(&a.figure.chosen)
                .then(a.name.cmp(&b.name))
        });
        rows
    }

    fn characters(&self, tab: &Tab, basis: Basis) -> Vec<CharRow> {
        let mut by: BTreeMap<u32, (Both<i64>, bool)> = BTreeMap::new();
        for h in self.hauls_in(tab) {
            let e = by.entry(h.ch).or_default();
            e.0 += h.worth().or(0);
            e.1 = true;
        }
        for m in self.made_in(tab) {
            let e = by.entry(m.ch).or_default();
            e.0 += m.profit().or(0);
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
                    figure: figure.pair(basis),
                })
            })
            .collect();
        rows.sort_by(|a, b| {
            b.figure
                .chosen
                .cmp(&a.figure.chosen)
                .then(a.name.cmp(&b.name))
        });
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

fn view(st: &Store, ch: Option<&str>, period: &str, tab: &str, basis: Basis) -> ProfessionsView {
    let now = chrono::Utc::now().timestamp_millis();
    let (since, days) = since_of(period, now);
    let scope = scope_of(st, ch);
    let model = Model::build(st, &scope, since);
    let professions = model.professions(basis);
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
    let characters = model.characters(&tab, basis);
    let places = model.places(&tab, basis);
    let items = model.item_rows(&tab, basis);
    let best_item = items
        .iter()
        .filter(|r| r.figure.chosen > 0)
        .max_by_key(|r| r.figure.chosen)
        .map(|r| BestItem {
            item: r.item,
            name: r.name.clone(),
            crafted: r.crafted,
            figure: r.figure,
        });
    let callouts = Callouts {
        place: places.first().filter(|p| p.worth.chosen > 0).cloned(),
        item: best_item,
        profession: if tab == all {
            professions.first().cloned()
        } else {
            None
        },
        character: if characters.len() > 1 {
            characters.first().cloned()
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
    ProfessionsView {
        prices: prices::info(&model.book.site),
        record: model.before_record(&tab),
        state,
        chars: characters.iter().map(|c| c.name.clone()).collect(),
        tabs,
        tab: tab.key(),
        all_total: model.figs(&all, basis).total,
        figs: model.figs(&tab, basis),
        callouts,
        days: model.days(&tab, days, now, basis),
        no_recipe: model.no_recipe(&tab),
        unpriced_crafts: model.unpriced_crafts(&tab, basis),
        unpriced_items: items.iter().filter(|r| r.each.chosen.is_none()).count() as i64,
        unplaced: model.hauls_in(&tab).filter(|h| h.cell.is_none()).count() as i64,
        has_positions: model.attempts_in(&tab).any(|a| a.cell.is_some()),
        professions,
        characters,
        places,
        items,
    }
}

/// Everything the Professions view draws for a character (or the whole account), a period and a tab, with every price
/// figure at `basis` and at the other basis.
#[tauri::command]
pub async fn professions_view(
    app: AppHandle,
    ch: Option<String>,
    period: String,
    tab: String,
    basis: Basis,
) -> ProfessionsView {
    blocking(move || with_store(&app, |st| view(st, ch.as_deref(), &period, &tab, basis))).await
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
    worth: Pair<i64>,
}

#[derive(Serialize, Default)]
pub struct Flow {
    copper: i64,
    units: i64,
}

#[derive(Serialize, Default)]
pub struct Held {
    copper: Pair<i64>,
    units: i64,
}

#[derive(Serialize, Default)]
pub struct Sold {
    auction: Flow,
    vendor: Flow,
    held: Held,
}

#[derive(Serialize)]
pub struct ByChar {
    name: String,
    qty: i64,
    worth: Pair<i64>,
}

#[derive(Serialize)]
pub struct ReagentOut {
    item: i64,
    name: String,
    count: i64,
    each: Pair<Option<i64>>,
    cost: Pair<Option<i64>>,
    vendor: bool,
}

#[derive(Serialize)]
pub struct DayQty {
    day: String,
    qty: i64,
}

/// Units of an item priced before the first price on record, which take the first price on record, and the first day
/// the item has a price.
#[derive(Serialize)]
pub struct Fallback {
    units: i64,
    before: String,
}

#[derive(Serialize)]
pub struct ItemDetail {
    item: i64,
    name: String,
    crafted: bool,
    row: Option<ItemRow>,
    each: Pair<Option<i64>>,
    /// The average price over the units, each at the value of its own day.
    average_then: Option<i64>,
    /// The UTC days the item was gathered or crafted, and how many of it each day.
    days: Vec<DayQty>,
    fallback: Option<Fallback>,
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

struct ReagentAcc {
    count: i64,
    cost: Both<Option<i64>>,
    vendor: Both<bool>,
}

impl Model<'_> {
    fn detail(&self, tab: &Tab, item: i64, crafted: bool, basis: Basis) -> ItemDetail {
        let row = self
            .item_rows(tab, basis)
            .into_iter()
            .find(|r| r.item == item && r.crafted == crafted);
        let mut places: Vec<WhereOut> = Vec::new();
        if !crafted {
            for (key, p) in self.place_aggs(tab) {
                let Some(lot) = p.items.get(&item) else {
                    continue;
                };
                let (qty, worth) = (lot.qty, lot.worth.pair(basis));
                let out = self.place_out(&key, &p, basis);
                places.push(WhereOut {
                    per_hour: (p.secs >= MIN_RATE_SECS).then(|| qty as f64 * 3600.0 / p.secs),
                    worth,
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

        let mut by: BTreeMap<u32, (i64, Both<i64>)> = BTreeMap::new();
        let mut origins: HashMap<u32, Vec<i64>> = HashMap::new();
        let mut days: BTreeMap<NaiveDate, i64> = BTreeMap::new();
        let (mut total, mut priced) = (Both::<i64>::default(), Both::<i64>::default());
        let mut fallback = 0;
        let mut take = |ch: u32,
                        at: i64,
                        day: NaiveDate,
                        qty: i64,
                        worth: Both<Option<i64>>,
                        first_record: bool| {
            let e = by.entry(ch).or_default();
            e.0 += qty;
            e.1 += worth.or(0);
            origins.entry(ch).or_default().push(at);
            total += worth.or(0);
            priced += priced_units(worth, qty);
            fallback += i64::from(first_record) * qty;
            *days.entry(day).or_default() += qty;
        };
        if crafted {
            for m in self.made_in(tab).filter(|m| m.item == item) {
                take(m.ch, m.at, m.day, m.qty, m.worth(), m.first_record());
            }
        } else {
            for h in self.hauls_in(tab).filter(|h| h.item == item) {
                take(h.ch, h.at, h.day, h.qty, h.worth(), h.first_record());
            }
        }
        let average_then = average(total.then, priced.then);
        let each = Both {
            now: self.book.value_now(item).map(|v| v.copper),
            then: average_then,
        };
        let mut sold = Sold::default();
        let mut held = Both::<i64>::default();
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
                held += worth_of(self.book.each(item, utc_day_of(lot.ms)), lot.units).or(0);
            }
        }
        sold.held.copper = held.pair(basis);

        let chars = by
            .into_iter()
            .filter_map(|(ch, (qty, worth))| {
                Some(ByChar {
                    name: self.st.chars.get(ch as usize)?.clone(),
                    qty,
                    worth: worth.pair(basis),
                })
            })
            .collect();

        let mut reagents = Vec::new();
        if crafted {
            let mut used: BTreeMap<i64, ReagentAcc> = BTreeMap::new();
            let costed = self
                .made_in(tab)
                .filter(|m| m.item == item && m.profit().get(basis).is_some());
            for m in costed {
                let Some(recipe) = m.recipe.and_then(|id| self.recipes.get(&id)) else {
                    continue;
                };
                for r in &recipe.reagents {
                    let cost = self.book.cost(r.item, m.day);
                    let e = used.entry(r.item).or_insert(ReagentAcc {
                        count: 0,
                        cost: Both {
                            now: Some(0),
                            then: Some(0),
                        },
                        vendor: Both {
                            now: true,
                            then: true,
                        },
                    });
                    e.count += r.count;
                    e.cost = e.cost.zip(cost, |sum, c| Some(sum? + r.count * c?.copper));
                    e.vendor = e
                        .vendor
                        .zip(cost, |every, c| every && c.is_some_and(|c| c.vendor));
                }
            }
            for (reagent, acc) in used {
                reagents.push(ReagentOut {
                    item: reagent,
                    name: item_name(self.st, reagent),
                    count: acc.count,
                    each: acc
                        .cost
                        .map(|c| c.and_then(|c| average(c, acc.count)))
                        .pair(basis),
                    cost: acc.cost.pair(basis),
                    vendor: acc.vendor.get(basis),
                });
            }
            reagents.sort_by(|a, b| {
                b.cost
                    .chosen
                    .cmp(&a.cost.chosen)
                    .then(a.name.cmp(&b.name))
                    .then(a.item.cmp(&b.item))
            });
        }
        ItemDetail {
            item,
            name: item_name(self.st, item),
            crafted,
            row,
            each: each.pair(basis),
            average_then,
            days: days
                .into_iter()
                .map(|(day, qty)| DayQty {
                    day: day.format("%Y-%m-%d").to_string(),
                    qty,
                })
                .collect(),
            fallback: (fallback > 0).then(|| Fallback {
                units: fallback,
                before: self.book.first_day(item),
            }),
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
    basis: Basis,
) -> ItemDetail {
    blocking(move || {
        with_store(&app, |st| {
            let (since, _) = since_of(&period, chrono::Utc::now().timestamp_millis());
            let scope = scope_of(st, ch.as_deref());
            Model::build(st, &scope, since).detail(&Tab::parse(&tab), item, crafted, basis)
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
    worth: Pair<i64>,
    rate: Pair<Option<i64>>,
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
    basis: Basis,
) -> Pins {
    blocking(move || {
        with_store(&app, |st| {
            let (since, _) = since_of(&period, chrono::Utc::now().timestamp_millis());
            let scope = scope_of(st, ch.as_deref());
            let tab = Tab::parse(&tab);
            let places = Model::build(st, &scope, since).places(&tab, basis);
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
