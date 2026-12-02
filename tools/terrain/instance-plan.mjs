// What one row of the instance table (tools/terrain/instances.mjs) draws, and how much of its frame it fills.
//
// A plan = { key, name, frame, cut, floor, buildings?, without?, ground? }: `frame` { xNorth, xSouth, yWest, yEast } in world
// yards and 3:2, `cut` the height the plan is cut at, `floor` a lower bound in yards or null, `buildings` the unique ids of
// the placed buildings it draws (every building the map places when it is absent), `without` the ids of the groups of those
// buildings it leaves out. The drawing is planOf (tools/terrain/plan.mjs); nothing here guesses.
// A plan with `ground: true` is drawn from the map's terrain inside its frame, with the buildings and props standing on it
// (renderGround); its `cut` lies above everything the frame holds and its `floor` is null. The map's filler ground
// (tools/terrain/filler.mjs) is not drawn: it stays the sheet's background, unless the row has `fields`.
// renderPlan also gives the plan's floor mask (floorMask), which plans.json carries; a ground row has none.
import { NO_GROUND, buildingGroups, mapBuildings } from "./files.mjs";
import { sampleGround } from "./ground.mjs";
import { planOf } from "./plan.mjs";
import { planToneOf, survey, surveyPlan, toneOf } from "./relief.mjs";

export const PLAN_WIDTH = 2004;
export const planHeight = (width) => Math.round((width * 2) / 3);

const placed = new Map();

/** The buildings a map places, by unique id, each once. */
export function placedBuildings(dir, map) {
  const key = `${dir}|${map}`;
  if (!placed.has(key)) placed.set(key, new Map(mapBuildings(dir, map).map((b) => [b.uid, { building: b, groups: null }])));
  return placed.get(key);
}

/** Forgets the buildings loaded for `map`. */
export const forgetInstance = (dir, map) => placed.delete(`${dir}|${map}`);

/**
 * The groups of the buildings a plan draws, in unique-id order. Throws when a named building is not placed on the map,
 * or when a group the plan leaves out is not one of theirs.
 */
export function planGroups(dir, map, plan) {
  const all = placedBuildings(dir, map);
  const uids = plan.buildings ?? [...all.keys()].sort((a, b) => a - b);
  const groups = uids.flatMap((uid) => {
    const entry = all.get(uid);
    if (!entry) throw new Error(`map ${map} places no building ${uid}`);
    entry.groups ??= buildingGroups(dir, entry.building);
    return entry.groups;
  });
  if (!plan.without) return groups;
  const out = new Set(plan.without);
  const met = new Set(groups.filter((g) => out.has(g.groupId)).map((g) => g.groupId));
  const absent = plan.without.filter((id) => !met.has(id));
  if (absent.length) throw new Error(`map ${map} has no group ${absent.join(", ")}`);
  return groups.filter((g) => !out.has(g.groupId));
}

/** The plan (tools/terrain/plan.mjs) a table row draws at `width` pixels across. */
export function drawPlan(dir, map, plan, width = PLAN_WIDTH, groups = planGroups(dir, map, plan)) {
  return planOf(groups, plan.frame, width, planHeight(width), plan.cut, plan.floor ?? -Infinity);
}

/**
 * The picture of a plan: { rgba, width, height, share, lo, hi, mask }, drawn as sheets.mjs draws a city's floor plan.
 * `mask` is floorMask of the plan.
 */
export function renderPlan(dir, map, plan, width = PLAN_WIDTH, groups = planGroups(dir, map, plan)) {
  const drawn = drawPlan(dir, map, plan, width, groups);
  return { rgba: surveyPlan(drawn, planToneOf(drawn)), width, height: planHeight(width), ...coverageOf(drawn), mask: floorMask(drawn) };
}

export const MASK_CELL = 16;

/**
 * Where a plan has floor, as the bit grid a reader tests with one lookup: { cell, width, height, bits }. The picture is cut
 * into square cells of `cell` pixels, `width` across and `height` down, row by row from the top left. Bit n = row * width +
 * column sits in byte n >> 3 of `bits` (base64, standard alphabet, padded) at bit n & 7, the least significant bit first,
 * and is set when the plan draws a floor or a liquid in any pixel of that cell or of one of its 8 neighbours, so a reader
 * does not look at the neighbours. A point at the share (px, py) of the picture is in column floor(px * pictureWidth / cell)
 * and row floor(py * pictureHeight / cell), each at most the last. A ground row has no mask.
 */
export function floorMask(plan, cell = MASK_CELL) {
  const columns = Math.ceil(plan.width / cell), rows = Math.ceil(plan.height / cell);
  const drawn = new Uint8Array(columns * rows);
  for (let y = 0; y < plan.height; y++) {
    for (let x = 0; x < plan.width; x++) {
      const i = y * plan.width + x;
      if (!Number.isNaN(plan.floor[i]) || plan.liquid[i]) drawn[Math.floor(y / cell) * columns + Math.floor(x / cell)] = 1;
    }
  }
  const bits = Buffer.alloc(Math.ceil((columns * rows) / 8));
  for (let row = 0; row < rows; row++) {
    for (let column = 0; column < columns; column++) {
      let near = false;
      for (let r = Math.max(row - 1, 0); r <= Math.min(row + 1, rows - 1) && !near; r++) {
        for (let c = Math.max(column - 1, 0); c <= Math.min(column + 1, columns - 1); c++) if (drawn[r * columns + c]) near = true;
      }
      const n = row * columns + column;
      if (near) bits[n >> 3] |= 1 << (n & 7);
    }
  }
  return { cell, width: columns, height: rows, bits: bits.toString("base64") };
}

/**
 * The picture of a ground row (`ground: true`): the terrain of `map` inside the row's frame with the buildings and built props
 * standing on it, as a Survey sheet draws a zone (tools/terrain/sheets.mjs). Returns { rgba, width, height, share, lo, hi,
 * mask: null }: the ground has floor everywhere in its frame.
 */
export function renderGround(dir, map, plan, width = PLAN_WIDTH) {
  const height = planHeight(width);
  const ground = sampleGround(dir, { map, zone: 0, ...plan.frame }, width, height, { buildings: true, props: true, filler: !plan.fields });
  forgetInstance(dir, map);
  return { rgba: survey(ground, 1, toneOf(ground)), width, height, ...groundCoverage(ground), mask: null };
}

/** { share, lo, hi }: the share of the pixels of a Ground that have terrain, and the lowest and highest height of them in yards. */
export function groundCoverage(ground) {
  let drawn = 0, lo = Infinity, hi = -Infinity;
  for (const h of ground.heights) {
    if (h <= NO_GROUND + 1) continue;
    drawn++;
    if (h < lo) lo = h;
    if (h > hi) hi = h;
  }
  return { share: drawn / ground.heights.length, lo, hi };
}

/** { share, lo, hi }: the share of the pixels of `plan` that hold a floor or a liquid, and the lowest and highest floor in yards. */
export function coverageOf(plan) {
  let drawn = 0, lo = Infinity, hi = -Infinity;
  for (let i = 0; i < plan.floor.length; i++) {
    const f = plan.floor[i];
    if (!Number.isNaN(f)) {
      if (f < lo) lo = f;
      if (f > hi) hi = f;
    }
    if (!Number.isNaN(f) || plan.liquid[i]) drawn++;
  }
  return { share: drawn / plan.floor.length, lo, hi };
}

/** The frame of the rectangle [xSouth, xNorth] x [yEast, yWest] grown by `margin` of its size on each side to 3:2. */
export function fitFrame({ xNorth, xSouth, yWest, yEast }, margin = 0.05) {
  const x = (xNorth + xSouth) / 2, y = (yWest + yEast) / 2;
  let hx = ((xNorth - xSouth) * (1 + margin * 2)) / 2, hy = ((yWest - yEast) * (1 + margin * 2)) / 2;
  if (hy < (hx * 3) / 2) hy = (hx * 3) / 2;
  else hx = (hy * 2) / 3;
  const r = (v) => Math.round(v);
  return { xNorth: r(x + hx), xSouth: r(x - hx), yWest: r(y + hy), yEast: r(y - hy) };
}
