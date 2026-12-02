# Scarlet app

The desktop app and command line for [Scarlet](https://github.com/Medalink/scarlet), the WoW Forever addon that
records what your character does.

- `companion`: the `scarlet` command. It reads Scarlet's SavedVariables, keeps every recording as compressed
  payloads under `out/<Name-Surname>/`, rebuilds CSV tables, and writes `Digest.lua`, `Items.lua`, `Recaps.lua`, `Feats.lua`,
  `Market.lua`, `World.lua` and `Goals.lua` (the Ledger's custom goals with their progress, from `out/goals.json`, which the
  app writes) into its own `ScarletData` addon folder, beside `Scarlet`, so the in-game overview can show
  your whole history. `Market.lua` holds vendor prices and recipes from your own recordings, and `World.lua` where you died,
  what killed you and what each creature dropped; both fill in the website's market and danger figures from
  `out/site/market.json` and `world.json`. `scarlet upload sync` and the app (at start and every 30 minutes, only while
  uploading is on and the install is registered) fetch those two answers, keep the last cache when the website does not
  answer, and rewrite the two files when the cache changes. An export never makes a request. Another player's name is
  never written into either file.
- `app`: the Windows app (Tauri). It shows a character overview (with the quests, titles and zone maps of the character's whole life and its current instance locks), an activity heatmap, the event log, sessions, the paths
  you travelled on each map, the feats the website counts for a character (with a toast for each new or upgraded one), charts, loot tables, dungeon runs with their bosses, creatures, drops and kill places on floor maps, Legacy talents with what each rank measurably did, and how well the recordings compress. When the player quits WoW Forever it comes to
  the front with a summary of the whole run: the time played, the characters, the levels, quests, achievements and deaths, the zones visited and the stats. It can open itself when WoW Forever starts.

Lines Scarlet records from other installed addons come from their own table, `ScarletAddonsDB`, and are kept apart
from the main recording under `out/<Name-Surname>/addons/` (`addons.txt` and `payloads/`). Their codes are in
Scarlet's [docs/ADDONS.md](https://github.com/Medalink/scarlet/blob/main/docs/ADDONS.md).

An export also reads the names the game client has cached (`Cache/WDB/<locale>/creaturecache.wdb` and
`gameobjectcache.wdb`, `Cache/ADB/<locale>/DBCache.bin`) and keeps them in `wdb-creatures.json` and `client-cache.json`
beside the exports. An upload adds an `N`, `ON`, `SN` or `IN` line for each creature, object, spell or item a session uses
without naming, and an `NS` line with the creature's type, family and rank when the session has none. Only ids the session
already uses are sent, and a name the recording has itself is never replaced.

The line format both read is in Scarlet's [docs/FORMAT.md](https://github.com/Medalink/scarlet/blob/main/docs/FORMAT.md),
and the overview's rows in [docs/OVERVIEW.md](https://github.com/Medalink/scarlet/blob/main/docs/OVERVIEW.md).

## Build

```
cd companion
cargo build --release
target\release\scarlet.exe export --wow "<World of Warcraft folder>" --out <data folder>

cd ..\app
cargo build --release
target\release\scarlet-app.exe
```

The `app` crate's updater is `fleet-updater` from [Medalink/fleet-kit](https://github.com/Medalink/fleet-kit), which is
GPL-3.0 like this repo. Cargo fetches it by tag.

On medaviper, the "Scarlet edge builder" task (roster `ship/builders/rust-edge.ps1 -App scarlet-app`) keeps
`app\target\release\scarlet-app.exe` at the newest main: it builds each SHA the flow engine reports, in a clone of its
own, once no game has run for 10 minutes, and an open Scarlet shows "Restart to update". The flow's `edge` ring passes
when that SHA is in place.

## Checks before a ship

```
node e2e/run.mjs [--only cli|app] [--no-build] [--exe <scarlet-app.exe>] [--cli <scarlet>] [--keep <dir>]
```

It needs Node 24 and cargo, builds both crates with the dev profile (about 1 s when nothing changed, 9 to 16 s after a
one-file change; printed apart from the checks) and writes an invented World of Warcraft folder into a temp folder.
`ship` runs it after the gates when a change touches `companion/`, `app/` or `e2e/`.
- The cli lane runs the real `scarlet` command on that folder: the export, the addon files, a second export that
  changes nothing, a later session picked up, and an unknown command refused.
- The app lane (Windows only) starts the real app and drives its page: the 16 views for the selected character, the
  run summary of a session's route, the
  Feats view with uploading off (nothing sent to a local stand-in for the website), the
  character filter, the Sessions list in each mode with its Start and Stop, its cards with the route on the survey picture, the five players grouped with a run and a count of the rest, the experience or net gold an hour and every character of a run, sessions recorded through two sources counted once and in time order, the website settings with Counts from other addons on, a saved setting, an export from inside the app, no reported errors and a clean close with nothing written to the
  app's default settings, profile or Documents folders, the Run key or the build folders.
- 154 checks take about 170 s, 2 s of that the app starting.
- The app runs on a Windows desktop of its own (`e2e/hidden-desktop.ps1`), so no window appears and nothing takes the
  keyboard. The command exits 3 if a window of the app is ever found on the desktop in use. Exit 1 is a failed check,
  exit 2 a usage error.
- A failing app check keeps the temp folder and prints the paths of a screenshot and the page text.

## Dependencies

Every locked crate must have been on crates.io for at least 7 days. After `cargo update`, run
`node tools/deps-age.mjs` (it checks both lockfiles and exits 1 on a younger crate, naming the
older version to move it to with `cargo update -p <name>@<version> --precise <older>`).
`--report` also lists locked crates with a newer old-enough version. Git and path dependencies
are not checked; the repo has no npm packages.

## Map art

Settings has a Map art choice. Scarlet dark, the default, shows the Survey look only. OpenMap adds the
Game map look, read from the player's own copy of the OpenMap addon
(https://github.com/openmap-world/openmap) in `<WoW folder>\_forever_\Interface\AddOns\OpenMap`.
Nothing of OpenMap's is copied into this repository or written back to its folder.

The Survey look's base sheets ship with the app: `app/maps-dark/` holds 55 sheets (zones, continents, the
world and the six capital cities), drawn from the game's terrain heights, each with an `-around` sheet of the land beyond it (`app/maps-dark/README.md`), and carried as `dark\` beside the exe by the installer, the release build and a
plain `cargo build --release`. A map the pack lacks is drawn from the `maps` folder in the data folder, then
from OpenMap's art.

OpenMap bakes every zone's art into 512 px world tiles (`Data\Forever\ZoneArt.lua` lists them,
`Media\Textures\Forever\MapZones\<i>_<j>.blp` holds them). The app decodes the BLP files (DXT) and cuts
one WebP per map into `<data folder>\openmap\<OpenMap version>-<cut version>`, the first time a map
is opened. Where each map lies on the world comes from the client's own map tables, kept in
`app/src/openmap_maps.json` and made by:

```
node tools/openmap-maps.mjs <tables dir>
```

Cities have no art in the tiles, so they have no Game map look. `scarlet-app.exe --openmap-cut <folder>`
cuts every map into a folder with no window and writes `cut.log` there.

## Dungeons

The Dungeons view (`#dungeons/<instance>/<overview|bosses|creatures|loot|map>`) folds a character's events into
runs, bosses, creatures, boss drops and kill places for every party or raid instance. `scarlet export` writes the runs to
`tables/dungeon_runs.csv`. The app carries Survey floor plans of 18 dungeons and raids (`app/maps-dark/instances/`, bundled
as `dark/instances/`); the `dungeons` command returns each instance's plans from `plans.json` with the character's book, and
`dungeon_plan_image` returns one plan's WebP by instance and key, only for a plan `plans.json` names. For any other instance
the app reads the dungeon list, the bosses in the game's order, the floors and the boss pins from the player's OpenMap tables
(`Places.lua`, `DungeonMaps.lua`, `DungeonDrawn.lua`, `DungeonMinimap.lua`, `DungeonBosses.lua`), and `dungeon_floor_image`
returns one floor as a WebP, cut from OpenMap's tiles into `<data folder>\openmap-dungeons\<OpenMap version>-<cut version>`
and darkened. Nothing of OpenMap's is copied into this repository.

Kill places come from `KP` lines (the player's position when a creature died, inside an instance). On a plan, a kill place
goes on the plan with the lowest cut above its height whose frame holds it, or, above every cut, on the highest of the
plans whose frame holds it (a place with no height goes on every plan whose frame holds it), and a boss is pinned at the kill place with the most kills of a creature of its name. On an OpenMap floor
with `yards` they are drawn on the picture; on a floor without, they are drawn in a Kill places plot in yards. Without `KP`
lines every tab still shows its runs, bosses and drops, and the map says no kill places are recorded. An instance with plans
shows its Map tab without OpenMap; any other still asks for it.

## Map place names

The Map view's Survey look letters each map from `<maps folder>/<uiMapID>.labels.json`, next to the
art and `index.json`, and adds the subzones the player's own lines name. `tools/map-labels.mjs`
writes those files from the client's map and area tables exported as CSV (UiMap, UiMapAssignment,
UiMapXMapArt, WorldMapOverlay, AreaTable, AreaPOI, TaxiNodes):

```
node tools/map-labels.mjs <tables dir> <maps dir>
node tools/map-labels.mjs <tables dir> <maps dir> --ids 1413,1411
```

Cities and battlegrounds have no area rectangles in the client's tables, so their label files are
empty and the map then shows only the names the player's own lines carry. Without a label file the
map is lettered from the player's lines alone.

## License

GPL-3.0. See `LICENSE`.
