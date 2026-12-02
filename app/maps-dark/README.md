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

The game's terrain and models are Blizzard Entertainment's.
