//! The dungeon catalog and floor pictures, read at run time from the OpenMap addon the player has
//! installed (MIT, https://github.com/openmap-world/openmap). Nothing of the addon is copied into this
//! repository: its tables are parsed in place and each floor is cut from its tiles into the app's
//! data folder. The art is Blizzard's, or drawn by players who let OpenMap use it.
//!
//! This module knows nothing of Tauri.

use crate::openmap::{self, Image, Install};
use serde::Serialize;
use std::collections::HashMap;
use std::fs;
use std::path::{Path, PathBuf};

/// Bumped when the cutting or the look changes, so pictures made by an older one are not reused.
const CUT: u32 = 1;
const CACHE: &str = "openmap-dungeons";
const TILE: usize = 256;
const COLS: usize = 4;
const ROWS: usize = 3;
const PIC_W: usize = 1002;
const PIC_H: usize = 668;
const DARK_LOW: [f32; 3] = [20.0, 20.0, 22.0];
const DARK_HIGH: [f32; 3] = [196.0, 194.0, 204.0];
const COLOUR_KEPT: f32 = 0.3;
const GAMMA: f32 = 1.25;
const MAX_DEPTH: usize = 12;

// ---------------------------------------------------------------- Lua tables

#[derive(Debug, Clone, Default)]
enum Lua {
    #[default]
    Nil,
    Bool(bool),
    Num(f64),
    Str(String),
    Table(Table),
}

#[derive(Debug, Clone, Default)]
struct Table {
    items: Vec<Lua>,
    keyed: Vec<(Key, Lua)>,
}

#[derive(Debug, Clone, PartialEq)]
enum Key {
    Num(i64),
    Str(String),
}

static NIL: Lua = Lua::Nil;

impl Lua {
    fn num(&self) -> Option<f64> {
        match self {
            Lua::Num(n) => Some(*n),
            _ => None,
        }
    }

    fn str(&self) -> Option<&str> {
        match self {
            Lua::Str(s) => Some(s),
            _ => None,
        }
    }

    fn table(&self) -> Option<&Table> {
        match self {
            Lua::Table(t) => Some(t),
            _ => None,
        }
    }
}

impl Table {
    fn at(&self, i: usize) -> &Lua {
        self.items.get(i).unwrap_or(&NIL)
    }

    fn get(&self, key: &Key) -> Option<&Lua> {
        self.keyed.iter().find(|(k, _)| k == key).map(|(_, v)| v)
    }

    fn by_num(&self, n: i64) -> Option<&Lua> {
        self.get(&Key::Num(n))
    }

    fn by_str(&self, s: &str) -> Option<&Lua> {
        self.get(&Key::Str(s.to_string()))
    }
}

struct Parser<'a> {
    s: &'a [u8],
    i: usize,
}

impl Parser<'_> {
    fn peek(&self) -> Option<u8> {
        self.s.get(self.i).copied()
    }

    fn skip(&mut self) {
        loop {
            match self.peek() {
                Some(b) if b.is_ascii_whitespace() => self.i += 1,
                Some(b'-') if self.s.get(self.i + 1) == Some(&b'-') => {
                    while self.peek().is_some_and(|b| b != b'\n') {
                        self.i += 1;
                    }
                }
                _ => return,
            }
        }
    }

    fn eat(&mut self, b: u8) -> Option<()> {
        self.skip();
        (self.peek() == Some(b)).then(|| self.i += 1)
    }

    fn ident(&mut self) -> Option<String> {
        let start = self.i;
        while self
            .peek()
            .is_some_and(|b| b.is_ascii_alphanumeric() || b == b'_')
        {
            self.i += 1;
        }
        (self.i > start).then(|| String::from_utf8_lossy(&self.s[start..self.i]).into_owned())
    }

    fn string(&mut self, quote: u8) -> Option<String> {
        self.i += 1;
        let mut out = Vec::new();
        loop {
            let b = self.peek()?;
            self.i += 1;
            match b {
                b if b == quote => break,
                b'\\' => {
                    let n = self.peek()?;
                    self.i += 1;
                    out.push(match n {
                        b'n' => b'\n',
                        b't' => b'\t',
                        other => other,
                    });
                }
                other => out.push(other),
            }
        }
        Some(String::from_utf8_lossy(&out).into_owned())
    }

    fn number(&mut self) -> Option<f64> {
        let start = self.i;
        if self.peek() == Some(b'-') {
            self.i += 1;
        }
        while self
            .peek()
            .is_some_and(|b| b.is_ascii_digit() || matches!(b, b'.' | b'e' | b'E' | b'+' | b'-'))
        {
            self.i += 1;
        }
        std::str::from_utf8(&self.s[start..self.i])
            .ok()?
            .parse()
            .ok()
    }

    fn primary(&mut self, depth: usize) -> Option<Lua> {
        self.skip();
        match self.peek()? {
            b'{' => self.table(depth + 1).map(Lua::Table),
            q @ (b'"' | b'\'') => self.string(q).map(Lua::Str),
            b if b.is_ascii_digit() || b == b'-' || b == b'.' => self.number().map(Lua::Num),
            b if b.is_ascii_alphabetic() || b == b'_' => Some(match self.ident()?.as_str() {
                "true" => Lua::Bool(true),
                "false" => Lua::Bool(false),
                "nil" => Lua::Nil,
                _ => Lua::Str(String::new()),
            }),
            _ => None,
        }
    }

    fn value(&mut self, depth: usize) -> Option<Lua> {
        let mut v = self.primary(depth)?;
        loop {
            self.skip();
            if self.s.get(self.i..self.i + 2) != Some(b"..") {
                return Some(v);
            }
            self.i += 2;
            let next = self.primary(depth)?;
            v = match (v, next) {
                (Lua::Str(mut a), Lua::Str(b)) => {
                    a.push_str(&b);
                    Lua::Str(a)
                }
                _ => return None,
            };
        }
    }

    fn table(&mut self, depth: usize) -> Option<Table> {
        if depth > MAX_DEPTH {
            return None;
        }
        self.eat(b'{')?;
        let mut t = Table::default();
        loop {
            self.skip();
            match self.peek()? {
                b'}' => {
                    self.i += 1;
                    return Some(t);
                }
                b',' | b';' => self.i += 1,
                b'[' => {
                    self.i += 1;
                    let key = match self.value(depth)? {
                        Lua::Num(n) => Key::Num(n as i64),
                        Lua::Str(s) => Key::Str(s),
                        _ => return None,
                    };
                    self.eat(b']')?;
                    self.eat(b'=')?;
                    let v = self.value(depth)?;
                    t.keyed.push((key, v));
                }
                b if b.is_ascii_alphabetic() || b == b'_' => {
                    let at = self.i;
                    let name = self.ident()?;
                    self.skip();
                    if self.peek() == Some(b'=') && self.s.get(self.i + 1) != Some(&b'=') {
                        self.i += 1;
                        let v = self.value(depth)?;
                        t.keyed.push((Key::Str(name), v));
                    } else {
                        self.i = at;
                        t.items.push(self.value(depth)?);
                    }
                }
                _ => t.items.push(self.value(depth)?),
            }
        }
    }
}

/// The table an addon file assigns to `marker`, e.g. `ns.MapPlaces`.
fn table_after(text: &str, marker: &str) -> Option<Table> {
    let from = text.find(marker)? + marker.len();
    let open = text[from..].find('{')? + from;
    Parser {
        s: text.as_bytes(),
        i: open,
    }
    .table(0)
}

// ---------------------------------------------------------------- catalog

#[derive(Serialize, Clone, Debug, Default)]
pub struct Catalog {
    pub version: String,
    pub dungeons: Vec<CatDungeon>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct CatDungeon {
    pub instance: i64,
    pub name: String,
    pub raid: bool,
    pub min_level: i64,
    pub max_level: i64,
    pub wings: Vec<Wing>,
    /// In the game's order.
    pub bosses: Vec<String>,
    pub floors: Vec<Floor>,
}

#[derive(Serialize, Clone, Debug, Default)]
pub struct Wing {
    pub name: String,
    pub min_level: i64,
    pub max_level: i64,
}

#[derive(Clone, Debug)]
enum Tile {
    Blp(u64),
    Tga(&'static str, String),
}

#[derive(Serialize, Clone, Debug)]
pub struct Floor {
    pub name: String,
    /// `blizzard`, `drawn` or `minimap`.
    pub source: &'static str,
    pub wing: Option<String>,
    pub credit: Option<String>,
    /// East, south and the yards across of the 1002 px picture; kill places can be placed on floors that have it.
    pub yards: Option<[f64; 3]>,
    pub bosses: Vec<Pin>,
    #[serde(skip)]
    tiles: Vec<Tile>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Pin {
    pub name: String,
    pub x: f64,
    pub y: f64,
}

fn read(inst: &Install, name: &str) -> Option<String> {
    let bytes = fs::read(inst.addon_file(&format!("Data/Forever/{name}.lua"))).ok()?;
    Some(String::from_utf8_lossy(&bytes).into_owned())
}

fn dungeon_name(names: &[&str]) -> String {
    let first = names.first().copied().unwrap_or_default();
    if names.len() < 2 {
        return first.to_string();
    }
    let prefix = |n: &str| n.split_once(" - ").map(|(p, _)| p.to_string());
    if let Some(p) = prefix(first)
        && names.iter().all(|n| prefix(n).as_deref() == Some(&p))
    {
        return p;
    }
    let bare: Vec<&str> = names
        .iter()
        .map(|n| {
            n.strip_prefix("Lower ")
                .or_else(|| n.strip_prefix("Upper "))
                .unwrap_or(n)
        })
        .collect();
    if bare.iter().all(|n| *n == bare[0]) {
        return bare[0].to_string();
    }
    first.to_string()
}

fn pins(bosses: Option<&Table>, floor: usize) -> Vec<Pin> {
    let Some(t) = bosses else { return Vec::new() };
    t.keyed
        .iter()
        .filter_map(|(k, v)| {
            let (Key::Str(name), Lua::Table(p)) = (k, v) else {
                return None;
            };
            let at = p.at(0).num()? as usize;
            (at == floor).then_some(())?;
            Some(Pin {
                name: name.clone(),
                x: p.at(1).num()?,
                y: p.at(2).num()?,
            })
        })
        .collect()
}

fn floors_of(
    list: Option<&Lua>,
    source: &'static str,
    dir: &'static str,
    bosses: Option<&Table>,
    whole: &str,
) -> Vec<Floor> {
    let Some(list) = list.and_then(Lua::table) else {
        return Vec::new();
    };
    let many = list.items.len() > 1;
    list.items
        .iter()
        .enumerate()
        .filter_map(|(i, f)| {
            let f = f.table()?;
            let tiles: Vec<Tile> = f
                .by_str("tiles")?
                .table()?
                .items
                .iter()
                .map(|t| match t {
                    Lua::Num(n) => Some(Tile::Blp(*n as u64)),
                    Lua::Str(s) => Some(Tile::Tga(dir, s.clone())),
                    _ => None,
                })
                .collect::<Option<_>>()?;
            if tiles.len() != COLS * ROWS {
                return None;
            }
            let text = |k: &str| f.by_str(k).and_then(Lua::str).map(str::to_string);
            let yards = f
                .by_str("yards")
                .and_then(Lua::table)
                .and_then(|y| Some([y.at(0).num()?, y.at(1).num()?, y.at(2).num()?]));
            Some(Floor {
                name: text("name").unwrap_or_else(|| {
                    if many {
                        format!("Floor {}", i + 1)
                    } else {
                        whole.to_string()
                    }
                }),
                source,
                wing: text("wing"),
                credit: text("credit"),
                yards,
                bosses: pins(bosses, i + 1),
                tiles,
            })
        })
        .collect()
}

/// The dungeons OpenMap knows, each with its floors; `None` when its dungeon tables are not there.
pub fn load(inst: &Install) -> Option<Catalog> {
    let places = table_after(&read(inst, "Places")?, "ns.MapPlaces")?;
    let blizzard = read(inst, "DungeonMaps").and_then(|t| table_after(&t, "ns.MapDungeonMaps"));
    let drawn = read(inst, "DungeonDrawn").and_then(|t| table_after(&t, "ns.MapDungeonDrawn"));
    let minimap =
        read(inst, "DungeonMinimap").and_then(|t| table_after(&t, "ns.MapDungeonMinimap"));
    let pinned = read(inst, "DungeonBosses").and_then(|t| table_after(&t, "ns.MapDungeonBosses"));
    let boss_names = places.by_str("bosses").and_then(Lua::table);

    let mut order: Vec<i64> = Vec::new();
    let mut entries: HashMap<i64, Vec<&Table>> = HashMap::new();
    for e in places.by_str("instances")?.table()?.items.iter() {
        let Some(list) = e.table().map(|t| t.at(3)).and_then(Lua::table) else {
            continue;
        };
        for w in &list.items {
            let Some(w) = w.table() else { continue };
            let id = w.at(0).num().unwrap_or(0.0) as i64;
            if id == 0 {
                continue;
            }
            if !entries.contains_key(&id) {
                order.push(id);
            }
            entries.entry(id).or_default().push(w);
        }
    }

    let mut dungeons = Vec::new();
    for id in order {
        let rows = &entries[&id];
        let names: Vec<&str> = rows.iter().filter_map(|w| w.at(1).str()).collect();
        let name = dungeon_name(&names);
        let level = |w: &Table, i: usize| w.at(i).num().unwrap_or(0.0) as i64;
        let wings: Vec<Wing> = if rows.len() > 1 {
            rows.iter()
                .map(|w| {
                    let full = w.at(1).str().unwrap_or_default();
                    Wing {
                        name: full
                            .split_once(" - ")
                            .map_or(full, |(_, wing)| wing)
                            .to_string(),
                        min_level: level(w, 3),
                        max_level: level(w, 4),
                    }
                })
                .collect()
        } else {
            Vec::new()
        };
        let bosses: Vec<String> = boss_names
            .and_then(|b| b.by_num(id))
            .and_then(Lua::table)
            .map(|t| {
                t.items
                    .iter()
                    .filter_map(|b| b.str().map(str::to_string))
                    .collect()
            })
            .unwrap_or_default();

        let pins_of = |key: &Key| {
            pinned
                .as_ref()
                .and_then(|p| p.get(key))
                .and_then(Lua::table)
        };
        let mut floors = floors_of(
            blizzard.as_ref().and_then(|b| b.by_num(id)),
            "blizzard",
            "MapTile",
            pins_of(&Key::Num(id)),
            &name,
        );
        if floors.is_empty() {
            floors = floors_of(
                drawn.as_ref().and_then(|d| d.by_num(id)),
                "drawn",
                "MapDungeonDrawn",
                pins_of(&Key::Num(id)),
                &name,
            );
        }
        floors.extend(floors_of(
            minimap.as_ref().and_then(|m| m.by_num(id)),
            "minimap",
            "MapDungeonMinimap",
            pins_of(&Key::Str(format!("minimap:{id}"))),
            &name,
        ));

        dungeons.push(CatDungeon {
            instance: id,
            name,
            raid: rows.iter().any(|w| matches!(w.at(2), Lua::Bool(true))),
            min_level: rows.iter().map(|w| level(w, 3)).min().unwrap_or(0),
            max_level: rows.iter().map(|w| level(w, 4)).max().unwrap_or(0),
            wings,
            bosses,
            floors,
        });
    }
    Some(Catalog {
        version: inst.version.clone(),
        dungeons,
    })
}

// ---------------------------------------------------------------- pictures

fn decode_tga(file: &[u8]) -> Result<Image, String> {
    let bad = || "not an uncompressed 24 or 32-bit TGA".to_string();
    let head = file.get(..18).ok_or_else(bad)?;
    let (id_len, map, kind, bits, desc) = (head[0] as usize, head[1], head[2], head[16], head[17]);
    let w = u16::from_le_bytes([head[12], head[13]]) as usize;
    let h = u16::from_le_bytes([head[14], head[15]]) as usize;
    if map != 0
        || kind != 2
        || !(bits == 24 || bits == 32)
        || w == 0
        || h == 0
        || w > 4096
        || h > 4096
    {
        return Err(bad());
    }
    let step = bits as usize / 8;
    let data = file
        .get(18 + id_len..18 + id_len + w * h * step)
        .ok_or_else(bad)?;
    let top_first = desc & 0x20 != 0;
    let mut px = vec![255u8; w * h * 4];
    for y in 0..h {
        let src = if top_first { y } else { h - 1 - y };
        for x in 0..w {
            let p = &data[(src * w + x) * step..][..step];
            let o = (y * w + x) * 4;
            px[o] = p[2];
            px[o + 1] = p[1];
            px[o + 2] = p[0];
            if step == 4 {
                px[o + 3] = p[3];
            }
        }
    }
    Ok(Image { w, h, px })
}

fn tile_image(inst: &Install, t: &Tile) -> Result<Image, String> {
    let (path, tga) = match t {
        Tile::Blp(id) => (format!("Media/Textures/Forever/MapTile/{id}.blp"), false),
        Tile::Tga(dir, stem) => (format!("Media/Textures/Forever/{dir}/{stem}.tga"), true),
    };
    let bytes = fs::read(inst.addon_file(&path)).map_err(|e| e.to_string())?;
    let img = if tga {
        decode_tga(&bytes)?
    } else {
        openmap::decode_blp(&bytes, 0)?
    };
    if img.w != TILE || img.h != TILE {
        return Err("a tile that is not 256 px".into());
    }
    Ok(img)
}

fn darken(l: f32, c: [f32; 3], alpha: f32) -> [u8; 3] {
    let t = (l / 255.0).clamp(0.0, 1.0).powf(1.0 / GAMMA);
    let mut out = [0u8; 3];
    for k in 0..3 {
        let grey = DARK_LOW[k] + (DARK_HIGH[k] - DARK_LOW[k]) * t;
        let v = grey + COLOUR_KEPT * (c[k] - l);
        out[k] = (DARK_LOW[k] + (v - DARK_LOW[k]) * alpha)
            .clamp(0.0, 255.0)
            .round() as u8;
    }
    out
}

/// A floor's 12 tiles joined, cropped to 1002 x 668 and put in the dark look. The second value says
/// how many tiles loaded.
fn cut(inst: &Install, floor: &Floor) -> (Vec<u8>, usize) {
    let mut sheet = vec![0u8; COLS * TILE * ROWS * TILE * 4];
    let mut loaded = 0;
    for (i, t) in floor.tiles.iter().enumerate() {
        let (col, row) = (i % COLS, i / COLS);
        if let Ok(img) = tile_image(inst, t) {
            loaded += 1;
            for y in 0..TILE {
                let at = ((row * TILE + y) * COLS * TILE + col * TILE) * 4;
                sheet[at..at + TILE * 4].copy_from_slice(&img.px[y * TILE * 4..(y + 1) * TILE * 4]);
            }
        }
    }
    let mut rgb = Vec::with_capacity(PIC_W * PIC_H * 3);
    for y in 0..PIC_H {
        for x in 0..PIC_W {
            let p = &sheet[(y * COLS * TILE + x) * 4..][..4];
            let c = [p[0] as f32, p[1] as f32, p[2] as f32];
            let l = 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
            rgb.extend_from_slice(&darken(l, c, p[3] as f32 / 255.0));
        }
    }
    (rgb, loaded)
}

fn fingerprint(floor: &Floor) -> String {
    let mut h: u64 = 0xcbf29ce484222325;
    for t in &floor.tiles {
        let text = match t {
            Tile::Blp(id) => id.to_string(),
            Tile::Tga(dir, stem) => format!("{dir}/{stem}"),
        };
        for b in text.bytes().chain(std::iter::once(b',')) {
            h = (h ^ b as u64).wrapping_mul(0x100000001b3);
        }
    }
    format!("{:012x}", h & 0xffff_ffff_ffff)
}

fn cache_dir(inst: &Install, data: &Path) -> PathBuf {
    let version: String = inst
        .version
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '.' {
                c
            } else {
                '_'
            }
        })
        .collect();
    data.join(CACHE).join(format!("{version}-{CUT}"))
}

/// One floor's picture as WebP, from the cache when it is there, else cut now and cached. `None` when
/// the floor does not exist or none of its tiles would load.
pub fn floor_image(
    inst: &Install,
    data: &Path,
    catalog: &Catalog,
    instance: i64,
    floor: usize,
) -> Option<Vec<u8>> {
    let f = catalog
        .dungeons
        .iter()
        .find(|d| d.instance == instance)?
        .floors
        .get(floor)?;
    let dir = cache_dir(inst, data);
    let file = dir.join(format!("{instance}-{floor}-{}.webp", fingerprint(f)));
    if let Some(bytes) = openmap::cached(&file) {
        return Some(bytes);
    }
    let (rgb, loaded) = cut(inst, f);
    if loaded == 0 {
        return None;
    }
    let bytes = openmap::encode(&rgb, PIC_W as u32, PIC_H as u32);
    if loaded == f.tiles.len() {
        openmap::store(&dir, &file, &bytes);
    }
    Some(bytes)
}
