# Scarlet app

The desktop app and command line for [Scarlet](https://github.com/Medalink/scarlet), the WoW Forever addon that
records what your character does.

- `companion`: the `scarlet` command. It reads Scarlet's SavedVariables, keeps every recording as compressed
  payloads under `out/<Name-Surname>/`, rebuilds CSV tables, and writes `Digest.lua`, `Items.lua`, `Recaps.lua`, `Feats.lua`,
  `Market.lua`, `World.lua`, `Goals.lua` (the Ledger's custom goals with their progress, from `out/goals.json`, which the
  app writes) and `Options.lua` (the leveling options chosen in the app, from `out/options.json`, with the time of the
  change) into its own `ScarletData` addon folder, beside `Scarlet`, so the in-game overview can show
  your whole history. `Market.lua` holds vendor prices and recipes from your own recordings, and `World.lua` where you died,
  what killed you and what each creature dropped; both fill in the website's market and danger figures from
  `out/site/market.json` and `world.json`. `scarlet upload sync` and the app (at start and every 30 minutes, only while
  uploading is on and the install is registered) fetch those two answers, keep the last cache when the website does not
  answer, and rewrite the two files when the cache changes. An export never makes a request. Another player's name is
  never written into either file.
  The same sync keeps `out/site/armory.json`, the website's `GET /installs/me/armory` answer (what it learned from
  Battle.net about your characters: profile facts, guild and roster, stats, achievements, collections), with its ETag in
  `armory.etag` beside it (an unchanged answer only touches the file; an answer that is not version 1 with a character
  list is ignored). The avatar and full-body renders it names are downloaded once into `out/site/renders/<sha1>.<png|jpg>`
  (names checked, at most 4 MiB, image content types only), and files in that folder the answer no longer names are
  deleted. Turning uploading off deletes all of it. The Character page shows the avatar, guild and rank from it for a
  character it holds; the rest stays in the file for later views.
  `<Name-Surname>/scarlet.txt` and `<Name-Surname>/tables/events.csv` are plain-text copies of the recordings. The export writes them only while the file `out/text-exports` exists, which the switch Write events.csv and scarlet.txt in Settings > Storage creates and removes.
- `app`: the Windows app (Tauri). It shows a character overview (with the quests, titles and zone maps of the character's whole life and its current instance locks), an activity heatmap, the event log, sessions, the paths
  you travelled on each map, the feats the website counts for a character (with a toast for each new or upgraded one), charts, loot tables, dungeon runs with their bosses, creatures, drops and kill places on floor maps, Legacy talents with what each rank measurably did, and what Scarlet keeps on disk by kind (Settings > Storage), with a clear for each kind that loses nothing the player did not choose. When the player quits WoW Forever it comes to
  the front with a summary of the whole run: the time played, the characters, the levels, quests, achievements and deaths, the zones visited and the stats. It can open itself when WoW Forever starts.

Lines Scarlet records from other installed addons come from their own table, `ScarletAddonsDB`, and are kept apart
from the main recording under `out/<Name-Surname>/addons/` (`addons.txt` and `payloads/`). Their codes are in
Scarlet's [docs/ADDONS.md](https://github.com/Medalink/scarlet/blob/main/docs/ADDONS.md).

An export also reads the names the game client has cached (`Cache/WDB/<locale>/creaturecache.wdb` and
`gameobjectcache.wdb`, `Cache/ADB/<locale>/DBCache.bin`) and keeps them in `wdb-creatures.json` and `client-cache.json`
beside the exports. An upload adds an `N`, `ON`, `SN` or `IN` line for each creature, object, spell or item a session uses
without naming. It adds one `NS` line with a creature's type, family and rank, once for a character, when none of the
character's own `NS` lines names the type, in front of the first line that shows the player was with the creature (a kill
of the player's own, its loot, a window it opened, the damage meter's list; not a map pin, a party member's kill or
loot). Only ids the recording already uses in a group that is on are sent, and a name or type the recording has itself is
never replaced.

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
node e2e/run.mjs [--fast] [--fast-budget <seconds>] [--only cli|app] [--match <pattern>] [--no-build] [--exe <scarlet-app.exe>] [--cli <scarlet>] [--keep <dir>]
```

It needs Node 24 and cargo, builds both crates with the dev profile (about 1 s when nothing changed, 9 to 16 s after a
one-file change; printed apart from the checks) and writes an invented World of Warcraft folder into a temp folder.
`ship` runs it with `--fast` after the gates when a change touches `companion/`, `app/` or `e2e/`.
- `--fast` runs every check without `slow: true`: 112 of the 195, 22 s on medaviper with a game and other builds
  running (2026-12-10). The other 83 took over a second each, or start an app of their own for three checks or fewer:
  the whole run measured 594 s, 13 of its checks 72% of that.
- The whole run is the flow's nightly `whole` ring on medaviper, with `--fast-budget 30`: it exits 1 when the checks a
  ship runs took over 30 s together and names the slowest. That time is read inside the whole run, about a second
  under a ship's own run, where one app start falls to a slow check. A new check that takes over a second, or starts
  an app of its own, gets `slow: true`. A check that reads what a slow check wrote is slow too.
- The cli lane runs the real `scarlet` command on that folder: the export, the addon files, a second export that
  changes nothing, a later session picked up, and an unknown command refused.
- The app lane (Windows only) starts the real app and drives its page: the 16 views for the selected character, the
  run summary of a session's route, the
  Feats view with uploading off (nothing sent to a local stand-in for the website), the
  character filter, the Sessions list in each mode with its Start and Stop, its cards with the route on the survey picture, the five players grouped with a run and a count of the rest, the experience or net gold an hour and every character of a run, sessions recorded through two sources counted once and in time order, the website settings with Counts from other addons on, a saved setting, an export from inside the app, no reported errors and a clean close with nothing written to the
  app's default settings, profile or Documents folders, the Run key or the build folders.
- The app starts in about 1.5 s.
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

The Survey look's base sheets ship with the app: `app/maps-dark/` holds 55 sheets (zones, continents, the
world and the six capital cities), drawn from the game's terrain heights, each with an `-around` sheet of the land beyond it (`app/maps-dark/README.md`), and carried as `dark\` beside the exe by the installer, the release build and a
plain `cargo build --release`. A map the pack lacks is drawn from the `maps` folder in the data folder.

With "Download map detail for sharper maps" on in Settings, the Survey look is drawn live from a map's detail file.
Where each map lies on the world comes from the client's own map tables, kept in
`app/src/openmap_maps.json` and made by:

```
node tools/openmap-maps.mjs <tables dir>
```


## Dungeons

The Dungeons view (`#dungeons/<instance>/<overview|bosses|creatures|loot|map>`) folds a character's events into
runs, bosses, creatures, boss drops and kill places for every party or raid instance. `scarlet export` writes the runs to
`tables/dungeon_runs.csv`. The app carries Survey floor plans of 18 dungeons and raids (`app/maps-dark/instances/`, bundled
as `dark/instances/`); the `dungeons` command returns each instance's plans from `plans.json`, floor masks included, with the character's book, and
`dungeon_plan_image` returns one plan's WebP by instance and key, only for a plan `plans.json` names. For any other instance
the app reads the dungeon list, the bosses in the game's order, the floors and the boss pins from the player's OpenMap tables
(`Places.lua`, `DungeonMaps.lua`, `DungeonDrawn.lua`, `DungeonMinimap.lua`, `DungeonBosses.lua`), and `dungeon_floor_image`
returns one floor as a WebP, cut from OpenMap's tiles into `<data folder>\openmap-dungeons\<OpenMap version>-<cut version>`
and darkened. Nothing of OpenMap's is copied into this repository.

Kill places come from `KP` lines. The addon cannot write them inside an instance, where the client hides the player's
position, so the `scarlet` command adds them from the game's combat log (see below). A plan has floor at a point when
its frame holds the point and its floor mask (`app/maps-dark/README.md`), if it has one, is set at that point. A kill
place goes on the plan with the lowest cut above its height among the plans that have floor there, or, above every cut,
on the highest of them; a place with no height goes on every plan that has floor there. Where no plan has floor but some
frame holds the point, the frames alone decide. A boss is pinned at the kill place with the most kills of a creature of
its name, on the first plan the place goes on. On an OpenMap floor
with `yards` they are drawn on the picture; on a floor without, they are drawn in a Kill places plot in yards. Without `KP`
lines every tab still shows its runs, bosses and drops, and the map says no kill places are recorded. An instance with plans
shows its Map tab without OpenMap; any other still asks for it.

### Kill places from the combat log

Every export reads the creature deaths in the game folder's `Logs/WoWCombatLog-*.txt` (the advanced combat log, which
carries each creature's position), and in the logs another program moved into a folder inside `Logs` under a prefixed
name (`Logs/<folder>/<prefix>WoWCombatLog-*.txt`). A moved log keeps its name from `Logs`, so its reading carries on where it stopped. A death counts when the creature is a hostile or neutral NPC (flags `0xa48` or
`0xa28`) inside an instance (map id above 1); its place is the last position the log gave that creature before it died.
Totems and pets are not kills. The same scan reads every fight and every player (see the fight lines below), and keeps
one player position: the last one a player had before dying, on that player's `FD` line. A log without positions, an
unreadable log or a half-written last line is skipped without failing the export.

- `out/combatlogs/<log name>.deaths` is the kept store, one small text file per log: the offset and length read so far,
  then one `ms`, `instance`, `npc`, `x`, `y` row per death (x and y in tenths of yards). A growing log is read on from
  its offset at the next export, an unchanged one costs a stat, and the store stays when the game deletes the log. The
  length and the time come from the file itself, not from the folder listing, which lags while the game holds the log
  open. Only a log never read, or one the last read left unfinished that has gone quiet for 120 s, starts an export on
  its own; the app's watcher sets its next check to the moment that window ends (`SCARLET_LOG_SETTLE_SECS` changes the
  120 s). Otherwise the kills and fights a log's new lines belong to reach the app with the addon's next save, which
  starts one. Every export also keeps `out/combatlogs/<log name>.zst`, a zstd copy (level 3, about 11 times smaller, written at
  about 650 MB/s) of each log that has settled, in `Logs` or in a folder inside it. The frame header holds the log's length: a
  copy is complete when that length is the `.txt`'s, and a log that grew gets its copy written again. A log whose `.txt` is
  gone is read from its copy once. Both stores name the parser revision (`PARSER_REV` in `combatlog.rs`) that wrote them, 0 when
  they name none. A store of another revision is read again from byte 0 when its log or its copy still exists, and replaces
  the old one; a store with no log and no copy left stays as it is.
- `out/combatlogs/<log name>.fights` is the fight store of the same log, with its own offset: the builder's state at the
  last read, resume marks every second of log time, and the fights finished so far. The last fight of a growing log is
  held back until the log has been quiet for 120 s, and a read in steps stores the bytes of one read of the whole log.
- For each character, every `K` inside an instance (the last `Z` instance type is not `none`) that has no `KP` of its own
  gets `KP <npc> <instance> <x> <y> ""`, one millisecond after the `K`. Inside an instance the client hides creatures, so
  the addon writes the kill as `K ? ?`: such a kill takes the nearest death in that instance within 5 s (the earlier
  one on a tie), and the `KP` carries the npc id the combat log gives that death. A `K` that names its creature needs a
  death of that creature within 5 s. Each death is used once, so two creatures dying in the same second each get
  their own place. Recordings made before 2026-12-02 have no `N` line for a creature killed inside an instance. The
  creature's name comes from the client's creature cache (`Cache/WDB/<locale>/creaturecache.wdb`, kept as
  `out/wdb-creatures.json`), the same fallback every recap and table uses, and each kill place carries it. These lines live in
  `out/<Name-Surname>/payloads/kp-<header>.scl`, one derived file per payload header, rebuilt whole from the `K` events and
  the store and rewritten only when its bytes change. Archived payloads are never rewritten. Every reader takes the file
  like any other payload, so past sessions, the Dungeons view, tables and uploads need nothing extra.

### Fights from the combat log

A log is read in segments, one per `COMBAT_LOG_VERSION` line (lines before the first are not read). A segment counts only when that line says
version 22 and `ADVANCED_LOG_ENABLED,1`. Its logger, the character that recorded it, is the first player the segment's own
lines show with the mine flag (`Name-Surname-<suffix>` with the suffix cut), so a relog in one file gives each segment its own
character, and a fight never crosses a segment. A fight ends at its last event, a hostile creature's death within 1 s after
a trash fight's end still belongs to it, and a trash fight or an encounter is cut at 30 minutes. Its
fights go into that character's sessions by `S` and `ES` time, as `FT FP FZ FS FE FI FD FA` lines in
`out/<Name-Surname>/payloads/fl-<header>.scl`: one derived file per payload header, rebuilt whole from the fights and
rewritten only when its bytes change. Archived payloads are never rewritten, and a log whose logger matches no
character in `out` writes nothing. The lines cover every fight and every player in it: gear, talents, stats, damage and
healing by spell, deaths, interrupts and dispels, and aura uptime (`docs/FORMAT.md` in the addon repository has the
fields). `FP` carries `logger` 1 on the logging character's own line and takes `classFile` from the session's `DP` and
`DX` lines. A player's name is the first one other than `Unknown` that the player's own events give, and its level the
first one in the fight. Damage from the environment (falling, lava) is a hit of the `FD` line with its type where the spell id goes, and
makes no `FS` row; a spell that only missed has an empty amount. Fights are numbered from 1 in each session. The
`combatlog` part group carries these codes to scarletweb.io.

An export that reads two real logs of 48 MB together, for the creature deaths and the fights, takes about 0.2 s (0.05 s with
no logs), and an export with nothing new about 0.025 s: the check reads the first 512 bytes of each store, and the fight list and the
derived files are neither parsed nor recompressed when nothing changed.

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
