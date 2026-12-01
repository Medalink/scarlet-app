//! The Treasury view: net worth by day, where gold came in and went out, and what the banks could earn.
//! Everything is read from the player's own lines and the prices the Professions view uses.

use crate::commands::{state, with_store};
use crate::prices::book::Book;
use crate::prices::{utc_day, utc_today};
use crate::store::Store;
use chrono::NaiveDate;
use scarlet::archive::Event;
use scarlet::inventory::items as stacks;
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};
use std::sync::{Arc, OnceLock};
use tauri::AppHandle;

const DAY_MS: i64 = 86_400_000;
const MATCH_MS: i64 = 5_000;
const LOOT_MS: i64 = 3_000;
const DEAD_DAYS: i64 = 30;
const SURGE_DAYS: i64 = 30;
const SURGE_RATIO: i64 = 3;
const SURGE_OVER: i64 = 2;
const SURGE_MIN: i64 = 10_000;
const DAILY_DAYS: i64 = 120;
const WARBAND: usize = 4;
const GUILD: usize = 5;
const PLACE_CODES: [&str; 5] = ["b", "k", "m", "a", "w"];
const PLACE_NAMES: [&str; 5] = ["Bags", "Bank", "Mail", "Auctions", "Warband bank"];
const ARMOR: i64 = 4;
const WEAPON: i64 = 2;
const MISC: i64 = 15;
const MOUNT: i64 = 5;
const WARBAND_BANK: &str = "2";
const GUILD_BANK: &str = "1";

fn field(f: &[String], i: usize) -> &str {
    f.get(i).map_or("", String::as_str)
}

fn number(f: &[String], i: usize) -> Option<i64> {
    field(f, i).trim().parse().ok()
}

fn positive(f: &[String], i: usize) -> Option<i64> {
    number(f, i).filter(|n| *n > 0)
}

fn total(values: impl Iterator<Item = i64>) -> i64 {
    values.fold(0, i64::saturating_add)
}

fn name_of(st: &Store, kind: char, id: i64) -> String {
    st.names
        .get(&scarlet::events::name_key(kind, &id.to_string()))
        .cloned()
        .unwrap_or_default()
}

type Accounts = Vec<(String, Vec<String>)>;

fn accounts_of(app: &AppHandle) -> Accounts {
    let folders = state(app)
        .settings
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .folders();
    folders
        .iter()
        .flat_map(|f| scarlet::export::accounts(f))
        .map(|a| (a.name, a.characters))
        .collect()
}

struct Pick {
    chars: HashSet<u32>,
    scopes: HashSet<String>,
    scope_of: Vec<String>,
}

impl Pick {
    fn new(st: &Store, accounts: &Accounts, only: Option<u32>) -> Pick {
        let scope_of: Vec<String> = st
            .chars
            .iter()
            .map(|name| {
                accounts
                    .iter()
                    .find(|(_, chars)| chars.contains(name))
                    .map_or_else(|| format!("~{name}"), |(account, _)| account.clone())
            })
            .collect();
        let chars: HashSet<u32> = match only {
            Some(only) => HashSet::from([only]),
            None => (0..st.chars.len() as u32).collect(),
        };
        let scopes = chars
            .iter()
            .filter_map(|c| scope_of.get(*c as usize).cloned())
            .collect();
        Pick {
            chars,
            scopes,
            scope_of,
        }
    }

    fn scope(&self, ch: u32) -> &str {
        self.scope_of.get(ch as usize).map_or("", String::as_str)
    }

    fn wants(&self, m: &Moment) -> bool {
        match m.step {
            Step::Bank(_) | Step::Held(WARBAND, _) => self.scopes.contains(self.scope(m.ch)),
            _ => self.chars.contains(&m.ch),
        }
    }
}

type Lists = BTreeMap<i64, i64>;

enum Step {
    Balance(i64),
    Bank(i64),
    Held(usize, Arc<Lists>),
}

struct Moment {
    ms: i64,
    ch: u32,
    step: Step,
}

fn timeline(st: &Store) -> Vec<Moment> {
    let mut out: Vec<Moment> = Vec::new();
    let mut balance: HashMap<u32, i64> = HashMap::new();
    let mut open: HashMap<u32, (usize, usize)> = HashMap::new();
    for r in &st.events {
        let f = r.fields.as_slice();
        match r.code.as_str() {
            "IN" => continue,
            "BC" => {
                let place = if field(f, 0) == "g" {
                    Some(GUILD)
                } else {
                    PLACE_CODES.iter().position(|p| *p == field(f, 0))
                };
                let Some(place) = place else {
                    continue;
                };
                if open.get(&r.ch).is_none_or(|(p, _)| *p != place) {
                    let index = if place == GUILD {
                        usize::MAX
                    } else {
                        out.push(Moment {
                            ms: r.ms,
                            ch: r.ch,
                            step: Step::Held(place, Arc::default()),
                        });
                        out.len() - 1
                    };
                    open.insert(r.ch, (place, index));
                }
                if let Some((_, index)) = open.get(&r.ch)
                    && let Some(Moment {
                        step: Step::Held(_, list),
                        ..
                    }) = out.get_mut(*index)
                {
                    for (id, n) in stacks(field(f, 1)) {
                        let held = Arc::make_mut(list).entry(id).or_default();
                        *held = held.saturating_add(n);
                    }
                }
                continue;
            }
            _ => {
                open.remove(&r.ch);
            }
        }
        let step = match r.code.as_str() {
            "S" => number(f, 12).map(Step::Balance),
            "ST" => number(f, 1).map(Step::Balance),
            "M" => number(f, 0).and_then(|delta| {
                number(f, 2)
                    .or_else(|| balance.get(&r.ch).map(|b| b.saturating_add(delta)))
                    .map(Step::Balance)
            }),
            "BK" if field(f, 0) == "a" && field(f, 1) == WARBAND_BANK => {
                number(f, 2).map(Step::Bank)
            }
            _ => None,
        };
        if let Some(step) = step {
            if let Step::Balance(b) = step {
                balance.insert(r.ch, b);
            }
            out.push(Moment {
                ms: r.ms,
                ch: r.ch,
                step,
            });
        }
    }
    out
}

fn imported_balances(imports: &[(u32, Event)], moments: &[Moment]) -> Vec<Moment> {
    let mut first: HashMap<u32, i64> = HashMap::new();
    for m in moments {
        if matches!(m.step, Step::Balance(_)) {
            first.entry(m.ch).or_insert(m.ms);
        }
    }
    imports
        .iter()
        .filter(|(ch, e)| e.code == "YG" && e.ms < first.get(ch).copied().unwrap_or(i64::MAX))
        .filter_map(|(ch, e)| {
            number(&e.fields, 1).map(|copper| Moment {
                ms: e.ms,
                ch: *ch,
                step: Step::Balance(copper),
            })
        })
        .collect()
}

#[derive(Default)]
struct Holdings {
    balance: HashMap<u32, i64>,
    bank: HashMap<String, i64>,
    held: HashMap<u32, [Arc<Lists>; 4]>,
    shared: HashMap<String, Arc<Lists>>,
}

impl Holdings {
    fn apply(&mut self, m: &Moment, pick: &Pick) {
        match &m.step {
            Step::Balance(b) => {
                self.balance.insert(m.ch, *b);
            }
            Step::Bank(copper) => {
                self.bank.insert(pick.scope(m.ch).to_string(), *copper);
            }
            Step::Held(WARBAND, list) => {
                self.shared
                    .insert(pick.scope(m.ch).to_string(), list.clone());
            }
            Step::Held(place, list) => {
                if let Some(slot) = self.held.entry(m.ch).or_default().get_mut(*place) {
                    *slot = list.clone();
                }
            }
        }
    }

    fn carried(&self) -> impl Iterator<Item = &Lists> {
        self.held
            .values()
            .flat_map(|four| four.iter())
            .map(Arc::as_ref)
    }

    fn banked(&self) -> impl Iterator<Item = &Lists> {
        self.shared.values().map(Arc::as_ref)
    }
}

/// What one character filter reads from the store, built on first use and kept until the store reloads.
pub struct Base {
    pick: Pick,
    imports: OnceLock<Vec<(u32, Event)>>,
    moments: OnceLock<Vec<Moment>>,
    ended: OnceLock<Holdings>,
    pieces: OnceLock<Pieces>,
}

impl Base {
    fn new(st: &Store, accounts: &Accounts, only: Option<u32>) -> Base {
        Base {
            pick: Pick::new(st, accounts, only),
            imports: OnceLock::new(),
            moments: OnceLock::new(),
            ended: OnceLock::new(),
            pieces: OnceLock::new(),
        }
    }

    fn imports(&self, st: &Store) -> &[(u32, Event)] {
        self.imports.get_or_init(|| {
            let mut out = Vec::new();
            for ch in self.pick.chars.iter().copied() {
                let Some(dirs) = st.dirs.get(ch as usize) else {
                    continue;
                };
                for e in dirs.iter().flat_map(|d| scarlet::sales::import_events(d)) {
                    if matches!(e.code.as_str(), "YG" | "YM" | "YS" | "YB") {
                        out.push((ch, e));
                    }
                }
            }
            out
        })
    }

    fn moments(&self, st: &Store) -> &[Moment] {
        self.moments.get_or_init(|| {
            let mut moments = timeline(st);
            let imported = imported_balances(self.imports(st), &moments);
            moments.extend(imported);
            moments.retain(|m| self.pick.wants(m));
            moments.sort_by_key(|m| m.ms);
            moments
        })
    }

    fn ended(&self, st: &Store) -> &Holdings {
        self.ended.get_or_init(|| {
            let mut held = Holdings::default();
            for m in self.moments(st) {
                held.apply(m, &self.pick);
            }
            held
        })
    }

    fn pieces(&self, st: &Store) -> &Pieces {
        self.pieces.get_or_init(|| pieces_of(st, self))
    }
}

fn base_of(app: &AppHandle, st: &Store, ch: Option<&str>) -> Arc<Base> {
    let key = ch.and_then(|name| st.char_index(name));
    if let Some(done) = st.treasury().get(&key) {
        return done.clone();
    }
    let made = Arc::new(Base::new(st, &accounts_of(app), key));
    st.treasury().insert(key, made.clone());
    made
}

fn each_on(book: &Book, id: i64, day: NaiveDate) -> Option<i64> {
    let priced = book.each(id, day);
    priced.then.or(priced.now).map(|f| f.value.copper)
}

fn list_worth<'a>(lists: impl Iterator<Item = &'a Lists>, book: &Book, day: NaiveDate) -> i64 {
    total(
        lists
            .flat_map(|list| list.iter())
            .map(|(id, n)| each_on(book, *id, day).unwrap_or(0).saturating_mul(*n)),
    )
}

#[derive(Serialize)]
pub struct WorthDay {
    day: String,
    liquid: i64,
    items: i64,
    warband: i64,
}

#[derive(Serialize)]
pub struct Worth {
    days: Vec<WorthDay>,
    basis: &'static str,
    recorded_from: Option<String>,
    stacks: usize,
    unpriced: usize,
}

fn worth(st: &Store, base: &Base) -> Worth {
    let moments = base.moments(st);
    let book = Book::new(st.local_prices());
    let basis = if book.recorded_from().is_some() {
        "day"
    } else {
        "today"
    };
    let mut out = Worth {
        days: Vec::new(),
        basis,
        recorded_from: book.recorded_from().map(str::to_string),
        stacks: 0,
        unpriced: 0,
    };
    let (Some(first), today) = (moments.first().and_then(|m| utc_day(m.ms)), utc_today()) else {
        return out;
    };
    let mut held = Holdings::default();
    let mut next = moments.iter().peekable();
    let mut day = first;
    while day <= today {
        while let Some(m) = next.next_if(|m| utc_day(m.ms).is_none_or(|d| d <= day)) {
            held.apply(m, &base.pick);
        }
        let ago = (today - day).num_days();
        if ago <= DAILY_DAYS || ago % 7 == 0 || day == first {
            out.days.push(WorthDay {
                day: day.format("%Y-%m-%d").to_string(),
                liquid: total(held.balance.values().copied()),
                items: list_worth(held.carried(), &book, day),
                warband: total(held.bank.values().copied()).saturating_add(list_worth(
                    held.banked(),
                    &book,
                    day,
                )),
            });
        }
        let Some(after) = day.succ_opt() else {
            break;
        };
        day = after;
    }
    let ids: BTreeSet<i64> = held
        .carried()
        .chain(held.banked())
        .flat_map(|l| l.keys().copied())
        .collect();
    out.stacks = ids.len();
    out.unpriced = ids
        .iter()
        .filter(|id| book.value_now(**id).is_none())
        .count();
    out
}

#[tauri::command(async)]
pub fn treasury_worth(app: AppHandle, ch: Option<String>) -> Worth {
    with_store(&app, |st| worth(st, &base_of(&app, st, ch.as_deref())))
}

#[derive(Clone, Copy, PartialEq, Eq, Hash, PartialOrd, Ord, Debug)]
enum Category {
    AltTransfers,
    WarbandBank,
    GuildBank,
    Quests,
    Loot,
    VendorSales,
    Gear,
    Mounts,
    OtherBuys,
    Repairs,
    Trainers,
    Flights,
    AuctionSales,
    AuctionBuys,
    AuctionDeposits,
    MailMoney,
    Postage,
    Trades,
    CraftingOrders,
    Services,
    Other,
}

impl Category {
    fn label(self) -> &'static str {
        match self {
            Category::AltTransfers => "Alt transfers",
            Category::WarbandBank => "Warband bank",
            Category::GuildBank => "Guild bank",
            Category::Quests => "Quests",
            Category::Loot => "Loot",
            Category::VendorSales => "Vendor sales",
            Category::Gear => "Gear",
            Category::Mounts => "Mounts",
            Category::OtherBuys => "Other buys",
            Category::Repairs => "Repairs",
            Category::Trainers => "Trainers",
            Category::Flights => "Flights",
            Category::AuctionSales => "Auction sales",
            Category::AuctionBuys => "Auction buys",
            Category::AuctionDeposits => "Auction deposits and cuts",
            Category::MailMoney => "Mail money",
            Category::Postage => "Postage",
            Category::Trades => "Trades",
            Category::CraftingOrders => "Crafting orders",
            Category::Services => "Services",
            Category::Other => "Other",
        }
    }

    fn is_transfer(self) -> bool {
        matches!(self, Category::AltTransfers | Category::WarbandBank)
    }
}

struct Claim {
    sign: i64,
    amount: Option<i64>,
    category: Category,
    split: Option<(i64, Category)>,
    rank: u8,
    after_only: bool,
    once: bool,
}

const SPECIFIC: u8 = 0;
const USUAL: u8 = 1;
const LOOSE: u8 = 9;

fn claim(sign: i64, amount: Option<i64>, category: Category) -> Claim {
    Claim {
        sign,
        amount,
        category,
        split: None,
        rank: USUAL,
        after_only: false,
        once: false,
    }
}

impl Claim {
    fn twin_of(&self, other: &Claim) -> bool {
        self.sign == other.sign && self.amount == other.amount && self.category == other.category
    }

    fn takes_mail_money(&self) -> bool {
        self.category == Category::MailMoney && self.sign > 0
    }
}

type Classes = HashMap<i64, (i64, i64)>;

type Rule = fn(&[String], &Classes) -> Vec<Claim>;

const RULES: &[(&str, Rule)] = &[
    ("Q", quest),
    ("SE", scenario),
    ("I", vendor_sale),
    ("VB", vendor_buy),
    ("RE", repair),
    ("TB", trainer),
    ("TF", flight),
    ("AU", auction),
    ("BK", bank),
    ("ML", mail),
    ("TR", trade),
    ("CO", crafting_order),
    ("TQ", respec),
    ("BA", barber),
    ("TX", transmog),
    ("GC", gossip),
    ("LO", loot),
];

fn quest(f: &[String], _: &Classes) -> Vec<Claim> {
    if field(f, 0) != "2" {
        return Vec::new();
    }
    positive(f, 3)
        .map(|copper| claim(1, Some(copper), Category::Quests))
        .into_iter()
        .collect()
}

fn scenario(f: &[String], _: &Classes) -> Vec<Claim> {
    if field(f, 0) != "c" {
        return Vec::new();
    }
    positive(f, 3)
        .map(|copper| claim(1, Some(copper), Category::Quests))
        .into_iter()
        .collect()
}

fn vendor_sale(f: &[String], _: &Classes) -> Vec<Claim> {
    let left = number(f, 1).filter(|n| *n < 0);
    if field(f, 2) != "v" || left.is_none() {
        return Vec::new();
    }
    let amount = positive(f, 4)
        .zip(left)
        .map(|(each, n)| each.saturating_mul(n.saturating_neg()));
    vec![claim(1, amount, Category::VendorSales)]
}

fn buy_category(item: Option<i64>, classes: &Classes) -> Category {
    match item.and_then(|i| classes.get(&i)) {
        Some((ARMOR | WEAPON, _)) => Category::Gear,
        Some((MISC, MOUNT)) => Category::Mounts,
        _ => Category::OtherBuys,
    }
}

fn vendor_buy(f: &[String], classes: &Classes) -> Vec<Claim> {
    let category = buy_category(number(f, 1), classes);
    vec![claim(-1, positive(f, 3), category)]
}

fn repair(f: &[String], _: &Classes) -> Vec<Claim> {
    vec![claim(-1, positive(f, 0), Category::Repairs)]
}

fn trainer(f: &[String], _: &Classes) -> Vec<Claim> {
    vec![claim(-1, positive(f, 4), Category::Trainers)]
}

fn flight(f: &[String], _: &Classes) -> Vec<Claim> {
    vec![claim(-1, positive(f, 2), Category::Flights)]
}

fn auction(f: &[String], _: &Classes) -> Vec<Claim> {
    match field(f, 0) {
        "p" | "x" => vec![claim(-1, None, Category::AuctionDeposits)],
        "y" | "b" => vec![claim(-1, positive(f, 4), Category::AuctionBuys)],
        _ => Vec::new(),
    }
}

fn bank(f: &[String], _: &Classes) -> Vec<Claim> {
    let money = |sign, category| {
        positive(f, 2)
            .map(|copper| claim(sign, Some(copper), category))
            .into_iter()
            .collect()
    };
    match (field(f, 0), field(f, 1)) {
        ("d", WARBAND_BANK) => money(-1, Category::WarbandBank),
        ("w", WARBAND_BANK) => money(1, Category::WarbandBank),
        ("d", GUILD_BANK) => money(-1, Category::GuildBank),
        ("w", GUILD_BANK) => money(1, Category::GuildBank),
        ("t", _) => vec![claim(-1, None, Category::Services)],
        _ => Vec::new(),
    }
}

fn mail(f: &[String], _: &Classes) -> Vec<Claim> {
    let money = |category, sign, amount| claim(sign, Some(amount), category);
    match field(f, 0) {
        "m" => positive(f, 2)
            .map(|copper| money(Category::MailMoney, 1, copper))
            .into_iter()
            .collect(),
        "i" => positive(f, 3)
            .map(|cod| money(Category::MailMoney, -1, cod))
            .into_iter()
            .collect(),
        "s" => {
            let sent = number(f, 2).unwrap_or(0).max(0);
            let postage = number(f, 5).unwrap_or(0).max(0);
            let paid = sent.saturating_add(postage);
            if paid == 0 {
                return Vec::new();
            }
            let category = if sent > 0 {
                Category::MailMoney
            } else {
                Category::Postage
            };
            vec![Claim {
                split: (sent > 0 && postage > 0).then_some((-sent, Category::Postage)),
                ..money(category, -1, paid)
            }]
        }
        _ => Vec::new(),
    }
}

fn trade(f: &[String], _: &Classes) -> Vec<Claim> {
    if field(f, 0) != "0" || matches!(field(f, 2), "" | "0") {
        return Vec::new();
    }
    let gave = number(f, 3).unwrap_or(0).max(0);
    let got = number(f, 4).unwrap_or(0).max(0);
    let mut out = Vec::new();
    if got > 0 {
        out.push(claim(1, Some(got), Category::Trades));
    }
    if gave > 0 {
        out.push(claim(-1, Some(gave), Category::Trades));
    }
    if gave > 0 && got > 0 && gave != got {
        out.push(claim(
            (got - gave).signum(),
            Some((got - gave).saturating_abs()),
            Category::Trades,
        ));
    }
    out
}

fn crafting_order(f: &[String], _: &Classes) -> Vec<Claim> {
    positive(f, 3)
        .map(|tip| claim(1, Some(tip), Category::CraftingOrders))
        .into_iter()
        .collect()
}

fn respec(f: &[String], _: &Classes) -> Vec<Claim> {
    match field(f, 0) {
        "p" => vec![claim(-1, positive(f, 1), Category::Services)],
        "r" if field(f, 1) != "1" => vec![claim(-1, None, Category::Services)],
        _ => Vec::new(),
    }
}

fn barber(f: &[String], _: &Classes) -> Vec<Claim> {
    if field(f, 0) == "r" && field(f, 1) != "1" {
        return Vec::new();
    }
    vec![Claim {
        once: true,
        ..claim(-1, positive(f, 2), Category::Services)
    }]
}

fn transmog(f: &[String], _: &Classes) -> Vec<Claim> {
    positive(f, 6)
        .map(|cost| claim(-1, Some(cost), Category::Services))
        .into_iter()
        .collect()
}

fn gossip(f: &[String], _: &Classes) -> Vec<Claim> {
    if field(f, 0) != "1" {
        return Vec::new();
    }
    positive(f, 2)
        .map(|cost| claim(-1, Some(cost), Category::Services))
        .into_iter()
        .collect()
}

fn loot(_: &[String], _: &Classes) -> Vec<Claim> {
    vec![Claim {
        rank: LOOSE,
        after_only: true,
        ..claim(1, None, Category::Loot)
    }]
}

struct Explainer {
    ms: i64,
    claim: Claim,
    used: bool,
}

fn arm(lines: &mut Vec<Explainer>, ms: i64, claim: Claim) {
    let twin = claim.once
        && lines
            .iter()
            .rev()
            .take_while(|l| ms - l.ms <= MATCH_MS)
            .any(|l| l.claim.once && l.claim.twin_of(&claim));
    if !twin {
        lines.push(Explainer {
            ms,
            claim,
            used: false,
        });
    }
}

struct Invoice {
    ms: i64,
    gross: i64,
    paid: i64,
    used: bool,
}

fn seller_invoice(ms: i64, f: &[String]) -> Option<Invoice> {
    if field(f, 0) != "seller" {
        return None;
    }
    let gross = positive(f, 3)?;
    let deposit = number(f, 5).unwrap_or(0);
    let cut = number(f, 6).unwrap_or(0);
    Some(Invoice {
        ms,
        gross,
        paid: gross.saturating_add(deposit).saturating_sub(cut),
        used: false,
    })
}

fn settle(lines: &mut [Explainer], invoices: &mut [Invoice]) {
    for line in lines.iter_mut().filter(|l| l.claim.takes_mail_money()) {
        let Some(amount) = line.claim.amount else {
            continue;
        };
        let found = invoices
            .iter_mut()
            .rev()
            .find(|i| !i.used && i.paid == amount && i.ms <= line.ms + MATCH_MS);
        if let Some(invoice) = found {
            invoice.used = true;
            line.claim.category = Category::AuctionSales;
            line.claim.split = Some((invoice.gross, Category::AuctionDeposits));
            line.claim.rank = SPECIFIC;
        }
    }
}

struct Piece {
    ms: i64,
    category: Category,
    copper: i64,
}

fn piece(ms: i64, category: Category, copper: i64) -> Piece {
    Piece {
        ms,
        category,
        copper,
    }
}

fn best(lines: &mut [Explainer], ms: i64, copper: i64) -> Option<&mut Explainer> {
    let start = lines.partition_point(|l| l.ms < ms - MATCH_MS);
    lines
        .iter_mut()
        .skip(start)
        .take_while(|l| l.ms <= ms + MATCH_MS)
        .filter(|l| {
            !l.used
                && l.claim.sign == copper.signum()
                && l.claim.amount.is_none_or(|a| a == copper.saturating_abs())
                && (!l.claim.after_only || (l.ms <= ms && ms - l.ms <= LOOT_MS))
        })
        .min_by_key(|l| (l.claim.amount.is_none(), l.claim.rank, l.ms.abs_diff(ms)))
}

fn money_pieces(
    lines: &mut [Explainer],
    ms: i64,
    copper: i64,
    transfer: i64,
    out: &mut Vec<Piece>,
) {
    let transfer = if transfer.signum() == copper.signum()
        && transfer.saturating_abs() <= copper.saturating_abs()
    {
        transfer
    } else {
        0
    };
    if transfer != 0 {
        out.push(piece(ms, Category::AltTransfers, transfer));
    }
    let rest = copper.saturating_sub(transfer);
    if rest == 0 {
        return;
    }
    let Some(line) = best(lines, ms, rest) else {
        out.push(piece(ms, Category::Other, rest));
        return;
    };
    line.used = true;
    match line.claim.split {
        Some((first, remainder_category)) => {
            out.push(piece(ms, line.claim.category, first));
            let remainder = rest.saturating_sub(first);
            if remainder != 0 {
                out.push(piece(ms, remainder_category, remainder));
            }
        }
        None => out.push(piece(ms, line.claim.category, rest)),
    }
}

fn imported_category(code: &str, f: &[String], classes: &Classes) -> Option<Piece> {
    let copper = number(f, if code == "YM" { 2 } else { 4 })?;
    let (category, signed) = match code {
        "YM" => (
            match field(f, 1) {
                "money-transfer" => Category::AltTransfers,
                "repair-bill" => Category::Repairs,
                "postage" => Category::Postage,
                _ => Category::Other,
            },
            copper,
        ),
        "YS" => (
            match field(f, 1) {
                "auction" => Category::AuctionSales,
                "vendor" => Category::VendorSales,
                "trade" => Category::Trades,
                _ => Category::Other,
            },
            copper.saturating_abs(),
        ),
        _ => (
            match field(f, 1) {
                "auction" => Category::AuctionBuys,
                "vendor" => buy_category(number(f, 2), classes),
                "trade" => Category::Trades,
                _ => Category::Other,
            },
            copper.saturating_abs().saturating_neg(),
        ),
    };
    Some(piece(0, category, signed))
}

struct Pieces {
    pieces: Vec<Piece>,
    moved: Vec<i64>,
}

fn pieces_of(st: &Store, base: &Base) -> Pieces {
    let mut classes = Classes::new();
    let mut explainers: HashMap<u32, Vec<Explainer>> = HashMap::new();
    let mut invoices: HashMap<u32, Vec<Invoice>> = HashMap::new();
    let mut changes: Vec<(u32, i64, i64, i64)> = Vec::new();
    let mut native_from: HashMap<u32, i64> = HashMap::new();
    for r in &st.events {
        let f = r.fields.as_slice();
        if r.code == "II" {
            if let (Some(item), Some(class), Some(sub)) = (number(f, 0), number(f, 1), number(f, 2))
            {
                classes.insert(item, (class, sub));
            }
            continue;
        }
        if !base.pick.chars.contains(&r.ch) {
            continue;
        }
        if r.code == "M" {
            if let Some(copper) = number(f, 0) {
                native_from.entry(r.ch).or_insert(r.ms);
                changes.push((r.ch, r.ms, copper, number(f, 1).unwrap_or(0)));
            }
        } else if r.code == "AV" {
            invoices
                .entry(r.ch)
                .or_default()
                .extend(seller_invoice(r.ms, f));
        } else if let Some((_, rule)) = RULES.iter().find(|(code, _)| *code == r.code) {
            let lines = explainers.entry(r.ch).or_default();
            for claim in rule(f, &classes) {
                arm(lines, r.ms, claim);
            }
        }
    }
    for (ch, lines) in &mut explainers {
        if let Some(invoices) = invoices.get_mut(ch) {
            settle(lines, invoices);
        }
    }
    let mut out = Pieces {
        pieces: Vec::new(),
        moved: Vec::new(),
    };
    for (ch, ms, copper, transfer) in changes {
        let before = out.pieces.len();
        let lines = explainers.entry(ch).or_default();
        money_pieces(lines, ms, copper, transfer, &mut out.pieces);
        if out.pieces.len() > before {
            out.moved.push(ms);
        }
    }
    for (ch, e) in base.imports(st) {
        if e.ms < native_from.get(ch).copied().unwrap_or(i64::MAX)
            && matches!(e.code.as_str(), "YM" | "YS" | "YB")
            && let Some(mut p) = imported_category(&e.code, &e.fields, &classes)
        {
            p.ms = e.ms;
            out.moved.push(e.ms);
            out.pieces.push(p);
        }
    }
    out
}

#[derive(Serialize)]
pub struct FlowRow {
    category: &'static str,
    copper: i64,
    lines: usize,
}

#[derive(Serialize)]
pub struct Flow {
    from_ms: i64,
    to_ms: i64,
    income: Vec<FlowRow>,
    spending: Vec<FlowRow>,
    moved_in: Vec<FlowRow>,
    moved_out: Vec<FlowRow>,
    income_total: i64,
    spending_total: i64,
    net: i64,
    lines: usize,
}

type Side = BTreeMap<Category, (i64, usize)>;

fn rows(side: Side) -> Vec<FlowRow> {
    let mut rows: Vec<FlowRow> = side
        .into_iter()
        .map(|(category, (copper, lines))| FlowRow {
            category: category.label(),
            copper,
            lines,
        })
        .collect();
    rows.sort_by(|a, b| b.copper.cmp(&a.copper).then(a.category.cmp(b.category)));
    rows
}

fn flow(read: &Pieces, days: Option<u32>, now: i64) -> Flow {
    let from_ms = match days {
        Some(d) => now.saturating_sub(i64::from(d) * DAY_MS),
        None => read.pieces.iter().map(|p| p.ms).min().unwrap_or(now),
    };
    let mut sides: [Side; 4] = Default::default();
    for p in read
        .pieces
        .iter()
        .filter(|p| p.ms >= from_ms && p.copper != 0)
    {
        let side = match (p.category.is_transfer(), p.copper > 0) {
            (false, true) => 0,
            (false, false) => 1,
            (true, true) => 2,
            (true, false) => 3,
        };
        let row = sides[side].entry(p.category).or_default();
        row.0 = row.0.saturating_add(p.copper.saturating_abs());
        row.1 += 1;
    }
    let [income, spending, moved_in, moved_out] = sides.map(rows);
    let income_total = total(income.iter().map(|r| r.copper));
    let spending_total = total(spending.iter().map(|r| r.copper));
    Flow {
        from_ms,
        to_ms: now,
        income,
        spending,
        moved_in,
        moved_out,
        income_total,
        spending_total,
        net: income_total.saturating_sub(spending_total),
        lines: read.moved.iter().filter(|ms| **ms >= from_ms).count(),
    }
}

#[tauri::command(async)]
pub fn treasury_flow(app: AppHandle, ch: Option<String>, days: Option<u32>) -> Flow {
    let now = chrono::Utc::now().timestamp_millis();
    with_store(&app, |st| {
        flow(base_of(&app, st, ch.as_deref()).pieces(st), days, now)
    })
}

#[derive(Serialize)]
pub struct CraftReagent {
    item: i64,
    name: String,
    count: i64,
    held: i64,
}

#[derive(Serialize)]
pub struct CraftChance {
    spell: i64,
    recipe: String,
    item: i64,
    makes: String,
    known_by: Vec<String>,
    crafts_possible: i64,
    margin_each: i64,
    total: i64,
    reagents: Vec<CraftReagent>,
}

#[derive(Serialize)]
pub struct Surge {
    item: i64,
    name: String,
    held: i64,
    places: Vec<&'static str>,
    value_then: i64,
    value_now: i64,
    gain: i64,
}

#[derive(Serialize)]
pub struct DeadStock {
    item: i64,
    name: String,
    held: i64,
    place: &'static str,
    owner: String,
    since: i64,
    value: i64,
}

#[derive(Serialize)]
pub struct Banks {
    crafts: Vec<CraftChance>,
    surges: Vec<Surge>,
    dead: Vec<DeadStock>,
    held_days: bool,
    stacks: usize,
}

struct Pooled {
    count: i64,
    places: BTreeSet<&'static str>,
}

fn pool(held: &Holdings) -> BTreeMap<i64, Pooled> {
    let mut out: BTreeMap<i64, Pooled> = BTreeMap::new();
    let mut add = |place: usize, list: &Lists| {
        for (id, n) in list {
            let slot = out.entry(*id).or_insert_with(|| Pooled {
                count: 0,
                places: BTreeSet::new(),
            });
            slot.count = slot.count.saturating_add(*n);
            slot.places.insert(PLACE_NAMES[place]);
        }
    };
    for four in held.held.values() {
        for (place, list) in four.iter().enumerate() {
            add(place, list);
        }
    }
    for list in held.shared.values() {
        add(WARBAND, list);
    }
    out
}

fn crafts(st: &Store, book: &Book, pooled: &BTreeMap<i64, Pooled>) -> Vec<CraftChance> {
    let mut known: BTreeMap<i64, (&scarlet::lifetime::Recipe, Vec<String>)> = BTreeMap::new();
    for (name, life) in st.chars.iter().zip(&st.lifetimes) {
        for r in &life.recipes {
            known
                .entry(r.spell)
                .or_insert_with(|| (r, Vec::new()))
                .1
                .push(name.clone());
        }
    }
    let unit = |id: i64| {
        book.value_now(id)
            .map(|v| v.copper)
            .or_else(|| book.cost(id, utc_today()).now.map(|c| c.copper))
    };
    let mut out = Vec::new();
    for (spell, (r, known_by)) in known {
        if r.item == 0 || r.reagents.is_empty() || r.reagents.iter().any(|g| g.count <= 0) {
            continue;
        }
        let possible = r
            .reagents
            .iter()
            .map(|g| pooled.get(&g.item).map_or(0, |p| p.count) / g.count)
            .min()
            .unwrap_or(0);
        let cost = r.reagents.iter().try_fold(0i64, |sum, g| {
            unit(g.item).map(|c| sum.saturating_add(c.saturating_mul(g.count)))
        });
        let (Some(product), Some(cost)) = (unit(r.item), cost) else {
            continue;
        };
        let made = (r.min + r.max.max(r.min)) as f64 / 2.0;
        let made_worth = (product as f64 * if made > 0.0 { made } else { 1.0 }).round() as i64;
        let margin = made_worth.saturating_sub(cost);
        if possible <= 0 || margin <= 0 {
            continue;
        }
        out.push(CraftChance {
            spell,
            recipe: name_of(st, 's', spell),
            item: r.item,
            makes: name_of(st, 'i', r.item),
            known_by,
            crafts_possible: possible,
            margin_each: margin,
            total: margin.saturating_mul(possible),
            reagents: r
                .reagents
                .iter()
                .map(|g| CraftReagent {
                    item: g.item,
                    name: name_of(st, 'i', g.item),
                    count: g.count,
                    held: pooled.get(&g.item).map_or(0, |p| p.count),
                })
                .collect(),
        });
    }
    out.sort_by(|a, b| b.total.cmp(&a.total).then(a.spell.cmp(&b.spell)));
    out
}

fn surges(st: &Store, book: &Book, pooled: &BTreeMap<i64, Pooled>) -> Vec<Surge> {
    let then_day = utc_today() - chrono::Duration::days(SURGE_DAYS);
    let mut out: Vec<Surge> = pooled
        .iter()
        .filter_map(|(id, held)| {
            let priced = book.each(*id, then_day);
            let (then, now) = (priced.then?.value.copper, priced.now?.value.copper);
            let gain = now.saturating_sub(then).saturating_mul(held.count);
            (then > 0
                && now.saturating_mul(SURGE_OVER) >= then.saturating_mul(SURGE_RATIO)
                && gain >= SURGE_MIN)
                .then(|| Surge {
                    item: *id,
                    name: name_of(st, 'i', *id),
                    held: held.count,
                    places: held.places.iter().copied().collect(),
                    value_then: then,
                    value_now: now,
                    gain,
                })
        })
        .collect();
    out.sort_by(|a, b| b.gain.cmp(&a.gain).then(a.item.cmp(&b.item)));
    out
}

#[derive(Default)]
struct Shelf {
    read: i64,
    stacks: BTreeMap<i64, (i64, i64)>,
}

fn dead_stock(st: &Store, book: &Book, pick: &Pick, moments: &[Moment]) -> Vec<DeadStock> {
    let mut shelves: BTreeMap<(usize, String, u32), Shelf> = BTreeMap::new();
    for m in moments {
        let Step::Held(place, list) = &m.step else {
            continue;
        };
        if *place != 1 && *place != WARBAND {
            continue;
        }
        let key = if *place == WARBAND {
            (*place, pick.scope(m.ch).to_string(), 0)
        } else {
            (*place, String::new(), m.ch)
        };
        let shelf = shelves.entry(key).or_default();
        let stacks = list
            .iter()
            .map(|(id, n)| {
                let since = shelf
                    .stacks
                    .get(id)
                    .filter(|(held, _)| held == n)
                    .map_or(m.ms, |(_, since)| *since);
                (*id, (*n, since))
            })
            .collect();
        shelf.stacks = stacks;
        shelf.read = m.ms;
    }
    let mut out = Vec::new();
    for ((place, scope, ch), shelf) in shelves {
        for (id, (held, since)) in shelf.stacks {
            if shelf.read.saturating_sub(since) < DEAD_DAYS * DAY_MS {
                continue;
            }
            out.push(DeadStock {
                item: id,
                name: name_of(st, 'i', id),
                held,
                place: PLACE_NAMES[place],
                owner: if place == WARBAND {
                    scope.trim_start_matches('~').to_string()
                } else {
                    st.chars.get(ch as usize).cloned().unwrap_or_default()
                },
                since,
                value: book
                    .value_now(id)
                    .map_or(0, |v| v.copper)
                    .saturating_mul(held),
            });
        }
    }
    out.sort_by(|a, b| b.value.cmp(&a.value).then(a.item.cmp(&b.item)));
    out
}

fn banks(st: &Store, base: &Base) -> Banks {
    let book = Book::new(st.local_prices());
    let pooled = pool(base.ended(st));
    Banks {
        crafts: crafts(st, &book, &pooled),
        surges: surges(st, &book, &pooled),
        dead: dead_stock(st, &book, &base.pick, base.moments(st)),
        held_days: book.recorded_from().is_some(),
        stacks: pooled.len(),
    }
}

#[tauri::command(async)]
pub fn treasury_banks(app: AppHandle, ch: Option<String>) -> Banks {
    with_store(&app, |st| banks(st, &base_of(&app, st, ch.as_deref())))
}
