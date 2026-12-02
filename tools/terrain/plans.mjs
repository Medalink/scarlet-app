// node tools/terrain/plans.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.7] [--check]
//
// Draws the floor plans of the dungeons and raids in tools/terrain/instances.mjs: one image per plan,
// <out dir>/<map id>.<key>.<format>, 2004 x 1336, and <out dir>/plans.json, which lists for each instance and plan its
// name, key, file, bytes, frame in yards, cut and lower bound (`low`, or null) in yards, the lowest and highest floor
// drawn in yards, its width and height, and its `mask`: where the plan has floor, in 16 pixel cells (floorMask in
// tools/terrain/instance-plan.mjs, which gives the layout), or null for a ground row, which has floor everywhere in its frame.
// A plan is drawn like the floor plan of Ironforge and Undercity (tools/terrain/plan.mjs, `surveyPlan`): everything
// above its cut height is left out, floors are greys shaded by height, steps and walls are edge lines. A row of the table
// names its frame, cut, lower bound and buildings, so nothing is guessed here (tools/terrain/instance-plan.mjs). A row with
// `ground: true`, an instance that stands on outdoor ground, is drawn like a zone's Survey sheet instead: the map's terrain
// inside the frame with its water, buildings and props (tools/terrain/sheets.mjs). Its `cut` lies above the highest height
// the frame draws, or the plan fails; its row of the table has `floor: null`, and its `floor` in plans.json holds the lowest
// and highest height of that terrain, as any plan's does.
// <ids> is a comma list of instance map ids, or `all` for every row of the table.
//
// With `all` and no failure, a plan picture of that format in <out dir> that the table no longer names is removed.
// With a list of ids, plans.json keeps the rows it already has for the other instances of the table.
//
// A plan that names a building or a group its map does not place fails, and the command exits 1. --check also fails a
// plan that draws no floor or fills under MIN_FILL of its frame, and prints the plan and the number. The plans that
// drew are still written.
// <files dir> holds the game's own files, read-only (see tools/terrain/files.mjs).
// WebP is encoded in a headless Edge (see tools/terrain/encode.mjs); --quality is its setting above 0, up to 1.
// Exit 2 is a usage error.
import fs from "node:fs";
import path from "node:path";

import { EncoderGone, encodePng, openWebp } from "./encode.mjs";
import { forgetInstance, planGroups, renderGround, renderPlan } from "./instance-plan.mjs";
import { INSTANCES } from "./instances.mjs";

const MIN_FILL = 0.04;

const args = process.argv.slice(2);
const flags = {};
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i] === "--check") flags.check = true;
  else if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
  else rest.push(args[i]);
}
const [filesDir, outDir, which = "all"] = rest;
const usage = (why) => {
  if (why) console.error(why);
  console.error("usage: node tools/terrain/plans.mjs <files dir> <out dir> [ids|all] [--format webp|png] [--quality 0.7] [--check]");
  process.exit(2);
};
if (!filesDir || !outDir) usage();
for (const [name, value] of Object.entries(flags)) if (value === undefined) usage(`--${name} needs a value`);
const format = flags.format || "webp";
if (!["webp", "png"].includes(format)) usage(`--format is webp or png, not ${format}`);
const quality = flags.quality === undefined ? 0.7 : Number(flags.quality);
if (!(quality > 0 && quality <= 1)) usage(`--quality is a number above 0 and at most 1, not ${flags.quality}`);
const ids = which === "all" ? Object.keys(INSTANCES).map(Number) : which.split(",").map(Number);
if (ids.some((id) => !INSTANCES[id])) usage(`ids are rows of the table or all, not ${which}`);

const yards = (v) => Math.round(v * 10) / 10;

function rowsKept(file) {
  let rows = {};
  try {
    rows = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {
    return {};
  }
  return Object.fromEntries(Object.entries(rows).filter(([id]) => INSTANCES[id]));
}

async function main() {
  fs.mkdirSync(outDir, { recursive: true });
  const webp = format === "webp" ? await openWebp(quality) : null;
  const list = which === "all" ? {} : rowsKept(path.join(outDir, "plans.json"));
  const start = Date.now();
  let failed = 0, plans = 0, bytes = 0;
  try {
    for (const id of ids) {
      const { name, plans: rows } = INSTANCES[id];
      list[id] = { name, plans: [] };
      for (const plan of rows) {
        const t0 = Date.now();
        try {
          if (plan.ground && (plan.buildings || plan.without || plan.floor != null)) throw new Error("a ground row takes no buildings, without or floor");
          if (plan.fields && !plan.ground) throw new Error("fields is for a ground row");
          const drawn = plan.ground ? renderGround(filesDir, id, plan) : renderPlan(filesDir, id, plan, undefined, planGroups(filesDir, id, plan));
          const why = !(drawn.share > 0) ? "draws no floor" : drawn.share < MIN_FILL ? `fills ${(drawn.share * 100).toFixed(1)}% of its frame, under ${MIN_FILL * 100}%` : null;
          if (why && flags.check) throw new Error(why);
          if (plan.ground && !(plan.cut > drawn.hi)) throw new Error(`cut ${plan.cut} is not above the highest height drawn, ${yards(drawn.hi)}`);
          const file = `${id}.${plan.key}.${format}`;
          let size;
          const png = encodePng(drawn.rgba, drawn.width, drawn.height);
          const data = webp ? await webp.encode(png) : png;
          fs.writeFileSync(path.join(outDir, file), data);
          size = data.length;
          plans++;
          bytes += size;
          list[id].plans.push({ key: plan.key, name: plan.name, file, bytes: size, frame: plan.frame, cut: plan.cut, low: plan.floor, floor: [yards(drawn.lo), yards(drawn.hi)], width: drawn.width, height: drawn.height, mask: drawn.mask });
          console.log(`${id}.${plan.key} ${drawn.width}x${drawn.height} ${(drawn.share * 100).toFixed(0)}% ${((Date.now() - t0) / 1000).toFixed(1)}s`);
        } catch (e) {
          if (e instanceof EncoderGone) throw e;
          failed++;
          console.error(`${id}.${plan.key} failed: ${e.message}`);
        }
      }
      forgetInstance(filesDir, id);
    }
  } finally {
    await webp?.close();
  }
  fs.writeFileSync(path.join(outDir, "plans.json"), `${JSON.stringify(list, null, 1)}\n`);
  if (which === "all" && !failed) {
    const named = new Set(Object.values(list).flatMap((entry) => entry.plans.map((plan) => plan.file)));
    const picture = (file) => file.endsWith(`.${format}`) && /^\d+\.[\w-]+\.[a-z]+$/.test(file);
    for (const file of fs.readdirSync(outDir)) {
      if (picture(file) && !named.has(file)) fs.rmSync(path.join(outDir, file));
    }
  }
  console.log(`${ids.length} instances, ${plans} plans, ${failed} failed, ${bytes} bytes, ${((Date.now() - start) / 1000).toFixed(1)}s`);
  return failed ? 1 : 0;
}

main().then(
  (code) => process.exit(code),
  (e) => {
    console.error(e.message);
    process.exit(1);
  },
);
