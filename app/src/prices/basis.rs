//! The two ways to price a haul or a craft: at what the item is worth today, or at what it was worth on the UTC day it
//! was gathered or crafted. A figure that follows prices is worked out at both in one pass and serves as a `Pair`, the
//! chosen basis first, so the page can show one and mute the other.

use serde::{Deserialize, Serialize};
use std::ops::{Add, AddAssign};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Basis {
    #[default]
    Now,
    Then,
}

impl Basis {
    pub fn other(self) -> Basis {
        match self {
            Basis::Now => Basis::Then,
            Basis::Then => Basis::Now,
        }
    }
}

/// A figure at both bases.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct Both<T> {
    pub now: T,
    pub then: T,
}

/// A figure at the chosen basis and at the other one.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize)]
pub struct Pair<T> {
    pub chosen: T,
    pub other: T,
}

impl<T: Copy> Both<T> {
    pub fn get(self, basis: Basis) -> T {
        match basis {
            Basis::Now => self.now,
            Basis::Then => self.then,
        }
    }

    pub fn pair(self, basis: Basis) -> Pair<T> {
        Pair {
            chosen: self.get(basis),
            other: self.get(basis.other()),
        }
    }

    pub fn map<U>(self, f: impl Fn(T) -> U) -> Both<U> {
        Both {
            now: f(self.now),
            then: f(self.then),
        }
    }

    pub fn zip<U: Copy, V>(self, with: Both<U>, f: impl Fn(T, U) -> V) -> Both<V> {
        Both {
            now: f(self.now, with.now),
            then: f(self.then, with.then),
        }
    }
}

impl<T: Copy> Both<Option<T>> {
    pub fn or(self, fallback: T) -> Both<T> {
        self.map(|v| v.unwrap_or(fallback))
    }
}

impl<T: AddAssign> AddAssign for Both<T> {
    fn add_assign(&mut self, rhs: Self) {
        self.now += rhs.now;
        self.then += rhs.then;
    }
}

impl<T: Add<Output = T>> Add for Both<T> {
    type Output = Both<T>;

    fn add(self, rhs: Self) -> Self::Output {
        Both {
            now: self.now + rhs.now,
            then: self.then + rhs.then,
        }
    }
}
