// An invented map detail file for the e2e run: a tilted plain with a hill, a lake and one box building, over the
// rectangle the app's own table gives a map (app/src/openmap_maps.json). Written with the encoder
// tools/terrain/detail.mjs exports; no game data. The lake and the building sit off the centre on both axes, so a
// map drawn flipped or shifted shows them in the wrong place.

import fs from "node:fs";
import { assemble, buildingsPart, groundPart, ownPart, waterPart } from "../tools/terrain/detail.mjs";

const TABLE = JSON.parse(fs.readFileSync(new URL("../app/src/openmap_maps.json", import.meta.url), "utf8")).maps;
const CELL = 2.0833333;
const OWN_CELL = 1600 / 3 / 16 / 8;
const REFERENCE_SIDE = 2300;

function frameOf(map) {
  const entry = TABLE.find((m) => m.id === map);
  if (!entry?.r) throw new Error(`the map table gives map ${map} no rectangle`);
  const [xSouth, yEast, xNorth, yWest] = entry.r;
  return { map: entry.c, zone: 12, xNorth, xSouth, yWest, yEast };
}

function worldOf(map) {
  const frame = frameOf(map);
  const k = Math.min(1, Math.min(frame.xNorth - frame.xSouth, frame.yWest - frame.yEast) / REFERENCE_SIDE);
  const xMid = (frame.xNorth + frame.xSouth) / 2, yMid = (frame.yWest + frame.yEast) / 2;
  const lake = { x: xMid - 300 * k, y: yMid + 400 * k, radius: 220 * k };
  const hill = (x, y) => 40 * Math.exp(-((x - xMid) ** 2 + (y - yMid) ** 2) / (2 * (300 * k) ** 2));
  const tilt = (x) => 0.3 * (x - frame.xSouth);
  const shelf = tilt(lake.x);
  const level = shelf - 8;
  const building = { x: xMid + 200 * k, y: yMid - 200 * k, halfX: 25 * k, halfY: 18 * k };
  const terrainAt = (x, y) => {
    const d = Math.hypot(x - lake.x, y - lake.y);
    const dent = d < lake.radius ? 40 * Math.cos((d / lake.radius) * (Math.PI / 2)) ** 2 : 0;
    const t = Math.min(Math.max((d - 1.6 * lake.radius) / (0.8 * lake.radius), 0), 1);
    const height = shelf + (tilt(x) - shelf) * t * t * (3 - 2 * t) + hill(x, y) - dent;
    const wet = d < 1.5 * lake.radius && height < level;
    return { height, wet, depth: wet ? level - height : 0 };
  };
  return { frame, lake, building, hill, tilt, terrainAt };
}

/** Where the invented features of `map` lie, in the game's coordinates (x runs north to south, y east to west). */
export function featuresOf(map) {
  const { frame, lake, building, terrainAt } = worldOf(map);
  return {
    frame: { xNorth: frame.xNorth, xSouth: frame.xSouth, yWest: frame.yWest, yEast: frame.yEast },
    lake,
    building,
    wet: (x, y) => terrainAt(x, y).wet,
  };
}

/** The features of the first map the e2e run draws, Elwynn Forest. */
export const FEATURES = featuresOf(1429);

/** The bytes of the invented detail file for `map`; with `building: false` the same map without its building. */
export function inventedDetail(map, { building: withBuilding = true } = {}) {
  const { frame, building, hill, tilt, terrainAt } = worldOf(map);
  const columns = Math.ceil((frame.yWest - frame.yEast) / CELL) + 3;
  const rows = Math.ceil((frame.xNorth - frame.xSouth) / CELL) + 4;
  const grid = { columns, rows, cell: CELL, originX: frame.xNorth + 2 * CELL, originY: frame.yWest + CELL };
  const heights = new Float64Array(columns * rows);
  const depth = new Float64Array(columns * rows);
  const water = new Uint8Array(columns * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < columns; c++) {
      const x = grid.originX - r * CELL, y = grid.originY - c * CELL;
      const here = terrainAt(x, y);
      const i = r * columns + c;
      heights[i] = here.height;
      if (here.wet) {
        water[i] = 1;
        depth[i] = here.depth;
      }
    }
  }
  const ownGrid = {
    columns: Math.ceil((frame.yWest - frame.yEast) / OWN_CELL),
    rows: Math.ceil((frame.xNorth - frame.xSouth) / OWN_CELL),
    cell: OWN_CELL,
    originX: frame.xNorth - OWN_CELL / 2,
    originY: frame.yWest - OWN_CELL / 2,
  };
  const own = new Float64Array(ownGrid.columns * ownGrid.rows).fill(1);
  const bx = building.x, by = building.y, hx = building.halfX, hy = building.halfY;
  const top = tilt(bx) + hill(bx, by) + 14;
  const corner = (dx, dy) => [bx + dx, by + dy, top];
  const quad = [corner(-hx, -hy), corner(hx, -hy), corner(hx, hy), corner(-hx, hy)];
  const up = (a, b, c) => ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])) > 0;
  const tris = [];
  for (const t of [[0, 1, 2], [0, 2, 3]]) {
    const [a, b, c] = t.map((k) => quad[k]);
    tris.push(...(up(a, b, c) ? [...a, ...b, ...c] : [...a, ...c, ...b]));
  }
  const parts = {
    ground: groundPart(grid, heights),
    water: waterPart(grid, { heights, depth, water }),
    own: ownPart(ownGrid, own),
    buildings: buildingsPart(Float64Array.from(withBuilding ? tris : [])),
  };
  return assemble(map, frame, parts).bytes;
}
