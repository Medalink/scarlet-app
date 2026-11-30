//! The sales model of a character, built by `scarlet_part::sales`, from its lines and the imported history kept in
//! its folder, and the `scarlet sales` report.

use crate::archive::Event;
use scarlet_part::sales::{Sales, Sold};
use std::path::Path;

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
