// node tools/terrain/around.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.6] [--width 2004]
//                               [--buildings off] [--props off]
//
// Draws "the land around" each map: the rectangle of the map's own Survey sheet (tools/terrain/sheets.mjs) grown about
// its centre to AROUND.down times its height and AROUND.shape times as wide as that (app/ui/around.js), one image per
// map id, <out dir>/<id>-around.<format>. The app draws it under the map's sheet wherever a view reaches past the
// sheet's rectangle.
//
// It is the same look at the same tones: the land tone range is the one of the sheet's own rectangle, and the grown
// rectangle is drawn at the sheet's own resolution, then averaged down to --width pixels (default 2004, a third of
// the drawn width of a 3:2 sheet), so contour lines sit where the sheet's do and only look softer. Land beyond the
// mapped world is open sea.
// Three maps have nothing drawn around them and get one flat tone, 180 pixels wide, so every sheet has an around
// sheet: the world map in the open sea's tone, and the two cities inside a model (Ironforge, Undercity) in the tone
// their sheets fade to at the edge, stored exactly (WebP at quality 1). `all` is every map sheets.mjs draws plus
// those two cities. Built props are drawn as in tools/terrain/sheets.mjs; --props off and --buildings off leave them
// out. <files dir>, WebP and the exit codes are as in tools/terrain/sheets.mjs.
import fs from "node:fs";
import path from "node:path";

import { AROUND } from "../../app/ui/around.js";
import { EncoderGone, encodePng, openWebp } from "./encode.mjs";
import { readTable, takeAbsentModels } from "./files.mjs";
import { CITIES_IN_A_MODEL, WORLD, allIds, grownFrame, sheetFor } from "./frames.mjs";
import { shrink } from "./grid.mjs";
import { sampleGround } from "./ground.mjs";
import { CITY_OUTSIDE_BYTES, OPEN_SEA, survey, toneOf } from "./relief.mjs";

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
  console.error("usage: node tools/terrain/around.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.6] [--width 2004] [--buildings off] [--props off]");
  process.exit(2);
};
if (!filesDir || !outDir) usage();
for (const [name, value] of Object.entries(flags)) if (value === undefined) usage(`--${name} needs a value`);
const format = flags.format || "webp";
if (!["webp", "png"].includes(format)) usage(`--format is webp or png, not ${format}`);
const quality = flags.quality === undefined ? 0.6 : Number(flags.quality);
if (!(quality > 0 && quality <= 1)) usage(`--quality is a number above 0 and at most 1, not ${flags.quality}`);
const width = flags.width === undefined ? 2004 : Number(flags.width);
if (!(Number.isInteger(width) && width > 0)) usage(`--width is a positive whole number, not ${flags.width}`);
const buildings = flags.buildings !== "off";
const props = buildings && flags.props !== "off";

const PLAIN_WIDTH = 180;
const plainTone = (id) => (id === WORLD ? OPEN_SEA : CITIES_IN_A_MODEL.has(id) ? CITY_OUTSIDE_BYTES : null);

function plain(tone) {
  const height = Math.round(PLAIN_WIDTH / AROUND.shape);
  const rgba = new Uint8Array(PLAIN_WIDTH * height * 4);
  for (let i = 0; i < rgba.length; i += 4) rgba.set([...tone, 255], i);
  return { rgba, width: PLAIN_WIDTH, height };
}

function draw(sheet) {
  const [frame] = sheet.frames;
  const grown = [sheet.height * AROUND.down * AROUND.shape, sheet.height * AROUND.down];
  if (!grown.every(Number.isInteger) || (grown[0] - sheet.width) % 2 || (grown[1] - sheet.height) % 2) throw new Error(`a sheet of ${sheet.width}x${sheet.height} does not grow to ${grown.join("x")} about its centre on whole pixels`);
  const tone = toneOf(sampleGround(filesDir, frame, sheet.width, sheet.height, { buildings, props }));
  const ground = sampleGround(filesDir, grownFrame(frame, { across: grown[0] / sheet.width, down: AROUND.down }), grown[0], grown[1], { buildings, props });
  const rgba = survey(ground, 1, tone);
  const height = Math.round((width * grown[1]) / grown[0]);
  return { rgba: shrink(rgba, grown[0], grown[1], width, height), width, height };
}

async function main() {
  const table = readTable(filesDir, "UiMapAssignment");
  const named = which === "all" ? allIds() : which.split(",").map(Number);
  if (named.some((id) => !Number.isInteger(id))) throw new Error(`ids are numbers or all, not ${which}`);
  const ids = which === "all" ? [...new Set([...named, ...CITIES_IN_A_MODEL.keys()])] : named;
  fs.mkdirSync(outDir, { recursive: true });
  const webp = format === "webp" ? await openWebp(quality) : null;
  const exactWebp = format === "webp" && ids.some(plainTone) ? await openWebp(1) : null;
  let failed = 0;
  let bytes = 0;
  let lackingSheets = 0;
  const start = Date.now();
  try {
    for (const id of ids) {
      const t0 = Date.now();
      try {
        const flat = plainTone(id);
        const drawn = flat ? plain(flat) : draw(sheetFor(table, id));
        const png = encodePng(drawn.rgba, drawn.width, drawn.height);
        const out = webp ? await (flat ? exactWebp : webp).encode(png) : png;
        fs.writeFileSync(path.join(outDir, `${id}-around.${format}`), out);
        bytes += out.length;
        console.log(`${id} ${drawn.width}x${drawn.height} ${(out.length / 1024).toFixed(0)} KB ${((Date.now() - t0) / 1000).toFixed(1)}s`);
      } catch (e) {
        if (e instanceof EncoderGone) throw e;
        failed++;
        console.error(`${id} failed: ${e.message}`);
      }
      const absent = takeAbsentModels();
      if (absent.length) {
        lackingSheets++;
        console.log(`${id} lacks ${absent.length} building or prop models in the files folder`);
      }
    }
  } finally {
    await webp?.close();
    await exactWebp?.close();
  }
  console.log(`${ids.length - failed} sheets, ${failed} failed, ${(bytes / 1e6).toFixed(2)} MB, ${((Date.now() - start) / 1000).toFixed(1)}s`);
  return failed || lackingSheets ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
