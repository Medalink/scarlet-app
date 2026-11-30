//! What a card of the sessions list draws beyond its lite recap: the route of the main character, who played and at
//! what rate, and the players grouped with them.

use crate::recap::{CardScan, Rate, card_scan, lite_spans, mates_of, rate_of};
use crate::session_groups::Group;
use crate::store::Store;
use scarlet::recap::{CardMap, Mates, merge_mates};
use serde::Serialize;
use std::collections::HashSet;

/// One character of the group with what it did in it.
#[derive(Serialize)]
pub struct CastMember {
    name: String,
    class: String,
    level: [u32; 2],
    played: i64,
    rate: Option<Rate>,
}

#[derive(Serialize)]
pub struct CardExtras {
    from: i64,
    to: i64,
    map: Option<CardMap>,
    cast: Vec<CastMember>,
    mates: Mates,
    gold: Vec<i64>,
}

/// The extras of `group`, answering the card asked for with `from` and `to`. The characters come main first, and the
/// money that came in per bucket only when the main character is told by gold.
pub fn extras_of(
    st: &Store,
    group: &Group,
    from: i64,
    to: i64,
    sheets: &HashSet<u32>,
) -> CardExtras {
    let chars = group.chars();
    let cast: Vec<CastMember> = chars
        .iter()
        .filter_map(|&ch| {
            let spans = group.spans_of(ch);
            let recap = lite_spans(st, ch, &spans)?;
            Some(CastMember {
                name: st.chars.get(ch as usize).cloned().unwrap_or_default(),
                class: recap.class,
                level: recap.level,
                played: recap.played,
                rate: rate_of(st, ch, &spans),
            })
        })
        .collect();
    let scan = chars
        .first()
        .map(|&main| card_scan(st, main, &group.spans_of(main), |map| sheets.contains(&map)));
    let (map, gold) = match scan {
        Some(CardScan { map, gold }) => (map, gold),
        None => (None, Vec::new()),
    };
    let by_gold = matches!(
        cast.first().and_then(|m| m.rate.as_ref()),
        Some(Rate::Gold { .. })
    );
    let mates = merge_mates(
        chars
            .iter()
            .map(|&ch| mates_of(st, ch, &group.spans_of(ch))),
        &st.own_names(),
    );
    CardExtras {
        from,
        to,
        map,
        cast,
        mates,
        gold: if by_gold { gold } else { Vec::new() },
    }
}
