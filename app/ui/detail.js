// Reads a map detail file (SDTL version 1, written by tools/terrain/detail.mjs, which describes the format) into the
// arrays the live renderer uploads. Needs DataView, TextDecoder and DecompressionStream("deflate").
//
// What openDetail answers:
//   { map, continent, zone, frame: { xNorth, xSouth, yWest, yEast },
//     ground:  { columns, rows, cell, originX, originY, base, scale, values: Uint16Array }   height = base + value * scale
//     water:   the same; value 0 is dry, else the surface is base + (value - 1) * scale
//     own:     { columns, rows, cell, originX, originY, values: Uint8Array }                 share = value / 255
//     buildings: { vertices, triangles, originX, originY, cellX, cellY, offsetZ, scaleZ,
//                  coords: Uint16Array (qx, qy, qz per vertex), indices: Uint32Array (3 per triangle) } }
// A grid is stored the way the sheet is drawn: row r runs down the sheet (south) and column c across (east), so
// cell (r, c) lies at x = originX - r * cell, y = originY - c * cell, with x running north and y running west.

const MAGIC = "SDTL";
const VERSION = 1;
const PARTS = ["ground", "water", "own", "buildings"];
const MAX_PART = 128 * 1024 * 1024;
const MAX_TOTAL = 256 * 1024 * 1024;
const MAX_RATIO = 1032;

async function inflate(bytes, raw) {
  const out = new Uint8Array(raw);
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream("deflate")).getReader();
  let at = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (at + value.length > raw) {
      await reader.cancel();
      throw new Error("a part inflates to more than it declares");
    }
    out.set(value, at);
    at += value.length;
  }
  if (at !== raw) throw new Error("a part inflates to less than it declares");
  return out;
}

const finite = (...numbers) => numbers.every((n) => typeof n === "number" && Number.isFinite(n));
const whole = (n, max) => Number.isSafeInteger(n) && n >= 0 && n <= max;

function checkPart(name, p, available) {
  if (!p || typeof p !== "object") throw new Error(`a map detail file without its ${name}`);
  if (!whole(p.offset, available) || !whole(p.length, available) || p.offset + p.length > available) throw new Error(`the ${name} part lies outside the file`);
  if (!whole(p.raw, MAX_PART) || (p.length ? p.raw > p.length * MAX_RATIO + 64 : p.raw !== 0)) throw new Error(`the ${name} part declares a length its bytes cannot hold`);
  return p;
}

function checkGrid(name, p, step) {
  if (!whole(p.columns, MAX_PART) || !whole(p.rows, MAX_PART) || p.columns < 1 || p.rows < 1) throw new Error(`the ${name} grid has no cells`);
  if (p.columns * p.rows * step !== p.raw) throw new Error(`the ${name} grid does not match its data`);
  if (!finite(p.cell, p.originX, p.originY) || p.cell <= 0) throw new Error(`the ${name} grid has no cell size or origin`);
  if (step === 2 && (!finite(p.base, p.scale) || p.scale <= 0)) throw new Error(`the ${name} grid has no height scale`);
}

function checkBuildings(p) {
  if (!whole(p.vertices, MAX_PART) || !whole(p.triangles, MAX_PART)) throw new Error("the buildings declare impossible counts");
  if (p.vertices * 6 + p.triangles * 3 > p.raw || (p.triangles > 0 && p.vertices < 1)) throw new Error("the buildings declare more than their data holds");
  if (!finite(p.originX, p.originY, p.cellX, p.cellY, p.offsetZ, p.scaleZ) || p.cellX <= 0 || p.cellY <= 0 || p.scaleZ <= 0) throw new Error("the buildings have no scale or origin");
}

function grid16(meta, raw) {
  const { columns, rows } = meta;
  const n = columns * rows;
  if (raw.length !== n * 2) throw new Error("a grid part has the wrong length");
  const v = new Uint16Array(n);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const i = r * columns + c;
      const left = c > 0 ? v[i - 1] : r > 0 ? v[i - columns] : 0;
      const up = r > 0 ? v[i - columns] : left;
      const both = r > 0 && c > 0 ? v[i - columns - 1] : left;
      const z = raw[i] | (raw[n + i] << 8);
      v[i] = left + up - both + ((z >> 1) ^ -(z & 1));
    }
  }
  return { ...meta, values: v };
}

function buildings(meta, raw) {
  const n = meta.vertices;
  const coords = new Uint16Array(n * 3);
  for (let axis = 0; axis < 3; axis++) {
    let before = 0;
    for (let k = 0; k < n; k++) {
      const z = raw[axis * 2 * n + k] | (raw[(axis * 2 + 1) * n + k] << 8);
      before = (before + ((z >> 1) ^ -(z & 1))) & 0xffff;
      coords[k * 3 + axis] = before;
    }
  }
  const indices = new Uint32Array(meta.triangles * 3);
  let at = n * 6;
  let next = 0;
  for (let k = 0; k < indices.length; k++) {
    let number = 0;
    let shift = 0;
    let byte;
    do {
      if (at >= raw.length || shift > 28) throw new Error("the building indices end early");
      byte = raw[at++];
      number += (byte & 127) * 2 ** shift;
      shift += 7;
    } while (byte & 128);
    const vertex = next - number;
    if (vertex < 0 || vertex >= n) throw new Error("a building index is out of range");
    indices[k] = vertex;
    if (number === 0) next++;
  }
  return { ...meta, coords, indices };
}

/** Decodes a detail file's bytes (an ArrayBuffer or Uint8Array); rejects when the file is not a whole version 1 file. */
export async function openDetail(input) {
  const bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (bytes.length < 12 || String.fromCharCode(...bytes.subarray(0, 4)) !== MAGIC) throw new Error("not a map detail file");
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (view.getUint32(4, true) !== VERSION) throw new Error("a map detail file of another version");
  const length = view.getUint32(8, true);
  if (12 + length > bytes.length) throw new Error("a map detail file cut short");
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
  const data = 12 + length;
  const available = bytes.length - data;
  const f = header?.frame;
  if (!f || !finite(f.xNorth, f.xSouth, f.yWest, f.yEast) || !(f.xNorth > f.xSouth) || !(f.yWest > f.yEast)) throw new Error("a map detail file with an empty frame");
  const [ground, water, own, shape] = PARTS.map((name) => checkPart(name, header.parts?.[name], available));
  checkGrid("ground", ground, 2);
  checkGrid("water", water, 2);
  checkGrid("own", own, 1);
  checkBuildings(shape);
  if (ground.raw + water.raw + own.raw + shape.raw > MAX_TOTAL) throw new Error("a map detail file that inflates to more than the viewer takes");
  const raws = await Promise.all(
    [ground, water, own, shape].map((p) => (p.length ? inflate(bytes.subarray(data + p.offset, data + p.offset + p.length), p.raw) : new Uint8Array(0))),
  );
  return {
    map: header.map,
    continent: header.continent,
    zone: header.zone,
    frame: header.frame,
    ground: grid16(ground, raws[0]),
    water: grid16(water, raws[1]),
    own: { ...own, values: raws[2] },
    buildings: buildings(shape, raws[3]),
  };
}
