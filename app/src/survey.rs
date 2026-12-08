//! The Survey look of a map detail file as four separate RGBA sheets, so the game can switch each one on and off.
//! The tones, lights and formulas are those of `surveyTiles` in `tools/terrain/relief.mjs`; this module splits its
//! single baked sheet into layers that composite back to it:
//!
//! - `Base`: bare terrain with elevation tone, ridge and slope shading, water depth and the shoreline. Opaque.
//! - `Topo`: 10 and 50 yard contour lines over land and 5 yard depth lines under water, on a transparent sheet.
//! - `Bld`: roofs and the edge lines of walls, drawn with the alpha of the building cover.
//! - `Out`: one flat dark tone over dry land outside the sheet's own zone, to dim the neighbours.
//!
//! Colour under an alpha of 0 is the layer's own tone, never black, so a filtered texel at a layer's edge keeps its
//! colour.

use crate::sdtl::{Detail, Frame};

const LAND: [f32; 3] = [0.95, 0.98, 1.07];
const LINE: [f32; 3] = [0.86, 0.89, 0.96];
const WALL: [f32; 3] = [0.78, 0.82, 0.92];
const DEEP: [f32; 3] = [0.022, 0.044, 0.066];
const SHALLOW: [f32; 3] = [0.05, 0.135, 0.175];
const SHORE: [f32; 3] = [0.34, 0.6, 0.68];
const OUTSIDE_TONE: [f32; 3] = [LAND[0] * 0.12, LAND[1] * 0.12, LAND[2] * 0.12];

const MINOR_ALPHA: f32 = 0.30;
const MAJOR_ALPHA: f32 = 0.68;
const MINOR_WIDTH: f32 = 1.1;
const MAJOR_WIDTH: f32 = 1.7;
const BATHY_ALPHA: f32 = 0.10;
const NO_ROOF: f32 = -1e9;
const WET_SHARE: f32 = 0.35;
const WET_ABOVE_GROUND: f32 = 0.05;
const COVERED_NEAR: f32 = 0.34;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
pub enum Layer {
    Base,
    Topo,
    Bld,
    Out,
}

impl Layer {
    pub const ALL: [Layer; 4] = [Layer::Base, Layer::Topo, Layer::Bld, Layer::Out];

    /// The letter a tile file of this layer starts with.
    pub const fn prefix(self) -> char {
        match self {
            Layer::Base => 'b',
            Layer::Topo => 't',
            Layer::Bld => 'g',
            Layer::Out => 'o',
        }
    }

    /// The field of the layer's tile mask in `Maps.lua`.
    pub const fn lua_key(self) -> &'static str {
        match self {
            Layer::Base => "base",
            Layer::Topo => "topo",
            Layer::Bld => "bld",
            Layer::Out => "out",
        }
    }

    pub const fn has_alpha(self) -> bool {
        !matches!(self, Layer::Base)
    }
}

/// Pixels of the sheet a frame is drawn on, as `sheets.mjs` sizes it: 2004 wide, 1024 for a square map, and the
/// height by the frame's shape (two thirds for the usual one).
pub fn sheet_size(frame: &Frame) -> Option<(usize, usize)> {
    let dx = frame.x_north - frame.x_south;
    let dy = frame.y_west - frame.y_east;
    if !(dx.is_finite() && dy.is_finite() && dx > 0.0 && dy > 0.0) {
        return None;
    }
    let ratio = dx / dy;
    if !(0.1..=10.0).contains(&ratio) {
        return None;
    }
    let square = (ratio - 1.0).abs() < 0.05;
    let w = if square { 1024.0 } else { 2004.0 };
    let shape = if (ratio - 2.0 / 3.0).abs() < 0.03 {
        2.0 / 3.0
    } else if square {
        1.0
    } else {
        ratio
    };
    let h = (w * shape).round();
    if !(2.0..=4096.0).contains(&h) {
        return None;
    }
    Some((w as usize, h as usize))
}

fn to_byte(v: f32) -> u8 {
    v.clamp(0.0, 1.0).mul_add(255.0, 0.5) as u8
}

fn box_blur(a: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    if r < 1 {
        return a.to_vec();
    }
    let span = (2 * r + 1) as f64;
    let last = h - 1;
    let mut acc = vec![0f64; w];
    for k in 0..=2 * r {
        let row = k.saturating_sub(r).min(last);
        for (x, s) in acc.iter_mut().enumerate() {
            *s += f64::from(a[row * w + x]);
        }
    }
    let mut vertical = vec![0f32; a.len()];
    for y in 0..h {
        for (x, s) in acc.iter().enumerate() {
            vertical[y * w + x] = (*s / span) as f32;
        }
        let add = (y + r + 1).min(last);
        let drop = y.saturating_sub(r).min(last);
        for (x, s) in acc.iter_mut().enumerate() {
            *s += f64::from(a[add * w + x]) - f64::from(a[drop * w + x]);
        }
    }
    let mut out = vec![0f32; a.len()];
    let lastx = w - 1;
    for y in 0..h {
        let row = &vertical[y * w..(y + 1) * w];
        let mut sum: f64 = (0..=2 * r)
            .map(|k| f64::from(row[k.saturating_sub(r).min(lastx)]))
            .sum();
        for x in 0..w {
            out[y * w + x] = (sum / span) as f32;
            let add = (x + r + 1).min(lastx);
            let drop = x.saturating_sub(r).min(lastx);
            sum += f64::from(row[add]) - f64::from(row[drop]);
        }
    }
    out
}

fn blur(a: &[f32], w: usize, h: usize, r: usize) -> Vec<f32> {
    let one = box_blur(a, w, h, r);
    let two = box_blur(&one, w, h, r);
    box_blur(&two, w, h, r)
}

fn gradient(a: &[f32], w: usize, h: usize, spacing: f32, across: bool) -> Vec<f32> {
    let mut out = vec![0f32; a.len()];
    if w < 2 || h < 2 {
        return out;
    }
    if across {
        for y in 0..h {
            let o = y * w;
            out[o] = (a[o + 1] - a[o]) / spacing;
            out[o + w - 1] = (a[o + w - 1] - a[o + w - 2]) / spacing;
            for x in 1..w - 1 {
                out[o + x] = (a[o + x + 1] - a[o + x - 1]) / (2.0 * spacing);
            }
        }
    } else {
        for x in 0..w {
            out[x] = (a[w + x] - a[x]) / spacing;
            out[(h - 1) * w + x] = (a[(h - 1) * w + x] - a[(h - 2) * w + x]) / spacing;
        }
        for y in 1..h - 1 {
            for x in 0..w {
                out[y * w + x] = (a[(y + 1) * w + x] - a[(y - 1) * w + x]) / (2.0 * spacing);
            }
        }
    }
    out
}

#[derive(Clone, Copy)]
enum Kernel {
    Bicubic,
    Bilinear,
}

impl Kernel {
    const fn support(self) -> f64 {
        match self {
            Kernel::Bicubic => 2.0,
            Kernel::Bilinear => 1.0,
        }
    }

    fn at(self, x: f64) -> f64 {
        let x = x.abs();
        match self {
            Kernel::Bicubic if x < 1.0 => ((1.5 * x - 2.5) * x) * x + 1.0,
            Kernel::Bicubic if x < 2.0 => (((x - 5.0) * x + 8.0) * x - 4.0) * -0.5,
            Kernel::Bicubic => 0.0,
            Kernel::Bilinear => (1.0 - x).max(0.0),
        }
    }
}

struct Weights {
    first: Vec<usize>,
    count: Vec<usize>,
    stride: usize,
    k: Vec<f32>,
}

fn weights(in_size: usize, from: f64, to: f64, out_size: usize, kernel: Kernel) -> Weights {
    let scale = (to - from) / out_size as f64;
    let widen = scale.max(1.0);
    let support = kernel.support() * widen;
    let stride = support.ceil() as usize * 2 + 1;
    let mut out = Weights {
        first: vec![0; out_size],
        count: vec![0; out_size],
        stride,
        k: vec![0f32; out_size * stride],
    };
    for i in 0..out_size {
        let centre = from + (i as f64 + 0.5) * scale;
        let lo = ((centre - support + 0.5).trunc().max(0.0) as usize).min(in_size);
        let hi = ((centre + support + 0.5).trunc().max(0.0) as usize).min(in_size);
        let n = hi.saturating_sub(lo).min(stride);
        let raw: Vec<f64> = (0..n)
            .map(|x| kernel.at(((x + lo) as f64 - centre + 0.5) / widen))
            .collect();
        let sum: f64 = raw.iter().sum();
        for (x, v) in raw.iter().enumerate() {
            let share = if sum == 0.0 { *v } else { v / sum };
            out.k[i * stride + x] = share as f32;
        }
        out.first[i] = lo;
        out.count[i] = n;
    }
    out
}

fn resample(
    src: &[f32],
    (sw, sh): (usize, usize),
    bounds: [f64; 4],
    (ow, oh): (usize, usize),
    kernel: Kernel,
) -> Vec<f32> {
    let hz = weights(sw, bounds[0], bounds[2], ow, kernel);
    let vt = weights(sh, bounds[1], bounds[3], oh, kernel);
    let first = vt.first.iter().copied().min().unwrap_or(0);
    let last = (0..oh)
        .map(|j| vt.first[j] + vt.count[j])
        .max()
        .unwrap_or(0);
    let rows = last.saturating_sub(first);
    let mut temp = vec![0f32; ow * rows];
    for y in first..last {
        let row = &src[y * sw..(y + 1) * sw];
        for i in 0..ow {
            let (lo, n) = (hz.first[i], hz.count[i]);
            let k = &hz.k[i * hz.stride..i * hz.stride + n];
            temp[(y - first) * ow + i] = row[lo..lo + n].iter().zip(k).map(|(s, w)| s * w).sum();
        }
    }
    let mut out = vec![0f32; ow * oh];
    for j in 0..oh {
        let (lo, n) = (vt.first[j], vt.count[j]);
        for i in 0..ow {
            let mut s = 0f32;
            for y in 0..n {
                s += temp[(lo + y - first) * ow + i] * vt.k[j * vt.stride + y];
            }
            out[j * ow + i] = s;
        }
    }
    out
}

fn fill_nan(a: &[f32], w: usize, h: usize, passes: usize) -> Vec<f32> {
    let mut cur = a.to_vec();
    for _ in 0..passes {
        let mut next = cur.clone();
        let mut left = 0usize;
        for y in 0..h {
            for x in 0..w {
                let i = y * w + x;
                if !cur[i].is_nan() {
                    continue;
                }
                let (mut total, mut count) = (0f32, 0u8);
                let mut take = |v: f32| {
                    if !v.is_nan() {
                        total += v;
                        count += 1;
                    }
                };
                if y > 0 {
                    take(cur[i - w]);
                }
                if y + 1 < h {
                    take(cur[i + w]);
                }
                if x > 0 {
                    take(cur[i - 1]);
                }
                if x + 1 < w {
                    take(cur[i + 1]);
                }
                if count == 0 {
                    left += 1;
                } else {
                    next[i] = total / f32::from(count);
                }
            }
        }
        cur = next;
        if left == 0 {
            break;
        }
    }
    for v in &mut cur {
        if v.is_nan() {
            *v = 0.0;
        }
    }
    cur
}

fn percentile(sorted: &[f32], p: f32) -> f32 {
    if sorted.is_empty() {
        return 0.0;
    }
    let at = (sorted.len() - 1) as f32 * p / 100.0;
    let lo = at.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo as f32)
}

struct Terrain {
    height: Vec<f32>,
    wet: Vec<bool>,
    depth: Vec<f32>,
}

struct Sheet {
    w: usize,
    h: usize,
    cell: f32,
    frame: Frame,
    terrain: Terrain,
    soft: Vec<f32>,
    shore: Vec<f32>,
    lo: f32,
    hi: f32,
}

fn source_box(detail: &Detail) -> [f64; 4] {
    let g = &detail.ground;
    let f = &detail.frame;
    [
        (g.origin_y - f.y_west) / g.cell + 0.5,
        (g.origin_x - f.x_north) / g.cell + 0.5,
        (g.origin_y - f.y_east) / g.cell + 0.5,
        (g.origin_x - f.x_south) / g.cell + 0.5,
    ]
}

fn sample_terrain(detail: &Detail, w: usize, h: usize) -> Terrain {
    let g = &detail.ground;
    let src = (g.columns, g.rows);
    let bounds = source_box(detail);
    let nodes: Vec<f32> = g
        .values
        .iter()
        .map(|&v| (g.base + f64::from(v) * g.scale) as f32)
        .collect();
    let height = resample(&nodes, src, bounds, (w, h), Kernel::Bicubic);
    let n = w * h;
    let mut wet = vec![false; n];
    let mut depth = vec![0f32; n];
    if detail.water.values.iter().any(|&v| v != 0) {
        let wd = &detail.water;
        let share: Vec<f32> = wd.values.iter().map(|&v| f32::from(v != 0)).collect();
        let surface: Vec<f32> = wd
            .values
            .iter()
            .map(|&v| {
                if v == 0 {
                    f32::NAN
                } else {
                    (wd.base + f64::from(v - 1) * wd.scale) as f32
                }
            })
            .collect();
        let share = resample(&share, src, bounds, (w, h), Kernel::Bilinear);
        let filled = fill_nan(&surface, g.columns, g.rows, 24);
        let level = resample(&filled, src, bounds, (w, h), Kernel::Bilinear);
        for i in 0..n {
            if share[i] > WET_SHARE && level[i] > height[i] + WET_ABOVE_GROUND {
                wet[i] = true;
                depth[i] = level[i] - height[i];
            }
        }
    }
    Terrain { height, wet, depth }
}

impl Sheet {
    fn new(detail: &Detail, w: usize, h: usize) -> Sheet {
        let terrain = sample_terrain(detail, w, h);
        let mask: Vec<f32> = terrain.wet.iter().map(|&b| f32::from(b)).collect();
        let soft = blur(&mask, w, h, 1);
        let gy = gradient(&soft, w, h, 1.0, false);
        let gx = gradient(&soft, w, h, 1.0, true);
        let shore = gx
            .iter()
            .zip(&gy)
            .map(|(x, y)| (x.hypot(*y) * 2.2).clamp(0.0, 1.0) * 0.85)
            .collect();
        let mut land: Vec<f32> = terrain
            .height
            .iter()
            .zip(&terrain.wet)
            .filter(|&(_, &wet)| !wet)
            .map(|(v, _)| *v)
            .collect();
        land.sort_unstable_by(f32::total_cmp);
        let lo = percentile(&land, 1.0);
        let hi = percentile(&land, 99.7).max(lo + 1e-3);
        Sheet {
            w,
            h,
            cell: ((detail.frame.y_west - detail.frame.y_east) / w as f64) as f32,
            frame: detail.frame.clone(),
            terrain,
            soft,
            shore,
            lo,
            hi,
        }
    }

    fn smooth_radius(&self, yards: f32, least: usize) -> usize {
        ((yards / self.cell).round_ties_even() as usize).max(least)
    }
}

struct Light {
    sin_az: f32,
    cos_az: f32,
    sin_alt: f32,
    cos_alt: f32,
}

impl Light {
    fn new(azimuth: f32, altitude: f32) -> Light {
        let (a, e) = (azimuth.to_radians(), altitude.to_radians());
        Light {
            sin_az: a.sin(),
            cos_az: a.cos(),
            sin_alt: e.sin(),
            cos_alt: e.cos(),
        }
    }

    fn shade(&self, gx: f32, gy: f32, exaggeration: f32) -> f32 {
        let (nx, ny) = (-gx * exaggeration, -gy * exaggeration);
        (nx * self.sin_az * self.cos_alt - ny * self.cos_az * self.cos_alt + self.sin_alt)
            / (nx * nx + ny * ny + 1.0).sqrt()
    }
}

fn shading(height: &[f32], w: usize, h: usize, cell: f32) -> (Vec<f32>, Vec<f32>) {
    let gy = gradient(height, w, h, cell, false);
    let gx = gradient(height, w, h, cell, true);
    let (main, fill_a, fill_b) = (
        Light::new(315.0, 45.0),
        Light::new(15.0, 50.0),
        Light::new(255.0, 50.0),
    );
    let base = 0.62 * 45f32.to_radians().sin() + 0.38 * 50f32.to_radians().sin();
    let mut light = vec![0f32; height.len()];
    let mut slope = vec![0f32; height.len()];
    for i in 0..height.len() {
        light[i] = 0.62 * main.shade(gx[i], gy[i], 3.0)
            + 0.19 * fill_a.shade(gx[i], gy[i], 3.0)
            + 0.19 * fill_b.shade(gx[i], gy[i], 3.0)
            - base;
        slope[i] = gx[i].hypot(gy[i]);
    }
    (light, slope)
}

fn land_luminance(light: f32, slope: f32, height: f32, smooth: f32, tone: (f32, f32)) -> f32 {
    let e = ((height - tone.0) / (tone.1 - tone.0)).clamp(0.0, 1.0);
    let ridge = ((height - smooth) / 14.0).clamp(-1.0, 1.0);
    0.15 + 0.13 * e.powf(0.8) + 0.5 * light.clamp(-0.34, 0.42) + 0.045 * ridge
        - 0.04 * (slope * 1.2).clamp(0.0, 1.0)
}

fn contour(value: f32, slope: f32, cell: f32, interval: f32, width: f32) -> f32 {
    let grad = slope * cell / interval + 1e-6;
    let f = value / interval;
    let d = (f - f.round_ties_even()).abs() / grad;
    (width / 2.0 + 0.5 - d).clamp(0.0, 1.0) * (1.6 - grad * 1.3).clamp(0.0, 1.0)
}

fn base_layer(s: &Sheet) -> Vec<u8> {
    let n = s.w * s.h;
    let t = &s.terrain;
    let (light, slope) = shading(&t.height, s.w, s.h, s.cell);
    let smooth = blur(&t.height, s.w, s.h, s.smooth_radius(40.0, 2));
    let mut out = vec![255u8; n * 4];
    for i in 0..n {
        let lum = land_luminance(light[i], slope[i], t.height[i], smooth[i], (s.lo, s.hi))
            .clamp(0.03, 0.75);
        let d = (t.depth[i] / 26.0).clamp(0.0, 1.0).powf(0.7);
        let (soft, shore) = (s.soft[i], s.shore[i]);
        for k in 0..3 {
            let sea = SHALLOW[k] * (1.0 - d) + DEEP[k] * d;
            let v = lum * LAND[k] * (1.0 - soft) + sea * soft;
            out[i * 4 + k] = to_byte(v * (1.0 - shore) + SHORE[k] * shore);
        }
    }
    out
}

fn transparent(n: usize, ink: [f32; 3]) -> Vec<u8> {
    let rgb = ink.map(to_byte);
    let mut out = vec![0u8; n * 4];
    for px in out.as_chunks_mut::<4>().0 {
        px[..3].copy_from_slice(&rgb);
    }
    out
}

fn topo_layer(s: &Sheet) -> Vec<u8> {
    let n = s.w * s.h;
    let t = &s.terrain;
    let calm = blur(&t.height, s.w, s.h, s.smooth_radius(4.0, 1));
    let gy = gradient(&calm, s.w, s.h, s.cell, false);
    let gx = gradient(&calm, s.w, s.h, s.cell, true);
    let shelf: Vec<f32> = t.depth.iter().map(|d| -d.clamp(0.0, 30.0)).collect();
    let sy = gradient(&shelf, s.w, s.h, s.cell, false);
    let sx = gradient(&shelf, s.w, s.h, s.cell, true);
    let mut out = transparent(n, LINE);
    for i in 0..n {
        let slope = gx[i].hypot(gy[i]);
        let minor = contour(calm[i], slope, s.cell, 10.0, MINOR_WIDTH) * MINOR_ALPHA;
        let major = contour(calm[i], slope, s.cell, 50.0, MAJOR_WIDTH) * MAJOR_ALPHA;
        let land = minor.max(major) * (1.0 - s.soft[i]);
        let under = t.wet[i] && t.depth[i] > 1.0 && t.depth[i] < 29.0;
        let bathy = if under {
            contour(shelf[i], sx[i].hypot(sy[i]), s.cell, 5.0, 0.9) * BATHY_ALPHA
        } else {
            0.0
        };
        out[i * 4 + 3] = to_byte(bathy.max(land));
    }
    out
}

fn roof_tops(detail: &Detail, s: &Sheet) -> Vec<f32> {
    let b = &detail.buildings;
    let f = &s.frame;
    let (cx, cy) = (
        (f.y_west - f.y_east) / s.w as f64,
        (f.x_north - f.x_south) / s.h as f64,
    );
    let corners: Vec<[f64; 3]> = b
        .coords
        .iter()
        .map(|q| {
            let x = b.origin_x - f64::from(q[0]) * b.cell_x;
            let y = b.origin_y - f64::from(q[1]) * b.cell_y;
            [
                (f.y_west - y) / cx,
                (f.x_north - x) / cy,
                b.offset_z + f64::from(q[2]) * b.scale_z,
            ]
        })
        .collect();
    let mut top = vec![NO_ROOF; s.w * s.h];
    for tri in b.indices.as_chunks::<3>().0 {
        let c = [
            corners[tri[0] as usize],
            corners[tri[1] as usize],
            corners[tri[2] as usize],
        ];
        raster_triangle(&mut top, s.w, s.h, c);
    }
    top
}

fn raster_triangle(top: &mut [f32], w: usize, h: usize, c: [[f64; 3]; 3]) {
    for [px, py, pz] in c {
        let (i, j) = (px.floor(), py.floor());
        if i >= 0.0 && j >= 0.0 && (i as usize) < w && (j as usize) < h {
            let at = j as usize * w + i as usize;
            top[at] = top[at].max(pz as f32);
        }
    }
    let [[ax, ay, az], [bx, by, bz], [cx, cy, cz]] = c;
    let area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
    if area == 0.0 || !area.is_finite() {
        return;
    }
    let j0 = ((ay.min(by).min(cy) - 0.5).ceil()).max(0.0);
    let j1 = ((ay.max(by).max(cy) - 0.5).floor()).min(h as f64 - 1.0);
    let i0 = ((ax.min(bx).min(cx) - 0.5).ceil()).max(0.0);
    let i1 = ((ax.max(bx).max(cx) - 0.5).floor()).min(w as f64 - 1.0);
    if j0 > j1 || i0 > i1 {
        return;
    }
    for j in j0 as usize..=j1 as usize {
        let y = j as f64 + 0.5;
        for i in i0 as usize..=i1 as usize {
            let x = i as f64 + 0.5;
            let wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
            let wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
            let wc = 1.0 - wa - wb;
            if wa < 0.0 || wb < 0.0 || wc < 0.0 {
                continue;
            }
            let z = (wa * az + wb * bz + wc * cz) as f32;
            let at = j * w + i;
            if z > top[at] {
                top[at] = z;
            }
        }
    }
}

struct Built {
    cover: Vec<f32>,
    height: Vec<f32>,
    raw: Vec<f32>,
}

fn merge_buildings(detail: &Detail, s: &Sheet) -> Option<Built> {
    let (w, h) = (s.w, s.h);
    let n = w * h;
    let top = roof_tops(detail, s);
    let hit: Vec<f32> = top.iter().map(|&t| f32::from(t > -1e8)).collect();
    if !hit.iter().any(|&v| v > 0.0) {
        return None;
    }
    let near = box_blur(&hit, w, h, 1);
    let seen: Vec<f32> = (0..n)
        .map(|i| if hit[i] > 0.0 { top[i] } else { 0.0 })
        .collect();
    let around = box_blur(&seen, w, h, 1);
    let mut covered = vec![0f32; n];
    let mut raw = vec![0f32; n];
    for i in 0..n {
        let ground = s.terrain.height[i];
        let is_covered = near[i] > COVERED_NEAR || hit[i] > 0.0;
        let roof = if hit[i] > 0.0 {
            top[i]
        } else {
            around[i] / near[i].max(1e-3)
        };
        covered[i] = f32::from(is_covered);
        raw[i] = if is_covered { roof.max(ground) } else { ground };
    }
    let height = box_blur(&raw, w, h, 1);
    let cover = blur(&covered, w, h, 1);
    Some(Built { cover, height, raw })
}

fn wall_lines(raw: &[f32], cover: &[f32], w: usize, h: usize) -> Vec<f32> {
    let mut wall = vec![0f32; raw.len()];
    for y in 0..h {
        for x in 0..w {
            let i = y * w + x;
            if cover[i] <= 0.0 {
                continue;
            }
            let (mut lo, mut hi) = (f32::MAX, f32::MIN);
            for dy in 0..3 {
                for dx in 0..3 {
                    let yy = (y + dy).saturating_sub(1).min(h - 1);
                    let xx = (x + dx).saturating_sub(1).min(w - 1);
                    let v = raw[yy * w + xx];
                    lo = lo.min(v);
                    hi = hi.max(v);
                }
            }
            wall[i] = ((hi - lo - 4.0) / 3.0).clamp(0.0, 1.0) * cover[i];
        }
    }
    wall
}

fn bld_layer(detail: &Detail, s: &Sheet) -> Option<Vec<u8>> {
    if detail.buildings.indices.is_empty() {
        return None;
    }
    let built = merge_buildings(detail, s)?;
    let (w, h, n) = (s.w, s.h, s.w * s.h);
    let wall = wall_lines(&built.raw, &built.cover, w, h);
    let (light, slope) = shading(&built.height, w, h, s.cell);
    let smooth = blur(&built.height, w, h, s.smooth_radius(40.0, 2));
    let around = blur(&built.height, w, h, s.smooth_radius(60.0, 1));
    let mut out = vec![0u8; n * 4];
    let mut any = false;
    for i in 0..n {
        let cover = built.cover[i];
        let mut lum = land_luminance(light[i], slope[i], built.height[i], smooth[i], (s.lo, s.hi));
        lum += cover * (0.055 + 0.075 * ((built.height[i] - around[i]) / 22.0).clamp(-1.0, 1.0));
        let lum = lum.clamp(0.03, 0.75);
        let wl = wall[i] * 0.42;
        let alpha = wl + cover * (1.0 - wl);
        let px = &mut out[i * 4..i * 4 + 4];
        for k in 0..3 {
            let v = if alpha > 0.0 {
                (WALL[k] * wl + lum * LAND[k] * cover * (1.0 - wl)) / alpha
            } else {
                lum * LAND[k]
            };
            px[k] = to_byte(v);
        }
        px[3] = to_byte(alpha);
        any |= px[3] > 0;
    }
    any.then_some(out)
}

fn own_share(detail: &Detail, s: &Sheet) -> Vec<f32> {
    let own = &detail.own;
    let f = &s.frame;
    let (cx, cy) = (
        (f.y_west - f.y_east) / s.w as f64,
        (f.x_north - f.x_south) / s.h as f64,
    );
    let at = |r: isize, c: isize| {
        let r = r.clamp(0, own.rows as isize - 1) as usize;
        let c = c.clamp(0, own.columns as isize - 1) as usize;
        f64::from(own.values[r * own.columns + c]) / 255.0
    };
    let mut out = vec![0f32; s.w * s.h];
    for j in 0..s.h {
        let x = f.x_north - (j as f64 + 0.5) * cy;
        let r = (own.origin_x - x) / own.cell;
        let (r0, fr) = (r.floor(), r - r.floor());
        for i in 0..s.w {
            let y = f.y_west - (i as f64 + 0.5) * cx;
            let c = (own.origin_y - y) / own.cell;
            let (c0, fc) = (c.floor(), c - c.floor());
            let (r0i, c0i) = (r0 as isize, c0 as isize);
            let top = at(r0i, c0i) * (1.0 - fc) + at(r0i, c0i + 1) * fc;
            let bottom = at(r0i + 1, c0i) * (1.0 - fc) + at(r0i + 1, c0i + 1) * fc;
            out[j * s.w + i] = (top * (1.0 - fr) + bottom * fr) as f32;
        }
    }
    out
}

fn out_layer(detail: &Detail, s: &Sheet) -> Option<Vec<u8>> {
    let share = own_share(detail, s);
    let n = s.w * s.h;
    let mut out = transparent(n, OUTSIDE_TONE);
    let mut any = false;
    for i in 0..n {
        let alpha = (1.0 - share[i]).clamp(0.0, 1.0) * (1.0 - s.soft[i]) * (1.0 - s.shore[i]);
        out[i * 4 + 3] = to_byte(alpha);
        any |= out[i * 4 + 3] > 0;
    }
    any.then_some(out)
}

/// Draws a detail file as the four layers of a `w` by `h` sheet, handing each to `emit` as soon as it is done so
/// no more than one layer of pixels is held beside the terrain. A layer with nothing on it is not handed over.
pub fn render(detail: &Detail, w: usize, h: usize, mut emit: impl FnMut(Layer, Vec<u8>)) {
    let sheet = Sheet::new(detail, w, h);
    emit(Layer::Base, base_layer(&sheet));
    emit(Layer::Topo, topo_layer(&sheet));
    if let Some(buildings) = bld_layer(detail, &sheet) {
        emit(Layer::Bld, buildings);
    }
    if let Some(outside) = out_layer(detail, &sheet) {
        emit(Layer::Out, outside);
    }
}
