// An invented map detail file for the e2e run: a tilted plain with a hill, a lake and one box building, over the
// frame of the map with id `map`. Written with the encoder tools/terrain/detail.mjs exports; no game data.

import { assemble, buildingsPart, groundPart, ownPart, waterPart } from "../tools/terrain/detail.mjs";

const FRAME = { map: 0, zone: 12, xNorth: -7939.583, xSouth: -10254.166, yWest: 1535.4166, yEast: -1935.4166 };
const CELL = 2.0833333;
const OWN_CELL = 1600 / 3 / 16 / 8;

const xMid = (FRAME.xNorth + FRAME.xSouth) / 2, yMid = (FRAME.yWest + FRAME.yEast) / 2;
const lake = { x: xMid - 300, y: yMid + 400, radius: 220 };
const hill = (x, y) => 40 * Math.exp(-((x - xMid) ** 2 + (y - yMid) ** 2) / (2 * 300 ** 2));
const tilt = (x) => 0.3 * (x - FRAME.xSouth);
const shelf = tilt(lake.x);
const level = shelf - 8;
const building = { x: xMid + 200, y: yMid - 200, halfX: 25, halfY: 18 };

function terrainAt(x, y) {
  const d = Math.hypot(x - lake.x, y - lake.y);
  const dent = d < lake.radius ? 40 * Math.cos((d / lake.radius) * (Math.PI / 2)) ** 2 : 0;
  const t = Math.min(Math.max((d - 1.6 * lake.radius) / (0.8 * lake.radius), 0), 1);
  const height = shelf + (tilt(x) - shelf) * t * t * (3 - 2 * t) + hill(x, y) - dent;
  const wet = d < 1.5 * lake.radius && height < level;
  return { height, wet, depth: wet ? level - height : 0 };
}

/** Where the invented map's features lie, in the game's coordinates (x runs north to south, y east to west). */
export const FEATURES = {
  frame: { xNorth: FRAME.xNorth, xSouth: FRAME.xSouth, yWest: FRAME.yWest, yEast: FRAME.yEast },
  lake,
  building,
  wet: (x, y) => terrainAt(x, y).wet,
};

/** The bytes of the invented detail file for `map`; with `building: false` the same map without its building. */
export function inventedDetail(map, { building: withBuilding = true } = {}) {
  const columns = Math.ceil((FRAME.yWest - FRAME.yEast) / CELL) + 3;
  const rows = Math.ceil((FRAME.xNorth - FRAME.xSouth) / CELL) + 4;
  const grid = { columns, rows, cell: CELL, originX: FRAME.xNorth + 2 * CELL, originY: FRAME.yWest + CELL };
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
    columns: Math.ceil((FRAME.yWest - FRAME.yEast) / OWN_CELL),
    rows: Math.ceil((FRAME.xNorth - FRAME.xSouth) / OWN_CELL),
    cell: OWN_CELL,
    originX: FRAME.xNorth - OWN_CELL / 2,
    originY: FRAME.yWest - OWN_CELL / 2,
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
  return assemble(map, FRAME, parts).bytes;
}
