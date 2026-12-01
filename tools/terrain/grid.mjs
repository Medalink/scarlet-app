// Arithmetic on height grids, shared by the terrain sheet tools (tools/terrain/*.mjs).
//
// A grid is a Float32Array of width * height values, row by row. Nothing here knows about the game:
// box and Gaussian-like blurs, binary opening, central differences, an image-style resampler with a source box, NaN
// filling, percentiles and an area-averaging shrink of RGBA pixels.

export const roundHalfEven = (x) => {
  const f = Math.floor(x);
  const d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
};

/** Mean over a (2r+1) square, edges repeated, vertical pass first. */
export function box(a, w, h, r) {
  if (r < 1) return a;
  const vertical = new Float32Array(a.length);
  const column = new Float64Array(h + 2 * r + 2);
  for (let x = 0; x < w; x++) {
    column[0] = 0;
    for (let i = 0; i < h + 2 * r + 1; i++) {
      const y = Math.min(Math.max(i - (r + 1), 0), h - 1);
      column[i + 1] = column[i] + a[y * w + x];
    }
    for (let y = 0; y < h; y++) vertical[y * w + x] = (column[y + 2 * r + 2] - column[y + 1]) / (2 * r + 1);
  }
  const out = new Float32Array(a.length);
  const line = new Float64Array(w + 2 * r + 2);
  for (let y = 0; y < h; y++) {
    line[0] = 0;
    for (let i = 0; i < w + 2 * r + 1; i++) {
      const x = Math.min(Math.max(i - (r + 1), 0), w - 1);
      line[i + 1] = line[i] + vertical[y * w + x];
    }
    for (let x = 0; x < w; x++) out[y * w + x] = (line[x + 2 * r + 2] - line[x + 1]) / (2 * r + 1);
  }
  return out;
}

function slide(a, w, h, r, along, all) {
  const out = new Uint8Array(a.length);
  const count = new Int32Array((along === 1 ? w : h) + 2 * r + 1);
  const lines = along === 1 ? h : w, length = along === 1 ? w : h;
  for (let line = 0; line < lines; line++) {
    const at = (k) => (along === 1 ? line * w + k : k * w + line);
    for (let i = 0; i < length + 2 * r; i++) count[i + 1] = count[i] + a[at(Math.min(Math.max(i - r, 0), length - 1))];
    for (let k = 0; k < length; k++) {
      const sum = count[k + 2 * r + 1] - count[k];
      out[at(k)] = all ? (sum === 2 * r + 1 ? 1 : 0) : sum > 0 ? 1 : 0;
    }
  }
  return out;
}

/** Binary opening of a 0/1 mask with a (2r+1) square: drops every part of the set narrower than 2r+1. */
export function open(mask, w, h, r) {
  const eroded = slide(slide(mask, w, h, r, 1, true), w, h, r, 0, true);
  return slide(slide(eroded, w, h, r, 1, false), w, h, r, 0, false);
}

export const blur = (a, w, h, r) => box(box(box(a, w, h, r), w, h, r), w, h, r);

/** np.gradient of a grid along one axis with first-order edges. */
export function gradient(a, w, h, spacing, axis) {
  const out = new Float32Array(a.length);
  if (axis === 1) {
    for (let y = 0; y < h; y++) {
      const o = y * w;
      out[o] = (a[o + 1] - a[o]) / spacing;
      out[o + w - 1] = (a[o + w - 1] - a[o + w - 2]) / spacing;
      for (let x = 1; x < w - 1; x++) out[o + x] = (a[o + x + 1] - a[o + x - 1]) / (2 * spacing);
    }
    return out;
  }
  for (let x = 0; x < w; x++) {
    out[x] = (a[w + x] - a[x]) / spacing;
    out[(h - 1) * w + x] = (a[(h - 1) * w + x] - a[(h - 2) * w + x]) / spacing;
  }
  for (let y = 1; y < h - 1; y++) {
    for (let x = 0; x < w; x++) out[y * w + x] = (a[(y + 1) * w + x] - a[(y - 1) * w + x]) / (2 * spacing);
  }
  return out;
}

export const BICUBIC = { support: 2, at: (x) => {
  x = Math.abs(x);
  if (x < 1) return ((1.5 * x - 2.5) * x) * x + 1;
  if (x < 2) return (((x - 5) * x + 8) * x - 4) * -0.5;
  return 0;
} };
export const BILINEAR = { support: 1, at: (x) => (Math.abs(x) < 1 ? 1 - Math.abs(x) : 0) };

function weights(inSize, from, to, outSize, filter) {
  const scale = (to - from) / outSize;
  const widen = Math.max(scale, 1);
  const support = filter.support * widen;
  const stride = Math.ceil(support) * 2 + 1;
  const bounds = new Int32Array(outSize * 2);
  const k = new Float64Array(outSize * stride);
  for (let i = 0; i < outSize; i++) {
    const centre = from + (i + 0.5) * scale;
    const lo = Math.max(Math.trunc(centre - support + 0.5), 0);
    const hi = Math.min(Math.trunc(centre + support + 0.5), inSize);
    let sum = 0;
    for (let x = 0; x < hi - lo; x++) {
      const v = filter.at((x + lo - centre + 0.5) / widen);
      k[i * stride + x] = v;
      sum += v;
    }
    if (sum !== 0) for (let x = 0; x < hi - lo; x++) k[i * stride + x] /= sum;
    bounds[i * 2] = lo;
    bounds[i * 2 + 1] = hi - lo;
  }
  return { bounds, k, stride };
}

/** Resize `src` (sw x sh) to ow x oh, reading only the source box [x0, y0, x1, y1] given in source pixels. */
export function resample(src, sw, sh, box4, ow, oh, filter = BICUBIC) {
  const [x0, y0, x1, y1] = box4;
  const hz = weights(sw, x0, x1, ow, filter);
  const vt = weights(sh, y0, y1, oh, filter);
  const first = vt.bounds[0];
  const last = vt.bounds[(oh - 1) * 2] + vt.bounds[(oh - 1) * 2 + 1];
  const temp = new Float32Array(ow * (last - first));
  for (let y = first; y < last; y++) {
    const row = y * sw;
    for (let i = 0; i < ow; i++) {
      const lo = hz.bounds[i * 2], n = hz.bounds[i * 2 + 1];
      let s = 0;
      for (let x = 0; x < n; x++) s += src[row + lo + x] * hz.k[i * hz.stride + x];
      temp[(y - first) * ow + i] = s;
    }
  }
  const out = new Float32Array(ow * oh);
  for (let j = 0; j < oh; j++) {
    const lo = vt.bounds[j * 2], n = vt.bounds[j * 2 + 1];
    for (let i = 0; i < ow; i++) {
      let s = 0;
      for (let y = 0; y < n; y++) s += temp[(lo + y - first) * ow + i] * vt.k[j * vt.stride + y];
      out[j * ow + i] = s;
    }
  }
  return out;
}

/** Spread known values into NaN cells by averaging their four neighbours, a fixed number of passes. */
export function fillNan(a, w, h, passes = 24) {
  let cur = Float32Array.from(a);
  for (let pass = 0; pass < passes; pass++) {
    const next = Float32Array.from(cur);
    let left = 0;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const i = y * w + x;
        if (!Number.isNaN(cur[i])) continue;
        let total = 0, count = 0;
        if (y > 0 && !Number.isNaN(cur[i - w])) { total += cur[i - w]; count++; }
        if (y < h - 1 && !Number.isNaN(cur[i + w])) { total += cur[i + w]; count++; }
        if (x > 0 && !Number.isNaN(cur[i - 1])) { total += cur[i - 1]; count++; }
        if (x < w - 1 && !Number.isNaN(cur[i + 1])) { total += cur[i + 1]; count++; }
        if (count) next[i] = total / count;
        else left++;
      }
    }
    cur = next;
    if (!left) break;
  }
  for (let i = 0; i < cur.length; i++) if (Number.isNaN(cur[i])) cur[i] = 0;
  return cur;
}

/** Linear-interpolated percentile (0 to 100) of the values, as numpy computes it. */
export function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = Float32Array.from(values).sort();
  const at = ((sorted.length - 1) * p) / 100;
  const lo = Math.floor(at);
  const hi = Math.min(lo + 1, sorted.length - 1);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (at - lo);
}

/** RGBA pixels of sw x sh averaged down to ow x oh, each output pixel the area-weighted mean of the source it covers. */
export function shrink(rgba, sw, sh, ow, oh) {
  const spans = (from, to) =>
    Array.from({ length: to }, (_, o) => {
      const a = (o * from) / to, b = ((o + 1) * from) / to;
      const first = Math.floor(a), last = Math.min(from - 1, Math.ceil(b) - 1);
      const weights = [];
      for (let i = first; i <= last; i++) weights.push(Math.min(b, i + 1) - Math.max(a, i));
      return { first, weights, total: b - a };
    });
  const across = spans(sw, ow), down = spans(sh, oh);
  const wide = new Float32Array(ow * sh * 3);
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < ow; x++) {
      const { first, weights, total } = across[x];
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let i = 0; i < weights.length; i++) sum += weights[i] * rgba[(y * sw + first + i) * 4 + k];
        wide[(y * ow + x) * 3 + k] = sum / total;
      }
    }
  }
  const out = new Uint8Array(ow * oh * 4);
  for (let y = 0; y < oh; y++) {
    const { first, weights, total } = down[y];
    for (let x = 0; x < ow; x++) {
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let i = 0; i < weights.length; i++) sum += weights[i] * wide[((first + i) * ow + x) * 3 + k];
        out[(y * ow + x) * 4 + k] = Math.round(sum / total);
      }
      out[(y * ow + x) * 4 + 3] = 255;
    }
  }
  return out;
}
