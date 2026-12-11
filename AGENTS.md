# Scarlet app

The `scarlet` command (`companion/`) and the Windows desktop app (`app/`, Tauri) for the
[Scarlet addon](https://github.com/Medalink/scarlet). [README.md](README.md) has the build and the checks,
[docs/RELEASING.md](docs/RELEASING.md) the releases. The line format is the addon's
[docs/FORMAT.md](https://github.com/Medalink/scarlet/blob/main/docs/FORMAT.md): change it before changing this repo.

## Rules

- No unit or feature tests. Verify with `cargo fmt --check`, clippy with `-D warnings`, and the real thing:
  `node e2e/run.mjs` drives the real `scarlet` command and, on Windows, the real app.
- `app/` does not compile on Linux (Win32 calls). Its clippy, its build and the app lane of the e2e run only on
  Windows. A ship from medaware checks `app/` formatting and runs the command's lane, printing `skip app`. Before
  shipping a change under `app/`, run clippy there and `node e2e/run.mjs --fast` on Windows, and the checks of the
  view you changed with `--match`.
- `ship` runs `node e2e/run.mjs --fast`: the checks without `slow: true`, 22 s. The whole run is the nightly `whole`
  ring on medaviper, which also fails when the fast set took over 30 s together. Give a new check `slow: true` when it
  takes over a second, starts an app of its own, or reads what a slow check wrote (README, Checks before a ship).
- A program with a window under test starts on a Windows desktop of its own through `e2e/hidden-desktop.ps1`
  (CreateDesktop and a job object). `e2e/run.mjs` exits 3 when it finds an app window on the desktop in use.
- Run the command and the app only against an invented World of Warcraft folder in a temp or scratch folder, as
  `e2e/run.mjs` does. Never point them at the owner's game folder or data folder.
- A new line code ships in this order: FORMAT.md in Medalink/scarlet first, then its row in scarlet-web's
  `docs/groups.tsv` at once, then the `scarlet-part` revision in `companion/Cargo.toml` here. scarlet-web's
  `part-groups` gate reads FORMAT.md on GitHub main and fails both ways, so the row never ships first. Production can
  lag main, so the upload keeps going when the website answers `unknown_group` (`e68e783`); keep it that way.
- Game art, icons, maps and names come from the game's own files and tables, never from stand-in art or classic-era
  names written from memory: Forever renames some spells and lacks others. `tools/map-labels.mjs` and
  `tools/openmap-maps.mjs` read the client's exported tables. This repo is public: never commit Blizzard's art. The
  Survey sheets in `app/maps-dark/` are drawn by `tools/terrain/sheets.mjs` from the terrain's heights (the two indoor
  cities from their building model's floor plan, and the dungeon and raid plans in `app/maps-dark/instances/` from the
  reviewed table `tools/terrain/instances.mjs` by `tools/terrain/plans.mjs`: floor plans, and Survey-style ground sheets
  for the instances that stand on outdoor ground) with our own marks; regenerate them as
  `app/maps-dark/README.md` says and add no other art.
- Never put a real player name in the repo, a doc, a screenshot or a commit message; examples use `Name-Surname`.
- Never name the owner's local game-file tooling, its folders or its paths in a file, a comment or a commit message. Do
  not name other companies' addons, apps, websites or data services, except the game and its maker (World of Warcraft,
  Blizzard), the addons whose saved data the import reads (`companion/src/import.rs`) or Scarlet records from
  (`docs/ADDONS.md` in the addon repo), OpenMap, and the sites it publishes to (CurseForge, Wago, GitHub).
- Change only the surface the report or design names. A piece several views share changes for all of them: list its
  users, make the change opt-in for the view named, and check one other user in the running app before shipping.
- Land every change with `ship`. Open no pull request and run no push to main by hand.
