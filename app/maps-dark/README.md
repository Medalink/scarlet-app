# Dark map sheets

55 WebP sheets, named `<uiMapID>.webp`: 2004 x 1336, and 1024 x 1024 for the two square continent maps
(1463, 1464). The Map view's Survey look draws its base from them, so it works without OpenMap and without
a `maps` folder.

- 53 sheets are drawn by `tools/terrain/sheets.mjs` from the game's own terrain: the height of the ground,
  its water and the shape of each building. The shading, the contour lines every 10 and 50 yards, the
  shoreline and the building edges are computed from those heights. No pixel of the game's art is in a
  sheet. Rerun the tool to remake them; nothing here is edited by hand.
- A zone or a city shows its whole rectangle. Land outside the sheet's own zone keeps 0.3 of its contrast
  (`--neighbours 0.3`), so the zone stands out. A continent or the world has no zone and is drawn whole.
- 2 sheets are cities inside a building, which the terrain tool does not draw: 1455 Ironforge and 1458
  Undercity. They are still the sheets `tools/render-dark.mjs` traced from the owner's extracted maps, each
  building a polygon and each wall straight segments in the script's own marks.
- The installer and the release build carry this folder as `dark\` beside the exe
  (`bundle.resources` in `app/tauri.conf.json`). `map_image_dark` reads it from Tauri's resource folder.
- The maps this pack lacks fall back to the `maps` folder in the data folder, then to OpenMap's art.

To remake them (`<files dir>` is described at the top of `tools/terrain/sheets.mjs`):

```
node tools/terrain/sheets.mjs <files dir> app/maps-dark all --neighbours 0.3 --quality 0.7
node tools/render-dark.mjs <maps folder> app/maps-dark 1455,1458 --quality 0.7
```

The game's terrain and map art are Blizzard Entertainment's.
