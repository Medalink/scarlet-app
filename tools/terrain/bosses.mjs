// node tools/terrain/bosses.mjs <files dir> <journal dir> <out dir>
//
// Places the bosses of the dungeons and raids in tools/terrain/instances.mjs on their floor plans, and writes
// <out dir>/bosses.json: { "<map id>": [{ name, plan, x, y }] }, `plan` a plan key of that instance and x and y the
// share of that plan's picture across and down, in thousandths.
//
// <journal dir> holds two tables of the current World of Warcraft client under db/, as CSV with a header row: its
// encounter journal (JournalEncounter.csv) puts each boss at a spot of a dungeon map (UiMapID, Map[0] across and Map[1]
// down), and UiMapAssignment.csv says where each dungeon map lies in its instance (MapID, the UI rectangle UiMin..UiMax,
// the world rectangle Region, and the building groups of each floor in WMOGroupID). The WoW Forever client ships neither
// for its dungeons. Only the spot is taken: `name` is the journal's, used to find the boss in the instance's own boss list
// at run time, and never shown. A journal entry of two bosses ("Nekrum & Sezz'ziz") is one row per name.
//
// A journal map is used only when its MapID is the instance's map id here: an instance the current client moved to
// another map is left out, not placed on the wrong ground. A spot inside the frame of one plan lies on that plan. Inside
// the frames of several, its height is the lowest floor under the spot among the building groups of the journal map's
// floor (<files dir>, tools/terrain/files.mjs), and it lies on the plan with the lowest cut above that height whose
// lower bound is under it, as a kill place does (app/maps-dark/README.md). Where WoW Forever rebuilt the instance and
// those groups are not on its map, the height is the one floor those plans draw within NEAR yards of the spot. A spot
// with no such height, or over more than one floor, is left out, and so is a spot with no floor or liquid drawn within
// NEAR yards on its plan (a ground plan is all ground). Every entry left out is printed with the reason. Exit 2 is a
// usage error.
import fs from "node:fs";
import path from "node:path";

import { buildingGroups, readTable } from "./files.mjs";
import { drawPlan, placedBuildings, planGroups } from "./instance-plan.mjs";
import { INSTANCES } from "./instances.mjs";

const CHECK_WIDTH = 1002;
const NEAR = 4;
const UP = 0.5;

const [filesDir, journalDir, outDir] = process.argv.slice(2);
if (!filesDir || !journalDir || !outDir) {
  console.error("usage: node tools/terrain/bosses.mjs <files dir> <journal dir> <out dir>");
  process.exit(2);
}

const num = (v) => (v == null || v === "" ? NaN : Number(v));
const journal = readTable(journalDir, "JournalEncounter");
const assignments = new Map();
for (const r of readTable(journalDir, "UiMapAssignment")) {
  const list = assignments.get(r.UiMapID) ?? [];
  list.push(r);
  assignments.set(r.UiMapID, list);
}

const inside = (f, x, y) => x <= f.xNorth && x >= f.xSouth && y <= f.yWest && y >= f.yEast;

function worldSpot(entry) {
  const u = num(entry["Map[0]"]), v = num(entry["Map[1]"]);
  if (!(u > 0 || v > 0)) return null;
  for (const a of assignments.get(entry.UiMapID) ?? []) {
    const [u0, v0, u1, v1] = ["UiMin[0]", "UiMin[1]", "UiMax[0]", "UiMax[1]"].map((k) => num(a[k]));
    if (u < u0 || u > u1 || v < v0 || v > v1 || u1 <= u0 || v1 <= v0) continue;
    const su = (u - u0) / (u1 - u0), sv = (v - v0) / (v1 - v0);
    const [x0, y0, , x1, y1] = [0, 1, 2, 3, 4].map((k) => num(a[`Region[${k}]`]));
    return { map: num(a.MapID), x: x1 - sv * (x1 - x0), y: y1 - su * (y1 - y0) };
  }
  return null;
}

function floorGroups(uiMap) {
  return new Set((assignments.get(uiMap) ?? []).map((a) => num(a.WMOGroupID)).filter((g) => g > 0));
}

const groupsOf = new Map();
function mapGroups(map) {
  if (!groupsOf.has(map)) groupsOf.set(map, [...placedBuildings(filesDir, map).values()].flatMap((e) => (e.groups ??= buildingGroups(filesDir, e.building))));
  return groupsOf.get(map);
}

function lowestFloor(map, wanted, x, y) {
  let low = Infinity;
  for (const g of mapGroups(map)) {
    if (!wanted.has(g.groupId)) continue;
    const t = g.triangles;
    for (let k = 0; k < t.length; k += 9) {
      const [ax, ay, az, bx, by, bz, cx, cy, cz] = t.subarray(k, k + 9);
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (Math.abs(area) < 1e-6) continue;
      const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const e = [bx - ax, by - ay, bz - az, cx - ax, cy - ay, cz - az];
      const nz = e[0] * e[4] - e[1] * e[3];
      const nx = e[1] * e[5] - e[2] * e[4], ny = e[2] * e[3] - e[0] * e[5];
      if (Math.abs(nz) / (Math.hypot(nx, ny, nz) + 1e-9) < UP) continue;
      low = Math.min(low, wa * az + wb * bz + wc * cz);
    }
  }
  return Number.isFinite(low) ? low : null;
}

const drawn = new Map();

function drawnHeightNear(map, plan, x, y) {
  if (plan.ground) return undefined;
  const key = `${map}.${plan.key}`;
  if (!drawn.has(key)) drawn.set(key, drawPlan(filesDir, map, plan, CHECK_WIDTH, planGroups(filesDir, map, plan)));
  const p = drawn.get(key);
  const px = ((plan.frame.yWest - y) / (plan.frame.yWest - plan.frame.yEast)) * p.width;
  const py = ((plan.frame.xNorth - x) / (plan.frame.xNorth - plan.frame.xSouth)) * p.height;
  const r = Math.ceil(NEAR / p.cell);
  let best = null, far = Infinity;
  for (let j = Math.floor(py) - r; j <= Math.floor(py) + r; j++) {
    for (let i = Math.floor(px) - r; i <= Math.floor(px) + r; i++) {
      if (i < 0 || j < 0 || i >= p.width || j >= p.height) continue;
      const at = j * p.width + i;
      const h = Number.isNaN(p.floor[at]) ? p.level[at] : p.floor[at];
      const d = Math.hypot(i + 0.5 - px, j + 0.5 - py);
      if (!Number.isNaN(h) && d < far) { far = d; best = h; }
    }
  }
  return best;
}

function onPlan(held, z) {
  const fits = held.filter((p) => p.cut >= z && (p.floor == null || p.floor <= z)).sort((a, b) => a.cut - b.cut);
  if (fits.length) return fits[0];
  const top = [...held].sort((a, b) => b.cut - a.cut)[0];
  return top.cut < z ? top : null;
}

function choosePlan(map, plans, uiMap, x, y) {
  const held = plans.filter((p) => inside(p.frame, x, y));
  if (held.length <= 1) return held[0] ? { plan: held[0] } : { why: "lies on no plan" };
  let z = lowestFloor(map, floorGroups(uiMap), x, y);
  if (z == null) {
    const heights = new Set(held.map((p) => drawnHeightNear(map, p, x, y)).filter((h) => h != null).map((h) => Math.round(h)));
    if (heights.size !== 1) return { why: `lies on ${held.length} plans over ${heights.size} floors, and the journal map's building groups are not on this map` };
    z = [...heights][0];
  }
  const plan = onPlan(held, z);
  return plan ? { plan, z } : { why: `lies at ${z.toFixed(1)} yd, on no plan's floor` };
}

function names(name) {
  return name.split(/\s+&\s+|\s+and\s+/).map((n) => n.trim()).filter(Boolean);
}

const out = {};
let placed = 0, left = 0;
for (const entry of journal) {
  const spot = worldSpot(entry);
  const row = spot && INSTANCES[spot.map];
  if (!row) continue;
  const label = `${spot.map} ${entry.Name_lang}`;
  const chosen = choosePlan(spot.map, row.plans, entry.UiMapID, spot.x, spot.y);
  const { plan } = chosen;
  const why = chosen.why ?? (drawnHeightNear(spot.map, plan, spot.x, spot.y) === null ? `no floor within ${NEAR} yd of it on ${plan.key}` : null);
  if (why) {
    left++;
    console.log(`${label}: left out, ${why}`);
    continue;
  }
  const x = Math.round(((plan.frame.yWest - spot.y) / (plan.frame.yWest - plan.frame.yEast)) * 1000);
  const y = Math.round(((plan.frame.xNorth - spot.x) / (plan.frame.xNorth - plan.frame.xSouth)) * 1000);
  for (const name of names(entry.Name_lang)) {
    const list = (out[spot.map] ??= []);
    if (list.some((b) => b.name === name)) continue;
    list.push({ name, plan: plan.key, x, y });
    placed++;
  }
}

const sorted = Object.fromEntries(Object.keys(out).sort((a, b) => a - b).map((k) => [k, out[k]]));
fs.mkdirSync(outDir, { recursive: true });
fs.writeFileSync(path.join(outDir, "bosses.json"), `${JSON.stringify(sorted, null, 1)}\n`);
console.log(`${Object.keys(sorted).length} instances, ${placed} bosses placed, ${left} left out`);
