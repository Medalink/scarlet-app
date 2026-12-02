// The Survey look: dark relief sheets drawn from a Ground (tools/terrain/ground.mjs).
//
// Light comes from the north-west with two fill lights. Land is a dark blue-grey that brightens with
// height and shading, with contour lines every 10 and 50 yards; water is teal, deeper is darker, with a
// bright shoreline. Where a building stands the roof is lifted a little, contour lines fade and the
// walls get a light edge. Built props (Ground.prop) are drawn the same way, pixel by pixel: lifted tone and an edge
// line on their outline. Land outside the sheet's own zone can keep less of its contrast, pulled toward one flat
// land tone; water and open sea are not changed. A continent or the world (pixels of 8 yards or more) has no
// contour lines and no buildings. A city inside one building model has no land to draw: surveyPlan draws its floor
// plan (tools/terrain/plan.mjs) in the same greys and edge lines.
import { blur, fillNan, gradient, percentile, roundHalfEven } from "./grid.mjs";
import { isFar } from "./ground.mjs";

export const OPEN_SEA = [5, 12, 19];
/** The flat tone, as RGB bytes, around the plan of a city inside a model; also the tone of its around sheet. */
export const CITY_OUTSIDE_BYTES = [20, 20, 22];
const CITY_OUTSIDE = CITY_OUTSIDE_BYTES.map((c) => c / 255);
const LIQUID_FILL = [null, [0.07, 0.17, 0.22], [0.3, 0.13, 0.07], [0.12, 0.22, 0.09]];
const LIQUID_RIM = [null, [0.2, 0.38, 0.45], [0.55, 0.28, 0.14], [0.3, 0.5, 0.2]];

const LAND = [0.95, 0.98, 1.07];
const OUTSIDE_TONE = LAND.map((c) => c * 0.12);
const WHOLE = 1 - 1e-4;
const LINE = [0.86, 0.89, 0.96];
const WALL = [0.78, 0.82, 0.92];
const DEEP = [0.022, 0.044, 0.066];
const SHALLOW = [0.05, 0.135, 0.175];
const SHORE = [0.34, 0.6, 0.68];
const FAR_DEEP = [0.02, 0.048, 0.076];
const FAR_SHALLOW = [0.045, 0.15, 0.195];
const FAR_SHORE = [0.38, 0.66, 0.74];

const clip = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

function hillshade(gx, gy, zf, az, alt) {
  const a = (az * Math.PI) / 180, e = (alt * Math.PI) / 180;
  const sa = Math.sin(a), ca = Math.cos(a), se = Math.sin(e), ce = Math.cos(e);
  return (x, y) => {
    const nx = -x * zf, ny = -y * zf;
    return (nx * sa * ce - ny * ca * ce + se) / Math.sqrt(nx * nx + ny * ny + 1);
  };
}

function shading(h, w, ht, cell, zf) {
  const gy = gradient(h, w, ht, cell, 0), gx = gradient(h, w, ht, cell, 1);
  const main = hillshade(gx, gy, zf, 315, 45), fillA = hillshade(gx, gy, zf, 15, 50), fillB = hillshade(gx, gy, zf, 255, 50);
  const base = 0.62 * Math.sin(Math.PI / 4) + 0.38 * Math.sin((50 * Math.PI) / 180);
  const light = new Float32Array(h.length), slope = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    light[i] = 0.62 * main(gx[i], gy[i]) + 0.19 * fillA(gx[i], gy[i]) + 0.19 * fillB(gx[i], gy[i]) - base;
    slope[i] = Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]);
  }
  return { light, slope };
}

function contour(h, w, ht, cell, interval, width) {
  const gy = gradient(h, w, ht, cell, 0), gx = gradient(h, w, ht, cell, 1);
  const out = new Float32Array(h.length);
  for (let i = 0; i < h.length; i++) {
    const grad = (Math.sqrt(gx[i] * gx[i] + gy[i] * gy[i]) * cell) / interval + 1e-6;
    const f = h[i] / interval;
    const d = Math.abs(f - roundHalfEven(f)) / grad;
    out[i] = clip(width / 2 + 0.5 - d, 0, 1) * clip(1.6 - grad * 1.3, 0, 1);
  }
  return out;
}

const edge = (mask, w, h) => {
  const soft = blur(mask, w, h, 1);
  const gy = gradient(soft, w, h, 1, 0), gx = gradient(soft, w, h, 1, 1);
  return gx.map((x, i) => clip(Math.sqrt(x * x + gy[i] * gy[i]) * 2.2, 0, 1));
};

const floatMask = (m) => new Float32Array(m);

const toBytes = (rgb) => {
  const out = new Uint8Array((rgb.length / 3) * 4);
  for (let i = 0, o = 0; i < rgb.length; i += 3, o += 4) {
    out[o] = clip(rgb[i], 0, 1) * 255 + 0.5;
    out[o + 1] = clip(rgb[i + 1], 0, 1) * 255 + 0.5;
    out[o + 2] = clip(rgb[i + 2], 0, 1) * 255 + 0.5;
    out[o + 3] = 255;
  }
  return out;
};

function wallLines(g, cover) {
  const { width: w, height: h, raw } = g;
  const wall = new Float32Array(w * h);
  if (!raw) return wall;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!cover[i]) continue;
      let lo = Infinity, hi = -Infinity;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const v = raw[clip(y + dy, 0, h - 1) * w + clip(x + dx, 0, w - 1)];
          if (v < lo) lo = v;
          if (v > hi) hi = v;
        }
      }
      wall[i] = clip((hi - lo - 4) / 3, 0, 1) * cover[i];
    }
  }
  return wall;
}

function propLook(g) {
  const { width: w, height: h, prop } = g;
  const lift = new Float32Array(w * h), line = new Float32Array(w * h);
  const at = (x, y) => x >= 0 && y >= 0 && x < w && y < h && prop[y * w + x] > 0;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (prop[i] <= 0) continue;
      lift[i] = 0.1 + 0.05 * clip(prop[i] / 3, 0, 1);
      if (!(at(x - 1, y) && at(x + 1, y) && at(x, y - 1) && at(x, y + 1))) line[i] = 1;
    }
  }
  return { lift, line };
}

const landHeights = (g) => {
  const land = new Float32Array(g.heights.length);
  let n = 0;
  for (let i = 0; i < g.heights.length; i++) if (!g.water[i]) land[n++] = g.heights[i];
  return land.subarray(0, n);
};

const landKeep = (g, keep, i) => {
  if (!g.own || keep >= 1) return 1;
  const f = keep + (1 - keep) * g.own[i];
  return f >= WHOLE ? 1 : f;
};

/**
 * The land tone range of a Ground: { lo, hi } in yards for the tile look, { peak } for the far look. A Ground
 * drawn next to another passes the other's range to `survey` to share its tones.
 */
export function toneOf(g) {
  if (isFar(g)) return { peak: Math.max(percentile(landHeights(g), 99.8), 1e-6) };
  const land = landHeights(g);
  return { lo: percentile(land, 1), hi: percentile(land, 99.7) };
}

/**
 * RGBA bytes of the Survey look of a Ground. Land outside the zone (Ground.own) keeps `keep` (0 to 1) of
 * its contrast against one flat land tone; with `keep` 1 or no zone the whole sheet is drawn at full strength.
 * `tone` (from `toneOf`) replaces the Ground's own land tone range.
 */
export function survey(g, keep = 1, tone = toneOf(g)) {
  return isFar(g) ? surveyFar(g, keep, tone) : surveyTiles(g, keep, tone);
}

function hideAroundEmpty(line, empty, w, ht) {
  const drop = [];
  for (let y = 0; y < ht; y++) {
    for (let x = 0; x < w; x++) {
      if (!line[y * w + x]) continue;
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const yy = y + dy, xx = x + dx;
          if (yy >= 0 && yy < ht && xx >= 0 && xx < w && empty[yy * w + xx]) drop.push(y * w + x);
        }
      }
    }
  }
  for (const i of drop) line[i] = 0;
}

function surveyTiles(g, keep, tone) {
  const { width: w, height: ht, cell, heights: h, water, depth } = g;
  const n = w * ht;
  const cover = blur(g.built, w, ht, 1);
  const wall = wallLines(g, cover);
  const look = g.prop ? propLook(g) : null;
  if (look) for (let i = 0; i < n; i++) wall[i] = Math.max(wall[i], look.line[i]);
  const built = g.raw !== null;
  const { light, slope } = shading(h, w, ht, cell, 3.0);
  const smooth = blur(h, w, ht, Math.max(2, roundHalfEven(40 / cell)));
  const { lo, hi } = tone;
  const calm = blur(h, w, ht, Math.max(1, roundHalfEven(4 / cell)));
  const minor = contour(calm, w, ht, cell, 10, 0.9), major = contour(calm, w, ht, cell, 50, 1.5);
  const shore = edge(floatMask(water), w, ht);
  if (g.empty) hideAroundEmpty(shore, g.empty, w, ht);
  const soft = blur(floatMask(water), w, ht, 1);
  const shelf = depth.map((d) => -clip(d, 0, 30));
  const bathy = contour(shelf, w, ht, cell, 5, 0.9);
  const around = built ? blur(h, w, ht, roundHalfEven(60 / cell)) : null;
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const e = clip((h[i] - lo) / (hi - lo), 0, 1);
    const ridge = clip((h[i] - smooth[i]) / 14, -1, 1);
    let lum = 0.15 + 0.13 * e ** 0.8 + 0.5 * clip(light[i], -0.34, 0.42) + 0.045 * ridge - 0.04 * clip(slope[i] * 1.2, 0, 1);
    if (built) lum += cover[i] * (0.055 + 0.075 * clip((h[i] - around[i]) / 22, -1, 1));
    if (look) lum += look.lift[i];
    lum = clip(lum, 0.03, 0.75);
    const a = Math.max(minor[i] * (1 - 0.85 * cover[i]) * 0.2, major[i] * (1 - 0.6 * cover[i]) * 0.5) * (1 - soft[i]);
    const wl = wall[i] * 0.42;
    const d = clip(depth[i] / 26, 0, 1) ** 0.7;
    const bath = bathy[i] * water[i] * (depth[i] < 29 ? 1 : 0) * (depth[i] > 1 ? 1 : 0);
    const s = shore[i] * 0.85;
    const kept = landKeep(g, keep, i);
    for (let k = 0; k < 3; k++) {
      let v = lum * LAND[k];
      v = v * (1 - a) + LINE[k] * a;
      v = v * (1 - wl) + WALL[k] * wl;
      if (kept !== 1) v = OUTSIDE_TONE[k] + (v - OUTSIDE_TONE[k]) * kept;
      const sea = SHALLOW[k] * (1 - d) + DEEP[k] * d + bath * 0.045;
      v = v * (1 - soft[i]) + sea * soft[i];
      rgb[i * 3 + k] = v * (1 - s) + SHORE[k] * s;
    }
  }
  return toBytes(rgb);
}

/** The floor tone range of a Plan: { lo, hi } in yards over the pixels that have a floor. */
export function planToneOf(plan) {
  const floors = plan.floor.filter((v) => !Number.isNaN(v));
  return { lo: percentile(floors, 1), hi: percentile(floors, 99.7) };
}

/**
 * RGBA bytes of the Survey look of a Plan (tools/terrain/plan.mjs): floors in the land greys shaded by height, wall and
 * step edges in the building-edge line, liquids as muted fills, everything else the one flat CITY_OUTSIDE tone.
 */
export function surveyPlan(plan, tone = planToneOf(plan)) {
  const { width: w, height: ht, cell, floor, solid, liquid } = plan;
  const n = w * ht;
  const hasFloor = new Float32Array(n), inside = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    hasFloor[i] = Number.isNaN(floor[i]) ? 0 : 1;
    inside[i] = hasFloor[i] || liquid[i] ? 1 : 0;
  }
  const h = fillNan(floor, w, ht, Math.ceil(12 / cell));
  const { light } = shading(h, w, ht, cell, 6.0);
  const alpha = blur(inside, w, ht, 1);
  const outline = edge(inside, w, ht);
  const wet = [null, ...[1, 2, 3].map((k) => {
    const mask = new Float32Array(n);
    let any = false;
    for (let i = 0; i < n; i++) if (liquid[i] === k) { mask[i] = 1; any = true; }
    return any ? { soft: blur(mask, w, ht, 1), rim: edge(mask, w, ht) } : null;
  })];
  const { lo, hi } = tone;
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const e = clip((h[i] - lo) / (hi - lo), 0, 1);
    let lo3 = Infinity, hi3 = -Infinity;
    const x = i % w, y = (i - x) / w;
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const v = floor[clip(y + dy, 0, ht - 1) * w + clip(x + dx, 0, w - 1)];
        if (v < lo3) lo3 = v;
        if (v > hi3) hi3 = v;
      }
    }
    const step = hasFloor[i] && hi3 - lo3 > 0 ? clip((hi3 - lo3 - 3) / 3, 0, 1) : 0;
    const lum = clip(0.16 + 0.2 * e ** 0.5 + 0.5 * clip(light[i], -0.34, 0.42), 0.03, 0.75);
    const wl = Math.max(step, clip(solid[i] * 1.5, 0, 1)) * 0.5;
    for (let k = 0; k < 3; k++) {
      let v = lum * LAND[k];
      v = v * (1 - wl) + WALL[k] * wl;
      for (let kind = 1; kind <= 3; kind++) {
        const f = wet[kind];
        if (!f) continue;
        v = v * (1 - f.soft[i]) + LIQUID_FILL[kind][k] * f.soft[i];
        v = v * (1 - f.rim[i] * 0.5) + LIQUID_RIM[kind][k] * f.rim[i] * 0.5;
      }
      v = CITY_OUTSIDE[k] + (v - CITY_OUTSIDE[k]) * alpha[i];
      rgb[i * 3 + k] = v * (1 - outline[i] * 0.55) + WALL[k] * outline[i] * 0.55;
    }
  }
  return toBytes(rgb);
}

function surveyFar(g, keep, tone) {
  const { width: w, height: ht, cell, heights: h, water } = g;
  const n = w * ht;
  const { light } = shading(h, w, ht, cell, 4.0);
  const { peak } = tone;
  const soft = blur(floatMask(water), w, ht, 1);
  const shore = edge(floatMask(water), w, ht);
  const rgb = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const e = clip(h[i] / peak, 0, 1);
    const lum = clip(0.24 + 0.16 * e ** 0.7 + 0.6 * clip(light[i], -0.3, 0.42), 0.05, 0.9);
    const d = clip(-h[i] / 60, 0, 1);
    const s = shore[i] * 0.7;
    const kept = landKeep(g, keep, i);
    for (let k = 0; k < 3; k++) {
      const sea = FAR_SHALLOW[k] * (1 - d) + FAR_DEEP[k] * d;
      let land = lum * LAND[k];
      if (kept !== 1) land = OUTSIDE_TONE[k] + (land - OUTSIDE_TONE[k]) * kept;
      const v = land * (1 - soft[i]) + sea * soft[i];
      rgb[i * 3 + k] = v * (1 - s) + FAR_SHORE[k] * s;
    }
  }
  return toBytes(rgb);
}
