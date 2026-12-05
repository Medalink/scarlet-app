//! One combat log line, read: the time stamp, the fields and the records a line makes.

use crate::fights::{Builder, CInfo, Class, ENV_BASE, GROUP, Pos, Rec};

const ZEROS: &str = "0000000000000000";

/// Epoch milliseconds of the log's time stamps, `M/D/YYYY H:MM:SS.mmm-6`, with the date and offset parsed once.
#[derive(Default)]
pub struct Clock {
    date: String,
    day_ms: i64,
    offset: String,
    offset_ms: i64,
}

impl Clock {
    /// The time stamp in epoch milliseconds, `None` when it is not one.
    pub fn ms(&mut self, stamp: &str) -> Option<i64> {
        let (date, time) = stamp.split_once(' ')?;
        if self.date != date {
            let mut d = date.split('/');
            let (month, day, year) = (d.next()?, d.next()?, d.next()?);
            self.day_ms = chrono::NaiveDate::from_ymd_opt(
                year.parse().ok()?,
                month.parse().ok()?,
                day.parse().ok()?,
            )?
            .and_hms_opt(0, 0, 0)?
            .and_utc()
            .timestamp_millis();
            self.date = date.to_string();
        }
        let sign = time.find(['-', '+'])?;
        let (clock, offset) = time.split_at(sign);
        let mut c = clock.split(':');
        let (hour, minute, second) = (c.next()?, c.next()?, c.next()?);
        let (second, milli) = second.split_once('.')?;
        if self.offset != offset {
            let hours: f64 = offset.parse().ok()?;
            self.offset_ms = (hours * 3_600_000.0).round() as i64;
            self.offset = offset.to_string();
        }
        let h = digits(hour).or_else(|| hour.parse().ok())?;
        let m = digits(minute).or_else(|| minute.parse().ok())?;
        let s = digits(second).or_else(|| second.parse().ok())?;
        let ms = digits(milli).or_else(|| milli.parse().ok())?;
        Some(self.day_ms + ((h * 60 + m) * 60 + s) * 1000 + ms - self.offset_ms)
    }
}

fn digits(s: &str) -> Option<i64> {
    let mut v = 0i64;
    let mut seen = false;
    for b in s.as_bytes() {
        let d = b.checked_sub(b'0')?;
        if d > 9 {
            return None;
        }
        v = v.checked_mul(10)?.checked_add(i64::from(d))?;
        seen = true;
    }
    seen.then_some(v)
}

/// Splits a log line after its time stamp at the commas outside quotes and brackets, dropping the quotes around
/// a field.
pub fn split_fields(s: &str) -> Vec<&str> {
    let mut out = Vec::with_capacity(48);
    let (mut quoted, mut depth, mut from) = (false, 0i32, 0);
    for (i, b) in s.bytes().enumerate() {
        match b {
            b'"' => quoted = !quoted,
            b'[' | b'(' if !quoted => depth += 1,
            b']' | b')' if !quoted => depth -= 1,
            b',' if !quoted && depth <= 0 => {
                out.push(unquote(&s[from..i]));
                from = i + 1;
            }
            _ => {}
        }
    }
    out.push(unquote(&s[from..]));
    out
}

fn unquote(s: &str) -> &str {
    s.strip_prefix('"')
        .and_then(|v| v.strip_suffix('"'))
        .unwrap_or(s)
}

pub(crate) fn flags(s: &str) -> u32 {
    s.strip_prefix("0x")
        .and_then(|h| u32::from_str_radix(h, 16).ok())
        .unwrap_or(0)
}

pub(crate) fn short(name: &str) -> &str {
    match name.match_indices('-').nth(1) {
        Some((i, _)) => &name[..i],
        None => name,
    }
}

fn int(s: Option<&&str>) -> Option<i64> {
    s?.parse().ok()
}

pub(crate) fn tenths(v: &str) -> Option<i64> {
    if v.is_empty()
        || !v
            .bytes()
            .all(|b| b.is_ascii_digit() || b == b'-' || b == b'.')
    {
        return None;
    }
    let yards: f64 = v.parse().ok()?;
    (yards.is_finite() && yards.abs() < 1.0e6).then(|| (yards * 10.0).round() as i64)
}

fn classify(e: &str) -> Option<Class> {
    Some(match e {
        "SPELL_DAMAGE"
        | "SPELL_PERIODIC_DAMAGE"
        | "RANGE_DAMAGE"
        | "DAMAGE_SHIELD"
        | "SWING_DAMAGE" => Class::Damage,
        "ENVIRONMENTAL_DAMAGE" => Class::Env,
        "SPELL_HEAL" | "SPELL_PERIODIC_HEAL" => Class::Heal,
        "SPELL_MISSED"
        | "SPELL_PERIODIC_MISSED"
        | "RANGE_MISSED"
        | "DAMAGE_SHIELD_MISSED"
        | "SWING_MISSED" => Class::Miss,
        "SPELL_ABSORBED" => Class::Absorbed,
        "SPELL_CAST_SUCCESS" => Class::Cast,
        "SPELL_INTERRUPT" => Class::Interrupt,
        "SPELL_DISPEL" => Class::Dispel,
        "SPELL_STOLEN" => Class::Steal,
        "SPELL_RESURRECT" => Class::Resurrect,
        "UNIT_DIED" => Class::Died,
        "SPELL_AURA_APPLIED" => Class::AuraOn,
        "SPELL_AURA_REMOVED" => Class::AuraOff,
        "SPELL_AURA_APPLIED_DOSE" => Class::AuraDose,
        "SPELL_AURA_REFRESH" => Class::AuraRefresh,
        _ => return None,
    })
}

pub(crate) fn advanced_at(e: &str) -> Option<usize> {
    match e {
        "SPELL_DAMAGE"
        | "SPELL_PERIODIC_DAMAGE"
        | "RANGE_DAMAGE"
        | "DAMAGE_SHIELD"
        | "SPELL_HEAL"
        | "SPELL_PERIODIC_HEAL"
        | "SPELL_CAST_SUCCESS"
        | "SPELL_ENERGIZE"
        | "SPELL_PERIODIC_ENERGIZE"
        | "SPELL_DRAIN"
        | "DAMAGE_SPLIT" => Some(12),
        "SWING_DAMAGE" | "SWING_DAMAGE_LANDED" | "ENVIRONMENTAL_DAMAGE" => Some(9),
        _ => None,
    }
}

pub(crate) enum Node {
    S(String),
    L(Vec<Node>),
}

fn parse_list(s: &[char], i: &mut usize, close: Option<char>) -> Vec<Node> {
    let mut out = Vec::new();
    let mut buf = String::new();
    let mut have = false;
    while *i < s.len() {
        let c = s[*i];
        if c == '"' {
            let j = s[*i + 1..]
                .iter()
                .position(|&x| x == '"')
                .map_or(s.len(), |p| p + *i + 1);
            buf = s[*i + 1..j].iter().collect();
            *i = (j + 1).min(s.len());
            have = true;
            continue;
        }
        if c == '[' || c == '(' {
            *i += 1;
            let inner = parse_list(s, i, Some(if c == '[' { ']' } else { ')' }));
            out.push(Node::L(inner));
            have = false;
            buf.clear();
            if *i < s.len() && s[*i] == ',' {
                *i += 1;
            }
            continue;
        }
        if Some(c) == close {
            *i += 1;
            if have || !buf.is_empty() {
                out.push(Node::S(buf));
            }
            return out;
        }
        if c == ',' {
            out.push(Node::S(std::mem::take(&mut buf)));
            have = false;
            *i += 1;
            continue;
        }
        buf.push(c);
        have = true;
        *i += 1;
    }
    if have || !buf.is_empty() {
        out.push(Node::S(buf));
    }
    out
}

fn first_list(s: &str) -> Vec<Node> {
    if s.is_empty() {
        return Vec::new();
    }
    let chars: Vec<char> = s.chars().collect();
    let mut i = 0;
    match parse_list(&chars, &mut i, None).into_iter().next() {
        Some(Node::L(l)) => l,
        _ => Vec::new(),
    }
}

fn text(n: Option<&Node>) -> &str {
    match n {
        Some(Node::S(s)) => s,
        _ => "",
    }
}

fn texts(n: Option<&Node>) -> Vec<&str> {
    match n {
        Some(Node::L(l)) => l
            .iter()
            .filter_map(|x| {
                if let Node::S(s) = x {
                    Some(s.as_str())
                } else {
                    None
                }
            })
            .collect(),
        _ => Vec::new(),
    }
}

impl Builder {
    pub(crate) fn advanced(&mut self, off: u64, ms: i64, seg: u32, a: &[&str]) {
        let info = self.unit(a[0]);
        if a[1] != ZEROS && a[0] != a[1] && !self.is_player(info) {
            let own = self.unit(a[1]);
            self.owner.entry(info).or_insert((own, off));
        }
        if self.is_player(info) {
            let place = (
                tenths(a[14]).and_then(|v| i32::try_from(v).ok()),
                tenths(a[15]).and_then(|v| i32::try_from(v).ok()),
                a.get(16).and_then(|v| v.parse::<i32>().ok()),
            );
            let (x, y, map, placed) = match place {
                (Some(x), Some(y), Some(map)) => (x, y, map, true),
                _ => (0, 0, 0, false),
            };
            self.pos.entry(info).or_default().push(Pos {
                ms,
                x,
                y,
                map,
                level: a[18].parse().unwrap_or(-1),
                seg,
                placed,
            });
        }
    }

    #[allow(
        clippy::too_many_arguments,
        reason = "one log line's already split parts"
    )]
    pub(crate) fn record(
        &mut self,
        off: u64,
        ms: i64,
        e: &str,
        f: &[&str],
        src: u32,
        dst: u32,
        sf: u32,
        df: u32,
    ) -> Option<Rec> {
        let class = classify(e)?;
        let swing = e.starts_with("SWING_");
        let n = f.len();
        let mut r = Rec {
            ms,
            off,
            src,
            dst,
            other: 0,
            sf,
            df,
            spell: 0,
            extra: 0,
            a: 0,
            b: 0,
            c: 0,
            class,
            ok: false,
            act: false,
            crit: false,
            seg: 0,
            sn: 0,
            dn: 0,
        };
        let spell = |s: Option<&&str>| s?.parse::<u32>().ok();
        match class {
            Class::Damage => {
                let (i, need) = if swing { (28, 38) } else { (31, 42) };
                if !swing {
                    r.spell = spell(f.get(9)).unwrap_or(0);
                }
                if let (true, Some(a), Some(b), Some(c)) = (
                    n >= need && (swing || spell(f.get(9)).is_some()),
                    int(f.get(i)),
                    int(f.get(i + 2)),
                    int(f.get(i + 6)),
                ) {
                    (r.a, r.b, r.c) = (a, b.max(0), c);
                    r.crit = f[i + 7] == "1";
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Env => {
                if n >= 39
                    && let (Some(a), Some(b), Some(c)) =
                        (int(f.get(29)), int(f.get(31)), int(f.get(35)))
                {
                    r.spell = ENV_BASE + self.envs.get(f[28]);
                    (r.a, r.b, r.c) = (a, b.max(0), c);
                    r.ok = true;
                }
            }
            Class::Heal => {
                if n >= 36
                    && let (Some(sp), Some(a), Some(b)) =
                        (spell(f.get(9)), int(f.get(31)), int(f.get(33)))
                {
                    (r.spell, r.a, r.b) = (sp, a, b);
                    r.crit = f[35] == "1";
                    r.ok = true;
                }
            }
            Class::Miss => {
                if swing {
                    r.ok = n >= 10;
                } else if n >= 13
                    && let Some(sp) = spell(f.get(9))
                {
                    r.spell = sp;
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Absorbed => {
                let (g, amt, shield) = if n == 19 { (9, 16, 13) } else { (12, 19, 16) };
                if n > amt
                    && let (Some(a), Some(sp)) = (int(f.get(amt)), spell(f.get(shield)))
                {
                    let other = self.unit(f[g]);
                    (r.other, r.a, r.spell) = (other, a, sp);
                    r.ok = true;
                }
                r.act = (sf | df) & GROUP != 0;
            }
            Class::Cast | Class::Resurrect => {
                if n >= 10
                    && let Some(sp) = spell(f.get(9))
                {
                    r.spell = sp;
                    r.ok = true;
                }
            }
            Class::Interrupt | Class::Dispel | Class::Steal => {
                if n >= 13
                    && let (Some(sp), Some(x)) = (spell(f.get(9)), spell(f.get(12)))
                {
                    (r.spell, r.extra) = (sp, x);
                    r.ok = true;
                }
            }
            Class::Died => {
                r.ok = true;
                r.act = self.is_player(dst) || df & GROUP != 0;
            }
            Class::AuraOn | Class::AuraOff | Class::AuraDose | Class::AuraRefresh => {
                if !self.is_player(dst) || n < 10 {
                    return None;
                }
                r.spell = spell(f.get(9))?;
                r.ok = true;
                match class {
                    Class::AuraOn => {
                        if n < 13 {
                            return None;
                        }
                        r.extra = u32::from(f[12] == "DEBUFF");
                    }
                    Class::AuraDose => r.a = int(f.get(13)).unwrap_or(-1),
                    _ => {}
                }
            }
        }
        Some(r)
    }

    pub(crate) fn combatant(&mut self, off: u64, ms: i64, seg: u32, f: &[&str]) {
        if f.len() < 30 {
            return;
        }
        let unit = self.unit(f[1]);
        let stats = f[3..25]
            .iter()
            .map(|x| if *x == "0" { "" } else { x })
            .collect::<Vec<_>>()
            .join(",");
        let tal = first_list(f[26]);
        let talents = if matches!(tal.first(), Some(Node::L(_))) {
            tal.iter()
                .map(|x| {
                    let Node::L(l) = x else {
                        return String::new();
                    };
                    l.iter()
                        .take(3)
                        .map(|n| text(Some(n)))
                        .collect::<Vec<_>>()
                        .join(":")
                })
                .collect::<Vec<_>>()
                .join(",")
        } else {
            String::new()
        };
        let mut gear = Vec::new();
        for (slot, it) in first_list(f[28]).iter().enumerate() {
            let Node::L(it) = it else {
                continue;
            };
            let id = text(it.first());
            if id == "0" {
                continue;
            }
            let ench = texts(it.get(2)).first().copied().unwrap_or("");
            let ench = if ench == "0" { "" } else { ench };
            let gems = texts(it.get(4)).join("+");
            let bonus = texts(it.get(3)).join("+");
            let line = [
                (slot + 1).to_string(),
                id.to_string(),
                ench.to_string(),
                gems,
                bonus,
            ]
            .join(":");
            gear.push(line.trim_end_matches(':').to_string());
        }
        let flat = first_list(f[29]);
        let mut auras = Vec::new();
        let mut i = 0;
        while i + 2 < flat.len() {
            let (sp, st) = (text(flat.get(i + 1)), text(flat.get(i + 2)));
            auras.push(if st == "1" {
                sp.to_string()
            } else {
                format!("{sp}:{st}")
            });
            i += 3;
        }
        self.cinfo.push(CInfo {
            off,
            ms,
            seg,
            unit,
            spec: f[25].to_string(),
            stats,
            talents,
            gear: gear.join(","),
            auras: auras.join(","),
        });
    }
}
