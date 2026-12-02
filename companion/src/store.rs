//! What is kept of one combat log between scans, and the fights it holds.

const MAGIC: &str = "scarletfights\t2";

/// One finished fight of one logging character, with its lines as `(code, fields after the fight number)`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Fight {
    /// The fight's start, epoch milliseconds.
    pub start: i64,
    /// The logging character's GUID.
    pub logger_guid: String,
    /// The logging character's `Name-Surname`.
    pub logger: String,
    /// `(code, tab-joined fields without the fight number)`, in the order of the format.
    pub lines: Vec<(String, String)>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub(crate) struct SegState {
    pub off: u64,
    pub read: bool,
    pub logger: String,
    pub name: String,
    pub known_ms: Option<i64>,
}

pub(crate) type Owned = (String, String, u64);

/// What the first lines of a store say, read without parsing the fights.
#[derive(Clone, Copy, Debug)]
pub struct Head {
    pub len: u64,
    /// How far into the log the store has read, in bytes of the log.
    pub scanned: u64,
    pub settled: bool,
    pub copy: bool,
    /// The parser revision that wrote the store; 0 for a store that records none.
    pub rev: u32,
}

/// What is kept of one combat log between scans.
#[derive(Default)]
pub struct Store {
    /// Length of the log when it was read.
    pub len: u64,
    /// Offset after the last full line read.
    pub scanned: u64,
    /// Offset the next read starts from.
    pub resume: u64,
    pub(crate) commit_ms: Option<i64>,
    pub(crate) commit_end: Option<i64>,
    /// True when the read took the log as complete.
    pub settled: bool,
    /// True when the read was of the `.zst` copy.
    pub copy: bool,
    /// The parser revision that wrote the store; 0 for a store that records none.
    pub rev: u32,
    pub(crate) segs: Vec<SegState>,
    pub(crate) owners: Vec<Owned>,
    pub(crate) auras: Vec<(String, u32, i64)>,
    pub(crate) aura_types: Vec<(u32, bool)>,
    /// The finished fights.
    pub fights: Vec<Fight>,
}

impl Store {
    /// The text kept on disk.
    pub fn render(&self) -> String {
        let mut t = format!(
            "{MAGIC}\nstate\t{}\t{}\t{}\t{}\t{}\t{}\t{}\t{}\n",
            self.len,
            self.scanned,
            self.resume,
            self.commit_ms.map_or(String::new(), |v| v.to_string()),
            self.commit_end.map_or(String::new(), |v| v.to_string()),
            u8::from(self.settled),
            u8::from(self.copy),
            self.rev
        );
        for s in &self.segs {
            t.push_str(&format!(
                "seg\t{}\t{}\t{}\t{}\t{}\n",
                s.off,
                u8::from(s.read),
                s.logger,
                s.name,
                s.known_ms.map_or(String::new(), |v| v.to_string())
            ));
        }
        for (g, o, off) in &self.owners {
            t.push_str(&format!("own\t{g}\t{o}\t{off}\n"));
        }
        for (g, s, start) in &self.auras {
            t.push_str(&format!("aura\t{g}\t{s}\t{start}\n"));
        }
        for (s, d) in &self.aura_types {
            t.push_str(&format!("atype\t{s}\t{}\n", u8::from(*d)));
        }
        for f in &self.fights {
            t.push_str(&format!(
                "fight\t{}\t{}\t{}\n",
                f.start, f.logger_guid, f.logger
            ));
            for (code, rest) in &f.lines {
                t.push_str(&format!("l\t{code}\t{rest}\n"));
            }
        }
        t
    }

    /// Reads what [`Store::render`] wrote; `None` for another format.
    pub fn parse(text: &str) -> Option<Store> {
        let mut lines = text.lines();
        let mut s = Store::default();
        Self::parse_head(&mut lines, &mut s)?;
        for line in lines {
            let mut p = line.split('\t');
            match p.next() {
                Some("seg") => {
                    s.segs.push(SegState {
                        off: p.next()?.parse().ok()?,
                        read: p.next()? == "1",
                        logger: p.next()?.to_string(),
                        name: p.next()?.to_string(),
                        known_ms: p.next()?.parse().ok(),
                    });
                }
                Some("own") => {
                    if let (Some(g), Some(o), Some(off)) = (p.next(), p.next(), p.next())
                        && let Ok(off) = off.parse()
                    {
                        s.owners.push((g.to_string(), o.to_string(), off));
                    }
                }
                Some("aura") => {
                    if let (Some(g), Some(sp), Some(st)) = (p.next(), p.next(), p.next())
                        && let (Ok(sp), Ok(st)) = (sp.parse(), st.parse())
                    {
                        s.auras.push((g.to_string(), sp, st));
                    }
                }
                Some("atype") => {
                    if let (Some(sp), Some(d)) = (p.next(), p.next())
                        && let Ok(sp) = sp.parse()
                    {
                        s.aura_types.push((sp, d == "1"));
                    }
                }
                Some("fight") => {
                    let start = p.next()?.parse().ok()?;
                    s.fights.push(Fight {
                        start,
                        logger_guid: p.next()?.to_string(),
                        logger: p.next()?.to_string(),
                        lines: Vec::new(),
                    });
                }
                Some("l") => {
                    let mut q = line.splitn(3, '\t');
                    q.next();
                    let code = q.next()?.to_string();
                    let rest = q.next().unwrap_or("").to_string();
                    s.fights.last_mut()?.lines.push((code, rest));
                }
                _ => {}
            }
        }
        Some(s)
    }

    /// What the first lines of the store text say, `None` for another format. The fights are not parsed.
    pub fn head(text: &str) -> Option<Head> {
        let mut s = Store::default();
        Self::parse_head(&mut text.lines(), &mut s)
    }

    fn parse_head<'a>(lines: &mut impl Iterator<Item = &'a str>, s: &mut Store) -> Option<Head> {
        if lines.next()? != MAGIC {
            return None;
        }
        let mut state = lines.next()?.split('\t');
        if state.next()? != "state" {
            return None;
        }
        s.len = state.next()?.parse().ok()?;
        s.scanned = state.next()?.parse().ok()?;
        s.resume = state.next()?.parse().ok()?;
        s.commit_ms = state.next()?.parse().ok();
        s.commit_end = state.next()?.parse().ok();
        s.settled = state.next()? == "1";
        s.copy = state.next()? == "1";
        s.rev = state.next().and_then(|v| v.parse().ok()).unwrap_or(0);
        Some(Head {
            len: s.len,
            scanned: s.scanned,
            settled: s.settled,
            copy: s.copy,
            rev: s.rev,
        })
    }
}
