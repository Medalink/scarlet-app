//! The session recap over the app's store. The builder is the companion's (`scarlet::recap`), so the app and
//! `Recaps.lua` give the same numbers; this reads the store's events for it.

use crate::session_groups::{SessionMode, groups};
use crate::store::{Row, Store};
pub use scarlet::goals::Rate;
use scarlet::goals::{Goals, Pace, Row as Run};
use scarlet::joins::Joins;
use scarlet::recap::Tally;
pub use scarlet::recap::{CardScan, Mate};
use scarlet::recap::{Events, Facts, Rec};
pub use scarlet::recap::{SessionRecap, Title};
use std::iter::Peekable;
use std::sync::Arc;

struct Source<'a> {
    st: &'a Store,
    ch: u32,
    paths: bool,
}

type Recs<'a> = Box<dyn Iterator<Item = Rec<'a>> + 'a>;

fn recs_of(rows: &[Row], ch: u32, from: i64, to: i64) -> Recs<'_> {
    let start = rows.partition_point(|r| r.ms < from);
    Box::new(
        rows[start..]
            .iter()
            .take_while(move |r| r.ms <= to)
            .filter(move |r| r.ch == ch)
            .map(|r| Rec {
                ms: r.ms,
                code: r.code.as_str(),
                fields: r.fields.as_slice(),
            }),
    )
}

struct Interleave<'a> {
    events: Peekable<Recs<'a>>,
    paths: Peekable<Recs<'a>>,
}

impl<'a> Iterator for Interleave<'a> {
    type Item = Rec<'a>;

    fn next(&mut self) -> Option<Rec<'a>> {
        match (self.events.peek(), self.paths.peek()) {
            (Some(e), Some(p)) if p.ms < e.ms => self.paths.next(),
            (None, Some(_)) => self.paths.next(),
            _ => self.events.next(),
        }
    }
}

impl Events for Source<'_> {
    fn between(&self, from: i64, to: i64) -> Recs<'_> {
        let events = recs_of(&self.st.events, self.ch, from, to);
        if !self.paths {
            return events;
        }
        Box::new(Interleave {
            events: events.peekable(),
            paths: recs_of(&self.st.paths, self.ch, from, to).peekable(),
        })
    }
}

fn with_facts<T>(st: &Store, ch: u32, paths: bool, f: impl FnOnce(&Facts) -> T) -> T {
    let sessions: Vec<(i64, i64)> = st
        .sessions
        .iter()
        .filter(|s| s.ch == ch)
        .map(|s| (s.start, s.end))
        .collect();
    let character = st.chars.get(ch as usize).map_or("", String::as_str);
    let source = Source { st, ch, paths };
    let sales = st.sales(ch);
    f(&Facts {
        character,
        events: &source,
        names: &st.names,
        sessions: &sessions,
        sales: Some(&sales),
    })
}

/// The recap of character `ch` over `spans` (ms), merged into one; the time played counts an overlap once.
pub fn build_spans(st: &Store, ch: u32, spans: &[(i64, i64)]) -> Option<SessionRecap> {
    let mut recap = with_facts(st, ch, true, |f| scarlet::recap::build(f, spans))?;
    scarlet::featscore::fill(&mut recap, &tallies(st, ch));
    Some(recap)
}

/// The recap a card of the sessions list draws, of character `ch` over `spans` (ms).
pub fn lite_spans(st: &Store, ch: u32, spans: &[(i64, i64)]) -> Option<SessionRecap> {
    with_facts(st, ch, false, |f| scarlet::recap::lite(f, spans))
}

/// The route and the money that came in per bucket that a card of the sessions list draws, of character `ch` over
/// `spans` (ms). `has_sheet` tells which maps the app has a sheet for.
pub fn card_scan(
    st: &Store,
    ch: u32,
    spans: &[(i64, i64)],
    has_sheet: impl Fn(u32) -> bool,
) -> CardScan {
    with_facts(st, ch, true, |f| {
        scarlet::recap::card_scan(f, spans, has_sheet)
    })
}

/// The players grouped with character `ch` over `spans` (ms).
pub fn mates_of(st: &Store, ch: u32, spans: &[(i64, i64)]) -> Vec<Mate> {
    with_facts(st, ch, false, |f| scarlet::recap::mates(f, spans))
}

/// The one rate the sessions list tells character `ch`'s run over `spans` (ms) by: the `xp_h` or `gold_h` pace of the
/// session page.
pub fn rate_of(st: &Store, ch: u32, spans: &[(i64, i64)]) -> Option<Rate> {
    let run = with_facts(st, ch, false, |f| Run::of(f, spans))?;
    goals(st, ch).rate(&run)
}

pub fn title_of(st: &Store, ch: u32, span: (i64, i64)) -> Title {
    with_facts(st, ch, false, |f| scarlet::recap::title_of(f, span))
}

/// The WoW runs of character `ch` with their rates and records, and its caps. Whatever mode the sessions list is in,
/// the runs are the groups of `SessionMode::Auto`, so a record never moves when the mode changes.
pub fn goals(st: &Store, ch: u32) -> Arc<Goals> {
    if let Some(done) = st.goals().get(&ch) {
        return done.clone();
    }
    let runs: Vec<Vec<(i64, i64)>> = groups(st, SessionMode::Auto, &[], Some(ch), 0)
        .iter()
        .map(|g| g.spans_of(ch))
        .collect();
    let made = Arc::new(with_facts(st, ch, false, |f| Goals::build(f, &runs)));
    st.goals().insert(ch, made.clone());
    made
}

/// How the character did over `spans` (ms) on each rate it has, against its WoW runs. Only when `spans` are exactly one
/// of those runs can it be a best; any other stretch is shown against the runs without the mark.
pub fn paces(st: &Store, ch: u32, spans: &[(i64, i64)]) -> Vec<Pace> {
    let goals = goals(st, ch);
    let own = with_facts(st, ch, false, |f| Run::of(f, spans));
    let Some(own) = own else { return Vec::new() };
    match goals.row_of(&own) {
        Some(run) => goals.paces(run, true),
        None => goals.paces(&own, false),
    }
}

/// The sessions of one character as tallies, for counting its feats.
pub fn tallies(st: &Store, ch: u32) -> Arc<[Tally]> {
    if let Some(done) = st.tallies().get(&ch) {
        return done.clone();
    }
    let mut tallies = with_facts(st, ch, false, scarlet::recap::tallies);
    let mut joins = Joins::default();
    for dir in st.dirs.get(ch as usize).into_iter().flatten() {
        joins.extend(Joins::read(dir));
    }
    joins.apply(&mut tallies);
    let made: Arc<[Tally]> = Arc::from(tallies);
    st.tallies().insert(ch, made.clone());
    made
}
