//! Creature deaths and the fights, read from the game's combat log files (`<game>/Logs/WoWCombatLog-*.txt`)
//! in one scan. The client hides the player's own position inside an instance, but the log with advanced
//! logging on carries every creature's position, so the creature deaths give the kill places. The same scan
//! feeds the fight builder (`fights`), which turns every fight into `FT FP FZ FS FE FI FD FA` lines. The only
//! player position kept is the last one a dying player had, on that player's `FD` line.
//!
//! Each log has two stores in `<out>/combatlogs/`: `<log name>.deaths` records how far the log was read and the
//! deaths found, and `<log name>.fights` holds the fight builder's state and the fights it finished. A growing
//! log is read on from where its stores stopped, a log that has not changed is not opened, and both stores stay
//! after the game's own log is deleted. The last fight of a log is final once the log stopped growing for the settle time.
//! Every export also keeps `<log name>.zst`, a copy of each log that has settled ([`keep`]); the content size in
//! its frame header says which length of the log it holds. A log whose `.txt` is gone but whose copy is kept is
//! read from the copy once, from where the reading of the `.txt` stopped. A log another program moved into a folder inside `Logs` under a
//! prefixed name (`<folder>/<prefix>WoWCombatLog-*.txt`) keeps the name it had in `Logs` and is read before its
//! `.zst` copy, so its stores carry on from where the log or the copy was read.

use crate::export::write_atomic;
use crate::fights;
use crate::logline::{Clock, split_fields, tenths};
use crate::store::{Fight, Store};
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::{BufRead, BufReader, Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// One creature that died inside an instance. `ms` is epoch milliseconds, `x` and `y` are world yards times
/// 10, rounded (x north, y west, the same as a `KP` line).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Death {
    pub ms: i64,
    pub instance: i64,
    pub npc: i64,
    pub x: i64,
    pub y: i64,
}

const DIR: &str = "combatlogs";
const LOG_PREFIX: &str = "WoWCombatLog";
const STORE_EXT: &str = "deaths";
const FIGHTS_EXT: &str = "fights";
const SETTLE_SECS: u64 = 120;
const SETTLE_ENV: &str = "SCARLET_LOG_SETTLE_SECS";
const HEAD_BYTES: usize = 512;
const MIN_DUE: Duration = Duration::from_secs(1);
const MAGIC: &str = "scarletdeaths\t1";
const FIRST_INSTANCE_MAP: i64 = 2;
const OVERLAP_BYTES: u64 = 4 << 20;
const MAX_TRACKED: usize = 200_000;
const CONTROLLED_BY_SERVER: i64 = 0x200;
const HOSTILE_OR_NEUTRAL: i64 = 0x60;
const POSITION_AFTER_INFO_GUID: usize = 14;
const FIRST_INFO_FIELD: usize = 9;

const COPY_EXT: &str = "zst";
const COPY_LEVEL: i32 = 3;
const COPY_CHUNK: usize = 1 << 20;
const FRAME_HEADER_MAX: usize = 18;

static FAILED: Mutex<Vec<(PathBuf, u64)>> = Mutex::new(Vec::new());
static COPY_FAILED: Mutex<Vec<(PathBuf, u64)>> = Mutex::new(Vec::new());
static GROWTH: Mutex<Vec<(PathBuf, u64, SystemTime)>> = Mutex::new(Vec::new());
type FightStamp = (PathBuf, u64, Option<SystemTime>);
type LoadedFights = Option<(Vec<FightStamp>, Arc<Vec<Fight>>)>;
static LOADED: Mutex<LoadedFights> = Mutex::new(None);

fn settle() -> Duration {
    static SETTLE: OnceLock<Duration> = OnceLock::new();
    *SETTLE.get_or_init(|| {
        let secs = std::env::var(SETTLE_ENV)
            .ok()
            .and_then(|v| v.parse().ok())
            .unwrap_or(SETTLE_SECS);
        Duration::from_secs(secs)
    })
}

/// The revision of the parsing that both stores record. A store written by another revision is read again from
/// the start of its log (or its copy), so a change to the parser reaches the logs already read. A store that
/// records no revision is revision 0.
pub const PARSER_REV: u32 = 1;

struct Record {
    offset: u64,
    len: u64,
    copy_read: bool,
    rev: u32,
    deaths: Vec<Death>,
}

const COPY_READ: &str = "copy";
const REV_KEY: &str = "rev=";

impl Record {
    fn parse(text: &str) -> Option<Record> {
        let mut lines = text.lines();
        let mut record = Self::head_of(&mut lines)?;
        record.deaths = lines.filter_map(parse_death).collect();
        Some(record)
    }

    fn head(text: &str) -> Option<Record> {
        Self::head_of(&mut text.lines())
    }

    fn head_of(lines: &mut std::str::Lines) -> Option<Record> {
        if lines.next()? != MAGIC {
            return None;
        }
        let mut head = lines.next()?.split('\t');
        if head.next()? != "read" {
            return None;
        }
        let offset = head.next()?.parse().ok()?;
        let len = head.next()?.parse().ok()?;
        let mut copy_read = false;
        let mut rev = 0;
        for field in head {
            if field == COPY_READ {
                copy_read = true;
            } else if let Some(n) = field.strip_prefix(REV_KEY) {
                rev = n.parse().ok()?;
            }
        }
        Some(Record {
            offset,
            len,
            copy_read,
            rev,
            deaths: Vec::new(),
        })
    }

    fn render(&self) -> String {
        let mut text = format!("{MAGIC}\nread\t{}\t{}", self.offset, self.len);
        if self.copy_read {
            text.push('\t');
            text.push_str(COPY_READ);
        }
        text.push_str(&format!("\t{REV_KEY}{}", self.rev));
        text.push('\n');
        for d in &self.deaths {
            text.push_str(&format!(
                "{}\t{}\t{}\t{}\t{}\n",
                d.ms, d.instance, d.npc, d.x, d.y
            ));
        }
        text
    }
}

fn parse_death(line: &str) -> Option<Death> {
    let mut f = line.split('\t').map(|v| v.parse::<i64>().ok());
    Some(Death {
        ms: f.next()??,
        instance: f.next()??,
        npc: f.next()??,
        x: f.next()??,
        y: f.next()??,
    })
}

enum Source {
    Log {
        name: String,
        path: PathBuf,
        len: u64,
        quiet_since: SystemTime,
    },
    Copy {
        name: String,
        path: PathBuf,
        len: u64,
    },
}

impl Source {
    fn parts(&self) -> (&str, &Path, u64) {
        match self {
            Source::Log {
                name, path, len, ..
            }
            | Source::Copy { name, path, len } => (name, path, *len),
        }
    }

    fn settles_at(&self) -> Option<SystemTime> {
        match self {
            Source::Log { quiet_since, .. } => Some(*quiet_since + settle()),
            Source::Copy { .. } => None,
        }
    }

    fn settled(&self, now: SystemTime) -> bool {
        self.settles_at().is_none_or(|t| now >= t)
    }
}

fn quiet_since(path: &Path, len: u64, modified: Option<SystemTime>) -> SystemTime {
    let now = SystemTime::now();
    let mut seen = GROWTH.lock().unwrap_or_else(|e| e.into_inner());
    let changed = match seen.iter_mut().find(|e| e.0 == path) {
        Some(e) => {
            if e.1 != len {
                e.1 = len;
                e.2 = now;
            }
            e.2
        }
        None => {
            seen.push((path.to_path_buf(), len, UNIX_EPOCH));
            UNIX_EPOCH
        }
    };
    modified.map_or(changed, |m| m.max(changed))
}

fn read_head(path: &Path) -> Option<String> {
    let mut file = File::open(path).ok()?;
    let mut buf = [0u8; HEAD_BYTES];
    let mut n = 0;
    while n < buf.len() {
        match file.read(&mut buf[n..]).ok()? {
            0 => break,
            k => n += k,
        }
    }
    Some(String::from_utf8_lossy(&buf[..n]).into_owned())
}

struct Done {
    deaths: bool,
    fights: bool,
    deaths_old: bool,
    fights_old: bool,
}

fn done(out: &Path, source: &Source, now: SystemTime) -> Done {
    let (name, _, len) = source.parts();
    let copy = matches!(source, Source::Copy { .. });
    let settled = source.settled(now);
    let record = read_head(&store_path(out, name)).and_then(|t| Record::head(&t));
    let head = read_head(&fights_path(out, name)).and_then(|t| Store::head(&t));
    let deaths_old = record.as_ref().is_some_and(|r| r.rev != PARSER_REV);
    let fights_old = head.is_some_and(|h| h.rev != PARSER_REV);
    let deaths =
        !deaths_old && record.is_some_and(|r| if copy { r.copy_read } else { r.len == len });
    let fights = !fights_old
        && head.is_some_and(|h| {
            if copy {
                h.copy
            } else {
                h.len == len && (h.settled || !settled)
            }
        });
    Done {
        deaths,
        fights,
        deaths_old,
        fights_old,
    }
}

fn store_path(out: &Path, name: &str) -> PathBuf {
    out.join(DIR).join(format!("{name}.{STORE_EXT}"))
}

fn fights_path(out: &Path, name: &str) -> PathBuf {
    out.join(DIR).join(format!("{name}.{FIGHTS_EXT}"))
}

fn load_fight_store(out: &Path, name: &str) -> Option<Store> {
    Store::parse(&fs::read_to_string(fights_path(out, name)).ok()?)
}

fn load_record(out: &Path, name: &str) -> Option<Record> {
    Record::parse(&fs::read_to_string(store_path(out, name)).ok()?)
}

fn push_log(found: &mut Vec<Source>, names: &mut HashSet<String>, name: &str, path: PathBuf) {
    let meta = fs::metadata(&path).ok();
    let len = meta.as_ref().map_or(0, |m| m.len());
    if len > 0 && names.insert(name.to_string()) {
        let quiet_since = quiet_since(&path, len, meta.and_then(|m| m.modified().ok()));
        found.push(Source::Log {
            name: name.to_string(),
            path,
            len,
            quiet_since,
        });
    }
}

fn is_txt(path: &Path) -> bool {
    path.extension().and_then(|e| e.to_str()) == Some("txt")
}

fn sources(wows: &[PathBuf], out: &Path) -> Vec<Source> {
    let mut found = Vec::new();
    let mut names: HashSet<String> = HashSet::new();
    let mut folders = Vec::new();
    for wow in wows {
        let dir = crate::gamedir::game_dir(wow).join("Logs");
        for entry in fs::read_dir(dir).into_iter().flatten().flatten() {
            let path = entry.path();
            if entry.file_type().is_ok_and(|t| t.is_dir()) {
                folders.push(path);
                continue;
            }
            let Some(name) = path.file_name().and_then(|n| n.to_str()).map(String::from) else {
                continue;
            };
            if name.starts_with(LOG_PREFIX) && is_txt(&path) {
                push_log(&mut found, &mut names, &name, path);
            }
        }
    }
    for folder in folders {
        for entry in fs::read_dir(folder).into_iter().flatten().flatten() {
            let path = entry.path();
            let Some(file) = path.file_name().and_then(|n| n.to_str()).map(String::from) else {
                continue;
            };
            if let Some(at) = file.find(LOG_PREFIX)
                && is_txt(&path)
            {
                push_log(&mut found, &mut names, &file[at..], path);
            }
        }
    }
    for entry in fs::read_dir(out.join(DIR)).into_iter().flatten().flatten() {
        let path = entry.path();
        let Some(file) = path.file_name().and_then(|n| n.to_str()) else {
            continue;
        };
        if let Some(name) = file.strip_suffix(".zst")
            && name.starts_with(LOG_PREFIX)
            && !names.contains(name)
        {
            let len = entry.metadata().map_or(0, |m| m.len());
            found.push(Source::Copy {
                name: name.to_string(),
                path,
                len,
            });
        }
    }
    found
}

fn failed_at(path: &Path, len: u64) -> bool {
    FAILED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(p, l)| p == path && *l == len)
}

fn fail(path: &Path, len: u64) {
    FAILED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .push((path.to_path_buf(), len));
}

fn copy_path(out: &Path, name: &str) -> PathBuf {
    out.join(DIR).join(format!("{name}.{COPY_EXT}"))
}

fn copy_failed_at(path: &Path, len: u64) -> bool {
    COPY_FAILED
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .iter()
        .any(|(p, l)| p == path && *l == len)
}

fn copy_len(out: &Path, name: &str) -> Option<u64> {
    let mut file = File::open(copy_path(out, name)).ok()?;
    let mut head = [0u8; FRAME_HEADER_MAX];
    let mut n = 0;
    while n < head.len() {
        match file.read(&mut head[n..]).ok()? {
            0 => break,
            k => n += k,
        }
    }
    zstd::zstd_safe::get_frame_content_size(&head[..n])
        .ok()
        .flatten()
}

fn wants_copy(out: &Path, source: &Source, now: SystemTime) -> bool {
    let Source::Log {
        name, path, len, ..
    } = source
    else {
        return false;
    };
    source.settled(now)
        && !copy_failed_at(path, *len)
        && copy_len(out, name).is_none_or(|kept| kept < *len)
}

/// True when [`refresh`] would read something: a combat log, or the `.zst` copy of one whose `.txt` is gone,
/// whose stores do not hold its present length, or whose last fight is still open though the log went quiet
/// for the settle time. Both use the same rule, read from the first bytes of the two stores. A log that could
/// not be read, or whose store could not be written, at its present length is not asked about again until it
/// changes or the program starts again. A log that is settled and has no complete copy also counts.
pub fn stale(wows: &[PathBuf], out: &Path) -> bool {
    let now = SystemTime::now();
    sources(wows, out).iter().any(|s| {
        let (_, path, len) = s.parts();
        if !failed_at(path, len) {
            let d = done(out, s, now);
            if !(d.deaths && d.fights) {
                return true;
            }
        }
        wants_copy(out, s, now)
    })
}

/// One combat log in the game folder, with what is kept of it.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Kept {
    pub path: PathBuf,
    /// The name it has from `WoWCombatLog` on, also the name of its stores and its copy.
    pub name: String,
    pub len: u64,
    /// True when the log has been quiet for the settle time.
    pub settled: bool,
    /// True when `<out>/combatlogs/<name>.zst` holds all `len` bytes of the log.
    pub copied: bool,
}

/// Every combat log in the game folders (in `Logs`, and in folders inside it) with its length, whether it
/// has settled and whether a complete copy of it is kept.
pub fn kept(wows: &[PathBuf], out: &Path) -> Vec<Kept> {
    let now = SystemTime::now();
    sources(wows, out)
        .into_iter()
        .filter_map(|s| {
            let settled = s.settled(now);
            match s {
                Source::Log {
                    name, path, len, ..
                } => Some(Kept {
                    copied: copy_len(out, &name) == Some(len),
                    path,
                    name,
                    len,
                    settled,
                }),
                Source::Copy { .. } => None,
            }
        })
        .collect()
}

fn write_copy(log: &Path, len: u64, dest: &Path) -> std::io::Result<()> {
    let mut tmp = dest.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = PathBuf::from(tmp);
    let written = (|| {
        let mut encoder = zstd::stream::write::Encoder::new(File::create(&tmp)?, COPY_LEVEL)?;
        encoder.set_pledged_src_size(Some(len))?;
        let mut file = File::open(log)?.take(len);
        let mut buf = vec![0u8; COPY_CHUNK];
        let mut total = 0u64;
        loop {
            let n = file.read(&mut buf)?;
            if n == 0 {
                break;
            }
            encoder.write_all(&buf[..n])?;
            total += n as u64;
        }
        if total != len {
            return Err(std::io::ErrorKind::UnexpectedEof.into());
        }
        encoder.finish()?.sync_all()?;
        fs::rename(&tmp, dest)
    })();
    if written.is_err() {
        let _ = fs::remove_file(&tmp);
    }
    written
}

/// Writes `<out>/combatlogs/<name>.zst` for every combat log that has settled and has no complete copy: a
/// missing one, one of a shorter length (the log grew since), or one that does not say its length. A copy is
/// compressed from the first `len` bytes into a `.zst.tmp` and renamed, with the length in its frame header,
/// so a second call with nothing new writes nothing. Returns the number of copies written.
pub fn keep(wows: &[PathBuf], out: &Path) -> usize {
    let now = SystemTime::now();
    let mut written = 0;
    for source in sources(wows, out) {
        if !wants_copy(out, &source, now) {
            continue;
        }
        let (name, path, len) = source.parts();
        let dest = copy_path(out, name);
        if let Err(e) =
            fs::create_dir_all(out.join(DIR)).and_then(|()| write_copy(path, len, &dest))
        {
            crate::err!("scarlet: combat log copy {name}: {e}");
            COPY_FAILED
                .lock()
                .unwrap_or_else(|e| e.into_inner())
                .push((path.to_path_buf(), len));
            continue;
        }
        written += 1;
        crate::out!("{name}: kept as {}", dest.display());
    }
    written
}

/// How long until the open last fight of a log that is not growing becomes final, the soonest of them, or
/// `None` when no log waits for that. The watcher wakes then to run the export.
pub fn settle_due(wows: &[PathBuf], out: &Path) -> Option<Duration> {
    let now = SystemTime::now();
    sources(wows, out)
        .iter()
        .filter(|s| !failed_at(s.parts().1, s.parts().2))
        .filter_map(|s| s.settles_at()?.duration_since(now).ok())
        .min()
        .map(|d| d.max(MIN_DUE))
}

fn copy_shorter_than_stores(
    out: &Path,
    name: &str,
    held: Option<&Record>,
    kept: Option<&Store>,
) -> bool {
    let Some(have) = copy_len(out, name) else {
        return false;
    };
    held.is_some_and(|r| r.offset > have) || kept.is_some_and(|s| s.scanned > have)
}

/// True when the log `name` (of `log_len` bytes, when it is still in the game folder) or its `.zst` copy holds
/// every byte the log's two stores have read, so deleting the stores loses nothing the next export cannot read
/// again.
pub fn covers_stores(out: &Path, name: &str, log_len: Option<u64>) -> bool {
    let deaths = read_head(&store_path(out, name))
        .and_then(|t| Record::head(&t))
        .map_or(0, |r| r.offset);
    let fights = read_head(&fights_path(out, name))
        .and_then(|t| Store::head(&t))
        .map_or(0, |h| h.scanned);
    let read = deaths.max(fights);
    log_len.is_some_and(|len| len >= read) || copy_len(out, name).is_some_and(|len| len >= read)
}

/// What a refresh changed.
#[derive(Clone, Copy, Default, Debug, PartialEq, Eq)]
pub struct Changed {
    pub deaths: bool,
    pub fights: bool,
}

struct DeathScan<'a> {
    from: u64,
    resume: u64,
    found: &'a mut Vec<Death>,
    seen: HashMap<String, (i64, i64)>,
}

struct FightScan<'a> {
    from: u64,
    builder: &'a mut fights::Builder,
}

/// Reads what is new in every combat log, once per log, and keeps it in the stores: the creature deaths with
/// a place and the fights of every player. A log that has not changed is not opened.
pub fn refresh(wows: &[PathBuf], out: &Path) -> Changed {
    let mut changed = Changed::default();
    let mut made_dir = false;
    let now = SystemTime::now();
    for source in sources(wows, out) {
        let (name, path, len) = source.parts();
        let copy = matches!(source, Source::Copy { .. });
        let settled = source.settled(now);
        let Done {
            deaths: deaths_done,
            fights: fights_done,
            deaths_old,
            fights_old,
        } = done(out, &source, now);
        if failed_at(path, len) || (deaths_done && fights_done) {
            continue;
        }
        let held = load_record(out, name);
        let kept = load_fight_store(out, name);
        if copy
            && (deaths_old || fights_old)
            && copy_shorter_than_stores(out, name, held.as_ref(), kept.as_ref())
        {
            fail(path, len);
            continue;
        }
        let (mut deaths, resume) = match held {
            Some(r) if !deaths_old && (copy || r.offset <= len) => (r.deaths, r.offset),
            _ => (Vec::new(), 0),
        };
        let before = if deaths_old { 0 } else { deaths.len() };
        let store = match kept {
            Some(s) if !fights_old && (copy || s.scanned <= len) => s,
            _ => Store::default(),
        };
        let fights_before = if fights_old { 0 } else { store.fights.len() };
        changed.deaths |= deaths_old;
        changed.fights |= fights_old;
        let fight_from = store.resume;
        let mut builder = fights::Builder::resume(store);
        let death_from = resume.saturating_sub(OVERLAP_BYTES);
        let begin = match (deaths_done, fights_done) {
            (true, _) => fight_from,
            (_, true) => death_from,
            _ => death_from.min(fight_from),
        };
        let read = {
            let mut d = (!deaths_done).then(|| DeathScan {
                from: death_from,
                resume,
                found: &mut deaths,
                seen: HashMap::new(),
            });
            let mut f = (!fights_done).then_some(FightScan {
                from: fight_from,
                builder: &mut builder,
            });
            let aligned = !fights_done && begin == fight_from;
            if copy {
                read_copy(path, d.as_mut(), f.as_mut())
            } else {
                read_log(path, begin, aligned, d.as_mut(), f.as_mut())
            }
        };
        let scanned = match read {
            Ok(o) => o,
            Err(e) => {
                crate::err!("scarlet: combat log {name}: {e}");
                fail(path, len);
                continue;
            }
        };
        if !made_dir {
            if let Err(e) = fs::create_dir_all(out.join(DIR)) {
                crate::err!("scarlet: {}: {e}", out.join(DIR).display());
                fail(path, len);
                continue;
            }
            made_dir = true;
        }
        if !deaths_done {
            let record = Record {
                offset: scanned.max(resume),
                len,
                copy_read: copy,
                rev: PARSER_REV,
                deaths,
            };
            let dest = store_path(out, name);
            if let Err(e) = write_atomic(&dest, &record.render()) {
                crate::err!("scarlet: {}: {e}", dest.display());
                fail(path, len);
                continue;
            }
            if record.deaths.len() != before {
                changed.deaths = true;
                crate::out!(
                    "{name}: {} creature deaths with a place",
                    record.deaths.len() - before
                );
            }
        }
        if !fights_done {
            let store = builder.finish(len, scanned, settled, copy);
            let dest = fights_path(out, name);
            if let Err(e) = write_atomic(&dest, &store.render()) {
                crate::err!("scarlet: {}: {e}", dest.display());
                fail(path, len);
                continue;
            }
            if store.fights.len() != fights_before {
                changed.fights = true;
                crate::out!(
                    "{name}: {} fights",
                    store.fights.len().abs_diff(fights_before)
                );
            }
        }
    }
    changed
}

/// Every fight in every store under `<out>/combatlogs`, oldest first. Stores that have not changed since the
/// last call are not read again.
pub fn load_fights(out: &Path) -> Arc<Vec<Fight>> {
    let mut stamps: Vec<FightStamp> = Vec::new();
    for entry in fs::read_dir(out.join(DIR)).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(FIGHTS_EXT) {
            continue;
        }
        let meta = entry.metadata().ok();
        stamps.push((
            path,
            meta.as_ref().map_or(0, |m| m.len()),
            meta.and_then(|m| m.modified().ok()),
        ));
    }
    stamps.sort();
    let mut kept = LOADED.lock().unwrap_or_else(|e| e.into_inner());
    if let Some((was, fights)) = kept.as_ref()
        && *was == stamps
    {
        return Arc::clone(fights);
    }
    let mut all = Vec::new();
    for (path, _, _) in &stamps {
        if let Some(s) = fs::read_to_string(path).ok().and_then(|t| Store::parse(&t)) {
            all.extend(s.fights);
        }
    }
    all.sort_by(|a, b| (a.start, &a.logger_guid).cmp(&(b.start, &b.logger_guid)));
    all.dedup();
    let all = Arc::new(all);
    *kept = Some((stamps, Arc::clone(&all)));
    all
}

/// Every death in every store under `<out>/combatlogs`, oldest first.
pub fn load(out: &Path) -> Vec<Death> {
    let mut all = Vec::new();
    for entry in fs::read_dir(out.join(DIR)).into_iter().flatten().flatten() {
        let path = entry.path();
        if path.extension().and_then(|e| e.to_str()) != Some(STORE_EXT) {
            continue;
        }
        if let Some(r) = fs::read_to_string(&path)
            .ok()
            .and_then(|t| Record::parse(&t))
        {
            all.extend(r.deaths);
        }
    }
    all.sort_by_key(|d| (d.ms, d.instance, d.npc, d.x, d.y));
    all.dedup();
    all
}

fn read_log(
    path: &Path,
    begin: u64,
    aligned: bool,
    deaths: Option<&mut DeathScan>,
    fights: Option<&mut FightScan>,
) -> std::io::Result<u64> {
    let mut file = File::open(path)?;
    file.seek(SeekFrom::Start(begin))?;
    let mut reader = BufReader::with_capacity(1 << 20, file);
    let mut start = begin;
    if begin > 0 && !aligned {
        let mut skipped = Vec::new();
        start += reader.read_until(b'\n', &mut skipped)? as u64;
    }
    scan(reader, start, deaths, fights)
}

fn read_copy(
    path: &Path,
    deaths: Option<&mut DeathScan>,
    fights: Option<&mut FightScan>,
) -> std::io::Result<u64> {
    let decoder = zstd::stream::read::Decoder::new(File::open(path)?)?;
    scan(
        BufReader::with_capacity(1 << 20, decoder),
        0,
        deaths,
        fights,
    )
}

fn scan(
    mut reader: impl BufRead,
    start: u64,
    mut deaths: Option<&mut DeathScan>,
    mut fights: Option<&mut FightScan>,
) -> std::io::Result<u64> {
    let mut at = start;
    let mut buf = Vec::new();
    let mut clock = Clock::default();
    loop {
        buf.clear();
        let n = reader.read_until(b'\n', &mut buf)?;
        if n == 0 || buf.last() != Some(&b'\n') {
            return Ok(at);
        }
        let line_at = at;
        at += n as u64;
        let text = String::from_utf8_lossy(&buf);
        let line = text.trim_end();
        let deaths_now = deaths.as_deref_mut().filter(|d| line_at >= d.from);
        let fights_now = fights.as_deref_mut().filter(|f| line_at >= f.from);
        let wants_deaths = deaths_now.is_some() && line.contains("Creature-");
        if !wants_deaths && fights_now.is_none() {
            continue;
        }
        let Some((stamp, rest)) = line.split_once("  ") else {
            continue;
        };
        let fields = split_fields(rest);
        if let Some(d) = deaths_now
            && wants_deaths
        {
            if d.seen.len() > MAX_TRACKED {
                d.seen.clear();
            }
            note_line(
                stamp,
                &fields,
                line_at >= d.resume,
                &mut clock,
                &mut d.seen,
                d.found,
            );
        }
        if let Some(f) = fights_now
            && let Some(ms) = clock.ms(stamp)
        {
            f.builder.feed(line_at, ms, &fields);
        }
    }
}

fn note_line(
    stamp: &str,
    f: &[&str],
    record: bool,
    clock: &mut Clock,
    seen: &mut HashMap<String, (i64, i64)>,
    found: &mut Vec<Death>,
) {
    if f.first() == Some(&"UNIT_DIED") {
        let (Some(guid), Some(flags)) = (f.get(5), f.get(7)) else {
            return;
        };
        let place = seen.remove(*guid);
        let Some((instance, npc)) = creature(guid) else {
            return;
        };
        if let Some((x, y)) = place
            && record
            && hostile_npc(flags)
            && let Some(ms) = clock.ms(stamp)
        {
            found.push(Death {
                ms,
                instance,
                npc,
                x,
                y,
            });
        }
        return;
    }
    let Some(info) = (FIRST_INFO_FIELD..f.len()).find(|i| f[*i].starts_with("Creature-")) else {
        return;
    };
    let (Some(x), Some(y)) = (
        f.get(info + POSITION_AFTER_INFO_GUID)
            .and_then(|v| tenths(v)),
        f.get(info + POSITION_AFTER_INFO_GUID + 1)
            .and_then(|v| tenths(v)),
    ) else {
        return;
    };
    if creature(f[info]).is_some_and(|(instance, _)| instance >= FIRST_INSTANCE_MAP) {
        match seen.get_mut(f[info]) {
            Some(at) => *at = (x, y),
            None => {
                seen.insert(f[info].to_string(), (x, y));
            }
        }
    }
}

fn creature(guid: &str) -> Option<(i64, i64)> {
    let mut p = guid.split('-');
    if p.next()? != "Creature" {
        return None;
    }
    p.next()?;
    p.next()?;
    let instance = p.next()?.parse().ok()?;
    p.next()?;
    let npc = p.next()?.parse().ok()?;
    Some((instance, npc))
}

fn hostile_npc(flags: &str) -> bool {
    i64::from_str_radix(flags.trim_start_matches("0x"), 16)
        .is_ok_and(|f| f & CONTROLLED_BY_SERVER != 0 && f & HOSTILE_OR_NEUTRAL != 0)
}
