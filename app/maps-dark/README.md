# Dark map sheets

55 WebP sheets, named `<uiMapID>.webp`: 2004 x 1336, and 1024 x 1024 for the two square continent maps
(1463, 1464). The Map view's Survey look draws its base from them, so it works without OpenMap and without
a `maps` folder.

- All 55 sheets are drawn by `tools/terrain/sheets.mjs` from the game's own terrain and models. For 53 of them
  that is the height of the ground, its water and the shape of each building and of each built prop (a fence, a
  tent, a crate, a wagon; chosen by the model's own name, `tools/terrain/props.mjs`); the shading, the contour lines
  every 10 and 50 yards, the shoreline and the building and prop edges are computed from those heights. No pixel of the
  game's art is in a sheet. Rerun the tool to remake them; nothing here is edited by hand.
- A zone or a city shows its whole rectangle, and land outside the sheet's own zone is drawn at full strength
  so the sheets join without a seam. A continent or the world has no zone and is drawn whole.
- 1455 Ironforge and 1458 Undercity are cities inside one building model. Each sheet is that model's floor plan
  seen from above, cut below the roof or cave shell (`CITIES_IN_A_MODEL` in `tools/terrain/frames.mjs` holds the
  height): floors in greys shaded by height, steps and walls as edge lines, lava, slime and water as muted fills,
  one flat tone outside the city. It shows the main level only.
- 55 more sheets, `<uiMapID>-around.webp`, show the land around a map: its sheet's rectangle grown about its centre
  to twice its height and 2.25 times as wide as that (`app/ui/around.js`), which is 3 times the width of a 3:2 sheet
  and 4.5 times the width of a square one. 52 are 2004 x 891, drawn at the sheet's own resolution with the sheet's
  own tones and averaged down. The app draws one under the map's sheet wherever a card or the Map view reaches past
  the sheet. Land beyond the world is open sea. The world (947), Ironforge and Undercity have nothing drawn around
  them: theirs is one flat tone, 180 x 80, the open sea's for the world and the tone outside the two city plans.
- The installer and the release build carry this folder as `dark\` beside the exe
  (`bundle.resources` in `app/tauri.conf.json`). `map_image_dark` reads it from Tauri's resource folder.
- The maps this pack lacks fall back to the `maps` folder in the data folder, then to OpenMap's art.

To remake them (`<files dir>` is described at the top of `tools/terrain/sheets.mjs`):

```
node tools/terrain/sheets.mjs <files dir> app/maps-dark all --neighbours 1 --quality 0.7
node tools/terrain/around.mjs <files dir> app/maps-dark all --quality 0.6
```

## Dungeon and raid floor plans

`instances/` holds 54 plans of 29 dungeon and raid maps, `<map id>.<key>.webp` at 2004 x 1336, and `plans.json`
(each plan's name, file, bytes, frame in world yards, cut and lower bound in yards, lowest and highest floor drawn in
yards, width, height and mask). A plan is drawn like the Ironforge and Undercity sheets: the map's own building model seen
from above with everything above the cut height left out, floors in greys shaded by height, steps and walls as edge
lines, lava, water and slime as muted fills. A level drawn with a lower bound shows its own floor only; one drawn
without shows the highest floor under its cut, so it also holds the open rooms below it. A plan of an instance that
stands on outdoor ground (`ground: true` in the table) is a Survey sheet instead: the map's terrain inside its frame,
with water, buildings and props, and a cut above everything the frame holds. The flat placeholder ground around the
played area (tools/terrain/filler.mjs: chunks within 1 yard of flat, in a region of at least 100 chunks of one height) is
left as the sheet's background, except on a row with `fields: true` (Stratholme, which stands in the middle of that
ground).

A plan's `mask` says where the plan draws floor or liquid, so a point inside the frame of a level it does not draw
(the open air over a lower level, or a room that belongs to another level) is not put on it. It is
`{ "cell": 16, "width": 126, "height": 84, "bits": "<base64>" }`, or `null` for a ground plan, which has floor
everywhere in its frame. The picture is cut into 16 pixel cells, `width` across and `height` down, row by row from the
top left. Bit n = row * width + column is in byte n >> 3 of `bits` (base64, standard alphabet, padded) at bit n & 7, the
least significant bit first; the decoded bytes are ceil(width * height / 8) long. A bit is set when the plan draws floor
or liquid in any pixel of its cell or of one of its 8 neighbours (widened when the file is written, so a reader tests one
cell). A point at the share (px, py) of the picture, each 0 to 1, is in column floor(px * 2004 / cell) and row
floor(py * 1336 / cell), each at most the last.

A plan has floor at a point when its frame holds the point and its mask, if it has one, is set at the point's cell. A
point at height z belongs, among the plans that have floor at it, to the one with the lowest cut at or above z, and above
every such cut to the one with the highest cut. A point with no height belongs to every plan that has floor at it. When
no plan has floor at a point but some frame holds it, the frames alone decide in the same way.
`tools/terrain/instances.mjs` is the table of what is drawn: per map, each plan's frame, cut height, lower bound and, when
needed, the buildings it draws and the groups it leaves out. It is a reviewed table, not a rule: a draft comes from
`node tools/terrain/instances-draft.mjs <files dir> <map id>`, which also proposes a ground row, and a map is in the
table only when every one of its plans was right by eye. A map that is a shell or outlines only is left out.

```
node tools/terrain/plans.mjs <files dir> app/maps-dark/instances all --check
```

A plan that names a building or a group its map does not place fails, and so does a ground plan whose cut is not above
the highest height it draws. `--check` also fails a plan that draws nothing
or fills under 4% of its frame. With `all`, a plan picture the table no longer names is removed from the folder.

## Boss places on the plans

`instances/bosses.json` puts the bosses of 22 of these instances on their plans: `{ "<map id>": [{ name, plan, x, y }] }`,
x and y the share of the plan's picture across and down in thousandths. The places come from the encounter journal of
the current World of Warcraft client, which marks each boss on a dungeon map, laid onto the instance's world yards by
that client's own map rectangles; the WoW Forever client has no journal for its dungeons. `name` is the journal's and is
never shown: the Dungeons view pins a boss of the instance's own list whose name holds the journal's words, and only
when no recorded kill places it. A journal map on another map id than the instance's (an instance the current client
moved) is left out, and so are a spot over stacked levels that the tool cannot give a height and a spot with no floor
drawn within 4 yards on its plan. The tool prints each one left out.

```
node tools/terrain/bosses.mjs <files dir> <journal dir> app/maps-dark/instances
```

`<journal dir>` holds `db/JournalEncounter.csv` and `db/UiMapAssignment.csv` of the current client.

The game's terrain and models are Blizzard Entertainment's.
