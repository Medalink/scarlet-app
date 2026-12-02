// The filler ground of a map: terrain nobody can reach, drawn as the sheet's background by the ground plans of the dungeons.
//
// An instance map is cut out of a larger world, and the terrain around the played area is a flat placeholder at one
// height: a chunk (the terrain's 33.3 yard square) whose 17 x 17 heights lie within FLAT yards of each other, in a region
// of at least FILLER_CHUNKS such chunks that touch along an edge and lie within SAME yards of the region's first chunk.
// Measured on the maps of the ground plans: the placeholder regions are 155 to 5586 chunks (ground at 0, 41.29, 45.55,
// 77.73, 128.97 or 131.41 yards), while the flat plazas and courtyards inside a played area are at most 78 chunks (City of
// Dalaran 61, Ruins of Lordaeron 78).
import fs from "node:fs";
import path from "node:path";

import { NO_GROUND, TILE_GRID, mapDir, readTile } from "./files.mjs";

export const FILLER_CHUNKS = 100;
export const CHUNKS_ACROSS = 64 * 16;
const SAME = 1;
const FLAT = 1;

const known = new Map();

/** Forgets the filler grid read for `map`. */
export const forgetFiller = (dir, map) => known.delete(`${dir}|${map}`);

/**
 * The filler chunks of a map as a CHUNKS_ACROSS x CHUNKS_ACROSS grid, chunk iy * CHUNKS_ACROSS + ix counted from the
 * north-west corner of the map: 1 where the chunk is filler ground, else 0.
 */
export function fillerChunks(dir, map) {
  const key = `${dir}|${map}`;
  if (known.has(key)) return known.get(key);
  const level = new Float32Array(CHUNKS_ACROSS ** 2).fill(NaN);
  const folder = path.join(mapDir(dir, map), "root");
  for (const name of fs.readdirSync(folder)) {
    const m = /^(\d+)_(\d+)\.adt$/.exec(name);
    if (!m) continue;
    const t = readTile(path.join(folder, name));
    for (let iy = 0; iy < 16; iy++) {
      for (let ix = 0; ix < 16; ix++) {
        let lo = Infinity, hi = -Infinity;
        for (let r = 0; r < 17; r++) {
          for (let c = 0; c < 17; c++) {
            const z = t.height[(iy * 16 + r) * (TILE_GRID + 1) + ix * 16 + c];
            if (z < lo) lo = z;
            if (z > hi) hi = z;
          }
        }
        if (lo > NO_GROUND && hi - lo <= FLAT) level[(Number(m[2]) * 16 + iy) * CHUNKS_ACROSS + Number(m[1]) * 16 + ix] = lo;
      }
    }
  }
  const filler = new Uint8Array(level.length);
  const seen = new Uint8Array(level.length);
  for (let start = 0; start < level.length; start++) {
    if (seen[start] || Number.isNaN(level[start])) continue;
    const region = [start];
    seen[start] = 1;
    for (let k = 0; k < region.length; k++) {
      const i = region[k], x = i % CHUNKS_ACROSS;
      for (const j of [x > 0 ? i - 1 : -1, x < CHUNKS_ACROSS - 1 ? i + 1 : -1, i - CHUNKS_ACROSS, i + CHUNKS_ACROSS]) {
        if (j < 0 || j >= level.length || seen[j] || Number.isNaN(level[j]) || Math.abs(level[j] - level[start]) > SAME) continue;
        seen[j] = 1;
        region.push(j);
      }
    }
    if (region.length >= FILLER_CHUNKS) for (const i of region) filler[i] = 1;
  }
  known.set(key, filler);
  return filler;
}
