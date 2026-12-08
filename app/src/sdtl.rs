//! Reads a map detail file (SDTL version 1, written by `tools/terrain/detail.mjs`, which describes the format) into
//! the grids and the building mesh the Survey renderer (`survey.rs`) draws. The file comes from the network or from
//! a folder the player can write to, so every size is checked before it is used.
//!
//! World x runs north and y runs west, in yards. A grid is stored the way a sheet is drawn: row `r` runs south from
//! `origin_x` and column `c` runs east from `origin_y`, so cell `(r, c)` lies at `x = origin_x - r * cell`,
//! `y = origin_y - c * cell`.

use flate2::read::ZlibDecoder;
use serde::Deserialize;
use std::io::Read;

const MAGIC: &[u8; 4] = b"SDTL";
const VERSION: u32 = 1;
const MAX_PART: usize = 128 * 1024 * 1024;
const MAX_TOTAL: usize = 256 * 1024 * 1024;
const MAX_RATIO: usize = 1032;
const MAX_VARINT_SHIFT: u32 = 28;

#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Frame {
    pub x_north: f64,
    pub x_south: f64,
    pub y_west: f64,
    pub y_east: f64,
}

#[derive(Deserialize)]
struct Header {
    frame: Frame,
    parts: Parts,
}

#[derive(Deserialize)]
struct Parts {
    ground: GridMeta,
    water: GridMeta,
    own: GridMeta,
    buildings: BuildingMeta,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct GridMeta {
    columns: usize,
    rows: usize,
    cell: f64,
    origin_x: f64,
    origin_y: f64,
    base: f64,
    scale: f64,
    offset: usize,
    length: usize,
    raw: usize,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct BuildingMeta {
    vertices: usize,
    triangles: usize,
    origin_x: f64,
    origin_y: f64,
    cell_x: f64,
    cell_y: f64,
    offset_z: f64,
    scale_z: f64,
    offset: usize,
    length: usize,
    raw: usize,
}

/// A grid of 16-bit values: height is `base + value * scale`. In the water grid value 0 is dry and otherwise the
/// surface is `base + (value - 1) * scale`.
pub struct Grid16 {
    pub columns: usize,
    pub rows: usize,
    pub cell: f64,
    pub origin_x: f64,
    pub origin_y: f64,
    pub base: f64,
    pub scale: f64,
    pub values: Vec<u16>,
}

/// The share of each cell inside the sheet's own zone, `value / 255`.
pub struct OwnGrid {
    pub columns: usize,
    pub rows: usize,
    pub cell: f64,
    pub origin_x: f64,
    pub origin_y: f64,
    pub values: Vec<u8>,
}

/// Welded roof triangles: vertex `k` is at `x = origin_x - qx * cell_x`, `y = origin_y - qy * cell_y`,
/// `z = offset_z + qz * scale_z`, and every triangle faces up.
pub struct Buildings {
    pub origin_x: f64,
    pub origin_y: f64,
    pub cell_x: f64,
    pub cell_y: f64,
    pub offset_z: f64,
    pub scale_z: f64,
    pub coords: Vec<[u16; 3]>,
    pub indices: Vec<u32>,
}

pub struct Detail {
    pub frame: Frame,
    pub ground: Grid16,
    pub water: Grid16,
    pub own: OwnGrid,
    pub buildings: Buildings,
}

fn finite(values: &[f64]) -> bool {
    values.iter().all(|v| v.is_finite())
}

fn part_bytes<'a>(
    data: &'a [u8],
    name: &str,
    offset: usize,
    length: usize,
    raw: usize,
) -> Result<Vec<u8>, String> {
    let end = offset
        .checked_add(length)
        .filter(|&end| end <= data.len())
        .ok_or_else(|| format!("the {name} part lies outside the file"))?;
    let limit = if length == 0 {
        0
    } else {
        length.saturating_mul(MAX_RATIO).saturating_add(64)
    };
    if raw > MAX_PART || raw > limit {
        return Err(format!(
            "the {name} part declares a length its bytes cannot hold"
        ));
    }
    if length == 0 {
        return Ok(Vec::new());
    }
    let mut out = Vec::with_capacity(raw);
    let compressed: &'a [u8] = &data[offset..end];
    ZlibDecoder::new(compressed)
        .take(raw as u64 + 1)
        .read_to_end(&mut out)
        .map_err(|e| format!("the {name} part does not inflate: {e}"))?;
    if out.len() != raw {
        return Err(format!(
            "the {name} part inflates to {} bytes, not {raw}",
            out.len()
        ));
    }
    Ok(out)
}

fn zigzag(z: u16) -> u16 {
    let s = ((z >> 1) as i16) ^ -((z & 1) as i16);
    s as u16
}

fn grid16(meta: &GridMeta, raw: &[u8], what: &str) -> Result<Grid16, String> {
    let n = meta
        .columns
        .checked_mul(meta.rows)
        .filter(|&n| n > 0 && n.checked_mul(2) == Some(raw.len()))
        .ok_or_else(|| format!("the {what} grid does not match its data"))?;
    if !finite(&[
        meta.cell,
        meta.origin_x,
        meta.origin_y,
        meta.base,
        meta.scale,
    ]) || meta.cell <= 0.0
        || meta.scale <= 0.0
    {
        return Err(format!("the {what} grid has no cell size or scale"));
    }
    let columns = meta.columns;
    let mut values = vec![0u16; n];
    for r in 0..meta.rows {
        for c in 0..columns {
            let i = r * columns + c;
            let left = if c > 0 {
                values[i - 1]
            } else if r > 0 {
                values[i - columns]
            } else {
                0
            };
            let up = if r > 0 { values[i - columns] } else { left };
            let both = if r > 0 && c > 0 {
                values[i - columns - 1]
            } else {
                left
            };
            let z = u16::from(raw[i]) | (u16::from(raw[n + i]) << 8);
            values[i] = left
                .wrapping_add(up)
                .wrapping_sub(both)
                .wrapping_add(zigzag(z));
        }
    }
    Ok(Grid16 {
        columns,
        rows: meta.rows,
        cell: meta.cell,
        origin_x: meta.origin_x,
        origin_y: meta.origin_y,
        base: meta.base,
        scale: meta.scale,
        values,
    })
}

fn own_grid(meta: &GridMeta, raw: Vec<u8>) -> Result<OwnGrid, String> {
    let ok = meta
        .columns
        .checked_mul(meta.rows)
        .is_some_and(|n| n > 0 && n == raw.len());
    if !ok || !finite(&[meta.cell, meta.origin_x, meta.origin_y]) || meta.cell <= 0.0 {
        return Err("the own grid does not match its data".into());
    }
    Ok(OwnGrid {
        columns: meta.columns,
        rows: meta.rows,
        cell: meta.cell,
        origin_x: meta.origin_x,
        origin_y: meta.origin_y,
        values: raw,
    })
}

fn buildings(meta: &BuildingMeta, raw: &[u8]) -> Result<Buildings, String> {
    let n = meta.vertices;
    let planes = n
        .checked_mul(6)
        .ok_or("the buildings declare impossible counts")?;
    let index_count = meta
        .triangles
        .checked_mul(3)
        .ok_or("the buildings declare impossible counts")?;
    if planes
        .checked_add(index_count)
        .is_none_or(|need| need > raw.len())
        || (meta.triangles > 0 && n == 0)
        || !finite(&[
            meta.origin_x,
            meta.origin_y,
            meta.cell_x,
            meta.cell_y,
            meta.offset_z,
            meta.scale_z,
        ])
        || meta.cell_x <= 0.0
        || meta.cell_y <= 0.0
        || meta.scale_z <= 0.0
    {
        return Err("the buildings declare more than their data holds".into());
    }
    let mut coords = vec![[0u16; 3]; n];
    for axis in 0..3 {
        let mut before = 0u16;
        for (k, c) in coords.iter_mut().enumerate() {
            let z =
                u16::from(raw[axis * 2 * n + k]) | (u16::from(raw[(axis * 2 + 1) * n + k]) << 8);
            before = before.wrapping_add(zigzag(z));
            c[axis] = before;
        }
    }
    let mut indices = Vec::with_capacity(index_count);
    let mut at = planes;
    let mut next = 0u64;
    for _ in 0..index_count {
        let mut number = 0u64;
        let mut shift = 0u32;
        loop {
            let byte = *raw
                .get(at)
                .filter(|_| shift <= MAX_VARINT_SHIFT)
                .ok_or("the building indices end early")?;
            at += 1;
            number += u64::from(byte & 127) << shift;
            shift += 7;
            if byte & 128 == 0 {
                break;
            }
        }
        let vertex = next
            .checked_sub(number)
            .filter(|&v| v < n as u64)
            .ok_or("a building index is out of range")?;
        indices.push(vertex as u32);
        if number == 0 {
            next += 1;
        }
    }
    Ok(Buildings {
        origin_x: meta.origin_x,
        origin_y: meta.origin_y,
        cell_x: meta.cell_x,
        cell_y: meta.cell_y,
        offset_z: meta.offset_z,
        scale_z: meta.scale_z,
        coords,
        indices,
    })
}

/// Decodes the bytes of a detail file; an error says what is wrong with a file that is not a whole version 1 file.
pub fn decode(bytes: &[u8]) -> Result<Detail, String> {
    if bytes.len() < 12 || &bytes[..4] != MAGIC {
        return Err("not a map detail file".into());
    }
    let version = u32::from_le_bytes([bytes[4], bytes[5], bytes[6], bytes[7]]);
    if version != VERSION {
        return Err(format!("a map detail file of version {version}"));
    }
    let length = u32::from_le_bytes([bytes[8], bytes[9], bytes[10], bytes[11]]) as usize;
    let data_at = 12usize
        .checked_add(length)
        .filter(|&end| end <= bytes.len())
        .ok_or("a map detail file cut short")?;
    let header: Header = serde_json::from_slice(&bytes[12..data_at])
        .map_err(|e| format!("a map detail file with an unreadable header: {e}"))?;
    let f = &header.frame;
    if !finite(&[f.x_north, f.x_south, f.y_west, f.y_east])
        || f.x_north <= f.x_south
        || f.y_west <= f.y_east
    {
        return Err("a map detail file with an empty frame".into());
    }
    let p = &header.parts;
    let total = p
        .ground
        .raw
        .saturating_add(p.water.raw)
        .saturating_add(p.own.raw)
        .saturating_add(p.buildings.raw);
    if total > MAX_TOTAL {
        return Err("a map detail file that inflates to more than the app takes".into());
    }
    let data = &bytes[data_at..];
    let ground = part_bytes(
        data,
        "ground",
        p.ground.offset,
        p.ground.length,
        p.ground.raw,
    )?;
    let water = part_bytes(data, "water", p.water.offset, p.water.length, p.water.raw)?;
    let own = part_bytes(data, "own", p.own.offset, p.own.length, p.own.raw)?;
    let shapes = part_bytes(
        data,
        "buildings",
        p.buildings.offset,
        p.buildings.length,
        p.buildings.raw,
    )?;
    let ground = grid16(&p.ground, &ground, "ground")?;
    let water = grid16(&p.water, &water, "water")?;
    let same = |a: f64, b: f64| (a - b).abs() < 1e-6;
    if water.columns != ground.columns
        || water.rows != ground.rows
        || !same(water.cell, ground.cell)
        || !same(water.origin_x, ground.origin_x)
        || !same(water.origin_y, ground.origin_y)
    {
        return Err("the water grid is not the ground grid".into());
    }
    Ok(Detail {
        ground,
        water,
        own: own_grid(&p.own, own)?,
        buildings: buildings(&p.buildings, &shapes)?,
        frame: header.frame,
    })
}
