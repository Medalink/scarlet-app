// Which rectangle of the world each sheet shows.
//
// Frame = { map, zone, xNorth, xSouth, yWest, yEast, left, top, right, bottom }: the rectangle of game map `map`
// between those world coordinates (yards; x runs north, y runs west), drawn into the share left..right,
// top..bottom (0 to 1) of the sheet. `zone` is the area id of the sheet's own zone, 0 when it has none.
// Sheet = { id, width, height, frames }.
//
// A zone, a city or a continent is the rectangle of its row in db/UiMapAssignment.csv. The world map has
// no row: its two frames come from `world.rows` of app/src/openmap_maps.json.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const WORLD = 947;
export const EXTRA_MAPS = [2521];

/**
 * The cities that stand inside one building model, by map id: { name, cut }. `cut` is the height in yards the
 * floor plan is cut at (tools/terrain/plan.mjs): everything above it, roof and cave shell included, is left out.
 */
export const CITIES_IN_A_MODEL = new Map([
  [1455, { name: "Ironforge", cut: 514 }],
  [1458, { name: "Undercity", cut: 29 }],
]);

const listFile = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "app", "src", "openmap_maps.json");
const list = () => JSON.parse(fs.readFileSync(listFile, "utf8"));

/** Every map id the app lists, plus the maps that list lacks. */
export const allIds = () => [...new Set([...list().maps.map((m) => m.id), ...EXTRA_MAPS])];

function sheetSize(xSpan, ySpan, width) {
  const w = width || (Math.abs(xSpan / ySpan - 1) < 0.05 ? 1024 : 2004);
  const ratio = Math.abs(xSpan / ySpan - 2 / 3) < 0.03 ? 2 / 3 : Math.abs(xSpan / ySpan - 1) < 0.05 ? 1 : xSpan / ySpan;
  return [w, Math.round(w * ratio)];
}

function worldSheet(width) {
  const rows = list().world.rows;
  const [w, h] = sheetSize(2, 3, width);
  const frames = rows.map((r) => ({
    map: r.c, zone: 0, xNorth: r.r[2], xSouth: r.r[0], yWest: r.r[3], yEast: r.r[1],
    left: r.min[0], top: r.min[1], right: r.max[0], bottom: r.max[1],
  }));
  return { id: WORLD, width: w, height: h, frames };
}

/** The sheet of one map id from the rows of UiMapAssignment; `width` overrides the default width. */
export function sheetFor(table, id, width = 0) {
  if (id === WORLD) return worldSheet(width);
  const rows = table.filter((r) => Number(r.UiMapID) === id);
  if (!rows.length) throw new Error(`map ${id} has no row in db/UiMapAssignment.csv`);
  const row = rows.sort((a, b) => Number(a.OrderIndex) - Number(b.OrderIndex))[0];
  const frame = {
    map: Number(row.MapID), zone: Number(row.AreaID) || 0, xNorth: Number(row["Region[3]"]), xSouth: Number(row["Region[0]"]),
    yWest: Number(row["Region[4]"]), yEast: Number(row["Region[1]"]), left: 0, top: 0, right: 1, bottom: 1,
  };
  const [w, h] = sheetSize(frame.xNorth - frame.xSouth, frame.yWest - frame.yEast, width);
  return { id, width: w, height: h, frames: [frame] };
}

/** A frame grown `across` times in width (west to east) and `down` times in height (north to south) about its centre, with no zone of its own. */
export function grownFrame(frame, { across, down }) {
  const x = (frame.xNorth + frame.xSouth) / 2, y = (frame.yWest + frame.yEast) / 2;
  const hx = ((frame.xNorth - frame.xSouth) / 2) * down, hy = ((frame.yWest - frame.yEast) / 2) * across;
  return { ...frame, zone: 0, xNorth: x + hx, xSouth: x - hx, yWest: y + hy, yEast: y - hy };
}
