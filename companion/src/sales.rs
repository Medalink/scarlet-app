//! Where a character's haul went: what each item sold for later, tied back to the session it was looted, gathered or
//! crafted in. Everything is rebuilt in full from the character's lines and its imported history on every call.
//!
//! Each item has a first-in first-out queue of lots (units with the time and kind of their origin) for what the
//! character owns, bank included, and one for what stands in the auction house. Posting moves units to the second
//! queue, a returned auction moves them back, and a sale takes units from the posted queue first and then from the
//! owned one, crediting each unit's share of the net to its origin. Sale records are the `AV` seller invoices and the
//! imported `YS` auction sales, a vendor sale is an `I` line with where `v`, and an `AU s` notice only pairs with the
//! invoice or import that holds its money: an invoice read up to `MAIL_KEPT_MS` after the notice, or an import by the
//! rule of `import::same_auction`.

use crate::archive::Event;
use crate::import::same_auction;
use serde::Serialize;
use std::collections::{HashMap, VecDeque};
use std::path::Path;

const MAIL_KEPT_MS: i64 = 30 * 86_400_000;
const CLOCK_SLACK_MS: i64 = 60_000;

fn pays_notice(
    same_item: bool,
    count: i64,
    notice_count: i64,
    invoice_ms: i64,
    notice_ms: i64,
) -> bool {
    same_item
        && count == notice_count
        && (-CLOCK_SLACK_MS..=MAIL_KEPT_MS).contains(&(invoice_ms - notice_ms))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Via {
    Auction,
    Vendor,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Origin {
    Looted,
    Crafted,
    Bought,
    Unknown,
}

impl Origin {
    fn attributed(self) -> bool {
        matches!(self, Origin::Looted | Origin::Crafted)
    }
}

#[derive(Clone, Copy)]
struct Lot {
    count: i64,
    ms: i64,
    origin: Origin,
}

/// What one sold unit's share of a sale paid to the session it came from.
#[derive(Clone, Copy, Debug)]
pub struct Credit {
    pub origin_ms: i64,
    pub sale_ms: i64,
    pub via: Via,
    pub copper: i64,
    /// The item sold, 0 when the sale named none.
    pub item: i64,
    pub units: i64,
}

/// Units of one item, received at `ms`, that the character still owns or has posted.
#[derive(Clone, Copy, Debug)]
pub struct HeldLot {
    pub ms: i64,
    pub item: i64,
    pub units: i64,
}

/// What a session's haul sold for after the session, and how much of it is still unsold.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Sold {
    pub auction: i64,
    pub vendor: i64,
    pub held: i64,
}

impl Sold {
    pub fn is_empty(&self) -> bool {
        *self == Sold::default()
    }
}

#[derive(Default, Debug)]
pub struct Sales {
    credits: Vec<Credit>,
    held: Vec<(i64, i64)>,
    held_lots: Vec<HeldLot>,
    /// Copper of every sale the character made, auctions and vendors.
    pub total: i64,
    /// The part of `total` whose units were looted, gathered or crafted in a known session.
    pub attributed: i64,
    /// The part of `total` whose units came from elsewhere or from before the recording.
    pub unattributed: i64,
    pub auction_sales: usize,
    pub vendor_sales: usize,
    /// `AU s` notices that matched no invoice or import, so no money is known for them.
    pub unpaid_notices: usize,
}

struct Pending {
    ms: i64,
    replay: i64,
    ids: Vec<i64>,
    name: String,
    count: i64,
    net: i64,
    paired: bool,
}

struct Sale {
    at: i64,
    ids: Vec<i64>,
    count: i64,
    net: i64,
    via: Via,
}

enum Step<'a> {
    Item {
        id: i64,
        delta: i64,
        place: &'a str,
        price: i64,
    },
    Returned {
        id: i64,
        count: i64,
    },
    Bought {
        id: i64,
        count: i64,
    },
    Sold(Sale),
}

impl Step<'_> {
    fn rank(&self) -> u8 {
        match self {
            Step::Returned { .. } | Step::Bought { .. } => 0,
            Step::Item { .. } => 1,
            Step::Sold(_) => 2,
        }
    }
}

fn field(f: &[String], i: usize) -> &str {
    f.get(i).map_or("", |s| s.trim())
}

fn number(f: &[String], i: usize) -> Option<i64> {
    field(f, i).parse().ok()
}

fn take(queue: &mut VecDeque<Lot>, mut need: i64, out: &mut Vec<Lot>) -> i64 {
    while need > 0 {
        let Some(front) = queue.front_mut() else {
            break;
        };
        let n = front.count.min(need);
        out.push(Lot { count: n, ..*front });
        front.count -= n;
        need -= n;
        if front.count == 0 {
            queue.pop_front();
        }
    }
    need
}

fn units(queue: Option<&VecDeque<Lot>>) -> i64 {
    queue.map_or(0, |q| q.iter().map(|l| l.count).sum())
}

#[derive(Default)]
struct Walk {
    owned: HashMap<i64, VecDeque<Lot>>,
    posted: HashMap<i64, VecDeque<Lot>>,
    returned: HashMap<i64, i64>,
    bought: HashMap<i64, i64>,
    out: Sales,
}

impl Walk {
    fn add(&mut self, id: i64, lot: Lot) {
        self.owned.entry(id).or_default().push_back(lot);
    }

    fn receive(&mut self, id: i64, n: i64, ms: i64, place: &str) {
        let (origin, back) = match place {
            "b" => return,
            "l" => (Origin::Looted, 0),
            "c" => (Origin::Crafted, 0),
            "v" => (Origin::Bought, 0),
            "m" | "a" => {
                let pending = self.returned.get(&id).copied().unwrap_or(0);
                let back = n.min(pending).min(units(self.posted.get(&id)));
                let bought = self.bought.entry(id).or_insert(0);
                let origin = if *bought > 0 {
                    *bought -= (n - back).min(*bought);
                    Origin::Bought
                } else {
                    Origin::Unknown
                };
                (origin, back)
            }
            _ => (Origin::Unknown, 0),
        };
        if back > 0 {
            let mut lots = Vec::new();
            if let Some(q) = self.posted.get_mut(&id) {
                take(q, back, &mut lots);
            }
            for lot in lots {
                self.add(id, lot);
            }
            if let Some(p) = self.returned.get_mut(&id) {
                *p -= back;
            }
        }
        if n > back {
            self.add(
                id,
                Lot {
                    count: n - back,
                    ms,
                    origin,
                },
            );
        }
    }

    fn lose(&mut self, id: i64, n: i64, place: &str, price: i64, ms: i64) {
        match place {
            "b" => {}
            "a" => {
                let mut lots = Vec::new();
                let short = self.owned.get_mut(&id).map_or(n, |q| take(q, n, &mut lots));
                if short > 0 {
                    lots.push(Lot {
                        count: short,
                        ms,
                        origin: Origin::Unknown,
                    });
                }
                self.posted.entry(id).or_default().extend(lots);
            }
            "v" => self.sell(Sale {
                at: ms,
                ids: vec![id],
                count: n,
                net: price * n,
                via: Via::Vendor,
            }),
            _ => {
                if let Some(q) = self.owned.get_mut(&id) {
                    take(q, n, &mut Vec::new());
                }
            }
        }
    }

    fn sell(&mut self, sale: Sale) {
        let id = sale
            .ids
            .iter()
            .copied()
            .find(|i| units(self.posted.get(i)) > 0)
            .or_else(|| {
                sale.ids
                    .iter()
                    .copied()
                    .find(|i| units(self.owned.get(i)) > 0)
            })
            .or_else(|| sale.ids.first().copied());
        let count = sale.count.max(1);
        let mut parts = Vec::new();
        let mut need = count;
        if let Some(id) = id {
            if sale.via == Via::Auction
                && let Some(q) = self.posted.get_mut(&id)
            {
                need = take(q, need, &mut parts);
            }
            if need > 0
                && let Some(q) = self.owned.get_mut(&id)
            {
                need = take(q, need, &mut parts);
            }
        }
        if need > 0 {
            parts.push(Lot {
                count: need,
                ms: 0,
                origin: Origin::Unknown,
            });
        }
        match sale.via {
            Via::Auction => self.out.auction_sales += 1,
            Via::Vendor => self.out.vendor_sales += 1,
        }
        self.out.total += sale.net;
        let (mut cum, mut paid) = (0, 0);
        for part in parts {
            cum += part.count;
            let upto = sale.net * cum / count;
            let share = upto - paid;
            paid = upto;
            if part.origin.attributed() {
                self.out.attributed += share;
                self.out.credits.push(Credit {
                    origin_ms: part.ms,
                    sale_ms: sale.at,
                    via: sale.via,
                    copper: share,
                    item: id.unwrap_or(0),
                    units: part.count,
                });
            } else {
                self.out.unattributed += share;
            }
        }
    }

    fn step(&mut self, ms: i64, step: Step) {
        match step {
            Step::Item {
                id, delta, place, ..
            } if delta > 0 => self.receive(id, delta, ms, place),
            Step::Item {
                id,
                delta,
                place,
                price,
            } => self.lose(id, -delta, place, price, ms),
            Step::Returned { id, count } => {
                let cap = units(self.posted.get(&id));
                let held = self.returned.entry(id).or_insert(0);
                *held = (*held + count).min(cap);
            }
            Step::Bought { id, count } => *self.bought.entry(id).or_insert(0) += count,
            Step::Sold(sale) => self.sell(sale),
        }
    }
}

impl Sales {
    /// The model of one character from its lines in any order: its own events and the imported history.
    pub fn build<'a>(events: impl IntoIterator<Item = (i64, &'a str, &'a [String])>) -> Sales {
        let events: Vec<(i64, &str, &[String])> = events.into_iter().collect();
        let mut names: HashMap<i64, &str> = HashMap::new();
        let mut by_name: HashMap<&str, Vec<i64>> = HashMap::new();
        for (_, code, f) in &events {
            if *code == "IN"
                && let Some(id) = number(f, 0)
                && names.insert(id, field(f, 1)).is_none()
            {
                by_name.entry(field(f, 1)).or_default().push(id);
            }
        }
        let name_of = |id: i64| names.get(&id).copied().unwrap_or("");

        let mut invoices: Vec<Pending> = Vec::new();
        let mut imported: Vec<Pending> = Vec::new();
        let mut notices: Vec<(i64, i64, i64)> = Vec::new();
        let mut steps: Vec<(i64, Step)> = Vec::new();
        let mut sold_notices: Vec<(i64, i64, i64)> = Vec::new();
        let mut returned_imports: Vec<(i64, i64, i64)> = Vec::new();
        for (ms, code, f) in &events {
            let ms = *ms;
            match *code {
                "AV" if field(f, 0) == "seller" => {
                    let name = field(f, 1);
                    invoices.push(Pending {
                        ms,
                        replay: ms,
                        ids: by_name.get(name).cloned().unwrap_or_default(),
                        name: name.to_string(),
                        count: number(f, 2).unwrap_or(0),
                        net: number(f, 3).unwrap_or(0) - number(f, 6).unwrap_or(0),
                        paired: false,
                    });
                }
                "YS" => {
                    let (Some(id), Some(count), Some(copper)) =
                        (number(f, 2), number(f, 3), number(f, 4))
                    else {
                        continue;
                    };
                    match field(f, 1) {
                        "auction" => imported.push(Pending {
                            ms,
                            replay: ms,
                            ids: vec![id],
                            name: name_of(id).to_string(),
                            count,
                            net: copper,
                            paired: false,
                        }),
                        "vendor" => steps.push((
                            ms,
                            Step::Sold(Sale {
                                at: ms,
                                ids: vec![id],
                                count,
                                net: copper,
                                via: Via::Vendor,
                            }),
                        )),
                        _ => {}
                    }
                }
                "AU" => {
                    let kind = field(f, 0);
                    let (Some(id), Some(count)) = (number(f, 2), number(f, 3)) else {
                        continue;
                    };
                    match kind {
                        "s" => sold_notices.push((ms, id, count)),
                        "e" | "x" => notices.push((ms, id, count)),
                        "y" => steps.push((ms, Step::Bought { id, count })),
                        _ => {}
                    }
                }
                "YU" => {
                    if let (Some(id), Some(count)) = (number(f, 2), number(f, 3)) {
                        returned_imports.push((ms, id, count));
                    }
                }
                "I" => {
                    if let (Some(id), Some(delta)) = (number(f, 0), number(f, 1))
                        && delta != 0
                    {
                        steps.push((
                            ms,
                            Step::Item {
                                id,
                                delta,
                                place: field(f, 2),
                                price: number(f, 4).unwrap_or(0),
                            },
                        ));
                    }
                }
                _ => {}
            }
        }

        let mut out = Sales::default();
        sold_notices.sort_unstable();
        for (ms, id, count) in sold_notices {
            let name = name_of(id);
            let mut hit = None;
            for (mailed, list) in [(true, &mut invoices), (false, &mut imported)] {
                hit = list
                    .iter_mut()
                    .filter(|p| {
                        let same = p.name == name;
                        !p.paired
                            && !name.is_empty()
                            && if mailed {
                                pays_notice(same, p.count, count, p.ms, ms)
                            } else {
                                same_auction(same, p.count, count, None, p.ms, ms)
                            }
                    })
                    .min_by_key(|p| (p.ms - ms).abs());
                if hit.is_some() {
                    break;
                }
            }
            match hit {
                Some(p) => {
                    p.paired = true;
                    p.ids = vec![id];
                    p.replay = ms;
                }
                None => {
                    out.unpaid_notices += 1;
                    steps.push((
                        ms,
                        Step::Sold(Sale {
                            at: ms,
                            ids: vec![id],
                            count,
                            net: 0,
                            via: Via::Auction,
                        }),
                    ));
                }
            }
        }
        for p in invoices.into_iter().chain(imported) {
            steps.push((
                p.replay,
                Step::Sold(Sale {
                    at: p.ms,
                    ids: p.ids,
                    count: p.count,
                    net: p.net,
                    via: Via::Auction,
                }),
            ));
        }
        let mut seen: Vec<bool> = vec![false; notices.len()];
        for (ms, id, count) in &notices {
            steps.push((
                *ms,
                Step::Returned {
                    id: *id,
                    count: *count,
                },
            ));
        }
        for (ms, id, count) in returned_imports {
            let twin = notices
                .iter()
                .enumerate()
                .find(|(i, n)| !seen[*i] && same_auction(n.1 == id, n.2, count, None, n.0, ms));
            match twin {
                Some((i, _)) => seen[i] = true,
                None => steps.push((ms, Step::Returned { id, count })),
            }
        }

        steps.sort_by_key(|(ms, step)| (*ms, step.rank()));
        let mut walk = Walk {
            out,
            ..Walk::default()
        };
        for (ms, step) in steps {
            walk.step(ms, step);
        }
        let mut sales = walk.out;
        for (item, queue) in walk.owned.iter().chain(walk.posted.iter()) {
            for lot in queue {
                if lot.origin.attributed() {
                    sales.held.push((lot.ms, lot.count));
                    sales.held_lots.push(HeldLot {
                        ms: lot.ms,
                        item: *item,
                        units: lot.count,
                    });
                }
            }
        }
        sales.credits.sort_by_key(|c| (c.origin_ms, c.sale_ms));
        sales.held.sort_unstable();
        sales.held_lots.sort_by_key(|h| (h.ms, h.item));
        sales
    }

    /// Whether the figures add up: every copper of every sale is either credited to a session or unattributed.
    pub fn check(&self) -> Result<(), String> {
        let credited: i64 = self.credits.iter().map(|c| c.copper).sum();
        if credited == self.attributed && self.attributed + self.unattributed == self.total {
            Ok(())
        } else {
            Err(format!(
                "credited {credited}, attributed {}, unattributed {}, total {}",
                self.attributed, self.unattributed, self.total
            ))
        }
    }

    /// What the haul of the sessions in `spans` (ms, sorted and not overlapping) sold for after them, and what is
    /// unsold. A sale made inside the spans is left out: the money is in that session's own earnings.
    pub fn sold_in(&self, spans: &[(i64, i64)]) -> Sold {
        let mut sold = Sold::default();
        let inside = |ms: i64| spans.iter().any(|(a, b)| *a <= ms && ms <= *b);
        for (from, to) in spans {
            let start = self.credits.partition_point(|c| c.origin_ms < *from);
            for c in self.credits[start..]
                .iter()
                .take_while(|c| c.origin_ms <= *to)
            {
                if inside(c.sale_ms) {
                    continue;
                }
                match c.via {
                    Via::Auction => sold.auction += c.copper,
                    Via::Vendor => sold.vendor += c.copper,
                }
            }
            let start = self.held.partition_point(|h| h.0 < *from);
            sold.held += self.held[start..]
                .iter()
                .take_while(|h| h.0 <= *to)
                .map(|h| h.1)
                .sum::<i64>();
        }
        sold
    }

    /// Every credit, oldest origin first.
    pub fn credits(&self) -> &[Credit] {
        &self.credits
    }

    /// Every unsold lot of a looted or crafted item, oldest first.
    pub fn held_lots(&self) -> &[HeldLot] {
        &self.held_lots
    }
}

/// The imported history of one character (`imports/payloads/import.scl`), empty when it has none.
pub fn import_events(char_dir: &Path) -> Vec<Event> {
    crate::archive::read_payload(
        &char_dir
            .join(crate::importarchive::DIR)
            .join("payloads")
            .join("import.scl"),
    )
    .map(|p| p.events)
    .unwrap_or_default()
}

/// The model of a character from its lines and the imported history kept in its folder.
pub fn for_events(events: &[Event], char_dir: &Path) -> Sales {
    let imports = import_events(char_dir);
    Sales::build(
        events
            .iter()
            .chain(imports.iter())
            .map(|e| (e.ms, e.code.as_str(), e.fields.as_slice())),
    )
}

fn money(copper: i64) -> String {
    let sign = if copper < 0 { "-" } else { "" };
    let c = copper.abs();
    format!(
        "{sign}{}g {:02}s {:02}c",
        c / 10_000,
        c / 100 % 100,
        c % 100
    )
}

/// Prints each character's sales conservation and the sessions whose haul sold for most later. False when any
/// character's figures do not add up.
pub fn report(out: &Path) -> Result<bool, Box<dyn std::error::Error>> {
    let mut ok = true;
    for name in crate::export::roster(out) {
        let dir = out.join(&name);
        let events = crate::export::load_events(&dir, &name)?;
        let sales = for_events(&events, &dir);
        let log = crate::recap::Log::new(events.iter().map(|e| crate::recap::Rec {
            ms: e.ms,
            code: e.code.as_str(),
            fields: e.fields.as_slice(),
        }));
        out!("{name}");
        out!(
            "  sales        {} auction, {} vendor, {} auction notices without money",
            sales.auction_sales,
            sales.vendor_sales,
            sales.unpaid_notices
        );
        out!("  total        {}", money(sales.total));
        out!("  attributed   {}", money(sales.attributed));
        out!("  unattributed {}", money(sales.unattributed));
        match sales.check() {
            Ok(()) => out!("  conservation exact"),
            Err(e) => {
                ok = false;
                out!("  conservation BROKEN: {e}");
            }
        }
        let mut rows: Vec<((i64, i64), Sold)> = log
            .sessions()
            .into_iter()
            .map(|s| (s, sales.sold_in(&[s])))
            .filter(|(_, s)| !s.is_empty())
            .collect();
        let same: i64 =
            sales.attributed - rows.iter().map(|(_, s)| s.auction + s.vendor).sum::<i64>();
        out!("  sold in the session it came from {}", money(same));
        rows.sort_by_key(|(_, s)| std::cmp::Reverse(s.auction + s.vendor));
        for ((from, _), s) in rows.iter().take(5) {
            let when = chrono::DateTime::from_timestamp_millis(*from)
                .map_or_else(String::new, |t| t.format("%Y-%m-%d %H:%M").to_string());
            out!(
                "  session {when} UTC  sold later {} (auction {}, vendor {}), {} unsold",
                money(s.auction + s.vendor),
                money(s.auction),
                money(s.vendor),
                s.held
            );
        }
    }
    Ok(ok)
}
