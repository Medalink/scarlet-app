//! What an item is worth on a UTC day, from the day values held. The value of an item on day D is the held value of D,
//! else the newest held value of the seven days before it. Before the item's first priced day it is the value of that
//! first day, the first price on record. An item no market ever priced is worth its vendor value every day. D today or
//! later is today's value, which nothing here keeps. An item the website was never asked about has no value on a past
//! day.

use super::basis::Both;
use super::days::{self, Days, label};
use super::{
    Cost, Local, Site, Source, Value, ask_of, cheapest, utc_today, value_of, vendor_value,
};
use chrono::{Days as Span, NaiveDate};
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::Arc;

const LOOKBACK_DAYS: u64 = 7;

/// A value on a day, and whether it is the first price on record standing in for a day before it.
#[derive(Clone, Copy, Debug)]
pub struct Found {
    pub value: Value,
    pub first_record: bool,
}

/// An item's value today and on a day.
pub type Priced = Both<Option<Found>>;

pub struct Book<'a> {
    pub site: Arc<Site>,
    days: Arc<Days>,
    local: &'a Local,
    today: NaiveDate,
    memo: RefCell<HashMap<(i64, NaiveDate), Priced>>,
}

impl<'a> Book<'a> {
    pub fn new(local: &'a Local) -> Book<'a> {
        Book {
            site: super::site(),
            days: days::held(),
            local,
            today: utc_today(),
            memo: RefCell::default(),
        }
    }

    /// The first day any market has a price for, as the website said.
    pub fn recorded_from(&self) -> Option<&str> {
        self.days.recorded_from.as_deref()
    }

    /// The first day a market priced the item, when the website has said.
    pub fn first_of(&self, item: i64) -> Option<&str> {
        self.days.items.get(&item)?.first.as_deref()
    }

    pub fn value_now(&self, item: i64) -> Option<Value> {
        value_of(item, &self.site, self.local)
    }

    fn value_on(&self, item: i64, day: NaiveDate) -> Option<Found> {
        let held = self.days.items.get(&item)?;
        let priced = |copper: i64, first_record: bool| Found {
            value: Value {
                copper,
                source: Source::Market,
            },
            first_record,
        };
        let Some(first) = held.first.as_deref() else {
            return vendor_value(item, &self.site, self.local).map(|value| Found {
                value,
                first_record: false,
            });
        };
        let wanted = label(day);
        if wanted.as_str() < first {
            return held.days.get(first).map(|c| priced(*c, true));
        }
        let from = label(day.checked_sub_days(Span::new(LOOKBACK_DAYS))?);
        held.days
            .range(from..=wanted)
            .next_back()
            .map(|(_, c)| priced(*c, false))
    }

    /// The item's value today and on `day`.
    pub fn each(&self, item: i64, day: NaiveDate) -> Priced {
        let now = self.value_now(item).map(|value| Found {
            value,
            first_record: false,
        });
        if day >= self.today {
            return Both { now, then: now };
        }
        if let Some(done) = self.memo.borrow().get(&(item, day)) {
            return *done;
        }
        let both = Both {
            now,
            then: self.value_on(item, day),
        };
        self.memo.borrow_mut().insert((item, day), both);
        both
    }

    /// A reagent's cost today and on `day`: the lower of its value and the vendor's asking price, which is the same on
    /// both.
    pub fn cost(&self, item: i64, day: NaiveDate) -> Both<Option<Cost>> {
        let ask = ask_of(item, &self.site, self.local);
        self.each(item, day)
            .map(|found| cheapest(found.map(|f| f.value.copper), ask))
    }
}
