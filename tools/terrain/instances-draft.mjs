// node tools/terrain/instances-draft.mjs <files dir> <map id>...
//
// Prints a draft row of tools/terrain/instances.mjs for each instance map id: the wings, levels, frames and names the
// rules in tools/terrain/draft.mjs find in the map's buildings, as JavaScript to paste into the table, and the numbers
// behind them as comments. A draft is for a person to look at (draw it with tools/terrain/plans.mjs, change the row),
// and the table, not the draft, is what plans.mjs draws. The command is rerunnable: the same files give the same draft.
// A last line proposes the `ground: true` row for an instance that stands on outdoor ground: its frame fits the buildings
// and points, and its cut lies above the highest height the frame draws.
import { draftGround, draftInstance } from "./draft.mjs";
import { MissingFiles } from "./files.mjs";

const [filesDir, ...ids] = process.argv.slice(2);
if (!filesDir || !ids.length || ids.some((id) => !Number.isInteger(Number(id)))) {
  console.error("usage: node tools/terrain/instances-draft.mjs <files dir> <map id>...");
  process.exit(2);
}

for (const id of ids.map(Number)) {
  let draft;
  try {
    draft = draftInstance(filesDir, id);
  } catch (e) {
    if (!(e instanceof MissingFiles)) throw e;
    console.error(`${id}: ${e.message}`);
    process.exitCode = 1;
    continue;
  }
  const { name, plans, notes } = draft;
  console.log(`// ${id} ${name}: ${notes.units} buildings, ${notes.standIns} left out as stand-ins, ${notes.points} table points${notes.bySize ? ", wings chosen by size (no point)" : ""}`);
  for (const w of notes.wings) console.log(`//   ${w.key}: ${Math.round(w.share * 100)}% of the frame drawn, ${Math.round(w.stacked * 100)}% stacked, ${Math.round(w.levelShare * 100)}% of the wing's floor`);
  console.log(`${id}: ${JSON.stringify({ name, plans }, null, 1).replace(/\n\s*/g, " ").replace(/"(\w+)":/g, "$1:")},`);
  const ground = draftGround(filesDir, id);
  if (ground) console.log(`//   ground: ${JSON.stringify(ground).replace(/"(\w+)":/g, "$1:")}`);
}
