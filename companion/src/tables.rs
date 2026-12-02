//! Relational CSV tables per character (`<Name-Surname>/tables/`), rebuilt in
//! full on each export: every event with its place and context tags, the
//! session list, name lines, the SC/WS numbers and the loot tables, per
//! docs/FORMAT.md "Companion output". The place, the tags and the loot rule
//! are derived here exactly as the "Context" section defines them.

use crate::archive::Event;
use crate::dungeons;
use crate::events;
use crate::legacy;
use crate::loot::{self, LootBook};
use crate::talents;
use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::{BufWriter, Write};
use std::path::Path;

/// A WS/SC value as an integer: a plain number as is, or money written with
/// `|T...|t` coin icon escapes — amounts in order gold, silver, copper, the
/// icon after each — read into copper.
pub fn stat_number(v: &str) -> Option<i64> {
    if let Ok(n) = v.parse::<i64>() {
        return Some(n);
    }
    // The Statistics panel shows "--" for a statistic that has never counted.
    if v.trim() == "--" {
        return Some(0);
    }
    let mut total = 0i64;
    let mut pending = 0i64;
    let mut bare = false;
    let mut any = false;
    for tok in v.split_whitespace() {
        // The client writes "98|TInterface\MoneyFrame\UI-GoldIcon:0:0:2:0|t":
        // the amount and its coin icon in one token.
        let (amount, icon) = tok.split_at(tok.find("|T").unwrap_or(tok.len()));
        if !amount.is_empty() {
            // Large amounts may be grouped ("1,234" or "1.234").
            let digits: String = amount.chars().filter(|c| !matches!(c, ',' | '.')).collect();
            match digits.parse::<i64>() {
                Ok(n) => {
                    pending = n;
                    bare = true;
                }
                // An amount we cannot read beside a coin icon: no number rather than a wrong one.
                Err(_) if !icon.is_empty() => return None,
                Err(_) => continue,
            }
        }
        if !icon.is_empty() {
            let tok = icon;
            let mult = if tok.contains("GoldIcon") {
                10_000
            } else if tok.contains("SilverIcon") {
                100
            } else if tok.contains("CopperIcon") {
                1
            } else {
                continue;
            };
            total += pending * mult;
            pending = 0;
            bare = false;
            any = true;
        }
    }
    (any && !bare).then_some(total)
}

/// The value without its `|T...|t` escapes.
pub fn plain_value(v: &str) -> String {
    let mut out = String::new();
    let mut rest = v;
    while let Some(i) = rest.find("|T") {
        out.push_str(&rest[..i]);
        rest = match rest[i..].find("|t") {
            Some(j) => &rest[i + j + 2..],
            None => "",
        };
    }
    out.push_str(rest);
    out
}

/// One CSV line, RFC 4180 quoting: fields with comma, quote or newline are
/// wrapped in quotes and inner quotes are doubled.
pub(crate) fn csv(fields: &[String]) -> String {
    let mut line = String::new();
    for (i, f) in fields.iter().enumerate() {
        if i > 0 {
            line.push(',');
        }
        push_field(&mut line, f);
    }
    line.push('\n');
    line
}

fn needs_quotes(f: &str) -> bool {
    f.bytes().any(|b| matches!(b, b',' | b'"' | b'\n' | b'\r'))
}

fn push_quoted(out: &mut String, f: &str) {
    for (i, part) in f.split('"').enumerate() {
        if i > 0 {
            out.push_str("\"\"");
        }
        out.push_str(part);
    }
}

fn push_field(out: &mut String, f: &str) {
    if needs_quotes(f) {
        out.push('"');
        push_quoted(out, f);
        out.push('"');
    } else {
        out.push_str(f);
    }
}

fn push_int(out: &mut String, n: i64) {
    let mut digits = [0u8; 20];
    let mut at = digits.len();
    let mut rest = n.unsigned_abs();
    loop {
        at -= 1;
        digits[at] = b'0' + (rest % 10) as u8;
        rest /= 10;
        if rest == 0 {
            break;
        }
    }
    if n < 0 {
        out.push('-');
    }
    out.extend(digits[at..].iter().map(|&d| char::from(d)));
}

fn push_joined(out: &mut String, fields: &[String], from: usize) {
    let rest = fields.get(from..).unwrap_or(&[]);
    if rest.iter().any(|f| needs_quotes(f)) {
        out.push('"');
        for (i, f) in rest.iter().enumerate() {
            if i > 0 {
                out.push('\t');
            }
            push_quoted(out, f);
        }
        out.push('"');
    } else {
        for (i, f) in rest.iter().enumerate() {
            if i > 0 {
                out.push('\t');
            }
            out.push_str(f);
        }
    }
}

fn field(e: &Event, i: usize) -> String {
    e.fields.get(i).cloned().unwrap_or_default()
}

fn field_ref(e: &Event, i: usize) -> &str {
    e.fields.get(i).map_or("", String::as_str)
}

struct SessionRec {
    start: i64,
    end: i64,
    ended: bool,
    build: String,
    class: String,
    race: String,
    level_start: String,
    level_end: String,
    events: u64,
}

struct PendingFile {
    tmp: std::path::PathBuf,
    live: bool,
}

impl PendingFile {
    fn new(tmp: std::path::PathBuf) -> Self {
        Self { tmp, live: true }
    }

    fn replace(&mut self, dest: &Path) -> std::io::Result<()> {
        fs::rename(&self.tmp, dest)?;
        self.live = false;
        Ok(())
    }
}

impl Drop for PendingFile {
    fn drop(&mut self) {
        if self.live {
            let _ = fs::remove_file(&self.tmp);
        }
    }
}

/// Write the tables for one character's events (every payload, in time order)
/// into `dir`. `me` is the character's own Name-Surname. `events_csv` writes
/// `events.csv` too.
pub fn write_char_tables(
    events: &[Event],
    me: &str,
    dir: &Path,
    creatures: &HashMap<String, String>,
    events_csv: bool,
) -> std::io::Result<()> {
    fs::create_dir_all(dir)?;

    // Pass 1: sessions, name lines, and W movement intervals. A W line is
    // written when the stretch ends, so its interval runs from its time
    // minus its seconds to its time.
    let mut sessions: Vec<SessionRec> = Vec::new();
    let mut names: Vec<(char, String, String)> = Vec::new();
    let mut seen: HashSet<(char, String, String)> = HashSet::new();
    let mut walks: Vec<(i64, i64, &'static str)> = Vec::new();
    let mut cur: Option<usize> = None;
    for e in events {
        match e.code.as_str() {
            "S" => {
                sessions.push(SessionRec {
                    start: e.ms,
                    end: e.ms,
                    ended: false,
                    build: field(e, 0),
                    class: field(e, 1),
                    race: field(e, 2),
                    level_start: field(e, 3),
                    level_end: field(e, 3),
                    events: 0,
                });
                cur = Some(sessions.len() - 1);
            }
            "ES" => {
                if let Some(i) = cur {
                    sessions[i].ended = true;
                }
                cur = None;
            }
            "L" => {
                if let Some(i) = cur {
                    sessions[i].level_end = field(e, 0);
                }
            }
            "W" => {
                let tag = match field(e, 0).as_str() {
                    "f" => "running",
                    "w" => "walking",
                    "m" => "mounted",
                    "s" => "swimming",
                    "a" => "flying",
                    _ => "",
                };
                if !tag.is_empty() {
                    let secs: i64 = field(e, 2).parse().unwrap_or(0);
                    walks.push((e.ms - secs * 1000, e.ms, tag));
                }
            }
            _ => {}
        }
        if let Some((kind, id, name)) = name_line(e)
            && seen.insert((kind, id.clone(), name.clone()))
        {
            names.push((kind, id, name));
        }
        if let Some(i) = cur {
            let s = &mut sessions[i];
            s.end = s.end.max(e.ms);
            s.events += 1;
        }
    }

    // Pass 2: every event row with the tags on at its moment. Movement tags
    // come from the intervals collected above, swept in start order with an
    // active list, since events and interval ends interleave.
    walks.sort_by_key(|w| w.0);
    let mut wi = 0usize;
    let mut active: Vec<(i64, i64, &'static str)> = Vec::new();

    let (mut combat, mut group, mut resting) = (false, false, false);
    let (mut afk, mut dead, mut camp) = (false, false, false);
    let (mut dnd, mut night, mut follow) = (false, false, false);
    let mut ghost = false;
    let (mut profession, mut taxi, mut instance, mut boss) = (false, false, false, false);
    let (mut saved, mut trading) = (false, false);
    let (mut bg, mut arena) = (false, false);
    let mut cinematic = false;
    // Interaction types of the NPC and object windows open now (NW).
    let mut windows: HashSet<String> = HashSet::new();
    // Crafting runs from a CB to its CR/CS, or 10 s after the CB.
    let mut craft_until: Option<i64> = None;
    let (mut cur, mut sess_count) = (None::<usize>, 0usize);
    let mut z: Option<[&str; 4]> = None;
    let mut p: Option<[&str; 2]> = None;

    let mut book = LootBook::new(me);

    let mut pending = None;
    let mut ev_rows = None;
    if events_csv {
        let file = PendingFile::new(dir.join("events.csv.tmp"));
        let mut w = BufWriter::with_capacity(1 << 20, fs::File::create(&file.tmp)?);
        w.write_all(
            b"ms,session,code,f1,f2,f3,f4,f5,f6,f7,f8,f9,f10,f11,f12,map,instance,zone,subzone,x,y,tags,loot_rule,loot_threshold,group_size\n",
        )?;
        pending = Some(file);
        ev_rows = Some(w);
    }
    let mut stat_rows = String::from("ms,session,key,value,reason\n");
    let mut statistic_rows = String::from("ms,session,id,value,number\n");
    let mut row = String::with_capacity(512);

    for e in events {
        book.apply(e.ms, &e.code, &e.fields);
        match e.code.as_str() {
            "S" => {
                combat = false;
                group = false;
                resting = false;
                afk = false;
                dnd = false;
                night = false;
                follow = false;
                dead = false;
                ghost = false;
                camp = false;
                profession = false;
                taxi = false;
                instance = false;
                boss = false;
                saved = false;
                trading = false;
                bg = false;
                arena = false;
                cinematic = false;
                windows.clear();
                craft_until = None;
                cur = Some(sess_count);
                sess_count += 1;
            }
            "ES" => cur = None,
            "F" => combat = field_ref(e, 0) == "1",
            "GP" => group = field_ref(e, 0) == "1",
            "RS" => resting = field_ref(e, 0) == "1",
            "AFK" => afk = field_ref(e, 0) == "1",
            "DND" => dnd = field_ref(e, 0) == "1",
            "DLN" => night = field_ref(e, 0) == "0",
            "FW" => follow = field_ref(e, 0) == "1",
            "D" => {
                dead = true;
                ghost = false;
            }
            "R" => ghost = true,
            "U" => {
                dead = false;
                ghost = false;
            }
            "CP" => camp = field_ref(e, 0) == "1",
            "TS" => profession = field_ref(e, 0) == "1",
            "CB" => craft_until = Some(e.ms + 10_000),
            "CR" | "CS" => craft_until = None,
            "T" => taxi = field_ref(e, 0) == "1",
            "E" => boss = field_ref(e, 0) == "1",
            "IL" => saved = field_ref(e, 0) == "1",
            "TR" => trading = field_ref(e, 0) == "1",
            "CV" => cinematic = field_ref(e, 0) == "1",
            "NW" => {
                let kind = field(e, 1);
                if field_ref(e, 0) == "1" {
                    windows.insert(kind);
                } else {
                    windows.remove(&kind);
                }
            }
            "Z" => {
                let it = field_ref(e, 2);
                instance = !it.is_empty() && it != "none";
                bg = it == "pvp";
                arena = it == "arena";
                z = Some([
                    field_ref(e, 0),
                    field_ref(e, 1),
                    field_ref(e, 4),
                    field_ref(e, 5),
                ]);
            }
            "P" => p = Some([field_ref(e, 1), field_ref(e, 2)]),
            _ => {}
        }

        // Movement intervals active at this moment.
        active.retain(|w| w.1 > e.ms);
        while wi < walks.len() && walks[wi].0 <= e.ms {
            if walks[wi].1 > e.ms {
                active.push(walks[wi]);
            }
            wi += 1;
        }

        if let Some(w) = ev_rows.as_mut() {
            row.clear();
            push_int(&mut row, e.ms);
            row.push(',');
            if let Some(i) = cur {
                push_int(&mut row, i as i64);
            }
            row.push(',');
            push_field(&mut row, &e.code);
            for i in 0..11 {
                row.push(',');
                push_field(&mut row, field_ref(e, i));
            }
            row.push(',');
            push_joined(&mut row, &e.fields, 11);
            for f in z.unwrap_or([""; 4]).into_iter().chain(p.unwrap_or([""; 2])) {
                row.push(',');
                push_field(&mut row, f);
            }
            row.push(',');
            let mut first = true;
            let mut tag = |row: &mut String, on: bool, name: &str| {
                if on {
                    if !first {
                        row.push('|');
                    }
                    first = false;
                    row.push_str(name);
                }
            };
            tag(&mut row, combat, "combat");
            tag(&mut row, group, "group");
            tag(&mut row, resting, "resting");
            tag(&mut row, afk, "afk");
            tag(&mut row, dnd, "dnd");
            tag(&mut row, night, "night");
            tag(&mut row, follow, "follow");
            tag(&mut row, dead, "dead");
            tag(&mut row, ghost, "ghost");
            tag(&mut row, camp, "camp");
            tag(&mut row, profession, "profession");
            tag(&mut row, craft_until.is_some_and(|u| e.ms <= u), "crafting");
            tag(&mut row, taxi, "taxi");
            tag(&mut row, instance, "instance");
            tag(&mut row, bg, "bg");
            tag(&mut row, arena, "arena");
            tag(&mut row, boss, "boss");
            tag(&mut row, saved, "saved");
            tag(&mut row, !windows.is_empty(), "window");
            tag(&mut row, trading, "trade");
            tag(&mut row, cinematic, "cinematic");
            for w in &active {
                tag(&mut row, true, w.2);
            }
            let rule = book.rule();
            row.push(',');
            push_field(&mut row, &rule.method);
            row.push(',');
            push_field(&mut row, &rule.threshold);
            row.push(',');
            if rule.size > 0 {
                push_int(&mut row, i64::from(rule.size));
            }
            row.push('\n');
            w.write_all(row.as_bytes())?;
        }

        match e.code.as_str() {
            "SC" | "SX" => {
                row.clear();
                push_int(&mut row, e.ms);
                row.push(',');
                if let Some(i) = cur {
                    push_int(&mut row, i as i64);
                }
                for i in [1, 2, 0] {
                    row.push(',');
                    push_field(&mut row, field_ref(e, i));
                }
                row.push('\n');
                stat_rows.push_str(&row);
            }
            "WS" => {
                row.clear();
                push_int(&mut row, e.ms);
                row.push(',');
                if let Some(i) = cur {
                    push_int(&mut row, i as i64);
                }
                for i in [0, 1] {
                    row.push(',');
                    push_field(&mut row, field_ref(e, i));
                }
                row.push(',');
                if let Some(n) = stat_number(field_ref(e, 1)) {
                    push_int(&mut row, n);
                }
                row.push('\n');
                statistic_rows.push_str(&row);
            }
            _ => {}
        }
    }
    if let (Some(mut w), Some(mut file)) = (ev_rows, pending) {
        w.flush()?;
        drop(w);
        file.replace(&dir.join("events.csv"))?;
    }

    let mut session_rows = String::from(
        "session,start_ms,end_ms,ended,build,class,race,level_start,level_end,events\n",
    );
    for (i, s) in sessions.iter().enumerate() {
        session_rows.push_str(&csv(&[
            i.to_string(),
            s.start.to_string(),
            s.end.to_string(),
            if s.ended { "1".into() } else { "0".into() },
            s.build.clone(),
            s.class.clone(),
            s.race.clone(),
            s.level_start.clone(),
            s.level_end.clone(),
            s.events.to_string(),
        ]));
    }

    let mut name_rows = String::from("kind,id,name\n");
    for (kind, id, name) in &names {
        name_rows.push_str(&csv(&[kind.to_string(), id.clone(), name.clone()]));
    }

    let mut name_map: HashMap<String, String> = names
        .iter()
        .map(|(kind, id, name)| (events::name_key(*kind, id), name.clone()))
        .collect();
    crate::wdb::fill(&mut name_map, creatures);
    fs::write(
        dir.join("drops.csv"),
        loot::drops_csv(&book.drop_rows(&name_map)),
    )?;
    let dungeons = dungeons::build(
        me,
        events
            .iter()
            .map(|e| (e.ms, e.code.as_str(), e.fields.as_slice())),
        &name_map,
        &HashMap::new(),
    );
    fs::write(dir.join("dungeon_runs.csv"), dungeons::runs_csv(&dungeons))?;
    fs::write(
        dir.join("attribution.csv"),
        loot::attribution_csv(&book.attribution_rows()),
    )?;
    fs::write(dir.join("sessions.csv"), session_rows)?;
    fs::write(dir.join("names.csv"), name_rows)?;
    fs::write(dir.join("stats.csv"), stat_rows)?;
    fs::write(dir.join("statistics.csv"), statistic_rows)?;
    fs::write(dir.join("talents.csv"), talents::from_events(events).csv())?;
    fs::write(dir.join("legacy.csv"), legacy::from_events(events).csv())?;
    Ok(())
}

/// The name-defining codes with the kind of name each sets: N, SN, IN, CN,
/// QN, KN, WN, AN, GN, FN, BN, TN, TY.
fn name_line(e: &Event) -> Option<(char, String, String)> {
    let kind = events::name_kind(&e.code)?;
    let id = e.fields.first()?;
    let name = e.fields.get(1)?;
    Some((kind, id.clone(), name.clone()))
}
