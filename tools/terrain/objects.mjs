// Props: the small models (M2) that stand on the ground, read from the files folder. Two kinds of placement:
//   on a terrain tile    the MDDF list of map<MapID>/obj0/<tx>_<ty>.adt, one model, one position
//   in a building        the doodad sets of the building's root model (MODS, MODD, MODI of wmo/<fileDataID>.wmo),
//                        shown by the placement: set 0 and the set the placement names
// Models are m2/<fileDataID>.m2 with m2/<fileDataID>.skin beside them. A model's own name decides whether it is a
// built thing (props.mjs); only those are given triangles. Triangles are the model's collision triangles, and
// its render triangles for a built model that has no collision mesh. World coordinates are those of files.mjs.
import fs from "node:fs";
import path from "node:path";

import { HALF, TILE, chunks, mapDir, noteAbsent, rotation } from "./files.mjs";
import { classify } from "./props.mjs";

const MDDF_FILE_ID = 0x40;
const MARGIN = 8;

/** Yards on the longer side of a prop's footprint under which a prop is left out of a map detail file. */
export const PROP_FLOOR = 1.5;

const tag = (buf, at) => String.fromCharCode(buf[at], buf[at + 1], buf[at + 2], buf[at + 3]);
const times = (a, b) => a.map((row) => [0, 1, 2].map((j) => row[0] * b[0][j] + row[1] * b[1][j] + row[2] * b[2][j]));
const apply = (m, v) => m.map((row) => row[0] * v[0] + row[1] * v[1] + row[2] * v[2]);
const fromQuaternion = ([x, y, z, w]) => [
  [1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w)],
  [2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w)],
  [2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y)],
];

const counts = () => ({ placed: 0, unresolved: 0, absent: 0, unnamed: 0, notBuilt: 0, noTriangles: 0, small: 0, kept: 0, collision: 0, render: 0, keptTriangles: 0 });
let tally = counts();

/** What the placements read since the last call were made of, as a table of counts; starts the next one. */
export function takePropTally() {
  const out = tally;
  tally = counts();
  return out;
}

const models = new Map();
const doodads = new Map();

export function forgetProps() {
  models.clear();
  doodads.clear();
}

function renderTriangles(buf, h, skinFile) {
  if (!fs.existsSync(skinFile)) return null;
  const skin = fs.readFileSync(skinFile);
  if (tag(skin, 0) !== "SKIN") return null;
  const at = buf.readUInt32LE(h + 0x40), count = buf.readUInt32LE(h + 0x3c);
  const lookup = Array.from({ length: skin.readUInt32LE(4) }, (_, i) => skin.readUInt16LE(skin.readUInt32LE(8) + i * 2));
  const indices = skin.readUInt32LE(12), first = skin.readUInt32LE(16);
  const out = new Float32Array(Math.floor(indices / 3) * 9);
  for (let t = 0; t < out.length / 9; t++) {
    for (let k = 0; k < 3; k++) {
      const v = lookup[skin.readUInt16LE(first + (t * 3 + k) * 2)];
      if (v === undefined || v >= count) return null;
      for (let a = 0; a < 3; a++) out[t * 9 + k * 3 + a] = buf.readFloatLE(h + at + v * 48 + a * 4);
    }
  }
  return out;
}

function collisionTriangles(buf, h) {
  const indices = buf.readUInt32LE(h + 0xd8), at = buf.readUInt32LE(h + 0xdc);
  const points = buf.readUInt32LE(h + 0xe0), pointsAt = buf.readUInt32LE(h + 0xe4);
  if (indices < 3 || !points) return null;
  const out = new Float32Array(Math.floor(indices / 3) * 9);
  for (let t = 0; t < out.length / 9; t++) {
    for (let k = 0; k < 3; k++) {
      const v = buf.readUInt16LE(h + at + (t * 3 + k) * 2);
      if (v >= points) return null;
      for (let a = 0; a < 3; a++) out[t * 9 + k * 3 + a] = buf.readFloatLE(h + pointsAt + (v * 3 + a) * 4);
    }
  }
  return out;
}

function readModel(dir, id) {
  const file = path.join(dir, "m2", `${id}.m2`);
  if (!fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  const h = tag(buf, 0) === "MD21" ? 8 : 0;
  if (tag(buf, h) !== "MD20") return { name: "", built: false, rule: "unnamed", triangles: null, source: null };
  const length = buf.readUInt32LE(h + 0x08), at = buf.readUInt32LE(h + 0x0c);
  const name = length > 1 ? buf.toString("latin1", h + at, h + at + length - 1) : "";
  const { built, rule } = classify(name);
  if (!built) return { name, built, rule, triangles: null, source: null };
  const collision = collisionTriangles(buf, h);
  if (collision) return { name, built, rule, triangles: collision, source: "collision" };
  const render = renderTriangles(buf, h, path.join(dir, "m2", `${id}.skin`));
  return { name, built, rule, triangles: render, source: render ? "render" : null };
}

/** { name, built, rule, triangles, source } of model `id`, or null when its file is not in the files folder. */
export function propModel(dir, id) {
  if (!models.has(id)) models.set(id, readModel(dir, id));
  const model = models.get(id);
  if (!model) noteAbsent(id);
  return model;
}

/** Prop placements of one terrain tile: { id, uid, matrix, scale, at: [x, y, z] }. */
export function readTileProps(dir, map, tx, ty) {
  const file = path.join(mapDir(dir, map), "obj0", `${tx}_${ty}.adt`);
  if (!fs.existsSync(file)) return [];
  const buf = fs.readFileSync(file);
  const found = [];
  for (const [name, off, size] of chunks(buf)) {
    if (name !== "MDDF") continue;
    for (let p = off; p + 36 <= off + size; p += 36) {
      if (!(buf.readUInt16LE(p + 34) & MDDF_FILE_ID)) { tally.unresolved++; continue; }
      const f = (k) => buf.readFloatLE(p + 8 + k * 4);
      const scale = buf.readUInt16LE(p + 32) / 1024;
      found.push({ id: buf.readUInt32LE(p), uid: buf.readUInt32LE(p + 4), matrix: rotation([f(3), f(4), f(5)], 180), scale, at: [HALF - f(2), HALF - f(0), f(1)] });
    }
  }
  return found;
}

function readDoodads(dir, fid) {
  const file = path.join(dir, "wmo", `${fid}.wmo`);
  if (!fs.existsSync(file)) return null;
  const buf = fs.readFileSync(file);
  const found = {};
  for (const [name, off, size] of chunks(buf)) if (["MODS", "MODD", "MODI"].includes(name)) found[name] = [off, size];
  const sets = [];
  if (found.MODS) for (let p = found.MODS[0]; p + 32 <= found.MODS[0] + found.MODS[1]; p += 32) sets.push([buf.readUInt32LE(p + 20), buf.readUInt32LE(p + 24)]);
  const ids = found.MODI ? Array.from({ length: found.MODI[1] / 4 }, (_, i) => buf.readUInt32LE(found.MODI[0] + i * 4)) : [];
  const defs = [];
  if (found.MODD) {
    for (let p = found.MODD[0]; p + 40 <= found.MODD[0] + found.MODD[1]; p += 40) {
      const f = (k) => buf.readFloatLE(p + k * 4);
      defs.push({ id: ids[buf.readUInt32LE(p) & 0xffffff] ?? 0, pos: [f(1), f(2), f(3)], quaternion: [f(4), f(5), f(6), f(7)], scale: f(8) });
    }
  }
  return { sets, defs };
}

/** The doodads a placed building shows: those of set 0 and of the set it names, as prop placements. */
export function buildingDoodads(dir, building) {
  if (!doodads.has(building.fid)) doodads.set(building.fid, readDoodads(dir, building.fid));
  const root = doodads.get(building.fid);
  if (!root) return [];
  const shown = new Set();
  for (const k of new Set([0, building.doodadSet])) {
    const set = root.sets[k];
    if (set) for (let i = set[0]; i < set[0] + set[1] && i < root.defs.length; i++) shown.add(i);
  }
  const turn = rotation(building.rot, 180);
  const out = [];
  for (const i of [...shown].sort((a, b) => a - b)) {
    const def = root.defs[i];
    if (!def.id) { tally.unresolved++; continue; }
    const offset = apply(turn, def.pos.map((v) => v * building.scale));
    out.push({ id: def.id, uid: building.uid * 1000 + i, matrix: times(turn, fromQuaternion(def.quaternion)), scale: building.scale * def.scale, at: [offset[0] + building.x, offset[1] + building.y, offset[2] + building.z] });
  }
  return out;
}

const inside = (frame, at) => at[0] >= frame.xSouth - MARGIN && at[0] <= frame.xNorth + MARGIN && at[1] >= frame.yEast - MARGIN && at[1] <= frame.yWest + MARGIN;

/**
 * The props of a frame, those inside it or within a few yards: { tile, inBuilding } with `tile` the placements of
 * the terrain tiles it touches and `inBuilding` a Map from a building's uid to its doodads. `buildings` are the
 * buildings standing in the frame (readBuildings records).
 */
export function frameProps(dir, frame, buildings) {
  const seen = new Map();
  const t = (v) => Math.min(Math.max(v, 0), 63);
  const tx0 = t(Math.floor((HALF - frame.yWest - MARGIN) / TILE)), tx1 = t(Math.floor((HALF - frame.yEast + MARGIN) / TILE));
  const ty0 = t(Math.floor((HALF - frame.xNorth - MARGIN) / TILE)), ty1 = t(Math.floor((HALF - frame.xSouth + MARGIN) / TILE));
  for (let ty = ty0; ty <= ty1; ty++) for (let tx = tx0; tx <= tx1; tx++) for (const p of readTileProps(dir, frame.map, tx, ty)) seen.set(p.uid, p);
  const inBuilding = new Map();
  for (const b of buildings) inBuilding.set(b.uid, buildingDoodads(dir, b).filter((d) => inside(frame, d.at)));
  return { tile: [...seen.values()].filter((p) => inside(frame, p.at)), inBuilding };
}

/**
 * The triangles of a placed prop in world yards (nine numbers a triangle), or null when it is not a built model,
 * has no triangles, or its footprint is under `floor` yards on its longer side. Every call is counted for takePropTally.
 */
export function propTriangles(dir, prop, floor = 0) {
  tally.placed++;
  const model = propModel(dir, prop.id);
  if (!model) { tally.absent++; return null; }
  if (!model.name) { tally.unnamed++; return null; }
  if (!model.built) { tally.notBuilt++; return null; }
  if (!model.triangles) { tally.noTriangles++; return null; }
  const src = model.triangles, out = new Float64Array(src.length);
  let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
  for (let i = 0; i < src.length; i += 3) {
    const p = apply(prop.matrix, [src[i], src[i + 1], src[i + 2]]);
    for (let k = 0; k < 3; k++) out[i + k] = p[k] * prop.scale + prop.at[k];
    x0 = Math.min(x0, out[i]); x1 = Math.max(x1, out[i]); y0 = Math.min(y0, out[i + 1]); y1 = Math.max(y1, out[i + 1]);
  }
  if (Math.max(x1 - x0, y1 - y0) < floor) { tally.small++; return null; }
  tally.kept++;
  tally.keptTriangles += out.length / 9;
  tally[model.source]++;
  return out;
}
