// node tools/terrain/detail.mjs <files dir> <out dir> [ids|all] [--check]
//
// Writes one "map detail" file per zone or city, <out dir>/<uiMapID>.detail: what a viewer needs to draw the
// Survey look (tools/terrain/relief.mjs) of that map live, sharp at any zoom, from the game's own terrain.
// <ids> is a comma list of UiMap ids, or `all` for every zone and city of app/src/openmap_maps.json plus Zephras
// Isle. Continents, the world and the two cities inside a model (Ironforge, Undercity) have no detail file: `all`
// skips them and naming one fails the run before anything is written (exit 2). --check reads every written file
// back with the decoder below, which shares nothing with the encoder but the constants, and compares it with the
// source: exit 1 when a ground height, a water surface or a building vertex is off by more than half its step, a
// cell is wet in one and dry in the other, an own share is off by more than 1/510, or a triangle is missing or
// faces down. Exit 1 also when a map fails or a building model is missing from the files folder.
//
// Every run also writes <out dir>/manifest.json, which lists every detail file in the folder:
//   { "format": 1, "maps": { "<uiMapID>": { "bytes": <file length>, "sha256": "<hex SHA-256 of the file>",
//     "continent": <as in the header>, "frame": { xNorth, xSouth, yWest, yEast } } } }
// A viewer that keeps a copy of a map's file needs a new one only when that map's sha256 changes. Two maps of one
// continent share world coordinates, so the frames tell a viewer which other maps lie around the one it shows,
// and it can draw them beside it, without opening their files. A file in the folder that is not a whole detail
// file of this version for the map its name gives is left out of the manifest and named, and the run exits 1.
//
// FILE (all numbers little-endian)
//   0   4 bytes   magic "SDTL"
//   4   u32       version, 1
//   8   u32       H, byte length of the header
//   12  H bytes   header: UTF-8 JSON, below
//   12+H          data area; every part is a zlib stream (RFC 1950, what DecompressionStream("deflate") reads)
//                 at `offset` (from the start of the data area) for `length` bytes, inflating to `raw` bytes.
//   A browser needs DataView, TextDecoder and DecompressionStream("deflate") and nothing else.
//
// HEADER { map, continent, zone, frame: { xNorth, xSouth, yWest, yEast }, parts: { ground, water, own, buildings } }
//   map is the UiMap id, continent the game's map id of the land the frame lies on (0 for Eastern Kingdoms, 1 for
//   Kalimdor, and any other id for a land of its own, such as 2991 for Zephras Isle), zone the area id of the
//   sheet's own zone, frame the world rectangle of the sheet.
//   World x runs north and y runs west, in yards. A grid or a mesh is stored the way the sheet is drawn: row r
//   (or coordinate qx) runs down the sheet, southwards, from `originX`, and column c (or qy) runs across the sheet,
//   eastwards, from `originY`:   x = originX - r * cell,   y = originY - c * cell.
//
// GRID PARTS (ground, water, own): { columns, rows, cell, originX, originY, base, scale, offset, length, raw }
//   ground and water hold one 16-bit unsigned value per cell, rows * columns of them, row by row, and every
//   cell is a point (cell r, c lies at x = originX - r * cell, y = originY - c * cell). `scale` is the step of the
//   value in yards and `base` the height of value 0. A map whose heights span more than 65534 steps of 0.05 uses
//   the next of 0.1, 0.2, 0.25, 0.5, 1 and 2 that fits.
//     ground  height = base + value * scale, the bare terrain (no buildings) on the terrain's own vertex grid,
//             cell 1600 / 3 / 256 yards, the grid reaching one to two cells past the frame on every side. Open
//             sea beyond the mapped tiles is -500.
//     water   value 0 is dry. Otherwise the water surface = base + (value - 1) * scale, on the same grid as the
//             ground; depth = surface - ground height. The sea the terrain's liquid layers lack but that reaches
//             low dry ground is included.
//   Both are stored predicted and byte-planed. Predictor, for cell (r, c) of the decoded values v:
//     left = c > 0 ? v[r][c-1] : r > 0 ? v[r-1][c] : 0
//     up   = r > 0 ? v[r-1][c] : left
//     both = r > 0 && c > 0 ? v[r-1][c-1] : left
//     p    = (left + up - both) mod 65536
//   residual s = v - p wrapped to a signed 16-bit number, stored as z = (s << 1) ^ (s >> 15) (zig-zag, 16 bits).
//   The inflated bytes are all low bytes of z, in cell order, then all high bytes. To decode, go cell by cell:
//   s = (z >> 1) ^ -(z & 1), v = (p + s) mod 65536.
//   own is `columns * rows` bytes, row by row, 0 to 255: the share of the cell inside the sheet's own zone (255
//   all inside), cell 1/8 chunk = 1600 / 3 / 16 / 8 yards, on the chunk lattice, softened as the sheets soften it.
//   Its value is share = byte / 255. It is stored without a predictor.
//
// BUILDINGS { vertices, triangles, originX, originY, cellX, cellY, offsetZ, scaleZ, offset, length, raw }
//   The triangles of the buildings a top-down view can show, welded. Vertex k of the mesh has integer coordinates
//   (qx, qy, qz), each 0 to 65535:  x = originX - qx * cellX,  y = originY - qy * cellY,  z = offsetZ + qz * scaleZ.
//   cellX and cellY are the quantisation steps in yards (the vertex lies within half a step of the source).
//   The inflated bytes are:
//     6 planes of `vertices` bytes, in this order: x low, x high, y low, y high, z low, z high. Each plane pair
//       holds, per vertex, the zig-zag 16-bit difference of the coordinate to the one of the vertex before
//       (the first vertex against 0), as in the predictor above.
//     3 * triangles unsigned LEB128 numbers (7 bits per byte, low bits first, high bit set while more follow):
//       the corners a, b, c of each triangle in turn. With `next` the number of vertices named so far (start 0),
//       a number n means vertex next - n; n = 0 is the vertex next, a vertex named for the first time, and
//       adds 1 to next.
//   Every triangle faces up: (b - a) x (c - a), computed on (qx, qy), is positive, and a viewer needs no culling.
//   A map with no building in its frame has vertices 0, triangles 0 and an empty stream.
//
// Imported, the file exports the encoder and runs nothing: groundPart(grid, heights), waterPart(grid, { heights, depth,
// water }), ownPart(grid, shares 0 to 1), buildingsPart(triangles as x, y, z corners, nine numbers each) and
// assemble(map, frame, parts) -> { bytes, sizes }, where `grid` is { columns, rows, cell, originX, originY } and
// `frame` is { map: continent, zone, xNorth, xSouth, yWest, yEast }. readFile is the Node reader that checks them.
//
// What the buildings part keeps: the source's triangles, those facing down turned over (a roof can be wound either
// way and the sheets take the highest surface), minus edge-on ones, minus those wholly outside the frame, minus those
// that no 0.1 yd sample sees from above (below the highest surface there, less 0.05 yd), minus those that collapse
// or repeat once welded. `base` of a grid part is the height of value 0; the own grid cell is 4.17 yd.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import zlib from "node:zlib";

import { HALF, TILE, TILE_GRID, readTable, takeAbsentModels } from "./files.mjs";
import { CITIES_IN_A_MODEL, allIds, sheetFor } from "./frames.mjs";
import { frameBuildingTriangles, sampleGround } from "./ground.mjs";

const MAGIC = "SDTL";
const VERSION = 1;
const STEP = TILE / TILE_GRID;
const CHUNK = TILE / 16;
const OWN_CELL = CHUNK / 8;
const VALUE_STEPS = [0.05, 0.1, 0.2, 0.25, 0.5, 1, 2];
const MAX_VALUE = 65534;
const EDGE_ON = 1e-4;
const SAMPLE = 0.1;
const HIDDEN_BY = 0.05;

const zigzag = (s) => ((s << 1) ^ (s >> 15)) & 0xffff;
const deflate = (bytes) => zlib.deflateSync(bytes, { level: 9, memLevel: 9 });

function stepFor(range) {
  for (const s of VALUE_STEPS) if (range / s <= MAX_VALUE) return s;
  throw new Error(`a range of ${range} yards does not fit 16 bits at ${VALUE_STEPS.at(-1)} yards a step`);
}

function rangeOf(values, skip) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (skip && skip(i)) continue;
    if (values[i] < lo) lo = values[i];
    if (values[i] > hi) hi = values[i];
  }
  return lo <= hi ? [lo, hi] : [0, 0];
}

function bytePlanes(u16) {
  const n = u16.length, out = new Uint8Array(n * 2);
  for (let i = 0; i < n; i++) { out[i] = u16[i] & 255; out[n + i] = u16[i] >> 8; }
  return out;
}

function predicted(u, columns, rows) {
  const z = new Uint16Array(u.length);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      const left = c ? u[i - 1] : r ? u[i - columns] : 0;
      const up = r ? u[i - columns] : left;
      const both = r && c ? u[i - columns - 1] : left;
      z[i] = zigzag(((u[i] - ((left + up - both + 65536) & 0xffff)) << 16) >> 16);
    }
  }
  return z;
}

function gridOf(frame) {
  const col0 = Math.floor((HALF - frame.yWest) / STEP) - 1, col1 = Math.ceil((HALF - frame.yEast) / STEP) + 1;
  const row0 = Math.floor((HALF - frame.xNorth) / STEP) - 1, row1 = Math.ceil((HALF - frame.xSouth) / STEP) + 1;
  const columns = col1 - col0 + 1, rows = row1 - row0 + 1;
  const yWest = HALF - (col0 - 0.5) * STEP, xNorth = HALF - (row0 - 0.5) * STEP;
  return {
    columns, rows, cell: STEP, originX: HALF - row0 * STEP, originY: HALF - col0 * STEP,
    frame: { ...frame, zone: 0, xNorth, xSouth: xNorth - rows * STEP, yWest, yEast: yWest - columns * STEP },
  };
}

function ownGridOf(frame) {
  const col0 = Math.floor((HALF - frame.yWest) / OWN_CELL), col1 = Math.ceil((HALF - frame.yEast) / OWN_CELL);
  const row0 = Math.floor((HALF - frame.xNorth) / OWN_CELL), row1 = Math.ceil((HALF - frame.xSouth) / OWN_CELL);
  const columns = col1 - col0, rows = row1 - row0;
  const yWest = HALF - col0 * OWN_CELL, xNorth = HALF - row0 * OWN_CELL;
  return {
    columns, rows, cell: OWN_CELL, originX: xNorth - OWN_CELL / 2, originY: yWest - OWN_CELL / 2,
    frame: { ...frame, xNorth, xSouth: xNorth - rows * OWN_CELL, yWest, yEast: yWest - columns * OWN_CELL },
  };
}

function groundPart(grid, heights) {
  const [lo, hi] = rangeOf(heights);
  const scale = stepFor(hi - lo);
  const u = Uint16Array.from(heights, (v) => Math.round((v - lo) / scale));
  const raw = bytePlanes(predicted(u, grid.columns, grid.rows));
  return { raw, meta: { columns: grid.columns, rows: grid.rows, cell: grid.cell, originX: grid.originX, originY: grid.originY, base: lo, scale } };
}

function waterPart(grid, ground) {
  const { heights, depth, water } = ground;
  const surface = Float64Array.from(heights, (h, i) => h + depth[i]);
  const [lo, hi] = rangeOf(surface, (i) => !water[i]);
  const scale = stepFor(hi - lo);
  const u = Uint16Array.from(surface, (s, i) => (water[i] ? 1 + Math.round((s - lo) / scale) : 0));
  const raw = bytePlanes(predicted(u, grid.columns, grid.rows));
  return { raw, meta: { columns: grid.columns, rows: grid.rows, cell: grid.cell, originX: grid.originX, originY: grid.originY, base: lo, scale }, surface };
}

function ownPart(grid, own) {
  const raw = Uint8Array.from(own, (v) => Math.round(v * 255));
  return { raw, meta: { columns: grid.columns, rows: grid.rows, cell: grid.cell, originX: grid.originX, originY: grid.originY, base: 0, scale: 1 / 255 } };
}

class Floats {
  constructor() { this.data = new Float64Array(1 << 16); this.length = 0; }
  push(...values) {
    if (this.length + values.length > this.data.length) {
      const bigger = new Float64Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    for (const v of values) this.data[this.length++] = v;
  }
}

function eachSample(t, k, left, top, fn) {
  const ax = t[k], ay = t[k + 1], bx = t[k + 3], by = t[k + 4], cx = t[k + 6], cy = t[k + 7];
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const r0 = Math.ceil((top - Math.max(ax, bx, cx)) / SAMPLE - 0.5), r1 = Math.floor((top - Math.min(ax, bx, cx)) / SAMPLE - 0.5);
  const c0 = Math.ceil((left - Math.max(ay, by, cy)) / SAMPLE - 0.5), c1 = Math.floor((left - Math.min(ay, by, cy)) / SAMPLE - 0.5);
  for (let r = r0; r <= r1; r++) {
    const x = top - (r + 0.5) * SAMPLE;
    for (let c = c0; c <= c1; c++) {
      const y = left - (c + 0.5) * SAMPLE;
      const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const wc = 1 - wa - wb;
      if (wa >= 0 && wb >= 0 && wc >= 0 && fn(r, c, wa * t[k + 2] + wb * t[k + 5] + wc * t[k + 8])) return;
    }
  }
}

function seenFromAbove(t, frame) {
  const keep = [];
  if (!t.length) return keep;
  let top = -Infinity, left = -Infinity, bottom = Infinity, right = Infinity;
  for (let k = 0; k < t.length; k += 3) {
    top = Math.min(Math.max(top, t[k]), frame.xNorth + 1); bottom = Math.max(Math.min(bottom, t[k]), frame.xSouth - 1);
    left = Math.min(Math.max(left, t[k + 1]), frame.yWest + 1); right = Math.max(Math.min(right, t[k + 1]), frame.yEast - 1);
  }
  const rows = Math.ceil((top - bottom) / SAMPLE) + 1, columns = Math.ceil((left - right) / SAMPLE) + 1;
  const ceiling = new Float32Array(rows * columns).fill(-Infinity);
  for (let k = 0; k < t.length; k += 9) {
    eachSample(t, k, left, top, (r, c, z) => {
      if (r >= 0 && c >= 0 && r < rows && c < columns && z > ceiling[r * columns + c]) ceiling[r * columns + c] = z;
      return false;
    });
  }
  for (let k = 0; k < t.length; k += 9) {
    let shows = false, samples = 0;
    eachSample(t, k, left, top, (r, c, z) => {
      samples++;
      shows = r < 0 || c < 0 || r >= rows || c >= columns || z >= ceiling[r * columns + c] - HIDDEN_BY;
      return shows;
    });
    if (shows || !samples) keep.push(k);
  }
  return keep;
}

function keptTriangles(dir, frame) {
  const kept = new Floats();
  const counts = { source: 0, down: 0, edgeOn: 0, outside: 0, hidden: 0, kept: 0, buildings: 0 };
  for (const t of frameBuildingTriangles(dir, frame)) {
    counts.buildings++;
    const up = new Floats();
    for (let k = 0; k < t.length; k += 9) {
      counts.source++;
      const area = (t[k + 3] - t[k]) * (t[k + 7] - t[k + 1]) - (t[k + 4] - t[k + 1]) * (t[k + 6] - t[k]);
      if (area > -EDGE_ON && area < EDGE_ON) { counts.edgeOn++; continue; }
      const flip = area < 0;
      if (flip) counts.down++;
      const xs = [t[k], t[k + 3], t[k + 6]], ys = [t[k + 1], t[k + 4], t[k + 7]];
      if (Math.min(...xs) > frame.xNorth || Math.max(...xs) < frame.xSouth || Math.min(...ys) > frame.yWest || Math.max(...ys) < frame.yEast) {
        counts.outside++;
        continue;
      }
      if (flip) up.push(t[k], t[k + 1], t[k + 2], t[k + 6], t[k + 7], t[k + 8], t[k + 3], t[k + 4], t[k + 5]);
      else up.push(...t.subarray(k, k + 9));
    }
    const shown = seenFromAbove(up.data.subarray(0, up.length), frame);
    counts.hidden += up.length / 9 - shown.length;
    counts.kept += shown.length;
    for (const k of shown) kept.push(...up.data.subarray(k, k + 9));
  }
  return { tris: kept.data.subarray(0, kept.length), counts };
}

function stepOfSpan(span) {
  return Math.max(Math.ceil((span / 65535) * 1e6) / 1e6, 0.001);
}

function buildingsPart(tris) {
  const count = tris.length / 3;
  let xTop = -Infinity, xLow = Infinity, yLeft = -Infinity, yRight = Infinity, zLow = Infinity, zHigh = -Infinity;
  for (let i = 0; i < tris.length; i += 3) {
    xTop = Math.max(xTop, tris[i]); xLow = Math.min(xLow, tris[i]);
    yLeft = Math.max(yLeft, tris[i + 1]); yRight = Math.min(yRight, tris[i + 1]);
    zLow = Math.min(zLow, tris[i + 2]); zHigh = Math.max(zHigh, tris[i + 2]);
  }
  if (!count) return { raw: new Uint8Array(0), meta: { vertices: 0, triangles: 0, originX: 0, originY: 0, cellX: 1, cellY: 1, offsetZ: 0, scaleZ: 1 }, kept: new Float64Array(0) };
  const cellX = stepOfSpan(xTop - xLow), cellY = stepOfSpan(yLeft - yRight), scaleZ = stepFor(zHigh - zLow);
  const ids = new Map();
  const qx = [], qy = [], qz = [];
  const corner = (i) => {
    const x = Math.round((xTop - tris[i]) / cellX), y = Math.round((yLeft - tris[i + 1]) / cellY), z = Math.round((tris[i + 2] - zLow) / scaleZ);
    const key = (x * 65536 + y) * 65536 + z;
    let id = ids.get(key);
    if (id === undefined) { id = qx.length; ids.set(key, id); qx.push(x); qy.push(y); qz.push(z); }
    return id;
  };
  const seen = new Set();
  const order = [];
  const keptSource = new Floats();
  for (let t = 0; t < tris.length; t += 9) {
    const before = qx.length;
    const a = corner(t), b = corner(t + 3), c = corner(t + 6);
    const area = (qx[b] - qx[a]) * (qy[c] - qy[a]) - (qy[b] - qy[a]) * (qx[c] - qx[a]);
    const key = a < b && a < c ? `${a},${b},${c}` : b < c ? `${b},${c},${a}` : `${c},${a},${b}`;
    if (area <= 0 || seen.has(key)) {
      if (qx.length > before) { for (let v = before; v < qx.length; v++) ids.delete((qx[v] * 65536 + qy[v]) * 65536 + qz[v]); qx.length = qy.length = qz.length = before; }
      continue;
    }
    seen.add(key);
    order.push(a, b, c);
    keptSource.push(...tris.subarray(t, t + 9));
  }
  const vertices = qx.length, triangles = order.length / 3;
  const planes = new Uint8Array(vertices * 6);
  [qx, qy, qz].forEach((q, axis) => {
    let before = 0;
    for (let v = 0; v < vertices; v++) {
      const z = zigzag(((q[v] - before) << 16) >> 16);
      planes[axis * 2 * vertices + v] = z & 255;
      planes[(axis * 2 + 1) * vertices + v] = z >> 8;
      before = q[v];
    }
  });
  const varints = [];
  let next = 0;
  for (const v of order) {
    let n = next - v;
    if (n === 0) next++;
    while (n >= 128) { varints.push((n & 127) | 128); n >>>= 7; }
    varints.push(n);
  }
  const raw = new Uint8Array(planes.length + varints.length);
  raw.set(planes);
  raw.set(varints, planes.length);
  return { raw, meta: { vertices, triangles, originX: xTop, originY: yLeft, cellX, cellY, offsetZ: zLow, scaleZ }, kept: keptSource.data.subarray(0, keptSource.length) };
}

function assemble(map, frame, parts) {
  const compressed = Object.values(parts).map((p) => deflate(p.raw));
  const header = { map, continent: frame.map, zone: frame.zone, frame: { xNorth: frame.xNorth, xSouth: frame.xSouth, yWest: frame.yWest, yEast: frame.yEast }, parts: {} };
  let at = 0;
  Object.keys(parts).forEach((name, i) => {
    header.parts[name] = { ...parts[name].meta, offset: at, length: compressed[i].length, raw: parts[name].raw.length };
    at += compressed[i].length;
  });
  const json = Buffer.from(JSON.stringify(header), "utf8");
  const head = Buffer.alloc(12);
  head.write(MAGIC, 0, "latin1");
  head.writeUInt32LE(VERSION, 4);
  head.writeUInt32LE(json.length, 8);
  return { bytes: Buffer.concat([head, json, ...compressed]), sizes: Object.fromEntries(Object.keys(parts).map((n, i) => [n, compressed[i].length])) };
}

function buildFile(dir, id, frame) {
  const grid = gridOf(frame);
  const ground = sampleGround(dir, grid.frame, grid.columns, grid.rows, { buildings: false });
  const own = ownGridOf(frame);
  const share = sampleGround(dir, { ...own.frame, zone: frame.zone }, own.columns, own.rows, { buildings: false }).own;
  const { tris, counts } = keptTriangles(dir, frame);
  const parts = {
    ground: groundPart(grid, ground.heights),
    water: waterPart(grid, ground),
    own: ownPart(own, share),
    buildings: buildingsPart(tris),
  };
  const file = assemble(id, frame, parts);
  return { ...file, counts, source: { heights: ground.heights, water: ground.water, surface: parts.water.surface, own: share, tris: parts.buildings.kept } };
}

function readFile(buf) {
  if (buf.toString("latin1", 0, 4) !== MAGIC) throw new Error("not a map detail file");
  if (buf.readUInt32LE(4) !== VERSION) throw new Error(`version ${buf.readUInt32LE(4)} is not read here`);
  const length = buf.readUInt32LE(8);
  const header = JSON.parse(buf.toString("utf8", 12, 12 + length));
  const data = 12 + length;
  const part = (name) => {
    const p = header.parts[name];
    const raw = zlib.inflateSync(buf.subarray(data + p.offset, data + p.offset + p.length));
    if (raw.length !== p.raw) throw new Error(`${name} inflates to ${raw.length} bytes, not ${p.raw}`);
    return [p, raw];
  };
  const grid16 = (name) => {
    const [p, raw] = part(name);
    const n = p.columns * p.rows, v = new Uint16Array(n);
    for (let r = 0; r < p.rows; r++) {
      for (let c = 0; c < p.columns; c++) {
        const i = r * p.columns + c;
        const left = c > 0 ? v[i - 1] : r > 0 ? v[i - p.columns] : 0;
        const up = r > 0 ? v[i - p.columns] : left;
        const both = r > 0 && c > 0 ? v[i - p.columns - 1] : left;
        const z = raw[i] | (raw[n + i] << 8);
        v[i] = (left + up - both + ((z >> 1) ^ -(z & 1)) + 131072) & 0xffff;
      }
    }
    return [p, v];
  };
  const [gp, gv] = grid16("ground");
  const ground = Float64Array.from(gv, (v) => gp.base + v * gp.scale);
  const [wp, wv] = grid16("water");
  const water = Float64Array.from(wv, (v) => (v === 0 ? NaN : wp.base + (v - 1) * wp.scale));
  const [op, own] = part("own");
  const [bp, braw] = part("buildings");
  const n = bp.vertices;
  const coord = [0, 1, 2].map((axis) => {
    const out = new Uint16Array(n);
    let before = 0;
    for (let k = 0; k < n; k++) {
      const z = braw[axis * 2 * n + k] | (braw[(axis * 2 + 1) * n + k] << 8);
      before = (before + ((z >> 1) ^ -(z & 1))) & 0xffff;
      out[k] = before;
    }
    return out;
  });
  const positions = new Float64Array(n * 3);
  for (let k = 0; k < n; k++) {
    positions[k * 3] = bp.originX - coord[0][k] * bp.cellX;
    positions[k * 3 + 1] = bp.originY - coord[1][k] * bp.cellY;
    positions[k * 3 + 2] = bp.offsetZ + coord[2][k] * bp.scaleZ;
  }
  const indices = new Uint32Array(bp.triangles * 3);
  let at = n * 6, next = 0;
  for (let k = 0; k < indices.length; k++) {
    let number = 0, shift = 0, byte;
    do { byte = braw[at++]; number += (byte & 127) * 2 ** shift; shift += 7; } while (byte & 128);
    indices[k] = next - number;
    if (number === 0) next++;
  }
  return { header, ground, water, own, buildings: { positions, indices, steps: [bp.cellX, bp.cellY, bp.scaleZ] }, steps: { ground: gp.scale, water: wp.scale, own: 1 / 255 } };
}

function compare(read, source) {
  let groundMax = 0, waterDiffers = 0, ownMax = 0, vertexMax = 0, vertexOver = 0, flipped = 0;
  for (let i = 0; i < source.heights.length; i++) groundMax = Math.max(groundMax, Math.abs(read.ground[i] - source.heights[i]));
  for (let i = 0; i < source.water.length; i++) {
    const wet = !Number.isNaN(read.water[i]);
    if (wet !== Boolean(source.water[i]) || (wet && Math.abs(read.water[i] - source.surface[i]) > read.steps.water / 2 + 1e-6)) waterDiffers++;
  }
  for (let i = 0; i < source.own.length; i++) ownMax = Math.max(ownMax, Math.abs(read.own[i] / 255 - source.own[i]));
  const { positions, indices, steps } = read.buildings;
  if (indices.length * 3 !== source.tris.length) throw new Error(`${indices.length / 3} triangles read back, ${source.tris.length / 9} written`);
  for (let k = 0; k < indices.length; k++) {
    for (let axis = 0; axis < 3; axis++) {
      const err = Math.abs(positions[indices[k] * 3 + axis] - source.tris[k * 3 + axis]);
      vertexMax = Math.max(vertexMax, err);
      if (err > steps[axis] / 2 + 1e-6) vertexOver++;
    }
  }
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [indices[t], indices[t + 1], indices[t + 2]];
    const area = (positions[b * 3] - positions[a * 3]) * (positions[c * 3 + 1] - positions[a * 3 + 1]) - (positions[b * 3 + 1] - positions[a * 3 + 1]) * (positions[c * 3] - positions[a * 3]);
    if (area <= 0) flipped++;
  }
  const ok = groundMax <= read.steps.ground / 2 + 1e-6 && vertexOver === 0 && flipped === 0 && waterDiffers === 0 && ownMax <= 1 / 510 + 1e-6;
  return { groundMax, waterDiffers, ownMax, vertexMax, vertexOver, flipped, ok };
}

export { assemble, buildingsPart, groundPart, ownPart, readFile, waterPart };

function parseArguments(args) {
  const flags = new Set(args.filter((a) => a.startsWith("--")));
  const rest = args.filter((a) => !a.startsWith("--"));
  return { check: flags.delete("--check") && true, unknown: [...flags], rest };
}

function usage(why) {
  if (why) console.error(why);
  console.error("usage: node tools/terrain/detail.mjs <files dir> <out dir> [ids|all] [--check]");
  process.exit(2);
}

const size = (n) => `${(n / 1e6).toFixed(2)} MB`;

function wholeHeader(bytes, id) {
  if (bytes.length < 12 || bytes.toString("latin1", 0, 4) !== MAGIC) throw new Error("not a map detail file");
  if (bytes.readUInt32LE(4) !== VERSION) throw new Error(`version ${bytes.readUInt32LE(4)}, not ${VERSION}`);
  const length = bytes.readUInt32LE(8);
  if (12 + length > bytes.length) throw new Error("cut short inside its header");
  const header = JSON.parse(bytes.toString("utf8", 12, 12 + length));
  if (header.map !== id) throw new Error(`holds map ${header.map}`);
  if (!Number.isInteger(header.continent)) throw new Error("its header has no continent");
  if (!["xNorth", "xSouth", "yWest", "yEast"].every((k) => Number.isFinite(header.frame?.[k]))) throw new Error("its header has no frame");
  const end = 12 + length + Math.max(...Object.values(header.parts ?? {}).map((p) => p.offset + p.length), 0);
  if (end !== bytes.length) throw new Error(`${bytes.length} bytes long, its header says ${end}`);
  return header;
}

function writeManifest(outDir) {
  const names = fs.readdirSync(outDir, { withFileTypes: true }).filter((e) => e.isFile() && /^[1-9][0-9]*\.detail$/.test(e.name)).map((e) => e.name);
  const maps = {};
  const refused = [];
  for (const id of names.map((name) => parseInt(name, 10)).sort((a, b) => a - b)) {
    try {
      const bytes = fs.readFileSync(path.join(outDir, `${id}.detail`));
      const { continent, frame } = wholeHeader(bytes, id);
      maps[id] = { bytes: bytes.length, sha256: crypto.createHash("sha256").update(bytes).digest("hex"), continent, frame };
    } catch (e) {
      refused.push(`${id}.detail is not listed in manifest.json: ${e.message}`);
    }
  }
  fs.writeFileSync(path.join(outDir, "manifest.json"), `${JSON.stringify({ format: 1, maps }, null, 1)}\n`);
  return { listed: Object.keys(maps).length, refused };
}

async function main() {
  const { check, unknown, rest } = parseArguments(process.argv.slice(2));
  const [filesDir, outDir, which = "all"] = rest;
  if (unknown.length) usage(`unknown option ${unknown[0]}`);
  if (!filesDir || !outDir) usage();
  const table = readTable(filesDir, "UiMapAssignment");
  const named = which === "all" ? allIds() : which.split(",").map(Number);
  if (named.some((id) => !Number.isInteger(id))) usage(`ids are numbers or all, not ${which}`);
  const sheets = new Map();
  const refused = [];
  for (const id of named) {
    if (CITIES_IN_A_MODEL.has(id)) {
      if (which !== "all") refused.push(`${id} ${CITIES_IN_A_MODEL.get(id).name} is a city inside a model; it has no map detail`);
      continue;
    }
    const sheet = sheetFor(table, id, 0);
    if (sheet.frames[0].zone) sheets.set(id, sheet.frames[0]);
    else if (which !== "all") refused.push(`${id} is a continent or the world, not a zone or a city; it has no map detail`);
  }
  if (refused.length) { refused.forEach((line) => console.error(line)); process.exit(2); }
  fs.mkdirSync(outDir, { recursive: true });
  let failed = 0, total = 0, lackingMaps = 0;
  const start = Date.now();
  for (const [id, frame] of sheets) {
    const t0 = Date.now();
    try {
      const built = buildFile(filesDir, id, frame);
      const file = path.join(outDir, `${id}.detail`);
      fs.writeFileSync(file, built.bytes);
      total += built.bytes.length;
      const z = built.sizes, c = built.counts;
      let line = `${id} ${size(built.bytes.length)} (ground ${z.ground}, water ${z.water}, own ${z.own}, buildings ${z.buildings}) buildings ${c.buildings}, triangles ${c.source} -> ${c.kept} (flipped ${c.down}, edge-on ${c.edgeOn}, outside ${c.outside}, hidden ${c.hidden}) -> ${built.source.tris.length / 9}`;
      if (check) {
        const result = compare(readFile(fs.readFileSync(file)), built.source);
        line += `; ground error ${result.groundMax.toFixed(4)} yd, water cells differing ${result.waterDiffers}, own error ${result.ownMax.toFixed(4)}, vertex error ${result.vertexMax.toFixed(4)} yd${result.ok ? "" : " FAILED"}`;
        if (!result.ok) failed++;
      }
      console.log(`${line} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
    } catch (e) {
      failed++;
      console.error(`${id} failed: ${e.stack}`);
    }
    const absent = takeAbsentModels();
    if (absent.length) {
      lackingMaps++;
      console.log(`${id} lacks ${absent.length} building models in the files folder: ${absent.slice(0, 10).join(", ")}`);
    }
  }
  console.log(`${sheets.size - failed} maps, ${failed} failed, ${size(total)} in all, ${((Date.now() - start) / 1000).toFixed(0)}s`);
  const manifest = writeManifest(outDir);
  manifest.refused.forEach((line) => console.error(line));
  console.log(`manifest.json lists ${manifest.listed} maps`);
  return failed || lackingMaps || manifest.refused.length ? 1 : 0;
}

if (process.argv[1] && fs.realpathSync(fileURLToPath(import.meta.url)) === fs.realpathSync(process.argv[1])) {
  main().then(
    (code) => process.exit(code),
    (e) => {
      console.error(e.message);
      process.exit(1);
    },
  );
}
