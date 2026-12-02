// node tools/terrain/sheets.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.7]
//                               [--width N] [--buildings off] [--props off] [--neighbours 1] [--grid <dir>] [--tones <file>]
//
// Draws the dark Survey sheet of each map from the game's own terrain heights: one image per map id,
// <out dir>/<id>.<format>. A zone or a city shows the terrain tiles of its rectangle with its buildings;
// a continent or the world shows the same tiles, averaged under each pixel, without buildings. Water comes
// from the terrain's own liquid at every scale.
//
// Ironforge (1455) and Undercity (1458) stand inside one building model, not on terrain tiles. Each is drawn as the
// floor plan of its main level seen from above (tools/terrain/plan.mjs, the CITIES_IN_A_MODEL table in
// tools/terrain/frames.mjs): everything above the cut height, roof and cave shell included, is left out, floors are
// greys shaded by height, steps and walls are edge lines, lava, slime and water are muted fills, and everything
// outside the city is one flat tone. For these two, --buildings and --neighbours do not apply (the model is the
// map and there is no neighbouring land), --grid writes the floor heights (NaN where there is no floor), and --tones
// gives the floor tone range as { "map", "lo", "hi" }.
//
// <files dir> holds the game's own files, read-only (see tools/terrain/files.mjs):
//   db/UiMapAssignment.csv   db/AreaTable.csv   db/LiquidType.csv
//   map<MapID>/root/<tx>_<ty>.adt   map<MapID>/obj0/<tx>_<ty>.adt
//   wmo/<fileDataID>.wmo
// <ids> is a comma list of UiMap ids, or `all` for every map in app/src/openmap_maps.json plus Zephras Isle.
//
// Sheets are 2004 x 1336 (1024 x 1024 for a square map); --width sets the width. --buildings off draws the
// bare terrain. Built props (fences, tents, crates, wagons and the like, chosen by their model's own name,
// tools/terrain/props.mjs) are drawn with the buildings, as small buildings in the same greys and edge lines, when
// they are at least 1.5 yd and 2 pixels across; --props off leaves them out and --buildings off leaves them out too. --neighbours (0 to 1, default 1) is how much contrast land outside the sheet's own zone keeps;
// below 1 the zone stands out against its neighbours. --grid <dir> also writes each frame's heights as
// <id>-<n>.f32 (little-endian floats). --tones <file> writes the land tone range of each frame drawn, as JSON
// { "<id>": [ { "map": <continent id>, "lo": yards, "hi": yards } ] }; a frame drawn at 8 yards a pixel or more has
// { "map", "peak" } in place of lo and hi. The pixels are the same with or without it.
// WebP is encoded in a headless Edge (see tools/terrain/encode.mjs); --quality is its setting above 0, up to 1.
// A sheet whose buildings lack model files is still drawn; its line lists the missing model ids, and the run
// exits 1. Exit 2 is a usage error.
import fs from "node:fs";
import path from "node:path";

import { EncoderGone, encodePng, openWebp } from "./encode.mjs";
import { buildingGroups, readTable, takeAbsentModels } from "./files.mjs";
import { CITIES_IN_A_MODEL, allIds, sheetFor } from "./frames.mjs";
import { cityBuilding, sampleGround } from "./ground.mjs";
import { planOf } from "./plan.mjs";
import { OPEN_SEA, planToneOf, survey, surveyPlan, toneOf } from "./relief.mjs";

const args = process.argv.slice(2);
const flags = {};
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
  else rest.push(args[i]);
}
const [filesDir, outDir, which = "all"] = rest;
const usage = (why) => {
  if (why) console.error(why);
  console.error("usage: node tools/terrain/sheets.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.7] [--width N] [--buildings off] [--props off] [--neighbours 0..1] [--grid <dir>] [--tones <file>]");
  process.exit(2);
};
if (!filesDir || !outDir) usage();
for (const [name, value] of Object.entries(flags)) if (value === undefined) usage(`--${name} needs a value`);
const format = flags.format || "webp";
if (!["webp", "png"].includes(format)) usage(`--format is webp or png, not ${format}`);
const quality = flags.quality === undefined ? 0.7 : Number(flags.quality);
if (!(quality > 0 && quality <= 1)) usage(`--quality is a number above 0 and at most 1, not ${flags.quality}`);
const width = flags.width === undefined ? 0 : Number(flags.width);
if (flags.width !== undefined && !(Number.isInteger(width) && width > 0)) usage(`--width is a positive whole number, not ${flags.width}`);
const neighbours = flags.neighbours === undefined ? 1 : Number(flags.neighbours);
if (!(flags.neighbours === undefined || (flags.neighbours.trim() !== "" && neighbours >= 0 && neighbours <= 1))) usage(`--neighbours is a number from 0 to 1, not ${flags.neighbours}`);
const buildings = flags.buildings !== "off";
const props = buildings && flags.props !== "off";

function composePlan(sheet, tones) {
  const [frame] = sheet.frames;
  const groups = buildingGroups(filesDir, cityBuilding(filesDir, frame));
  const plan = planOf(groups, frame, sheet.width, sheet.height, CITIES_IN_A_MODEL.get(sheet.id).cut);
  if (flags.grid) fs.writeFileSync(path.join(flags.grid, `${sheet.id}-0.f32`), Buffer.from(plan.floor.buffer));
  const tone = planToneOf(plan);
  tones.push({ map: frame.map, ...tone });
  return surveyPlan(plan, tone);
}

function compose(sheet, tones) {
  if (CITIES_IN_A_MODEL.has(sheet.id)) return composePlan(sheet, tones);
  const { width, height } = sheet;
  const rgba = new Uint8Array(width * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...OPEN_SEA, 255], i);
  sheet.frames.forEach((frame, n) => {
    const x0 = Math.round(frame.left * width), x1 = Math.round(frame.right * width);
    const y0 = Math.round(frame.top * height), y1 = Math.round(frame.bottom * height);
    const ground = sampleGround(filesDir, frame, x1 - x0, y1 - y0, { buildings, props });
    if (flags.grid) fs.writeFileSync(path.join(flags.grid, `${sheet.id}-${n}.f32`), Buffer.from(ground.heights.buffer));
    const tone = toneOf(ground);
    tones.push({ map: frame.map, ...tone });
    const pixels = survey(ground, neighbours, tone);
    for (let y = 0; y < y1 - y0; y++) {
      rgba.set(pixels.subarray(y * (x1 - x0) * 4, (y + 1) * (x1 - x0) * 4), ((y0 + y) * width + x0) * 4);
    }
  });
  return rgba;
}

async function main() {
  const table = readTable(filesDir, "UiMapAssignment");
  const ids = which === "all" ? [...new Set([...allIds(), ...CITIES_IN_A_MODEL.keys()])] : which.split(",").map(Number);
  if (ids.some((id) => !Number.isInteger(id))) throw new Error(`ids are numbers or all, not ${which}`);
  fs.mkdirSync(outDir, { recursive: true });
  if (flags.grid) fs.mkdirSync(flags.grid, { recursive: true });
  const webp = format === "webp" ? await openWebp(quality) : null;
  let failed = 0;
  const toneTable = {};
  const lacking = new Set();
  let lackingSheets = 0;
  const start = Date.now();
  const noteAbsentModels = (id) => {
    const absent = takeAbsentModels();
    if (!absent.length) return;
    lackingSheets++;
    absent.forEach((m) => lacking.add(m));
    const more = absent.length > 10 ? ` and ${absent.length - 10} more` : "";
    console.log(`${id} lacks ${absent.length} building or prop models in the files folder: ${absent.slice(0, 10).join(", ")}${more}`);
  };
  try {
    for (const id of ids) {
      const t0 = Date.now();
      try {
        const sheet = sheetFor(table, id, width);
        const tones = [];
        const png = encodePng(compose(sheet, tones), sheet.width, sheet.height);
        fs.writeFileSync(path.join(outDir, `${id}.${format}`), webp ? await webp.encode(png) : png);
        if (flags.tones) toneTable[id] = tones;
        console.log(`${id} ${sheet.width}x${sheet.height} ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (e) {
        if (e instanceof EncoderGone) throw e;
        failed++;
        console.error(`${id} failed: ${e.message}`);
      }
      noteAbsentModels(id);
    }
  } finally {
    await webp?.close();
  }
  if (flags.tones) fs.writeFileSync(flags.tones, `${JSON.stringify(toneTable, null, 1)}\n`);
  console.log(`${ids.length - failed} sheets, ${failed} failed, ${((Date.now() - start) / 1000).toFixed(1)}s`);
  if (lackingSheets) console.log(`${lackingSheets} sheets lacked building models, ${lacking.size} models in all`);
  return failed || lackingSheets ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
