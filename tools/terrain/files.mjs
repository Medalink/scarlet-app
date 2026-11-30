// The only module of the terrain sheet tools that knows the game's file formats and the folder layout.
//
// <files dir> holds the game's own files, read-only:
//   db/<Table>.csv                       tables with a header row (UiMapAssignment, AreaTable)
//   map<MapID>/root/<tx>_<ty>.adt        terrain tiles: heights, liquid, cut-outs
//   map<MapID>/obj0/<tx>_<ty>.adt        building placements of each tile
//   wmo/<fileDataID>.wmo                 building models: the root file and one file per group
//
// Tiles are numbered tx (columns, west to east) and ty (rows, north to south) from 0 to 63. World x runs
// north, world y runs west; both are in yards and 0 is the middle of the map.
import fs from "node:fs";
import path from "node:path";

export const TILE = 1600 / 3;
export const HALF = 32 * TILE;
export const TILE_GRID = 256;
export const NO_GROUND = -500;

export class MissingFiles extends Error {}

const need = (file, what) => {
  if (!fs.existsSync(file)) throw new MissingFiles(`${what} is missing: ${file}`);
  return file;
};

function parseCsv(text) {
  const rows = [];
  let row = [], cell = "", quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ",") { row.push(cell); cell = ""; }
    else if (ch === "\n") { row.push(cell); rows.push(row); row = []; cell = ""; }
    else if (ch !== "\r") cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

/** One table as an array of objects keyed by the header's column names. */
export function readTable(dir, name) {
  const file = need(path.join(dir, "db", name + ".csv"), `table ${name}`);
  const [head, ...rows] = parseCsv(fs.readFileSync(file, "utf8").replace(/^﻿/, ""));
  return rows.filter((r) => r.length === head.length).map((r) => Object.fromEntries(head.map((c, i) => [c, r[i]])));
}

const parents = new Map();

/** The ids of the areas that are `zone` or lie inside it, through the ParentAreaID of db/AreaTable.csv. */
export function zoneAreas(dir, zone) {
  if (!parents.has(dir)) parents.set(dir, new Map(readTable(dir, "AreaTable").map((r) => [Number(r.ID), Number(r.ParentAreaID)])));
  const parentOf = parents.get(dir);
  const inside = new Set([zone]);
  for (const id of parentOf.keys()) {
    const trail = new Set();
    for (let at = id; at && !trail.has(at); at = parentOf.get(at)) {
      trail.add(at);
      if (at === zone) { inside.add(id); break; }
    }
  }
  return inside;
}

export function mapDir(dir, map) {
  const folder = path.join(dir, "map" + map);
  if (!fs.existsSync(folder)) throw new MissingFiles(`map folder is missing: ${folder}`);
  return folder;
}

function* chunks(buf, start = 0, end = buf.length) {
  for (let p = start; p + 8 <= end; ) {
    const size = buf.readUInt32LE(p + 4);
    const tag = String.fromCharCode(buf[p + 3], buf[p + 2], buf[p + 1], buf[p]);
    yield [tag, p + 8, size];
    p += 8 + size;
  }
}

const floats = (buf, off, n) => new Float32Array(buf.buffer.slice(buf.byteOffset + off, buf.byteOffset + off + n * 4));

function chunkHeights(buf, off, size, height, ix, iy) {
  const base = buf.readFloatLE(off + 0x70);
  for (const [tag, at] of chunks(buf, off + 128, off + size)) {
    if (tag !== "MCVT") continue;
    const v = floats(buf, at, 145);
    const outer = (r, c) => v[r * 17 + c];
    const inner = (r, c) => v[r * 17 + 9 + c];
    for (let r = 0; r < 17; r++) {
      for (let c = 0; c < 17; c++) {
        let z;
        if (r % 2 === 0 && c % 2 === 0) z = outer(r / 2, c / 2);
        else if (r % 2 === 1 && c % 2 === 1) z = inner((r - 1) / 2, (c - 1) / 2);
        else if (r % 2 === 0) z = (outer(r / 2, (c - 1) / 2) + outer(r / 2, (c + 1) / 2)) / 2;
        else z = (outer((r - 1) / 2, c / 2) + outer((r + 1) / 2, c / 2)) / 2;
        height[(iy * 16 + r) * 257 + ix * 16 + c] = z + base;
      }
    }
  }
}

const SKIRT_DROP = 100;

function dropEdgeSkirt(height) {
  const beside = (i) => [i % 257 > 0 ? i - 1 : -1, i % 257 < 256 ? i + 1 : -1, i - 257, i + 257].filter((j) => j >= 0 && j < height.length);
  const skirt = [];
  for (let i = 0; i < height.length; i++) {
    if (height[i] === 0 && beside(i).some((j) => height[j] <= -SKIRT_DROP)) skirt.push(i);
  }
  while (skirt.length) {
    const i = skirt.pop();
    if (height[i] !== 0) continue;
    height[i] = NO_GROUND;
    for (const j of beside(i)) if (height[j] === 0) skirt.push(j);
  }
}

function chunkHoles(buf, off, holes, ix, iy) {
  const flags = buf.readUInt32LE(off);
  for (let r = 0; r < 8; r++) {
    for (let c = 0; c < 8; c++) {
      const set = flags & 0x10000
        ? (buf[off + 0x14 + r] >> c) & 1
        : (buf.readUInt16LE(off + 0x3c) >> (Math.floor(r / 2) * 4 + Math.floor(c / 2))) & 1;
      holes[(iy * 8 + r) * 128 + ix * 8 + c] = set;
    }
  }
}

function liquidLevels(buf, off, level) {
  for (let c = 0; c < 256; c++) {
    const inst = buf.readUInt32LE(off + c * 12);
    const layers = buf.readUInt32LE(off + c * 12 + 4);
    const cy = Math.floor(c / 16), cx = c % 16;
    for (let layer = 0; layer < layers; layer++) {
      const p = off + inst + layer * 24;
      const lvf = buf.readUInt16LE(p + 2), lo = buf.readFloatLE(p + 4);
      const xo = buf[p + 12], yo = buf[p + 13], w = buf[p + 14], h = buf[p + 15];
      const exists = buf.readUInt32LE(p + 16), vdata = buf.readUInt32LE(p + 20);
      if (!w || !h || w > 8 || h > 8) continue;
      const verts = vdata && [0, 1, 3].includes(lvf) ? floats(buf, off + vdata, (w + 1) * (h + 1)) : null;
      for (let r = 0; r < h; r++) {
        for (let q = 0; q < w; q++) {
          const i = r * w + q;
          if (exists && !((buf[off + exists + (i >> 3)] >> (i & 7)) & 1)) continue;
          const v = (r2, q2) => verts[r2 * (w + 1) + q2];
          const z = verts ? (v(r, q) + v(r + 1, q) + v(r, q + 1) + v(r + 1, q + 1)) / 4 : lo;
          const at = (cy * 8 + yo + r) * 128 + cx * 8 + xo + q;
          if (Number.isNaN(level[at]) || z > level[at]) level[at] = z;
        }
      }
    }
  }
}

/**
 * One terrain tile: the area id of each of its 16 x 16 chunks (`area`, chunk iy * 16 + ix), heights on a
 * 257 x 257 grid (2.08 yd), liquid surface level on 128 x 128 cells (NaN where dry) and terrain cut-outs on
 * 128 x 128 cells (1 where cut out). Heights the tile has no ground for
 * read as NO_GROUND: a chunk it lacks, and the skirt at the edge of the mapped world. The skirt is every height of
 * exactly 0 joined, through other such heights, to a neighbour at least 100 yards lower; it drops straight to the
 * deep sea floor. Flat ground at 0 with no such drop beside it is ground and stays.
 */
export function readTile(file) {
  const buf = fs.readFileSync(file);
  const height = new Float32Array(257 * 257).fill(NO_GROUND);
  const level = new Float32Array(128 * 128).fill(NaN);
  const holes = new Uint8Array(128 * 128);
  const area = new Uint32Array(256);
  for (const [tag, off, size] of chunks(buf)) {
    if (tag === "MH2O") liquidLevels(buf, off, level);
    if (tag !== "MCNK") continue;
    const ix = buf.readUInt32LE(off + 4), iy = buf.readUInt32LE(off + 8);
    area[iy * 16 + ix] = buf.readUInt32LE(off + 0x34);
    chunkHoles(buf, off, holes, ix, iy);
    chunkHeights(buf, off, size, height, ix, iy);
  }
  dropEdgeSkirt(height);
  return { height, level, holes, area };
}

/** Buildings placed on a tile: model id, unique id, position, rotation, box [xmin, ymin, zmin, xmax, ymax, zmax] and scale. */
export function readBuildings(dir, map, tx, ty) {
  const file = path.join(mapDir(dir, map), "obj0", `${tx}_${ty}.adt`);
  if (!fs.existsSync(file)) return [];
  const buf = fs.readFileSync(file);
  const found = [];
  for (const [tag, off, size] of chunks(buf)) {
    if (tag !== "MODF") continue;
    for (let p = off; p + 64 <= off + size; p += 64) {
      const f = (k) => buf.readFloatLE(p + 8 + k * 4);
      const flags = buf.readUInt16LE(p + 56);
      found.push({
        fid: buf.readUInt32LE(p), uid: buf.readUInt32LE(p + 4),
        x: HALF - f(2), y: HALF - f(0), z: f(1), rot: [f(3), f(4), f(5)],
        box: [HALF - f(11), HALF - f(9), f(7), HALF - f(8), HALF - f(6), f(10)],
        scale: flags & 4 ? buf.readUInt16LE(p + 62) / 1024 : 1,
      });
    }
  }
  return found;
}

const models = new Map();
const absent = new Set();

export const forgetModels = () => models.clear();

/** The ids of the placed models whose files are not in the files folder since the last call, ascending. */
export function takeAbsentModels() {
  const ids = [...absent].sort((a, b) => a - b);
  absent.clear();
  return ids;
}

function groupIds(file) {
  const buf = fs.readFileSync(file);
  let count = 0, ids = [];
  for (const [tag, off, size] of chunks(buf)) {
    if (tag === "MOHD") count = buf.readUInt32LE(off + 4);
    if (tag === "GFID") ids = Array.from({ length: size / 4 }, (_, i) => buf.readUInt32LE(off + i * 4)).slice(0, count).filter(Boolean);
  }
  return ids;
}

function groupTriangles(file) {
  const buf = fs.readFileSync(file);
  for (const [tag, off, size] of chunks(buf)) {
    if (tag !== "MOGP") continue;
    let verts = null, index = null;
    for (const [sub, at, n] of chunks(buf, off + 68, off + size)) {
      if (sub === "MOVT" && !verts) verts = floats(buf, at, Math.floor(n / 4));
      if (sub === "MOVI" && !index) index = new Uint16Array(buf.buffer.slice(buf.byteOffset + at, buf.byteOffset + at + (n >> 1) * 2));
    }
    if (!verts || !index) return [];
    const count = verts.length / 3, out = [];
    for (let t = 0; t + 2 < index.length; t += 3) {
      if (index[t] >= count || index[t + 1] >= count || index[t + 2] >= count) continue;
      for (let k = 0; k < 3; k++) out.push(verts[index[t + k] * 3], verts[index[t + k] * 3 + 1], verts[index[t + k] * 3 + 2]);
    }
    return out;
  }
  return [];
}

function modelTriangles(dir, fid) {
  if (models.has(fid)) return models.get(fid);
  const root = path.join(dir, "wmo", `${fid}.wmo`);
  const parts = [];
  if (fs.existsSync(root)) {
    for (const gid of groupIds(root)) {
      const file = path.join(dir, "wmo", `${gid}.wmo`);
      if (fs.existsSync(file)) parts.push(groupTriangles(file));
      else absent.add(fid);
    }
  } else absent.add(fid);
  const all = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { all.set(p, at); at += p.length; }
  models.set(fid, all);
  return all;
}

function rotation(rot, yawExtra) {
  const a = (rot[0] * Math.PI) / 180, b = ((rot[1] + yawExtra) * Math.PI) / 180, c = (rot[2] * Math.PI) / 180;
  const yaw = [[Math.cos(b), -Math.sin(b), 0], [Math.sin(b), Math.cos(b), 0], [0, 0, 1]];
  const pitch = [[Math.cos(a), 0, Math.sin(a)], [0, 1, 0], [-Math.sin(a), 0, Math.cos(a)]];
  const roll = [[1, 0, 0], [0, Math.cos(c), -Math.sin(c)], [0, Math.sin(c), Math.cos(c)]];
  const mul = (m, n) => m.map((row) => [0, 1, 2].map((j) => row[0] * n[0][j] + row[1] * n[1][j] + row[2] * n[2][j]));
  return mul(mul(yaw, pitch), roll);
}

/** The triangles of a placed building in world yards: x, y, z of three corners per triangle, nine numbers each. */
export function buildingTriangles(dir, building) {
  const tris = modelTriangles(dir, building.fid);
  const r = rotation(building.rot, 180);
  const out = new Float64Array(tris.length);
  const at = [building.x, building.y, building.z];
  for (let i = 0; i < tris.length; i += 3) {
    for (let k = 0; k < 3; k++) {
      out[i + k] = (r[k][0] * tris[i] + r[k][1] * tris[i + 1] + r[k][2] * tris[i + 2]) * building.scale + at[k];
    }
  }
  return out;
}
