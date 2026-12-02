// node tools/terrain/props-report.mjs <files dir> <ids> [--top 40] [--floor 1.5]
//
// Prints, for each UiMap id in the comma list <ids>, what the props of its frame are made of and what the name
// table (tools/terrain/props.mjs) says about them: placements on terrain tiles and in the doodad sets of placed
// buildings, the count of placements for each rule, the --top most placed names called built and the --top called
// anything else, and, for the built ones, how many reach the --floor (yards, on the longer side of the footprint)
// and whether their triangles came from collision or render meshes. Reads only; writes nothing.
import { readTable } from "./files.mjs";
import { sheetFor } from "./frames.mjs";
import { frameBuildings } from "./ground.mjs";
import { forgetProps, frameProps, propModel, propTriangles, takePropTally } from "./objects.mjs";
import { classify } from "./props.mjs";

const args = process.argv.slice(2);
const flags = {};
const rest = [];
for (let i = 0; i < args.length; i++) {
  if (args[i].startsWith("--")) flags[args[i].slice(2)] = args[++i];
  else rest.push(args[i]);
}
const [filesDir, which] = rest;
if (!filesDir || !which) {
  console.error("usage: node tools/terrain/props-report.mjs <files dir> <ids> [--top 40] [--floor 1.5]");
  process.exit(2);
}
const top = Number(flags.top ?? 40), floor = Number(flags.floor ?? 1.5);
const table = readTable(filesDir, "UiMapAssignment");

const bump = (map, key, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const lines = (map, n) => [...map].sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `  ${String(v).padStart(6)}  ${k}`);

for (const id of which.split(",").map(Number)) {
  const frame = sheetFor(table, id, 0).frames[0];
  const buildings = frameBuildings(filesDir, frame);
  const { tile, inBuilding } = frameProps(filesDir, frame, buildings);
  const { unresolved } = takePropTally();
  const doodads = [...inBuilding.values()].flat();
  const rules = new Map(), built = new Map(), other = new Map();
  let absent = 0;
  for (const prop of [...tile, ...doodads]) {
    const model = propModel(filesDir, prop.id);
    if (!model) { absent++; continue; }
    const { built: isBuilt, rule } = classify(model.name);
    bump(rules, rule);
    bump(isBuilt ? built : other, `${model.name || "(unnamed)"}  [${rule}]`);
  }
  for (const prop of [...tile, ...doodads]) propTriangles(filesDir, prop, floor);
  const t = takePropTally();
  console.log(`== ${id}: ${tile.length} on terrain tiles, ${doodads.length} in the doodad sets of ${buildings.length} buildings, ${absent} models absent, ${unresolved} placements with no model id`);
  console.log(`built ${t.kept + t.small + t.noTriangles} placements: ${t.kept} reach ${floor} yd (${t.keptTriangles} triangles; collision ${t.collision}, render ${t.render}), ${t.small} under it, ${t.noTriangles} with no triangles`);
  console.log(`left out: ${t.notBuilt} not built, ${t.unnamed} unnamed`);
  console.log("by rule:");
  console.log(lines(rules, 80).join("\n"));
  console.log(`most placed names called built:`);
  console.log(lines(built, top).join("\n"));
  console.log(`most placed names called anything else:`);
  console.log(lines(other, top).join("\n"));
  forgetProps();
}
