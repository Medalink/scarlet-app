//! BLP2 files with DXT1 or DXT5 blocks and a whole mip chain, the kind `openmap::decode_blp` reads and the game
//! loads as a texture. Pure functions over RGBA bytes; this module knows nothing of the app.
//!
//! DXT1 is opaque and always uses the four-colour block mode, so no pixel decodes as transparent black. DXT5 keeps
//! the alpha of line and building layers: colour endpoints come only from pixels that have alpha, and each mip
//! averages colour weighted by alpha, so transparent texels never darken the edges of what is drawn.

const HEADER_BYTES: usize = 148;
const PALETTE_BYTES: usize = 1024;
const MAX_MIPS: usize = 16;
const BLOCK: usize = 4;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Format {
    Dxt1,
    Dxt5,
}

impl Format {
    const fn block_bytes(self) -> usize {
        match self {
            Format::Dxt1 => 8,
            Format::Dxt5 => 16,
        }
    }

    const fn alpha_depth(self) -> u8 {
        match self {
            Format::Dxt1 => 0,
            Format::Dxt5 => 8,
        }
    }

    const fn alpha_encoding(self) -> u8 {
        match self {
            Format::Dxt1 => 0,
            Format::Dxt5 => 7,
        }
    }
}

/// An opaque picture as a BLP2 DXT1 file with all its mips. `rgba` is `w * h * 4` bytes; alpha is ignored.
pub fn encode_dxt1(rgba: &[u8], w: usize, h: usize) -> Vec<u8> {
    encode(rgba, w, h, Format::Dxt1)
}

/// A picture with alpha as a BLP2 DXT5 file with all its mips. `rgba` is `w * h * 4` bytes.
pub fn encode_dxt5(rgba: &[u8], w: usize, h: usize) -> Vec<u8> {
    encode(rgba, w, h, Format::Dxt5)
}

fn encode(rgba: &[u8], w: usize, h: usize, format: Format) -> Vec<u8> {
    let (w, h) = (w.max(1), h.max(1));
    let mut first = rgba.to_vec();
    first.resize(w * h * 4, 0);
    let mut levels = vec![(w, h, first)];
    while let Some((lw, lh, px)) = levels.last()
        && (*lw > 1 || *lh > 1)
        && levels.len() < MAX_MIPS
    {
        let next = halve(px, *lw, *lh, format);
        levels.push(next);
    }
    let blocks: Vec<Vec<u8>> = levels
        .iter()
        .map(|(lw, lh, px)| encode_level(px, *lw, *lh, format))
        .collect();
    let mut out = Vec::with_capacity(
        HEADER_BYTES + PALETTE_BYTES + blocks.iter().map(Vec::len).sum::<usize>(),
    );
    out.extend_from_slice(b"BLP2");
    out.extend_from_slice(&1u32.to_le_bytes());
    out.extend_from_slice(&[2, format.alpha_depth(), format.alpha_encoding(), 1]);
    out.extend_from_slice(&(w as u32).to_le_bytes());
    out.extend_from_slice(&(h as u32).to_le_bytes());
    let mut at = HEADER_BYTES + PALETTE_BYTES;
    let mut offsets = [0u32; MAX_MIPS];
    let mut sizes = [0u32; MAX_MIPS];
    for (k, level) in blocks.iter().enumerate() {
        offsets[k] = at as u32;
        sizes[k] = level.len() as u32;
        at += level.len();
    }
    for v in offsets.iter().chain(&sizes) {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out.resize(HEADER_BYTES + PALETTE_BYTES, 0);
    for level in &blocks {
        out.extend_from_slice(level);
    }
    out
}

fn halve(src: &[u8], w: usize, h: usize, format: Format) -> (usize, usize, Vec<u8>) {
    let (nw, nh) = ((w / 2).max(1), (h / 2).max(1));
    let mut out = vec![0u8; nw * nh * 4];
    for y in 0..nh {
        for x in 0..nw {
            let mut sum = [0u32; 3];
            let mut weighted = [0u32; 3];
            let mut alpha = 0u32;
            for (dx, dy) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                let sx = (x * 2 + dx).min(w - 1);
                let sy = (y * 2 + dy).min(h - 1);
                let p = &src[(sy * w + sx) * 4..][..4];
                let a = if format == Format::Dxt5 {
                    u32::from(p[3])
                } else {
                    255
                };
                alpha += a;
                for k in 0..3 {
                    sum[k] += u32::from(p[k]);
                    weighted[k] += u32::from(p[k]) * a;
                }
            }
            let o = &mut out[(y * nw + x) * 4..][..4];
            for k in 0..3 {
                o[k] = (weighted[k] + alpha / 2)
                    .checked_div(alpha)
                    .unwrap_or_else(|| (sum[k] + 2) / 4) as u8;
            }
            o[3] = if format == Format::Dxt5 {
                ((alpha + 2) / 4) as u8
            } else {
                255
            };
        }
    }
    (nw, nh, out)
}

fn encode_level(px: &[u8], w: usize, h: usize, format: Format) -> Vec<u8> {
    let (bw, bh) = (w.div_ceil(BLOCK), h.div_ceil(BLOCK));
    let mut out = Vec::with_capacity(bw * bh * format.block_bytes());
    for by in 0..bh {
        for bx in 0..bw {
            let mut texels = [[0u8; 4]; 16];
            for (k, t) in texels.iter_mut().enumerate() {
                let x = (bx * BLOCK + k % BLOCK).min(w - 1);
                let y = (by * BLOCK + k / BLOCK).min(h - 1);
                t.copy_from_slice(&px[(y * w + x) * 4..][..4]);
            }
            if format == Format::Dxt5 {
                out.extend_from_slice(&alpha_block(&texels));
            }
            out.extend_from_slice(&color_block(&texels, format == Format::Dxt5));
        }
    }
    out
}

fn expand565(c: u16) -> [i32; 3] {
    let (r, g, b) = (
        i32::from(c >> 11) & 31,
        i32::from(c >> 5) & 63,
        i32::from(c) & 31,
    );
    [
        (r << 3) | (r >> 2),
        (g << 2) | (g >> 4),
        (b << 3) | (b >> 2),
    ]
}

fn quantize565(c: [f32; 3]) -> u16 {
    let q = |v: f32, max: f32| v.clamp(0.0, 255.0).mul_add(max / 255.0, 0.5) as u16;
    (q(c[0], 31.0) << 11) | (q(c[1], 63.0) << 5) | q(c[2], 31.0)
}

fn palette(c0: u16, c1: u16) -> [[i32; 3]; 4] {
    let (p0, p1) = (expand565(c0), expand565(c1));
    let mut pal = [p0, p1, [0; 3], [0; 3]];
    for k in 0..3 {
        pal[2][k] = (2 * p0[k] + p1[k]) / 3;
        pal[3][k] = (p0[k] + 2 * p1[k]) / 3;
    }
    pal
}

fn distance(a: [i32; 3], t: &[u8; 4]) -> i32 {
    (0..3).map(|k| (a[k] - i32::from(t[k])).pow(2)).sum()
}

fn assign(texels: &[[u8; 4]; 16], pal: &[[i32; 3]; 4], count: &[bool; 16]) -> (u32, i64) {
    let mut bits = 0u32;
    let mut error = 0i64;
    for (k, t) in texels.iter().enumerate() {
        let (best, d) = (0..4)
            .map(|i| (i, distance(pal[i], t)))
            .min_by_key(|&(_, d)| d)
            .unwrap_or((0, 0));
        bits |= (best as u32) << (2 * k);
        if count[k] {
            error += i64::from(d);
        }
    }
    (bits, error)
}

fn color_block(texels: &[[u8; 4]; 16], with_alpha: bool) -> [u8; 8] {
    let mut count = [true; 16];
    if with_alpha {
        for (k, t) in texels.iter().enumerate() {
            count[k] = t[3] > 0;
        }
        if !count.iter().any(|&c| c) {
            count = [true; 16];
        }
    }
    let used: Vec<[f32; 3]> = texels
        .iter()
        .zip(&count)
        .filter(|&(_, &c)| c)
        .map(|(t, _)| [f32::from(t[0]), f32::from(t[1]), f32::from(t[2])])
        .collect();
    let n = used.len() as f32;
    let mean = [0, 1, 2].map(|k| used.iter().map(|c| c[k]).sum::<f32>() / n);
    let axis = main_axis(&used, mean);
    let (mut lo, mut hi) = (f32::MAX, f32::MIN);
    for c in &used {
        let t = (0..3).map(|k| (c[k] - mean[k]) * axis[k]).sum::<f32>();
        lo = lo.min(t);
        hi = hi.max(t);
    }
    let end = |t: f32| [0, 1, 2].map(|k| mean[k] + axis[k] * t);
    let mut best = pick(texels, &count, quantize565(end(hi)), quantize565(end(lo)));
    if let Some(refined) = refine(texels, &count, best.0) {
        let tried = pick(texels, &count, refined.0, refined.1);
        if tried.2 < best.2 {
            best = tried;
        }
    }
    let mut out = [0u8; 8];
    out[..2].copy_from_slice(&best.0.0.to_le_bytes());
    out[2..4].copy_from_slice(&best.0.1.to_le_bytes());
    out[4..].copy_from_slice(&best.1.to_le_bytes());
    out
}

type Choice = ((u16, u16), u32, i64);

fn pick(texels: &[[u8; 4]; 16], count: &[bool; 16], a: u16, b: u16) -> Choice {
    if a == b {
        let pal = [expand565(a); 4];
        let (_, error) = assign(texels, &pal, count);
        return ((a, a), 0, error);
    }
    let (c0, c1) = if a > b { (a, b) } else { (b, a) };
    let (bits, error) = assign(texels, &palette(c0, c1), count);
    ((c0, c1), bits, error)
}

fn main_axis(used: &[[f32; 3]], mean: [f32; 3]) -> [f32; 3] {
    let mut cov = [[0f32; 3]; 3];
    for c in used {
        let d = [0, 1, 2].map(|k| c[k] - mean[k]);
        for (i, row) in cov.iter_mut().enumerate() {
            for (j, v) in row.iter_mut().enumerate() {
                *v += d[i] * d[j];
            }
        }
    }
    let mut axis = [0.57735f32; 3];
    for _ in 0..4 {
        let next = [0, 1, 2].map(|i| (0..3).map(|j| cov[i][j] * axis[j]).sum::<f32>());
        let len = next.iter().map(|v| v * v).sum::<f32>().sqrt();
        if len < 1e-6 {
            return [0.57735; 3];
        }
        axis = next.map(|v| v / len);
    }
    axis
}

fn refine(texels: &[[u8; 4]; 16], count: &[bool; 16], from: (u16, u16)) -> Option<(u16, u16)> {
    let (c0, c1) = from;
    let (_, bits, _) = pick(texels, count, c0, c1);
    let weight = [1.0f32, 0.0, 2.0 / 3.0, 1.0 / 3.0];
    let (mut aa, mut bb, mut ab) = (0f32, 0f32, 0f32);
    let (mut ax, mut bx) = ([0f32; 3], [0f32; 3]);
    for (k, t) in texels.iter().enumerate() {
        if !count[k] {
            continue;
        }
        let w0 = weight[((bits >> (2 * k)) & 3) as usize];
        let w1 = 1.0 - w0;
        aa += w0 * w0;
        bb += w1 * w1;
        ab += w0 * w1;
        for c in 0..3 {
            ax[c] += w0 * f32::from(t[c]);
            bx[c] += w1 * f32::from(t[c]);
        }
    }
    let det = aa * bb - ab * ab;
    if det.abs() < 1e-4 {
        return None;
    }
    let solve = |first: bool| {
        [0, 1, 2].map(|c| {
            if first {
                (ax[c] * bb - bx[c] * ab) / det
            } else {
                (bx[c] * aa - ax[c] * ab) / det
            }
        })
    };
    Some((quantize565(solve(true)), quantize565(solve(false))))
}

const ALPHA_MIN_MODE_6: u8 = 0;
const ALPHA_MAX_MODE_6: u8 = 255;

fn alpha_palette(a0: u8, a1: u8) -> [i32; 8] {
    let (p0, p1) = (i32::from(a0), i32::from(a1));
    let mut pal = [p0, p1, 0, 0, 0, 0, 0, 0];
    if a0 > a1 {
        for k in 1..7 {
            pal[k + 1] = ((7 - k as i32) * p0 + k as i32 * p1) / 7;
        }
    } else {
        for k in 1..5 {
            pal[k + 1] = ((5 - k as i32) * p0 + k as i32 * p1) / 5;
        }
        pal[6] = i32::from(ALPHA_MIN_MODE_6);
        pal[7] = i32::from(ALPHA_MAX_MODE_6);
    }
    pal
}

fn alpha_indices(values: &[u8; 16], pal: &[i32; 8]) -> (u64, i32) {
    let mut bits = 0u64;
    let mut error = 0;
    for (k, &v) in values.iter().enumerate() {
        let (best, d) = (0..8)
            .map(|i| (i, (pal[i] - i32::from(v)).abs()))
            .min_by_key(|&(_, d)| d)
            .unwrap_or((0, 0));
        bits |= (best as u64) << (3 * k);
        error += d * d;
    }
    (bits, error)
}

fn alpha_block(texels: &[[u8; 4]; 16]) -> [u8; 8] {
    let values: [u8; 16] = std::array::from_fn(|k| texels[k][3]);
    let (lo, hi) = values
        .iter()
        .fold((u8::MAX, u8::MIN), |(l, h), &v| (l.min(v), h.max(v)));
    let mut best: (u8, u8, u64, i32) = (0, 0, 0, i32::MAX);
    if hi > lo {
        let pal = alpha_palette(hi, lo);
        let (bits, error) = alpha_indices(&values, &pal);
        best = (hi, lo, bits, error);
    }
    let inner = values
        .iter()
        .copied()
        .filter(|&v| v != ALPHA_MIN_MODE_6 && v != ALPHA_MAX_MODE_6);
    let (ilo, ihi) = inner.fold((u8::MAX, u8::MIN), |(l, h), v| (l.min(v), h.max(v)));
    let (a0, a1) = if ilo <= ihi { (ilo, ihi) } else { (0, 0) };
    let pal = alpha_palette(a0, a1);
    let (bits, error) = alpha_indices(&values, &pal);
    if error < best.3 {
        best = (a0, a1, bits, error);
    }
    let mut out = [0u8; 8];
    out[0] = best.0;
    out[1] = best.1;
    out[2..8].copy_from_slice(&best.2.to_le_bytes()[..6]);
    out
}
