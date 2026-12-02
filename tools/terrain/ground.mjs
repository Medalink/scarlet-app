// Samples the ground of one frame at a pixel size: heights, water, and the buildings standing on it.
//
// Ground = { width, height, cell, heights, water, depth, built, raw, own }, all grids of width * height:
//   heights  yards above the sea; with buildings merged, the roofs too, smoothed over one pixel
//   water    1 where water covers the ground and is not under a building
//   depth    yards of water above the ground
//   built    1 where a building stands, else 0
//   raw      the merged heights before smoothing (null with no buildings merged)
//   prop     yards a built prop (tools/terrain/props.mjs) rises above the ground or roof under it, 0 where none
//            (absent unless props were asked for)
//   own      0 to 1, the share of the pixel inside the frame's own zone, softened across about half a chunk
//            (null when the frame has no zone); a tile with no file is outside the zone
// `cell` is yards per pixel. Every frame reads the terrain tiles. Under FAR_FROM yards per pixel the tiles
// are resampled and the buildings of the frame are merged; from FAR_FROM up the tiles are read one at a time
// and the cells under each pixel are averaged, with no buildings. A pixel with no tile under it is open sea.
// The sea spreads over dry ground: water within a yard of sea level is sea, and dry ground below sea level that
// touches sea, directly or through other such ground, becomes sea with a depth from its height. Basins the sea
// cannot reach stay land.
import fs from "node:fs";
import path from "node:path";

import { BILINEAR, blur, box, fillNan, open, resample } from "./grid.mjs";
import { HALF, NO_GROUND, TILE, TILE_GRID, buildingTriangles, forgetModels, mapDir, readBuildings, readTile, zoneAreas } from "./files.mjs";
import { forgetFiller, fillerChunks } from "./filler.mjs";
import { PROP_FLOOR, forgetProps, frameProps, propTriangles } from "./objects.mjs";

export const FAR_FROM = 8;
const NONE = -1e9;
const SEA_LEVEL_WITHIN = 1;
const CHUNK = TILE / 16;
const MAX_SUBSAMPLES = 8;
const CHUNKS_ACROSS_MAP = 64 * 16;
const onMap = (chunk) => chunk >= 0 && chunk < CHUNKS_ACROSS_MAP;

/**
 * Game maps whose terrain tiles carry a flat base layer under the real land, with the height under which
 * ground is that base and not land. Zephras Isle (map 2991) stands about 700 yards up on base terrain at
 * about 1 yard, which would be drawn as land all round the island; under 50 yards it is open sea.
 */
export const BARE_BASE = new Map([[2991, 50]]);

export const isFar = (ground) => ground.cell >= FAR_FROM;

/**
 * @param opts { buildings: boolean, props: boolean, filler: boolean } `props` adds the built props to a ground that has
 * buildings. `filler` draws the map's filler ground (tools/terrain/filler.mjs) as open sea (water already on the ground stays), so only real ground,
 * buildings and water show; it applies to ground read tile by tile, under FAR_FROM yards per pixel.
 */
export function sampleGround(dir, frame, width, height, opts = {}) {
  const cell = (frame.yWest - frame.yEast) / width;
  const areas = new Map();
  const ground = cell < FAR_FROM ? fromTiles(dir, frame, width, height, opts.buildings !== false, areas, Boolean(opts.props), Boolean(opts.filler)) : fromCoarseTiles(dir, frame, width, height, areas);
  ground.own = frame.zone ? ownShare(frame, ground, areas, zoneAreas(dir, frame.zone)) : null;
  return ground;
}

function ownShare(frame, ground, areas, inside) {
  const { width, height, cell } = ground;
  const cellX = (frame.xNorth - frame.xSouth) / height;
  const k = Math.min(MAX_SUBSAMPLES, Math.ceil((Math.max(cell, cellX) * 3) / CHUNK));
  const columns = Int32Array.from({ length: width * k }, (_, c) => Math.floor((HALF - (frame.yWest - ((c + 0.5) * cell) / k)) / CHUNK));
  const rows = Int32Array.from({ length: height * k }, (_, r) => Math.floor((HALF - (frame.xNorth - ((r + 0.5) * cellX) / k)) / CHUNK));
  const own = new Float32Array(width * height);
  for (let r = 0; r < rows.length; r++) {
    const iy = rows[r];
    for (let c = 0; c < columns.length; c++) {
      const ix = columns[c];
      const area = !onMap(ix) || !onMap(iy) ? undefined : areas.get(Math.floor(iy / 16) * 64 + Math.floor(ix / 16));
      if (area && inside.has(area[(iy % 16) * 16 + (ix % 16)])) own[Math.floor(r / k) * width + Math.floor(c / k)] += 1 / (k * k);
    }
  }
  const soften = Math.round(CHUNK / 8 / Math.max(cell, cellX));
  return soften >= 1 ? blur(own, width, height, soften) : own;
}

function spreadSea(ground) {
  const { width, height, heights, water, depth } = ground;
  const queue = new Int32Array(width * height);
  let head = 0, tail = 0;
  for (let i = 0; i < queue.length; i++) {
    if (water[i] && Math.abs(heights[i] + depth[i]) <= SEA_LEVEL_WITHIN) queue[tail++] = i;
  }
  while (head < tail) {
    const i = queue[head++], x = i % width;
    for (const j of [x > 0 ? i - 1 : -1, x < width - 1 ? i + 1 : -1, i - width, i + width]) {
      if (j < 0 || j >= queue.length || water[j] || heights[j] >= 0) continue;
      water[j] = 1;
      depth[j] = Math.max(-heights[j], 0);
      queue[tail++] = j;
    }
  }
  return ground;
}

function sourceBox(frame, width, height, step) {
  const left = (HALF - frame.yWest) / step, right = (HALF - frame.yEast) / step;
  const top = (HALF - frame.xNorth) / step, bottom = (HALF - frame.xSouth) / step;
  return [left + 0.5, top + 0.5, right + 0.5, bottom + 0.5, (right - left) / width, (bottom - top) / height];
}

const pixelOf = (offset, stride, length, from, step, size) =>
  Int32Array.from({ length }, (_, k) => {
    const p = Math.floor((offset + k * stride - from) / step);
    return p >= 0 && p < size ? p : -1;
  });

function fromCoarseTiles(dir, frame, width, height, areas) {
  const [x0, y0, x1, y1, sx, sy] = sourceBox(frame, width, height, TILE / TILE_GRID);
  const n = width * height;
  const bare = BARE_BASE.get(frame.map) ?? -Infinity;
  const total = new Float64Array(n), count = new Uint32Array(n);
  const cells = new Uint32Array(n), wet = new Uint32Array(n), levels = new Float64Array(n);
  const tile = (v) => Math.min(Math.max(v, 0), 63);
  const folder = path.join(mapDir(dir, frame.map), "root");
  for (let ty = tile(Math.floor((y0 - 0.5) / TILE_GRID)); ty <= tile(Math.floor((y1 - 0.5) / TILE_GRID)); ty++) {
    for (let tx = tile(Math.floor((x0 - 0.5) / TILE_GRID)); tx <= tile(Math.floor((x1 - 0.5) / TILE_GRID)); tx++) {
      const file = path.join(folder, `${tx}_${ty}.adt`);
      if (!fs.existsSync(file)) continue;
      const t = readTile(file);
      areas.set(ty * 64 + tx, t.area);
      const pc = pixelOf(tx * TILE_GRID + 0.5, 1, TILE_GRID, x0, sx, width), pr = pixelOf(ty * TILE_GRID + 0.5, 1, TILE_GRID, y0, sy, height);
      for (let r = 0; r < TILE_GRID; r++) {
        if (pr[r] < 0) continue;
        for (let c = 0; c < TILE_GRID; c++) {
          const z = t.height[r * 257 + c];
          if (pc[c] < 0 || z === NO_GROUND || z < bare) continue;
          total[pr[r] * width + pc[c]] += z;
          count[pr[r] * width + pc[c]]++;
        }
      }
      const lc = pixelOf(tx * TILE_GRID + 1.5, 2, 128, x0, sx, width), lr = pixelOf(ty * TILE_GRID + 1.5, 2, 128, y0, sy, height);
      for (let r = 0; r < 128; r++) {
        if (lr[r] < 0) continue;
        for (let c = 0; c < 128; c++) {
          if (lc[c] < 0) continue;
          const at = lr[r] * width + lc[c], v = t.level[r * 128 + c];
          cells[at]++;
          if (Number.isFinite(v)) { wet[at]++; levels[at] += v; }
        }
      }
    }
  }
  const heights = new Float32Array(n), water = new Uint8Array(n), depth = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    if (!count[i]) { heights[i] = NO_GROUND; water[i] = 1; depth[i] = -NO_GROUND; continue; }
    heights[i] = total[i] / count[i];
    const level = wet[i] ? levels[i] / wet[i] : NaN;
    water[i] = wet[i] / cells[i] > 0.35 && level > heights[i] + 0.05 ? 1 : 0;
    depth[i] = water[i] ? level - heights[i] : 0;
  }
  return spreadSea({ width, height, cell: (frame.yWest - frame.yEast) / width, heights, water, depth, built: new Float32Array(n), raw: null });
}

function tileWindow(frame, width, height) {
  const [x0, y0, x1, y1, sx, sy] = sourceBox(frame, width, height, TILE / TILE_GRID);
  const reach = 2 * Math.max(sx, sy, 1) + 2;
  const clamp = (t) => Math.min(Math.max(t, 0), 63);
  return {
    box: [x0, y0, x1, y1],
    tx0: clamp(Math.floor((x0 - reach) / TILE_GRID) - 1), tx1: clamp(Math.floor((x1 + reach) / TILE_GRID) + 1),
    ty0: clamp(Math.floor((y0 - reach) / TILE_GRID) - 1), ty1: clamp(Math.floor((y1 + reach) / TILE_GRID) + 1),
  };
}

function mosaic(dir, map, win, areas) {
  const nx = win.tx1 - win.tx0 + 1, ny = win.ty1 - win.ty0 + 1;
  const hw = nx * 256 + 1, hh = ny * 256 + 1, lw = nx * 128, lh = ny * 128;
  const out = {
    hw, hh, lw, lh,
    height: new Float32Array(hw * hh).fill(NO_GROUND),
    level: new Float32Array(lw * lh).fill(NaN),
    holes: new Uint8Array(lw * lh),
  };
  const missing = [];
  for (let ty = win.ty0; ty <= win.ty1; ty++) {
    for (let tx = win.tx0; tx <= win.tx1; tx++) {
      const file = path.join(mapDir(dir, map), "root", `${tx}_${ty}.adt`);
      const j = ty - win.ty0, i = tx - win.tx0;
      if (!fs.existsSync(file)) { missing.push([j, i]); continue; }
      const t = readTile(file);
      areas.set(ty * 64 + tx, t.area);
      const bare = BARE_BASE.get(map);
      if (bare !== undefined) for (let k = 0; k < t.height.length; k++) if (t.height[k] < bare) t.height[k] = NO_GROUND;
      const east = fs.existsSync(path.join(mapDir(dir, map), "root", `${tx + 1}_${ty}.adt`)) ? 257 : 256;
      const south = fs.existsSync(path.join(mapDir(dir, map), "root", `${tx}_${ty + 1}.adt`)) ? 257 : 256;
      for (let r = 0; r < south; r++) out.height.set(t.height.subarray(r * 257, r * 257 + east), (j * 256 + r) * hw + i * 256);
      for (let r = 0; r < 128; r++) {
        out.level.set(t.level.subarray(r * 128, r * 128 + 128), (j * 128 + r) * lw + i * 128);
        out.holes.set(t.holes.subarray(r * 128, r * 128 + 128), (j * 128 + r) * lw + i * 128);
      }
    }
  }
  const bare = BARE_BASE.get(map);
  if (bare !== undefined) {
    const above = new Uint8Array(out.height.length);
    for (let k = 0; k < above.length; k++) above[k] = out.height[k] >= bare ? 1 : 0;
    const land = open(above, hw, hh, 5);
    for (let k = 0; k < land.length; k++) if (!land[k]) out.height[k] = NO_GROUND;
  }
  for (const [j, i] of missing) {
    for (let r = 0; r < 128; r++) out.level.fill(0, (j * 128 + r) * lw + i * 128, (j * 128 + r) * lw + i * 128 + 128);
  }
  return out;
}

function clearFiller(dir, frame, ground) {
  const { width, height, heights, water, depth } = ground;
  const filler = fillerChunks(dir, frame.map);
  ground.empty = new Uint8Array(width * height);
  const cellX = (frame.xNorth - frame.xSouth) / height;
  for (let j = 0; j < height; j++) {
    const iy = Math.floor((HALF - (frame.xNorth - (j + 0.5) * cellX)) / CHUNK);
    for (let i = 0; i < width; i++) {
      const ix = Math.floor((HALF - (frame.yWest - (i + 0.5) * ground.cell)) / CHUNK);
      if (!onMap(ix) || !onMap(iy) || !filler[iy * CHUNKS_ACROSS_MAP + ix]) continue;
      const at = j * width + i;
      if (water[at]) continue;
      heights[at] = NO_GROUND;
      water[at] = 1;
      depth[at] = -NO_GROUND;
      ground.empty[at] = 1;
    }
  }
  forgetFiller(dir, frame.map);
}

function fromTiles(dir, frame, width, height, withBuildings, areas, withProps, withoutFiller) {
  const win = tileWindow(frame, width, height);
  const m = mosaic(dir, frame.map, win, areas);
  const [x0, y0, x1, y1] = win.box;
  const hx = win.tx0 * TILE_GRID, hy = win.ty0 * TILE_GRID;
  const heights = resample(m.height, m.hw, m.hh, [x0 - hx, y0 - hy, x1 - hx, y1 - hy], width, height);
  const half = [(x0 - 0.5) / 2 - win.tx0 * 128, (y0 - 0.5) / 2 - win.ty0 * 128, (x1 - 0.5) / 2 - win.tx0 * 128, (y1 - 0.5) / 2 - win.ty0 * 128];
  const wetCells = m.level.map((v) => (Number.isFinite(v) ? 1 : 0));
  const wet = resample(wetCells, m.lw, m.lh, half, width, height, BILINEAR);
  const lvl = resample(fillNan(m.level, m.lw, m.lh), m.lw, m.lh, half, width, height, BILINEAR);
  const water = new Uint8Array(width * height);
  const depth = new Float32Array(width * height);
  const bare = BARE_BASE.get(frame.map) ?? -Infinity;
  for (let i = 0; i < water.length; i++) {
    if (heights[i] < bare) {
      heights[i] = NO_GROUND;
      water[i] = 1;
      depth[i] = -NO_GROUND;
      continue;
    }
    water[i] = wet[i] > 0.35 && lvl[i] > heights[i] + 0.05 ? 1 : 0;
    depth[i] = water[i] ? lvl[i] - heights[i] : 0;
  }
  const ground = spreadSea({ width, height, cell: (frame.yWest - frame.yEast) / width, heights, water, depth, built: new Float32Array(width * height), raw: null });
  if (withoutFiller) clearFiller(dir, frame, ground);
  if (withBuildings) merge(dir, frame, ground, m, win);
  if (withBuildings && withProps) ground.prop = propHeights(dir, frame, ground);
  return ground;
}

function holeGrid(frame, ground, m, win) {
  const { width, height } = ground;
  const hole = new Uint8Array(width * height);
  for (let j = 0; j < height; j++) {
    const row = Math.trunc((HALF - (frame.xNorth - ((j + 0.5) * (frame.xNorth - frame.xSouth)) / height)) / TILE * 128) - win.ty0 * 128;
    for (let i = 0; i < width; i++) {
      const col = Math.trunc((HALF - (frame.yWest - ((i + 0.5) * (frame.yWest - frame.yEast)) / width)) / TILE * 128) - win.tx0 * 128;
      hole[j * width + i] = row >= 0 && col >= 0 && row < m.lh && col < m.lw ? m.holes[row * m.lw + col] : 0;
    }
  }
  return hole;
}

/** The buildings placed in a frame (readBuildings records), by unique id, each once. */
export function frameBuildings(dir, frame) {
  const seen = new Map();
  const t = (v) => Math.min(Math.max(v, 0), 63);
  const tx0 = t(Math.floor((HALF - frame.yWest) / TILE) - 1), tx1 = t(Math.floor((HALF - frame.yEast) / TILE) + 1);
  const ty0 = t(Math.floor((HALF - frame.xNorth) / TILE) - 1), ty1 = t(Math.floor((HALF - frame.xSouth) / TILE) + 1);
  for (let ty = ty0; ty <= ty1; ty++) {
    for (let tx = tx0; tx <= tx1; tx++) for (const b of readBuildings(dir, frame.map, tx, ty)) seen.set(b.uid, b);
  }
  return [...seen.values()].filter((b) => !(b.box[3] < frame.xSouth || b.box[0] > frame.xNorth || b.box[4] < frame.yEast || b.box[1] > frame.yWest));
}

const touches = (b, t) => !(b.box[3] < t.x0 || b.box[0] > t.x1 || b.box[4] < t.y0 || b.box[1] > t.y1);

function joined(parts) {
  const out = new Float64Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function roofsOver(arrays, box) {
  const keep = [];
  for (const a of arrays) {
    for (let k = 0; k < a.length; k += 9) {
      const xs = [a[k], a[k + 3], a[k + 6]], ys = [a[k + 1], a[k + 4], a[k + 7]];
      if (Math.max(...xs) < box.x0 || Math.min(...xs) > box.x1 || Math.max(...ys) < box.y0 || Math.min(...ys) > box.y1) continue;
      keep.push(a.subarray(k, k + 9));
    }
  }
  return joined(keep);
}

function span(t) {
  const box = { x0: Infinity, x1: -Infinity, y0: Infinity, y1: -Infinity };
  for (let i = 0; i < t.length; i += 3) {
    box.x0 = Math.min(box.x0, t[i]); box.x1 = Math.max(box.x1, t[i]);
    box.y0 = Math.min(box.y0, t[i + 1]); box.y1 = Math.max(box.y1, t[i + 1]);
  }
  return box;
}

/**
 * The triangles standing in a frame, as { triangles, propFrom, cover }, in world yards as `buildingTriangles` gives
 * them: one item per building in unique-id order, then with `opts.props` one per built terrain prop. `propFrom` is
 * the index in `triangles` where the built props of the building's doodad sets start (the length when there are
 * none; 0 for a terrain prop). `cover` holds the triangles of the buildings a terrain prop overlaps, which can hide
 * it, or null. Props are the built models of tools/terrain/props.mjs whose footprint is at least `opts.floor` yards.
 * Models are forgotten when the last item has been handed out.
 */
export function* frameBuildingTriangles(dir, frame, opts = {}) {
  try {
    const list = frameBuildings(dir, frame).sort((p, q) => p.uid - q.uid);
    const floor = opts.floor ?? PROP_FLOOR;
    const props = opts.props ? frameProps(dir, frame, list) : null;
    const known = new Map();
    const shape = (b) => {
      if (!props) return buildingTriangles(dir, b);
      if (!known.has(b.uid)) known.set(b.uid, buildingTriangles(dir, b));
      return known.get(b.uid);
    };
    for (const b of list) {
      const own = shape(b);
      const doodads = props ? props.inBuilding.get(b.uid).map((d) => propTriangles(dir, d, floor)).filter(Boolean) : [];
      yield { triangles: doodads.length ? joined([own, ...doodads]) : own, propFrom: own.length, cover: null };
    }
    for (const p of props ? props.tile : []) {
      const triangles = propTriangles(dir, p, floor);
      if (!triangles) continue;
      const box = span(triangles);
      const over = list.filter((b) => touches(b, box));
      const cover = over.length ? roofsOver(over.map(shape), box) : null;
      yield { triangles, propFrom: 0, cover: cover?.length ? cover : null };
    }
  } finally {
    forgetModels();
    forgetProps();
  }
}

/**
 * The building a city inside a model is: of the buildings placed in the frame, the one whose box covers the most of
 * the frame's rectangle. Fails when another building covers at least half as much.
 */
export function cityBuilding(dir, frame) {
  const span = (lo, hi, from, to) => Math.max(0, Math.min(hi, to) - Math.max(lo, from));
  const area = (b) => span(b.box[0], b.box[3], frame.xSouth, frame.xNorth) * span(b.box[1], b.box[4], frame.yEast, frame.yWest);
  const [first, second] = frameBuildings(dir, frame).sort((p, q) => area(q) - area(p));
  if (!first) throw new Error(`no building stands in the rectangle of map ${frame.map}`);
  if (second && area(second) * 2 >= area(first)) throw new Error(`buildings ${first.fid} and ${second.fid} both cover the rectangle of map ${frame.map}`);
  return first;
}

function triangle(top, width, height, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const corners = [[ax, ay, az], [bx, by, bz], [cx, cy, cz]];
  for (const [px, py, pz] of corners) {
    const i = Math.floor(px), j = Math.floor(py);
    if (i >= 0 && i < width && j >= 0 && j < height && pz > top[j * width + i]) top[j * width + i] = pz;
  }
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  if (area === 0) return;
  const j0 = Math.max(Math.ceil(Math.min(ay, by, cy) - 0.5), 0), j1 = Math.min(Math.floor(Math.max(ay, by, cy) - 0.5), height - 1);
  const i0 = Math.max(Math.ceil(Math.min(ax, bx, cx) - 0.5), 0), i1 = Math.min(Math.floor(Math.max(ax, bx, cx) - 0.5), width - 1);
  for (let j = j0; j <= j1; j++) {
    const y = j + 0.5;
    for (let i = i0; i <= i1; i++) {
      const x = i + 0.5;
      const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const z = wa * az + wb * bz + wc * cz;
      if (z > top[j * width + i]) top[j * width + i] = z;
    }
  }
}

function edge(top, width, height, x0, y0, z0, x1, y1, z1) {
  const steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2));
  if (steps > 4 * (width + height)) return;
  for (let s = 0; s <= steps; s++) {
    const f = s / steps, x = Math.floor(x0 + (x1 - x0) * f), y = Math.floor(y0 + (y1 - y0) * f);
    if (x < 0 || y < 0 || x >= width || y >= height) continue;
    const z = z0 + (z1 - z0) * f;
    if (z > top[y * width + x]) top[y * width + x] = z;
  }
}

function drawTriangles(top, frame, ground, t, edges = false) {
  const { width, height } = ground;
  const cx = (frame.yWest - frame.yEast) / width, cy = (frame.xNorth - frame.xSouth) / height;
  for (let k = 0; k < t.length; k += 9) {
    const px = (n) => (frame.yWest - t[k + n * 3 + 1]) / cx;
    const py = (n) => (frame.xNorth - t[k + n * 3]) / cy;
    triangle(top, width, height, px(0), py(0), t[k + 2], px(1), py(1), t[k + 5], px(2), py(2), t[k + 8]);
    if (!edges) continue;
    for (let n = 0; n < 3; n++) {
      const m = (n + 1) % 3;
      edge(top, width, height, px(n), py(n), t[k + n * 3 + 2], px(m), py(m), t[k + m * 3 + 2]);
    }
  }
}

function rasterize(dir, frame, ground, list) {
  const top = new Float32Array(ground.width * ground.height).fill(NONE);
  for (const b of list) drawTriangles(top, frame, ground, buildingTriangles(dir, b));
  forgetModels();
  return top;
}

/** The sheet's pixel floor for a built prop, in pixels on its longer side. */
export const PROP_PIXELS = 2;
const MIN_RISE = 0.05;

function propHeights(dir, frame, ground) {
  const { width, height, cell, raw } = ground;
  const floor = Math.max(PROP_FLOOR, PROP_PIXELS * cell);
  const placed = frameProps(dir, frame, frameBuildings(dir, frame));
  const top = new Float32Array(width * height).fill(NONE);
  for (const p of [...placed.tile, ...[...placed.inBuilding.values()].flat()]) {
    const t = propTriangles(dir, p, floor);
    if (t) drawTriangles(top, frame, ground, t, true);
  }
  forgetProps();
  const rise = new Float32Array(width * height);
  for (let i = 0; i < rise.length; i++) if (top[i] > NONE / 2 && top[i] - raw[i] > MIN_RISE) rise[i] = top[i] - raw[i];
  return rise;
}

function merge(dir, frame, ground, m, win) {
  const { width, height, heights } = ground;
  const top = rasterize(dir, frame, ground, frameBuildings(dir, frame));
  const n = width * height;
  const hit = new Float32Array(n);
  for (let i = 0; i < n; i++) hit[i] = top[i] > -1e8 ? 1 : 0;
  const near = box(hit, width, height, 1);
  const seen = new Float32Array(n);
  for (let i = 0; i < n; i++) seen[i] = hit[i] ? top[i] : 0;
  const around = box(seen, width, height, 1);
  const hole = holeGrid(frame, ground, m, win);
  const raw = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const covered = near[i] > 0.34 || hit[i] === 1;
    const roof = hit[i] ? top[i] : around[i] / Math.max(near[i], 1e-3);
    ground.built[i] = covered ? 1 : 0;
    raw[i] = covered ? Math.max(roof, hole[i] ? NONE : heights[i]) : heights[i];
    if (covered) ground.water[i] = 0;
    if (!ground.water[i]) ground.depth[i] = 0;
  }
  ground.heights = box(raw, width, height, 1);
  ground.raw = raw;
}
