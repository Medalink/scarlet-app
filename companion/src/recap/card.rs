//! What a card of the sessions list draws beyond its lite recap: the main character's route on the survey sheet, the
//! copper that came in, and the players who were in the group.

use super::{
    CARD_POINTS, Facts, Serialize, Sheet, dominant_map, field, lines_of, per_bucket, scan,
    sheet_of, union_spans,
};
use std::collections::HashMap;

const MATES_SHOWN: usize = 5;

/// The route of a card: the survey sheet of `Route`, thinned to `CARD_POINTS`, with where each level-up fell along it.
#[derive(Serialize)]
pub struct CardMap {
    #[serde(flatten)]
    sheet: Sheet,
    /// Each level-up as a fraction 0 to 1 of the stretch from the first span's start to the last span's end.
    levels: Vec<f64>,
}

/// The parts of a card that need the character's positions and money over time.
pub struct CardScan {
    pub map: Option<CardMap>,
    /// The copper that came in in each bucket of `Buckets`, never negative.
    pub gold: Vec<i64>,
}

/// The route and the money that came in per bucket of one character over `spans` (ms). With no route, the map is the
/// whole sheet of the map with a sheet (`has_sheet`) the character spent the most time on, with no points.
pub fn card_scan(f: &Facts, spans: &[(i64, i64)], has_sheet: impl Fn(u32) -> bool) -> CardScan {
    let spans = union_spans(spans);
    let (Some(start), Some(end)) = (spans.first().map(|s| s.0), spans.iter().map(|s| s.1).max())
    else {
        return CardScan {
            map: None,
            gold: Vec::new(),
        };
    };
    let (s, done) = scan(f, &spans, true);
    let lines = lines_of(&s.legs);
    let long = ((end / 1000) - (start / 1000)).max(1) as f64;
    let route = dominant_map(&lines).and_then(|map| sheet_of(&lines, map, CARD_POINTS));
    let map = match route {
        Some(sheet) => Some(CardMap {
            sheet,
            levels: s
                .levels
                .iter()
                .map(|l| (l.at as f64 / long).min(1.0))
                .collect(),
        }),
        None => done
            .maps
            .iter()
            .filter(|(map, _)| has_sheet(**map))
            .max_by_key(|(map, ms)| (**ms, std::cmp::Reverse(**map)))
            .map(|(map, _)| CardMap {
                sheet: Sheet::blank(*map),
                levels: Vec::new(),
            }),
    };
    CardScan {
        map,
        gold: per_bucket(&s, &s.earned_at, end),
    }
}

/// A player who was in the group.
#[derive(Clone, Serialize)]
pub struct Mate {
    pub name: String,
    pub class: Option<String>,
    pub friend: bool,
    pub guild: bool,
    pub secs: i64,
}

/// The players of a card: the first few and how many more there were.
#[derive(Serialize)]
pub struct Mates {
    pub top: Vec<Mate>,
    pub more: usize,
}

#[derive(Default)]
struct Look {
    class: Option<String>,
    friend: bool,
    guild: bool,
}

struct Roll<'a> {
    spans: &'a [(i64, i64)],
    open: HashMap<String, i64>,
    ms: HashMap<String, i64>,
}

impl Roll<'_> {
    fn close(&mut self, name: &str, at: i64) {
        let Some(since) = self.open.remove(name) else {
            return;
        };
        let inside: i64 = self
            .spans
            .iter()
            .map(|(a, b)| (at.min(*b) - since.max(*a)).max(0))
            .sum();
        *self.ms.entry(name.to_string()).or_default() += inside;
    }

    fn close_all(&mut self, at: i64) {
        let names: Vec<String> = self.open.keys().cloned().collect();
        for name in names {
            self.close(&name, at);
        }
    }
}

/// The players grouped with the character during `spans` (ms) and the seconds each was grouped inside them. A player
/// already in the group when a span starts counts from the span's start, one still there at the end to its end, and
/// going solo ends everyone's time. A session that stopped without its end line counts to its last line. Only `GM` puts a player in the group; `GL m` lines, also those before the spans,
/// give the class, friend and guild flags.
pub fn mates(f: &Facts, spans: &[(i64, i64)]) -> Vec<Mate> {
    let spans = union_spans(spans);
    let (Some(first), Some(last)) = (spans.first().map(|s| s.0), spans.iter().map(|s| s.1).max())
    else {
        return Vec::new();
    };
    let from = f
        .sessions
        .iter()
        .filter(|s| s.0 < first && first <= s.1)
        .map(|s| s.0)
        .max()
        .unwrap_or(first);
    let mut roll = Roll {
        spans: &spans,
        open: HashMap::new(),
        ms: HashMap::new(),
    };
    let mut looks: HashMap<String, Look> = HashMap::new();
    let mut last_seen = from;
    for r in f.events.between(from, last) {
        let name = field(r.fields, 1);
        match (r.code, field(r.fields, 0)) {
            ("S", _) => roll.close_all(last_seen),
            ("ES", _) | ("GP", "0") => roll.close_all(r.ms),
            ("GM", "1") if !name.is_empty() && name != f.character => {
                roll.open.entry(name.to_string()).or_insert(r.ms);
            }
            ("GM", "0") => roll.close(name, r.ms),
            ("GL", "m") if !name.is_empty() => {
                let look = looks.entry(name.to_string()).or_default();
                let class = field(r.fields, 9);
                if !class.is_empty() {
                    look.class = Some(class.to_string());
                }
                look.guild |= field(r.fields, 6) == "1";
                look.friend |= field(r.fields, 7) == "1";
            }
            _ => {}
        }
        last_seen = r.ms;
    }
    roll.close_all(last);
    roll.ms
        .into_iter()
        .filter(|(_, ms)| *ms >= 1000)
        .map(|(name, ms)| {
            let look = looks.remove(&name).unwrap_or_default();
            Mate {
                name,
                class: look.class,
                friend: look.friend,
                guild: look.guild,
                secs: ms / 1000,
            }
        })
        .collect()
}

/// The players of several characters' groups as one list: the same name adds its seconds, keeps a flag any had and a
/// class when any has one. The characters in `own` are left out. Friends and guild mates come first, then the most
/// seconds, then the name.
pub fn merge_mates(parts: impl IntoIterator<Item = Vec<Mate>>, own: &[String]) -> Mates {
    let mut by_name: HashMap<String, Mate> = HashMap::new();
    for m in parts
        .into_iter()
        .flatten()
        .filter(|m| !own.contains(&m.name))
    {
        match by_name.get_mut(&m.name) {
            Some(have) => {
                have.secs += m.secs;
                have.friend |= m.friend;
                have.guild |= m.guild;
                if have.class.is_none() {
                    have.class = m.class;
                }
            }
            None => {
                by_name.insert(m.name.clone(), m);
            }
        }
    }
    let mut all: Vec<Mate> = by_name.into_values().collect();
    all.sort_by(|a, b| {
        (b.friend || b.guild)
            .cmp(&(a.friend || a.guild))
            .then(b.secs.cmp(&a.secs))
            .then_with(|| a.name.cmp(&b.name))
    });
    let more = all.len().saturating_sub(MATES_SHOWN);
    all.truncate(MATES_SHOWN);
    Mates { top: all, more }
}
