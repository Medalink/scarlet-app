// The checks to run before a ship: the real `scarlet` command and, on Windows, the real app on a desktop of its own.
//   node e2e/run.mjs [--fast] [--fast-budget <seconds>] [--only cli|app] [--match <pattern of a check's name>] [--no-build] [--exe <scarlet-app.exe>] [--cli <scarlet>] [--keep <dir>]
// A check with `needs` runs on Windows only. Off Windows it is skipped and counted in the `skip` line.
// --fast is what a ship runs: every check without `slow: true`. The whole run is the flow's nightly `whole` ring, with
// --fast-budget 30: it fails when the checks a ship runs took longer than that together, and names the slowest.
// Exit 0 when every check passes, 1 when one fails, 2 on a usage error, 3 when a window of the app was found on the
// desktop in use.
import { spawn, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import { isDeepStrictEqual } from "node:util";
import os from "node:os";
import path from "node:path";
import { parseArgs } from "node:util";
import { AROUND } from "../app/ui/around.js";
import { js, launch } from "./cdp.mjs";
import { impactChecks } from "./impact-checks.mjs";
import { gearChecks } from "./gear-checks.mjs";
import { levelingChecks } from "./leveling-checks.mjs";
import { FEATURES, featuresOf, inventedDetail } from "./map-detail-fixture.mjs";
import zlib from "node:zlib";
import { AHEAD, ALT, BLANK, CACHED, CHARACTERS, CLOCK, ELWYNN, ESCAPE, FAULTS, FISHING, GRIND, GUILD, JOINED, LATER, RENAME, RESET, WESTFALL, cached, collapsed, dropped, faulted, fullBuild, german, relabeled, sales, gatherer, writeGatherer, INTEL, writeIntel, writeStraddler, straddler, hoarder, writeHoarder, HOARD_ITEMS, pricer, writePricer, upgraded, lineCount, savedVariables, savedVariablesPath, trades, writeBlank, writeClock, writeEscape, writeCached, writeFaulted, writeFullBuild, writeGrind, writeBand, writeJoined, writeRenamed, writeReset, writeSales, writeSplit, SPLIT, writeTrades, writeWow, FOLDER_MAP, IRONFORGE, SHEETS, sheetSpan, writeSheets, INSTANCED, writeInstanced, DELVE, DEADMINES, writeDungeons, GNOMEREGAN, PLANS, PLAN_SPOTS, writePlans, levelsOf, MASKS, MASK_HALL, MASK_PLANS, MASK_SPOTS, writeMasks, writeMaskHall, COMBAT, COMBAT_CACHE, COMBAT_KILLS, COMBAT_LOGS, COMBAT_PLAYER, COMBAT_SPOTS, writeCombat, writeCombatLog, FIGHTS, FIGHTS_LOGS, FIGHTS_SPOT, FIGHTS_TIMES, RULES_FIGHTS, RULES_LOG, rulesLog, writeRulesLog, writeFights, writeFightLogs, LEDGER, LEDGER_KILLS, writeLedger, idler, coinLedger, writeCoin, COIN, COIN_DAYS, SHOTS, shotsSpan, writeShots, DIGEST, writeDigest, SHARE, CLEARED, writeShare, JOURNEY, NO_PATH, writeJourney, LONG, writeLong } from "./scenario.mjs";
import { ROUTE, writeRoute } from "./scenario.mjs";

const REPO = path.resolve(import.meta.dirname, "..");
const debugDir = (crate) => path.join(path.resolve(process.env.CARGO_TARGET_DIR || path.join(REPO, crate, "target")), "debug");
const WINDOWS = process.platform === "win32";
const USAGE = "usage: node e2e/run.mjs [--fast] [--fast-budget <seconds>] [--only cli|app] [--match <pattern>] [--no-build] [--exe <scarlet-app.exe>] [--cli <scarlet>] [--keep <dir>]";
const TESTA = CHARACTERS[0].name;
const PROBE = CHARACTERS[1].name;
const SHOWN = { testa: TESTA.replace("-", " "), probe: PROBE.replace("-", " "), grind: GRIND.name.replace("-", " "), alt: ALT.name.replace("-", " ") };
const OTHER_GRIND = new RegExp(SHOWN.alt);
const OTHER_CHARACTER = new RegExp(`${SHOWN.probe}|Kobold Vermin`);
function ledgerSite(ctx) {
  const s = ctx.site.ledger;
  if (!ctx.ledgerExported) {
    fs.mkdirSync(s.home, { recursive: true });
    writeLedger(s.wow);
    expectEqual("exporting the ledger fixture", exportSite(ctx, s).code, 0);
    ctx.ledgerExported = true;
  }
  return s;
}

const OTHER_CHARACTER_ONLY = new Set(["character", "sessions", "log", "ledger", "map", "loot", "storage"]);

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const WEEKDAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const shortDay = (ms) => {
  const d = new Date(ms);
  return `${MONTHS[d.getMonth()]} ${d.getDate()}${d.getFullYear() === new Date().getFullYear() ? "" : ` ${d.getFullYear()}`}`;
};
const exactStamp = (ms) => {
  const d = new Date(ms);
  const two = (n) => String(n).padStart(2, "0");
  return `${WEEKDAYS[d.getDay()]} ${MONTHS[d.getMonth()]} ${d.getDate()} ${d.getFullYear()} ${d.getHours() % 12 || 12}:${two(d.getMinutes())}:${two(d.getSeconds())} ${d.getHours() < 12 ? "AM" : "PM"}`;
};
const startOfDay = (ms) => {
  const d = new Date(ms);
  return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
};
const daysAgo = (ms) => Math.round((startOfDay(Date.now()) - startOfDay(ms)) / 86400000);
const MOMENT = String.raw`(?:just now|\d+ (?:seconds?|minutes?|hours?|days?) ago|yesterday|in \d+ (?:seconds?|minutes?|hours?|days?)|[A-Z][a-z]{2} \d{1,2}(?: \d{4})?)`;
const OLD_DATE_SHAPE = /\d{4}-\d\d-\d\d|\b\d{1,2}:\d\d(?::\d\d)?(?![:\d])(?! ?[AP]M)/;
const escapeRegExp = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const TILES = `[...document.querySelectorAll("#body .sc-tile")].map((t) => [t.querySelector(".sc-label")?.textContent ?? "", t.querySelector(".sc-num")?.dataset.count ?? "", t.querySelector(".sc-num")?.textContent ?? ""])`;
const BODY = `document.querySelector("#body").innerText.replace(/\\s+/g, " ")`;

const ACCOUNT_ROW = /(?=.*Account \d+ of \d+)(?!.*Account holds)/.source;
const FEATS_LOCAL = new RegExp(String.raw`^${ACCOUNT_ROW}(?=.*Testa Fixture [1-9]\d* of \d+)(?=.*Closest to the next tier)(?=.*Every feat Testa can hold)(?=.*\d+ more feats are counted on the website Website settings)`);
const FEATS_LOCAL_ALL = new RegExp(String.raw`^${ACCOUNT_ROW}(?=.*Probe Lane [1-9]\d* of \d+)(?=.*Testa Fixture [1-9]\d* of \d+)(?=.*\d+ more feats are counted on the website)`);

const VIEWS = [
  {
    key: "character",
    shows: /^(?=.*Testa Fixture Level 6 Human Warrior Alliance in Westfall)(?=.*Whole life Quests completed 1,234 .* Titles known 3 .* Zone maps explored 3 .* Instance locks Blackfathom Deeps normal 1\/4 .* Lord Kazzak World boss)(?!.*Gnomeregan)/,
    never: /No characters recorded yet/,
  },
  { key: "characters", shows: /^(?=.*Last session)(?=.*Testa Fixture)(?=.*Probe Lane)/, never: /No characters recorded yet/ },
  { key: "feats", shows: FEATS_LOCAL, never: /No feats counted|Could not|refused|Copper|Silver|Legend\b|Poor/ },
  { key: "plan", shows: /^(?=.*Fastest XP)(?=.*Level 6\.)(?=.*No place has 10 minutes of recorded play)/, never: /Select a character|Could not|undefined|NaN/ },
  { key: "stats", shows: /^(?=.*Experience 1,605)(?=.*Kills 2)(?=.*Travel and time)(?=.*Experience over time)(?=.*Top spells cast Heroic Strike 1)(?=.*Moving and standing)(?=.*Time by zone)/, never: /No recorded time yet/ },
  { key: "activity", shows: /Busiest hour: (Mon|Tue|Wed|Thu|Fri|Sat|Sun) \d{1,2}:00 (AM|PM)/, never: /No play time recorded yet|events in an hour/ },
  { key: "log", shows: /Harvest Reaper \(115\): level 12/, never: /No events|Nothing recorded/ },
  { key: "ledger", shows: /^(?=.*Goals New goal No goals yet\.)(?=.*Query Every epic looted)(?=.*Results Pin as goal Rows)(?=.*Linen Cloth)/, never: /Nothing matches|undefined|NaN/ },
  { key: "sessions", shows: /^(?=.*2m in Westfall)(?=.*Level 5 to 6 in Elwynn Forest)(?=.*2m 10s)(?=.*2 kills · 1 quest)/, never: /No sessions yet\./ },
  { key: "map", shows: /Elwynn Forest 2m 9s Westfall 2m 4s Paths Flights and teleports Deaths Creatures met/, never: /No paths recorded yet/ },
  { key: "loot", shows: /^(?=.*Drop rates .* Stonetusk Boar 1 corpse Chunk of Boar Meat 1 of 1 Linen Cloth 1 of 1)(?=.*Items received Common 3 Uncommon 1 Rare 1 Received Rolls won Testa Fixture Solo 3 1 Group members \(1\) 1 player 2)/, never: /No creature loot with an item list|No loot recorded yet/ },
  { key: "dungeons", shows: /No dungeon runs recorded yet/, never: /could not be drawn|undefined|NaN/ },
  { key: "digest", shows: /'s week of [A-Z][a-z]{2} \d{1,2}/, never: /could not be drawn|undefined|NaN/ },
  { key: "professions", shows: /No gathering or crafting recorded yet\./, never: /could not be drawn|undefined|NaN|Could not/ },
  { key: "character", hash: "character/class", shows: /Spells cast most Heroic Strike 1/, never: /Select a character|Loading the class section/ },
  { key: "character", hash: "character/talents", shows: /Points spent 3 \/ 4 .* Unspent 1 0 class · 1 spec Arms 3 Fury 0 Arms · 3 points I 2\/3 D 2\/2 .* Fury · 0 points .* Order points were taken Level 6 3 points already spent in 2 talents when Scarlet first read group 1 .* Improved Heroic Strike Picked · point 4 · Arms .* 1→2\/3/, never: /No talent lines recorded|Select a character/ },
  { key: "legacy", shows: /^(?=.*Earned 2 \/ 65)(?=.*Spent 0 To spend 2 Next rank 1 Can afford)(?!.*Next ranks)(?!.*Ranks bought)(?=.*Professions · 0 points .* Adventure · 0 points .* Progression · 0 points)(?=.*Progression G Gourmand 1 \/ 3 33% Next rank costs 1 · Can afford Increases the duration of beneficial effects from eating food by 33\/67\/100%\.)(?!.*Rank 2 Increases)(?=.*Well Fed duration)(?=.*Rank 0 15\.0 min measured in 1 buffs)(?=.*Rank 1 20\.0 min measured in 1 buffs · \+33% against rank 0 · tooltip 33%)/, never: /No Legacy lines recorded|Select a character/ },
  { key: "impact", shows: /Upgrades Timeline .* Level 6 .* Gourmand: rank 0 to 1 of 3/, never: /No gear, enchant, talent or Legacy changes|Select a character/ },
  {
    key: "items",
    shows: new RegExp(String.raw`^(?=.*Linen Cloth 3 looted Testa Fixture 3 Warband bank \(E2EONE\) 20 Warband bank \(E2ETWO\) 5 28 42s 1s ?50c each Wool Cloth Guild bank 7 7 –)(?=.*Recipes Makes Needs Known by 1× Bolt of Linen Cloth 2× Linen Cloth Testa Fixture)(?=.*Probe Lane 1 item Bags .* · Not read: bank, mailbox, auctions)(?=.*Warband and guild banks Warband bank \(E2EONE\) 12g ?34s 20 items · 1 kind · Last read ${MOMENT} by Testa Fixture Warband bank \(E2ETWO\) 5g 5 items · 1 kind · Last read .* by Probe Lane Guild bank 98g ?76s 7 items · 1 kind · Last read .* by Probe Lane)(?!.*1s ?25c)`),
    never: /No bags or bank recorded yet|No items match|Guild bank \(|account unknown/,
  },
  { key: "treasury", shows: /Net worth 13g7s Testa Fixture, \d{4}-\d\d-\d\d Carried gold 38s43c \d+ days charted Items carried 4s50c 2 kinds held Warband bank 12g64s Gold and items/, never: /NaN|undefined|Select a character/ },
  {
    key: "storage",
    shows: /^(?=.*Scarlet data folder .* Game folder .* Recordings .* Recordings .* SavedVariables .* 2 files .* Export now)(?=.*Lines from other addons .* GatherMate2 1 .* GatherMate2 Testa Fixture \(2447\) map 1429 at 43\.9, 67\.0)/,
    never: /Compress combat logs|No lines from other addons/,
  },
  {
    key: "race",
    shows: /^(?=.*Testa Fixture · 6)(?=.*Probe Lane · 3)(?=.*Level)(?=.*Gold)(?=.*Experience by source)/,
    never: /No characters recorded yet|No levels recorded yet|could not be drawn|undefined|NaN/,
  },
  { key: "settings", shows: /WoW folders .* E2EONE .* E2ETWO/, never: /No game accounts yet/ },
];

const OLD_ADDRESSES = [
  ["overview", "character"],
  ["classpage", "character/class"],
  ["talents", "character/talents"],
  ["charts", "stats"],
  ["timeline", "log"],
  ["heatmap", "activity"],
  ["compress", "storage"],
  ["addons", "storage"],
  ["data", "storage"],
  ["world", "map"],
  ["roster", "characters"],
  ["economy", "treasury"],
  ["history", "ledger"],
  ["settings/data", "storage"],
];

const NAV_SECTION = {
  sessions: "sessions",
  digest: "sessions",
  activity: "sessions",
  plan: "sessions",
  character: "character",
  legacy: "character",
  impact: "character",
  feats: "character",
  stats: "character",
  map: "world",
  dungeons: "world",
  characters: "roster",
  race: "roster",
  treasury: "economy",
  items: "economy",
  loot: "economy",
  professions: "economy",
  ledger: "history",
  log: "history",
  settings: "settings",
  storage: "settings",
};

const TAB_ROUTES = [
  "sessions", "digest", "activity", "plan",
  "character", "character/leveling", "character/class", "character/talents", "legacy", "impact", "feats", "stats",
  "map", "dungeons", "characters", "race", "treasury", "items", "loot", "professions",
  "ledger", "log", "settings", "storage", "settings/map", "settings/addon", "settings/website", "settings/updates",
];

const tabFor = (hash) =>
  TAB_ROUTES.filter((r) => hash === r || hash.startsWith(r + "/")).sort((a, b) => b.length - a.length)[0];

const mismatch = (what, want, saw) => new Error(`${what}\n  expected ${want}\n  saw      ${saw}`);
const excerpt = (text) => JSON.stringify(String(text).slice(0, 300));

function expectEqual(what, saw, want) {
  if (JSON.stringify(saw) !== JSON.stringify(want)) throw mismatch(what, JSON.stringify(want), JSON.stringify(saw));
}

function expectMatch(what, text, pattern) {
  if (!pattern.test(text)) throw mismatch(what, String(pattern), excerpt(text));
}

function expectNoMatch(what, text, pattern) {
  if (pattern.test(text)) throw mismatch(what, `nothing matching ${pattern}`, excerpt(text));
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const scarlet = (ctx, ...args) => {
  const { SCARLET_HOME, SCARLET_OUT, SCARLET_SETTINGS, ...env } = process.env;
  const run = spawnSync(ctx.cli, args, { encoding: "utf8", env, timeout: 60_000, windowsHide: true });
  return { code: run.status, out: run.stdout ?? "", err: run.stderr ?? "" };
};

const exportSite = (ctx, site, settings = path.join(site.home, "no-settings.json")) => scarlet(ctx, "export", "--wow", site.wow, "--out", site.out, "--settings", settings);

const exportSiteSettling = (ctx, site, seconds) => {
  const { SCARLET_HOME, SCARLET_OUT, SCARLET_SETTINGS, ...env } = process.env;
  const run = spawnSync(ctx.cli, ["export", "--wow", site.wow, "--out", site.out, "--settings", path.join(site.home, "no-settings.json")], { encoding: "utf8", env: { ...env, SCARLET_LOG_SETTLE_SECS: String(seconds) }, timeout: 60_000, windowsHide: true });
  return { code: run.status, out: run.stdout ?? "", err: run.stderr ?? "" };
};

const uploadSettings = (site, enabled) => {
  const file = path.join(site.home, enabled ? "uploading-on.json" : "uploading-off.json");
  fs.mkdirSync(site.home, { recursive: true });
  fs.writeFileSync(file, JSON.stringify({ upload: { enabled, server: "http://127.0.0.1:9" } }));
  return file;
};

const ageFile = (file, days) => {
  const when = new Date(Date.now() - days * 86_400_000);
  fs.utimesSync(file, when, when);
};

const site = (root, textExports = true) => {
  const made = { wow: path.join(root, "wow"), out: path.join(root, "out"), home: path.join(root, "home") };
  if (textExports) {
    fs.mkdirSync(made.out, { recursive: true });
    fs.writeFileSync(path.join(made.out, "text-exports"), "on");
  }
  return made;
};

const listenWebsite = () =>
  new Promise((resolve) => {
    const seen = [];
    const icons = [];
    const maps = { log: [], answer: () => null };
    const server = http.createServer((request, answer) => {
      if (request.url.startsWith("/map-tiles/")) {
        maps.log.push(request.url);
        const reply = maps.answer(request.url);
        if (!reply) {
          answer.statusCode = 404;
          return answer.end();
        }
        answer.statusCode = reply.status ?? 200;
        answer.setHeader("content-length", reply.body.length);
        if (reply.cut === undefined) return answer.end(reply.body);
        answer.write(reply.body.subarray(0, reply.cut));
        return setTimeout(() => answer.socket.destroy(), 30);
      }
      (request.method === "GET" && /^\/spell-icons\/\d+\.png$/.test(request.url) ? icons : seen).push(`${request.method} ${request.url}`);
      answer.statusCode = 404;
      answer.end();
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, seen, icons, maps, url: `http://127.0.0.1:${server.address().port}` }));
  });

const forgetIdentity = (ctx, s, credential) =>
  new Promise((done) => {
    const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", path.join(s.home, "settings.json")], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
    child.on("close", done);
  });

const SPKI_ED25519 = Buffer.from("302a300506032b6570032100", "hex");

const DAY_MS = 86_400_000;
const utcDay = (ms) => new Date(ms).toISOString().slice(0, 10);
const dayShift = (day, back) => {
  const [y, m, d] = day.split("-").map(Number);
  const from = new Date(y, m - 1, d - back);
  return `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
};

const evenIdsRoseOddIdsFellPrice = (item, now, ago) => Math.max(1, Math.round(now * (item % 2 === 0 ? 1 - 0.04 * ago : 1 + 0.04 * ago)));

const listenUploads = ({ market = null, intel = null, armory = null, levelling = null, itemIcons = null, scannedAt = null, credit = "https://fixture-ledger.example", firstDaysAgo = 20, recordedDaysAgo = 20 } = {}) =>
  new Promise((resolve) => {
    const parts = [];
    const stored = [];
    const storedTexts = new Set();
    const priceCalls = [];
    const iconCalls = [];
    const calls = [];
    const account = { linked: true, held: new Set() };
    const keys = new Map();
    const bodyOf = (request) =>
      new Promise((done) => {
        const pieces = [];
        request.on("data", (piece) => pieces.push(piece));
        request.on("end", () => done(Buffer.concat(pieces)));
      });
    const storedStream = () =>
      Buffer.concat(
        stored.map((part) => {
          const body = zlib.zstdCompressSync(part);
          const head = Buffer.alloc(4);
          head.writeUInt32LE(body.length);
          return Buffer.concat([head, body]);
        }),
      );
    const signedOk = (request, body, url) => {
      const key = keys.get(request.headers["scarlet-install"]);
      if (!key || request.headers["scarlet-site"] !== request.headers.host.toLowerCase()) return false;
      const message = [request.method, url.pathname, request.headers["scarlet-time"], crypto.createHash("sha256").update(body).digest("hex"), request.headers["scarlet-site"]].join("\n");
      try {
        return crypto.verify(null, Buffer.from(message), crypto.createPublicKey({ key: Buffer.concat([SPKI_ED25519, key]), format: "der", type: "spki" }), Buffer.from(request.headers["scarlet-signature"] ?? "", "base64"));
      } catch {
        return false;
      }
    };
    const server = http.createServer(async (request, answer) => {
      const body = await bodyOf(request);
      const reply = (json, status = 200) => {
        answer.statusCode = status;
        answer.setHeader("content-type", "application/json");
        answer.end(JSON.stringify(json));
      };
      const url = new URL(request.url, "http://stand-in");
      const route = url.pathname.replace("/api/v1", "");
      calls.push({ method: request.method, route });
      if (route === "/installs") {
        keys.set("e2e-install", Buffer.from(JSON.parse(body.toString()).public_key ?? "", "base64"));
        return reply({ install: { id: "e2e-install" } });
      }
      if (route === "/installs/me") return reply({ linked: account.linked, relink: account.relink === true, characters: 1 });
      if (request.method === "DELETE" && route === "/installs/me/link") {
        const was = account.linked;
        account.linked = false;
        return reply({ unlinked: was });
      }
      if (request.method === "DELETE" && route.startsWith("/upload/characters/")) {
        account.held.delete(decodeURIComponent(route.slice("/upload/characters/".length)));
        return reply({ removed: true, parts_removed: 4, rows_removed: 2 });
      }
      if (market && route.startsWith("/installs/me/item-values")) {
        const signed = signedOk(request, body, url);
        priceCalls.push({ route, query: url.search, signed });
        if (!signed) return reply({ error: { code: "bad_signature", message: "The signature does not match." } }, 401);
        if (route === "/installs/me/item-values") {
          const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(Number);
          if (ids.length > 500) return reply({ error: { code: "too_many_ids", message: "At most 500 ids." } }, 422);
          return reply({ scanned_at: scannedAt, credit: { name: "Fixture Ledger", url: credit }, values: ids.filter((id) => market.has(id)).map((id) => ({ item_id: id, ...market.get(id) })) });
        }
        if (route === "/installs/me/item-values/days") {
          const ids = (url.searchParams.get("ids") ?? "").split(",").filter(Boolean).map(Number);
          const from = url.searchParams.get("from") ?? "";
          if (!ids.length || ids.length > 200 || !/^\d{4}-\d{2}-\d{2}$/.test(from)) return reply({ error: { code: "invalid_request", message: "One to 200 ids and a from date." } }, 422);
          const start = from > utcDay(Date.now() - recordedDaysAgo * DAY_MS) ? from : utcDay(Date.now() - recordedDaysAgo * DAY_MS);
          const items = ids.flatMap((item) => {
            const known = market.get(item);
            if (known?.copper == null) return [];
            const vendor = known.from === "vendor";
            const first = vendor ? null : utcDay(Date.now() - firstDaysAgo * DAY_MS);
            const list = [];
            for (let ago = Math.round((Date.parse(utcDay(Date.now())) - Date.parse(start)) / DAY_MS); ago >= 1; ago--) {
              const day = utcDay(Date.now() - ago * DAY_MS);
              if (first && day < first) continue;
              list.push([day, vendor ? known.copper : evenIdsRoseOddIdsFellPrice(item, known.copper, ago)]);
            }
            return list.length ? [{ item_id: item, first, days: list }] : [];
          });
          return reply({ from: start, to: utcDay(Date.now() - DAY_MS), recorded_from: utcDay(Date.now() - recordedDaysAgo * DAY_MS), items });
        }
        const days = /^\/installs\/me\/item-values\/(\d+)\/days$/.exec(route);
        if (days) {
          const item = Number(days[1]);
          const now = market.get(item)?.copper;
          const day = (n) => new Date(Date.now() - (29 - n) * 86_400_000).toISOString().slice(0, 10);
          return reply({ item_id: item, days: now == null ? [] : Array.from({ length: 30 }, (_, n) => ({ day: day(n), copper: Math.round(now * (0.8 + 0.4 * Math.abs(Math.sin(n / 4)))) })) });
        }
      }
      if (intel && (route === "/installs/me/market" || route === "/installs/me/world")) {
        const signed = signedOk(request, body, url);
        const tag = request.headers["if-none-match"] ?? null;
        intel.calls.push({ route, query: url.search, signed, tag });
        if (!signed) return reply({ error: { code: "bad_signature", message: "The signature does not match." } }, 401);
        const answerWith = route === "/installs/me/market" ? intel.market : intel.world;
        if (!answerWith) return reply({ error: { code: "not_found", message: "No such route." } }, 404);
        if (route === "/installs/me/market") {
          answer.setHeader("etag", intel.etag);
          if (tag === intel.etag) {
            answer.statusCode = 304;
            return answer.end();
          }
        }
        return reply(answerWith);
      }
      if (levelling && route.startsWith("/installs/me/levelling/")) {
        const signed = signedOk(request, body, url);
        const character = decodeURIComponent(route.slice("/installs/me/levelling/".length));
        levelling.calls.push({ character, signed });
        if (levelling.delay) await new Promise((later) => setTimeout(later, levelling.delay));
        if (!signed) return reply({ error: { code: "bad_signature", message: "The signature does not match." } }, 401);
        if (levelling.refuse) return reply({ error: { code: "unavailable", message: "Down for now." } }, levelling.refuse);
        return reply(levelling.answers.get(character) ?? { character: null });
      }
      if (armory && route === "/installs/me/armory") {
        const signed = signedOk(request, body, url);
        const tag = request.headers["if-none-match"] ?? null;
        armory.calls.push({ signed, tag });
        if (!signed) return reply({ error: { code: "bad_signature", message: "The signature does not match." } }, 401);
        if (!armory.answer) return reply({ error: { code: "not_found", message: "No such route." } }, 404);
        answer.setHeader("etag", armory.etag);
        if (tag === armory.etag) {
          answer.statusCode = 304;
          return answer.end();
        }
        return reply(armory.answer);
      }
      if (armory && url.pathname.startsWith("/game-art/renders/")) {
        armory.renderCalls.push(url.pathname);
        const render = armory.files.get(url.pathname.slice("/game-art/renders/".length));
        answer.statusCode = render ? 200 : 404;
        if (render) answer.setHeader("content-type", render.kind);
        return answer.end(render?.bytes);
      }
      if (route === "/upload/sync") {
        const syncBody = JSON.parse(body.toString());
        if (account.linked) account.held.add(syncBody.character);
        else if (account.held.has(syncBody.character)) {
          answer.statusCode = 409;
          answer.setHeader("Content-Type", "application/json");
          return answer.end(JSON.stringify({ error: { code: "name_held", message: "Another install holds this character name.", character: syncBody.character } }));
        }
        return reply({ match: false });
      }
      if (route === "/upload/manifest") return reply({ need: JSON.parse(zlib.zstdDecompressSync(body).toString()).parts.map((part) => part.id) });
      if (route === "/upload/parts") {
        const raw = zlib.zstdDecompressSync(body);
        const here = [];
        for (let at = 0; at < raw.length; at += 4 + raw.readUInt32LE(at)) {
          const part = raw.subarray(at + 4, at + 4 + raw.readUInt32LE(at));
          here.push(part.toString());
          if (!storedTexts.has(here.at(-1))) {
            storedTexts.add(here.at(-1));
            stored.push(part);
          }
        }
        parts.push(...here);
        return reply({ stored: here.map((_, i) => i) });
      }
      const icon = itemIcons && /^\/item-icons\/item\/(\d+)\.png$/.exec(url.pathname);
      if (icon) {
        iconCalls.push(url.pathname);
        const png = itemIcons.get(Number(icon[1]));
        answer.statusCode = png ? 200 : 404;
        answer.setHeader("content-type", "image/png");
        return answer.end(png);
      }
      answer.statusCode = 404;
      return answer.end("{}");
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, parts, storedStream, priceCalls, iconCalls, calls, account, intel, url: `http://127.0.0.1:${server.address().port}` }));
  });

const pngOf = ([red, green, blue], size = 48) => {
  const chunk = (kind, data) => {
    const head = Buffer.alloc(4);
    head.writeUInt32BE(data.length);
    const tail = Buffer.alloc(4);
    tail.writeUInt32BE(zlib.crc32(Buffer.concat([Buffer.from(kind), data])));
    return Buffer.concat([head, Buffer.from(kind), data, tail]);
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.writeUInt8(8, 8);
  header.writeUInt8(2, 9);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [red, green, blue]).flat())]);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk("IHDR", header), chunk("IDAT", zlib.deflateSync(pixels)), chunk("IEND", Buffer.alloc(0))]);
};

const jpgOf = (seed) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.from(`fixture ${seed}`), Buffer.from([0xff, 0xd9])]);

const renderOf = (bytes, ext, kind = ext === "png" ? "image/png" : "image/jpeg") => {
  const name = `${crypto.createHash("sha1").update(bytes).digest("hex")}.${ext}`;
  return { name, path: `/game-art/renders/${name}`, file: { kind, bytes } };
};

const ARMORY_GUILD = { id: 900077, name: "Lantern Hall" };

const ARMORY_LIFETIME = {
  facts: {
    points: 120,
    last_login: "2026-11-30T21:04:11Z",
    profs: [[171, 2, 150, 300], [999, 2, 12, 75]],
    recipes: [1, 2, 3],
    stats: { 900100: 12, 900101: 3000 },
    ach: [[900006, 1700000000], [900007, 1700500000]],
    quests_done: 2,
    rep: [[900072, 5000, 5], [900073, 200, 8]],
    titles: [900001, 900002],
    title: 900001,
    kills: 44,
    mounts: [9],
    pets: [4, 5],
    toys: [12],
    history: {
      lifetime: [
        { key: "kills", total: 3412, scarlet: 120, before_scarlet: 3000, uncounted: 292 },
        { key: "quests", total: 187, scarlet: 187, before_scarlet: 0, uncounted: 0 },
        { key: "deaths", total: 29, scarlet: 0, before_scarlet: 0, uncounted: 29 },
      ],
      milestones: [
        { at: "2026-03-03T12:00:00Z", from: null, label: "Reached level 10" },
        { at: "2026-02-01T12:00:00Z", from: "2026-01-10T12:00:00Z", label: "Explore Ashfall" },
      ],
    },
  },
  names: {
    ach: { 900006: "Level 10", 900007: "Ten Quests" },
    stat: { 900100: "Total kills", 900101: "Coin looted" },
    rep: { 900072: "Lantern Reach", 900073: "Hollow Guard" },
    title: { 900001: "Private", 900002: "Sergeant" },
  },
};

const armoryAnswer = (renders, name = INTEL.character, lifetime = null) => ({
  v: 1,
  revision: "fixture",
  characters: [{ name, id: 6699, level: 14, class: 2, race: 1, faction: "alliance", gender: "female", guild: { id: ARMORY_GUILD.id, rank: 1 }, art: { main: renders[0].path, avatar: renders[1].path }, ...lifetime?.facts, src: { id: "battlenet" } }],
  guilds: [{ id: ARMORY_GUILD.id, name: ARMORY_GUILD.name, faction: "alliance", members: [[name, 14, 2, 1, 1]] }],
  names: lifetime?.names ?? {},
});

const armoryTwin = (renders, tag, lifetime = null) => {
  const twin = { calls: [], renderCalls: [], etag: tag, answer: armoryAnswer(renders, INTEL.character, lifetime), files: new Map() };
  for (const r of renders) twin.files.set(r.name, r.file);
  return twin;
};

const intelAnswers = () => ({
  calls: [],
  etag: '"market-1"',
  market: {
    scanned_at: "2026-11-30T12:00:00Z",
    credit: { name: "Fixture Ledger", url: "https://fixture-ledger.example" },
    items: [[2589, 150, 420, 13, 0], [769, 80, 12, 4, 0]],
    recipes: [[2963, 2996, 1, [[2589, 2]]]],
  },
  world: { days: 7, brackets: [{ bracket: 10, zones: [{ map: WESTFALL, deaths: 12, cells: [[191, 7], [210, 5]], killers: [[115, 9]] }], npcs: [{ npc: 115, n: 9, spell: 5101 }] }] },
});

const listenRenames = () =>
  new Promise((resolve) => {
    const calls = [];
    const parts = [];
    const held = new Map();
    const owner = new Map();
    const bodyOf = (request) =>
      new Promise((done) => {
        const pieces = [];
        request.on("data", (piece) => pieces.push(piece));
        request.on("end", () => done(Buffer.concat(pieces)));
      });
    const server = http.createServer(async (request, answer) => {
      const body = await bodyOf(request);
      const reply = (json) => {
        answer.setHeader("content-type", "application/json");
        answer.end(JSON.stringify(json));
      };
      const route = request.url.replace("/api/v1", "");
      if (route === "/installs") return reply({ install: { id: "e2e-install" } });
      if (route === "/upload/sync") {
        calls.push({ route, character: JSON.parse(body.toString()).character });
        return reply({ match: false });
      }
      if (route === "/upload/manifest") {
        const manifest = JSON.parse(zlib.zstdDecompressSync(body).toString());
        const ids = manifest.parts.map((part) => part.id);
        const before = owner.get(manifest.guid);
        if (manifest.guid && before && before !== manifest.character) {
          held.set(manifest.character, held.get(before) ?? new Set());
          held.delete(before);
        }
        if (manifest.guid) owner.set(manifest.guid, manifest.character);
        const have = held.get(manifest.character) ?? new Set();
        held.set(manifest.character, new Set(ids));
        calls.push({ route, character: manifest.character, guid: manifest.guid ?? null, ids, groups: manifest.groups, renamedFrom: before && before !== manifest.character ? before : null });
        return reply({ need: ids.filter((id) => !have.has(id)) });
      }
      if (route === "/upload/parts") {
        const raw = zlib.zstdDecompressSync(body);
        const here = [];
        for (let at = 0; at < raw.length; at += 4 + raw.readUInt32LE(at)) here.push(raw.subarray(at + 4, at + 4 + raw.readUInt32LE(at)).toString());
        parts.push(...here.map((text) => ({ text, header: text.split("\n")[0].split("\t") })));
        calls.push({ route, count: here.length });
        return reply({ stored: here.map((_, i) => i) });
      }
      calls.push({ route, method: request.method });
      answer.statusCode = 404;
      return answer.end("{}");
    });
    server.listen(0, "127.0.0.1", () => resolve({ server, calls, parts, url: `http://127.0.0.1:${server.address().port}` }));
  });

const uploadCli = (ctx, s) => {
  const settings = path.join(s.home, "settings.json");
  fs.mkdirSync(s.home, { recursive: true });
  const env = { ...process.env, SCARLET_UPLOAD_CRED: `Scarlet e2e ${process.pid} ${path.basename(s.home)}` };
  return {
    settings,
    run: (...args) =>
      new Promise((done) => {
        const child = spawn(ctx.cli, ["upload", ...args, "--out", s.out, "--settings", settings], { env, timeout: 60_000, windowsHide: true });
        const said = { code: null, out: "", err: "" };
        child.stdout.on("data", (piece) => (said.out += piece));
        child.stderr.on("data", (piece) => (said.err += piece));
        child.on("close", (code) => done({ ...said, code }));
      }),
  };
};

const payloadHeaders = (dir) =>
  fs
    .readdirSync(dir)
    .filter((file) => file.endsWith(".scl"))
    .map((file) => zlib.zstdDecompressSync(fs.readFileSync(path.join(dir, file))).toString().split("\n")[0].split("\t")[2]);

const characterFolders = (s) => fs.readdirSync(s.out).filter((name) => fs.existsSync(path.join(s.out, name, "payloads")));

const read = (file) => fs.readFileSync(file, "utf8");

const readScl = (file) => zlib.zstdDecompressSync(fs.readFileSync(file)).toString();

function zipEntries(file) {
  const zip = fs.readFileSync(file);
  let end = zip.length - 22;
  while (end >= 0 && zip.readUInt32LE(end) !== 0x06054b50) end--;
  if (end < 0) throw new Error(`${file} is not a zip file`);
  const entries = new Map();
  let at = zip.readUInt32LE(end + 16);
  for (let i = 0; i < zip.readUInt16LE(end + 10); i++) {
    const method = zip.readUInt16LE(at + 10);
    const size = zip.readUInt32LE(at + 20);
    const nameLength = zip.readUInt16LE(at + 28);
    const extraLength = zip.readUInt16LE(at + 30);
    const commentLength = zip.readUInt16LE(at + 32);
    const local = zip.readUInt32LE(at + 42);
    const name = zip.toString("utf8", at + 46, at + 46 + nameLength);
    const from = local + 30 + zip.readUInt16LE(local + 26) + zip.readUInt16LE(local + 28);
    const packed = zip.subarray(from, from + size);
    entries.set(name, method === 8 ? zlib.inflateRawSync(packed) : packed);
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

const hashOf = (dir) =>
  Object.fromEntries(
    fs
      .readdirSync(dir)
      .sort()
      .map((name) => [name, crypto.createHash("sha256").update(fs.readFileSync(path.join(dir, name))).digest("hex")]),
  );

const stateFile = (site) => path.join(site.out, "state.json");

const readState = (site) => JSON.parse(read(stateFile(site)));

const NEW_MARKS = /#(?:t|qt|restart|since|bad)$/;

const dropNewMarks = (site) => {
  const old = Object.fromEntries(Object.entries(readState(site)).filter(([key]) => !NEW_MARKS.test(key)));
  fs.writeFileSync(stateFile(site), JSON.stringify(old, null, 2) + "\n");
};

const resetPayloads = (site) => ({
  main: hashOf(path.join(site.out, RESET.name, "payloads")),
  addons: hashOf(path.join(site.out, RESET.name, "addons", "payloads")),
});

const storeMarks = (site, account) => {
  const marks = readState(site);
  const key = Object.keys(marks).find((k) => k.endsWith("Scarlet.lua") && k.includes(account));
  return { marks, key };
};

const keptFiles = (site, character) => ({
  payloads: hashOf(path.join(site.out, character, "payloads")),
  addons: fs.existsSync(path.join(site.out, character, "addons", "payloads")) ? hashOf(path.join(site.out, character, "addons", "payloads")) : {},
  text: read(path.join(site.out, character, "scarlet.txt")),
});

const resetSessions = (site) => csvRows(path.join(site.out, RESET.name, "tables/sessions.csv"));

const resetLevel = (site) => JSON.parse(read(path.join(site.out, RESET.name, "overview.json"))).level;

const RESTARTED = /The game's Scarlet store started over on [A-Z][a-z]{2} \d{1,2}(?: \d{4})?; 3 recordings read since\./;
const ADDONS_RESTARTED = /The game's Scarlet addon store started over on [A-Z][a-z]{2} \d{1,2}(?: \d{4})?; 1 recording read since\./;
const UNREADABLE = /1 recording in SavedVariables could not be read\./;

function expectOldFilesKept(what, before, now) {
  for (const [name, hash] of Object.entries(before)) expectEqual(`${what}: ${name} is still there, unchanged`, now[name], hash);
}

function expectRestartAfterClockAhead(ctx, s, { withoutHighestQTime }) {
  writeClock(s.wow, "before", AHEAD);
  const first = exportSite(ctx, s);
  expectEqual("exit code", first.code, 0);
  expectMatch("the first export", first.out, /Ahead-Fixture: 3 chunks, 9 events/);
  const kept = keptFiles(s, AHEAD.name);
  expectEqual("payload files of the first export", Object.keys(kept.payloads), ["1-3.scl"]);
  const { marks, key } = storeMarks(s, AHEAD.account);
  expectEqual("the marks after the first export", [marks[key], marks[`${key}#t`], marks[`${key}#qt`]], [3, 1796332000, 1795907200]);
  if (withoutHighestQTime) {
    delete marks[`${key}#qt`];
    fs.writeFileSync(stateFile(s), JSON.stringify(marks, null, 2) + "\n");
  } else {
    const again = exportSite(ctx, s);
    expectMatch("the second export", again.out, /no new chunks/);
    expectEqual("files after the second export", keptFiles(s, AHEAD.name), kept);
  }

  writeClock(s.wow, "after", AHEAD);
  const restarted = exportSite(ctx, s);
  expectEqual("exit code after the store started over", restarted.code, 0);
  expectMatch("the export of the new store", restarted.out, /Ahead-Fixture: 5 chunks, 15 events/);
  expectMatch("the line for the store", restarted.out, /The game's Scarlet store started over on [A-Z][a-z]{2} \d{1,2}(?: \d{4})?; 5 recordings read since\./);
  const now = keptFiles(s, AHEAD.name);
  expectOldFilesKept("payloads", kept.payloads, now.payloads);
  expectEqual("payload files after the restart", Object.keys(now.payloads).sort(), ["1-3.scl", "1-5.scl"]);
  const after = storeMarks(s, AHEAD.account);
  expectEqual("the marks after the restart", [after.marks[after.key], after.marks[`${after.key}#t`], after.marks[`${after.key}#qt`], after.marks[`${after.key}#since`]], [5, 1795978800, 1795978800, 5]);
  const last = exportSite(ctx, s);
  expectMatch("the export after that", last.out, /no new chunks/);
  expectNoMatch("the export after that", last.out, /started over/);
  expectEqual("files after the export after that", keptFiles(s, AHEAD.name), now);
}

const longHaul = (site) => JSON.parse(read(path.join(site.out, JOINED.name, "feats.json"))).values["long-haul"];

const newestRecapEarned = (site) => JSON.parse(read(path.join(site.out, JOINED.name, "recaps.json")))[0].feats.earned.map((e) => e.key);

const csvRows = (file) => read(file).trim().split(/\r?\n/).length - 1;

const names = (dir) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null);

const registry = (key, value) => spawnSync("reg", ["query", key, ...(value ? ["/v", value] : [])], { encoding: "utf8", windowsHide: true }).stdout ?? "";

const documents = () => {
  const personal = /Personal\s+REG_(?:EXPAND_)?SZ\s+(.+)/.exec(registry(String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Explorer\User Shell Folders`, "Personal"))?.[1].trim();
  return personal ? personal.replace(/%([^%]+)%/g, (whole, name) => process.env[name] ?? whole) : path.join(os.homedir(), "Documents");
};

const footprint = () => {
  const identifier = "app.scarlet.desktop";
  const watched = [
    path.join(process.env.APPDATA ?? "", identifier),
    path.join(process.env.LOCALAPPDATA ?? "", identifier),
    path.join(documents(), "Scarlet"),
    debugDir("app"),
    debugDir("companion"),
  ];
  return {
    entries: Object.fromEntries(watched.map((place) => [place, names(place)])),
    run: registry(String.raw`HKCU\Software\Microsoft\Windows\CurrentVersion\Run`),
  };
};

const selectCharacter = (app, name) =>
  app.evaluate(`(() => {
    const select = document.querySelector("#char");
    if (select.value === ${JSON.stringify(name)}) return;
    select.value = ${JSON.stringify(name)};
    select.dispatchEvent(new Event("change"));
  })()`);

const patternExpression = (pattern) => `new RegExp(${JSON.stringify(pattern.source)}, ${JSON.stringify(pattern.flags)})`;

async function open(app, key, shows, gone = null, hash = key) {
  await app.evaluate(`location.hash = ${JSON.stringify(hash)}`);
  const without = gone ? ` && !${patternExpression(gone)}.test(${BODY})` : "";
  const section = NAV_SECTION[key] ?? key;
  await app.until(
    `document.querySelector("#nav .item.active")?.dataset.key === ${JSON.stringify(section)} && document.querySelector("#viewtabs a[aria-current='page']")?.dataset.tab === ${JSON.stringify(tabFor(hash))} && document.querySelector("#body")?.dataset.ready === "1" && ${patternExpression(shows)}.test(${BODY})${without}`,
    `${hash} shows ${shows}${gone ? ` and no longer ${gone}` : ""}`,
  );
}

const running = (ctx) => {
  if (!ctx.app) throw new Error("the app is not running: the check that starts it failed");
  return ctx.app;
};

const appState = (app) => app.evaluate(`(async () => (await import("/bridge.js")).invoke("app_state"))()`);

const footEvents = (app) => app.evaluate(`Number(document.querySelector("#foot .foot-meta b")?.title.replace(/,/g, "") || NaN)`);

function prepareSite(ctx, s) {
  fs.mkdirSync(s.home, { recursive: true });
  writeWow(s.wow);
  const exported = exportSite(ctx, s);
  expectEqual("exporting the fixture for the app", exported.code, 0);
  fs.writeFileSync(
    path.join(s.home, "settings.json"),
    JSON.stringify({
      wow: s.wow,
      data: s.out,
      watch: false,
      last_view: "overview",
      keep_addon: false,
      open_with_wow: false,
      upload: { enabled: false, server: ctx.website.url },
    }),
  );
}

const booted = (app) => app.until(`document.querySelectorAll("#nav .item").length > 0 && document.querySelector("#pagetitle").textContent !== ""`, "the page booted", 10000);

const WINDOW_STATE = path.join(import.meta.dirname, "window-state.ps1");

async function windowState(app, settle = null) {
  let state;
  for (let tries = 0; tries < 20; tries++) {
    const run = spawnSync("pwsh", ["-NoProfile", "-File", WINDOW_STATE, "-AppPid", String(app.pid)], { encoding: "utf8", windowsHide: true });
    if (run.status !== 0) throw new Error(`window-state.ps1 failed: ${run.stderr || run.stdout}`);
    state = JSON.parse(run.stdout);
    if (!settle || JSON.stringify(state.rect) === JSON.stringify(settle)) break;
    await sleep(100);
  }
  return state;
}

async function startApp(ctx) {
  const carried = path.join(path.dirname(ctx.exe), "detail");
  if (fs.existsSync(carried)) throw new Error(`${carried} exists: the app under test carries detail files, or an interrupted run of the bundled detail check left its folder there. The checks need an app without that folder.`);
  prepareSite(ctx, ctx.site.app);
  ctx.footprint = footprint();
  ctx.app = await launch({ exe: ctx.exe, home: ctx.site.app.home, reducedMotion: true });
  await booted(ctx.app);
}

const ENTRANCE_PAGES = [
  ["characters", "characters", /Last session/],
  ["sessions", null, /\d[smhd] played/],
];


async function grindApp(ctx) {
  if (ctx.grind) return ctx.grind;
  const s = ctx.site.grind;
  fs.mkdirSync(s.home, { recursive: true });
  writeGrind(s.wow, { alt: true });
  expectEqual("exporting the grind fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.grind = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.grind);
  await selectCharacter(ctx.grind, GRIND.name);
  return ctx.grind;
}

async function bandApp(ctx) {
  if (ctx.band) return ctx.band;
  const s = ctx.site.band;
  fs.mkdirSync(s.home, { recursive: true });
  writeBand(s.wow);
  expectEqual("exporting the band fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.band = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.band);
  await ctx.band.viewport(1280, 1100);
  await selectCharacter(ctx.band, "");
  return ctx.band;
}

const bandCards = (app) =>
  app.evaluate(`[...document.querySelectorAll("#body .sc-sessions > .sb")].map((c) => {
    const words = (n) => (n?.textContent ?? "").replace(/\\s+/g, " ").trim();
    return {
      hero: c.classList.contains("hero"),
      zone: words(c.querySelector(".sb-zone")),
      lines: c.querySelectorAll(".sb-route .rt-line polyline").length,
      marks: c.querySelectorAll(".sb-route circle, .sb-route rect").length,
      image: c.querySelector(".sb-route image[data-map]")?.dataset.map ?? null,
      covered: (() => {
        const picture = c.querySelector(".sb-route image[data-map]")?.getBoundingClientRect();
        const band = c.querySelector(".sb-map").getBoundingClientRect();
        return !!picture && picture.left <= band.left + 1 && picture.top <= band.top + 1 && picture.right >= band.right - 1 && picture.bottom >= band.bottom - 1;
      })(),
      when: words(c.querySelector(".sb-when")),
      title: words(c.querySelector(".sb-title")),
      chars: [...c.querySelectorAll(".sb-chars > span")].map(words),
      totals: words(c.querySelector(".sb-totals")),
      mates: [...c.querySelectorAll(".sb-with > span")].map(words),
      more: [...c.querySelectorAll(".sb-with > em")].map(words),
      figure: c.querySelector(".sb-rate b") ? words(c.querySelector(".sb-rate b")) : null,
      unit: c.querySelector(".sb-rate > span") ? words(c.querySelector(".sb-rate > span")) : null,
      bars: c.querySelectorAll(".sb-cols rect").length,
    };
  })`);

const screenPixelsPerSheetPixel = (app) =>
  app.evaluate(`(async () => Promise.all([...document.querySelectorAll("#body .sc-sessions > .sb .sb-route image[data-map]")].map(async (image) => {
    const picture = new Image();
    picture.src = image.getAttribute("href");
    await picture.decode();
    return image.getBoundingClientRect().width / picture.naturalWidth;
  })))()`);

const openBand = async (ctx) => {
  const app = await bandApp(ctx);
  await open(app, "sessions", /an hour/);
  await app.until(`document.querySelectorAll("#body .sc-sessions > .sb").length === 4 && document.querySelectorAll("#body .sb-route image[data-map]").length === 4`, "four band cards and the survey picture on each");
  return app;
};

async function fullApp(ctx) {
  if (ctx.full) return ctx.full;
  const s = ctx.site.full;
  fs.mkdirSync(s.home, { recursive: true });
  writeFullBuild(s.wow, ctx.now);
  expectEqual("exporting the full build fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.full = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.full);
  await selectCharacter(ctx.full, fullBuild(ctx.now).name);
  return ctx.full;
}

async function tradesApp(ctx) {
  if (ctx.trades) return ctx.trades;
  const s = ctx.site.trades;
  fs.mkdirSync(s.home, { recursive: true });
  writeTrades(s.wow, ctx.now);
  expectEqual("exporting the trades fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.trades = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.trades);
  await selectCharacter(ctx.trades, trades(ctx.now).name);
  return ctx.trades;
}

async function salesApp(ctx) {
  if (ctx.sales) return ctx.sales;
  const s = ctx.site.sales;
  fs.mkdirSync(s.home, { recursive: true });
  writeSales(s.wow, ctx.now);
  expectEqual("exporting the sales fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.sales = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.sales);
  await selectCharacter(ctx.sales, sales(ctx.now).name);
  return ctx.sales;
}

async function gathererApp(ctx) {
  if (ctx.gatherer) return ctx.gatherer;
  const s = ctx.site.gatherer;
  fs.mkdirSync(s.home, { recursive: true });
  writeGatherer(s.wow, ctx.now);
  expectEqual("exporting the gatherer fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.gatherer = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.gatherer);
  await selectCharacter(ctx.gatherer, gatherer(ctx.now).name);
  return ctx.gatherer;
}

async function straddleApp(ctx) {
  if (ctx.straddle) return ctx.straddle;
  const s = ctx.site.straddle;
  fs.mkdirSync(s.home, { recursive: true });
  writeStraddler(s.wow, ctx.now);
  expectEqual("exporting the straddle fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.straddle = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.straddle);
  await selectCharacter(ctx.straddle, straddler(ctx.now).name);
  return ctx.straddle;
}

const COIN_NAME = coinLedger(0).name;
const NOT_A_NUMBER = /NaN|undefined|Infinity|\bnull\b/;

const ledgerDay = (ctx, back) => utcDay(Date.parse(`${utcDay(ctx.now)}T12:00:00Z`) - back * DAY_MS);

const treasury = (app, command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);

const panelRows = (app, title, joiner) =>
  app.evaluate(`(() => {
    const panel = [...document.querySelectorAll("#body .panel")].find((p) => p.querySelector("h3")?.textContent === ${JSON.stringify(title)});
    return [...(panel?.querySelectorAll("tbody tr") ?? [])].map((r) => [...r.cells].map((c) => c.textContent.replace(/\\s+/g, ${JSON.stringify(joiner)}).trim()));
  })()`);

async function ledgerApp(ctx) {
  if (ctx.coin) return ctx.coin;
  const s = ctx.site.coin;
  fs.mkdirSync(s.home, { recursive: true });
  writeCoin(s.wow, ctx.now);
  expectEqual("exporting the coin fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.coin = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.coin);
  await selectCharacter(ctx.coin, "");
  return ctx.coin;
}

const isPair = (v) => v !== null && typeof v === "object" && !Array.isArray(v) && Object.keys(v).length === 2 && "chosen" in v && "other" in v;
const chosenOnly = (v) => (isPair(v) ? v.chosen : Array.isArray(v) ? v.map(chosenOnly) : v !== null && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, chosenOnly(x)])) : v);

const professionsPairs = async (app, ctx, tab, period = "all", ch = gatherer(ctx.now).name, basis = "now") =>
  JSON.parse(await app.evaluate(`(async () => JSON.stringify(await (await import("/bridge.js")).invoke("professions_view", { ch: ${js(ch)}, period: ${js(period)}, tab: ${js(tab)}, basis: ${js(basis)} })))()`));

const professionsView = async (app, ctx, tab, period = "all", ch = gatherer(ctx.now).name, basis = "now") => chosenOnly(await professionsPairs(app, ctx, tab, period, ch, basis));

const professionItemPairs = async (app, ctx, tab, item, crafted, period = "all", basis = "now", ch = gatherer(ctx.now).name) =>
  JSON.parse(await app.evaluate(`(async () => JSON.stringify(await (await import("/bridge.js")).invoke("profession_item", { ch: ${js(ch)}, period: ${js(period)}, tab: ${js(tab)}, item: ${item}, crafted: ${crafted}, basis: ${js(basis)} })))()`));

const professionItem = async (app, ctx, tab, item, crafted, period = "all", basis = "now", ch = gatherer(ctx.now).name) => chosenOnly(await professionItemPairs(app, ctx, tab, item, crafted, period, basis, ch));

const partSales = (stream) => {
  const target = path.join(path.resolve(process.env.CARGO_TARGET_DIR || path.join(REPO, "companion", "target")), "part-bin");
  const meta = spawnSync("cargo", ["metadata", "--format-version", "1", "--manifest-path", path.join(REPO, "companion", "Cargo.toml")], { cwd: REPO, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  if (meta.status !== 0) throw new Error(`cargo metadata failed: ${meta.stderr}`);
  const manifest = JSON.parse(meta.stdout).packages.find((p) => p.name === "scarlet-part")?.manifest_path;
  const built = spawnSync("cargo", ["build", "--manifest-path", manifest, "--bin", "scarlet-part"], { cwd: REPO, env: { ...process.env, CARGO_TARGET_DIR: target }, encoding: "utf8", windowsHide: true });
  if (built.status !== 0) throw new Error(`building scarlet-part failed: ${built.stderr}`);
  const ran = spawnSync(path.join(target, "debug", WINDOWS ? "scarlet-part.exe" : "scarlet-part"), ["sales", "--stdin"], { input: stream, encoding: "utf8", maxBuffer: 1 << 28, windowsHide: true });
  if (ran.status !== 0) throw new Error(`scarlet-part sales failed: ${ran.stderr}`);
  return ran.stdout.split("\n").filter(Boolean).map((line) => JSON.parse(line));
};

const coins = (copper) => {
  const gold = Math.floor(copper / 10000);
  const parts = [[gold, "g"], [Math.floor(copper / 100) % 100, "s"], [gold ? 0 : copper % 100, "c"]].filter(([n]) => n > 0);
  return parts.length ? parts.map(([n, unit]) => `${n}${unit}`).join("") : "0c";
};

const allTime = async (app) => {
  await app.evaluate(`[...document.querySelectorAll("#body .seg button")].find((b) => b.textContent === "All time").click()`);
  await app.until(`document.querySelector('#body .seg button[aria-pressed="true"]')?.textContent === "All time" && document.querySelectorAll("#body .pf-table tbody tr").length > 0`, "the all time figures drawn");
};

const openProfessions = async (app, tab) => {
  await open(app, "professions", /All professions/, null, tab === "all" ? "professions" : `professions/${tab}`);
  await allTime(app);
};

const tradesSkills = async (app, pick, ch = "Trades-Fixture") =>
  JSON.parse(await app.evaluate(`(async () => { const skills = (await (await import("/bridge.js")).invoke("goals", { ch: ${js(ch)} })).caps.skills; return JSON.stringify(${pick}); })()`));

const skillGroups = (app) =>
  app.evaluate(`(() => {
    const groups = {};
    let title = "";
    const mod = [...document.querySelectorAll("#body section.mod")].find((m) => m.querySelector("h2")?.textContent === "Skills");
    for (const node of mod.children) {
      if (node.classList.contains("sc-label")) groups[(title = node.textContent)] = [];
      else if (title && node.classList.contains("goal-list")) for (const row of node.children) groups[title].push(row.innerText.replace(/\\s+/g, " ").trim());
    }
    return groups;
  })()`);

const text = (app, selector) => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(selector)})].map((n) => n.innerText.replace(/\\s+/g, " ").trim())`);

async function openGrind(ctx, key, shows) {
  const app = await grindApp(ctx);
  await open(app, key, shows);
  return app;
}

async function entrancePages(ctx, reducedMotion) {
  const app = await launch({ exe: ctx.exe, home: ctx.site.motion.home, reducedMotion });
  const pages = {};
  const played = {};
  try {
    await booted(app);
    const first = await app.evaluate(`(async () => (await (await import("/bridge.js")).invoke("session_list", { ch: null })).sessions[0])()`);
    await app.evaluate(`location.hash = "storage"`);
    await app.until(`document.querySelector("#nav .item.active")?.dataset.key === "settings" && document.querySelector("#body.play, #body .play") === null`, "the first page draw is over");
    await app.evaluate(`window.__sawPlay = false; new MutationObserver(() => { if (document.querySelector("#body.play, #body .play")) window.__sawPlay = true; }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"] })`);
    for (const [key, hash, shows] of ENTRANCE_PAGES) {
      await app.evaluate(`window.__sawPlay = false`);
      await open(app, key, shows, null, hash ?? `sessions/${first.from}-${first.to}`);
      if (!reducedMotion) await app.until(`window.__sawPlay`, `${key} starts its entrance`, 1500).catch(() => null);
      await app.until(`!document.querySelector("#body.play, #body .play")`, `${key} finishes its entrance`, 6000);
      pages[key] = await app.evaluate(BODY);
      played[key] = await app.evaluate(`window.__sawPlay`);
    }
  } finally {
    if ((await app.close()) === 3) ctx.breach = true;
  }
  return { pages, played };
}

function detailKit(ctx, s) {
  const folder = path.join(path.dirname(s.out), "map-detail");
  const web = ctx.website.maps;
  const LISTING = "/map-tiles/detail/manifest.json";
  const hash = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");
  const nameOf = (id, bytes) => `${id}.${hash(bytes).slice(0, 16)}.bin`;
  const entryOf = (id, bytes) => ({ bytes: bytes.length, sha256: hash(bytes), continent: 0, frame: { xNorth: 0, xSouth: 0, yWest: 0, yEast: 0 }, file: nameOf(id, bytes) });
  const state = { listing: null, down: false };
  const bodies = new Map();
  const faults = new Map();
  web.answer = (url) => {
    if (state.down) return { status: 503, body: Buffer.alloc(0) };
    if (url === LISTING) return state.listing === null ? null : { body: Buffer.from(state.listing) };
    const name = url.slice("/map-tiles/detail/".length);
    const body = bodies.get(name);
    if (!body) return null;
    return faults.get(name)?.(body) ?? { body };
  };
  const publish = (files) => {
    state.listing = JSON.stringify({ format: 1, maps: Object.fromEntries(Object.entries(files).map(([id, bytes]) => [id, entryOf(id, bytes)])) });
    for (const [id, bytes] of Object.entries(files)) bodies.set(nameOf(id, bytes), bytes);
  };
  const asked = () => web.log.splice(0);
  asked();
  const files = () => (fs.existsSync(folder) ? fs.readdirSync(folder).sort() : []);
  const clear = () => files().forEach((name) => fs.rmSync(path.join(folder, name)));
  const setting = (on, server = ctx.website.url) => fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, live_maps: on, upload: { enabled: false, server } }));
  const marker = `document.querySelector("#map-canvas").dataset.live ?? null`;
  const covered = `(() => {
    const canvas = document.querySelector("#map-canvas");
    const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
    let seen = 0, total = 0;
    for (let i = 3; i < px.length; i += 4 * 61) { total++; if (px[i] > 0) seen++; }
    return seen / total;
  })()`;
  const goTo = (name) => `[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes(${js(name)})).click()`;
  const roof = async (app) => {
    const { frame, building } = FEATURES;
    await app.evaluate(`(() => {
      window.__sheet = null;
      const real = CanvasRenderingContext2D.prototype.drawImage;
      CanvasRenderingContext2D.prototype.drawImage = function (img, x, y, w, h) {
        if (this.canvas.id === "map-canvas" && img.width > 100 && !(img instanceof HTMLCanvasElement)) window.__sheet = [x, y, w, h];
        return real.apply(this, arguments);
      };
      document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    })()`);
    await sleep(600);
    const u = (frame.yWest - building.y) / (frame.yWest - frame.yEast), v = (frame.xNorth - building.x) / (frame.xNorth - frame.xSouth);
    await app.evaluate(`(async () => {
      const c = document.querySelector("#map-canvas");
      const r = c.getBoundingClientRect();
      const [x, y, w, h] = window.__sheet;
      const tx = r.left + (x + ${u} * w) / devicePixelRatio, ty = r.top + (y + ${v} * h) / devicePixelRatio;
      const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
      const at = (type, px, py) => new MouseEvent(type, { clientX: px, clientY: py, bubbles: true, cancelable: true });
      c.dispatchEvent(at("mousedown", tx, ty));
      window.dispatchEvent(at("mousemove", (tx + cx) / 2, (ty + cy) / 2));
      window.dispatchEvent(at("mousemove", cx, cy));
      window.dispatchEvent(at("mouseup", cx, cy));
      const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      await frame();
      for (let i = 0; i < 90; i++) {
        const have = window.__sheet[2] / c.width;
        if (Math.abs(Math.log(have / 16)) < 0.07) break;
        c.dispatchEvent(new WheelEvent("wheel", { deltaY: have < 16 ? -100 : 100, clientX: cx, clientY: cy, cancelable: true, bubbles: true }));
        await frame();
      }
      await new Promise((done) => setTimeout(done, 500));
      await frame();
    })()`);
    return app.evaluate(`(() => {
      const c = document.querySelector("#map-canvas");
      const px = c.getContext("2d", { willReadFrequently: true }).getImageData(Math.round(c.width / 2) - 2, Math.round(c.height / 2) - 2, 5, 5).data;
      let sum = 0;
      for (let i = 0; i < px.length; i += 4) sum += 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
      return sum / (px.length / 4);
    })()`);
  };
  const session = async (on, run, server) => {
    if (on !== null) setting(on, server);
    const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
    try {
      await booted(app);
      await selectCharacter(app, TESTA);
      await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
      await app.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
      const got = await run(app);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
      return got;
    } finally {
      if ((await app.close()) === 3) ctx.breach = true;
    }
  };
  const live = (app) => app.until(`${marker} === "live"`, "the Map view draws the map live", 20000);
  const stays = async (app) => {
    await sleep(2500);
    expectEqual("the live marker when nothing should draw live", await app.evaluate(marker), null);
  };
  const eventually = async (what, test) => {
    for (let waited = 0; waited < 15000; waited += 100) {
      if (test()) return;
      await sleep(100);
    }
    throw mismatch(what, "it to happen", "it did not");
  };
  const only = (list, what) => list.filter((url) => (what === "file" ? url !== LISTING : url === LISTING));
  return { folder, web, LISTING, hash, nameOf, entryOf, state, bodies, faults, publish, asked, files, clear, setting, marker, covered, goTo, roof, session, live, stays, eventually, only };
}

const CHECKS = [
  {
    lane: "cli",
    name: "export reads the recording",
    run(ctx) {
      const s = ctx.site.cli;
      const run = exportSite(ctx, s);
      expectEqual("exit code", run.code, 0);
      for (const c of CHARACTERS) {
        expectMatch(`${c.name} in the output`, run.out, new RegExp(`${c.name}: ${c.sessions.length} chunks, ${lineCount({ character: c.name })} events`));
        const dir = path.join(s.out, c.name);
        for (const file of ["scarlet.txt", "overview.json", "inventory.json", "tables/sessions.csv", "tables/events.csv", "tables/drops.csv"]) {
          if (!fs.existsSync(path.join(dir, file))) throw mismatch(`${c.name}: a file the export writes`, file, "missing");
        }
        const payloads = fs.readdirSync(path.join(dir, "payloads")).filter((f) => f.endsWith(".scl"));
        if (!payloads.length) throw mismatch(`${c.name}: payloads`, "at least one .scl file", "none");
        expectEqual(`${c.name}: rows in tables/sessions.csv`, csvRows(path.join(dir, "tables/sessions.csv")), c.sessions.length);
      }
      for (const file of ["state.json", "accounts.json"]) {
        if (!fs.existsSync(path.join(s.out, file))) throw mismatch("a file the export writes", file, "missing");
      }
      expectMatch("a known line in Testa-Fixture/scarlet.txt", read(path.join(s.out, TESTA, "scarlet.txt")), /zone\s+Elwynn Forest - Goldshire/);
      const exported = read(path.join(s.out, TESTA, "scarlet.txt"));
      expectMatch("the killing blow of a creature in Testa-Fixture/scarlet.txt", exported, /deathhit\s+Reaper Slam \(5101\) for 412 from Harvest Reaper \(115\), the killing blow \(37 overkill\), avoidable, deadly, the killer was a creature \(level 12, elite\), 7 hits in the recap/);
      expectMatch("the killing blow of a fall in Testa-Fixture/scarlet.txt", exported, /deathhit\s+a fall for 640, the killing blow \(12 overkill\), avoidable, 2 hits in the recap/);
      expectMatch("a known line in Probe-Lane/scarlet.txt", read(path.join(s.out, PROBE, "scarlet.txt")), /kill\s+Kobold Vermin \(6\) by you/);
    },
  },
  {
    lane: "cli",
    name: "The Fishing Log's records and leaderboard are read",
    run(ctx) {
      const file = path.join(ctx.site.cli.out, FISHING.character, "fishing", "payloads", "fishing.scl");
      if (!fs.existsSync(file)) throw mismatch("the Fishing Log payload", file, "missing");
      const lines = zlib.zstdDecompressSync(fs.readFileSync(file)).toString("utf8").trimEnd().split("\n");
      const row = (...fields) => fields.join("\t");
      expectEqual("the payload header", lines[0], row("scarletfishing", 1, FISHING.character));
      const want = [
        row(1795100000000, "JK", "a977", "a", "", 6362, 15.5, FISHING.rival),
        row(1795200000000, "JK", "a977", "s", 24322, 6362, 13.3, FISHING.character),
        row(1795200000000, "JR", "a977", 6362, 13.3, 1),
        row(1795200500000, "JH", "Tanaris", "Wavestrider Beach", 600, 4, 30.25, 13.3, 6362, "Raw Rockscale Cod", "", "", 1, 5, 4, "", "", "", "", "", ""),
        row(1795300000000, "JN", "a977", "Wavestrider Beach", 1446, 5000, 2500, 1),
        row(1795300000000, "JE", FISHING.rival, "A"),
      ];
      for (const line of want) {
        if (!lines.includes(line)) throw mismatch("a Fishing Log line", line, lines.slice(1).join(" | "));
      }
      for (const c of CHARACTERS.filter((c) => c.name !== FISHING.character)) {
        if (fs.existsSync(path.join(ctx.site.cli.out, c.name, "fishing"))) throw mismatch(`${c.name}: a Fishing Log payload`, "none", "written");
      }
    },
  },
  {
    lane: "cli",
    name: "a guild bank read before the guild line is filed under the guild",
    run(ctx) {
      for (const c of CHARACTERS) {
        const inventory = JSON.parse(read(path.join(ctx.site.cli.out, c.name, "inventory.json")));
        expectEqual(`${c.name}: guild_name in inventory.json`, inventory.guild_name, GUILD);
        expectEqual(`${c.name}: guild_money_name in inventory.json`, inventory.guild_money_name, GUILD);
      }
    },
  },
  {
    lane: "cli",
    name: "the addon files are written",
    run(ctx) {
      const dir = path.join(ctx.site.cli.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      for (const file of ["Digest.lua", "Items.lua", "Recaps.lua", "Feats.lua", "Market.lua", "World.lua", "Goals.lua", "Options.lua", "ScarletData.toc"]) {
        if (!fs.existsSync(path.join(dir, file))) throw mismatch("a file the export writes for the addon", file, "missing");
      }
      for (const file of ["Digest.lua", "Items.lua", "Recaps.lua", "Feats.lua", "Market.lua", "World.lua", "Goals.lua", "Options.lua"]) {
        expectMatch(`the toc lists ${file}`, read(path.join(dir, "ScarletData.toc")), new RegExp(`^${file.replace(".", "\\.")}$`, "m"));
      }
      const digest = read(path.join(dir, "Digest.lua"));
      for (const c of CHARACTERS) expectMatch(`Digest.lua names ${c.name}`, digest, new RegExp(`\\["${c.name}"\\]`));
      const recaps = read(path.join(dir, "Recaps.lua"));
      expectMatch("Recaps.lua holds the fixture sessions", recaps, /^ScarletRecaps = \{[\s\S]*\["Testa-Fixture"\][\s\S]*Level 5 to 6 in Elwynn Forest/);
      expectMatch("the toc lists Recaps.lua", read(path.join(dir, "ScarletData.toc")), /^Recaps\.lua$/m);
      const feats = read(path.join(dir, "Feats.lua"));
      expectMatch("Feats.lua is counted locally for the fixture character", feats, /^ScarletFeats = \{[\s\S]*source = "local"[\s\S]*\["Testa-Fixture"\] = \{[\s\S]*held = \d+, total = \d+, score = \d+/);
      expectMatch("Feats.lua gives a counter feat the addon's own count as b", feats, /\["slayer"\] = \{ v = \d+, s = \d+, b = \d+ \}/);
      expectNoMatch("Feats.lua gives a feat that is not a counter no b", feats, /\["veteran"\] = \{[^}]*\bb = /);
      expectMatch("the toc lists Feats.lua", read(path.join(dir, "ScarletData.toc")), /^Feats\.lua$/m);
      expectNoMatch("Digest.lua says nothing of the website when the CLI wrote it", digest, /\bweb = /);
    },
  },
  {
    lane: "cli",
    name: "Goals.lua holds an empty goals list when the app has written no goals.json",
    run(ctx) {
      const out = ctx.site.cli.out;
      if (fs.existsSync(path.join(out, "goals.json"))) throw mismatch("no goals.json in the CLI fixture", "goals.json", "present");
      const goals = read(path.join(ctx.site.cli.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Goals.lua"));
      expectMatch("Goals.lua is the empty list", goals, /^ScarletGoals = \{\s*v = 1, made = \d+,\s*goals = \{\s*\},\s*\}\s*$/);
    },
  },
  {
    lane: "cli",
    name: "Options.lua carries made = 0 and no setting until the app has set the leveling options",
    run(ctx) {
      if (fs.existsSync(path.join(ctx.site.cli.out, "options.json"))) throw mismatch("no options.json in the CLI fixture", "options.json", "present");
      const options = read(path.join(ctx.site.cli.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Options.lua"));
      expectMatch("Options.lua is the empty options", options, /^ScarletOptions = \{ v = 1, made = 0 \}\s*$/);
    },
  },
  {
    lane: "cli",
    name: "Market.lua and World.lua hold the player's own recipes, prices, deaths and creatures when the website has said nothing",
    run(ctx) {
      const dir = path.join(ctx.site.cli.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      const market = read(path.join(dir, "Market.lua"));
      expectMatch("Market.lua names the recipe a character asked for", market, /\[2996\]=\{by=\{"Testa-Fixture",\},n=1,r=\{2589,2,\},spell=2963,\}/);
      expectMatch("Market.lua prices an item from a vendor line", market, /\[769\]=\{0,-1,4,0,\}/);
      expectNoMatch("Market.lua says nothing of a scan without the website", market, /\bscanned=|\bcredit=/);
      const world = read(path.join(dir, "World.lua"));
      expectMatch("World.lua is the player's own when the website has said nothing", world, /from="local"/);
      expectMatch("World.lua counts the two deaths in Westfall and who killed", world, /\[1436\]=\{cells=\{191,1,210,1,\},deaths=2,killers=\{115,1,\},\}/);
      expectMatch("World.lua gives the creature its most used spell", world, /\[115\]=\{n=1,spell=5101,\}/);
      expectMatch("World.lua lists the player's own death with its recap", world, /amount=412,char="Testa-Fixture",hits=\{\{5102,20,\},\{0,61,\},\{5101,150,\},\{0,88,\},\{5101,412,\},\},killer="Harvest Reaper",level=6,map=1436,npc=115,spell=5101/);
      expectMatch("World.lua names a fall as the world", world, /killer="Fall"/);
      expectMatch("World.lua counts a creature's kills and loot", world, /\[113\]=\{items=\{769,1,2589,1,2592,1,\},k=1,looted=1,\}/);
      expectNoMatch("World.lua has no site-only key", world, /\bdays=/);
    },
  },
  {
    lane: "cli",
    name: "the website's cached figures reach Market.lua and World.lua, in bounds, with no player's name",
    slow: true,
    run(ctx) {
      const s = ctx.site.intel;
      writeIntel(s.wow, ctx.now);
      const dir = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      const first = exportSite(ctx, s);
      expectEqual("exit code", first.code, 0);
      const local = read(path.join(dir, "World.lua"));
      expectMatch("a character at level 14 has the 10 bracket", local, /\[10\]=\{npcs=\{\[115\]=\{n=1,spell=5101,\},\},zones=\{\[1436\]=\{cells=\{[\d,]+\},deaths=2,killers=\{115,1,\},\},\},\}/);
      expectNoMatch("intel.json names the player who landed the killing blow", read(path.join(s.out, INTEL.character, "intel.json")), new RegExp(INTEL.rival));
      for (const file of ["Market.lua", "World.lua", "Items.lua"]) {
        expectNoMatch(`${file} names the other player`, read(path.join(dir, file)), new RegExp(INTEL.rival));
      }
      const many = 40_000;
      fs.mkdirSync(path.join(s.out, "site"), { recursive: true });
      fs.writeFileSync(
        path.join(s.out, "site", "market.json"),
        JSON.stringify({
          scanned_at: "2026-11-30T12:00:00Z",
          credit: { name: "Fixture Ledger", url: "https://fixture-ledger.example" },
          items: Array.from({ length: many }, (_, i) => [100_000 + i, 1000 + i, i, 5, 9]),
          recipes: [[2963, 2996, 1, [[2589, 2]]]],
        }),
      );
      fs.writeFileSync(
        path.join(s.out, "site", "world.json"),
        JSON.stringify({
          days: 7,
          brackets: [
            {
              bracket: 10,
              zones: [{ map: WESTFALL, deaths: 90, cells: Array.from({ length: 12 }, (_, i) => [i, 40 - i]), killers: Array.from({ length: 7 }, (_, i) => [200 + i, 30 - i]) }],
              npcs: [{ npc: 200, n: 30, spell: 9001 }],
            },
          ],
        }),
      );
      const on = uploadSettings(s, true);
      const second = exportSite(ctx, s, on);
      expectEqual("exit code", second.code, 0);
      const market = read(path.join(dir, "Market.lua"));
      const world = read(path.join(dir, "World.lua"));
      const bytes = (text) => Buffer.byteLength(text);
      console.log(`      Market.lua ${bytes(market)} bytes from ${many} items, World.lua ${bytes(world)} bytes, local World.lua ${bytes(local)} bytes`);
      if (bytes(market) > 600_000) throw mismatch("Market.lua size", "at most 600000 bytes", String(bytes(market)));
      if (bytes(market) < 500_000) throw mismatch("Market.lua size", "trimmed to just under 600000 bytes, not emptied", String(bytes(market)));
      expectMatch("Market.lua carries the credit", market, /\bcredit=\{\s*name="Fixture Ledger",\s*url="https:\/\/fixture-ledger\.example",\s*\}/);
      expectMatch("Market.lua carries the scan time", market, new RegExp(`\\bscanned=${Date.parse("2026-11-30T12:00:00Z") / 1000},`));
      expectMatch("Market.lua keeps the best seller", market, new RegExp(`\\[${100_000 + many - 1}\\]=\\{${1000 + many - 1},${many - 1},5,9,\\}`));
      expectNoMatch("Market.lua cut the item that sells least", market, /\[100000\]=/);
      expectNoMatch("Market.lua leaves out a recipe no character knows", market, /\[2996\]=/);
      expectMatch("World.lua is the website's when it has answered", world, /from="site"/);
      expectMatch("World.lua carries the days", world, /\bdays=7,/);
      expectMatch("World.lua keeps the eight busiest cells of a zone", world, /\[1436\]=\{cells=\{0,40,1,39,2,38,3,37,4,36,5,35,6,34,7,33,\},deaths=90,killers=\{200,30,201,29,202,28,203,27,204,26,\},\}/);
      expectNoMatch("World.lua gives the website's counts for a bracket the website has zones for, not the player's own", world, /deaths=2,killers=\{115,1,\}/);
      expectNoMatch("World.lua marks no bracket local when the website covers every bracket", world, /from="local"/);
      expectMatch("World.lua still lists the player's own deaths", world, /killer="Harvest Reaper"/);
      expectNoMatch("World.lua names no player", world, new RegExp(INTEL.rival));

      const marketFile = path.join(s.out, "site", "market.json");
      const worldFile = path.join(s.out, "site", "world.json");
      exportSite(ctx, s, uploadSettings(s, false));
      expectNoMatch("Market.lua ignores the cached market while uploading is off", read(path.join(dir, "Market.lua")), /\bcredit=/);
      expectMatch("World.lua ignores the cached world while uploading is off", read(path.join(dir, "World.lua")), /from="local"/);
      expectNoMatch("World.lua says no days while uploading is off", read(path.join(dir, "World.lua")), /\bdays=/);
      exportSite(ctx, s, on);
      expectMatch("Market.lua uses the cached market again once uploading is on", read(path.join(dir, "Market.lua")), /\bcredit=/);

      ageFile(marketFile, 8);
      ageFile(worldFile, 15);
      exportSite(ctx, s, on);
      expectNoMatch("Market.lua ignores a market answer confirmed 8 days ago", read(path.join(dir, "Market.lua")), /\bcredit=/);
      expectMatch("World.lua ignores a world answer of 7 days confirmed 15 days ago", read(path.join(dir, "World.lua")), /from="local"/);
      ageFile(marketFile, 6);
      ageFile(worldFile, 13);
      exportSite(ctx, s, on);
      expectMatch("Market.lua keeps a market answer confirmed 6 days ago", read(path.join(dir, "Market.lua")), /\bcredit=/);
      expectMatch("World.lua keeps a world answer of 7 days confirmed 13 days ago", read(path.join(dir, "World.lua")), /from="site"/);

      const zone = (deaths) => ({ map: WESTFALL, deaths, cells: [[0, deaths]], killers: [[200, deaths]] });
      const localTen = /\[10\]=\{from="local",npcs=\{\[115\]=\{n=1,spell=5101,\},\},zones=\{\[1436\]=\{cells=\{[\d,]+\},deaths=2,killers=\{115,1,\},\},\},\}/;
      for (const [what, brackets] of [
        ["gives no zones for the character's bracket", [{ bracket: 10, zones: [], npcs: [] }, { bracket: 20, zones: [zone(5)], npcs: [] }]],
        ["does not give the character's bracket", [{ bracket: 20, zones: [zone(5)], npcs: [] }]],
      ]) {
        fs.writeFileSync(worldFile, JSON.stringify({ days: 7, brackets }));
        exportSite(ctx, s, on);
        const thin = read(path.join(dir, "World.lua"));
        expectMatch(`World.lua keeps the player's counts, marked local, when the website ${what}`, thin, localTen);
        expectMatch(`World.lua still says the figures are the website's when the website ${what}`, thin, /\bfrom="site",/);
        expectMatch(`World.lua gives the website's other bracket as it is when the website ${what}`, thin, /\[20\]=\{(?!from=)[^]*?deaths=5,/);
      }
      fs.writeFileSync(worldFile, JSON.stringify({ days: 7, brackets: [{ bracket: 10, zones: [], npcs: [] }] }));
      exportSite(ctx, s, on);
      const hollow = read(path.join(dir, "World.lua"));
      expectMatch("World.lua is the player's own when the website's answer holds no zones at all", hollow, /\bfrom="local",/);
      expectMatch("World.lua gives the player's bracket unmarked then", hollow, /\[10\]=\{npcs=\{\[115\]=/);
      expectNoMatch("World.lua says no days then", hollow, /\bdays=/);

      const crowd = 30_000;
      fs.writeFileSync(
        worldFile,
        JSON.stringify({ days: 7, brackets: [{ bracket: 10, zones: [zone(90)], npcs: Array.from({ length: crowd }, (_, i) => ({ npc: 1000 + i, n: i + 1, spell: 9001 })) }] }),
      );
      exportSite(ctx, s, on);
      const full = read(path.join(dir, "World.lua"));
      console.log(`      World.lua ${bytes(full)} bytes from a website answer of ${crowd} creatures`);
      if (bytes(full) > 200_000) throw mismatch("World.lua size", "at most 200000 bytes", String(bytes(full)));
      if (bytes(full) < 100_000) throw mismatch("World.lua size", "trimmed to just under 200000 bytes, not emptied", String(bytes(full)));
      expectMatch("World.lua keeps the player's own deaths when the website's answer is cut to fit", full, /killer="Harvest Reaper"/);
      expectMatch("World.lua keeps the website's zone when its npcs are cut", full, /\[1436\]=\{cells=\{0,90,\},deaths=90,killers=\{200,90,\},\}/);
      expectMatch("World.lua keeps the website's most killing creature", full, new RegExp(`\\[${1000 + crowd - 1}\\]=\\{n=${crowd},spell=9001,\\}`));
      expectNoMatch("World.lua cuts the website's least killing creature", full, /\[1000\]=\{n=1,/);

      fs.rmSync(marketFile);
      fs.rmSync(worldFile);
      exportSite(ctx, s, on);
      expectEqual("World.lua after the cache is gone", /from="local"/.test(read(path.join(dir, "World.lua"))), true);
      expectNoMatch("Market.lua after the cache is gone", read(path.join(dir, "Market.lua")), /\bcredit=/);
    },
  },
  {
    lane: "cli",
    name: "the addon's own Market.lua and World.lua are not removed with the old data files",
    slow: true,
    run(ctx) {
      const s = ctx.site.intel;
      const addons = path.join(s.wow, "_forever_", "Interface", "AddOns");
      const own = path.join(addons, "Scarlet");
      fs.writeFileSync(path.join(own, "Scarlet.toc"), "## Interface: 16001\n## Title: Scarlet\nScarlet.lua\n");
      for (const file of ["Market.lua", "World.lua", "Items.lua"]) fs.writeFileSync(path.join(own, file), `-- the addon's own ${file}\n`);
      const run = exportSite(ctx, s);
      expectEqual("exit code", run.code, 0);
      for (const file of ["Market.lua", "World.lua"]) {
        expectEqual(`${file} in the Scarlet folder`, read(path.join(own, file)), `-- the addon's own ${file}\n`);
      }
      if (fs.existsSync(path.join(own, "Items.lua"))) throw mismatch("a leftover Items.lua the toc does not list", "removed", "kept");
      expectMatch("the toc still lists the two files", read(path.join(addons, "ScarletData", "ScarletData.toc")), /^Market\.lua$[\s\S]*^World\.lua$/m);
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "upload sync caches the website's market and world answers, asks for an unchanged market with its ETag, and keeps both when the website stops answering",
    async run(ctx) {
      const s = ctx.site.intelSync;
      const intel = intelAnswers();
      const uploads = await listenUploads({ intel });
      const cli = uploadCli(ctx, s);
      const cached = (name) => path.join(s.out, "site", name);
      const dir = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      try {
        writeIntel(s.wow, ctx.now);
        expectEqual("exit code of the export", exportSite(ctx, s, cli.settings).code, 0);
        expectMatch("World.lua before the website has answered", read(path.join(dir, "World.lua")), /from="local"/);
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const first = await cli.run("sync");
        expectEqual(`exit code of the first sync (${first.err})`, first.code, 0);
        expectEqual("the first requests for the market and the world", intel.calls.map((c) => [c.route, c.query, c.signed, c.tag]), [
          ["/installs/me/market", "", true, null],
          ["/installs/me/world", "?levels=10", true, null],
        ]);
        expectEqual("the cached market", JSON.parse(read(cached("market.json"))).items.length, 2);
        expectEqual("the cached world", JSON.parse(read(cached("world.json"))).brackets[0].bracket, 10);
        expectEqual("the market's ETag kept beside it", read(cached("market.etag")), intel.etag);
        expectEqual("exit code of the export after the sync", exportSite(ctx, s, cli.settings).code, 0);
        expectMatch("Market.lua carries the website's price", read(path.join(dir, "Market.lua")), /\[2589\]=\{150,420,13,0,\}/);
        expectMatch("World.lua carries the website's counts", read(path.join(dir, "World.lua")), /\[1436\]=\{cells=\{191,7,210,5,\},deaths=12,killers=\{115,9,\},\}[\s\S]*from="site"/);
        const before = hashOf(path.join(s.out, "site"));
        const second = await cli.run("sync");
        expectEqual(`exit code of the second sync (${second.err})`, second.code, 0);
        const requests = (said) => ({ all: Number(/all: (\d+) requests/.exec(said.out)?.[1]), characters: [...said.out.matchAll(/; (\d+) requests, sent/g)].reduce((n, m) => n + Number(m[1]), 0) });
        expectEqual("the second sync's total counts the market, world and armory requests beside the characters'", requests(second).all - requests(second).characters, 3);
        expectEqual("the second market request carries the ETag", intel.calls.filter((c) => c.route === "/installs/me/market").map((c) => c.tag), [null, intel.etag]);
        expectEqual("the cache after a 304", hashOf(path.join(s.out, "site")), before);
        intel.market = null;
        intel.world = null;
        const third = await cli.run("sync");
        expectEqual(`exit code of a sync the website answers 404 to (${third.err})`, third.code, 0);
        expectEqual("the cache after a 404", hashOf(path.join(s.out, "site")), before);
        expectNoMatch("the output after a 404", third.out + third.err, /could not reach|refused|error/i);
        const answers = intelAnswers();
        intel.market = answers.market;
        intel.world = answers.world;
        expectEqual("exit code of switching the character off", (await cli.run("set", "--set-character", `${INTEL.character}=off`)).code, 0);
        const asked = intel.calls.length;
        const fourth = await cli.run("sync");
        expectEqual(`exit code of a sync with the only character off (${fourth.err})`, fourth.code, 0);
        expectEqual("the requests of a sync with the only character off", intel.calls.slice(asked).map((c) => [c.route, c.query]), [["/installs/me/market", ""]]);
        expectEqual("exit code of switching uploading off", (await cli.run("set", "--disable")).code, 0);
        expectEqual("the cached files after uploading is switched off", fs.readdirSync(path.join(s.out, "site")), []);
        expectEqual("exit code of the export with uploading off", exportSite(ctx, s, cli.settings).code, 0);
        expectMatch("World.lua after uploading is switched off", read(path.join(dir, "World.lua")), /from="local"/);
        expectNoMatch("Market.lua after uploading is switched off", read(path.join(dir, "Market.lua")), /\bcredit=/);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    name: "a second export changes nothing",
    run(ctx) {
      const s = ctx.site.cli;
      const before = CHARACTERS.map((c) => hashOf(path.join(s.out, c.name, "payloads")));
      const run = exportSite(ctx, s);
      expectEqual("exit code", run.code, 0);
      expectMatch("the output", run.out, /no new chunks/);
      expectNoMatch("the output", run.out, /from The Fishing Log/);
      expectEqual("payload files after the second export", CHARACTERS.map((c) => hashOf(path.join(s.out, c.name, "payloads"))), before);
    },
  },
  {
    lane: "cli",
    name: "events.csv and scarlet.txt are written only while the text-exports switch is on, and the other tables always",
    run(ctx) {
      const off = ctx.site.textOff;
      const on = ctx.site.textOn;
      const textFiles = (site, name) => ["scarlet.txt", "tables/events.csv"].map((file) => fs.existsSync(path.join(site.out, name, file)));
      writeWow(off.wow);
      expectEqual("exit code with the switch off", exportSite(ctx, off).code, 0);
      for (const c of CHARACTERS) {
        expectEqual(`${c.name}: scarlet.txt and events.csv with the switch off`, textFiles(off, c.name), [false, false]);
        for (const file of ["tables/sessions.csv", "tables/drops.csv"]) {
          if (!fs.existsSync(path.join(off.out, c.name, file))) throw mismatch(`${c.name}: a table written with the switch off`, file, "missing");
        }
      }
      expectEqual("the switch file before it is turned on", fs.existsSync(path.join(off.out, "text-exports")), false);

      writeWow(on.wow, { later: true });
      expectEqual("exit code with the switch on from the start", exportSite(ctx, on).code, 0);
      fs.writeFileSync(path.join(off.out, "text-exports"), "on");
      writeWow(off.wow, { later: true });
      const run = exportSite(ctx, off);
      expectEqual("exit code after the switch is turned on", run.code, 0);
      expectMatch("the output", run.out, new RegExp(`${LATER.character}: 1 chunks, ${LATER.lines.length} events`));
      for (const c of CHARACTERS) {
        const rows = (site) => csvRows(path.join(site.out, c.name, "tables/events.csv"));
        expectEqual(`${c.name}: rows in events.csv after the switch is turned on`, rows(off), rows(on));
        const lines = (site) => (fs.existsSync(path.join(site.out, c.name, "scarlet.txt")) ? read(path.join(site.out, c.name, "scarlet.txt")).trim().split("\n").length : 0);
        if (c.name === LATER.character) {
          const added = lines(off);
          if (added === 0 || added >= lines(on)) throw mismatch(`${c.name}: lines in scarlet.txt`, `the new events only, fewer than ${lines(on)}`, added);
        } else {
          expectEqual(`${c.name}: lines in scarlet.txt, with no backfill`, lines(off), 0);
        }
      }
    },
  },
  {
    lane: "cli",
    name: "a later session is picked up",
    run(ctx) {
      const s = ctx.site.cli;
      writeWow(s.wow, { later: true });
      const run = exportSite(ctx, s);
      expectEqual("exit code", run.code, 0);
      expectMatch("the output", run.out, new RegExp(`${LATER.character}: 1 chunks, ${LATER.lines.length} events`));
      expectNoMatch("the output", run.out, new RegExp(`${PROBE}:`));
      expectEqual("rows in tables/sessions.csv", csvRows(path.join(s.out, LATER.character, "tables/sessions.csv")), 3);
    },
  },
  {
    lane: "cli",
    name: "a saved store that started over is read again, and nothing exported before is overwritten",
    run(ctx) {
      const s = ctx.site.reset;
      writeReset(s.wow, "before");
      const first = exportSite(ctx, s);
      expectEqual("exit code", first.code, 0);
      expectMatch("the first export", first.out, /Reset-Fixture: 3 chunks, 9 events/);
      expectNoMatch("the first export", first.out, /started over/);
      const old = resetPayloads(s);
      expectEqual("payload files of the first store", Object.keys(old.main), ["1-3.scl"]);
      expectEqual("addon payload files of the first store", Object.keys(old.addons), ["1-1.scl"]);
      expectEqual("level after the first store", resetLevel(s), 4);
      expectEqual("sessions after the first store", resetSessions(s), 3);

      writeReset(s.wow, "after", { unreadable: true });
      const again = exportSite(ctx, s);
      expectEqual("exit code after the store started over", again.code, 0);
      expectMatch("the export of the new store", again.out, /Reset-Fixture: 3 chunks, 9 events/);
      expectMatch("the export of the new addon store", again.out, /Reset-Fixture: 1 addon chunks, 1 addon lines/);
      expectMatch("the line for the store", again.out, RESTARTED);
      expectMatch("the line for the addon store", again.out, ADDONS_RESTARTED);
      expectMatch("the line for the chunk that did not decode", again.err, UNREADABLE);
      const now = resetPayloads(s);
      expectOldFilesKept("main payloads", old.main, now.main);
      expectOldFilesKept("addon payloads", old.addons, now.addons);
      expectEqual("payload files after the restart", Object.keys(now.main).sort(), ["1-3-1795500000.scl", "1-3.scl"]);
      expectEqual("addon payload files after the restart", Object.keys(now.addons).sort(), ["1-1-1795500000.scl", "1-1.scl"]);
      expectEqual("level after the restart", resetLevel(s), 7);
      expectEqual("sessions after the restart", resetSessions(s), 6);
      const marks = readState(s);
      const key = Object.keys(marks).find((k) => k.endsWith("Scarlet.lua") && k.includes("E2ERESET"));
      expectEqual("the marks of the store", [marks[key], marks[`${key}#t`], marks[`${key}#since`], marks[`${key}#bad`]], [3, 1795514400, 3, 1]);
    },
  },
  {
    lane: "cli",
    name: "a second export after the store started over reads nothing new",
    run(ctx) {
      const s = ctx.site.reset;
      const before = resetPayloads(s);
      const run = exportSite(ctx, s);
      expectEqual("exit code", run.code, 0);
      expectMatch("the output", run.out, /no new chunks \(1 SavedVariables file\(s\), 1 chunk\(s\) failed to decode\)/);
      expectNoMatch("the output", run.out, /started over/);
      expectEqual("payload files after the second export", resetPayloads(s), before);
      expectEqual("sessions after the second export", resetSessions(s), 6);
    },
  },
  {
    lane: "cli",
    name: "a state.json from before the store's times were kept is migrated, and still reads a store that started over",
    run(ctx) {
      const s = ctx.site.legacy;
      writeReset(s.wow, "before");
      expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
      const old = resetPayloads(s);
      dropNewMarks(s);
      for (const key of Object.keys(readState(s))) if (NEW_MARKS.test(key)) throw mismatch("a state.json in the old shape", "no marks with times", key);

      const migrated = exportSite(ctx, s);
      expectEqual("exit code of the export that migrates", migrated.code, 0);
      expectMatch("the export that migrates", migrated.out, /no new chunks/);
      expectNoMatch("the export that migrates", migrated.out, /started over/);
      expectEqual("payload files after the migration", resetPayloads(s), old);
      const key = Object.keys(readState(s)).find((k) => k.endsWith("Scarlet.lua") && k.includes("E2ERESET"));
      expectEqual("the marks of the store after the migration", [readState(s)[key], readState(s)[`${key}#t`], readState(s)[`${key}#addons#t`]], [3, 1795414400, 1795400000]);

      dropNewMarks(s);
      writeReset(s.wow, "after");
      const again = exportSite(ctx, s);
      expectEqual("exit code after the store started over", again.code, 0);
      expectMatch("the export of the new store", again.out, /Reset-Fixture: 3 chunks, 9 events/);
      expectMatch("the line for the store", again.out, RESTARTED);
      expectMatch("the line for the addon store", again.out, ADDONS_RESTARTED);
      const now = resetPayloads(s);
      expectOldFilesKept("main payloads", old.main, now.main);
      expectOldFilesKept("addon payloads", old.addons, now.addons);
      expectEqual("payload files after the restart", Object.keys(now.main).sort(), ["1-3-1795500000.scl", "1-3.scl"]);
      expectEqual("level after the restart", resetLevel(s), 7);
      expectEqual("sessions after the restart", resetSessions(s), 6);
      const last = exportSite(ctx, s);
      expectMatch("the export after that", last.out, /no new chunks/);
      expectEqual("payload files after the export after that", resetPayloads(s), now);
    },
  },
  {
    lane: "cli",
    name: "a clock that stepped back between two chunks reads nothing again, and a store that started over after that is still read",
    run(ctx) {
      const s = ctx.site.clock;
      writeClock(s.wow, "before");
      const first = exportSite(ctx, s);
      expectEqual("exit code", first.code, 0);
      expectMatch("the first export", first.out, /Clock-Fixture: 2 chunks, 6 events/);
      expectNoMatch("the first export", first.out, /started over/);
      const kept = keptFiles(s, CLOCK.name);
      expectEqual("payload files of the first export", Object.keys(kept.payloads), ["9-10.scl"]);
      const { marks, key } = storeMarks(s, CLOCK.account);
      expectEqual("the marks after the first export", [marks[key], marks[`${key}#t`]], [10, 1795600200]);

      for (const nth of ["second", "third"]) {
        const again = exportSite(ctx, s);
        expectEqual(`exit code of the ${nth} export`, again.code, 0);
        expectMatch(`the ${nth} export`, again.out, /no new chunks/);
        expectNoMatch(`the ${nth} export`, again.out, /started over/);
        expectEqual(`files after the ${nth} export`, keptFiles(s, CLOCK.name), kept);
        const now = storeMarks(s, CLOCK.account);
        expectEqual(`the marks after the ${nth} export`, [now.marks[now.key], now.marks[`${now.key}#t`]], [10, 1795600200]);
        expectEqual(`restart marks after the ${nth} export`, Object.keys(now.marks).filter((k) => /#(?:restart|since)$/.test(k)), []);
      }

      writeClock(s.wow, "after");
      const restarted = exportSite(ctx, s);
      expectEqual("exit code after the store started over", restarted.code, 0);
      expectMatch("the export of the new store", restarted.out, /Clock-Fixture: 2 chunks, 6 events/);
      expectMatch("the line for the store", restarted.out, /The game's Scarlet store started over on [A-Z][a-z]{2} \d{1,2}(?: \d{4})?; 2 recordings read since\./);
      const now = keptFiles(s, CLOCK.name);
      expectOldFilesKept("payloads", kept.payloads, now.payloads);
      expectEqual("payload files after the restart", Object.keys(now.payloads).sort(), ["1-2.scl", "9-10.scl"]);
      const after = storeMarks(s, CLOCK.account);
      expectEqual("the marks after the restart", [after.marks[after.key], after.marks[`${after.key}#t`], after.marks[`${after.key}#since`]], [2, 1795700600, 2]);
      const last = exportSite(ctx, s);
      expectMatch("the export after that", last.out, /no new chunks/);
      expectEqual("files after the export after that", keptFiles(s, CLOCK.name), now);
    },
  },
  {
    lane: "cli",
    name: "a store that started over, first seen after its seq passed the old mark and with one chunk of the old store written by a clock days ahead, is read in full once",
    run: (ctx) => expectRestartAfterClockAhead(ctx, ctx.site.ahead, { withoutHighestQTime: false }),
  },
  {
    lane: "cli",
    name: "a state.json that kept the highest start time but not the time of the highest chunk still reads that restart",
    run: (ctx) => expectRestartAfterClockAhead(ctx, ctx.site.aheadOld, { withoutHighestQTime: true }),
  },
  {
    lane: "cli",
    name: "a state.json from before the times were kept does not read lines with an empty field again",
    run(ctx) {
      const s = ctx.site.blank;
      writeBlank(s.wow);
      const first = exportSite(ctx, s);
      expectEqual("exit code", first.code, 0);
      expectMatch("the first export", first.out, /Blank-Fixture: 2 chunks, 9 events/);
      expectMatch("the first export of the addon stream", first.out, /Blank-Fixture: 1 addon chunks, 2 addon lines/);
      const kept = keptFiles(s, BLANK.name);
      dropNewMarks(s);
      for (const key of Object.keys(readState(s))) if (NEW_MARKS.test(key)) throw mismatch("a state.json in the old shape", "no marks with times", key);

      const migrated = exportSite(ctx, s);
      expectEqual("exit code of the export after the upgrade", migrated.code, 0);
      expectMatch("the export after the upgrade", migrated.out, /no new chunks/);
      expectNoMatch("the export after the upgrade", migrated.out, /started over|Blank-Fixture: \d+ (?:addon )?chunks/);
      expectEqual("files after the export after the upgrade", keptFiles(s, BLANK.name), kept);
      const { marks, key } = storeMarks(s, BLANK.account);
      expectEqual("the marks after the upgrade", [marks[key], marks[`${key}#t`], marks[`${key}#addons#t`]], [2, 1795807200, 1795800000]);
      expectEqual("restart marks after the upgrade", Object.keys(marks).filter((k) => /#(?:restart|since)$/.test(k)), []);
    },
  },
  {
    lane: "cli",
    name: "two loads a reload joined count as one session for Long Haul, and a later two-hour session earns no new tier",
    run(ctx) {
      const s = ctx.site.joined;
      writeJoined(s.wow, "reloaded");
      const first = exportSite(ctx, s);
      expectEqual("exit code of the first export", first.code, 0);
      expectMatch("the first export", first.out, /Joined-Fixture: 2 chunks/);
      expectEqual("two-hour sessions after 1 h and a /reload and 1 h", longHaul(s), 1);
      const opening = JOINED.loads[0].start;
      expectEqual("what the export kept of the joined rows", JSON.parse(read(path.join(s.out, JOINED.name, "joins.json"))), { [opening]: opening, [opening + 3610]: opening });
      const feats = read(path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Feats.lua"));
      expectMatch("Feats.lua counts the joined session", feats, /\["long-haul"\] = \{ v = 1,/);

      writeJoined(s.wow, "later");
      const later = exportSite(ctx, s);
      expectEqual("exit code of the later export", later.code, 0);
      expectMatch("the later export", later.out, /Joined-Fixture: 1 chunks/);
      expectEqual("two-hour sessions after a single two-hour session as well", longHaul(s), 2);
      expectEqual("feats earned by the two-hour session", newestRecapEarned(s).filter((key) => key === "long-haul"), []);
    },
  },
  {
    lane: "cli",
    name: "loads the addon left unmarked keep counting one by one",
    run(ctx) {
      const s = ctx.site.joinedOld;
      writeJoined(s.wow, "reloaded", { marked: false });
      expectEqual("exit code of the export", exportSite(ctx, s).code, 0);
      expectEqual("two-hour sessions after two unmarked one-hour loads", longHaul(s), 0);
      if (fs.existsSync(path.join(s.out, JOINED.name, "joins.json"))) throw mismatch("joins.json for rows without o", "no file", "a file");
      writeJoined(s.wow, "later", { marked: false });
      expectEqual("exit code of the later export", exportSite(ctx, s).code, 0);
      expectEqual("two-hour sessions once a single one is recorded", longHaul(s), 1);
      expectEqual("feats earned by that session", newestRecapEarned(s).filter((key) => key === "long-haul"), ["long-haul"]);
    },
  },
  {
    lane: "cli",
    name: "a SavedVariables file with a signed exponent in a number is read",
    run(ctx) {
      const s = ctx.site.floats;
      writeJoined(s.wow, "reloaded", { floats: true });
      const run = exportSite(ctx, s);
      expectEqual("exit code of the export", run.code, 0);
      expectNoMatch("the export", run.out + run.err, /skipping|bad number/);
      expectMatch("the export", run.out, /Joined-Fixture: 2 chunks/);
      expectEqual("two-hour sessions", longHaul(s), 1);
    },
  },
  {
    lane: "cli",
    name: "a chunk whose character name cannot name a folder is rejected",
    run(ctx) {
      const s = ctx.site.escape;
      writeEscape(s.wow);
      const run = exportSite(ctx, s);
      expectEqual("exit code of the export", run.code, 0);
      expectMatch("the export of the good chunk", run.out, /Good-Fixture: 1 chunks/);
      expectMatch("the export", run.err, /2 recordings in SavedVariables could not be read\./);
      expectEqual(
        "folders the export wrote",
        fs.readdirSync(s.out, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(),
        [ESCAPE.name],
      );
      expectEqual("folders the site root holds", fs.readdirSync(path.join(s.out, "..")).sort(), ["out", "wow"]);
    },
  },
  {
    lane: "cli",
    name: "a combat log gives the kills of an instance their places, a growing log is read on, and nothing is written twice",
    run(ctx) {
      const s = ctx.site.combat;
      writeCombat(s.wow);
      const payloads = path.join(s.out, COMBAT.name, "payloads");
      const derived = () => (fs.existsSync(payloads) ? fs.readdirSync(payloads).filter((file) => file.startsWith("kp-")) : []);
      const places = () => derived().flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean));
      const wanted = COMBAT_KILLS.filter((k) => k.place).map((k) => k.place);
      const run = (what) => {
        const said = exportSite(ctx, s);
        expectEqual(`exit code of the export ${what} (${said.err})`, said.code, 0);
        expectNoMatch(`the export ${what}`, said.out + said.err, /skipping|panicked/);
        return said;
      };

      run("with no combat log");
      expectEqual("kill places with no combat log", places(), []);
      expectEqual("the creature names kept from the client's cache", JSON.parse(read(path.join(s.out, "wdb-creatures.json"))), Object.fromEntries(Object.entries(COMBAT_CACHE)));
      const recorded = fs.readdirSync(payloads).filter((file) => !file.startsWith("kp-")).flatMap((file) => readScl(path.join(payloads, file)).split("\n"));
      expectEqual("kills in Gnomeregan the session holds with no creature", recorded.filter((line) => /\tK\t\?\t\?(\t|$)/.test(line)).length, COMBAT_KILLS.filter((k) => k.spot && !k.named).length);
      expectEqual("lines that name a creature of Gnomeregan", recorded.filter((line) => /\tN\t(3\d\d\d|400\d)\t/.test(line)).length, 0);

      writeCombatLog(s.wow, "plain");
      run("with a log that has no positions");
      expectEqual("kill places from a log without advanced positions", places(), []);
      expectEqual("derived payloads from a log without advanced positions", derived(), []);

      writeCombatLog(s.wow, "first");
      const half = run("with half a log and half a line");
      expectMatch("the export reading half a log", half.out, /WoWCombatLog-120126_201500\.txt: \d+ creature deaths with a place/);
      const early = places();
      if (!early.length || early.length >= wanted.length) throw mismatch("kill places from half a log", `1 to ${wanted.length - 1}`, String(early.length));
      expectEqual("the places from half a log are the first kills", early, wanted.slice(0, early.length));

      writeCombatLog(s.wow, "rest");
      run("with the rest of the log");
      expectEqual("kill places from the whole log, in the order of the kills", places(), wanted);
      expectEqual("one derived payload for the one payload header", derived(), [`kp-${COMBAT.name}.scl`]);
      expectEqual("the derived payload names the character", readScl(path.join(payloads, derived()[0])).split("\n")[0], `scarlet\t1\t${COMBAT.name}`);

      const store = path.join(s.out, "combatlogs");
      expectEqual("the stores of the two logs", fs.readdirSync(store).sort(), [`${COMBAT_LOGS.advanced}.deaths`, `${COMBAT_LOGS.advanced}.fights`, `${COMBAT_LOGS.plain}.deaths`, `${COMBAT_LOGS.plain}.fights`]);
      const fingerprint = () => {
        const seen = {};
        const walk = (dir) => {
          for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
            const file = path.join(dir, entry.name);
            if (entry.isDirectory()) walk(file);
            else seen[path.relative(s.out, file)] = `${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")} ${entry.name === "state.json" ? "" : fs.statSync(file).mtimeMs}`;
          }
        };
        walk(s.out);
        return seen;
      };
      const before = fingerprint();
      const again = run("with nothing new");
      expectMatch("the export with nothing new", again.out, /no new chunks/);
      expectEqual("files of the output after an export with nothing new, by hash and time", fingerprint(), before);

      const texts = [];
      const collect = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) collect(file);
          else texts.push(file.endsWith(".scl") ? readScl(file) : fs.readFileSync(file).toString("latin1"));
        }
      };
      collect(s.out);
      const player = [COMBAT_PLAYER.x * 10, COMBAT_PLAYER.y * 10, COMBAT_PLAYER.x, COMBAT_PLAYER.y];
      expectEqual("files under the output that hold a player's position from the combat log", texts.filter((t) => player.some((p) => t.includes(String(p)))).length, 0);
      expectEqual("files under the output that hold the pet's place", texts.filter((t) => t.includes("45678") || t.includes("-34567")).length, 0);

      fs.rmSync(path.join(s.wow, "_forever_", "Logs"), { recursive: true });
      const gone = fingerprint();
      run("after the game's logs were deleted");
      expectEqual("kill places after the game's logs were deleted", places(), wanted);
      expectEqual("files of the output after the game's logs were deleted", fingerprint(), gone);
    },
  },
  {
    lane: "cli",
    name: "a combat log that is only kept as a .zst copy is read once",
    run(ctx) {
      const s = ctx.site.combatCopy;
      writeCombat(s.wow);
      writeCombatLog(s.wow, "all");
      const logs = path.join(s.wow, "_forever_", "Logs");
      const copy = path.join(s.out, "combatlogs");
      fs.mkdirSync(copy, { recursive: true });
      fs.writeFileSync(path.join(copy, `${COMBAT_LOGS.advanced}.zst`), zlib.zstdCompressSync(fs.readFileSync(path.join(logs, COMBAT_LOGS.advanced))));
      fs.rmSync(logs, { recursive: true });
      const said = exportSite(ctx, s);
      expectEqual(`exit code of the export (${said.err})`, said.code, 0);
      const payloads = path.join(s.out, COMBAT.name, "payloads");
      const places = fs.readdirSync(payloads).filter((file) => file.startsWith("kp-")).flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean));
      expectEqual("kill places read from the archived log", places, COMBAT_KILLS.filter((k) => k.place).map((k) => k.place));
      expectEqual("the stores of the archived log", fs.readdirSync(copy).sort(), [`${COMBAT_LOGS.advanced}.deaths`, `${COMBAT_LOGS.advanced}.fights`, `${COMBAT_LOGS.advanced}.zst`]);
    },
  },
  {
    lane: "cli",
    name: "a combat log moved into a folder inside Logs under a prefixed name is read once under its own name, and one read before it moved is not read again",
    run(ctx) {
      const places = (s) => {
        const payloads = path.join(s.out, COMBAT.name, "payloads");
        return fs.readdirSync(payloads).filter((file) => file.startsWith("kp-")).flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean));
      };
      const wanted = COMBAT_KILLS.filter((k) => k.place).map((k) => k.place);
      const stores = [`${COMBAT_LOGS.advanced}.deaths`, `${COMBAT_LOGS.advanced}.fights`];
      const move = (s) => {
        const logs = path.join(s.wow, "_forever_", "Logs");
        fs.mkdirSync(path.join(logs, "moved"), { recursive: true });
        fs.renameSync(path.join(logs, COMBAT_LOGS.advanced), path.join(logs, "moved", `Archive-${COMBAT_LOGS.advanced}`));
      };
      const stamp = (s) => stores.map((file) => {
        const at = path.join(s.out, "combatlogs", file);
        return `${crypto.createHash("sha256").update(fs.readFileSync(at)).digest("hex")} ${fs.statSync(at).mtimeMs}`;
      });

      const moved = site(path.join(ctx.dir, "combatmoved"));
      writeCombat(moved.wow);
      writeCombatLog(moved.wow, "all");
      move(moved);
      expectEqual("exit code of the export of a moved log", exportSite(ctx, moved).code, 0);
      expectEqual("kill places read from the moved log", places(moved), wanted);
      expectEqual("the stores of the moved log, named as in Logs", fs.readdirSync(path.join(moved.out, "combatlogs")).sort(), stores);
      const first = stamp(moved);
      expectEqual("exit code of the export with nothing new", exportSite(ctx, moved).code, 0);
      expectEqual("the stores of the moved log after an export with nothing new, by hash and time", stamp(moved), first);

      const later = site(path.join(ctx.dir, "combatmovedlater"));
      writeCombat(later.wow);
      writeCombatLog(later.wow, "all");
      expectEqual("exit code of the export of the log in Logs", exportSite(ctx, later).code, 0);
      const read = stamp(later);
      move(later);
      expectEqual("exit code of the export after the log moved", exportSite(ctx, later).code, 0);
      expectEqual("the stores of a log read before it moved, by hash and time", stamp(later), read);
      expectEqual("kill places after the log moved", places(later), wanted);

      const copied = site(path.join(ctx.dir, "combatmovedcopied"));
      writeCombat(copied.wow);
      writeCombatLog(copied.wow, "first");
      expectEqual("exit code of the export of half a log", exportSite(ctx, copied).code, 0);
      const half = places(copied).length;
      expectEqual(`kill places from half a log (${half}) are some and not all (${wanted.length})`, half > 0 && half < wanted.length, true);
      const logs = path.join(copied.wow, "_forever_", "Logs");
      fs.writeFileSync(path.join(copied.out, "combatlogs", `${COMBAT_LOGS.advanced}.zst`), zlib.zstdCompressSync(fs.readFileSync(path.join(logs, COMBAT_LOGS.advanced))));
      writeCombatLog(copied.wow, "rest");
      move(copied);
      expectEqual("exit code of the export after the whole log moved", exportSite(ctx, copied).code, 0);
      expectEqual("kill places from a moved log whose copy holds only its first half", places(copied), wanted);
    },
  },
  {
    lane: "cli",
    name: "a combat log read halfway and then deleted is finished from its kept .zst copy, once",
    run(ctx) {
      const s = site(path.join(ctx.dir, "combathalfcopy"));
      writeCombat(s.wow);
      writeCombatLog(s.wow, "first");
      const logs = path.join(s.wow, "_forever_", "Logs");
      const copy = path.join(s.out, "combatlogs");
      const store = path.join(copy, `${COMBAT_LOGS.advanced}.deaths`);
      const payloads = path.join(s.out, COMBAT.name, "payloads");
      const places = () => fs.readdirSync(payloads).filter((file) => file.startsWith("kp-")).flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean));
      const wanted = COMBAT_KILLS.filter((k) => k.place).map((k) => k.place);
      expectEqual("exit code of the export of half a log", exportSite(ctx, s).code, 0);
      const half = places().length;
      expectEqual(`kill places from half a log (${half}) are some and not all (${wanted.length})`, half > 0 && half < wanted.length, true);

      writeCombatLog(s.wow, "rest");
      fs.writeFileSync(path.join(copy, `${COMBAT_LOGS.advanced}.zst`), zlib.zstdCompressSync(fs.readFileSync(path.join(logs, COMBAT_LOGS.advanced))));
      fs.rmSync(logs, { recursive: true });
      expectEqual("exit code of the export after the log was deleted", exportSite(ctx, s).code, 0);
      expectEqual("kill places after the rest was read from the copy", places(), wanted);
      const read = fs.readFileSync(store);
      const at = fs.statSync(store).mtimeMs;
      expectEqual("exit code of the export that has nothing to read", exportSite(ctx, s).code, 0);
      expectEqual("the death store is not written again", [fs.readFileSync(store).equals(read), fs.statSync(store).mtimeMs], [true, at]);
    },
  },
  {
    lane: "cli",
    name: "an export keeps a .zst copy of each settled combat log, in Logs or in a folder inside it, writes none of a log still being written, and writes a copy again only when the log grew",
    slow: true,
    async run(ctx) {
      const s = site(path.join(ctx.dir, "combatkept"));
      writeCombat(s.wow);
      writeCombatLog(s.wow, "all");
      writeCombatLog(s.wow, "plain");
      const logs = path.join(s.wow, "_forever_", "Logs");
      const inside = "WoWCombatLog-120126_211500.txt";
      fs.mkdirSync(path.join(logs, "moved"), { recursive: true });
      fs.writeFileSync(path.join(logs, "moved", `Archive-${inside}`), fs.readFileSync(path.join(logs, COMBAT_LOGS.advanced)));
      ageFile(path.join(logs, COMBAT_LOGS.advanced), 1);
      ageFile(path.join(logs, "moved", `Archive-${inside}`), 1);
      const copies = path.join(s.out, "combatlogs");
      const copyOf = (name) => path.join(copies, `${name}.zst`);
      const listed = () => fs.readdirSync(copies).filter((file) => file.includes(".zst")).sort();
      const stamp = (name) => `${crypto.createHash("sha256").update(fs.readFileSync(copyOf(name))).digest("hex")} ${fs.statSync(copyOf(name)).mtimeMs}`;
      const run = (what, seconds) => {
        const said = seconds ? exportSiteSettling(ctx, s, seconds) : exportSite(ctx, s);
        expectEqual(`exit code of the export ${what} (${said.err})`, said.code, 0);
        return said;
      };

      run("with two settled logs and one still being written");
      expectEqual("copies of two settled logs, none of the log still being written", listed(), [`${COMBAT_LOGS.advanced}.zst`, `${inside}.zst`].sort());
      expectEqual("the copy of a log in Logs", zlib.zstdDecompressSync(fs.readFileSync(copyOf(COMBAT_LOGS.advanced))).equals(fs.readFileSync(path.join(logs, COMBAT_LOGS.advanced))), true);
      expectEqual("the copy of a log in a folder inside Logs, named from WoWCombatLog on", zlib.zstdDecompressSync(fs.readFileSync(copyOf(inside))).equals(fs.readFileSync(path.join(logs, "moved", `Archive-${inside}`))), true);
      const first = [stamp(COMBAT_LOGS.advanced), stamp(inside)];
      run("with nothing new");
      expectEqual("the copies after an export with nothing new, by hash and time", [stamp(COMBAT_LOGS.advanced), stamp(inside)], first);

      const grown = path.join(logs, COMBAT_LOGS.advanced);
      fs.appendFileSync(grown, "12/1/2026 20:40:00.000  COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,1.15.8,PROJECT_ID,5\n");
      ageFile(grown, 1);
      run("with a log that grew");
      expectEqual("the copy of the log that grew", zlib.zstdDecompressSync(fs.readFileSync(copyOf(COMBAT_LOGS.advanced))).equals(fs.readFileSync(grown)), true);
      expectEqual("the copy of the log that did not grow is not written again", stamp(inside), first[1]);

      await sleep(1500);
      run("after the log still being written was quiet for the settle time", 1);
      expectEqual("the copy of the log that settled", zlib.zstdDecompressSync(fs.readFileSync(copyOf(COMBAT_LOGS.plain))).equals(fs.readFileSync(path.join(logs, COMBAT_LOGS.plain))), true);
    },
  },
  {
    lane: "cli",
    name: "a combat log store written by another parser revision, or by none, is read again once from its log, and one whose log and copy are gone is left as it is",
    run(ctx) {
      const s = site(path.join(ctx.dir, "combatrev"));
      writeCombat(s.wow);
      writeCombatLog(s.wow, "all");
      const logs = path.join(s.wow, "_forever_", "Logs");
      ageFile(path.join(logs, COMBAT_LOGS.advanced), 1);
      const payloads = path.join(s.out, COMBAT.name, "payloads");
      const places = () => fs.readdirSync(payloads).filter((file) => file.startsWith("kp-")).flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean));
      const wanted = COMBAT_KILLS.filter((k) => k.place).map((k) => k.place);
      const stores = [path.join(s.out, "combatlogs", `${COMBAT_LOGS.advanced}.deaths`), path.join(s.out, "combatlogs", `${COMBAT_LOGS.advanced}.fights`)];
      const stamp = () => stores.map((file) => `${crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex")} ${fs.statSync(file).mtimeMs}`);
      const forget = (revision) => {
        const [deaths, fights] = stores;
        const kept = fs.readFileSync(deaths, "utf8").split("\n");
        kept[1] = kept[1].replace(/\trev=\d+/, revision === null ? "" : `\trev=${revision}`);
        fs.writeFileSync(deaths, [...kept.slice(0, 2), "1\t4242\t9999\t10\t10", ...kept.slice(2)].join("\n"));
        const text = fs.readFileSync(fights, "utf8").split("\n");
        const state = text[1].split("\t");
        text[1] = (revision === null ? state.slice(0, 8) : [...state.slice(0, 8), String(revision)]).join("\t");
        fs.writeFileSync(fights, text.join("\n"));
      };

      expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
      expectEqual("kill places of the first export", places(), wanted);
      const current = stores.map((file) => fs.readFileSync(file, "utf8"));
      expectMatch("the head of the death store names the parser revision", current[0].split("\n")[1], /\trev=1$/);
      expectEqual("the revision at the end of the fight store's state line", current[1].split("\n")[1].split("\t").length, 9);

      for (const revision of [null, 0]) {
        forget(revision);
        expectEqual(`exit code of the export that finds a store of revision ${revision ?? "none"}`, exportSite(ctx, s).code, 0);
        expectEqual("the stores read again are the stores of the first export", stores.map((file) => fs.readFileSync(file, "utf8")), current);
        expectEqual("kill places after the stores were read again", places(), wanted);
        const read = stamp();
        expectEqual("exit code of the export with nothing new", exportSite(ctx, s).code, 0);
        expectEqual("the stores are not written again, by hash and time", stamp(), read);
      }

      fs.rmSync(logs, { recursive: true });
      fs.rmSync(path.join(s.out, "combatlogs", `${COMBAT_LOGS.advanced}.zst`));
      forget(null);
      const old = stores.map((file) => fs.readFileSync(file, "utf8"));
      const kept = stamp();
      expectEqual("exit code of the export of a store with no log and no copy", exportSite(ctx, s).code, 0);
      expectEqual("a store with no log and no copy is left as it is, by hash and time", [stores.map((file) => fs.readFileSync(file, "utf8")), stamp()], [old, kept]);
      expectEqual("kill places with the old store left in place", places(), wanted);
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "a combat log's fights become fight lines of the character that logged them, are rewritten only when they change, and upload in a combatlog part",
    async run(ctx) {
      const s = ctx.site.fights;
      writeFights(s.wow);
      const payloads = path.join(s.out, FIGHTS.name, "payloads");
      const derived = () => (fs.existsSync(payloads) ? fs.readdirSync(payloads).filter((file) => file.startsWith("fl-")) : []);
      const lines = () => derived().flatMap((file) => readScl(path.join(payloads, file)).split("\n").slice(1).filter(Boolean).map((line) => line.split("\t")));
      expectEqual("exit code of the export with no combat log", exportSite(ctx, s).code, 0);
      expectEqual("fight payloads with no combat log", derived(), []);

      writeFightLogs(s.wow);
      const said = exportSite(ctx, s);
      expectEqual(`exit code of the export with the logs (${said.err})`, said.code, 0);
      expectEqual("one fight payload for the one payload header", derived(), [`fl-${FIGHTS.name}.scl`]);
      expectEqual("the fight payload names the character", readScl(path.join(payloads, derived()[0])).split("\n")[0], `scarlet\t1\t${FIGHTS.name}`);
      expectEqual("folders the export wrote", fs.readdirSync(s.out, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(), ["combatlogs", FIGHTS.name].sort());

      const all = lines();
      const code = (name) => all.filter((f) => f[1] === name);
      const count = Object.fromEntries(["FT", "FP", "FZ", "FS", "FE", "FI", "FD", "FA"].map((name) => [name, code(name).length]));
      expectEqual("fight lines by code", [count.FT, count.FP, count.FZ, count.FE, count.FI, count.FD], [1, 2, 0, 1, 1, 1]);
      expectEqual("fight spell rows and aura rows are there", [count.FS > 0, count.FA > 0], [true, true]);
      expectEqual("the fight number of every line", [...new Set(all.map((f) => f[2]))], ["1"]);
      expectEqual("the fight starts with the first hit", all[0][0], String(FIGHTS_TIMES.fight));
      expectEqual("the kind and the instance of the fight", [code("FT")[0][3], code("FT")[0][9]], ["t", `4242-${GNOMEREGAN}-101`]);
      const players = Object.fromEntries(code("FP").map((f) => [f[5], f]));
      expectEqual("the combatants of the fight", Object.keys(players).sort(), [FIGHTS.name, FIGHTS.ally].sort());
      expectEqual("the class of each combatant from the session's meters", [players[FIGHTS.name][6], players[FIGHTS.ally][6]], ["MAGE", "PRIEST"]);
      expectEqual("only the logging character is marked as the logger", [players[FIGHTS.name].at(-1), players[FIGHTS.ally].at(-1)], ["1", ""]);
      const death = code("FD")[0];
      expectEqual("the player who died and where", [death[3] === players[FIGHTS.ally][3], death[5], death[6], death[7]], [true, String(FIGHTS_SPOT.x * 10), String(FIGHTS_SPOT.y * 10), String(FIGHTS_SPOT.map)]);
      expectEqual("the interrupt", code("FI")[0].slice(3, 8), ["i", players[FIGHTS.ally][3], "15487", "5116", "1"]);
      expectEqual("no line names the stranger who logged the other log", all.filter((f) => f.some((x) => x.includes(FIGHTS.stranger))), []);
      expectEqual("combat log stores and copies of the two logs", fs.readdirSync(path.join(s.out, "combatlogs")).sort(), [`${FIGHTS_LOGS.first}.deaths`, `${FIGHTS_LOGS.first}.fights`, `${FIGHTS_LOGS.first}.zst`, `${FIGHTS_LOGS.stranger}.deaths`, `${FIGHTS_LOGS.stranger}.fights`, `${FIGHTS_LOGS.stranger}.zst`].sort());

      const file = path.join(payloads, derived()[0]);
      const before = [fs.readFileSync(file), fs.statSync(file).mtimeMs];
      expectEqual("exit code of the export with nothing new", exportSite(ctx, s).code, 0);
      expectEqual("the fight payload is not written again", [fs.readFileSync(file).equals(before[0]), fs.statSync(file).mtimeMs], [true, before[1]]);

      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      try {
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const sent = await cli.run("sync", "--character", FIGHTS.name);
        expectEqual(`exit code of the upload (${sent.err})`, sent.code, 0);
        const parts = uploads.parts.filter((part) => part.header[4] === "combatlog");
        expectEqual("combatlog parts of the upload", parts.length, 1);
        expectEqual("the session of the combatlog part", parts[0].header[3], String(FIGHTS_TIMES.session));
        const sentLines = parts[0].text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t"));
        expectEqual("the lines of the combatlog part", sentLines.map((f) => f[1]), all.map((f) => f[1]));
        expectEqual("fight lines in any other part", uploads.parts.filter((part) => part.header[4] !== "combatlog").flatMap((part) => part.text.split("\n").filter((line) => /\tF[TPZSEIDA]\t/.test(line))), []);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    name: "a combat log the game holds open gives, read in steps, the fights of one read of the whole log, and the parser follows the rules of FORMAT.md",
    slow: true,
    async run(ctx) {
      const cold = ctx.site.rulesCold;
      const held = ctx.site.rulesHeld;
      writeFights(cold.wow);
      writeRulesLog(cold.wow);
      expectEqual("exit code of the export of the whole log", exportSite(ctx, cold).code, 0);

      writeFights(held.wow);
      const logs = path.join(held.wow, "_forever_", "Logs");
      fs.mkdirSync(logs, { recursive: true });
      const text = Buffer.from(rulesLog(), "utf8");
      const file = path.join(logs, RULES_LOG);
      const storeOf = (site) => path.join(site.out, "combatlogs", `${RULES_LOG}.fights`);
      const state = (site) => fs.readFileSync(storeOf(site), "utf8").split("\n")[1].split("\t");
      const fd = fs.openSync(file, "w");
      const steps = 9;
      let at = 0;
      try {
        for (let step = 1; step <= steps; step++) {
          const to = Math.floor((text.length * step) / steps);
          fs.writeSync(fd, text, at, to - at);
          at = to;
          expectEqual(`exit code of the export while the game holds the log (step ${step})`, exportSite(ctx, held).code, 0);
          expectEqual(`length and settled flag the store holds while the log grows (step ${step})`, [state(held)[1], state(held)[6]], [String(at), "0"]);
        }
      } finally {
        fs.closeSync(fd);
      }
      expectEqual("exit code of the export of the log the game closed, before it settled", exportSite(ctx, held).code, 0);
      expectEqual("the closed log is not final before it was quiet for the settle time", state(held)[6], "0");
      await sleep(1500);
      expectEqual("exit code of the export after the settle time", exportSiteSettling(ctx, held, 1).code, 0);
      expectEqual("the closed log is final after it was quiet for the settle time", state(held)[6], "1");

      const fightsOf = (site) => fs.readFileSync(storeOf(site), "utf8").split("\n").filter((line) => /^(fight|l)\t/.test(line));
      expectEqual("the fights read in steps are the fights read whole", fightsOf(held), fightsOf(cold));
      expectEqual("the store read in steps is the store read whole", fs.readFileSync(storeOf(held), "utf8"), fs.readFileSync(storeOf(cold), "utf8"));
      const payloads = path.join(cold.out, FIGHTS.name, "payloads");
      expectEqual("the fight payload of the whole read", fs.readdirSync(payloads).filter((name) => name.startsWith("fl-")), [`fl-${FIGHTS.name}.scl`]);
      expectEqual(
        "the fight payload read in steps is the payload read whole",
        readScl(path.join(held.out, FIGHTS.name, "payloads", `fl-${FIGHTS.name}.scl`)),
        readScl(path.join(payloads, `fl-${FIGHTS.name}.scl`)),
      );

      const starts = fightsOf(cold)
        .filter((line) => line.startsWith("fight\t"))
        .map((line) => line.split("\t"))
        .map((f) => [Number(f[1]), f[3]]);
      expectEqual("each fight belongs to the character its own segment shows, across a relog, and none comes from a segment without advanced logging or of another version", starts, RULES_FIGHTS);

      const all = readScl(path.join(payloads, `fl-${FIGHTS.name}.scl`)).split("\n").slice(1).filter(Boolean).map((line) => line.split("\t"));
      const code = (name) => all.filter((f) => f[1] === name);
      expectEqual("fights of the character", code("FT").length, 3);
      expectEqual("no line names the character of the other segment", all.filter((f) => f.some((x) => x.includes(FIGHTS.stranger))), []);
      expectEqual("a creature that died just after its last hit, and a hostile creature a pet of the group owns", code("FE").map((f) => f.slice(2, 6).join(",")), [`1,${2001},2,2`, `2,${2001},1,1`, `3,${2001},1,1`]);
      expectEqual("the level of the mage is the first one each fight shows", code("FP").filter((f) => f[5] === FIGHTS.name).map((f) => f[8]), ["60", "61", "61"]);
      expectEqual("every spell row names a spell by number", code("FS").filter((f) => !/^\d+$/.test(f[6])), []);
      expectEqual("a spell that only missed has no amount", code("FS").filter((f) => f[6] === "116").map((f) => f[7]), [""]);
      expectEqual("environmental damage is a hit of the death and no spell row", [code("FD").map((f) => f.at(-1)), code("FS").filter((f) => f[6] === "" || /Falling/.test(f.join(" "))).length], [["Falling:400"], 0]);
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "the upload part of a session changes when its combat log arrives and carries the kill places",
    async run(ctx) {
      const s = ctx.site.combatUp;
      writeCombat(s.wow);
      expectEqual("exit code of the export", exportSite(ctx, s).code, 0);
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      try {
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const first = await cli.run("sync", "--character", COMBAT.name);
        expectEqual(`exit code of the upload before the log (${first.err})`, first.code, 0);
        const held = manifests()[0].ids;
        const kpLines = () => uploads.parts.flatMap((part) => part.text.split("\n").filter((line) => /\tKP\t/.test(line)));
        expectEqual("kill places in the parts before the log", kpLines().length, 1);
        uploads.parts.length = 0;

        writeCombatLog(s.wow, "all");
        expectEqual("exit code of the export after the log", exportSite(ctx, s).code, 0);
        const second = await cli.run("sync", "--character", COMBAT.name);
        expectEqual(`exit code of the upload after the log (${second.err})`, second.code, 0);
        const now = manifests().at(-1).ids;
        expectEqual("parts the manifest after the log has that the first lacked", now.filter((id) => !held.includes(id)).length > 0, true);
        const combat = uploads.parts.filter((part) => part.header[4] === "combat").flatMap((part) => part.text.split("\n").slice(1).filter((line) => /\tKP\t/.test(line)).map((line) => line.split("\t").slice(1).join("\t").replace(/\t+$/, "")));
        const expected = [["KP", 1000, DEADMINES, 10000, 8000, 1500].join("\t"), ...COMBAT_KILLS.filter((k) => k.place).map((k) => ["KP", k.npc, GNOMEREGAN, k.spot.x * 10, k.spot.y * 10].join("\t"))];
        expectEqual("the kill places in the combat parts after the log", combat.sort(), expected.sort());
        const named = new Set(uploads.parts.flatMap((part) => part.text.split("\n").map((line) => line.split("\t")).filter((f) => f[1] === "N").map((f) => `${f[2]} ${f[3]}`)));
        const wanted = [...new Set(COMBAT_KILLS.filter((k) => k.place && COMBAT_CACHE[k.npc]).map((k) => `${k.npc} ${COMBAT_CACHE[k.npc]}`))];
        expectEqual("kill place creatures the invented cache names", wanted.length > 0, true);
        expectEqual("the creatures of the kill places that the upload does not name", wanted.filter((n) => !named.has(n)), []);
        const sessions = new Set(uploads.parts.filter((part) => part.header[4] === "combat").map((part) => part.header[3]));
        expectEqual("the session of the combat parts", [...sessions], [String(COMBAT.sessions[0].start)]);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "an upload carries the skills header line in the professions part and in no other",
    async run(ctx) {
      const s = ctx.site.upload;
      writeTrades(s.wow, ctx.now);
      expectEqual("exit code of the export", exportSite(ctx, s).code, 0);
      const uploads = await listenUploads();
      const settings = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      const env = { ...process.env, SCARLET_UPLOAD_CRED: `Scarlet e2e ${process.pid}` };
      const upload = (...args) =>
        new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", ...args, "--out", s.out, "--settings", settings], { env, timeout: 60_000, windowsHide: true });
          const said = { code: null, out: "", err: "" };
          child.stdout.on("data", (piece) => (said.out += piece));
          child.stderr.on("data", (piece) => (said.err += piece));
          child.on("close", (code) => done({ ...said, code }));
        });
      try {
        expectEqual("exit code of turning uploading on", (await upload("set", "--enable", "--server", uploads.url)).code, 0);
        const sent = await upload("sync", "--character", upgraded(ctx.now).name);
        expectEqual(`exit code of the upload (${sent.err})`, sent.code, 0);
        expectMatch("the upload", sent.out, /\d+ parts of 2 sessions/);
      } finally {
        await upload("forget-identity");
        uploads.server.close();
      }
      const grouped = uploads.parts.map((text) => ({ group: text.split("\n")[0].split("\t")[4], lines: text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t").slice(1)) }));
      const headers = (group) => grouped.filter((part) => part.group === group).flatMap((part) => part.lines.filter(([code]) => code === "SV"));
      expectEqual("the skills header lines in the professions parts", headers("professions").sort(), [["SV", "Professions", "0", ""], ["SV", "Professions", "1", ""], ["SV", "Weapon Skills", "0", "6"], ["SV", "Weapon Skills", "0", "6"]].sort());
      expectEqual("skills header lines in any other part", grouped.filter((part) => part.group !== "professions").flatMap((part) => part.lines.filter(([code]) => code === "SV")), []);
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "an upload names the creatures, objects, spells and items the client's caches know and the recording does not, and says once what kind of creature each one the player met is, only from groups that are on",
    async run(ctx) {
      const s = ctx.site.cached;
      const { name } = cached(ctx.now);
      writeCached(s.wow, ctx.now);
      const exported = exportSite(ctx, s);
      expectEqual(`exit code of the export (${exported.err})`, exported.code, 0);
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      let first = 0;
      try {
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const sent = await cli.run("sync", "--character", name);
        expectEqual(`exit code of the upload (${sent.err})`, sent.code, 0);
        first = uploads.parts.length;
        expectEqual("exit code of turning the combat group off", (await cli.run("set", "--group", "combat=off")).code, 0);
        const again = await cli.run("sync", "--character", name);
        expectEqual(`exit code of the upload without combat (${again.err})`, again.code, 0);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
      const fieldsOf = (parts) => parts.flatMap((part) => part.text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t").slice(1)));
      const reader = (lines) => (code) => lines.filter(([c]) => c === code).map((fields) => fields.slice(1).map(String));
      const of = reader(fieldsOf(uploads.parts.slice(0, first)));
      expectEqual(
        "the creature names sent, the boar's in both of its sessions",
        of("N").sort(),
        [
          [String(CACHED.boar), "Cache Boar"],
          [String(CACHED.boar), "Cache Boar"],
          [String(CACHED.humanoid), "Cache Humanoid"],
          [String(CACHED.named), "Own Name"],
          [String(CACHED.pinned), "Cache Pinned"],
          [String(CACHED.incubus), "Cache Incubus"],
          [String(CACHED.ally), "Cache Ally"],
          [String(CACHED.threat), "Cache Threat"],
          [String(CACHED.typedLater), "Cache Typed Later"],
          [String(CACHED.typedLater), "Cache Typed Later"],
        ].sort(),
      );
      expectEqual("the object names sent", of("ON"), [[String(CACHED.object), "Cache Chest"]]);
      expectEqual("the spell names sent", of("SN"), [[String(CACHED.spell), "Cache Bolt"]]);
      expectEqual("the item names sent", of("IN"), [[String(CACHED.item), "Cache Ore"]]);
      const own = [String(CACHED.humanoid), "5", "elite", "Humanoid", "7", "", ""];
      const ownLater = [String(CACHED.typedLater), "9", "normal", "Beast", "1", "", ""];
      expectEqual(
        "the creature sightings sent: the sessions' own, and one for each creature the player killed that no session types, none for a map pin or a party member's kill",
        of("NS").map((fields) => fields.slice(0, 7)).sort(),
        [
          [String(CACHED.boar), "", "elite", "Beast", "1", "Boar", "5"],
          own,
          ownLater,
          [String(CACHED.named), "", "rareelite", "Humanoid", "7", "", ""],
          [String(CACHED.incubus), "", "normal", "Demon", "3", "Incubus", "302"],
          [String(CACHED.threat), "", "normal", "Undead", "6", "", ""],
        ].sort(),
      );
      const quiet = reader(fieldsOf(uploads.parts.slice(first)));
      expectEqual("the creature sightings sent with the combat group off", quiet("NS").map((fields) => fields.slice(0, 7)), [own]);
      expectEqual(
        "the creature names sent with the combat group off",
        quiet("N").sort(),
        [
          [String(CACHED.humanoid), "Cache Humanoid"],
          [String(CACHED.pinned), "Cache Pinned"],
          [String(CACHED.typedLater), "Cache Typed Later"],
        ].sort(),
      );
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "the addon's own errors are exported, uploaded in a part of the errors group that holds only them, and stay home while the group is off",
    async run(ctx) {
      const s = ctx.site.faulted;
      const { name, sessions } = faulted(ctx.now);
      writeFaulted(s.wow, ctx.now);
      const exported = exportSite(ctx, s);
      expectEqual(`exit code of the export (${exported.err})`, exported.code, 0);
      const shown = read(path.join(s.out, name, "scarlet.txt")).split("\n").filter((line) => /\sER\s/.test(line));
      expectEqual("the ER lines of the exported text", shown.length, FAULTS.length);
      expectMatch("the first ER line of the exported text", shown[0], /attempt to index field 'hud' \(a nil value\)/);
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      const erLines = (part) => part.text.split("\n").filter((line) => /\tER\t/.test(line));
      try {
        expectEqual("exit code of turning uploading on with errors off", (await cli.run("set", "--enable", "--server", uploads.url, "--group", "errors=off")).code, 0);
        const off = await cli.run("sync", "--character", name);
        expectEqual(`exit code of the upload with errors off (${off.err})`, off.code, 0);
        expectEqual("the groups of the manifest with errors off that name errors", manifests()[0].groups.filter((g) => g === "errors"), []);
        expectEqual("ER lines sent with errors off", uploads.parts.flatMap(erLines), []);
        expectEqual("parts of the errors group sent with errors off", uploads.parts.filter((p) => p.header[4] === "errors").length, 0);
        uploads.calls.length = 0;
        uploads.parts.length = 0;

        expectEqual("exit code of turning errors on", (await cli.run("set", "--group", "errors=on")).code, 0);
        const on = await cli.run("sync", "--character", name);
        expectEqual(`exit code of the upload with errors on (${on.err})`, on.code, 0);
        expectEqual("the errors group in the manifest with errors on", manifests()[0].groups.filter((g) => g === "errors"), ["errors"]);
        expectEqual("the groups of the parts sent once errors are on", uploads.parts.map((p) => p.header[4]), ["errors"]);
        const [part] = uploads.parts;
        expectEqual("the name and session in the header of the errors part", part.header.slice(2, 4), [name, String(sessions[0].start)]);
        expectEqual("the lines of the errors part", part.text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t").slice(1)), FAULTS.map(([, ...fields]) => fields.map(String)));
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "an upload sends other players' names as the game wrote them, with no pseudonym lines, and sends nothing again once they are held",
    async run(ctx) {
      const s = ctx.site.strangers;
      writeWow(s.wow);
      expectEqual("exit code of the export", exportSite(ctx, s).code, 0);
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      try {
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const sent = await cli.run("sync", "--character", CHARACTERS[0].name);
        expectEqual(`exit code of the upload (${sent.err})`, sent.code, 0);
        const lines = uploads.parts.flatMap((part) => part.text.split("\n").slice(1).filter(Boolean).map((line) => line.split("\t").slice(1)));
        expectEqual("the loot trade partners sent", lines.filter(([code]) => code === "LT").map((fields) => fields[2]), ["Fixture Stranger", "Fixture Stranger"]);
        expectEqual("the pseudonym lines sent", lines.filter(([code]) => code === "pn"), []);
        expectEqual("the fields that start with a pseudonym mark", lines.flat().filter((field) => /^~/.test(field)), []);
        const [manifest] = manifests();
        expectEqual("the parts sent against the parts of the manifest", uploads.parts.length, manifest.ids.length);
        uploads.calls.length = 0;
        uploads.parts.length = 0;
        expectEqual("exit code of the upload that follows", (await cli.run("sync", "--character", CHARACTERS[0].name)).code, 0);
        expectEqual("the parts sent again for the same history", uploads.parts.length, 0);
        expectEqual("the ids of the second manifest", manifests()[0].ids, manifest.ids);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    name: "a haul's sales are credited to the session it was looted or crafted in, and the sales add up to the copper",
    run(ctx) {
      const s = ctx.site.sales;
      writeSales(s.wow, ctx.now);
      expectEqual("exit code of the export", exportSite(ctx, s).code, 0);
      const report = scarlet(ctx, "sales", "--out", s.out);
      expectEqual(`exit code of sales (${report.err})`, report.code, 0);
      expectMatch(
        "the sales report",
        report.out,
        /Sales-Fixture\s+sales\s+4 auction, 2 vendor, 0 auction notices without money\s+total\s+0g 62s 55c\s+attributed\s+0g 57s 80c\s+unattributed\s+0g 04s 75c\s+conservation exact\s+sold in the session it came from 0g 02s 00c\s+session .* sold later 0g 44s 80c \(auction 0g 41s 80c, vendor 0g 03s 00c\), 0 unsold\s+session .* sold later 0g 11s 00c \(auction 0g 09s 00c, vendor 0g 02s 00c\), 0 unsold/,
      );
      const recaps = JSON.parse(read(path.join(s.out, "Sales-Fixture", "recaps.json")));
      expectEqual("the sessions of the recaps", recaps.length, 3);
      expectEqual("sold later by session, newest first", recaps.map((r) => r.sold_later ?? null), [null, { auction: 900, held: 0, vendor: 200 }, { auction: 4180, held: 0, vendor: 300 }]);
      const lua = read(path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Recaps.lua"));
      expectMatch("sold_later in Recaps.lua", lua, /sold_later=\{[^}]*auction=4180[^}]*\}/);
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "a renamed character keeps its history under the new name, uploads with its GUID and the part ids the server holds, and leaves nothing behind for the old name",
    async run(ctx) {
      const s = ctx.site.renamed;
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      try {
        const starts = writeRenamed(s.wow, "before", ctx.now);
        const first = exportSite(ctx, s);
        expectEqual("exit code of the first export", first.code, 0);
        expectMatch("the first export", first.out, new RegExp(`${RENAME.before}: 2 chunks`));
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const one = await cli.run("sync");
        expectEqual(`exit code of the first upload (${one.err})`, one.code, 0);
        expectEqual("the characters of the first manifests", manifests().map((m) => m.character), [RENAME.before]);
        expectEqual("the GUID of the first manifest", manifests()[0].guid, RENAME.guid);
        const held = manifests()[0].ids;
        expectEqual("the parts the first upload sent", uploads.parts.length, held.length);
        expectEqual("the names in the headers of the parts the first upload sent", [...new Set(uploads.parts.map((p) => p.header[2]))], [RENAME.before]);
        const groups = new Set(uploads.parts.map((p) => p.header[4]));
        expectEqual("the groups of the first upload that come from The Fishing Log", ["fishing", "counts"].filter((g) => groups.has(g)), ["fishing", "counts"]);
        uploads.calls.length = 0;
        uploads.parts.length = 0;

        writeRenamed(s.wow, "after", ctx.now);
        const second = exportSite(ctx, s);
        expectEqual("exit code of the export after the rename", second.code, 0);
        expectMatch("the export after the rename", second.out, new RegExp(`${RENAME.after}: renamed from ${RENAME.before}`));
        expectMatch("the export after the rename", second.out, new RegExp(`${RENAME.after}: 1 chunks`));
        expectEqual("the folders of the data folder", characterFolders(s), [RENAME.after]);
        expectEqual("the names the payloads carry", [...new Set(payloadHeaders(path.join(s.out, RENAME.after, "payloads")))].sort(), [RENAME.after, RENAME.before].sort());
        for (const dir of ["fishing", "counts", "imports"]) {
          const files = path.join(s.out, RENAME.after, dir, "payloads");
          if (fs.existsSync(files)) expectEqual(`the names the ${dir} payloads carry`, payloadHeaders(files), payloadHeaders(files).map(() => RENAME.before));
        }
        const fishingDir = path.join(s.out, RENAME.after, "fishing", "payloads");
        const frozen = `fishing-${RENAME.before}.scl`;
        const fishingFiles = () => fs.readdirSync(fishingDir).filter((f) => f.endsWith(".scl")).sort();
        const fishingBytes = () => fs.readFileSync(path.join(fishingDir, frozen));
        const firstEra = fishingBytes();
        expectEqual("the fishing files while the new Fishing Log file is empty", fishingFiles(), [frozen]);
        expectEqual("the Fishing Log lines kept while the new Fishing Log file is empty", zlib.zstdDecompressSync(firstEra).toString().split("\n").filter((l) => /\tJR\t/.test(l)).length, 1);
        expectEqual("the book of renames", JSON.parse(read(path.join(s.out, "characters.json"))).renamed, { [RENAME.before]: RENAME.after });
        expectEqual("the character the upload state holds", Object.keys(JSON.parse(read(path.join(s.out, "upload-state.json"))).characters), [RENAME.after]);
        const again = exportSite(ctx, s);
        expectMatch("a second export after the rename", again.out, /no new chunks/);
        expectEqual("the folders after a second export", characterFolders(s), [RENAME.after]);

        const two = await cli.run("sync");
        expectEqual(`exit code of the upload after the rename (${two.err})`, two.code, 0);
        expectEqual("the requests of the upload after the rename that name a character", uploads.calls.filter((c) => c.character).map((c) => [c.route, c.character]), [["/upload/sync", RENAME.after], ["/upload/manifest", RENAME.after]]);
        expectEqual("requests that remove anything", uploads.calls.filter((c) => c.method === "DELETE"), []);
        const [manifest] = manifests();
        expectEqual("the GUID of the manifest after the rename", manifest.guid, RENAME.guid);
        expectEqual("the old name the website was told about", manifest.renamedFrom, RENAME.before);
        expectEqual("the ids of the first upload that the manifest after the rename lacks", held.filter((id) => !manifest.ids.includes(id)), []);
        expectEqual("the session and name of each part sent after the rename", [...new Set(uploads.parts.map((p) => p.header.slice(2, 4).join(" ")))], [`${RENAME.after} ${starts[2]}`]);
        expectEqual("parts sent after the rename", uploads.parts.length, manifest.ids.length - held.length);
        const listed = manifest.ids;
        uploads.calls.length = 0;
        uploads.parts.length = 0;

        writeRenamed(s.wow, "taken", ctx.now);
        const taken = exportSite(ctx, s);
        expectEqual(`exit code of the export after a new character took the old name (${taken.err})`, taken.code, 0);
        expectEqual("the fishing files after a new character took the old name", fishingFiles(), [frozen]);
        expectEqual("the old Fishing Log file after a new character took the old name, byte for byte", fishingBytes().equals(firstEra), true);
        const three = await cli.run("sync");
        expectEqual(`exit code of the upload after a new character took the old name (${three.err})`, three.code, 0);
        expectEqual("requests that remove anything after a new character took the old name", uploads.calls.filter((c) => c.method === "DELETE"), []);
        const renamedManifest = manifests().find((m) => m.character === RENAME.after);
        expectEqual("the ids the renamed character's manifest stopped listing after a new character took the old name", listed.filter((id) => !renamedManifest.ids.includes(id)), []);
        expectEqual("manifests of the old name, which has no data of its own yet", manifests().filter((m) => m.character === RENAME.before), []);

        const report = scarlet(ctx, "sales", "--out", s.out);
        expectEqual(`exit code of sales (${report.err})`, report.code, 0);
        expectMatch("the sales report", report.out, new RegExp(`${RENAME.after}\\s+sales\\s+4 auction, 2 vendor, 0 auction notices without money\\s+total\\s+0g 62s 55c\\s+attributed\\s+0g 57s 80c\\s+unattributed\\s+0g 04s 75c\\s+conservation exact`));
        expectNoMatch("the sales report", report.out, new RegExp(RENAME.before));
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "a rename the app never saw is followed through the names the addon lists, and the chunks that went out are not exported again",
    async run(ctx) {
      const s = ctx.site.renamedWas;
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      try {
        const starts = writeRenamed(s.wow, "before", ctx.now, { guid: false });
        expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
        expectEqual("the book of renames before the rename", fs.existsSync(path.join(s.out, "characters.json")), false);
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        expectEqual("exit code of the first upload", (await cli.run("sync")).code, 0);
        const held = manifests()[0].ids;
        uploads.calls.length = 0;
        uploads.parts.length = 0;

        writeRenamed(s.wow, "after", ctx.now);
        const marks = readState(s);
        const { key } = storeMarks(s, RENAME.account);
        delete marks[`${key}#qt`];
        fs.writeFileSync(stateFile(s), JSON.stringify(marks, null, 2) + "\n");
        const second = exportSite(ctx, s);
        expectEqual("exit code of the export after the rename", second.code, 0);
        expectMatch("the export after the rename", second.out, new RegExp(`${RENAME.after}: renamed from ${RENAME.before}`));
        expectMatch("the export after the rename", second.out, new RegExp(`${RENAME.after}: 1 chunks`));
        expectEqual("the folders of the data folder", characterFolders(s), [RENAME.after]);
        expectEqual("the payload files of the new name", fs.readdirSync(path.join(s.out, RENAME.after, "payloads")).filter((f) => f.endsWith(".scl")).length, 2);
        expectEqual("the name that holds the GUID", JSON.parse(read(path.join(s.out, "characters.json"))).guids[RENAME.guid].name, RENAME.after);

        expectEqual(`exit code of the upload after the rename`, (await cli.run("sync")).code, 0);
        const [manifest] = manifests();
        expectEqual("the character the manifest names", manifest.character, RENAME.after);
        expectEqual("the GUID of the manifest", manifest.guid, RENAME.guid);
        expectEqual("the ids of the first upload that the manifest lacks", held.filter((id) => !manifest.ids.includes(id)), []);
        expectEqual("the parts of the session recorded after the rename, and only one set of them", uploads.parts.filter((p) => p.header[3] === String(starts[2])).length, manifest.ids.length - held.length);
        expectEqual("the name in the header of the session recorded after the rename", [...new Set(uploads.parts.filter((p) => p.header[3] === String(starts[2])).map((p) => p.header[2]))], [RENAME.after]);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "a rename whose folder could not move leaves the GUID where it was, keeps recording under the old name, and moves on the next export",
    async run(ctx) {
      const s = ctx.site.renamedStuck;
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      const manifests = () => uploads.calls.filter((call) => call.route === "/upload/manifest");
      try {
        const starts = writeRenamed(s.wow, "before", ctx.now);
        expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        expectEqual("exit code of the first upload", (await cli.run("sync")).code, 0);
        const held = manifests()[0].ids;
        uploads.calls.length = 0;
        uploads.parts.length = 0;

        writeRenamed(s.wow, "after", ctx.now);
        const stray = path.join(s.out, RENAME.after, "stray.txt");
        fs.mkdirSync(path.dirname(stray), { recursive: true });
        fs.writeFileSync(stray, "in the way\n");
        const stuck = exportSite(ctx, s);
        expectEqual("exit code of the export that cannot move the folder", stuck.code, 0);
        expectNoMatch("the export that cannot move the folder", stuck.out, /renamed from/);
        const book = JSON.parse(read(path.join(s.out, "characters.json")));
        expectEqual("the name that holds the GUID", book.guids[RENAME.guid].name, RENAME.before);
        expectEqual("the renames followed", book.renamed ?? {}, {});
        expectEqual("the folders of the data folder", characterFolders(s), [RENAME.before]);
        expectEqual("the character the upload state holds", Object.keys(JSON.parse(read(path.join(s.out, "upload-state.json"))).characters), [RENAME.before]);

        fs.rmSync(stray);
        const moved = exportSite(ctx, s);
        expectEqual("exit code of the next export", moved.code, 0);
        expectMatch("the next export", moved.out, new RegExp(`${RENAME.after}: renamed from ${RENAME.before}`));
        expectEqual("the folders of the data folder after the move", characterFolders(s), [RENAME.after]);
        expectEqual("the name that holds the GUID after the move", JSON.parse(read(path.join(s.out, "characters.json"))).guids[RENAME.guid].name, RENAME.after);
        expectEqual("the character the upload state holds after the move", Object.keys(JSON.parse(read(path.join(s.out, "upload-state.json"))).characters), [RENAME.after]);

        expectEqual("exit code of the upload after the move", (await cli.run("sync")).code, 0);
        const [manifest] = manifests();
        expectEqual("the character the manifest names", manifest.character, RENAME.after);
        expectEqual("the GUID of the manifest", manifest.guid, RENAME.guid);
        expectEqual("the ids of the first upload that the manifest lacks", held.filter((id) => !manifest.ids.includes(id)), []);
        expectEqual("the session and name of each part sent after the move", [...new Set(uploads.parts.map((p) => p.header.slice(2, 4).join(" ")))], [`${RENAME.before} ${starts[2]}`]);
        expectEqual("parts sent after the move", uploads.parts.length, manifest.ids.length - held.length);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "a character switched off for upload stays off under its new name",
    async run(ctx) {
      const s = ctx.site.renamedOff;
      const uploads = await listenRenames();
      const cli = uploadCli(ctx, s);
      try {
        writeRenamed(s.wow, "before", ctx.now);
        expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url, "--set-character", `${RENAME.before}=off`)).code, 0);
        writeRenamed(s.wow, "after", ctx.now);
        expectEqual("exit code of the export after the rename", exportSite(ctx, s).code, 0);
        const sent = await cli.run("sync");
        expectEqual(`exit code of the upload (${sent.err})`, sent.code, 0);
        expectEqual("requests that name a character", uploads.calls.filter((c) => c.character), []);
        expectEqual("the upload choices in the settings", JSON.parse(read(cli.settings)).upload.characters, { [RENAME.after]: false });
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    name: "a character whose new name exported before the rename was seen is shown as one character, and the GUID settles under the new name",
    async run(ctx) {
      const s = ctx.site.splitSeen;
      writeSplit(s.wow, "before", ctx.now, { guid: true });
      expectEqual("exit code of the first export", exportSite(ctx, s).code, 0);
      writeSplit(s.wow, "after", ctx.now);
      const marks = readState(s);
      const { key } = storeMarks(s, SPLIT.account);
      delete marks[`${key}#qt`];
      fs.writeFileSync(stateFile(s), JSON.stringify(marks, null, 2) + "\n");
      expectEqual("exit code of the export that sees the new name before the rename", exportSite(ctx, s).code, 0);
      expectEqual("the folders after the new name exported", characterFolders(s), [SPLIT.before, SPLIT.after]);

      writeSplit(s.wow, "after", ctx.now, { guid: true, was: true });
      const seen = exportSite(ctx, s);
      expectEqual("exit code of the export that sees the rename", seen.code, 0);
      expectMatch("the export that sees the rename", seen.out, new RegExp(`${SPLIT.after}: joined ${SPLIT.before}`));
      const book = JSON.parse(read(path.join(s.out, "characters.json")));
      expectEqual("the names joined", book.joined, { [SPLIT.before]: SPLIT.after });
      expectEqual("the name that holds the GUID", book.guids[SPLIT.guid].name, SPLIT.after);
      expectEqual("the folders, each kept for its own uploads", characterFolders(s), [SPLIT.before, SPLIT.after]);
      const again = exportSite(ctx, s);
      expectEqual("exit code of the next export", again.code, 0);
      expectNoMatch("the next export", again.out, /joined|renamed from/);

      expectEqual("exit code of separating the joined name", scarlet(ctx, "separate", SPLIT.before, "--out", s.out).code, 0);
      const apart = exportSite(ctx, s);
      expectEqual("exit code of the export after separating", apart.code, 0);
      expectNoMatch("the export after separating", apart.out, /joined/);
      expectEqual("the names joined after separating and exporting", JSON.parse(read(path.join(s.out, "characters.json"))).joined ?? {}, {});

      expectEqual("exit code of joining the new name into the old one", scarlet(ctx, "join", SPLIT.after, SPLIT.before, "--out", s.out).code, 0);
      const back = exportSite(ctx, s);
      expectEqual("exit code of the export after joining the other way", back.code, 0);
      expectMatch("the digest after joining the other way", back.out, /digest: 1 character/);
      expectEqual("the names joined the other way after an export", JSON.parse(read(path.join(s.out, "characters.json"))).joined, { [SPLIT.after]: SPLIT.before });
    },
  },
  {
    lane: "cli",
    name: "join and separate write and remove the joined name, and refuse a cycle, a self-join and an unknown name",
    run(ctx) {
      const s = ctx.site.joinCmd;
      const joined = () => JSON.parse(read(path.join(s.out, "characters.json"))).joined ?? {};
      const addon = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      fs.mkdirSync(path.dirname(addon), { recursive: true });
      writeSplit(s.wow, "before", ctx.now);
      expectEqual("exit code of the export before the rename", exportSite(ctx, s).code, 0);
      writeSplit(s.wow, "after", ctx.now, { guid: true });
      expectEqual("exit code of the export after the rename", exportSite(ctx, s).code, 0);
      expectEqual("the folders after the rename", characterFolders(s), [SPLIT.before, SPLIT.after]);
      expectEqual("the joined names before joining", joined(), {});

      const join = scarlet(ctx, "join", SPLIT.before, SPLIT.after, "--out", s.out);
      expectEqual(`exit code of join (${join.err})`, join.code, 0);
      expectMatch("the join message", join.out, new RegExp(`${SPLIT.before} is shown as ${SPLIT.after}`));
      expectEqual("the joined names after joining", joined(), { [SPLIT.before]: SPLIT.after });
      expectMatch("Digest.lua before the next export names the old name", read(path.join(addon, "Digest.lua")), new RegExp(`\\["${SPLIT.before}"\\]=\\{`));
      expectEqual("exit code of the export after joining", exportSite(ctx, s).code, 0);
      const digest = read(path.join(addon, "Digest.lua"));
      expectMatch("Digest.lua says which name is shown as which", digest, new RegExp(`joined = \\{\\s*\\["${SPLIT.before}"\\]="${SPLIT.after}",?\\s*\\}`));
      expectNoMatch("Digest.lua lists the old name as a character", digest, new RegExp(`\\["${SPLIT.before}"\\]=\\{`));
      expectMatch("Digest.lua lists the shown name as a character", digest, new RegExp(`\\["${SPLIT.after}"\\]=\\{`));

      const cycle = scarlet(ctx, "join", SPLIT.after, SPLIT.before, "--out", s.out);
      if (cycle.code === 0) throw mismatch("exit code of a join that closes a cycle", "not 0", "0");
      const self = scarlet(ctx, "join", SPLIT.after, SPLIT.after, "--out", s.out);
      if (self.code === 0) throw mismatch("exit code of a join into itself", "not 0", "0");
      const unknown = scarlet(ctx, "join", "Nobody-Here", SPLIT.after, "--out", s.out);
      if (unknown.code === 0) throw mismatch("exit code of a join of a name with no folder", "not 0", "0");
      expectEqual("the joined names after the refused joins", joined(), { [SPLIT.before]: SPLIT.after });

      const separate = scarlet(ctx, "separate", SPLIT.before, "--out", s.out);
      expectEqual(`exit code of separate (${separate.err})`, separate.code, 0);
      expectEqual("the joined names after separating", joined(), {});
      expectEqual("the folders after separating", characterFolders(s), [SPLIT.before, SPLIT.after]);

      const back = scarlet(ctx, "join", SPLIT.after, SPLIT.before, "--out", s.out);
      expectEqual(`exit code of a join of the name that holds the GUID into the old name (${back.err})`, back.code, 0);
      expectEqual("exit code of the export after that join", exportSite(ctx, s).code, 0);
      expectEqual("the joined names after an export sees the GUID under the joined name", joined(), { [SPLIT.after]: SPLIT.before });
      expectEqual("exit code of separating it", scarlet(ctx, "separate", SPLIT.after, "--out", s.out).code, 0);
    },
  },
  {
    lane: "app",
    name: "a character renamed before the addon recorded GUIDs counts its gold once after it is combined, and twice again after it is separated",
    slow: true,
    async run(ctx) {
      const s = ctx.site.split;
      fs.mkdirSync(s.home, { recursive: true });
      writeSplit(s.wow, "before", ctx.now);
      expectEqual("exit code of the export before the rename", exportSite(ctx, s).code, 0);
      writeSplit(s.wow, "after", ctx.now, { guid: true });
      expectEqual("exit code of the export after the rename", exportSite(ctx, s).code, 0);
      expectEqual("the folders after the rename", characterFolders(s), [SPLIT.before, SPLIT.after]);
      for (const [name, source, sales] of [[SPLIT.before, "OldSource", 11], [SPLIT.after, "NewSource", 22]]) {
        fs.mkdirSync(path.join(s.out, name, "imports"), { recursive: true });
        fs.writeFileSync(path.join(s.out, name, "imports", "view.json"), JSON.stringify({ sources: [source], sales, sales_copper: sales * 10000 }));
      }
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "characters", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      const roster = async () => JSON.parse(await app.evaluate(`(async () => { const r = await (await import("/bridge.js")).invoke("roster"); return JSON.stringify({ chars: r.chars.map((c) => ({ name: c.name, money: c.money, sessions: c.sessions.length, former: c.former ?? [] })), warband: r.warband }); })()`));
      const call = (cmd, args) => app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke(${js(cmd)}, ${js(args)}); return "ok"; } catch (e) { return String(e); } })()`);
      try {
        await booted(app);
        const split = await roster();
        expectEqual("the characters before combining", split.chars.map((c) => c.name).sort(), [SPLIT.before, SPLIT.after]);
        const balance = split.chars.find((c) => c.name === SPLIT.after).money;
        expectEqual("the old name's balance, counted a second time", split.chars.find((c) => c.name === SPLIT.before).money, balance);

        expectEqual("combining the old name into the new one", await call("join_characters", { former: SPLIT.before, current: SPLIT.after }), "ok");
        const one = await roster();
        expectEqual("the characters after combining", one.chars.map((c) => [c.name, c.former]), [[SPLIT.after, [SPLIT.before]]]);
        expectEqual("the gold of every character after combining", one.chars.reduce((a, c) => a + (c.money ?? 0), 0), balance);
        expectEqual("the sessions of the combined character", one.chars[0].sessions, 3);
        const imported = JSON.parse(await app.evaluate(`(async () => JSON.stringify((await (await import("/bridge.js")).invoke("overview", { ch: ${js(SPLIT.after)} }))?.ov?.imported ?? null))()`));
        expectEqual("the imported history of both folders on the combined character", [imported?.sources, imported?.sales, imported?.sales_copper], [["NewSource", "OldSource"], 33, 330000]);
        expectEqual("the book of joined names", JSON.parse(read(path.join(s.out, "characters.json"))).joined, { [SPLIT.before]: SPLIT.after });
        expectEqual("the folders after combining", characterFolders(s), [SPLIT.before, SPLIT.after]);
        await open(app, "characters", new RegExp(SPLIT.after.split("-")[0]));
        await app.until(`document.querySelectorAll("#body .ch-card").length === 1 && document.querySelector("#body .ch-card .ch-name").textContent === ${JSON.stringify(SPLIT.after.replace("-", " "))}`, "one card, under the new name");

        expectEqual("a second export after combining", exportSite(ctx, s).code, 0);
        expectEqual("the book after a second export", JSON.parse(read(path.join(s.out, "characters.json"))).joined, { [SPLIT.before]: SPLIT.after });

        expectEqual("separating the old name again", await call("separate_character", { former: SPLIT.before }), "ok");
        const two = await roster();
        expectEqual("the characters after separating", two.chars.map((c) => c.name).sort(), [SPLIT.before, SPLIT.after]);
        expectEqual("the book after separating", JSON.parse(read(path.join(s.out, "characters.json"))).joined ?? {}, {});

        const cards = `[...document.querySelectorAll("#body .ch-card")].map((c) => c.querySelector(".ch-name").textContent)`;
        const cardOf = (name) => `[...document.querySelectorAll("#body .ch-card")].find((c) => c.querySelector(".ch-name").textContent === ${js(name)})`;
        const selector = `[...document.querySelectorAll("#char option")].map((o) => o.value)`;
        const shownAs = (name) => name.replace("-", " ");
        await open(app, "characters", new RegExp(shownAs(SPLIT.before)));
        await app.until(`${cards}.length === 2`, "two cards on the Characters page");
        expectEqual("the selector before combining", await app.evaluate(selector), ["", SPLIT.before, SPLIT.after].sort());
        await app.evaluate(`${cardOf(shownAs(SPLIT.before))}.querySelector("[data-combine]").click()`);
        await app.until(`document.querySelector("#body .ch-join [data-join-to]") !== null`, "the Combine picker opens");
        expectEqual("the page after opening the picker", await app.evaluate(`location.hash`), "#characters");
        expectEqual("the characters offered", await app.evaluate(`[...document.querySelectorAll("#body .ch-join option")].map((o) => o.value)`), [SPLIT.after]);
        await app.evaluate(`document.querySelector("#body .ch-join [data-join-to]").value = ${JSON.stringify(SPLIT.after)}; document.querySelector("#body [data-join-go]").click()`);
        await app.until(`${cards}.length === 1`, "one card after Combine");
        expectEqual("the card after Combine", await app.evaluate(cards), [shownAs(SPLIT.after)]);
        expectEqual("the names listed on the combined card", await app.evaluate(`[...${cardOf(shownAs(SPLIT.after))}.querySelectorAll(".ch-former li span")].map((n) => n.textContent)`), [shownAs(SPLIT.before)]);
        await app.until(`${selector}.length === 2`, "the selector lists the combined character once");
        expectEqual("the selector while combined", await app.evaluate(selector), ["", SPLIT.after]);
        expectEqual("the page after Combine", await app.evaluate(`location.hash`), "#characters");
        expectEqual("the book after Combine in the page", JSON.parse(read(path.join(s.out, "characters.json"))).joined, { [SPLIT.before]: SPLIT.after });

        await app.evaluate(`${cardOf(shownAs(SPLIT.after))}.querySelector("[data-separate]").click()`);
        await app.until(`${cards}.length === 2`, "two cards after Separate");
        await app.until(`${selector}.length === 3`, "the selector lists both characters again");
        expectEqual("the page after Separate", await app.evaluate(`location.hash`), "#characters");
        expectEqual("the book after Separate in the page", JSON.parse(read(path.join(s.out, "characters.json"))).joined ?? {}, {});
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "cli",
    name: "a bad invocation fails loudly",
    run(ctx) {
      const unknown = scarlet(ctx, "bogus", "--wow", ctx.site.cli.wow, "--out", ctx.site.cli.out);
      if (unknown.code === 0) throw mismatch("exit code of an unknown command", "not 0", "0");
      expectMatch("the message for an unknown command", unknown.err, /unknown command 'bogus' \(use export, watch, sales or upload\)/);
      const bare = scarlet(ctx);
      expectEqual("exit code with no command", bare.code, 2);
      expectMatch("the usage line", bare.err, /usage: scarlet <export\|watch\|sales\|upload>/);
    },
  },
  {
    lane: "app",
    name: "the app starts",
    async run(ctx) {
      await startApp(ctx);
      const page = await ctx.app.evaluate(
        `({ items: document.querySelectorAll("#nav .item").length, title: document.querySelector("#pagetitle").textContent, ver: document.querySelector("#ver").textContent })`,
      );
      expectEqual("items in the nav", page.items, new Set(Object.values(NAV_SECTION)).size);
      expectNoMatch("the page title", page.title, /^boot:/);
      expectEqual("the version", page.ver, "dev");
    },
  },
  {
    lane: "app",
    name: "the store loaded the recording",
    async run(ctx) {
      const app = running(ctx);
      const store = await appState(app);
      expectEqual("characters in app_state", store.chars, [PROBE, TESTA]);
      expectEqual("sessions in app_state", store.sessions, 3);
      const foot = await app.evaluate(`document.querySelector("#foot").textContent`);
      expectMatch("the foot of the nav", foot, new RegExp(`${CHARACTERS.length} ${CHARACTERS.length === 1 ? "character" : "characters"}`));
      expectMatch("the foot says uploading is off", foot, /Uploading is off/);
    },
  },
  ...VIEWS.map(({ key, hash = key, shows, never }) => ({
    lane: "app",
    name: `${hash} shows the selected character`,
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, key, shows, OTHER_CHARACTER_ONLY.has(key) ? OTHER_CHARACTER : null, hash);
      expectNoMatch(`${hash} shows its empty state`, await app.evaluate(BODY), never);
    },
  })),
  {
    lane: "app",
    name: "the leveling race draws a line per character, a pin per death, gold and experience by source",
    async run(ctx) {
      const app = running(ctx);
      await open(app, "race", /^(?=.*Testa Fixture · 6)(?=.*Probe Lane · 3)/);
      const drawn = await app.evaluate(
        `(() => { const [level, gold] = [...document.querySelectorAll("#body .chart-wrap")]; return { lines: level.querySelectorAll("svg path[stroke-width]").length, pins: level.querySelectorAll(".race-pin").length, goldLines: gold.querySelectorAll("svg path[stroke-width]").length, bars: document.querySelectorAll("#body .race-xp").length, key: document.querySelector("#body .race-key").innerText.replace(/\\s+/g, " ") }; })()`,
      );
      expectEqual("lines in the level chart", drawn.lines, 2);
      expectEqual("death pins in the level chart, a death written twice within 3 seconds as one", drawn.pins, 3);
      expectEqual("lines in the gold chart", drawn.goldLines, 2);
      expectEqual("experience bars", drawn.bars, 2);
      expectNoMatch("the key says no played time is estimated", drawn.key, /estimated|Hardcore/);
      await app.evaluate(`document.querySelector("#body .race-pin").dispatchEvent(new PointerEvent("pointerenter"))`);
      expectMatch("a pin's readout", await app.evaluate(`document.querySelector("#body .chart-readout").textContent`), /^(Testa Fixture|Probe Lane) died at level [36], .* played$/);
      expectEqual("a character cannot be unpicked below two", await app.evaluate(`[...document.querySelectorAll("#body .race-pick .chip")].every((b) => b.disabled === (b.classList.contains("active")))`), true);
      await app.screenshot(path.join(ctx.dir, "race.png"));
      await app.evaluate(`document.querySelector("#body").scrollTop = document.querySelector("#body").scrollHeight`);
      await app.screenshot(path.join(ctx.dir, "race-lower.png"));
      await app.evaluate(`document.querySelector("#body").scrollTop = 0`);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the title bar shows the app's CPU, memory and FPS between the character list and the window buttons, with the details on hover",
    async run(ctx) {
      const app = running(ctx);
      await app.viewport(1280, 840);
      await selectCharacter(app, "");
      const order = await app.evaluate(`[...document.querySelector("header").children].map((el) => el.id || el.className)`);
      expectEqual("character list, counter, window buttons", order.slice(order.indexOf("char"), order.indexOf("char") + 3), ["char", "telemetry", "winctl"]);
      await app.until(`/^\\d+%$/.test(document.querySelector('#telemetry [data-t="cpu"]').textContent) && /^\\d+[MG]$/.test(document.querySelector('#telemetry [data-t="mem"]').textContent)`, "CPU and memory in the title bar", 10000);
      const stats = await app.evaluate(`(async () => (await import("/bridge.js")).invoke("runtime_stats"))()`);
      expectEqual("the app reads its own memory, threads and uptime", stats.resident_bytes > 0 && stats.virtual_bytes > 0 && stats.threads > 0 && stats.uptime_secs >= 0, true);
      await app.until(`/^\\d+$/.test(document.querySelector('#telemetry [data-t="fps"]').textContent)`, "FPS in the title bar", 10000);
      console.log(`  title bar: ${await app.evaluate(`document.querySelector("#telemetry").innerText.replace(/\\s+/g, " ")`)}`);
      const rows = await app.evaluate(`[...document.querySelectorAll("#telemetry-card dt")].map((dt) => dt.textContent)`);
      expectEqual("hover card rows", rows, ["CPU", "Resident Memory", "Virtual Memory", "FPS Average", "FPS Low", "Threads", "Uptime", "Read I/O", "Write I/O"]);
      await app.screenshot(path.join(ctx.dir, "title-bar.png"));
      await app.evaluate(`document.querySelector("#telemetry").focus()`);
      await app.until(`getComputedStyle(document.querySelector("#telemetry-card")).opacity === "1"`, "the hover card", 3000);
      await app.screenshot(path.join(ctx.dir, "title-bar-card.png"));
      await app.evaluate(`document.activeElement.blur()`);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "data health shows a row per character with the overview's recorded time and unrecorded stretches",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await app.evaluate(`location.hash = "overview"`);
      await open(app, "storage", /Data health .*Testa Fixture .*Probe Lane|Data health .*Probe Lane .*Testa Fixture/);
      const call = (command, args = {}) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
      const health = await call("data_health");
      expectEqual("rows in data_health", health.map((r) => r.character).sort(), CHARACTERS.map((c) => c.name).sort());
      for (const row of health) {
        const ov = (await call("overview", { ch: row.character })).ov;
        expectEqual(`${row.character} recorded seconds`, row.recorded_s, ov.recorded);
        expectEqual(`${row.character} stretches not recorded`, row.gaps.length, ov.gaps ?? 0);
        expectEqual(`${row.character} unrecorded seconds`, row.gap_s, ov.gapSecs ?? 0);
      }
      const drawn = await app.evaluate(`({ rows: document.querySelectorAll("#body .dh-row").length, recorded: document.querySelectorAll("#body .dh-rec").length, gaps: document.querySelectorAll("#body .dh-gap").length })`);
      expectEqual("rows drawn", drawn.rows, health.length);
      expectEqual("recorded stretches drawn", drawn.recorded >= health.length, true);
      expectEqual("unrecorded stretches drawn", drawn.gaps, health.reduce((n, r) => n + r.gaps.length, 0));
      expectEqual("a recorded stretch says when and how long", await app.evaluate(`/^Recorded .* to .* \\(.+\\)$/.test(document.querySelector("#body .dh-rec").title)`), true);
      await app.evaluate(`document.querySelector("#body .dh").scrollIntoView()`);
      await app.screenshot(path.join(ctx.dir, "data-health.png"));
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "backups: a zip of the data folder and settings on request, automatically when due, only the newest kept, and a diagnostic file without secrets",
    async run(ctx) {
      const app = running(ctx);
      const settingsFile = path.join(ctx.site.app.home, "settings.json");
      const original = read(settingsFile);
      const folder = path.join(ctx.dir, "backups");
      const call = (command, args = {}) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
      const view = (v) => v.items.map((i) => i.name);
      const outFiles = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).length;

      expectEqual("backups are off by default", (await call("backup_get")).backup, null);
      expectEqual("backing up before choosing a folder says so", await app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke("backup_now"); return "ok"; } catch (e) { return String(e); } })()`), "Choose a folder for backups first.");
      const set = await call("backup_set", { folder, auto: false });
      expectEqual("defaults after choosing a folder", [set.backup.keep, set.backup.every_days, set.backup.auto, set.items.length], [10, 1, false, 0]);
      const refuse = (args) => app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke("backup_set", ${js(args)}); return "saved"; } catch (e) { return String(e); } })()`);
      for (const inside of [ctx.site.app.out, path.join(ctx.site.app.out, "later"), ctx.site.app.out.toUpperCase()]) {
        expectEqual(`a backup folder in the data folder is refused: ${inside}`, await refuse({ folder: inside }), "Choose a folder outside the data folder.");
      }
      expectEqual("the refused folders were not made or saved", [fs.existsSync(path.join(ctx.site.app.out, "later")), (await call("backup_get")).backup.folder], [false, folder]);
      const stale = path.join(folder, "Scarlet-backup-20200101-000000.zip.part");
      const unrelated = path.join(folder, "notes.zip.part");
      fs.writeFileSync(stale, "half");
      fs.writeFileSync(unrelated, "mine");

      await app.evaluate(`location.hash = "overview"`);
      await open(app, "storage", /Backups .*Back up now .*No backups in this folder yet/);
      await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Back up now").click()`);
      await app.until(`document.querySelectorAll("#body [data-backup]").length === 1`, "the backup list shows the new backup");
      expectEqual("a backup removes the stale part files it left and only those", [fs.existsSync(stale), fs.existsSync(unrelated)], [false, true]);
      fs.unlinkSync(unrelated);
      const first = view(await call("backup_get"));
      expectMatch("the backup's name", first[0], /^Scarlet-backup-\d{8}-\d{6}\.zip$/);
      const made = zipEntries(path.join(folder, first[0]));
      const names = [...made.keys()];
      expectEqual("the zip holds out/ and settings.json", [names.includes("out/"), names.includes("settings.json")], [true, true]);
      expectEqual("every data file is in the zip", names.filter((n) => !n.endsWith("/")).length - 1, outFiles(ctx.site.app.out));
      expectEqual("the zip does not hold backups", names.some((n) => n.includes("Scarlet-backup-")), false);
      expectMatch("the zip's settings", made.get("settings.json").toString(), /"backup"/);
      await app.evaluate(`document.querySelector("#body").scrollTop = document.querySelector("#body").scrollHeight`);
      await app.screenshot(path.join(ctx.dir, "backups.png"));
      await app.evaluate(`document.querySelector("#body").scrollTop = 0`);

      const aged = JSON.parse(read(settingsFile));
      aged.backup.last_ms = 1;
      fs.writeFileSync(settingsFile, JSON.stringify(aged));
      await call("backup_set", { auto: true });
      let listed = [];
      for (let i = 0; i < 300 && listed.length < 2; i++) {
        await sleep(50);
        const v = await call("backup_get");
        listed = v.running ? [] : view(v);
      }
      expectEqual("an overdue automatic backup is made without a request", listed.length, 2);
      expectEqual("the automatic backup is newer", listed[1], first[0]);
      await app.until(`document.querySelectorAll("#body [data-backup]").length === 2`, "the open Backups section lists the automatic backup without a reload");
      const spaced = await call("backup_set", { everyDays: 7 });
      expectEqual("how often is saved", spaced.backup.every_days, 7);
      expectEqual("a recent automatic backup is not repeated", spaced.items.length, 2);

      const kept = await call("backup_set", { keep: 1 });
      expectEqual("keep is saved", kept.backup.keep, 1);
      const after = await call("backup_now");
      expectEqual("only the newest backup is kept", view(after).length, 1);
      expectEqual("the newest is the one just made", after.items[0].name > listed[0], true);
      fs.writeFileSync(path.join(folder, "notes.txt"), "mine");
      await call("backup_now");
      expectEqual("files that are not backups are left alone", fs.existsSync(path.join(folder, "notes.txt")), true);

      const named = path.join(ctx.site.app.out, "Scarlet-backup-20200101-000000.zip");
      fs.writeFileSync(named, "not a backup");
      const withNamed = view(await call("backup_now"));
      fs.unlinkSync(named);
      expectEqual("a file in the data folder named like a backup is not zipped", [...zipEntries(path.join(folder, withNamed[0])).keys()].some((n) => n.includes("Scarlet-backup-")), false);

      const hand = JSON.parse(read(settingsFile));
      hand.backup.keep = 0;
      fs.writeFileSync(settingsFile, JSON.stringify(hand));
      await call("backup_set", { auto: false });
      expectEqual("a hand-edited keep of 0 is read as it is", (await call("backup_get")).backup.keep, 0);
      const zero = view(await call("backup_now"));
      expectEqual("a keep of 0 still keeps the backup just made", [zero.length, zero[0] !== withNamed[0]], [1, true]);
      await call("backup_set", { keep: 1 });

      const blocker = path.join(ctx.dir, "blocker.txt");
      fs.writeFileSync(blocker, "a file, not a folder");
      const broken = JSON.parse(read(settingsFile));
      Object.assign(broken.backup, { folder: blocker, last_ms: 1 });
      fs.writeFileSync(settingsFile, JSON.stringify(broken));
      await call("backup_set", { auto: true });
      await app.until(`/Last automatic backup failed: .+/.test(document.querySelector("#body").innerText)`, "the open Backups section shows the failed automatic backup");
      const failedAt = (await call("backup_get")).backup.failure.ms;
      await call("backup_set", { auto: true });
      await sleep(300);
      expectEqual("a failed automatic backup is not retried within the hour", (await call("backup_get")).backup.failure.ms, failedAt);
      const fixed = await call("backup_set", { folder, auto: false });
      expectEqual("choosing a folder clears the failure", fixed.backup.failure ?? null, null);

      await call("backup_set", { auto: false });
      const planted = JSON.parse(read(settingsFile));
      planted.api_key = "TOP-SECRET-KEY";
      planted.upload = { ...planted.upload, token: "TOP-SECRET-TOKEN", server: "https://alice:TOP-SECRET-PASSWORD@example.test/up?key=TOP-SECRET-QUERY" };
      const profile = os.homedir();
      planted.more_wow = [path.join(profile, "Games", "Wow")];
      planted.backup = { ...planted.backup, folder: path.join(profile, "Backups") };
      fs.writeFileSync(settingsFile, JSON.stringify(planted));
      const diagnostics = path.join(ctx.dir, "diagnostic");
      const saved = await call("diagnostic_save", { folder: diagnostics });
      fs.writeFileSync(settingsFile, original);
      expectMatch("the diagnostic file's name", path.basename(saved), /^Scarlet-diagnostic-\d{8}-\d{6}\.zip$/);
      const diag = zipEntries(saved);
      expectEqual("the diagnostic zip holds no recorded lines", [...diag.keys()].every((n) => n === "diagnostic.json" || n === "scarlet.log"), true);
      const text = diag.get("diagnostic.json").toString();
      for (const [name, bytes] of diag) expectNoMatch(`${name} in the diagnostic file holds no secret`, bytes.toString("latin1"), /TOP-SECRET/);
      const report = JSON.parse(text);
      expectEqual("secrets are marked removed", [report.settings.api_key, report.settings.upload.token], ["(removed)", "(removed)"]);
      expectEqual("the address keeps its host and drops the credentials", report.settings.upload.server, "https://example.test/up");
      expectEqual("a row per character", report.characters.map((c) => c.character).sort(), CHARACTERS.map((c) => c.name).sort());
      expectEqual("counts per character", report.characters.every((c) => c.events > 0 && c.first_ms <= c.last_ms && Object.keys(c.codes).length > 0), true);
      expectEqual("the data health result is included", report.health.length, CHARACTERS.length);
      expectEqual("the report names the app version, track and system", [typeof report.app.version, typeof report.app.track, typeof report.os], ["string", "string", "string"]);
      expectEqual("folder sizes are counted", report.sizes.data_folder > 0, true);
      const accounts = [...new Set([path.basename(profile), process.env.USERNAME].filter(Boolean).map((a) => a.toLowerCase()))];
      for (const [name, bytes] of diag) {
        for (const account of accounts) expectEqual(`${name} in the diagnostic file does not hold the account name ${account.length} characters long`, bytes.toString("latin1").toLowerCase().includes(account), false);
      }
      expectEqual("paths under the user profile are written with %USERPROFILE%", [report.settings.more_wow[0], report.settings.backup.folder], ["%USERPROFILE%\\Games\\Wow", "%USERPROFILE%\\Backups"]);
      expectEqual("folder sizes name only the folders the app makes", Object.keys(report.sizes.data_subfolders).every((k) => ["combatlogs", "maps", "openmap", "openmap-dungeons", "shots", "site", "character folders"].includes(k)), true);
      expectNoMatch("folder sizes hold no character folder name", JSON.stringify(report.sizes), new RegExp(CHARACTERS.map((c) => c.name).join("|")));

      await app.evaluate(`location.hash = "overview"`);
      await open(app, "storage", /Backups/);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the ledger answers presets, narrows on a filter and keeps a pinned goal",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "ledger", /Results Pin as goal Rows/);
      const rows = `document.querySelectorAll("#body .ld-wrap tbody tr").length`;
      const click = (text, within = "button") => app.evaluate(`[...document.querySelectorAll("#body .ld-wrap ${within}")].find((b) => b.textContent.trim() === ${js(text)}).click()`);
      const set = (label, value, event = "change") =>
        app.evaluate(`(() => { const c = document.querySelector('#body [aria-label=${js(label)}]'); c.value = ${js(String(value))}; c.dispatchEvent(new Event(${js(event)}, { bubbles: true })); })()`);
      const ask = (q) => app.evaluate(`(async () => (await import("/bridge.js")).invoke("ledger_query", { q: ${js(q)} }))()`);

      await click("Every fall-damage death");
      await app.until(`${rows} === 1 && /Killed by Falling/.test(${BODY})`, "the fall-damage preset lists the fall");
      expectNoMatch("the fall-damage preset", await app.evaluate(BODY), /Harvest Reaper/);

      await click("Remove filter");
      await app.until(`${rows} === 2 && /Harvest Reaper/.test(${BODY})`, "removing the cause lists both deaths");

      await click("Every epic looted");
      await app.until(`/Nothing matches this query\\./.test(${BODY}) && ${rows} === 0`, "no epic in the fixture shows the empty state");
      await set("Quality match", "false");
      await set("Quality", 1);
      await app.until(`${rows} > 0 && !/Nothing matches/.test(${BODY})`, "common or better lists the loot");
      expectEqual("common loot rows", await app.evaluate(rows), 3);
      const loot = (quality, exact) => ask({ ch: TESTA, subject: "loot", filters: [{ type: "min_quality", quality, exact }], group: null, sort: { by: "time", desc: true }, limit: null });
      const [atLeastCommon, onlyCommon, atLeastUncommon, onlyEpic, atLeastEpic] = [await loot(1, false), await loot(1, true), await loot(2, false), await loot(4, true), await loot(4, false)];
      expectEqual("exactly common and uncommon or better add up to common or better", onlyCommon.total_count + atLeastUncommon.total_count, atLeastCommon.total_count);
      expectEqual("epic loot exactly and at least", [onlyEpic.total_count, atLeastEpic.total_count], [0, 0]);
      await set("Add filter", "item");
      await set("Item name or ID", "boar", "input");
      await app.until(`${rows} === 1 && /Chunk of Boar Meat/.test(${BODY}) && !/Linen Cloth/.test(${BODY})`, "an item filter narrows the loot");

      await click("Creatures killed 250+ times");
      await app.until(`/Nothing matches this query\\./.test(${BODY})`, "no creature has 250 kills");
      await set("At least this many", "1", "input");
      await app.until(`${rows} >= 2 && /Stonetusk Boar/.test(${BODY}) && /Defias Thug/.test(${BODY})`, "grouped kills list each creature");
      const kills = await ask({ ch: TESTA, subject: "kills", filters: [], group: null, sort: { by: "time", desc: true }, limit: null });
      expectEqual("kills in the ledger table", await app.evaluate(`Number(document.querySelectorAll("#body .sc-tile .sc-num")[1].textContent.replace(/,/g, ""))`), kills.total_count);

      await app.evaluate(`[...document.querySelectorAll("#body .ld-wrap .chip")].find((b) => b.textContent === "Kills").click()`);
      await click("Pin as goal");
      await app.until(`document.querySelector('#body [aria-label="Goal title"]') !== null`, "the goal form opens");
      await set("Goal title", "Slay forty", "input");
      await set("Goal target, Target", "40", "input");
      await click("Save goal");
      await app.until(`document.querySelectorAll("#body .ld-goal").length === 1 && /Slay forty/.test(${BODY})`, "the pinned goal is listed");
      const goalText = await app.evaluate(BODY);
      expectMatch("the goal's progress", goalText, new RegExp(`Slay forty ${kills.total_count} / 40`));
      await app.screenshot(path.join(ctx.dir, "ledger-goals.png"));

      await app.evaluate(`location.hash = "stats"`);
      await app.until(`document.querySelector("#nav .item.active")?.dataset.key === "character" && document.querySelector("#body")?.dataset.ready === "1"`, "stats is open");
      await open(app, "ledger", /Slay forty/);
      await app.until(`document.querySelectorAll("#body .ld-goal").length === 1`, "the goal is still listed after a view change");

      await app.until(`${rows} >= 2 && /Stonetusk Boar/.test(${BODY})`, "the builder keeps the grouped kills after a view change");
      await app.evaluate(`document.querySelector("#body .ld-wrap .panel:last-child").scrollIntoView()`);
      await app.screenshot(path.join(ctx.dir, "ledger-builder.png"));

      await click("Remove", ".ld-goal button");
      await app.until(`document.querySelectorAll("#body .ld-goal").length === 0 && /Goals New goal No goals yet\\./.test(${BODY})`, "removing the goal clears the list");
      const left = await app.evaluate(`(async () => (await import("/bridge.js")).invoke("ledger_goals", { ch: null }))()`);
      expectEqual("goals left after removing", left.length, 0);
    },
  },
  {
    lane: "app",
    name: "the ledger keeps a goal it cannot read in settings.json, lists it for removal and loads every other setting",
    slow: true,
    async run(ctx) {
      const s = ledgerSite(ctx);
      const query = { ch: null, subject: "deaths", filters: [], group: null, sort: { by: "time", desc: true }, limit: null };
      const newerKind = { id: "gnewer", title: "Season rank", ch: null, kind: { type: "season_rank", rank: 3 } };
      const newerFilter = { id: "gfilter", title: "Phase of the moon", ch: null, kind: { type: "count", query: { ...query, subject: "loot", filters: [{ type: "phase_of_moon", phase: 2 }] }, target: 3 } };
      const file = path.join(s.home, "settings.json");
      const base = { wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, group_by_account: true, upload: { enabled: false, server: ctx.website.url } };
      fs.writeFileSync(file, JSON.stringify({ ...base, custom_goals: [newerKind, newerFilter] }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const click = (text, within = "button") => app.evaluate(`[...document.querySelectorAll("#body .ld-wrap ${within}")].find((b) => b.textContent.trim() === ${js(text)}).click()`);
        const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
        await open(app, "ledger", /Goals New goal Season rank Made by a newer Scarlet/);
        await app.until(`document.querySelectorAll("#body .ld-goal").length === 2`, "both goals this build cannot read are listed");
        expectEqual("buttons on the goals this build cannot read", await app.evaluate(`[...document.querySelectorAll("#body .ld-goal")].map((g) => [...g.querySelectorAll("button")].map((b) => b.textContent))`), [["Remove"], ["Remove"]]);
        expectMatch("the goal with an unknown filter", await app.evaluate(BODY), /Phase of the moon Made by a newer Scarlet/);
        await app.screenshot(path.join(ctx.dir, "ledger-newer-goals.png"));

        await invoke("ledger_goal_save", { goal: { id: "", title: "Ten deaths", ch: null, kind: { type: "count", query, target: 10 } } });
        const written = JSON.parse(read(file));
        expectEqual("the other settings after a goal was saved", [written.group_by_account, written.watch, written.wow, written.data], [true, false, s.wow, s.out]);
        const sorted = (value) => JSON.parse(JSON.stringify(value, (key, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v)));
        expectEqual("the goals after a goal was saved", sorted(written.custom_goals.slice(0, 2)), sorted([newerKind, newerFilter]));
        expectEqual("the saved goal", [written.custom_goals.length, written.custom_goals[2].title], [3, "Ten deaths"]);

        await app.evaluate(`location.hash = "stats"`);
        await open(app, "ledger", /Ten deaths/);
        await app.until(`document.querySelectorAll("#body .ld-goal").length === 3`, "the saved goal is listed with the two it cannot read");
        await app.evaluate(`[...document.querySelectorAll("#body .ld-goal")].find((g) => /Season rank/.test(g.textContent)).querySelector("button").click()`);
        await app.until(`document.querySelectorAll("#body .ld-goal").length === 2 && !/Season rank/.test(${BODY})`, "removing the goal this build cannot read lists the rest");
        expectEqual("the goals left after the removal", JSON.parse(read(file)).custom_goals.map((g) => g.id).filter((id) => id !== written.custom_goals[2].id), ["gfilter"]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "Settings > Addon lists the checks of an addon folder with a missing file, a character with it off and the addon's own errors",
    slow: true,
    async run(ctx) {
      const s = ctx.site.addon;
      writeFaulted(s.wow, ctx.now);
      expectEqual("exporting the addon fixture", exportSite(ctx, s).code, 0);
      const game = path.join(s.wow, "_forever_");
      const folder = path.join(game, "Interface", "AddOns", "Scarlet");
      const account = path.join(game, "WTF", "Account", "E2EADDON");
      const put = (file, text) => {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, text);
      };
      put(path.join(folder, "Scarlet.toc"), "## Interface: 16001\n## Title: Scarlet\n## Version: 1.0.0\nCore.lua\nGone.lua\n");
      put(path.join(folder, "Core.lua"), "local _, Scarlet = ...\n");
      put(path.join(account, "Realm", "Name-Surname", "AddOns.txt"), "Scarlet: disabled\n");
      put(path.join(account, "Realm", "Other-Surname", "AddOns.txt"), "Scarlet: enabled\n");
      put(path.join(account, "SavedVariables", "Scarlet.lua"), "ScarletDB = {}\n");
      fs.mkdirSync(s.out, { recursive: true });
      fs.mkdirSync(s.home, { recursive: true });
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const [hud, unknown] = [FAULTS[0], FAULTS[1]];
      const fix = ([, , kind, place, , message], version) => ({ kind, place, message, version });
      let answer = { status: 200, body: { fixes: [fix(hud, "0.9.5"), fix(unknown, "2.0.0")] } };
      const fixes = http.createServer((req, res) => {
        res.writeHead(answer.status, { "content-type": "application/json" });
        res.end(JSON.stringify(answer.body));
      });
      await new Promise((resolve) => fixes.listen(0, "127.0.0.1", resolve));
      const env = { SCARLET_FIXES_URL: `http://127.0.0.1:${fixes.address().port}/addon_errors.json` };
      try {
        let app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env });
        try {
          await booted(app);
          await open(app, "settings", /Checks Ran/, null, "settings/addon");
          await app.until(`document.querySelectorAll("#body .check").length === 6`, "the six checks are listed");
          const page = await app.evaluate(BODY);
          expectMatch("the checks of the Scarlet folder", page, /Checks Ran .*Files Not compared.*Load list 1 file the TOC loads is missing Gone\.lua.*Enabled Off for 1 of 2 characters Name-Surname.*Interface TOC 16001 against client 11508: client is older.*Recording Saved.*Lua errors 3 in the last 7 days, all fixed ?Link to Scarletweb\.io to report errors ×2 Gather\.lua:621 UNKNOWN\(\) · Fixed in 2\.0\.0, not installed ×1 Gather\.lua:621 attempt to index field 'hud' \(a nil value\) · Fixed in 0\.9\.5(?!,)/);
          expectMatch("the button that runs them again", page, /Run checks/);
          expectNoMatch("the checks", page, /undefined|NaN/);

          answer = { status: 200, body: { fixes: [fix(hud, "0.8.0")] } };
          await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent.trim() === "Run checks").click()`);
          await app.until(`/Came back in 0\\.9\\.0 after the fix in 0\\.8\\.0/.test(${BODY})`, "Run checks reads the fixes again");
          expectMatch("an error that came back and one with no fix", await app.evaluate(BODY), /Lua errors 3 in the last 7 days ?Link to Scarletweb\.io to report errors ×1 Gather\.lua:621 attempt to index field 'hud' \(a nil value\) · Came back in 0\.9\.0 after the fix in 0\.8\.0 ×2 Gather\.lua:621 UNKNOWN\(\) · Not fixed yet/);
          expectEqual("exceptions, console errors and failed requests", app.problems, []);
        } finally {
          if ((await app.close()) === 3) ctx.breach = true;
        }

        answer = { status: 404, body: {} };
        app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env });
        try {
          await booted(app);
          await open(app, "settings", /Checks Ran/, null, "settings/addon");
          await app.until(`document.querySelectorAll("#body .check").length === 6`, "the six checks are listed without the fixes");
          const page = await app.evaluate(BODY);
          expectMatch("the errors with no fixes to compare", page, /Lua errors 3 in the last 7 days ?Link to Scarletweb\.io to report errors ×2 Gather\.lua:621 UNKNOWN\(\) ×1 Gather\.lua:621 attempt to index field 'hud' \(a nil value\)(?! ·)/);
          expectNoMatch("a claim about fixes", page, /Lua errors.*(?:Fixed in|Not fixed|Came back)/);
          await app.evaluate(`[...document.querySelectorAll("#body .check .linkbtn")].find((b) => b.textContent === "Link to Scarletweb.io to report errors").click()`);
          await app.until(`location.hash === "#settings/website"`, "the link opens Settings > Scarletweb.io");
          expectEqual("exceptions, console errors and failed requests", app.problems, []);
        } finally {
          if ((await app.close()) === 3) ctx.breach = true;
        }
      } finally {
        fixes.close();
      }
    },
  },
  {
    lane: "app",
    name: "a goal saved in the ledger reaches goals.json and Goals.lua with its title escaped, and removing it empties both",
    slow: true,
    async run(ctx) {
      const s = ledgerSite(ctx);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
        const goalsLua = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Goals.lua");
        const goalsJson = path.join(s.out, "goals.json");
        const title = 'Say "hi" \\ twice';
        const query = { ch: null, subject: "deaths", filters: [], group: null, sort: { by: "time", desc: true }, limit: null };
        const id = await invoke("ledger_goal_save", { goal: { id: "", title, ch: LEDGER.name, kind: { type: "count", query, target: 10 } } });
        const waitFor = async (file, test, what) => {
          for (let i = 0; i < 100 && !(fs.existsSync(file) && test(read(file))); i++) await sleep(100);
          if (!fs.existsSync(file) || !test(read(file))) throw mismatch(what, "written", fs.existsSync(file) ? read(file) : "missing");
        };
        await waitFor(goalsLua, (t) => t.includes("Say \\\"hi\\\" \\\\ twice"), "Goals.lua with the escaped title");
        const text = read(goalsLua);
        expectMatch("the goal in Goals.lua", text, new RegExp(`title = "Say \\\\"hi\\\\" \\\\\\\\ twice", ch = "${LEDGER.name}", unit = "count", current = \\d+, target = 10, done = (?:true|false)`));
        const written = JSON.parse(read(goalsJson));
        expectEqual("goals.json: title, character, unit, target", [written.goals[0].title, written.goals[0].ch, written.goals[0].unit, written.goals[0].target], [title, LEDGER.name, "count", 10]);
        const lua = spawnSync("luajit", ["-e", `dofile(${JSON.stringify(goalsLua)}); local g = ScarletGoals.goals[1]; io.write(g.title, "\\n", g.ch, "\\n", g.unit)`], { encoding: "utf8", windowsHide: true });
        if (lua.error?.code === "ENOENT") console.log("  luajit is not installed: Goals.lua was checked as text only");
        else expectEqual("Goals.lua parsed by luajit", lua.stdout.split(/\r?\n/), [title, LEDGER.name, "count"]);
        expectEqual("ScarletData.toc lists Goals.lua", /^Goals\.lua$/m.test(read(path.join(path.dirname(goalsLua), "ScarletData.toc"))), true);

        await invoke("ledger_goal_remove", { id });
        await waitFor(goalsLua, (t) => !t.includes("title ="), "Goals.lua with no goal");
        expectEqual("goals.json after the removal", JSON.parse(read(goalsJson)).goals, []);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "leveling options set in the app reach options.json and Options.lua with a rising made stamp, and a bad pace is refused",
    slow: true,
    async run(ctx) {
      const s = ledgerSite(ctx);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
        const optionsLua = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Options.lua");
        const optionsJson = path.join(s.out, "options.json");
        const waitFor = async (file, test, what) => {
          for (let i = 0; i < 100 && !(fs.existsSync(file) && test(read(file))); i++) await sleep(100);
          if (!fs.existsSync(file) || !test(read(file))) throw mismatch(what, "written", fs.existsSync(file) ? read(file) : "missing");
        };
        expectEqual("nothing set yet", await invoke("leveling_options_get", {}), null);
        const first = { bar: true, pace: "hour", ticks: 4, summary: false, danger: true, tooltips: true, remind_food: false, remind_camp: true, camp_when: "near" };
        await invoke("leveling_options_set", { opts: first });
        await waitFor(optionsLua, (t) => /made = [1-9]\d*,/.test(t), "Options.lua with the options");
        const made = Number(/made = (\d+)/.exec(read(optionsLua))[1]);
        expectMatch("the options in Options.lua", read(optionsLua), /^ScarletOptions = \{ v = 1, made = \d+,\s*xpbar = \{ enabled = true, pace = "hour", ticks = 4 \},\s*summary = false, danger = true, tooltips = true, remindFood = false, remindCamp = true, campWhen = "near" \}\s*$/);
        expectEqual("options.json: the set", JSON.parse(read(optionsJson)).set, first);
        expectEqual("leveling_options_get", await invoke("leveling_options_get", {}), first);
        await invoke("leveling_options_set", { opts: { ...first, summary: true } });
        await waitFor(optionsLua, (t) => /summary = true/.test(t), "Options.lua with the second change");
        const again = Number(/made = (\d+)/.exec(read(optionsLua))[1]);
        if (!(again > made)) throw mismatch("a later made stamp for a later change", `> ${made}`, again);
        const refused = await app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke("leveling_options_set", { opts: ${js({ ...first, pace: "never" })} }); return "accepted"; } catch (e) { return String(e); } })()`);
        expectMatch("a bad pace is refused", refused, /quarter, hour or session/);
        const badCamp = await app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke("leveling_options_set", { opts: ${js({ ...first, camp_when: "always" })} }); return "accepted"; } catch (e) { return String(e); } })()`);
        expectMatch("a bad camp reminder choice is refused", badCamp, /camp reminder/);
        const older = await invoke("leveling_options_get", {});
        expectEqual("a refused set leaves the options as they were", older, { ...first, summary: true });
        expectMatch("the toc lists Options.lua", read(path.join(path.dirname(optionsLua), "ScarletData.toc")), /^Options\.lua$/m);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the ledger adds up one fights meter at the recorded rate, counts a death written twice once, counts each fact once under a grouping and reports the rows past the cut",
    slow: true,
    async run(ctx) {
      const s = ledgerSite(ctx);
      const file = path.join(s.home, "settings.json");
      fs.writeFileSync(file, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const ask = (subject, rest = {}) =>
          app.evaluate(`(async () => (await import("/bridge.js")).invoke("ledger_query", { q: ${js({ ch: LEDGER.name, subject, filters: [], group: null, sort: { by: "time", desc: true }, limit: null, ...rest })} }))()`);
        const meter = (key) => ({ filters: [{ type: "meter", meter: key }] });

        const fights = await ask("fights");
        expectEqual("fights with no meter chosen: rows, total and name", [fights.rows.length, fights.total_value, fights.value_name], [2, 13050, "Damage"]);
        expectEqual("the rate each damage fight recorded, newest first", fights.rows.map((r) => r.rate), [40, 90.5]);
        const healing = await ask("fights", meter("h"));
        expectEqual("fights of the healing meter: rows, total and name", [healing.rows.length, healing.total_value, healing.value_name], [2, 7200, "Healing"]);
        expectEqual("the healing rates", healing.rows.map((r) => r.rate), [60, 12]);
        const byDay = await ask("fights", { group: "day" });
        expectEqual("fights grouped by day: one day at the time-weighted rate", [byDay.rows.length, byDay.rows[0].rate, byDay.total_value], [1, 65.25, 13050]);

        const loot = (quality, exact) => ask("loot", { filters: [{ type: "min_quality", quality, exact }] }).then((r) => r.total_count);
        expectEqual(
          "loot of an epic and a common: epic exactly, epic at least, common exactly, common at least, uncommon exactly",
          [await loot(4, true), await loot(4, false), await loot(1, true), await loot(1, false), await loot(2, true)],
          [1, 1, 1, 2, 0],
        );

        const deaths = await ask("deaths");
        expectEqual("a death the addon wrote twice, and another death", [deaths.rows.length, deaths.total_count], [2, 2]);

        const runs = await ask("runs");
        const byMember = await ask("runs", { group: "member" });
        const bram = await ask("runs", { group: "member", filters: [{ type: "member", member: "Bram" }] });
        expectEqual("runs grouped by member count each run once", [byMember.total_count, byMember.total_value], [runs.total_count, runs.total_value]);
        expectEqual("a run of four members is four rows and one run", [bram.rows.length, bram.total_count], [4, 1]);

        const allKills = LEDGER_KILLS + 1;
        const kills = await ask("kills", { limit: 5000 });
        expectEqual("kills past the cut: rows shown, rows, total", [kills.rows.length, kills.rows_total, kills.total_count], [5000, allKills, allKills]);
        const shown = await ask("kills");
        expectEqual("kills with the default cut", [shown.rows.length, shown.rows_total], [500, allKills]);
        const creatures = await ask("kills", { group: "creature", limit: 1 });
        expectEqual("a grouping with one row shown", [creatures.rows.length, creatures.rows_total, creatures.total_count], [1, 2, allKills]);

        const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
        const deathsQuery = { ch: null, subject: "deaths", filters: [], group: null, sort: { by: "time", desc: true }, limit: null };
        const save = (title, ch, kind) => invoke("ledger_goal_save", { goal: { id: "", title, ch, kind } });
        const worth = (target_copper) => ({ type: "net_worth", target_copper });
        await save("Worth 400", LEDGER.name, worth(400));
        await save("Worth 1000", LEDGER.name, worth(1000));
        await save("Worth 1300", LEDGER.name, worth(1300));
        await save("Deadmines clear", null, { type: "dungeon_clear", instance: DEADMINES, under_secs: 3600 });
        await save("Deaths of nobody", "Nobody-Lane", { type: "count", query: deathsQuery, target: 1 });
        const goals = Object.fromEntries((await invoke("ledger_goals", { ch: null })).map((g) => [g.title, g]));
        expectEqual("a worth goal: done at 900 carried, 1,200 at the peak", [goals["Worth 400"].current, goals["Worth 400"].done, goals["Worth 1000"].done, goals["Worth 1300"].done], [900, true, true, false]);
        expectEqual("a worth goal is reached when worth first got there, not at the peak", goals["Worth 1000"].done_at - goals["Worth 400"].done_at, 20_000);
        expectEqual("a dungeon goal without OpenMap's catalog", [goals["Deadmines clear"].state, goals["Deadmines clear"].done], ["no_catalog", false]);
        expectEqual("a goal for a character the history does not have", [goals["Deaths of nobody"].state, goals["Deaths of nobody"].done, goals["Deaths of nobody"].current], ["no_character", false, 0]);
        await app.evaluate(`location.hash = "stats"`);
        await open(app, "ledger", /Deadmines clear Cannot be judged without OpenMap's dungeon list/);
        expectMatch("the goal of a missing character", await app.evaluate(BODY), /Deaths of nobody Character not found/);
        expectEqual("buttons on the goals the ledger withholds", await app.evaluate(`[...document.querySelectorAll("#body .ld-goal")].filter((g) => /Cannot be judged|Character not found/.test(g.textContent)).map((g) => [...g.querySelectorAll("button")].map((b) => b.textContent))`), [["Remove"], ["Remove"]]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the ledger flags a fraction or a negative number, shows a query the app refuses in the results and keeps an open goal form when the store changes",
    slow: true,
    async run(ctx) {
      const s = ledgerSite(ctx);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${js(command)}, ${js(args)}))()`);
        const set = (label, value, event = "input") =>
          app.evaluate(`(() => { const c = document.querySelector('#body [aria-label=${js(label)}]'); c.value = ${js(String(value))}; c.dispatchEvent(new Event(${js(event)}, { bubbles: true })); })()`);
        const click = (text, within = "button") => app.evaluate(`[...document.querySelectorAll("#body .ld-wrap ${within}")].find((b) => b.textContent.trim() === ${js(text)}).click()`);
        const results = `document.querySelector("#body .ld-wrap .panel:last-child").innerText.replace(/\\s+/g, " ")`;
        await open(app, "ledger", /Results Pin as goal Rows/);
        await set("Add filter", "level", "change");
        await app.until(`document.querySelector('#body [aria-label="From"]') !== null`, "the level filter opens");
        const flagged = () => app.evaluate(`document.querySelector('#body [aria-label="From"]').getAttribute("aria-invalid")`);
        for (const bad of ["1.5", "-3", "1e3"]) {
          await set("From", bad);
          expectEqual(`${bad} in a number box`, await flagged(), "true");
        }
        await set("From", "1");
        expectEqual("a whole number in a number box", await flagged(), "false");
        await app.until(`/Rows/.test(${results}) && !/Nothing matches/.test(${results})`, "a whole number narrows the results");

        await set("From", "9999999999999999999999");
        await app.until(`!/Rows/.test(${results}) && /Results/.test(${results})`, "a number the app refuses replaces the table");
        const refused = await app.evaluate(results);
        expectMatch("the results after a number the app refuses", refused, /^Results Pin as goal \S/);
        expectNoMatch("the results after a number the app refuses", refused, /undefined|\[object/);
        await app.screenshot(path.join(ctx.dir, "ledger-refused.png"));
        await set("From", "1");
        await app.until(`/Rows/.test(${results})`, "a whole number brings the table back");

        await invoke("ledger_goal_save", { goal: { id: "", title: "Ten deaths", ch: null, kind: { type: "count", query: { ch: null, subject: "deaths", filters: [], group: null, sort: { by: "time", desc: true }, limit: null }, target: 10 } } });
        await app.evaluate(`location.hash = "stats"`);
        await open(app, "ledger", /Ten deaths/);
        await click("New goal");
        await app.until(`document.querySelector('#body [aria-label="Goal title"]') !== null`, "the goal form opens");
        await set("Goal title", "Draft goal");
        await set("Goal target, Gold", "7");
        await app.evaluate(`document.querySelector('#body [aria-label="Add filter"]').dataset.keep = "1"; document.querySelector('#body [aria-label="From"]').dataset.keep = "1"; document.querySelector("#body .ld-goal").dataset.stale = "1"`);
        await invoke("set_settings", { wow: s.wow, data: s.out });
        await app.until(`document.querySelector("#body .ld-goal") !== null && !document.querySelector("#body .ld-goal").dataset.stale`, "the goal list is drawn again");
        expectEqual(
          "the goal form and the builder after the store changed",
          await app.evaluate(`[document.querySelector('#body [aria-label="Goal title"]').value, document.querySelector('#body [aria-label="Goal target, Gold"]').value, document.querySelector('#body [aria-label="Add filter"]').dataset.keep, document.querySelector('#body [aria-label="From"]').dataset.keep]`),
          ["Draft goal", "7", "1", "1"],
        );
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "old addresses land on the view that replaced them",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      for (const [old, now] of OLD_ADDRESSES) {
        await app.evaluate(`location.hash = ${JSON.stringify(old)}`);
        await app.until(`location.hash === ${JSON.stringify(`#${now}`)}`, `${old} lands on ${now}`);
      }
      await selectCharacter(app, "");
      await app.evaluate(`location.hash = "overview"`);
      await app.until(`location.hash === "#characters"`, "overview with no character picked lands on characters");
      await selectCharacter(app, TESTA);
    },
  },
  {
    lane: "app",
    name: "sidebar sections open their first tab and view tabs switch views",
    async run(ctx) {
      const app = running(ctx);
      await app.evaluate(`document.querySelector("#nav .item[data-key='economy']").click()`);
      await app.until(`location.hash === "#treasury" && document.querySelector("#viewtabs a[data-tab='loot']") !== null`, "the Economy section opens Treasury and shows its tabs");
      await app.evaluate(`const tab = document.querySelector("#viewtabs a[data-tab='loot']"); tab.focus(); tab.click();`);
      await app.until(`location.hash === "#loot" && document.querySelector("#nav .item.active")?.dataset.key === "economy" && document.querySelector("#viewtabs a[aria-current='page']")?.dataset.tab === "loot" && document.activeElement?.dataset.tab === "loot"`, "clicking a view tab opens its view and keeps focus");
      await app.evaluate(`document.querySelector("#nav .item[data-key='history']").click()`);
      await app.until(`location.hash === "#ledger" && document.querySelectorAll("#viewtabs a").length === 2`, "clicking History opens Ledger with two tabs");
    },
  },
  {
    lane: "app",
    name: "the component sheet draws every component",
    async run(ctx) {
      const app = running(ctx);
      await app.evaluate(`location.hash = "system"`);
      await app.until(`/Feat crest: the shield is the scope/.test(${BODY}) && /Link entry points/.test(${BODY})`, "the component sheet shows its sections");
      const drawn = await app.evaluate(`({ crests: document.querySelectorAll("#body .sc-crest svg").length, charts: document.querySelectorAll("#body svg.sc-svg").length, cmp: document.querySelectorAll("#body .sc-cmp").length, rings: document.querySelectorAll("#body .sc-ring svg").length, active: document.querySelector("#nav .item.active")?.dataset.key ?? null })`);
      expectEqual("the component sheet has no nav entry", drawn.active, null);
      if (drawn.crests < 19 || drawn.charts < 3 || drawn.cmp < 3 || drawn.rings < 1) throw mismatch("components on the sheet", "19 crests, 3 charts, 3 compare strips, a ring", JSON.stringify(drawn));
    },
  },
  {
    lane: "app",
    name: "the run summary shows the run around a session",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, PROBE);
      const shows = /^(?=.*Level 5 to 6 in Elwynn Forest)(?=.*Testa Fixture)(?=.*1,605 XP in)(?=.*2 kills in)(?=.*Experience every 5 minutes)(?=.*Killed most)(?=.*Levels, deaths and feats)(?!.*Probe Lane)/;
      await app.evaluate(`location.hash = "sessions/1795000000000-1795000130000"`);
      await app.until(`${patternExpression(shows)}.test(${BODY})`, `the run summary shows ${shows}`);
    },
  },
  {
    lane: "app",
    name: "a session's route card draws the map's art behind the path",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, PROBE);
      await app.evaluate(`location.hash = "sessions/1795000000000-1795000130000"`);
      await app.until(`document.querySelector("#body .recap-route svg.sc-svg .rt-line polyline") !== null`, "the session page draws its route");
      await app.until(`document.querySelector("#body .recap-route image[data-map]") !== null`, "the route card draws the art of its map");
      const art = await app.evaluate(`(async () => {
        const node = document.querySelector("#body .recap-route image[data-map]");
        const img = new Image();
        img.src = node.getAttribute("href");
        await img.decode();
        const probe = document.createElement("canvas");
        probe.width = probe.height = 48;
        const c = probe.getContext("2d", { willReadFrequently: true });
        c.drawImage(img, 0, 0, 48, 48);
        const px = c.getImageData(0, 0, 48, 48).data;
        let sum = 0, sq = 0;
        for (let i = 0; i < px.length; i += 4) {
          const l = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2];
          sum += l;
          sq += l * l;
        }
        const n = px.length / 4;
        const art = node.getBoundingClientRect();
        const path = document.querySelector("#body .recap-route .rt-line").getBoundingClientRect();
        return { map: node.dataset.map, wide: img.naturalWidth, deviation: Math.sqrt(sq / n - (sum / n) ** 2), covers: art.left <= path.left && art.top <= path.top && art.right >= path.right && art.bottom >= path.bottom };
      })()`);
      if (!["1429", "1436"].includes(art.map)) throw mismatch("the map of the route card's art", "1429 or 1436", art.map);
      if (art.wide < 1000) throw mismatch("the width of the route card's art in pixels", "1000 or more", String(art.wide));
      if (art.deviation < 3) throw mismatch("the route card's art is not one flat colour", "a spread of 3 or more", art.deviation.toFixed(1));
      expectEqual("the art covers the path", art.covers, true);
      await app.screenshot(path.join(ctx.dir, "route-art.png"));
    },
  },
  {
    lane: "app",
    name: "the Map view's trail slider starts at full history, hides the oldest play days a step at a time and draws the whole trail again at its right end",
    slow: true,
    async run(ctx) {
      const s = ctx.site.sheets;
      fs.mkdirSync(s.home, { recursive: true });
      writeSheets(s.wow, s.out);
      expectEqual("exporting the sheets fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, SHEETS.name);
        await app.evaluate(`location.hash = "map"`);
        await app.until(`[...document.querySelectorAll("#body .map-item")].some((b) => b.textContent.includes("Elwynn Forest"))`, "the Map lists Elwynn Forest", 15000);
        await app.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Elwynn Forest")).click()`);
        await app.until(`document.querySelector("#body .map-history input")?.max === "3"`, "the Map's trail slider steps through the four days Elwynn Forest was walked on", 15000);
        const slider = `(() => {
          const box = document.querySelector("#body .map-history");
          const range = box.querySelector("input");
          return { max: range.max, value: range.value, disabled: range.disabled, label: box.querySelector("output").value, spoken: range.getAttribute("aria-valuetext") };
        })()`;
        const scarlet = `(async () => {
          await new Promise((r) => setTimeout(r, 400));
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const c = document.querySelector("#map-canvas");
          const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
          let n = 0;
          for (let i = 0; i < px.length; i += 4) if (px[i] - Math.max(px[i + 1], px[i + 2]) > 50) n++;
          return n;
        })()`;
        const slide = (value) => app.evaluate(`(() => {
          const range = document.querySelector("#body .map-history input");
          range.value = "${value}";
          range.dispatchEvent(new Event("input", { bubbles: true }));
        })()`);
        expectEqual("the trail slider as the Map opens", await app.evaluate(slider), { max: "3", value: "3", disabled: false, label: "Full history", spoken: "Full history" });
        for (let i = 0; i < 3; i++) await app.evaluate(scarlet);
        await app.evaluate(`document.querySelector('#body .map-zoom button[aria-label="Reset zoom"]').click()`);
        const full = await app.evaluate(scarlet);
        await app.screenshot(path.join(ctx.dir, "map-trail-full.png"));
        await slide(0);
        const newest = await app.evaluate(slider);
        expectMatch("the trail slider's label at its left end", newest.label, /^Since [A-Z][a-z]{2} \d{1,2}( \d{4})?$/);
        expectEqual("the trail slider's spoken value at its left end", newest.spoken, newest.label);
        const trimmed = await app.evaluate(scarlet);
        await app.screenshot(path.join(ctx.dir, "map-trail-newest.png"));
        await slide(3);
        expectEqual("the trail slider's label back at its right end", (await app.evaluate(slider)).label, "Full history");
        const back = await app.evaluate(scarlet);
        if (!(trimmed < full * 0.8)) throw mismatch("scarlet trail pixels with only the newest play day", `under 80% of the ${full} of the whole trail`, String(trimmed));
        if (Math.abs(back - full) > full * 0.02) throw mismatch("scarlet trail pixels back at full history", `within 2% of the ${full} it opened with`, String(back));
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "a route card draws its map's art and the land around it in proportion for a long route, a short one, one in a corner, one as tall as its map, a square map, a city inside a building and a map with art in the maps folder only, and every card of the Sessions list fills its box with art",
    slow: true,
    async run(ctx) {
      const s = ctx.site.sheets;
      fs.mkdirSync(s.home, { recursive: true });
      writeSheets(s.wow, s.out);
      expectEqual("exporting the sheets fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, SHEETS.name);
        const cards = [
          [0, "long", ELWYNN, null],
          [1, "short", ELWYNN, [0.421, 0.658]],
          [2, "square", 1463, [0.5, 0.5]],
          [3, "folder", FOLDER_MAP, [0.3, 0.4]],
          [4, "corner", ELWYNN, [0.01, 0.01]],
          [5, "tall", ELWYNN, null],
          [6, "tall-square", 1463, null],
          [7, "indoor", IRONFORGE, null],
        ];
        for (const [n, label, map, start] of cards) {
          const [from, to] = sheetSpan(n);
          await app.evaluate(`window.__card = document.querySelector("#body .recap-route"); location.hash = "sessions/${from}-${to}"`);
          await app.until(
            `(() => { const card = document.querySelector("#body .recap-route"); return card !== window.__card && card?.querySelector("image[data-map='${map}']") !== null && card.querySelector(".rt-line polyline") !== null; })()`,
            `the ${label} route's card draws the art of map ${map}`,
            15000,
          );
          const art = await app.evaluate(`(async () => {
            const card = document.querySelector("#body .recap-route svg.sc-svg");
            const node = card.querySelector("image[data-map]");
            const img = new Image();
            img.src = node.getAttribute("href");
            await img.decode();
            const drawn = node.getBoundingClientRect();
            const frame = card.getBoundingClientRect();
            const ring = card.querySelector("circle[r='4.5']").getBoundingClientRect();
            const start = ${JSON.stringify(start)};
            const miss = start && Math.hypot(drawn.left + start[0] * drawn.width - (ring.left + ring.width / 2), drawn.top + start[1] * drawn.height - (ring.top + ring.height / 2));
            return { map: node.dataset.map, widths: drawn.width / frame.width, shape: drawn.width / drawn.height / (img.naturalWidth / img.naturalHeight), miss };
          })()`);
          const near = await app.evaluate(`(async () => {
            const card = document.querySelector("#body .recap-route svg.sc-svg");
            const node = card.querySelector("image[data-around]");
            if (!node) return null;
            const img = new Image();
            img.src = node.getAttribute("href");
            await img.decode();
            const a = node.getBoundingClientRect();
            const m = card.querySelector("image[data-map]").getBoundingClientRect();
            const frame = card.getBoundingClientRect();
            return {
              covers: a.left <= frame.left + 1 && a.top <= frame.top + 1 && a.right >= frame.right - 1 && a.bottom >= frame.bottom - 1,
              under: a.left < m.left && a.top < m.top && a.right > m.right && a.bottom > m.bottom,
              wide: a.width / a.height,
              down: a.height / m.height,
              shape: a.width / a.height / (img.naturalWidth / img.naturalHeight),
            };
          })()`);
          if (map === FOLDER_MAP) expectEqual(`the land around the ${label} route's art, a map without a dark sheet`, near, null);
          else {
            if (!near) throw mismatch(`the land around the ${label} route's art`, "drawn under the map's art", "no image of it");
            expectEqual(`the land around the ${label} route's art covers the whole card`, near.covers && near.under, true);
            if (Math.abs(near.down - AROUND.down) > 0.01 || Math.abs(near.wide - AROUND.shape) > 0.01) throw mismatch(`how many times the height of the ${label} route's art the land around it is drawn, and its width over its height`, `${AROUND.down} and ${AROUND.shape}`, `${near.down.toFixed(2)} and ${near.wide.toFixed(2)}`);
            if (Math.abs(near.shape - 1) > 0.02) throw mismatch(`the land around the ${label} route's art against the shape of its picture`, "the same shape", near.shape.toFixed(3));
          }
          expectEqual(`the map of the ${label} route's art`, art.map, String(map));
          if (start && art.miss > 2) throw mismatch(`how far in pixels the ${label} route's start sits from its place on the map's art`, "2 or fewer", art.miss.toFixed(1));
          if (art.widths > 9) throw mismatch(`how many card widths wide the ${label} route's art is drawn`, "9 or fewer", art.widths.toFixed(1));
          if (Math.abs(art.shape - 1) > 0.02) throw mismatch(`the ${label} route's art against the shape of its picture`, "the same shape", art.shape.toFixed(3));
          await app.screenshot(path.join(ctx.dir, `route-${label}.png`));
        }
        await app.evaluate(`location.hash = "sessions"`);
        await app.until(`document.querySelectorAll("#body .sb .sb-route image[data-map]").length === ${cards.length}`, "the Sessions list draws the art of every card's route", 15000);
        await app.screenshot(path.join(ctx.dir, "sessions-list.png"));
        const bands = await app.evaluate(`[...document.querySelectorAll("#body .sb")].map((card) => {
          const box = card.querySelector(".sb-map").getBoundingClientRect();
          const art = card.querySelector(".sb-route image[data-map]");
          const images = [...card.querySelectorAll(".sb-route image")].map((n) => n.getBoundingClientRect());
          const route = [...card.querySelectorAll(".sb-route .rt-line polyline, .sb-route .rt-end")].map((n) => n.getBoundingClientRect());
          return {
            map: art?.dataset.map ?? null,
            hero: card.classList.contains("hero"),
            size: [Math.round(box.width), Math.round(box.height)],
            blank: { left: Math.min(...images.map((r) => r.left)) - box.left, top: Math.min(...images.map((r) => r.top)) - box.top, right: box.right - Math.max(...images.map((r) => r.right)), bottom: box.bottom - Math.max(...images.map((r) => r.bottom)) },
            whole: route.length > 0 && route.every((r) => r.left >= box.left && r.right <= box.right && r.top >= box.top),
            clear: box.bottom - Math.max(...route.map((r) => r.bottom)),
          };
        })`);
        expectEqual("cards in the Sessions list", bands.length, cards.length);
        for (const band of bands) {
          const what = `the ${band.hero ? "hero" : "small"} card of map ${band.map}`;
          const [wide, high] = band.hero ? [350, 212] : [270, 108];
          if (band.size[0] !== wide || Math.abs(band.size[1] - high) > 4) throw mismatch(`the size of ${what}`, `${wide} by ${high} give or take 4`, band.size.join(" by "));
          if (band.map === String(FOLDER_MAP)) continue;
          for (const [side, gap] of Object.entries(band.blank)) if (gap > 0.5) throw mismatch(`how many pixels of ${what} are blank on its ${side}`, "none", gap.toFixed(1));
          expectEqual(`the route of ${what} is whole inside its box`, band.whole, true);
          if (band.clear < 20) throw mismatch(`how many pixels the route of ${what} stays above the bottom of its box`, "20 or more, for the zone label", band.clear.toFixed(1));
        }
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Recap and the Map show the player's own screenshots on the moments they were taken for, and show nothing new without them",
    slow: true,
    async run(ctx) {
      const s = ctx.site.shots;
      fs.mkdirSync(s.home, { recursive: true });
      const names = writeShots(s.wow);
      expectEqual("exporting the screenshots fixture", exportSite(ctx, s).code, 0);
      const [from, to] = shotsSpan();
      const useFolder = (wow) =>
        fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const strip = `[...document.querySelectorAll("#body .recap-shots .shot")]`;
      const key = (name) => `document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`;
      const fullTone = `(() => {
        const img = document.querySelector(".shot-box .shot-full");
        if (!img?.complete || !img.naturalWidth) return "";
        const probe = document.createElement("canvas");
        probe.width = probe.height = 8;
        const c = probe.getContext("2d", { willReadFrequently: true });
        c.drawImage(img, 0, 0, 8, 8);
        const [r, g, b] = c.getImageData(4, 4, 1, 1).data;
        return ["r", "g", "b"][[r, g, b].indexOf(Math.max(r, g, b))];
      })()`;
      const caption = `(document.querySelector(".shot-box .shot-cap")?.innerText ?? "")`;
      const scan = `(() => {
        const canvas = document.querySelector("#map-canvas");
        const pop = document.querySelector(".map-pin");
        const box = canvas.getBoundingClientRect();
        const seen = {};
        for (let y = 0; y < box.height; y += 4) {
          for (let x = 0; x < box.width; x += 4) {
            canvas.dispatchEvent(new MouseEvent("mousemove", { clientX: box.left + x, clientY: box.top + y, bubbles: true }));
            if (!pop.hidden) seen[pop.innerText.replace(/\\s+/g, " ").trim()] ??= [box.left + x, box.top + y];
          }
        }
        canvas.dispatchEvent(new MouseEvent("mouseleave"));
        return seen;
      })()`;
      useFolder(s.wow);
      let app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, SHOTS.name);
        await app.evaluate(`location.hash = "sessions/${from}-${to}"`);
        await app.until(`${strip}.length === 9`, "the Recap's Moments strip shows nine moments", 15000);
        expectEqual(
          "the Moments strip: moment, kind and file of each card",
          await app.evaluate(`${strip}.map((c) => [c.dataset.moment, c.dataset.kind, c.dataset.file ?? null])`),
          [["lv", "shot", names[0]], ["bk", "shot", names[1]], ["pn", "pin", names[2]], ["de", "shot", names[3]], ["ep", "shot", names[4]], ["pn", "pin", null], ["bk", "shot", names[5]], ["bk", "shot", names[6]], ["bk", "shot", names[7]]],
        );
        await app.evaluate(`document.querySelector("#body .recap-shots").scrollIntoView({ block: "center" })`);
        await app.until(`(() => {
          const s = document.querySelector("#body .shot-strip");
          const imgs = [...s.querySelectorAll("button.shot .shot-img")];
          if (imgs.length === 8 && imgs.every((i) => i.complete && i.naturalWidth > 0)) return true;
          const next = imgs.find((i) => !(i.complete && i.naturalWidth > 0));
          if (next) next.scrollIntoView({ block: "nearest", inline: "center" });
          return false;
        })()`, "the eight thumbnails load as the strip brings each into view", 15000);
        await app.evaluate(`document.querySelector("#body .shot-strip").scrollLeft = 0`);
        const tones = await app.evaluate(`(async () => {
          const out = [];
          for (const img of document.querySelectorAll("#body .recap-shots button.shot .shot-img")) {
            const probe = document.createElement("canvas");
            probe.width = probe.height = 8;
            const c = probe.getContext("2d", { willReadFrequently: true });
            c.drawImage(img, 0, 0, 8, 8);
            const [r, g, b] = c.getImageData(4, 4, 1, 1).data;
            out.push(["r", "g", "b"][[r, g, b].indexOf(Math.max(r, g, b))]);
          }
          return out;
        })()`);
        expectEqual("the main colour of the JPEG, PNG, TGA, two neighbouring PNGs one second apart and the three last PNG thumbnails", tones, ["b", "r", "g", "g", "b", "r", "g", "b"]);
        expectEqual("the pin without a picture is text only", await app.evaluate(`${strip}[5].querySelector("img") === null && ${strip}[5].innerText.includes("Second spot")`), true);
        expectEqual("the pin's note is on its card", await app.evaluate(`${strip}[2].innerText.includes("Boar farm spot")`), true);
        await app.until(`document.querySelectorAll("#body .moment.has-shot").length === 3`, "the level-up row and each boss-kill row get a thumbnail", 15000);
        expectEqual("the boss kill three seconds after a taken picture borrows no picture", await app.evaluate(`(() => { const row = [...document.querySelectorAll("#body .moment")].find((r) => r.innerText.includes("Shade of Mox")); return row ? row.classList.contains("has-shot") : "no row"; })()`), false);
        expectEqual("each picture on one row", await app.evaluate(`new Set([...document.querySelectorAll("#body .moment .shot")].map((b) => b.dataset.file)).size`), 3);
        await app.evaluate(`document.querySelector("#body .recap-shots").scrollIntoView({ block: "center" })`);
        await app.screenshot(path.join(ctx.dir, "shots-recap.png"));

        await app.evaluate(`${strip}[0].click()`);
        await app.until(`document.querySelector(".shot-box .shot-full")?.naturalWidth === ${160}`, "the lightbox opens on the first picture", 15000);
        expectMatch("the lightbox caption of the first picture", await app.evaluate(caption), /^Level up/);
        expectEqual("the lightbox hides Previous on the first picture", await app.evaluate(`document.querySelector(".shot-btn.prev").hidden`), true);
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Boss kill")`, "the right arrow steps to the boss kill");
        await app.until(`document.querySelector(".shot-box .shot-full")?.complete && document.querySelector(".shot-box .shot-full").naturalWidth === 160`, "the PNG shows at full size");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Pin") && ${caption}.includes("Boar farm spot")`, "the right arrow steps to the pin with its note");
        await app.until(`document.querySelector(".shot-box .shot-full")?.complete && document.querySelector(".shot-box .shot-full").naturalWidth === 160`, "the TGA shows at full size");
        await app.screenshot(path.join(ctx.dir, "shots-lightbox.png"));
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Death") && ${fullTone} === "g"`, "the right arrow steps to the death with the first of two pictures a second apart");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Epic item") && ${fullTone} === "b"`, "the right arrow steps to the epic item with the second of the two pictures");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Boss kill") && ${caption}.includes("12:02") && ${fullTone} === "r"`, "the right arrow steps to the dungeon boss kill");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Boss kill") && ${fullTone} === "g"`, "the right arrow steps to the boss kill in the other dungeon");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Boss kill") && ${fullTone} === "b"`, "the right arrow steps to the last boss kill");
        expectEqual("the lightbox hides Next on the last picture", await app.evaluate(`document.querySelector(".shot-btn.next").hidden`), true);
        for (let i = 0; i < 3; i++) await app.evaluate(key("ArrowLeft"));
        await app.until(`${caption}.startsWith("Epic item")`, "the left arrow steps back over the three boss kills to the epic item");
        await app.evaluate(`document.querySelector(".shot-btn.prev").click()`);
        await app.until(`${caption}.startsWith("Death")`, "the Previous button steps back");
        await app.evaluate(key("Escape"));
        await app.until(`document.querySelector(".shot-box") === null`, "Escape closes the lightbox");

        fs.rmSync(path.join(s.wow, "_forever_", "Screenshots", names[1]));
        await app.evaluate(`${strip}[1].click()`);
        await app.until(`document.querySelector(".shot-box .shot-gone") && !document.querySelector(".shot-box .shot-gone").hidden`, "the lightbox says Not available for a picture that was deleted");
        expectEqual("the text for a missing picture", await app.evaluate(`document.querySelector(".shot-box .shot-gone").innerText`), "Not available");
        expectEqual("a missing picture shows no picture", await app.evaluate(`document.querySelector(".shot-box .shot-full").hasAttribute("src") || !document.querySelector(".shot-box .shot-full").hidden`), false);
        expectEqual("the lightbox is modal", await app.evaluate(`document.querySelector(".shot-box").matches(":modal")`), true);
        await app.evaluate(`document.dispatchEvent(new KeyboardEvent("keydown", { key: "ArrowRight", ctrlKey: true, bubbles: true, cancelable: true }))`);
        expectMatch("the caption after Ctrl and the right arrow", await app.evaluate(caption), /^Boss kill/);
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Pin") && document.querySelector(".shot-box .shot-gone").hidden && document.querySelector(".shot-box .shot-full").naturalWidth === 160`, "stepping on hides Not available and shows the next picture");
        await app.evaluate(`location.hash = "map"`);
        await app.until(`document.querySelector(".shot-box") === null`, "a route change closes the lightbox");

        await app.until(`[...document.querySelectorAll("#body .map-layers button")].some((b) => b.textContent.trim() === "Pins")`, "the Map has a Pins layer", 15000);
        const pins = `[...document.querySelectorAll("#body .map-layers button")].find((b) => b.textContent.trim() === "Pins")`;
        expectEqual("the Pins layer is off to begin with", await app.evaluate(`${pins}.getAttribute("aria-pressed")`), "false");
        await app.until(`document.querySelector("#map-canvas") && document.querySelector("#body .map-item.active")`, "the map is listed");
        await app.evaluate(`${pins}.click()`);
        expectEqual("the Pins layer switches on", await app.evaluate(`${pins}.getAttribute("aria-pressed")`), "true");
        await app.until(`(() => { window.__pinsSeen = ${scan}; return Object.keys(window.__pinsSeen).length >= 2; })()`, "hovering finds both pins", 15000);
        const found = await app.evaluate(`window.__pinsSeen`);
        const noted = Object.entries(found).find(([label]) => label.includes("Boar farm spot"));
        const second = Object.entries(found).find(([label]) => label.includes("Second spot"));
        if (!noted || !second) throw mismatch("what hovering the pins shows", "a note on each pin", JSON.stringify(Object.keys(found)));
        expectEqual("the pin with a picture shows it on hover", noted[0].startsWith("Pin"), true);
        const [x, y] = noted[1];
        await app.evaluate(`(() => {
          const canvas = document.querySelector("#map-canvas");
          for (const type of ["mousemove", "mousedown", "mouseup", "click"]) canvas.dispatchEvent(new MouseEvent(type, { clientX: ${x}, clientY: ${y}, bubbles: true }));
        })()`);
        await app.until(`${caption}.includes("Boar farm spot")`, "clicking the pin opens its picture");
        await app.screenshot(path.join(ctx.dir, "shots-map-lightbox.png"));
        await app.evaluate(key("Escape"));
        await app.until(`document.querySelector(".shot-box") === null`, "Escape closes the map's lightbox");
        await app.evaluate(`document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("mousemove", { clientX: ${x}, clientY: ${y}, bubbles: true }))`);
        await app.until(`document.querySelector(".map-pin") && !document.querySelector(".map-pin").hidden`, "hovering the pin shows its card");
        expectEqual("the hover card has nothing to focus", await app.evaluate(`document.querySelectorAll(".map-pin button, .map-pin a, .map-pin [tabindex]").length`), 0);
        await app.screenshot(path.join(ctx.dir, "shots-map-pin.png"));
        await app.evaluate(`document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("mousedown", { clientX: ${x}, clientY: ${y}, bubbles: true }))`);
        expectEqual("the hover card hides when a drag starts", await app.evaluate(`document.querySelector(".map-pin").hidden`), true);
        await app.evaluate(`window.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }))`);

        await app.evaluate(`location.hash = "dungeons/${DEADMINES}/overview"`);
        await app.until(`document.querySelectorAll("#body .dg-run:not(.dg-heads) .shot").length === 2`, "each dungeon run gets its boss-kill thumbnail", 15000);
        expectEqual("the files of the dungeon runs' thumbnails, newest run first, without the other dungeon's", await app.evaluate(`[...document.querySelectorAll("#body .dg-run .shot")].map((b) => b.dataset.file)`), [names[7], names[5]]);
        await app.until(`document.querySelector("#body .dg-run .shot .shot-img")?.complete && document.querySelector("#body .dg-run .shot .shot-img").naturalWidth > 0`, "the dungeon thumbnail loads", 15000);
        await app.evaluate(`document.querySelector("#body .dg-run .shot").scrollIntoView({ block: "center" })`);
        await app.screenshot(path.join(ctx.dir, "shots-dungeons.png"));
        await app.evaluate(`document.querySelector("#body .dg-run .shot").click()`);
        await app.until(`${caption}.startsWith("Boss kill") && ${fullTone} === "b"`, "clicking the thumbnail opens the lightbox on the newest run's picture");
        expectEqual("the dungeon lightbox shows Next after the first of two pictures", await app.evaluate(`document.querySelector(".shot-btn.next").hidden`), false);
        await app.evaluate(key("ArrowRight"));
        await app.until(`${caption}.startsWith("Boss kill") && ${fullTone} === "r"`, "the right arrow steps to the other run's picture");
        expectEqual("the dungeon lightbox ends there, before the other dungeon's picture", await app.evaluate(`document.querySelector(".shot-btn.next").hidden`), true);
        await app.evaluate(key("Escape"));
        await app.until(`document.querySelector(".shot-box") === null`, "Escape closes the dungeon lightbox");
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }

      const bare = path.join(s.home, "no-wow");
      fs.mkdirSync(bare, { recursive: true });
      useFolder(bare);
      app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, SHOTS.name);
        await app.evaluate(`location.hash = "sessions/${from}-${to}"`);
        await app.until(`document.querySelector("#body .recap-actions select") && document.querySelector("#body .moment")`, "the Recap draws without a WoW folder with screenshots", 15000);
        expectEqual("shots, strips and thumbnails in the Recap with no screenshots", await app.evaluate(`document.querySelectorAll("#body .shot, #body .recap-shots, #body .has-shot").length`), 0);
        await app.evaluate(`location.hash = "map"`);
        await app.until(`document.querySelector("#body .map-layers")`, "the Map draws without screenshots", 15000);
        expectEqual("the Pins layer with no screenshots", await app.evaluate(`[...document.querySelectorAll("#body .map-layers button")].some((b) => b.textContent.trim() === "Pins")`), false);
        await app.evaluate(`location.hash = "dungeons/${DEADMINES}/overview"`);
        await app.until(`document.querySelectorAll("#body .dg-run:not(.dg-heads)").length === 2`, "the dungeon runs are listed without screenshots", 15000);
        expectEqual("thumbnails on the dungeon run with no screenshots", await app.evaluate(`document.querySelectorAll("#body .shot, #body .dg-shots").length`), 0);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Digest view shows a week against the week before, and a journey book with chapters and every superlative for an invented character",
    slow: true,
    async run(ctx) {
      const s = ctx.site.digest;
      fs.mkdirSync(s.home, { recursive: true });
      writeDigest(s.wow);
      expectEqual("exporting the digest fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, DIGEST.name);
        const bad = /could not be drawn|undefined|NaN|Infinity/;
        const week = (when, ...rest) => new RegExp("^(?=.*Digest Lane's week of " + when + "(?: 2026)?)" + rest.map((r) => "(?=.*" + r + ")").join(""));
        await open(app, "digest", week("Nov 23", "Time played 15m Week before 11m 40s", "Levels gained 1 Week before 1", "Kills 3 Week before 2", "Deaths 5 Week before 3", "Gold out 4g Week before 2g 50s", "Quests 1 Week before 1", "Walked 0\\.50 mi Week before 1\\.00 mi", "Mounted 0\\.00 mi Week before 2\\.00 mi", "Flown 0\\.50 mi Week before 0\\.00 mi", "Jumps 3 Week before 6", "Screenshots 1 Week before 1", "Pins 1 Week before 1"), null, "digest/week/2026-11-23");
        expectNoMatch("the week tab", await app.evaluate(BODY), bad);
        expectNoMatch("an older week", await app.evaluate(BODY), /Last week|this week/);
        await app.screenshot(path.join(ctx.dir, "digest-week.png"));
        await open(app, "digest", week("Nov 16", "Kills 2 Week before 0"), null, "digest/week/2026-11-16");
        await app.screenshot(path.join(ctx.dir, "digest-week-before.png"));
        await open(app, "digest", /^(?=.*Digest Lane's Journey Book)(?=.*Levels 1 to 9)(?=.*Levels 10 to 19)(?=.*Nemesis Mob Pit Reaper Killed you 3 times)(?=.*Most Loyal Companion Mira Vale 14m 20s grouped)(?=.*Luckiest Hour 12 PM 2 rare items in 26m 40s, 4\.5 an hour)(?=.*Favorite Campfire Goldshire, Elwynn Forest 12m over 2 camps)(?=.*Most Cast Spell Heroic Strike 5 casts)(?=.*Biggest Single Purchase 6g 20 × Digest Arrow · Vendor)(?=.*Miles Walked vs Mounted vs Flown 1\.50 mi walked 2\.00 mi mounted 0\.50 mi flown)(?=.*What killed you)(?=.*Ghost-Rival 4)(?=.*Fall)/, null, "digest/journey");
        const journey = await app.evaluate(BODY);
        expectNoMatch("the journey tab", journey, bad);
        expectNoMatch("the player's own other character", journey, /Digest Alt|Digest-Alt/);
        const chapters = await app.evaluate(`[...document.querySelectorAll("#body .dg-chapter")].map((c) => c.innerText.replace(/\\s+/g, " "))`);
        expectEqual("the chapters", chapters.length, 2);
        expectMatch("the first chapter splits time, camp and companion at the level-up", chapters[0], /^(?=.*Levels 1 to 9)(?=.*Time spent 8m 30s)(?=.*Camps 1 7m 30s at camp)(?=.*Companions Mira Vale 7m 50s)/);
        expectMatch("the second chapter takes the rest", chapters[1], /^(?=.*Levels 10 to 19)(?=.*Time spent 18m 10s)(?=.*Camps 1 4m 30s at camp)(?=.*Companions Mira Vale 6m 30s)/);
        await app.screenshot(path.join(ctx.dir, "digest-journey.png"));
        await open(app, "digest", /Digest Lane's week of Nov 2(?: 2026)?.*No play recorded in this week\./, null, "digest/week/2026-11-02");
        expectNoMatch("a week the character did not play", await app.evaluate(BODY), bad);
        await app.screenshot(path.join(ctx.dir, "digest-week-empty.png"));
        await open(app, "digest", /^(?=.*Digest Lane's week of)(?=.*Time played)/, /week of Nov 2\b/, "digest/week/2026-13-45");
        expectNoMatch("a malformed week in the address", await app.evaluate(BODY), bad);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "a share card opens from the Recap, a death, the Overview, a level, the fastest dungeon run and the Digest week, draws 1200 by 675 pixels on its map with the route in red when one was walked and saves as a PNG",
    slow: true,
    async run(ctx) {
      const s = ctx.site.share;
      fs.mkdirSync(s.home, { recursive: true });
      writeShare(s.wow);
      expectEqual("exporting the share fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const [from, to] = shotsSpan();
      const cards = path.join(s.home, "cards");
      fs.mkdirSync(cards, { recursive: true });
      const box = (inner) => `document.querySelector(".share-box ${inner}")`;
      const button = (label) => `[...document.querySelectorAll(".share-box .share-actions .sc-btn")].find((b) => b.textContent === ${js(label)})`;
      const recapAt = `sessions/${from}-${to}`;
      const kinds = [
        { kind: "recap", hash: recapAt, press: "#body .recap-actions .share-btn", route: true, shot: true },
        { kind: "death", hash: recapAt, press: "#body .moment.has-share .share-btn", route: true, shot: true },
        { kind: "overview", hash: "overview", press: "#body .ch-head .share-btn", route: true, shot: false },
        { kind: "level", hash: "overview", tab: '#body [data-hist="levels"]', press: '#body .ph-level[data-level="6"] .share-btn', route: true, shot: true },
        { kind: "dungeon", hash: `dungeons/${DEADMINES}/overview`, press: "#body .share-line .share-btn", route: false, map: false, shot: false, who: CLEARED.name },
        { kind: "week", hash: "digest/week/2026-11-16", press: "#body .title-line .share-btn", route: true, shot: false, who: SHARE.name },
      ];
      const sample = `(() => {
        const canvas = document.querySelector(".share-box .share-canvas");
        const { data } = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height);
        const colours = new Set();
        const mapColours = new Set();
        let routeRed = 0;
        let bright = 0;
        let sum = 0;
        for (let y = 0; y < canvas.height; y += 3) {
          for (let x = 0; x < canvas.width; x += 3) {
            const i = (y * canvas.width + x) * 4;
            const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
            const colour = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
            colours.add(colour);
            sum += r + g + b;
            if (r + g + b > 600) bright++;
            if (x >= 500 && y >= 80 && y < 595) {
              mapColours.add(colour);
              if (r > 200 && g < 100 && b < 140) routeRed++;
            }
          }
        }
        const url = canvas.toDataURL("image/png");
        return { width: canvas.width, height: canvas.height, colours: colours.size, mapColours: mapColours.size, routeRed, bright, sum, png: url.slice(url.indexOf(",") + 1) };
      })()`;
      let app = null;
      try {
        app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
        await booted(app);
        await selectCharacter(app, SHARE.name);
        const made = [];
        for (const k of kinds) {
          if (k.who) {
            await selectCharacter(app, k.who);
            await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#char").value === ${JSON.stringify(k.who)}`, `${k.kind}: ${k.who} is shown`, 15000);
          }
          await app.evaluate(`location.hash = ${JSON.stringify(k.hash)}`);
          if (k.tab) {
            await app.until(`document.querySelector(${JSON.stringify(k.tab)}) !== null`, `${k.kind}: the history tab is drawn`, 20000);
            await app.evaluate(`document.querySelector(${JSON.stringify(k.tab)}).click()`);
          }
          await app.until(`document.querySelector(${JSON.stringify(k.press)}) !== null`, `${k.kind}: the Share card button is drawn`, 20000);
          await app.evaluate(`document.querySelector(${JSON.stringify(k.press)}).click()`);
          await app.until(`(() => { const b = ${button("Copy share card")}; return Boolean(b) && !b.disabled; })()`, `${k.kind}: the preview draws the card`, 20000);
          expectEqual(`${k.kind}: the preview is modal`, await app.evaluate(`${box("")}.matches(":modal")`), true);
          expectEqual(`${k.kind}: the card has no error`, await app.evaluate(`${box(".share-status")}.dataset.how`), "");
          expectEqual(`${k.kind}: focus is on Copy share card`, await app.evaluate(`document.activeElement?.textContent`), "Copy share card");
          expectEqual(`${k.kind}: the backdrop switch shows only with a screenshot`, await app.evaluate(`!${box(".switch")}.hidden`), k.shot);
          await app.until(`${box(".share-status")}.textContent === ""`, `${k.kind}: the card is drawn`, 5000);
          const card = await app.evaluate(sample);
          const png = Buffer.from(card.png, "base64");
          fs.writeFileSync(path.join(ctx.dir, `share-${k.kind}.png`), png);
          expectEqual(`${k.kind}: the PNG signature`, [...png.subarray(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
          expectEqual(`${k.kind}: the PNG size`, [png.readUInt32BE(16), png.readUInt32BE(20)], [1200, 675]);
          expectEqual(`${k.kind}: the canvas size`, [card.width, card.height], [1200, 675]);
          if (card.colours < 40 || card.bright < 200) throw mismatch(`${k.kind}: the card is not blank`, "at least 40 colours and 200 bright samples", `${card.colours} colours, ${card.bright} bright samples`);
          if (k.route && card.routeRed < 20) throw mismatch(`${k.kind}: the route in Scarlet red`, "at least 20 red samples on the map", String(card.routeRed));
          if (k.map !== false && card.mapColours < 40) throw mismatch(`${k.kind}: the map sheet is drawn`, "at least 40 colours on the map", String(card.mapColours));
          if (!k.route && card.routeRed !== 0) throw mismatch(`${k.kind}: a card without a route draws none`, "no red samples on the map", String(card.routeRed));
          if (k.shot) {
            await app.evaluate(`${box(".switch")}.click()`);
            await app.until(`${box(".switch")}.classList.contains("on")`, `${k.kind}: the backdrop switch is on`, 5000);
            const behind = await app.evaluate(sample);
            expectEqual(`${k.kind}: the screenshot as backdrop changes the card`, behind.sum !== card.sum, true);
            expectEqual(`${k.kind}: the backdrop is still 1200 by 675`, [behind.width, behind.height], [1200, 675]);
            fs.writeFileSync(path.join(ctx.dir, `share-${k.kind}-backdrop.png`), Buffer.from(behind.png, "base64"));
            await app.evaluate(`${box(".switch")}.click()`);
          }
          if (k.kind === "recap" || k.kind === "dungeon") await app.screenshot(path.join(ctx.dir, `share-${k.kind}-preview.png`));

          const file = await app.evaluate(`(async () => {
            const { savePng } = await import("/sharecard.js");
            const canvas = ${box(".share-canvas")};
            const blob = await new Promise((done) => canvas.toBlob(done, "image/png"));
            return savePng(blob, ${JSON.stringify(cards)}, ${JSON.stringify(k.kind)});
          })()`);
          expectMatch(`${k.kind}: the saved file's name`, path.basename(file), new RegExp(`^Scarlet-${k.kind}-\\d{8}-\\d{6}\\.png$`));
          const onDisk = fs.readFileSync(file);
          expectEqual(`${k.kind}: the saved file is a 1200 by 675 PNG`, [[...onDisk.subarray(0, 8)], onDisk.readUInt32BE(16), onDisk.readUInt32BE(20)], [[137, 80, 78, 71, 13, 10, 26, 10], 1200, 675]);
          made.push(path.basename(file));

          await app.evaluate(`${button("Close")}.click()`);
          await app.until(`document.querySelector(".share-box") === null`, `${k.kind}: Close closes the preview`);
        }
        expectEqual("a saved card per kind", fs.readdirSync(cards).length, kinds.length);

        await app.evaluate(`location.hash = "map"`);
        await app.until(`document.querySelector("#body .map-layers")`, "the Map draws", 15000);
        expectEqual("a view that did not opt in shows no Share card button", await app.evaluate(`document.querySelectorAll("#body .share-btn").length`), 0);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if (app && (await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "Play Journey animates an invented character's trail across two zones, pauses on each moment with its screenshot, and has no button for a character without a path",
    slow: true,
    async run(ctx) {
      const s = ctx.site.journey;
      fs.mkdirSync(s.home, { recursive: true });
      writeJourney(s.wow);
      expectEqual("exporting the journey fixture", exportSite(ctx, s).code, 0);
      const useFolder = (wow) =>
        fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const J = `document.querySelector("#body .jy")`;
      const attr = (name) => `${J}?.dataset.${name}`;
      const key = (name) => `document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`;
      const atStop = (n, shot) => `${attr("stop")} === "${n}" && ${attr("shot")} === "${shot}"`;
      const watch = `(() => {
        window.__ghosts = 0;
        new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => n.classList?.contains("jy-ghost") && window.__ghosts++))).observe(document.body, { subtree: true, childList: true });
      })()`;
      const play = async (app) => {
        await app.evaluate(`location.hash = "character"`);
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .jy-open")`, "the Play journey button shows on the Overview", 15000);
        await app.evaluate(`document.querySelector("#body .jy-open").click()`);
        await app.until(`${attr("state")} && ${attr("state")} !== "loading"`, "the journey view starts playing", 15000);
      };
      const speedUp = (app) => app.evaluate(`${J}.querySelector('.jy-speed [data-speed="4"]').click()`);

      useFolder(s.wow);
      let app = await launch({ exe: ctx.exe, home: s.home });
      try {
        await booted(app);
        await selectCharacter(app, NO_PATH.name);
        await app.evaluate(`location.hash = "character"`);
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .ch-head")`, "the Overview of the character without a path draws", 15000);
        expectEqual("the Play journey button for a character without a path", await app.evaluate(`document.querySelector("#body .jy-open")`), null);
        expectMatch("the Overview of the character without a path", await app.evaluate(BODY), /Still Lane/);

        await selectCharacter(app, JOURNEY.name);
        await app.evaluate(`location.hash = "character"`);
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .jy-open")`, "the Play journey button shows for a character with a path", 15000);
        expectMatch("the rest of the Overview", await app.evaluate(BODY), /^(?=.*Trail Lane)(?=.*Play journey)(?=.*Level 2 Human Warrior)/);
        await app.screenshot(path.join(ctx.dir, "journey-overview.png"));

        await app.evaluate(watch);
        await play(app);
        expectEqual("the route of the journey view", await app.evaluate(`location.hash`), "#journey");
        expectEqual("the view is focused", await app.evaluate(`document.activeElement === ${J}`), true);
        expectEqual("the sidebar is inert behind the view", await app.evaluate(`document.getElementById("nav").hasAttribute("inert")`), true);
        expectEqual("the view fills the window below the title bar", await app.evaluate(`(() => {
          const r = ${J}.getBoundingClientRect();
          const head = document.querySelector("header").getBoundingClientRect();
          return [r.left, r.right - innerWidth, r.top - head.bottom, r.bottom - innerHeight].map(Math.round);
        })()`), [0, 0, 0, 0]);
        expectEqual("the number of stops", await app.evaluate(attr("stops")), "5");
        await app.until(atStop(0, "1"), "the level-up shows its screenshot", 20000);
        expectEqual("the level counter at the level-up", await app.evaluate(attr("level")), "2");
        expectEqual("the zone at the level-up", await app.evaluate(attr("zone")), "Elwynn Forest");
        expectEqual("the picture at the level-up is the screenshot file", await app.evaluate(`${J}.querySelector(".jy-shot").naturalWidth`), 160);
        await app.evaluate(key(" "));
        await app.until(`${attr("state")} === "pause"`, "Space pauses on the level-up");
        expectEqual("the stop stays up while paused", await app.evaluate(atStop(0, "1")), true);
        await app.screenshot(path.join(ctx.dir, "journey-stop-level.png"));
        await app.evaluate(key("ArrowRight"));
        await app.until(`${atStop(1, "0")} && ${attr("state")} === "pause"`, "the right arrow steps on to the death, which has no picture");
        expectEqual("the number of cards", await app.evaluate(attr("cards")), "5");
        expectMatch("the death's caption", await app.evaluate(`${J}.querySelector(".jy-cap").innerText.replace(/\\s+/g, " ")`), /^(Died|Killed by .+) Death, /);
        await app.evaluate(key(" "));
        await app.until(`${attr("state")} === "stop" || ${attr("state")} === "play"`, "Space plays on");
        await app.until(`${attr("zone")} === "Westfall" && ${attr("stop")} === "3" && ${attr("shot")} === "1"`, "the trail crosses into Westfall and the epic item shows its screenshot", 30000);
        expectEqual("stops seen so far, in order", await app.evaluate(attr("seen")), "0 1 2 3");
        expectEqual("stops that showed a picture so far", await app.evaluate(attr("pictured")), "0 2 3");
        expectEqual("the zone crossfade ran once", await app.evaluate(`window.__ghosts`), 1);
        await app.evaluate(key(" "));
        await app.until(`${attr("state")} === "pause"`, "Space pauses on the epic item");
        await app.until(`${J}.querySelector(".jy-ghost") === null`, "the zone crossfade ends");
        await app.screenshot(path.join(ctx.dir, "journey-stop-westfall.png"));

        await app.evaluate(key("ArrowLeft"));
        await app.until(`${atStop(2, "1")} && ${attr("state")} === "pause"`, "the left arrow steps back to the boss kill");
        await app.evaluate(key("ArrowRight"));
        await app.until(atStop(3, "1"), "the right arrow steps on to the epic item");
        await app.evaluate(key("ArrowRight"));
        await app.until(atStop(4, "0"), "the right arrow steps on to the pin, which has no picture");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${attr("state")} === "done"`, "the right arrow past the last stop ends the journey");
        await app.evaluate(key("ArrowLeft"));
        await app.until(`${attr("stop")} === "4"`, "the left arrow at the end goes back to the last stop");
        await app.evaluate(key("Escape"));
        await app.until(`location.hash === "#character" && document.querySelector("#body .jy") === null`, "Escape leaves the journey for the Overview", 15000);
        expectEqual("the sidebar is live again", await app.evaluate(`document.getElementById("nav").hasAttribute("inert")`), false);
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .jy-open")`, "the Overview is back with its button", 15000);
        await app.until(`document.activeElement?.classList.contains("jy-open")`, "the Play journey button has focus", 5000);
        expectEqual("the death's place, from its own death line", await app.evaluate(`window.__TAURI_INTERNALS__.invoke("journey", { character: ${JSON.stringify(JOURNEY.name)} }).then((d) => d.stops.map((t) => [t.moment, t.map, t.x, t.y]).filter((t) => t[0] === "de")[0])`), ["de", 1429, 4800, 6860]);

        await app.evaluate(`window.__frames = 0; const raf = window.requestAnimationFrame.bind(window); window.requestAnimationFrame = (cb) => (window.__frames++, raf(cb))`);
        await play(app);
        await speedUp(app);
        expectEqual("the speed after the 4x button", await app.evaluate(attr("speed")), "4");
        await app.until(`${attr("state")} === "done"`, "playback reaches the end at 4x", 30000);
        expectEqual("stops seen, in order", await app.evaluate(attr("seen")), "0 1 2 3 4");
        expectEqual("stops that showed a picture", await app.evaluate(attr("pictured")), "0 2 3");
        expectEqual("the zone at the end", await app.evaluate(attr("zone")), "Westfall");
        expectEqual("the level at the end", await app.evaluate(attr("level")), "2");
        expectEqual("the replay button", await app.evaluate(`${J}.querySelector(".jy-play").title`), "Replay (Space)");
        await app.evaluate(key(" "));
        await app.until(`${attr("state")} !== "done" && ${attr("seen")}.split(" ").length < 3`, "Space replays from the start");
        await app.evaluate(`${J}.querySelector(".jy-exit").click()`);
        await app.until(`location.hash === "#character" && document.querySelector("#body .jy") === null`, "the Exit button leaves the journey", 15000);
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .jy-open")`, "the Overview draws again", 15000);
        await sleep(300);
        const frames = await app.evaluate(`window.__frames`);
        await sleep(500);
        expectEqual("animation frames asked for after leaving the journey", await app.evaluate(`window.__frames`), frames);
        await app.evaluate(key(" "));
        await app.evaluate(key("ArrowRight"));
        expectEqual("keys after leaving do nothing", await app.evaluate(`location.hash`), "#character");
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }

      const bare = path.join(s.home, "no-wow");
      fs.mkdirSync(bare, { recursive: true });
      useFolder(bare);
      app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, JOURNEY.name);
        await app.evaluate(watch);
        await play(app);
        await speedUp(app);
        await app.until(`${attr("state")} === "done"`, "reduced motion steps from stop to stop to the end", 30000);
        expectEqual("stops seen, in order, with no screenshots to show", await app.evaluate(attr("seen")), "0 1 2 3 4");
        expectEqual("stops that showed a picture", await app.evaluate(attr("pictured")), "");
        expectEqual("crossfades under reduced motion", await app.evaluate(`window.__ghosts`), 0);
        expectEqual("the zone at the end", await app.evaluate(attr("zone")), "Westfall");
        await app.evaluate(key("Escape"));
        await app.until(`location.hash === "#character" && document.querySelector("#body .jy") === null`, "Escape leaves the journey", 15000);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "Play Journey stays correct and light for a long character: a thinned trail that keeps its shape, stops where they happened, one merged card for two boss kills, and an Overview that does not build the journey",
    slow: true,
    async run(ctx) {
      const s = ctx.site.long;
      fs.mkdirSync(s.home, { recursive: true });
      writeLong(s.wow);
      expectEqual("exporting the long journey fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const J = `document.querySelector("#body .jy")`;
      const attr = (name) => `${J}?.dataset.${name}`;
      const key = (name) => `document.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true }))`;
      const asked = `(document.documentElement.dataset.asked ?? "").split(" ")`;
      const ready = `document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .jy-open")`;
      const app = await launch({ exe: ctx.exe, home: s.home });
      try {
        await booted(app);
        await app.evaluate(`(() => {
          const real = window.fetch.bind(window);
          window.fetch = (input, ...rest) => {
            const url = String(input?.url ?? input);
            document.documentElement.dataset.asked = (document.documentElement.dataset.asked ?? "") + " " + url.split("/").pop();
            return real(input, ...rest);
          };
          window.__ghosts = 0;
          new MutationObserver((list) => list.forEach((m) => m.addedNodes.forEach((n) => n.classList?.contains("jy-ghost") && window.__ghosts++))).observe(document.body, { subtree: true, childList: true });
        })()`);
        await selectCharacter(app, LONG.name);
        await app.evaluate(`location.hash = "character"`);
        await app.until(ready, "the Play journey button shows on the Overview of the long character", 15000);
        expectEqual("commands the Overview asked for",[await app.evaluate(`${asked}.includes("overview")`), await app.evaluate(`${asked}.includes("journey")`)], [true, false]);
        await app.screenshot(path.join(ctx.dir, "journey-long-overview.png"));

        const shape = await app.evaluate(`(async () => {
          const d = await window.__TAURI_INTERNALS__.invoke("journey", { character: ${JSON.stringify(LONG.name)} });
          let points = 0;
          let longest = 0;
          let drift = 0;
          for (const [k, seg] of d.segments.entries()) {
            points += seg.t.length;
            for (let i = 0; i < seg.t.length; i++) {
              if (k === 0) drift = Math.max(drift, Math.abs(Math.hypot(seg.x[i] - 5000, seg.y[i] - 5000) - 3000));
              if (i > 0 && !seg.breaks.includes(i)) longest = Math.max(longest, Math.hypot(seg.x[i] - seg.x[i - 1], seg.y[i] - seg.y[i - 1]));
            }
          }
          return {
            points, longest: Math.round(longest), drift: Math.round(drift), bytes: JSON.stringify(d).length,
            segments: d.segments.map((seg) => ({ map: seg.map, zone: seg.zone, n: seg.t.length, first: [seg.x[0], seg.y[0]], last: [seg.x.at(-1), seg.y.at(-1)] })),
            stops: d.stops.map((st) => ({ moment: st.moment, label: st.label, zone: st.zone, map: st.map, x: st.x, y: st.y })),
          };
        })()`);
        console.log(`  long journey: ${shape.points} points in ${shape.segments.length} segments, longest step ${shape.longest}, ${shape.bytes} bytes of JSON`);
        expectEqual("the long journey's segments", shape.segments.map((g) => [g.map, g.zone]), [[1429, "Elwynn Forest"], [1436, "Westfall"]]);
        expectEqual("the trail was thinned under the point budget", shape.points <= 3300 && shape.points >= 1500, true);
        expectEqual("the longest step stays within 2% of the map", shape.longest <= 200, true);
        expectEqual("the thinned trail stays on the circle it walked", shape.drift <= 40, true);
        expectEqual("the Westfall walk keeps both ends", [shape.segments[1].first, shape.segments[1].last], [[5000, 4000], [6990, 4995]]);
        expectEqual("the stops", shape.stops.map((t) => [t.moment, t.zone, t.map, t.x, t.y]), [
          ["lv", "Elwynn Forest", 1429, shape.stops[0].x, shape.stops[0].y],
          ["bk", "The Deadmines", null, null, null],
          ["bk", "The Deadmines", null, null, null],
          ["de", shape.stops[3].zone, 1581, 2500, 3500],
        ]);
        expectMatch("the death's caption", shape.stops[3].label, /^Killed by Defias Thug$/);

        await app.evaluate(`document.querySelector("#body .jy-open").click()`);
        await app.until(`${attr("state")} && ${attr("state")} !== "loading"`, "the long journey starts playing", 30000);
        expectEqual("stops and cards", [await app.evaluate(attr("stops")), await app.evaluate(attr("cards"))], ["4", "3"]);
        await app.evaluate(`${J}.querySelector('.jy-speed [data-speed="4"]').click()`);
        await app.until(`${attr("state")} === "done"`, "the long journey plays to the end at 4x", 90000);
        expectEqual("stops seen, in order", await app.evaluate(attr("seen")), "0 1 2 3");
        expectEqual("crossfades for a trail that crosses one border", await app.evaluate(`window.__ghosts <= 1`), true);
        await app.evaluate(key("Escape"));
        await app.until(`location.hash === "#character" && document.querySelector("#body .jy") === null`, "Escape leaves the long journey", 15000);
        await app.until(`${ready} && document.activeElement?.classList.contains("jy-open")`, "the Play journey button has focus after the Overview redraws", 15000);

        await app.evaluate(`document.querySelector("#body .jy-open").click()`);
        await app.until(`${attr("state")} && ${attr("state")} !== "loading"`, "the long journey plays again", 30000);
        await app.until(`${attr("stop")} === "0"`, "the level-up card shows", 60000);
        await app.evaluate(key(" "));
        await app.until(`${attr("state")} === "pause"`, "Space pauses on the level-up");
        await app.evaluate(key("ArrowRight"));
        await app.until(`${attr("stop")} === "1" && ${attr("state")} === "pause"`, "the right arrow steps to the merged boss card");
        expectEqual("the zone on the boss card", await app.evaluate(attr("zone")), "The Deadmines");
        expectMatch("the merged boss card's caption", await app.evaluate(`${J}.querySelector(".jy-cap").innerText.replace(/\\s+/g, " ")`), /Mr\. Smite and 1 more/);
        await app.screenshot(path.join(ctx.dir, "journey-long-bosses.png"));
        await app.evaluate(key("ArrowRight"));
        await app.until(`${attr("stop")} === "3" && ${attr("state")} === "pause"`, "the right arrow skips the merged boss kill to the death");
        expectEqual("the zone on the death card", await app.evaluate(attr("zone")), shape.stops[3].zone);
        expectMatch("the death's caption", await app.evaluate(`${J}.querySelector(".jy-cap").innerText.replace(/\\s+/g, " ")`), /Killed by Defias Thug/);
        await app.screenshot(path.join(ctx.dir, "journey-long-death.png"));
        await app.evaluate(key("Escape"));
        await app.until(`location.hash === "#character" && document.querySelector("#body .jy") === null`, "Escape leaves the long journey again", 15000);
        expectEqual("the commands that built a journey", await app.evaluate(`${asked}.filter((c) => c === "journey").length`), 3);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Dungeons view shows runs, bosses, creatures, loot and a floor map with kill places for an invented dungeon, and says so when there are none",
    slow: true,
    async run(ctx) {
      const s = ctx.site.dungeons;
      fs.mkdirSync(s.home, { recursive: true });
      writeDungeons(s.wow);
      expectEqual("exporting the dungeons fixture", exportSite(ctx, s).code, 0);
      expectEqual("rows in tables/dungeon_runs.csv", csvRows(path.join(s.out, DELVE.name, "tables/dungeon_runs.csv")), 2);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      let still = [];
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, DELVE.name);
        const tabs = [
          ["overview", /^(?=.*The Deadmines)(?=.*Shadowfang Keep)(?=.*Runs 2)(?=.*Bosses killed)(?=.*Deaths 1)(?=.*Run times)/],
          ["bosses", /^(?=.*Foreman Ashgrove)(?=.*Gearwright Mox)(?=.*Captain Vane)(?=.*Ashgrove's Mallet)/],
          ["creatures", /^(?=.*Defias Pillager)(?=.*Defias Miner)/],
          ["loot", /^(?=.*Defias Pillager)(?=.*Rusted Cutlass)/],
          ["map", /^(?=.*Upper Mine)(?=.*Foundry)(?=.*Foreman Ashgrove)(?=.*Kill places)/],
        ];
        for (const [tab, shows] of tabs) {
          await open(app, "dungeons", shows, null, `dungeons/${DEADMINES}/${tab}`);
          expectNoMatch(`the ${tab} tab`, await app.evaluate(BODY), /could not be drawn|undefined|NaN|No dungeon runs recorded yet/);
          if (tab === "overview") still = await app.evaluate(TILES);
          await app.screenshot(path.join(ctx.dir, `dungeons-${tab}.png`));
        }
        const drawn = (index, settled) =>
          app.evaluate(`(async () => {
            document.querySelectorAll(".dg-floors button")[${index}].click();
            const canvas = document.querySelector(".dg-stage canvas");
            const lighted = () => {
              const px = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
              let n = 0;
              for (let i = 0; i < px.length; i += 16) if (px[i] > 60 || px[i + 1] > 60 || px[i + 2] > 60) n++;
              return n;
            };
            const shown = () => ${patternExpression(settled)}.test(document.querySelector(".dg-stage > p")?.textContent ?? "");
            await new Promise((r) => setTimeout(r, 600));
            let lit = lighted();
            for (const end = Date.now() + 10000; (lit < 500 || !shown()) && Date.now() < end; lit = lighted()) await new Promise((r) => setTimeout(r, 100));
            const sheet = document.querySelector(".dg-plot");
            let dots = 0;
            if (sheet && !sheet.closest("[hidden]")) {
              const data = sheet.getContext("2d").getImageData(0, 0, sheet.width, sheet.height).data;
              for (let i = 0; i < data.length; i += 4) if (data[i + 2] > 150 && data[i] < 120) dots++;
            }
            return { lit, dots, status: document.querySelector(".dg-stage > p")?.textContent ?? "", hits: (canvas._hits ?? []).map((h) => h.text) };
          })()`);
        const sheet = await drawn(0, /no coordinates/);
        if (sheet.lit < 500) throw mismatch("lit pixels on the drawn floor's canvas", "500 or more", String(sheet.lit));
        expectMatch("the drawn floor's status", sheet.status, /no coordinates/);
        if (sheet.dots < 100) throw mismatch("pixels of creature dots in the Kill places plot", "100 or more", String(sheet.dots));
        await app.screenshot(path.join(ctx.dir, "dungeons-floor-drawn.png"));
        await app.evaluate(`document.querySelector(".dg-plot").scrollIntoView({ block: "center" })`);
        await app.screenshot(path.join(ctx.dir, "dungeons-kill-places.png"));
        const minimap = await drawn(1, /^6 of 7 kill places on this floor\.$/);
        if (minimap.lit < 500) throw mismatch("lit pixels on the minimap floor's canvas", "500 or more", String(minimap.lit));
        expectMatch("the minimap floor's status", minimap.status, /^6 of 7 kill places on this floor\.$/);
        expectEqual("kill places of the minimap floor that carry a creature's id instead of its name", minimap.hits.filter((text) => /^Creature \d+\|/.test(text)).length, 0);
        expectEqual("kill places of the minimap floor named Defias Pillager", minimap.hits.filter((text) => text.startsWith("Defias Pillager|")).length > 0, true);
        await app.screenshot(path.join(ctx.dir, "dungeons-floor-minimap.png"));
        await open(app, "dungeons", /Fixture Hall 30/, null, `dungeons/${DEADMINES}/overview`);
        const picked = await app.evaluate(`(() => {
          const list = document.querySelector("#body .dg-list");
          list.scrollTop = list.scrollHeight;
          const body = document.querySelector("#body");
          body.scrollTop = body.scrollHeight;
          const items = [...list.querySelectorAll(".dg-item")];
          const item = items[items.length - 2];
          const top = item.getBoundingClientRect().top;
          item.click();
          return { instance: item.dataset.instance, top, list: list.scrollTop };
        })()`);
        if (picked.list < 1) throw mismatch("how far the Dungeons list scrolled", "more than 0", String(picked.list));
        await app.until(`document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .dg-item.active")?.dataset.instance === ${JSON.stringify(picked.instance)}`, `the dungeon picked low in the list opens`);
        const landed = await app.evaluate(`document.querySelector("#body .dg-item.active").getBoundingClientRect().top`);
        if (Math.abs(landed - picked.top) >= 1) throw mismatch("where the picked dungeon sits after the click", String(picked.top), String(landed));
        await app.screenshot(path.join(ctx.dir, "dungeons-picked-low.png"));
        await open(app, "dungeons", /Shadowfang Keep/, null, "dungeons/33/map");
        await open(app, "dungeons", /No runs recorded yet|No kill places recorded yet/, null, "dungeons/33/overview");
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
        if (!still.some(([, to]) => to)) throw mismatch("dungeon tiles marked to count up", "one or more", JSON.stringify(still));
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
      const moving = await launch({ exe: ctx.exe, home: s.home, reducedMotion: false });
      try {
        await booted(moving);
        await selectCharacter(moving, DELVE.name);
        await moving.evaluate(`location.hash = "storage"`);
        await moving.until(`document.querySelector("#nav .item.active")?.dataset.key === "settings" && document.querySelector("#body.play, #body .play") === null`, "the page the app resumed on is left");
        await moving.evaluate(`window.__sawPlay = false; window.__frames = new Set(); new MutationObserver(() => {
          if (document.querySelector("#body .dg.play")) window.__sawPlay = true;
          const counted = document.querySelector("#body .dg .sc-num[data-count]");
          if (counted) window.__frames.add(counted.textContent);
        }).observe(document.body, { subtree: true, attributes: true, attributeFilter: ["class"], childList: true, characterData: true })`);
        await open(moving, "dungeons", /Run times/, null, `dungeons/${DEADMINES}/overview`);
        await moving.until(`window.__sawPlay`, "the Dungeons overview starts its entrance", 1500);
        await moving.until(`!document.querySelector("#body .play")`, "the Dungeons overview finishes its entrance", 6000);
        const frames = await moving.evaluate(`[...window.__frames]`);
        if (frames.length < 3) throw mismatch("values the first counted dungeon tile showed while counting up", "3 or more", JSON.stringify(frames));
        expectEqual("the dungeon tiles after the entrance", await moving.evaluate(TILES), still);
        await open(moving, "dungeons", /Defias Pillager/, null, `dungeons/${DEADMINES}/creatures`);
        await moving.until(`document.querySelector("#body .play .dg-share i")?.getAnimations().length > 0`, "the creature share bars grow in", 1500);
      } finally {
        if ((await moving.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Dungeons view draws floor plans with kill places and boss pins without OpenMap, a boss killed with no kill place pinned where the encounter journal puts it, one with neither listed with no pin, and a dungeon without plans still asks for OpenMap",
    slow: true,
    async run(ctx) {
      const s = ctx.site.plans;
      fs.mkdirSync(s.home, { recursive: true });
      writePlans(s.wow);
      expectEqual("exporting the floor plans fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, PLANS.name);
        await open(app, "dungeons", /Gnomeregan/, null, `dungeons/${GNOMEREGAN}/map`);
        await app.until(`document.querySelectorAll(".dg-floors button").length === 5`, "the five levels of Gnomeregan are offered");
        const level = (index) =>
          app.evaluate(`(async () => {
            const canvas = document.querySelector(".dg-stage canvas");
            canvas._hits = undefined;
            document.querySelectorAll(".dg-floors button")[${index}].click();
            const status = () => document.querySelector(".dg-stage > p")?.textContent ?? "";
            for (const end = Date.now() + 10000; (canvas._hits === undefined || !/ of 7 kill places on this floor\\.$/.test(status())) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
            const px = canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data;
            let lit = 0;
            for (let i = 0; i < px.length; i += 16) if (px[i] > 60 || px[i + 1] > 60 || px[i + 2] > 60) lit++;
            return {
              lit,
              status: status(),
              credit: document.querySelector(".dg-credit").hidden ? "" : document.querySelector(".dg-credit").textContent,
              hits: (canvas._hits ?? []).map((h) => h.text).sort(),
              pins: [...document.querySelectorAll(".dg-pins li")].map((li) => ({ name: li.querySelector(".dg-pinname").textContent, pin: li.querySelector(".dg-pin")?.textContent ?? null, here: !li.classList.contains("dg-dim"), kills: li.querySelector("b").textContent })),
              plot: document.querySelector(".dg-plot")?.closest("[hidden]") !== null,
              names: [...document.querySelectorAll(".dg-floors button")].map((b) => b.textContent),
              body: document.querySelector("#body").innerText,
            };
          })()`);
        const spots = Object.values(PLAN_SPOTS);
        const levels = ["l1", "l2", "l3", "l4", "l5"];
        const plans = JSON.parse(read(path.join(REPO, "app", "maps-dark", "instances", "plans.json")))[String(GNOMEREGAN)].plans;
        const here = (key) => spots.filter((p) => levelsOf(plans, p).includes(key));
        const dots = (key) => here(key).map((p) => `${p.name}|${p.kills} ${p.kills === 1 ? "kill" : "kills"} here`);
        const journal = { name: "Electrocutioner 6000", level: "l2" };
        const UNPLACED = "Test Boss Unplaced";
        const pinned = (key) => [...here(key).filter((p) => p.boss && levelsOf(plans, p)[0] === key).map((p) => `${p.name}|${p.kills} ${p.kills === 1 ? "kill" : "kills"}`), ...(key === journal.level ? [`${journal.name}|1 kill`] : [])];
        for (const [index, key] of levels.entries()) {
          const got = await level(index);
          expectEqual(`the level names on the picker`, got.names, ["Level 1", "Level 2", "Level 3", "Level 4", "Tinkers' Court"]);
          if (got.lit < 500) throw mismatch(`lit pixels on the plan of ${key}`, "500 or more", String(got.lit));
          expectEqual(`the credit under ${key}`, got.credit, "Terrain © Blizzard Entertainment. Drawn by Scarlet.");
          expectEqual(`the status of ${key}`, got.status, `${here(key).length} of ${spots.length} kill places on this floor.`);
          expectEqual(`the kill places and pins drawn on ${key}`, got.hits, [...dots(key), ...pinned(key)].sort());
          expectEqual(`the Kill places plot is hidden on ${key}`, got.plot, true);
          expectNoMatch(`the Map tab on ${key}`, got.body, /OpenMap|undefined|NaN/);
          const rows = got.pins.map((p, i) => ({ name: p.name, pin: p.name === UNPLACED ? null : String(i + 1), here: pinned(key).some((t) => t.startsWith(`${p.name}|`)), kills: "1 kill" }));
          expectEqual(`the boss list beside ${key}`, got.pins, rows);
          expectEqual(`the bosses listed`, got.pins.map((p) => p.name).sort(), ["Electrocutioner 6000", "Grubbis", "Mekgineer Thermaplugg", UNPLACED]);
          await app.screenshot(path.join(ctx.dir, `dungeons-plan-${key}.png`));
        }
        const zoom = await app.evaluate(`(async () => {
          const canvas = document.querySelector(".dg-stage canvas");
          const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
          const at = () => (canvas._hits ?? []).map((h) => [h.text, h.x, h.y]);
          const status = () => document.querySelector(".dg-stage > p")?.textContent ?? "";
          const button = (label) => document.querySelector('.dg-stage .map-zoom button[aria-label="' + label + '"]');
          const off = (got, want) => got.length === want.length ? Math.max(0, ...got.map((g, i) => (g[0] === want[i][0] ? Math.hypot(g[1] - want[i][1], g[2] - want[i][2]) : Infinity))) : Infinity;
          const around = (list, k) => list.map(([t, x, y]) => [t, canvas.width / 2 + (x - canvas.width / 2) * k, canvas.height / 2 + (y - canvas.height / 2) * k]);
          const r = canvas.getBoundingClientRect();
          const cx = r.left + r.width / 2;
          const cy = r.top + r.height / 2;
          const fit = at();
          const before = status();
          const atFit = { out: button("Zoom out").disabled, reset: button("Reset zoom").disabled };
          canvas.dispatchEvent(new WheelEvent("wheel", { deltaY: -100, clientX: cx, clientY: cy, cancelable: true, bubbles: true }));
          await frame();
          const wheel = off(at(), around(fit, 1.15));
          button("Zoom in").click();
          await frame();
          const zoomed = at();
          const buttonOff = off(zoomed, around(fit, 1.15 * 1.3));
          const cursor = canvas.style.cursor;
          canvas.dispatchEvent(new PointerEvent("pointerdown", { pointerId: 1, button: 0, clientX: cx, clientY: cy, bubbles: true }));
          canvas.dispatchEvent(new PointerEvent("pointermove", { pointerId: 1, clientX: cx + 40, clientY: cy + 20, bubbles: true }));
          canvas.dispatchEvent(new PointerEvent("pointerup", { pointerId: 1, clientX: cx + 40, clientY: cy + 20, bubbles: true }));
          await frame();
          const dx = (40 / r.width) * canvas.width;
          const dy = (20 / r.height) * canvas.height;
          const pan = off(at(), zoomed.map(([t, x, y]) => [t, x + dx, y + dy]));
          const during = status();
          button("Reset zoom").click();
          await frame();
          return { atFit, wheel, button: buttonOff, cursor, pan, reset: off(at(), fit), status: [before, during, status()].every((s) => s === before), hits: fit.length };
        })()`);
        expectEqual("the zoom out and reset buttons on a fitted floor", zoom.atFit, { out: true, reset: true });
        if (zoom.hits < 1) throw mismatch("marks on the last level before zooming", "1 or more", String(zoom.hits));
        for (const step of ["wheel", "button", "pan", "reset"]) if (!(zoom[step] < 1)) throw mismatch(`how far the marks sit from where the ${step} step puts them, in canvas pixels`, "under 1", String(zoom[step]));
        expectEqual("the cursor over a zoomed floor", zoom.cursor, "grab");
        expectEqual("the floor's status stays the same while zoomed and panned", zoom.status, true);
        await app.evaluate(`(async () => {
          for (let i = 0; i < 3; i++) document.querySelector('.dg-stage .map-zoom button[aria-label="Zoom in"]').click();
          await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        })()`);
        await app.screenshot(path.join(ctx.dir, "dungeons-plan-zoomed.png"));
        await open(app, "dungeons", /The Deadmines/, null, `dungeons/${DEADMINES}/map`);
        await app.until(`/OpenMap is not installed/.test(document.querySelector("#body").innerText)`, "a dungeon without plans says OpenMap is missing");
        expectEqual("a dungeon without plans draws no floor", await app.evaluate(`document.querySelector(".dg-stage")`), null);
        await app.screenshot(path.join(ctx.dir, "dungeons-no-plans.png"));
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the watcher finishes the last fight of a combat log the game still holds open once the log stopped growing for the settle time",
    slow: true,
    async run(ctx) {
      const s = ctx.site.rulesWatch;
      fs.mkdirSync(s.home, { recursive: true });
      writeFights(s.wow);
      const logs = path.join(s.wow, "_forever_", "Logs");
      fs.mkdirSync(logs, { recursive: true });
      const fd = fs.openSync(path.join(logs, RULES_LOG), "w");
      fs.writeSync(fd, rulesLog());
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: true, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const payload = path.join(s.out, FIGHTS.name, "payloads", `fl-${FIGHTS.name}.scl`);
      const fights = () => (fs.existsSync(payload) ? readScl(payload).split("\n").filter((line) => /\tFT\t/.test(line)).length : 0);
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_LOG_SETTLE_SECS: "4" } });
      try {
        await booted(app);
        const started = Date.now();
        while (fights() < 3 && Date.now() - started < 40_000) await sleep(250);
        expectEqual("the fights of the log, the last of them final once the log was quiet for the settle time", fights(), 3);
      } finally {
        fs.closeSync(fd);
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Dungeons view draws kill places and boss pins that come from a combat log",
    slow: true,
    async run(ctx) {
      const s = ctx.site.combatApp;
      fs.mkdirSync(s.home, { recursive: true });
      writeCombat(s.wow);
      writeCombatLog(s.wow, "all");
      expectEqual("exporting the combat log fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const frames = JSON.parse(read(path.join(REPO, "app", "maps-dark", "instances", "plans.json")))[String(GNOMEREGAN)].plans;
      const spots = Object.values(COMBAT_SPOTS);
      const here = (key) => spots.filter((p) => levelsOf(frames, p).includes(key));
      const pinnedOn = (key) => spots.filter((p) => p.boss && levelsOf(frames, p)[0] === key);
      const kills = (p) => `${p.kills} ${p.kills === 1 ? "kill" : "kills"}`;
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, COMBAT.name);
        await open(app, "dungeons", /Gnomeregan/, null, `dungeons/${GNOMEREGAN}/map`);
        await app.until(`document.querySelectorAll(".dg-floors button").length === ${frames.length}`, "the levels of Gnomeregan are offered");
        for (const [index, plan] of frames.entries()) {
          const want = here(plan.key);
          const got = await app.evaluate(`(async () => {
            const canvas = document.querySelector(".dg-stage canvas");
            canvas._hits = undefined;
            document.querySelectorAll(".dg-floors button")[${index}].click();
            const status = () => document.querySelector(".dg-stage > p")?.textContent ?? "";
            for (const end = Date.now() + 10000; (canvas._hits === undefined || !/ kill places on this floor\\.$/.test(status())) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
            return {
              status: status(),
              hits: (canvas._hits ?? []).map((h) => h.text).sort(),
              pins: [...document.querySelectorAll(".dg-pins li")].map((li) => ({ name: li.querySelector(".dg-pinname").textContent, pin: li.querySelector(".dg-pin")?.textContent ?? null, here: !li.classList.contains("dg-dim"), kills: li.querySelector("b").textContent })),
            };
          })()`);
          expectEqual(`the status of ${plan.key}`, got.status, `${want.length} of ${spots.length} kill places on this floor.`);
          expectEqual(`the kill places and pins drawn on ${plan.key}`, got.hits, [...want.map((p) => `${p.name}|${kills(p)} here`), ...pinnedOn(plan.key).map((p) => `${p.name}|${kills(p)}`)].sort());
          expectEqual(`the boss list beside ${plan.key}`, got.pins, spots.filter((p) => p.boss).map((p, i) => ({ name: p.name, pin: String(i + 1), here: pinnedOn(plan.key).includes(p), kills: "1 kill" })));
          await app.screenshot(path.join(ctx.dir, `dungeons-combat-${plan.key}.png`));
        }
        const named = await app.evaluate(`(async () => {
          const select = document.querySelector('select[aria-label="Creature"]');
          const canvas = document.querySelector(".dg-stage canvas");
          const options = [...select.options].map((o) => o.textContent).sort();
          const chips = [...document.querySelectorAll(".dg-chip")].map((c) => c.textContent).sort();
          document.querySelectorAll(".dg-floors button")[0].click();
          canvas._hits = undefined;
          select.value = "${COMBAT_SPOTS.rust.npc}";
          select.onchange();
          for (const end = Date.now() + 10000; (canvas._hits === undefined || document.querySelectorAll(".dg-chip").length !== 1) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
          return { options, chips, filtered: { chips: [...document.querySelectorAll(".dg-chip")].map((c) => c.textContent), hits: (canvas._hits ?? []).map((h) => h.text).sort() } };
        })()`);
        const listed = spots.map((p) => `${p.name} (${p.kills})`).sort();
        expectEqual("the creatures the Creature menu offers, by the names of the client's cache", named.options, ["All creatures", ...listed].sort());
        expectEqual("the creature chips under the map", named.chips, spots.map((p) => `${p.name} ${p.kills}`).sort());
        expectEqual("the chips and kill places when one creature is picked", named.filtered, { chips: [`${COMBAT_SPOTS.rust.name} 1`], hits: [`${COMBAT_SPOTS.rust.name}|1 kill here`, ...pinnedOn(frames[0].key).map((p) => `${p.name}|${kills(p)}`)].sort() });
        await open(app, "dungeons", new RegExp(COMBAT_SPOTS.slime.name), null, `dungeons/${GNOMEREGAN}/creatures`);
        const rows = await app.evaluate(`[...document.querySelectorAll(".dg-creature:not(.dg-heads)")].map((r) => r.querySelector(".dg-cname").textContent + " " + r.querySelector("b").textContent).sort()`);
        expectEqual("the creatures tab names every hidden kill the combat log placed, each counted once", rows, spots.map((p) => `${p.name} ${p.kills}`).sort());
        await app.screenshot(path.join(ctx.dir, "dungeons-combat-creatures.png"));
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Dungeons view puts a kill place and a boss pin on the level that has floor under them, and on the frames' answer where no level has floor",
    slow: true,
    async run(ctx) {
      const s = ctx.site.masks;
      const folder = path.join(path.dirname(s.home), "exe");
      fs.mkdirSync(s.home, { recursive: true });
      writeMasks(s.wow);
      expectEqual("exporting the masked instance fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      fs.mkdirSync(folder, { recursive: true });
      const exe = path.join(folder, path.basename(ctx.exe));
      fs.copyFileSync(ctx.exe, exe);
      writeMaskHall(path.join(folder, "dark", "instances"));
      expectEqual("the copy of the app carries no detail folder", fs.existsSync(path.join(folder, "detail")), false);
      const spots = Object.values(MASK_SPOTS);
      for (const p of spots) expectEqual(`the levels the rule gives ${p.name}`, levelsOf(MASK_PLANS, p), p.levels);
      const here = (key) => spots.filter((p) => p.levels.includes(key));
      const kills = (p) => `${p.kills} ${p.kills === 1 ? "kill" : "kills"}`;
      const pinned = (key) => here(key).filter((p) => p.boss && p.levels[0] === key);
      const app = await launch({ exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, MASKS.name);
        await open(app, "dungeons", /Mask Hall/, null, `dungeons/${MASK_HALL}/map`);
        await app.until(`document.querySelectorAll(".dg-floors button").length === ${MASK_PLANS.length}`, "the two levels of Mask Hall are offered");
        for (const [index, plan] of MASK_PLANS.entries()) {
          const got = await app.evaluate(`(async () => {
            const canvas = document.querySelector(".dg-stage canvas");
            canvas._hits = undefined;
            document.querySelectorAll(".dg-floors button")[${index}].click();
            const status = () => document.querySelector(".dg-stage > p")?.textContent ?? "";
            for (const end = Date.now() + 10000; (canvas._hits === undefined || !/ kill places on this floor\\.$/.test(status())) && Date.now() < end; ) await new Promise((r) => setTimeout(r, 100));
            return {
              names: [...document.querySelectorAll(".dg-floors button")].map((b) => b.textContent),
              status: status(),
              hits: (canvas._hits ?? []).map((h) => h.text).sort(),
              pins: [...document.querySelectorAll(".dg-pins li")].map((li) => ({ name: li.querySelector(".dg-pinname").textContent, pin: li.querySelector(".dg-pin")?.textContent ?? null, here: !li.classList.contains("dg-dim"), kills: li.querySelector("b").textContent })),
            };
          })()`);
          expectEqual(`the level names on the picker`, got.names, MASK_PLANS.map((p) => p.name));
          expectEqual(`the status of ${plan.key}`, got.status, `${here(plan.key).length} of ${spots.length} kill places on this floor.`);
          expectEqual(`the kill places and pins drawn on ${plan.key}`, got.hits, [...here(plan.key).map((p) => `${p.name}|${kills(p)} here`), ...pinned(plan.key).map((p) => `${p.name}|${kills(p)}`)].sort());
          const bosses = spots.filter((p) => p.boss);
          expectEqual(`the boss list beside ${plan.key}`, got.pins.map((p) => p.name).sort(), bosses.map((p) => p.name).sort());
          expectEqual(`the bosses pinned on ${plan.key}`, got.pins.filter((p) => p.here).map((p) => p.name).sort(), pinned(plan.key).map((p) => p.name).sort());
          expectEqual(`the pin numbers beside ${plan.key}`, got.pins.map((p) => p.pin), got.pins.map((_, i) => String(i + 1)));
          await app.screenshot(path.join(ctx.dir, `dungeons-masks-${plan.key}.png`));
        }
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Map view draws the map's art behind the paths",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
      const covered = `(() => {
        const canvas = document.querySelector("#map-canvas");
        const c = canvas.getContext("2d", { willReadFrequently: true });
        const px = c.getImageData(0, 0, canvas.width, canvas.height).data;
        let seen = 0, total = 0;
        for (let i = 3; i < px.length; i += 4 * 61) {
          total++;
          if (px[i] > 0) seen++;
        }
        return seen / total;
      })()`;
      await app.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
      await app.screenshot(path.join(ctx.dir, "map-art.png"));
      await app.evaluate(`(() => {
        window.__drawn = [];
        const real = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (img, x, y, w, h) {
          if (this.canvas.id === "map-canvas" && img.width > 100) window.__drawn.push([x, y, w, h, img.width / img.height]);
          return real.apply(this, arguments);
        };
      })()`);
      const frames = `(async () => {
        window.__drawn = [];
        await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
        const c = document.querySelector("#map-canvas");
        const covers = (d) => d[0] <= 1 && d[1] <= 1 && d[0] + d[2] >= c.width - 1 && d[1] + d[3] >= c.height - 1;
        const last = window.__drawn.slice(-2);
        return { count: window.__drawn.length, main: last.at(-1), under: last.length > 1 ? last[0] : null, mainCovers: last.length ? covers(last.at(-1)) : null, underCovers: last.length > 1 ? covers(last[0]) : null };
      })()`;
      let seen = null;
      for (let i = 0; i < 15; i++) {
        await app.evaluate(`document.querySelector('#body .map-zoom button[aria-label="Zoom out"]').click()`);
        seen = await app.evaluate(frames);
        if (seen.mainCovers === false) break;
      }
      if (seen.mainCovers !== false) throw mismatch("zooming out of the Map view", "the map's art ends inside the canvas", JSON.stringify(seen));
      if (!seen.under) throw mismatch("the land around the map's art in the Map view", "drawn under the map's art", "no image of it");
      if (!seen.underCovers) throw mismatch("the canvas past the map's art in the Map view", "covered by the land around it", JSON.stringify(seen.under));
      await app.screenshot(path.join(ctx.dir, "map-around.png"));
    },
  },
  {
    lane: "app",
    name: "with live maps on the Map view opens a map's detail file in a Worker and draws it live, sharp at 16x and under the paths, and draws the sheet as before with the setting off, the file absent, the file corrupt, the context lost or the Worker failing",
    slow: true,
    async run(ctx) {
      const s = ctx.site.live;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      const NOWHERE = { name: "Nowhere-Fixture", account: "E2ENOWHERE", sessions: [{ start: 1796200000, lines: [
        [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3500, 60],
        [1, "Z", 9999, 0, "none", 0, "Nowhere Land", "Nowhere Land"],
        ...[[4000, 4000], [4200, 4300], [4600, 4400], [5000, 4200]].map(([x, y], i) => [2 + i * 5, "P", 9999, x, y, 3]),
        [60, "ES"],
      ] }] };
      const nowhere = savedVariablesPath(s.wow, NOWHERE);
      fs.mkdirSync(path.dirname(nowhere), { recursive: true });
      fs.writeFileSync(nowhere, savedVariables(NOWHERE, null));
      expectEqual("exporting the live map fixture", exportSite(ctx, s).code, 0);
      const folder = path.join(path.dirname(s.out), "map-detail");
      const file = path.join(folder, `${ELWYNN}.detail`);
      const setting = (on) => fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, live_maps: on, upload: { enabled: false, server: ctx.website.url } }));
      const covered = `(() => {
        const canvas = document.querySelector("#map-canvas");
        const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
        let seen = 0, total = 0;
        for (let i = 3; i < px.length; i += 4 * 61) { total++; if (px[i] > 0) seen++; }
        return seen / total;
      })()`;
      const blocks = `(() => {
        const c = document.querySelector("#map-canvas");
        const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
        const across = 48, down = 36, out = [];
        for (let by = 0; by < down; by++) for (let bx = 0; bx < across; bx++) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = Math.floor(by * c.height / down); y < Math.floor((by + 1) * c.height / down); y += 2)
            for (let x = Math.floor(bx * c.width / across); x < Math.floor((bx + 1) * c.width / across); x += 2) {
              const i = (y * c.width + x) * 4;
              r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
            }
          out.push(r / n, g / n, b / n);
        }
        return out;
      })()`;
      const lineWidth = `(() => {
        const c = document.querySelector("#map-canvas");
        const W = c.width, H = c.height;
        const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, W, H).data;
        const widths = [];
        for (let k = 1; k <= 8; k++) {
          const x = Math.floor((W * k) / 9);
          const col = new Float64Array(H);
          for (let y = 0; y < H; y++) { const i = (y * W + x) * 4; col[y] = 0.3 * px[i] + 0.59 * px[i + 1] + 0.11 * px[i + 2]; }
          const dev = new Float64Array(H);
          for (let y = 0; y < H; y++) {
            const near = [];
            for (let j = Math.max(0, y - 15); j <= Math.min(H - 1, y + 15); j++) near.push(col[j]);
            near.sort((a, b) => a - b);
            dev[y] = col[y] - near[near.length >> 1];
          }
          for (let y = 3; y < H - 3; y++) {
            const d = Math.abs(dev[y]);
            if (d < 6 || d < Math.abs(dev[y - 1]) || d <= Math.abs(dev[y + 1])) continue;
            let sum = d;
            for (const step of [-1, 1]) for (let j = y + step; j > 0 && j < H - 1 && Math.sign(dev[j]) === Math.sign(dev[y]) && Math.abs(dev[j]) >= 0.1 * d; j += step) sum += Math.abs(dev[j]);
            widths.push(sum / d);
          }
        }
        widths.sort((a, b) => a - b);
        return { lines: widths.length, median: widths.length ? widths[widths.length >> 1] : null };
      })()`;
      const zoomTo = (factor) => `(async () => {
        const c = document.querySelector("#map-canvas");
        const r = c.getBoundingClientRect();
        const wheel = (deltaY) => c.dispatchEvent(new WheelEvent("wheel", { deltaY, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, cancelable: true, bubbles: true }));
        const frame = () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
        for (let i = 0; i < 90; i++) {
          const have = window.__sheet[2] / c.width;
          if (Math.abs(Math.log(have / ${factor})) < 0.07) break;
          wheel(have < ${factor} ? -100 : 100);
          await frame();
        }
        await new Promise((done) => setTimeout(done, 400));
        await frame();
        return window.__sheet[2] / c.width;
      })()`;
      const fit = `(async () => {
        document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
        await new Promise((done) => setTimeout(done, 500));
        await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
      })()`;
      const marker = `document.querySelector("#map-canvas").dataset.live ?? null`;
      const liveStatus = (app) => app.evaluate(`(async () => (await import("/bridge.js")).invoke("map_art_status"))()`).then((got) => got.live);
      const meanDiff = (a, b) => a.reduce((sum, v, i) => sum + Math.abs(v - b[i]), 0) / a.length;
      const session = async (on, run) => {
        setting(on);
        const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
        try {
          await booted(app);
          await selectCharacter(app, TESTA);
          await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
          await app.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
          return await run(app);
        } finally {
          if ((await app.close()) === 3) ctx.breach = true;
        }
      };
      const sheet = async (app) => {
        await sleep(1500);
        expectEqual("the live marker when nothing should draw live", await app.evaluate(marker), null);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
        return app.evaluate(blocks);
      };

      const baked = await session(false, async (app) => {
        expectEqual("map_art_status.live with live maps off", await liveStatus(app), false);
        return sheet(app);
      });

      fs.mkdirSync(folder, { recursive: true });
      fs.writeFileSync(file, inventedDetail(ELWYNN));
      const off = await session(false, async (app) => {
        const again = await sheet(app);
        if (meanDiff(baked, again) > 1) throw mismatch("the Map view with live maps off and a detail file present against without one", "the same sheet", `mean difference ${meanDiff(baked, again).toFixed(2)}`);
        return again;
      });

      const widths = await session(true, async (app) => {
        expectEqual("map_art_status.live with live maps on", await liveStatus(app), true);
        await app.until(`${marker} === "live"`, "the Map view draws the map live", 20000);
        const live = await app.evaluate(blocks);
        const differs = meanDiff(off, live);
        if (differs < 4) throw mismatch("the live Map view against the baked sheet, mean difference per channel over 48 by 36 blocks", "4 or more", differs.toFixed(2));
        await app.screenshot(path.join(ctx.dir, "map-live-fit.png"));

        await app.evaluate(`(() => {
          window.__calls = [];
          window.__source = null;
          window.__sheet = null;
          const real = CanvasRenderingContext2D.prototype.drawImage;
          CanvasRenderingContext2D.prototype.drawImage = function (img, x, y, w, h) {
            if (this.canvas.id === "map-canvas" && img.width > 100) {
              if (img instanceof HTMLCanvasElement) window.__source = img;
              else window.__sheet = [x, y, w, h];
              window.__calls.push(img instanceof HTMLCanvasElement ? "live" : "sheet");
            }
            return real.apply(this, arguments);
          };
          const stroke = CanvasRenderingContext2D.prototype.stroke;
          CanvasRenderingContext2D.prototype.stroke = function () {
            if (this.canvas.id === "map-canvas") window.__calls.push("stroke");
            return stroke.apply(this, arguments);
          };
        })()`);
        await app.evaluate(fit);
        const calls = await app.evaluate(`window.__calls`);
        const last = calls.lastIndexOf("live");
        if (last < 0) throw mismatch("what the Map view drew on a redraw", "the live canvas", JSON.stringify(calls));
        if (calls.slice(0, last).lastIndexOf("sheet") < 0) throw mismatch("the Map view's draw order", "the sheet, then the live canvas", JSON.stringify(calls));
        if (!calls.slice(last).includes("stroke")) throw mismatch("the Map view's draw order", "the paths after the live canvas", JSON.stringify(calls));
        await app.evaluate(fit);

        const pressed = await app.evaluate(`[...document.querySelectorAll("#body .map-layers button")].map((b, i) => [i, b.getAttribute("aria-pressed") === "true"]).filter(([, on]) => on).map(([i]) => i)`);
        const layers = (indexes) => app.evaluate(`(() => { const all = [...document.querySelectorAll("#body .map-layers button")]; ${js(indexes)}.forEach((i) => all[i].click()); })()`);
        await layers(pressed);
        {
          const { frame, lake, building, wet } = FEATURES;
          const unit = (x, y) => [(frame.yWest - y) / (frame.yWest - frame.yEast), (frame.xNorth - x) / (frame.xNorth - frame.xSouth)];
          const colours = (points, half) => app.evaluate(`(() => {
            const c = document.querySelector("#map-canvas");
            const [sx, sy, sw, sh] = window.__sheet;
            const ctx = c.getContext("2d", { willReadFrequently: true });
            return ${JSON.stringify(points)}.map(([u, v]) => {
              const x = Math.round(sx + u * sw), y = Math.round(sy + v * sh), w = ${half} * 2 + 1;
              if (x - ${half} < 0 || y - ${half} < 0 || x + ${half} >= c.width || y + ${half} >= c.height) return null;
              const px = ctx.getImageData(x - ${half}, y - ${half}, w, w).data;
              let r = 0, g = 0, b = 0;
              for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
              const n = px.length / 4;
              return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
            });
          })()`);
          const centre = (u, v) => app.evaluate(`(async () => {
            const c = document.querySelector("#map-canvas");
            const r = c.getBoundingClientRect();
            const [x, y, w, h] = window.__sheet;
            const tx = r.left + (x + ${u} * w) / devicePixelRatio, ty = r.top + (y + ${v} * h) / devicePixelRatio;
            const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
            const at = (type, px, py) => new MouseEvent(type, { clientX: px, clientY: py, bubbles: true, cancelable: true });
            c.dispatchEvent(at("mousedown", tx, ty));
            window.dispatchEvent(at("mousemove", (tx + cx) / 2, (ty + cy) / 2));
            window.dispatchEvent(at("mousemove", cx, cy));
            window.dispatchEvent(at("mouseup", cx, cy));
            await new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)));
            await new Promise((done) => setTimeout(done, 300));
          })()`);
          const isWater = (rgb) => rgb !== null && rgb[2] - rgb[0] >= 9;
          const isRoof = (rgb) => rgb !== null && 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2] > 65;
          const expectAll = async (what, points, kind, wants) => {
            const got = await colours(points.map(([x, y]) => unit(x, y)), 2);
            got.forEach((rgb, i) => {
              if (kind(rgb) !== wants[i]) throw mismatch(`${what}, point ${i} at game (${points[i].map((v) => v.toFixed(0))})`, wants[i] ? "inside the feature" : "outside it", JSON.stringify(rgb));
            });
          };

          await app.evaluate(zoomTo(0.8));
          const [u, v] = unit(lake.x, lake.y);
          const [bu, bv] = unit(building.x, building.y);
          const mirrored = (a, b) => [frame.xNorth + frame.xSouth - a, frame.yWest + frame.yEast - b];
          await expectAll("the lake over the whole map", [[lake.x, lake.y], [frame.xNorth + frame.xSouth - lake.x, lake.y], [lake.x, frame.yWest + frame.yEast - lake.y], mirrored(lake.x, lake.y)], isWater, [true, false, false, false]);
          await expectAll("the building over the whole map", [[building.x, building.y], [frame.xNorth + frame.xSouth - building.x, building.y], [building.x, frame.yWest + frame.yEast - building.y], mirrored(building.x, building.y)], isRoof, [true, false, false, false]);

          const aim = [Math.SQRT1_2, -Math.SQRT1_2];
          let inside = 0, outside = 1.5 * lake.radius;
          for (let i = 0; i < 40; i++) {
            const mid = (inside + outside) / 2;
            if (wet(lake.x + aim[0] * mid, lake.y + aim[1] * mid)) inside = mid;
            else outside = mid;
          }
          const along = (t) => [lake.x + aim[0] * t, lake.y + aim[1] * t];
          const [eu, ev] = unit(...along(inside));
          await centre(eu, ev);
          await app.evaluate(zoomTo(16));
          await expectAll("the lake's shore at 16x", [along(inside - 3), along(inside - 12), along(outside + 3), along(outside + 12)], isWater, [true, true, false, false]);

          await app.evaluate(zoomTo(0.8));
          await centre(bu, bv);
          await app.evaluate(zoomTo(16));
          const { halfX, halfY } = building;
          const near = (dx, dy) => [building.x + dx, building.y + dy];
          await expectAll(
            "the building's edges at 16x",
            [near(0, 0), near(halfX - 3, 0), near(-(halfX - 3), 0), near(0, halfY - 3), near(0, -(halfY - 3)), near(halfX + 3, 0), near(-(halfX + 3), 0), near(0, halfY + 3), near(0, -(halfY + 3))],
            isRoof,
            [true, true, true, true, true, false, false, false, false],
          );
          await app.evaluate(zoomTo(0.8));
          await app.screenshot(path.join(ctx.dir, "map-live-placed.png"));
        }
        const widths = {};
        for (const factor of [4, 16, 64]) {
          const got = await app.evaluate(zoomTo(factor));
          if (Math.abs(Math.log(got / factor)) > 0.1) throw mismatch(`the map's width over the canvas's at the zoom asked for, ${factor}x`, String(factor), got.toFixed(2));
          expectEqual(`the live marker at ${factor}x`, await app.evaluate(marker), "live");
          widths[`${factor}x`] = await app.evaluate(lineWidth);
          await app.screenshot(path.join(ctx.dir, `map-live-${factor}x.png`));
        }
        await layers(pressed);

        await app.evaluate(fit);
        expectEqual("exceptions, console errors and failed requests of the live Map view", app.problems, []);
        const firstFrame = await app.evaluate(`(() => {
          window.__first = window.__source;
          window.__calls = [];
          window.__source.getContext("webgl2").getExtension("WEBGL_lose_context").loseContext();
          document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
          return window.__calls.slice();
        })()`);
        if (!firstFrame.includes("sheet") || firstFrame.includes("live")) throw mismatch("the first frame the Map view drew after the context was lost", "the sheet and no live canvas", JSON.stringify(firstFrame));
        await app.until(`${marker} === "live"`, "the Map view draws live again after the context was lost, with no restart", 20000);
        if (!(await app.evaluate(`window.__source !== window.__first`))) throw mismatch("the canvas the Map view draws live from after the context was lost", "the canvas of a new renderer", "the lost renderer's canvas");
        const again = await app.evaluate(blocks);
        if (meanDiff(off, again) < 4) throw mismatch("the Map view live again after the context was lost, mean difference per channel against the baked sheet", "4 or more", meanDiff(off, again).toFixed(2));
        expectEqual("exceptions, console errors and failed requests after the context was lost", app.problems, []);
        return widths;
      });
      for (const [what, got] of Object.entries(widths)) {
        if (got.lines < 3) throw mismatch(`contour lines found in the live Map view at ${what}`, "3 or more", JSON.stringify(got));
        if (got.median > 2.6 || got.median < 0.8) throw mismatch(`width in device pixels of a contour line in the live Map view at ${what}`, "between 0.8 and 2.6", got.median.toFixed(2));
      }
      if (Math.abs(widths["64x"].median - widths["4x"].median) > 1) throw mismatch("a contour line's width from 4x to 64x", "within 1 device pixel", `${widths["4x"].median.toFixed(2)} then ${widths["64x"].median.toFixed(2)}`);

      const hold = `(() => {
        const Real = window.Worker;
        window.__workers = 0;
        window.__posts = [];
        window.Worker = class extends Real {
          constructor(...args) {
            window.__workers++;
            super(...args);
          }
        };
        const post = Real.prototype.postMessage;
        const waiting = [];
        let open = false;
        Real.prototype.postMessage = function (message, transfer) {
          window.__posts.push(message.cancel ? "cancel" : "job");
          if (open) return post.call(this, message, transfer);
          waiting.push([this, message, transfer]);
        };
        window.__hold = () => { open = false; };
        window.__release = () => {
          open = true;
          for (const [worker, message, transfer] of waiting.splice(0)) post.call(worker, message, transfer);
        };
        const held = new Set();
        let made = 0, dropped = 0;
        const proto = WebGL2RenderingContext.prototype, make = proto.createTexture, drop = proto.deleteTexture;
        proto.createTexture = function () { const t = make.apply(this, arguments); held.add(t); made++; return t; };
        proto.deleteTexture = function (t) { if (t) { held.delete(t); dropped++; } return drop.apply(this, arguments); };
        window.__textures = () => ({ held: held.size, made, dropped });
        window.__jobs = () => window.__posts.filter((p) => p === "job").length;
        let pieces = 0, largest = 0, run = 0, longestRun = 0, turnAsked = false;
        const turn = new MessageChannel();
        turn.port1.onmessage = () => { run = 0; turnAsked = false; };
        const slowed = (real, bytesAt) => function () {
          pieces++;
          largest = Math.max(largest, arguments[bytesAt].byteLength);
          longestRun = Math.max(longestRun, ++run);
          if (!turnAsked) { turnAsked = true; turn.port2.postMessage(null); }
          const until = performance.now() + 1;
          while (performance.now() < until);
          return real.apply(this, arguments);
        };
        proto.texSubImage2D = slowed(proto.texSubImage2D, 8);
        proto.bufferSubData = slowed(proto.bufferSubData, 2);
        window.__uploads = () => ({ pieces, largest, longestRun });
      })()`;
      setting(true);
      const gated = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(gated);
        await selectCharacter(gated, TESTA);
        await gated.evaluate(hold);
        await open(gated, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
        await gated.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
        await gated.until(`window.__jobs() >= 1`, "the detail file handed to the worker and held back", 15000);
        expectEqual("the files handed to the worker while the first open waits", await gated.evaluate(`window.__jobs()`), 1);
        expectEqual("the workers made for the first open", await gated.evaluate(`window.__workers`), 1);
        expectEqual("the live marker while the worker has not answered", await gated.evaluate(marker), null);
        await gated.evaluate(`window.dispatchEvent(new Event("hashchange"))`);
        await gated.until(`document.querySelector("#body").dataset.ready === "1"`, "the Map view drawn again", 15000);
        await sleep(1000);
        expectEqual("the files handed to the worker after the Map view was drawn again meanwhile, one open shared", await gated.evaluate(`window.__jobs()`), 1);
        await gated.evaluate(`window.__release()`);
        await gated.until(`${marker} === "live"`, "the Map view drawn again during the open draws live when it lands, with no input", 20000);
        const held = await gated.evaluate(`window.__textures()`);
        if (held.held < 3) throw mismatch("the textures the live Map view holds", "3 or more", JSON.stringify(held));
        const uploads = await gated.evaluate(`window.__uploads()`);
        if (uploads.pieces < 20 || uploads.largest > 262144 || uploads.longestRun > 6) throw mismatch("the GPU uploads of one map, each slowed to a millisecond", "20 or more pieces, none over 262144 bytes, at most 6 before the page gets a turn", JSON.stringify(uploads));
        await gated.evaluate(`window.dispatchEvent(new Event("hashchange"))`);
        await gated.until(`document.querySelector("#body").dataset.ready === "1"`, "the Map view drawn again", 15000);
        await sleep(1000);
        expectEqual("the textures after a redraw of the same map, nothing dropped", await gated.evaluate(`window.__textures()`), held);
        expectEqual("the live marker after a redraw of the same map", await gated.evaluate(marker), "live");

        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Westfall")).click()`);
        await gated.until(`window.__textures().held === 0`, "the live map's textures released on moving to another map", 10000);
        expectEqual("the live marker on a map with no detail file", await gated.evaluate(marker), null);
        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Elwynn")).click()`);
        await gated.until(`${marker} === "live"`, "the map drawn live again on moving back to it", 20000);
        expectEqual("the files handed to the worker after moving away and back, one more open", await gated.evaluate(`window.__jobs()`), 2);
        expectEqual("the workers made after moving away and back, the first one reused", await gated.evaluate(`window.__workers`), 1);

        await gated.evaluate(`window.__hold()`);
        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Westfall")).click()`);
        await gated.until(`window.__textures().held === 0`, "the live map's textures released on moving to another map", 10000);
        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Elwynn")).click()`);
        await gated.until(`window.__jobs() >= 3`, "the file handed to the worker for a third open", 15000);
        const madeBefore = (await gated.evaluate(`window.__textures()`)).made;
        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Westfall")).click()`);
        await gated.until(`window.__posts.at(-1) === "cancel"`, "the worker told to stop the open of a map that is no longer shown", 10000);
        await gated.evaluate(`window.__release()`);
        await sleep(2500);
        expectEqual("the textures made for an open cancelled before the worker began", (await gated.evaluate(`window.__textures()`)).made, madeBefore);
        expectEqual("the live marker after the open of the map shown before was cancelled", await gated.evaluate(marker), null);
        await gated.evaluate(`[...document.querySelectorAll("#body .map-item")].find((b) => b.textContent.includes("Elwynn")).click()`);
        await gated.until(`${marker} === "live"`, "the map drawn live after a cancelled open", 20000);

        await gated.evaluate(`location.hash = "#sessions"`);
        await gated.until(`window.__textures().held === 0`, "the live map's textures released on leaving the Map view", 10000);
        await open(gated, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
        await gated.until(`${marker} === "live"`, "the map drawn live again on returning to the Map view", 20000);
        expectEqual("exceptions, console errors and failed requests of the held-back open", gated.problems, []);
      } finally {
        if ((await gated.close()) === 3) ctx.breach = true;
      }

      for (const [what, hook, tried] of [
        ["a Worker that cannot be made", `window.__tried = 0; window.Worker = class { constructor() { window.__tried++; throw new Error("no workers here"); } };`, `window.__tried`],
        ["a Worker that fails on its first file", `window.__tried = 0; const post = Worker.prototype.postMessage; Worker.prototype.postMessage = function (message, transfer) { if (message.bytes) { window.__tried++; queueMicrotask(() => this.dispatchEvent(new ErrorEvent("error", { message: "boom" }))); return; } return post.call(this, message, transfer); };`, `window.__tried`],
      ]) {
        setting(true);
        const broken = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
        try {
          await booted(broken);
          await selectCharacter(broken, TESTA);
          await broken.evaluate(`(() => { ${hook} })()`);
          await open(broken, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
          await broken.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
          await broken.until(`${tried} >= 1`, `the Map view tried ${what}`, 15000);
          await sleep(1500);
          expectEqual(`the live marker with ${what}`, await broken.evaluate(marker), null);
          const sheetOnly = await broken.evaluate(blocks);
          if (meanDiff(off, sheetOnly) > 1) throw mismatch(`the Map view with ${what} against the sheet`, "the same sheet", `mean difference ${meanDiff(off, sheetOnly).toFixed(2)}`);
          expectEqual(`exceptions, console errors and failed requests with ${what}`, broken.problems, []);
        } finally {
          if ((await broken.close()) === 3) ctx.breach = true;
        }
      }

      fs.rmSync(file);
      const missing = await session(true, async (app) => {
        expectEqual("map_art_status.live with live maps on", await liveStatus(app), true);
        return sheet(app);
      });
      if (meanDiff(off, missing) > 1) throw mismatch("the Map view with live maps on and no detail file against the sheet", "the same sheet", `mean difference ${meanDiff(off, missing).toFixed(2)}`);

      fs.writeFileSync(file, Buffer.concat([Buffer.from("SDTL"), Buffer.alloc(64, 7)]));
      const corrupt = await session(true, sheet);
      if (meanDiff(off, corrupt) > 1) throw mismatch("the Map view with live maps on and a corrupt detail file against the sheet", "the same sheet", `mean difference ${meanDiff(off, corrupt).toFixed(2)}`);
      fs.rmSync(file);

      setting(true);
      const bare = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(bare);
        await selectCharacter(bare, NOWHERE.name);
        await open(bare, "map", /Nowhere Land/);
        await sleep(2000);
        expectEqual("the live marker on a map no sheet exists for", await bare.evaluate(marker), null);
        expectEqual("exceptions, console errors and failed requests on a map no sheet exists for", bare.problems, []);
      } finally {
        if ((await bare.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "with live maps on the Map view draws the maps around the map live from their own detail files where their coordinates put them, leaves the around sheet where a map has no file, frees them on leaving the view, and asks for none of them with the setting off",
    slow: true,
    async run(ctx) {
      const DUSKWOOD = 1431;
      const s = ctx.site.neighbours;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the neighbours fixture", exportSite(ctx, s).code, 0);
      const folder = path.join(path.dirname(s.out), "map-detail");
      fs.mkdirSync(folder, { recursive: true });
      const detailFile = (id) => path.join(folder, `${id}.detail`);
      const place = (ids) => {
        for (const id of [ELWYNN, WESTFALL, DUSKWOOD]) {
          if (ids.includes(id)) fs.writeFileSync(detailFile(id), inventedDetail(id));
          else fs.rmSync(detailFile(id), { force: true });
        }
      };
      const setting = (on) => fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, live_maps: on, upload: { enabled: false, server: ctx.website.url } }));
      const covered = `(() => {
        const canvas = document.querySelector("#map-canvas");
        const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
        let seen = 0, total = 0;
        for (let i = 3; i < px.length; i += 4 * 61) { total++; if (px[i] > 0) seen++; }
        return seen / total;
      })()`;
      const watch = `(() => {
        window.__invoked = [];
        window.__sheet = null;
        const fetched = window.fetch;
        window.fetch = function (url, init) {
          const cmd = String(url?.url ?? url).split("/").pop().split("?")[0];
          if (cmd === "map_detail" || cmd === "map_neighbours") {
            let map = null;
            try { map = JSON.parse(init.body).map; } catch {}
            window.__invoked.push([cmd, map]);
          }
          return fetched.apply(this, arguments);
        };
        const held = new Set();
        const proto = WebGL2RenderingContext.prototype, make = proto.createTexture, drop = proto.deleteTexture;
        proto.createTexture = function () { const t = make.apply(this, arguments); held.add(t); return t; };
        proto.deleteTexture = function (t) { if (t) held.delete(t); return drop.apply(this, arguments); };
        window.__held = () => held.size;
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (img, x, y, w, h) {
          if (this.canvas.id === "map-canvas" && img.width > 100 && !(img instanceof HTMLCanvasElement)) window.__sheet = [x, y, w, h];
          return draw.apply(this, arguments);
        };
      })()`;
      const marker = `document.querySelector("#map-canvas").dataset.live ?? null`;
      const around = `(document.querySelector("#map-canvas").dataset.neighbours ?? "").split(",").filter(Boolean).sort()`;
      const invoked = (app) => app.evaluate(`window.__invoked`);
      const countOf = (calls, cmd, map) => calls.filter(([c, m]) => c === cmd && (map === undefined || m === map)).length;
      const frame = `new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done)))`;
      const zoomTo = (factor) => `(async () => {
        const c = document.querySelector("#map-canvas");
        const r = c.getBoundingClientRect();
        const wheel = (deltaY) => c.dispatchEvent(new WheelEvent("wheel", { deltaY, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, cancelable: true, bubbles: true }));
        for (let i = 0; i < 90; i++) {
          const have = window.__sheet[2] / c.width;
          if (Math.abs(Math.log(have / ${factor})) < 0.07) break;
          wheel(have < ${factor} ? -100 : 100);
          await ${frame};
        }
        await new Promise((done) => setTimeout(done, 400));
        await ${frame};
      })()`;
      const centre = (u, v) => `(async () => {
        const c = document.querySelector("#map-canvas");
        const r = c.getBoundingClientRect();
        const [x, y, w, h] = window.__sheet;
        const tx = r.left + (x + ${u} * w) / devicePixelRatio, ty = r.top + (y + ${v} * h) / devicePixelRatio;
        const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
        const at = (type, px, py) => new MouseEvent(type, { clientX: px, clientY: py, bubbles: true, cancelable: true });
        c.dispatchEvent(at("mousedown", tx, ty));
        window.dispatchEvent(at("mousemove", (tx + cx) / 2, (ty + cy) / 2));
        window.dispatchEvent(at("mousemove", cx, cy));
        window.dispatchEvent(at("mouseup", cx, cy));
        await ${frame};
        await new Promise((done) => setTimeout(done, 300));
      })()`;
      const toTheSouthEdge = async (app) => {
        await app.evaluate(`document.querySelector("#map-canvas").dispatchEvent(new MouseEvent("dblclick", { bubbles: true }))`);
        await sleep(500);
        await app.evaluate(zoomTo(0.7));
        await app.evaluate(centre(0.5, 1));
      };
      const picture = `(() => {
        const c = document.querySelector("#map-canvas");
        const px = c.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, c.width, c.height).data;
        const across = 48, down = 36, out = [];
        for (let by = 0; by < down; by++) for (let bx = 0; bx < across; bx++) {
          let r = 0, g = 0, b = 0, n = 0;
          for (let y = Math.floor(by * c.height / down); y < Math.floor((by + 1) * c.height / down); y += 2)
            for (let x = Math.floor(bx * c.width / across); x < Math.floor((bx + 1) * c.width / across); x += 2) {
              const i = (y * c.width + x) * 4;
              r += px[i]; g += px[i + 1]; b += px[i + 2]; n++;
            }
          out.push(r / n, g / n, b / n);
        }
        return { blocks: out, across, down, width: c.width, height: c.height, sheet: window.__sheet };
      })()`;
      const outsideDiff = (a, b) => {
        const { across, down, width, height, sheet: [sx, sy, sw, sh] } = a;
        let sum = 0, n = 0;
        for (let by = 0; by < down; by++) {
          for (let bx = 0; bx < across; bx++) {
            const left = (bx * width) / across, right = ((bx + 1) * width) / across, top = (by * height) / down, bottom = ((by + 1) * height) / down;
            if (right > sx - 12 && left < sx + sw + 12 && bottom > sy - 12 && top < sy + sh + 12) continue;
            for (let k = 0; k < 3; k++) { sum += Math.abs(a.blocks[(by * across + bx) * 3 + k] - b.blocks[(by * across + bx) * 3 + k]); n++; }
          }
        }
        if (n < 3 * 100) throw mismatch("the blocks of the Map view outside the map's rectangle", "100 or more", String(n / 3));
        return sum / n;
      };
      const colours = (points) => `(() => {
        const c = document.querySelector("#map-canvas");
        const [sx, sy, sw, sh] = window.__sheet;
        const ctx = c.getContext("2d", { willReadFrequently: true });
        return ${JSON.stringify(points)}.map(([u, v]) => {
          const x = Math.round(sx + u * sw), y = Math.round(sy + v * sh);
          if (x - 2 < 0 || y - 2 < 0 || x + 2 >= c.width || y + 2 >= c.height) return null;
          const px = ctx.getImageData(x - 2, y - 2, 5, 5).data;
          let r = 0, g = 0, b = 0;
          for (let i = 0; i < px.length; i += 4) { r += px[i]; g += px[i + 1]; b += px[i + 2]; }
          const n = px.length / 4;
          return [Math.round(r / n), Math.round(g / n), Math.round(b / n)];
        });
      })()`;
      const session = async (on, run) => {
        setting(on);
        const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
        try {
          await booted(app);
          await selectCharacter(app, TESTA);
          await app.evaluate(watch);
          await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
          await app.until(`${covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
          const got = await run(app);
          expectEqual("exceptions, console errors and failed requests", app.problems, []);
          return got;
        } finally {
          if ((await app.close()) === 3) ctx.breach = true;
        }
      };
      ctx.website.maps.log.splice(0);

      place([ELWYNN, WESTFALL, DUSKWOOD]);
      const sheetOnly = await session(false, async (app) => {
        await toTheSouthEdge(app);
        await sleep(2500);
        expectEqual("the live marker with live maps off", await app.evaluate(marker), null);
        expectEqual("the maps drawn live around the map with live maps off", await app.evaluate(around), []);
        expectEqual("the textures held with live maps off", await app.evaluate(`window.__held()`), 0);
        const calls = await invoked(app);
        expectEqual("map_neighbours calls with live maps off", countOf(calls, "map_neighbours"), 0);
        expectEqual("map_detail calls for a map other than the one shown with live maps off", calls.filter(([c, m]) => c === "map_detail" && m !== ELWYNN), []);
        return app.evaluate(picture);
      });
      expectEqual("the requests to the website with live maps off", ctx.website.maps.log.splice(0), []);

      place([ELWYNN]);
      const held = await session(true, async (app) => {
        await app.until(`${marker} === "live"`, "the Map view draws the map live", 20000);
        await toTheSouthEdge(app);
        await sleep(3000);
        expectEqual("the maps drawn live around the map when none has a file", await app.evaluate(around), []);
        const calls = await invoked(app);
        expectEqual("map_neighbours calls in one visit", countOf(calls, "map_neighbours"), 1);
        const tried = new Map();
        for (const [c, m] of calls) if (c === "map_detail") tried.set(m, (tried.get(m) ?? 0) + 1);
        const twice = [...tried].filter(([, n]) => n > 1);
        expectEqual("the maps asked for more than once in one visit", twice, []);
        const diff = outsideDiff(sheetOnly, await app.evaluate(picture));
        if (diff > 1) throw mismatch("the Map view outside the map's rectangle when no map around it has a file, against the sheet, mean difference per channel", "1 or less", diff.toFixed(2));
        await app.screenshot(path.join(ctx.dir, "map-neighbours-none.png"));
        return app.evaluate(`window.__held()`);
      });

      place([ELWYNN, WESTFALL, DUSKWOOD]);
      ctx.website.maps.log.splice(0);
      await session(true, async (app) => {
        await app.until(`${marker} === "live"`, "the Map view draws the map live", 20000);
        await toTheSouthEdge(app);
        await app.until(`${around}.length >= 2`, "the two maps with files drawn live around the map", 30000);
        await sleep(500);
        expectEqual("the maps drawn live around the map", await app.evaluate(around), [String(WESTFALL), String(DUSKWOOD)].sort());
        expectEqual("the live marker with the maps around it drawn", await app.evaluate(marker), "live");
        if ((await app.evaluate(`window.__held()`)) <= held) throw mismatch("the textures held with two maps around the map open", `more than ${held}`, String(await app.evaluate(`window.__held()`)));
        const apart = outsideDiff(sheetOnly, await app.evaluate(picture));
        console.log(`      outside the map: ${apart.toFixed(2)} mean difference per channel from the sheet with the two maps drawn`);
        if (apart < 2) throw mismatch("the Map view outside the map's rectangle with the two maps around it drawn, against the sheet, mean difference per channel", "2 or more", apart.toFixed(2));
        const calls = await invoked(app);
        for (const id of [WESTFALL, DUSKWOOD]) expectEqual(`map_detail calls for map ${id} in one visit`, countOf(calls, "map_detail", id), 1);

        const features = { [ELWYNN]: featuresOf(ELWYNN), [WESTFALL]: featuresOf(WESTFALL), [DUSKWOOD]: featuresOf(DUSKWOOD) };
        const stack = [ELWYNN, DUSKWOOD, WESTFALL];
        const mine = features[ELWYNN].frame;
        const unit = (x, y) => [(mine.yWest - y) / (mine.yWest - mine.yEast), (mine.xNorth - x) / (mine.xNorth - mine.xSouth)];
        const inside = (f, x, y, margin = 0) => x <= f.xNorth - margin && x >= f.xSouth + margin && y <= f.yWest - margin && y >= f.yEast + margin;
        const topmost = (x, y) => stack.find((id) => inside(features[id].frame, x, y)) ?? null;
        const nearAnEdge = (x, y) => stack.some((id) => {
          const f = features[id].frame;
          return inside({ xNorth: f.xNorth + 40, xSouth: f.xSouth - 40, yWest: f.yWest + 40, yEast: f.yEast - 40 }, x, y) && !inside(f, x, y, 40);
        });
        const roofState = (id, x, y) => {
          const b = features[id].building;
          const dx = Math.abs(x - b.x), dy = Math.abs(y - b.y);
          if (dx <= b.halfX - 8 && dy <= b.halfY - 8) return true;
          return dx > b.halfX + 20 || dy > b.halfY + 20 ? false : null;
        };
        const waterState = (id, x, y) => {
          const here = features[id].wet(x, y);
          return [[30, 0], [-30, 0], [0, 30], [0, -30]].every(([dx, dy]) => features[id].wet(x + dx, y + dy) === here) ? here : null;
        };
        const mirrored = (id, x, y) => {
          const f = features[id].frame;
          const mx = f.xNorth + f.xSouth - x, my = f.yWest + f.yEast - y;
          return [[mx, y], [x, my], [mx, my]];
        };
        const probes = [];
        for (const id of [WESTFALL, DUSKWOOD]) {
          const { lake, building } = features[id];
          for (const [what, x, y] of [["lake", lake.x, lake.y], ["building", building.x, building.y]]) {
            expectEqual(`the map drawn on top at the invented ${what} of map ${id}`, topmost(x, y), id);
            probes.push({ id, what, x, y, primary: true });
            for (const [mx, my] of mirrored(id, x, y)) probes.push({ id, what, x: mx, y: my, primary: false });
          }
        }
        const wanted = probes.filter((p) => p.primary || (topmost(p.x, p.y) !== null && !nearAnEdge(p.x, p.y)));
        const got = await app.evaluate(colours(wanted.map((p) => unit(p.x, p.y))));
        const isWater = (rgb) => rgb[2] - rgb[0] >= 9;
        const isRoof = (rgb) => 0.3 * rgb[0] + 0.59 * rgb[1] + 0.11 * rgb[2] > 65;
        let checked = 0, flipped = 0;
        wanted.forEach((p, i) => {
          const rgb = got[i];
          const top = topmost(p.x, p.y);
          if (rgb === null) {
            if (p.primary) throw mismatch(`the invented ${p.what} of map ${p.id}, on the canvas`, "a pixel", "off the canvas");
            return;
          }
          const want = top === null ? null : p.what === "lake" ? waterState(top, p.x, p.y) : roofState(top, p.x, p.y);
          if (want === null) return;
          checked++;
          if (!p.primary) flipped++;
          const seen = p.what === "lake" ? isWater(rgb) : isRoof(rgb);
          if (seen !== want) throw mismatch(`the invented ${p.what} of map ${p.id}${p.primary ? "" : " mirrored"} at game (${p.x.toFixed(0)}, ${p.y.toFixed(0)}), where map ${top} is on top`, want ? "inside the feature" : "outside it", JSON.stringify(rgb));
        });
        if (checked < 6 || flipped < 2) throw mismatch("the points checked against the invented features of the maps around the map", "6 or more, 2 of them mirrored", `${checked}, ${flipped} mirrored`);
        await app.screenshot(path.join(ctx.dir, "map-neighbours.png"));

        await app.evaluate(`location.hash = "#sessions"`);
        await app.until(`window.__held() === 0`, "the textures of the map and of every map around it released on leaving the Map view", 10000);
        await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
        await app.until(`${marker} === "live"`, "the map drawn live again on returning to the Map view", 20000);
        const again = await invoked(app);
        expectEqual("map_neighbours calls in two visits", countOf(again, "map_neighbours"), 2);
      });
      expectEqual("the requests to the website for maps with files in the folder", ctx.website.maps.log.filter((url) => url.endsWith(".bin")), []);
    },
  },
  {
    lane: "app",
    name: "with live maps on a map's detail file is downloaded once from the website, kept across restarts, fetched again only when the website lists other bytes, and never trusted when it fails a check; with live maps off nothing is asked for",
    slow: true,
    async run(ctx) {
      const s = ctx.site.download;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the download fixture", exportSite(ctx, s).code, 0);
      const kit = detailKit(ctx, s);
      const { folder, web, LISTING, hash, nameOf, entryOf, state, bodies, faults, publish, asked, files, clear, marker, goTo, roof, session, live, stays, eventually, only } = kit;

      const elwynn = inventedDetail(ELWYNN);
      const bare = inventedDetail(ELWYNN, { building: false });
      const westfall = inventedDetail(WESTFALL);
      const elwynnFile = nameOf(ELWYNN, elwynn);
      const westfallFile = nameOf(WESTFALL, westfall);
      const base = `/map-tiles/detail/`;
      const brightRoof = 65;

      publish({ [ELWYNN]: elwynn, [WESTFALL]: westfall });
      await session(true, async (app) => {
        await live(app);
        if ((await roof(app)) <= brightRoof) throw mismatch("the downloaded file's building at 16x", "a roof", "no roof");
        await app.evaluate(goTo("Westfall"));
        await eventually("the second map in the cache folder", () => files().includes(westfallFile));
      });
      expectEqual("the requests of the first open (one listing, one file each)", asked(), [LISTING, base + elwynnFile, base + westfallFile]);
      expectEqual("the cache folder after the first open", files(), [elwynnFile, "manifest.json", westfallFile].sort());
      expectEqual("the cached file's bytes", hash(fs.readFileSync(path.join(folder, elwynnFile))), hash(elwynn));

      await session(true, async (app) => {
        await live(app);
        await app.evaluate(goTo("Westfall"));
        await sleep(2000);
      });
      expectEqual("the requests after a restart on the same folders (no file)", only(asked(), "file"), []);

      publish({ [ELWYNN]: bare, [WESTFALL]: westfall });
      const bareFile = nameOf(ELWYNN, bare);
      await session(true, async (app) => {
        await live(app);
        if ((await roof(app)) > brightRoof) throw mismatch("the new file's map at 16x where the old one had a building", "no roof", "a roof");
        await app.evaluate(goTo("Westfall"));
        await sleep(2000);
      });
      expectEqual("the files asked for after the website listed other bytes (one new file, the unchanged map not again)", only(asked(), "file"), [base + bareFile]);
      expectEqual("the cache folder after the update (the old file gone)", files(), [bareFile, "manifest.json", westfallFile].sort());

      fs.writeFileSync(path.join(folder, `${ELWYNN}.detail`), elwynn);
      await session(true, async (app) => {
        await live(app);
        if ((await roof(app)) <= brightRoof) throw mismatch("a hand-placed file against the cached one at 16x", "the hand-placed file's roof", "no roof");
      });
      expectEqual("the requests of a map with a hand-placed file", asked(), []);
      fs.rmSync(path.join(folder, `${ELWYNN}.detail`));

      clear();
      await session(false, async (app) => {
        await stays(app);
        expectEqual("map_detail with live maps off", await app.evaluate(`(async () => (await (await import("/bridge.js")).invoke("map_detail", { map: ${ELWYNN} })).byteLength)()`), 0);
      });
      expectEqual("the requests with live maps off", asked(), []);
      expectEqual("the cache folder with live maps off", files(), []);

      publish({ [ELWYNN]: elwynn, [WESTFALL]: westfall });
      const asking = [["cut short", (body) => ({ body, cut: Math.floor(body.length / 2) })], ["with wrong bytes of the right length", (body) => ({ body: Buffer.from(body.map((b, i) => (i === body.length - 1 ? b ^ 1 : b))) })], ["longer than listed", (body) => ({ body: Buffer.concat([body, Buffer.alloc(16, 1)]) })]];
      for (const [what, fault] of asking) {
        faults.set(elwynnFile, fault);
        await session(true, stays);
        expectEqual(`the file requests when the website sends it ${what}`, only(asked(), "file").length >= 1, true);
        expectEqual(`the cache folder when the website sends the file ${what}`, files().filter((name) => name !== "manifest.json"), []);
      }
      faults.clear();
      await session(true, live);
      expectEqual("the cache folder after a good answer following the bad ones", files(), [elwynnFile, "manifest.json"].sort());
      asked();

      const offline = async (app) => {
        await live(app);
        await app.evaluate(goTo("Westfall"));
        await stays(app);
      };
      state.down = true;
      await session(true, offline);
      state.down = false;
      asked();
      await session(true, offline, "http://127.0.0.1:9");
      expectEqual("the cache folder after the website was down", files(), [elwynnFile, "manifest.json"].sort());
      state.down = true;
      await session(true, async (app) => {
        await offline(app);
        state.down = false;
        await app.evaluate(goTo("Elwynn"));
        await live(app);
        await app.evaluate(goTo("Westfall"));
        await app.until(`${marker} === "live"`, "a map whose download failed is tried again when it is shown again, and draws live", 20000);
      });
      asked();

      clear();
      const hostile = { format: 1, maps: { [ELWYNN]: { ...entryOf(ELWYNN, elwynn), file: "../../x.bin" }, [WESTFALL]: { ...entryOf(WESTFALL, westfall), bytes: 10 * 1024 ** 3 }, "01": { ...entryOf(1, elwynn), file: `01.${hash(elwynn).slice(0, 16)}.bin` }, [IRONFORGE]: entryOf(IRONFORGE, westfall) } };
      state.listing = JSON.stringify(hostile);
      await session(true, async (app) => {
        await stays(app);
        await app.evaluate(goTo("Westfall"));
        await stays(app);
        expectEqual("map_detail for the map listed as 01", await app.evaluate(`(async () => (await (await import("/bridge.js")).invoke("map_detail", { map: 1 })).byteLength)()`), 0);
      });
      expectEqual("the requests of a manifest with hostile entries (the listing only)", asked(), [LISTING]);
      expectEqual("the cache folder after a manifest with hostile entries", files(), ["manifest.json"]);
      expectEqual("a file written outside the cache folder", [path.join(folder, "..", "x.bin"), path.join(folder, "..", "..", "x.bin")].some((p) => fs.existsSync(p)), false);
    },
  },
  {
    lane: "app",
    name: "live maps are on for a settings file without the key and for one that holds the old live_map false, the Settings switch shows and changes them, and with it off the Map view draws the sheet and asks the website for nothing, across a restart",
    slow: true,
    async run(ctx) {
      const s = ctx.site.liveDefault;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the live maps default fixture", exportSite(ctx, s).code, 0);
      const kit = detailKit(ctx, s);
      const { LISTING, nameOf, publish, asked, files, clear, session, live, stays, only, eventually } = kit;
      const file = path.join(s.home, "settings.json");
      const write = (extra) => fs.writeFileSync(file, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url }, ...extra }));
      const saved = () => JSON.parse(fs.readFileSync(file, "utf8"));
      const elwynn = inventedDetail(ELWYNN);
      const elwynnFile = nameOf(ELWYNN, elwynn);
      const url = `/map-tiles/detail/${elwynnFile}`;
      publish({ [ELWYNN]: elwynn });
      const status = (app) => app.evaluate(`(async () => (await import("/bridge.js")).invoke("map_art_status"))()`).then((got) => got.live);
      const box = `document.querySelector("#live-maps")`;
      const toSettings = async (app) => {
        await open(app, "settings", /Download map detail for sharper maps/, null, "settings/map");
        await app.until(`${box}?.getAttribute("aria-checked") !== undefined`, "the switch is drawn");
      };
      const toMap = async (app) => {
        await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
        await app.until(`${kit.covered} > 0.5`, "the Map view draws art over most of its canvas", 15000);
      };
      const shows = async (app, on) => {
        expectEqual("the switch's state", await app.evaluate(`${box}.getAttribute("aria-checked")`), String(on));
        expectEqual("the switch's label", await app.evaluate(`${box}.textContent.trim()`), "Download map detail for sharper maps");
      };

      write({});
      await session(null, async (app) => {
        expectEqual("map_art_status.live for a settings file without the key", await status(app), true);
        await live(app);
      });
      expectEqual("the requests of a map opened with no key in the settings file", asked(), [LISTING, url]);

      clear();
      write({ live_map: false });
      await session(null, async (app) => {
        expectEqual("map_art_status.live for a settings file with live_map false", await status(app), true);
        await live(app);
      });
      expectEqual("the requests of a map opened with live_map false in the settings file", asked(), [LISTING, url]);

      write({});
      await session(null, async (app) => {
        await live(app);
        await toSettings(app);
        await shows(app, true);
        await app.screenshot(path.join(ctx.dir, "settings-live-switch.png"));
        asked();
        await app.evaluate(`${box}.click()`);
        await app.until(`${box}.getAttribute("aria-checked") === "false"`, "the switch turns off");
        await eventually("live_maps false in the settings file", () => saved().live_maps === false);
        expectEqual("the old key in the settings file", "live_map" in saved(), false);
        await toMap(app);
        await stays(app);
        expectEqual("map_art_status.live after the switch is turned off", await status(app), false);
        expectEqual("the requests after the switch is turned off", asked(), []);
      });
      expectEqual("the cache folder after the switch is turned off", files(), [elwynnFile, "manifest.json"].sort());

      await session(null, async (app) => {
        await stays(app);
        expectEqual("the requests of a restart with the switch off", asked(), []);
        await toSettings(app);
        await shows(app, false);
        await app.evaluate(`${box}.click()`);
        await app.until(`${box}.getAttribute("aria-checked") === "true"`, "the switch turns on");
        await toMap(app);
        await live(app);
        expectEqual("the files asked for after the switch is turned on again (the kept one is used)", only(asked(), "file"), []);
        expectEqual("live_maps in the settings file", saved().live_maps, true);
      });
    },
  },
  {
    lane: "app",
    name: "Settings > Map stays silent with live maps off, removes only the old world OpenMap cache, downloads every zone, reports bulk failures, applies updates after Check now, and clears only downloaded files",
    slow: true,
    async run(ctx) {
      const s = ctx.site.mapSettings;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the Settings > Map fixture", exportSite(ctx, s).code, 0);
      const { folder, state, nameOf, publish, asked, files, setting, eventually } = detailKit(ctx, s);
      const elwynn = inventedDetail(ELWYNN);
      const westfall = inventedDetail(WESTFALL);
      const newer = inventedDetail(ELWYNN, { building: false });
      const old = path.join(s.out, "openmap");
      const dungeonsCache = path.join(s.out, "openmap-dungeons");
      fs.mkdirSync(old, { recursive: true });
      fs.writeFileSync(path.join(old, "stale.bin"), Buffer.alloc(2048));
      fs.mkdirSync(dungeonsCache, { recursive: true });
      fs.writeFileSync(path.join(dungeonsCache, "keep.webp"), Buffer.alloc(1024));
      publish({ [ELWYNN]: elwynn, [WESTFALL]: westfall });

      setting(false);
      asked();
      let app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await open(app, "settings", /Paused while sharper maps is off/, null, "settings/map");
        expectEqual("requests while live maps is off", asked(), []);
        expectEqual("files written while live maps is off", files(), []);
        expectEqual("Download all disabled while live maps is off", await app.evaluate(`document.querySelector("#map-dl-all")?.disabled`), true);
        expectEqual("exceptions while live maps is off", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }

      setting(true);
      app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      const click = (selector) => app.evaluate(`document.querySelector(${js(selector)}).click()`);
      const text = (selector) => app.evaluate(`document.querySelector(${js(selector)})?.textContent ?? ""`);
      try {
        await booted(app);
        await open(app, "settings", /On this machine[\s\S]*Zone detail files[\s\S]*How Scarlet maps work/, null, "settings/map");
        await app.until(`document.querySelector("#map-dl-all")`, "the download button is drawn");
        expectEqual("an OpenMap option among the Settings > Map controls", await app.evaluate(`[...document.querySelectorAll("#body option, #body .sm-hero")].some((e) => /OpenMap/.test(e.textContent))`), false);
        expectMatch("the old cache row", await text(`[data-row="legacy"]`), /Old OpenMap cache/);

        await click("#map-legacy-remove");
        await eventually("the old OpenMap cache removed", () => !fs.existsSync(old));
        expectEqual("the live openmap-dungeons cache stays", fs.existsSync(dungeonsCache), true);
        await app.until(`!document.querySelector('[data-row="legacy"]')`, "the old cache row is gone");

        state.down = true;
        await click("#map-dl-all");
        await app.until(`/Could not download 2 zones/.test(document.querySelector("#body .sm-top .status.err")?.textContent ?? "")`, "bulk download failures surface in the page");
        state.down = false;

        expectMatch("the download button", await text("#map-dl-all"), /Download all \(2 left/);
        await click("#map-dl-all");
        await app.until(`/All 2 zones downloaded/.test(document.querySelector("#map-dl-all")?.textContent)`, "both zones downloaded", 30000);
        expectEqual("the cache folder after Download all", files(), [nameOf(ELWYNN, elwynn), nameOf(WESTFALL, westfall), "manifest.json"].sort());
        expectEqual("zones shown as cached", await app.evaluate(`document.querySelectorAll("#body .sm-pill.sm-cached").length`), 2);

        publish({ [ELWYNN]: newer, [WESTFALL]: westfall });
        await click("#map-check");
        await app.until(`/Update ready/.test(document.querySelector("#body .sm-table")?.textContent ?? "")`, "the update is offered");
        await click(`tr[data-zone="${ELWYNN}"] button`);
        await eventually("the updated file replacing the old one", () => files().includes(nameOf(ELWYNN, newer)) && !files().includes(nameOf(ELWYNN, elwynn)));
        await app.until(`/All 2 zones downloaded/.test(document.querySelector("#map-dl-all")?.textContent)`, "both zones current again");

        fs.writeFileSync(path.join(folder, "1429.detail"), elwynn);
        await click("#map-clear");
        await click("#map-clear-yes");
        await eventually("the downloaded files deleted while manifest and hand-placed file stay", () => files().join() === "1429.detail,manifest.json");
        expectEqual("the cache folder", fs.existsSync(folder), true);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "Settings > Map installs the in-game maps into ScarletData as BLP tiles and Maps.lua, skips a map whose source is unchanged, redraws one whose detail changed, and removes them with their TOC entry",
    slow: true,
    async run(ctx) {
      const s = ctx.site.ingame;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the in-game maps fixture", exportSite(ctx, s).code, 0);
      const { publish, setting, eventually } = detailKit(ctx, s);
      const elwynn = inventedDetail(ELWYNN);
      const westfall = inventedDetail(WESTFALL);
      const newer = inventedDetail(ELWYNN, { building: false });
      publish({ [ELWYNN]: elwynn, [WESTFALL]: westfall });
      const data = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      const maps = path.join(data, "Maps");
      const toc = () => fs.readFileSync(path.join(data, "ScarletData.toc"), "utf8");
      const lua = () => fs.readFileSync(path.join(data, "Maps.lua"), "utf8");
      const record = () => JSON.parse(fs.readFileSync(path.join(data, ".scarlet-maps.json"), "utf8"));
      const tiles = (id) => (fs.existsSync(path.join(maps, String(id))) ? fs.readdirSync(path.join(maps, String(id))).sort() : []);
      const drawn = path.join(path.dirname(ctx.exe), "dark");
      const sheet = path.join(drawn, "1415.webp");
      const carriedSheet = !fs.existsSync(sheet);
      if (carriedSheet) {
        fs.mkdirSync(drawn, { recursive: true });
        fs.copyFileSync(path.join(REPO, "app", "maps-dark", "1415.webp"), sheet);
      }
      const tocBefore = toc();
      expectNoMatch("the TOC before the install", tocBefore, /Maps\.lua/);
      setting(true);
      let app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      const click = (selector) => app.evaluate(`document.querySelector(${js(selector)}).click()`);
      const text = (selector) => app.evaluate(`document.querySelector(${js(selector)})?.textContent ?? ""`);
      try {
        await booted(app);
        await open(app, "settings", /In-game Scarlet maps/, null, "settings/map");
        await app.until(`document.querySelector("#ingame-install")`, "the install button is drawn");
        expectMatch("the summary before the install", await text("#ingame-summary"), /Not installed\. Install high-res dark maps with toggleable topology and buildings for the Scarlet addon\./);
        expectEqual("the install button", await text("#ingame-install"), "Download and install in-game maps");
        expectEqual("an open folder button before the install", await app.evaluate(`Boolean(document.querySelector("#ingame-open"))`), false);

        await click("#ingame-install");
        await app.until(`document.querySelector("#ingame-restart")`, "the restart note after the install", 600000);
        expectEqual("the restart note", await text("#ingame-restart"), "Restart World of Warcraft once to load the new map files.");
        expectMatch("the summary after the install", await text("#ingame-summary"), / maps installed \(2 with contour and building layers\) · /);
        expectEqual("1429 tile names", tiles(ELWYNN).filter((n) => n.startsWith("b_")).join(), ["0_0", "0_1", "0_2", "1_0", "1_1", "1_2", "2_0", "2_1", "2_2", "3_0", "3_1", "3_2"].map((n) => `b_${n}.blp`).join());
        expectEqual("1415 is its sheet only", tiles(1415).every((n) => n.startsWith("b_")), true);
        const first = fs.readFileSync(path.join(maps, String(ELWYNN), "b_0_0.blp"));
        expectEqual("a tile's magic", first.subarray(0, 4).toString("latin1"), "BLP2");
        expectEqual("a base tile's encoding, alpha depth, alpha type and mips", [...first.subarray(8, 12)], [2, 0, 0, 1]);
        expectEqual("a base tile's size", [first.readUInt32LE(12), first.readUInt32LE(16)], [512, 512]);
        const topo = fs.readFileSync(path.join(maps, String(ELWYNN), tiles(ELWYNN).find((n) => n.startsWith("t_"))));
        expectEqual("a topology tile's encoding, alpha depth, alpha type and mips", [...topo.subarray(8, 12)], [2, 8, 7, 1]);
        expectEqual("a topology tile's first mip offset", topo.readUInt32LE(20), 1172);
        expectEqual("buildings are a layer of Elwynn", tiles(ELWYNN).some((n) => n.startsWith("g_")), true);
        expectMatch("Maps.lua's root", lua(), /root = "Interface\\\\AddOns\\\\ScarletData\\\\Maps\\\\",/);
        expectMatch("Maps.lua's Elwynn row", lua(), /\[1429\] = \{ w = 2004, h = 1336, cell = 512, cols = 4, rows = 3, base = 4095, topo = \d+/);
        expectMatch("Maps.lua's sheet row", lua(), /\[1415\] = \{ w = 2004, h = 1336, cell = 512, cols = 4, rows = 3, base = 4095 \},/);
        expectEqual("Maps.lua is the last file of the TOC", toc().trimEnd().split("\n").at(-1), "Maps.lua");
        expectEqual("the TOC keeps the digest's files", toc().replace(/\nMaps\.lua\n$/, "\n"), tocBefore);
        expectEqual("the record lists the three maps", [1415, ELWYNN, WESTFALL].every((id) => String(id) in record().maps), true);
        const source = record().maps[ELWYNN].src;
        expectMatch("a detail map's source", source, /^detail:[0-9a-f]{64}$/);
        const westfallStamp = fs.statSync(path.join(maps, String(WESTFALL), "b_0_0.blp")).mtimeMs;
        const sheetStamp = fs.statSync(path.join(maps, "1415", "b_0_0.blp")).mtimeMs;

        await app.until(`/Reinstall/.test(document.querySelector("#ingame-install")?.textContent)`, "the button offers a reinstall");

        publish({ [ELWYNN]: newer, [WESTFALL]: westfall });
        await click("#map-check");
        await app.until(`/Update in-game maps/.test(document.querySelector("#ingame-install")?.textContent)`, "the update is offered", 20000);
        expectMatch("the summary with an update ready", await text("#ingame-summary"), /Update ready/);
        await click("#ingame-install");
        await app.until(`/Reinstall/.test(document.querySelector("#ingame-install")?.textContent)`, "the second update ended", 600000);
        expectEqual("Elwynn drawn again from the new file", record().maps[ELWYNN].src !== source, true);
        expectEqual("a tile of an unchanged detail map stays untouched", fs.statSync(path.join(maps, String(WESTFALL), "b_0_0.blp")).mtimeMs, westfallStamp);
        expectEqual("a sheet tile of an unchanged map stays untouched", fs.statSync(path.join(maps, "1415", "b_0_0.blp")).mtimeMs, sheetStamp);
        expectEqual("buildings gone from the bare Elwynn", tiles(ELWYNN).some((n) => n.startsWith("g_")), false);
        expectNoMatch("Maps.lua's Elwynn row without buildings", lua(), /\[1429\][^\n]*bld/);

        await click("#ingame-remove");
        await click("#ingame-remove-yes");
        await eventually("the maps removed", () => !fs.existsSync(maps) && !fs.existsSync(path.join(data, "Maps.lua")) && !fs.existsSync(path.join(data, ".scarlet-maps.json")));
        expectEqual("the TOC after the removal", toc(), tocBefore);
        expectEqual("the digest data kept", fs.existsSync(path.join(data, "Digest.lua")), true);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if (carriedSheet) fs.rmSync(sheet, { force: true });
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "with live maps on a map's detail file that comes with the installer is drawn live without a download when the website lists the same bytes, replaced by one download when it lists other bytes, drawn as it is when the website cannot be asked, and never preferred to a hand-placed file; with live maps off it is not drawn",
    slow: true,
    async run(ctx) {
      const s = ctx.site.bundled;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting the bundled fixture", exportSite(ctx, s).code, 0);
      const { web, LISTING, nameOf, state, publish, asked, files, clear, folder, roof, session, live, stays, only } = detailKit(ctx, s);
      const carried = path.join(path.dirname(ctx.exe), "detail");
      const elwynn = inventedDetail(ELWYNN);
      const bare = inventedDetail(ELWYNN, { building: false });
      const bareFile = nameOf(ELWYNN, bare);
      const base = "/map-tiles/detail/";
      const brightRoof = 65;
      const hasRoof = async (app, what) => {
        if ((await roof(app)) <= brightRoof) throw mismatch(what, "a roof", "no roof");
      };
      const hasNoRoof = async (app, what) => {
        if ((await roof(app)) > brightRoof) throw mismatch(what, "no roof", "a roof");
      };
      asked();
      fs.mkdirSync(carried);
      try {
        fs.writeFileSync(path.join(carried, `${ELWYNN}.detail`), elwynn);

        publish({ [ELWYNN]: elwynn });
        await session(true, async (app) => {
          await live(app);
          await hasRoof(app, "the carried file at 16x when the website lists its bytes");
        });
        expectEqual("the requests when the website lists the carried file's bytes (the listing only)", asked(), [LISTING]);
        expectEqual("the cache folder when the website lists the carried file's bytes (no copy)", files(), ["manifest.json"]);

        publish({ [ELWYNN]: bare });
        await session(true, async (app) => {
          await live(app);
          await hasNoRoof(app, "the downloaded file's map at 16x where the carried one had a building");
        });
        expectEqual("the requests when the website lists other bytes (the listing and the one new file)", asked(), [LISTING, base + bareFile]);
        expectEqual("the cache folder after the download", files(), [bareFile, "manifest.json"].sort());
        await session(true, async (app) => {
          await live(app);
          await hasNoRoof(app, "the kept file's map at 16x on the next start");
        });
        expectEqual("the file requests of the next start (none)", only(asked(), "file"), []);

        clear();
        state.down = true;
        await session(true, async (app) => {
          await live(app);
          await hasRoof(app, "the carried file at 16x with the website down and no kept listing");
        });
        state.down = false;
        asked();
        expectEqual("the cache folder with the website down and no kept listing", files(), []);

        publish({ [ELWYNN]: elwynn });
        fs.mkdirSync(folder, { recursive: true });
        fs.writeFileSync(path.join(folder, `${ELWYNN}.detail`), bare);
        await session(true, async (app) => {
          await live(app);
          await hasNoRoof(app, "a hand-placed file against the carried one at 16x");
        });
        expectEqual("the requests of a map with a hand-placed file", asked(), []);
        fs.rmSync(path.join(folder, `${ELWYNN}.detail`));

        clear();
        await session(false, stays);
        expectEqual("the requests with live maps off and a carried file", asked(), []);
        expectEqual("the cache folder with live maps off and a carried file", files(), []);
      } finally {
        fs.rmSync(carried, { recursive: true, force: true });
        web.answer = () => null;
        state.down = false;
      }
    },
  },
  {
    lane: "app",
    name: "the Map view keeps its layers and draws nothing of the best places until that layer is switched on",
    async run(ctx) {
      const layerButtons = `[...document.querySelectorAll("#body .map-layers button")].map((b) => [b.textContent.trim(), b.getAttribute("aria-pressed")])`;
      const plain = running(ctx);
      await selectCharacter(plain, TESTA);
      await open(plain, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
      expectEqual(
        "the layer buttons of the plain Map view, the best places layer off",
        await plain.evaluate(layerButtons),
        [["Paths", "true"], ["Flights and teleports", "true"], ["Deaths", "true"], ["Creatures met", "false"], ["Gathering and fishing", "true"], ["NPCs", "false"], ["Quests", "false"], ["Discovered", "true"], ["Camps", "true"], ["Names", "true"], ["Best places", "false"]],
      );
      expectEqual("the best places note on the plain Map view", await plain.evaluate(`document.querySelector("#body .map-best").hidden`), true);
      await plain.evaluate(`[...document.querySelectorAll("#body .map-layers button")].find((b) => b.textContent.trim() === "Best places").click()`);
      await plain.until(`!document.querySelector("#body .map-best").hidden`, "the note under the best places layer");
      expectEqual("the note for a character with no gathering", await plain.evaluate(`document.querySelector("#body .map-best").textContent`), "No places recorded for All professions, 30 days");
      await plain.evaluate(`[...document.querySelectorAll("#body .map-layers button")].find((b) => b.textContent.trim() === "Best places").click()`);
      expectEqual("exceptions, console errors and failed requests of the plain Map view", plain.problems, []);
    },
  },
  {
    lane: "app",
    name: "the Map view's Replay draws a run up to the playhead with its arrow and marks, lists the characters to compare, and sets two runs side by side",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
      const overlay = (n = 0) => app.evaluate(`(() => { const o = document.querySelectorAll("#body .rp-over")[${n}]; return o ? { points: Number(o.dataset.points), marks: Number(o.dataset.marks), arrow: o.dataset.arrow } : null; })()`);
      const slide = (v) => app.evaluate(`(() => { const s = document.querySelector("#body .rp-slider"); s.value = ${v}; s.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      const mode = (name) => app.evaluate(`[...document.querySelectorAll("#body .rp-modes button")].find((b) => b.textContent.trim() === ${js(name)}).click()`);
      const toggle = `[...document.querySelectorAll("#body .rp-toggle")].find((b) => b.textContent.trim() === "Replay")`;
      expectEqual("the Replay host before it is opened", await app.evaluate(`document.querySelector("#body .rp-host").hidden`), true);
      expectEqual("overlays before Replay is opened", await app.evaluate(`document.querySelectorAll("#body .rp-over").length`), 0);
      await app.evaluate(`${toggle}.click()`);
      await app.until(`document.querySelector("#body .rp-host[data-state='ready']") && document.querySelector("#body .rp-readout").textContent !== ""`, "Replay shows the run", 15000);
      expectEqual("the pressed mode", await app.evaluate(`[...document.querySelectorAll("#body .rp-modes button[aria-pressed='true']")].map((b) => b.textContent.trim())`), ["Run"]);
      expectEqual("the modes", await app.evaluate(`[...document.querySelectorAll("#body .rp-modes button")].map((b) => b.textContent.trim())`), ["Run", "Levels", "Dates", "Compare", "Side by side"]);
      const runs = await app.evaluate(`document.querySelectorAll("#body .rp-picks select[aria-label='Run'] option").length`);
      if (runs < 1) throw mismatch("runs in the scrubber", "at least one", String(runs));
      expectEqual("the speeds", await app.evaluate(`[...document.querySelectorAll("#body .rp-speed button")].map((b) => b.textContent.trim())`), ["1x", "10x", "60x", "600x"]);
      await slide(1000);
      await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) > 1`, "the path drawn to the end of the run");
      const end = await overlay();
      if (end.arrow === "none") throw mismatch("the arrow at the head of the run", "drawn", end.arrow);
      if (end.marks < 1) throw mismatch("marks on the run's path", "at least one", String(end.marks));
      await slide(500);
      await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) < ${end.points}`, "less of the path at the middle of the run");
      const half = await overlay();
      if (!(half.points > 0)) throw mismatch("points drawn at the middle of the run", "some", String(half.points));
      await app.screenshot(path.join(ctx.dir, "replay-run.png"));
      await slide(0);
      await app.evaluate(`document.querySelector("#body .rp-play").click()`);
      await app.until(`Number(document.querySelector("#body .rp-slider").value) >= 50`, "Play steps the playhead on without animation", 6000);
      await app.evaluate(`document.querySelector("#body .rp-play").click()`);
      expectEqual("the Play button once paused", await app.evaluate(`document.querySelector("#body .rp-play").textContent`), "Play");
      await mode("Levels");
      await app.until(`document.querySelectorAll("#body .rp-picks select").length === 3`, "the character and the two levels to pick");
      await slide(1000);
      await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) > 1`, "the explored path of the chosen levels");
      expectEqual("the explored path has no arrow", await app.evaluate(`document.querySelector("#body .rp-over").dataset.arrow`), "none");
      await mode("Dates");
      await app.until(`document.querySelectorAll("#body .rp-picks input[type=date]").length === 2`, "the two dates to pick");
      await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) > 1`, "the explored path of the chosen dates");
      await app.evaluate(`(() => { for (const i of document.querySelectorAll("#body .rp-picks input[type=date]")) { i.value = "2020-01-01"; i.dispatchEvent(new Event("change", { bubbles: true })); } })()`);
      await app.until(`document.querySelector("#body .rp-readout").textContent === "No points in this range" && document.querySelector("#body .rp-over").dataset.points === "0"`, "no path on a day with no points");
      await mode("Compare");
      await app.until(`document.querySelectorAll("#body .rp-picks .rp-chip").length > 0`, "the characters that can be compared");
      expectEqual("the characters on the Elwynn Forest map", (await app.evaluate(`[...document.querySelectorAll("#body .rp-picks .rp-chip")].map((b) => [b.textContent.trim(), b.getAttribute("aria-pressed")])`)).sort(), [[PROBE.replace("-", " "), "true"], [TESTA.replace("-", " "), "true"]].sort());
      expectEqual("the key of the compared routes", await app.evaluate(`document.querySelectorAll("#body .rp-key .rp-key-item").length`), 2);
      await slide(1000);
      await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) > 1`, "both routes drawn");
      await app.screenshot(path.join(ctx.dir, "replay-compare.png"));
      await mode("Side by side");
      await app.until(`document.querySelectorAll("#body .rp-over").length === 2 && document.querySelectorAll("#body .rp-stats .rp-stat").length === 2 && Number(document.querySelectorAll("#body .rp-over")[1].dataset.points) > 1`, "two panes with their figures", 15000);
      expectEqual("the figures of each pane", await app.evaluate(`[...document.querySelectorAll("#body .rp-stats .rp-stat")].map((s) => [...s.querySelectorAll(".rp-fig > span")].map((x) => x.textContent))`), [["Time", "XP/h", "Gold/h", "Kills", "Items"], ["Time", "XP/h", "Gold/h", "Kills", "Items"]]);
      expectEqual("the characters and runs to pick, a character and a run for each side", await app.evaluate(`document.querySelectorAll("#body .rp-picks select").length`), 4);
      await app.screenshot(path.join(ctx.dir, "replay-side.png"));
      await app.evaluate(`${toggle}.click()`);
      await app.until(`document.querySelectorAll("#body .rp-over").length === 0 && document.querySelector("#body .rp-host").hidden`, "Replay closed");
      expectEqual("the layer buttons after Replay", await app.evaluate(`document.querySelectorAll("#body .map-layers button").length`), 11);
      expectEqual("exceptions, console errors and failed requests of Replay", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "Replay marks no combat or loot that happened inside an instance, where no position is recorded",
    slow: true,
    async run(ctx) {
      const s = ctx.site.instanced;
      fs.mkdirSync(s.home, { recursive: true });
      writeInstanced(s.wow);
      expectEqual("exporting the instance fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await selectCharacter(app, INSTANCED.name);
        await open(app, "map", /Elwynn Forest/);
        await app.evaluate(`[...document.querySelectorAll("#body .rp-toggle")].find((b) => b.textContent.trim() === "Replay").click()`);
        await app.until(`document.querySelector("#body .rp-host[data-state='ready']") && document.querySelector("#body .rp-readout").textContent !== ""`, "Replay shows the run", 15000);
        await app.evaluate(`(() => { const s = document.querySelector("#body .rp-slider"); s.value = 1000; s.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await app.until(`Number(document.querySelector("#body .rp-over")?.dataset.points) > 1`, "the path drawn to the end of the run");
        expectEqual("the marks of the run: a fight and a loot outside, one fight after, none for the fight and loot inside the instance", await app.evaluate(`Number(document.querySelector("#body .rp-over").dataset.marks)`), 3);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "Replay follows the character picked in the app",
    async run(ctx) {
      const app = running(ctx);
      const toggle = `[...document.querySelectorAll("#body .rp-toggle")].find((b) => b.textContent.trim() === "Replay")`;
      const shownCharacter = `(() => { const s = document.querySelector("#body .rp-picks select[aria-label='Character']"); return s && s.selectedOptions[0].textContent.trim(); })()`;
      await selectCharacter(app, TESTA);
      await open(app, "map", /Elwynn Forest 2m 9s Westfall 2m 4s/);
      await app.evaluate(`${toggle}.click()`);
      await app.until(`document.querySelector("#body .rp-host[data-state='ready']") && document.querySelector("#body .rp-readout").textContent !== ""`, "Replay shows the run", 15000);
      await app.evaluate(`[...document.querySelectorAll("#body .rp-modes button")].find((b) => b.textContent.trim() === "Run").click()`);
      await app.until(`(${shownCharacter}) !== null`, "the character to pick in Run");
      expectEqual("the character Replay shows for the character picked in the app", await app.evaluate(shownCharacter), TESTA.replace("-", " "));
      await selectCharacter(app, PROBE);
      await app.until(`document.querySelector("#body .rp-host[data-state='ready']") && document.querySelector("#body .rp-readout").textContent !== "" && (${shownCharacter}) === ${JSON.stringify(PROBE.replace("-", " "))}`, "Replay follows the character picked in the app", 15000);
      await selectCharacter(app, TESTA);
      await app.until(`(${shownCharacter}) === ${JSON.stringify(TESTA.replace("-", " "))}`, "Replay follows the character back", 15000);
      await app.evaluate(`${toggle}.click()`);
      await app.until(`document.querySelector("#body .rp-host").hidden`, "Replay closed");
      expectEqual("exceptions, console errors and failed requests of Replay", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the Character page leads with progress to the level cap and a Records row, and a session page shows its pace",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "character", /Records/);
      const drawn = await app.evaluate(`({ levelBar: document.querySelectorAll("#body .goals-sheet .sc-goal.lg .sg-t > i").length, figure: document.querySelector("#body .goals-sheet .sc-goal.lg .sg-h")?.textContent.replace(/\\s+/g, " ").trim() ?? "", records: document.querySelectorAll("#body .goals-sheet .sc-record").length, first: document.querySelector("#body .goals-sheet > section")?.querySelector("h2")?.textContent ?? "" })`);
      expectEqual("the level goal figure", drawn.figure, "6 / 60");
      expectEqual("goal bars for the level", drawn.levelBar, 1);
      expectEqual("the first module of the Character page", drawn.first, "Level");
      if (drawn.records < 1) throw mismatch("tiles in the Records row", "at least one", String(drawn.records));
      await app.evaluate(`location.hash = "sessions/1795000000000-1795000130000"`);
      await app.until(`document.querySelectorAll("#body .sc-pace").length > 0`, "the session page shows its pace tiles");
      const pace = await app.evaluate(`[...document.querySelectorAll("#body .sc-pace")].map((p) => p.innerText.replace(/\\s+/g, " ").trim())`);
      if (!pace.some((p) => /Under 15 minutes|of 3 sessions to compare|Middle half/.test(p))) throw mismatch("a pace tile's comparison state", "Under 15 minutes, N of 3 sessions to compare or Middle half", JSON.stringify(pace));
    },
  },
  {
    lane: "app",
    name: "the Characters page draws each character's progress to its caps and a gold goal",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "characters", /Last session/);
      const drawn = await app.evaluate(`({ cards: document.querySelectorAll("#body .ch-card").length, levels: [...document.querySelectorAll("#body .ch-card .ch-caps .sc-goal .sg-n")].map((n) => n.textContent.replace(/\\s+/g, " ").trim()), gold: document.querySelectorAll("#body #r-gold-goals .sc-goal, #body #r-gold-goals .gold-best").length })`);
      expectEqual("character cards", drawn.cards, CHARACTERS.length);
      for (const level of ["6 / 60", "3 / 60"]) if (!drawn.levels.includes(level)) throw mismatch("a card's level goal", level, JSON.stringify(drawn.levels));
      if (drawn.gold < 1) throw mismatch("goals under the gold figure", "at least one", String(drawn.gold));
    },
  },
  {
    lane: "app",
    name: "the Loot page draws a goal for a notable drop not yet received",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "loot", /Drop rates/);
      const drawn = await app.evaluate(`[...document.querySelectorAll("#body .lt-chase .lt-miss")].map((g) => g.innerText.replace(/\\s+/g, " ").trim())`);
      if (!drawn.some((g) => /Wool Cloth/.test(g) && /^Wool Cloth 1 of 1 corpse$/.test(g))) throw mismatch("a row for Wool Cloth dropped and not received", "Wool Cloth 1 of 1 corpse", JSON.stringify(drawn));
    },
  },
  {
    lane: "app",
    name: "the Items page draws the value held against its best and each item's farmed total",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "items", /Value held/);
      const drawn = await app.evaluate(`({ goal: document.querySelector("#body .it .sc-tile")?.innerText.replace(/\\s+/g, " ").trim() ?? "", farmed: [...document.querySelectorAll("#body .it-farm")].map((n) => n.textContent.trim()) })`);
      if (!/^Carried by characters 4s ?50c Best 4s ?50c · .* Priced: 1 of 2 kinds$/.test(drawn.goal)) throw mismatch("the value held", "Carried by characters 4s 50c Best 4s 50c · day Priced: 1 of 2 kinds", drawn.goal);
      expectEqual("a goal bar on the value held", await app.evaluate(`document.querySelectorAll("#body .it .sc-goal").length`), 0);
      if (!drawn.farmed.includes("3 looted")) throw mismatch("the farmed total of Linen Cloth", "3 looted", JSON.stringify(drawn.farmed));
    },
  },
  {
    lane: "app",
    name: "the Legacy page draws the three trees from the snapshot, locked placeholders, the arrows between talents and each talent once as a goal",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "legacy", /Earned/);
      expectEqual("the points earned", (await text(app, "#body .legacy-sheet .leg-earned"))[0], "Earned 2 / 65 3%");
      expectEqual("the points bar", await app.evaluate(`document.querySelector("#body .legacy-sheet .leg-pips").getAttribute("aria-label")`), "2 of 65 points earned, 0 spent, 2 to spend");
      expectEqual("the trees", await text(app, "#body .tf-tab[data-tree] h3"), ["Professions · 0 points", "Adventure · 0 points", "Progression · 0 points"]);
      expectEqual("rank texts that differ only in numbers read as one line, the held rank's number in bold", await app.evaluate(`(() => { const card = document.querySelector('#body .leg-card[data-node="110313"]'); return [...card.querySelectorAll(".leg-texts li")].map((li) => [li.textContent, [...li.querySelectorAll("b")].map((b) => b.textContent)]); })()`), [["Increases the duration of beneficial effects from eating food by 33/67/100%.", ["33"]]]);
      expectEqual("slots drawn: 7 talents and 2 placeholders in each of 3 trees", await app.evaluate(`[document.querySelectorAll("#body .tf-slot").length, document.querySelectorAll("#body .tf-slot.locked").length]`), [27, 6]);
      expectEqual("a talent never taken is drawn untaken", await app.evaluate(`document.querySelector('#body .tf-slot[data-node="110316"]').getAttribute("aria-label") + "|" + document.querySelector('#body .tf-slot[data-node="110316"]').dataset.state`), "Permanence, rank 0 of 2|untaken");
      expectEqual("Gourmand holds its rank, shown before its icon arrives", await app.evaluate(`(() => { const s = document.querySelector('#body .tf-slot[data-node="110313"]'); return [s.getAttribute("aria-label"), s.dataset.state, s.querySelector(".tf-rank").textContent, s.querySelector(".tf-init").textContent]; })()`), ["Gourmand, rank 1 of 3", "partial", "1/3", "G"]);
      expectEqual("the arrow from Gourmand to Permanence is lit by Gourmand's rank", await app.evaluate(`document.querySelector('#body .tf-arrow[data-from="110313"][data-to="110316"]')?.classList.contains("lit")`), true);
      expectEqual("an arrow between untaken talents is drawn unlit", await app.evaluate(`document.querySelector('#body .tf-arrow[data-from="110315"][data-to="110309"]')?.classList.contains("lit")`), false);
      expectEqual("the goals outside the points head", await text(app, "#body .sc-goal"), ["Gourmand 1 / 3 33% Next rank costs 1 · Can afford"]);
      for (let waited = 0; waited < 3000 && !ctx.website.icons.length; waited += 100) await sleep(100);
      expectEqual("the icon of Gourmand was asked for by its id alone", ctx.website.icons.includes("GET /spell-icons/134020.png"), true);
    },
  },
  ...impactChecks({ booted, selectCharacter, open, expectEqual, exportSite, site }),
  ...levelingChecks({ booted, open, selectCharacter, expectEqual, mismatch, exportSite, site, listenUploads, forgetIdentity }),
  ...gearChecks({ booted, selectCharacter, open, expectEqual, exportSite, site, listenUploads, sleep }),
  {
    lane: "app",
    name: "the Talents page draws each tab as the in-game frame: untaken talents, ranks, arrows and a timeline by level",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "character", /Points spent/, null, "character/talents");
      expectEqual("the points goal: 3 spent and the 1 unspent point; the tabs' own available counts (0 and 3, the other tabs' points) are not points to spend", (await text(app, "#body .points-head .sc-goal.lg"))[0], "Points spent 3 / 4 75%");
      expectEqual("the split across the tabs", await text(app, "#body .tab-split .sc-key span"), ["Arms 3", "Fury 0"]);
      expectEqual("the tabs", await text(app, "#body .tf-tab h3"), ["Arms · 3 points", "Fury · 0 points"]);
      const slots = await app.evaluate(`[...document.querySelectorAll("#body .tf-slot")].map((s) => [s.dataset.node, s.dataset.state, s.getAttribute("aria-label"), s.querySelector(".tf-rank")?.textContent ?? "", s.style.left, s.style.top])`);
      expectEqual("every visible node of both tabs, on the grid: the typo'd 33300 reads as row 2", slots, [
        ["9001", "partial", "Improved Heroic Strike, rank 2 of 3", "2/3", "0px", "0px"],
        ["9002", "maxed", "Deflection, rank 2 of 2", "2/2", "0px", "72px"],
        ["9003", "untaken", "Overpower, rank 0 of 1", "0/1", "72px", "72px"],
        ["9004", "untaken", "Slam, rank 0 of 1. Choice of Slam or Whirlwind", "0/1", "216px", "144px"],
        ["9010", "untaken", "Rampage, rank 0 of 1", "0/1", "0px", "0px"],
        ["9011", "untaken", "Bloodthirst, rank 0 of 2", "0/2", "72px", "144px"],
      ]);
      expectEqual("the arrows: lit from a talent that holds a rank, unlit from one that holds none", await app.evaluate(`[...document.querySelectorAll("#body .tf-arrow")].map((a) => [a.dataset.from, a.dataset.to, a.classList.contains("lit")])`), [["9001", "9002", true], ["9010", "9011", false]]);
      const picks = await text(app, "#body .tp-pick");
      if (!picks.some((p) => /^I Improved Heroic Strike Picked · point 4 · Arms · .* 1→2\/3$/.test(p))) throw mismatch("the pick on the timeline", "I Improved Heroic Strike Picked · point 4 · Arms ... 1→2/3", JSON.stringify(picks));
      expectEqual("the timeline groups by level", await text(app, "#body .tp-lv"), ["Level 6"]);
    },
  },
  {
    lane: "app",
    name: "the Stats page draws records, the latest run's pace and the rates run by run, and a record opens its run",
    slow: true,
    async run(ctx) {
      const app = await openGrind(ctx, "stats", /Records/);
      const records = await text(app, "#body .stats-goals .sc-record");
      for (const want of [/^Most XP in a session 3,000 /, /^Most kills in a session 10 /, /^Longest session 25m /]) {
        if (!records.some((r) => want.test(r))) throw mismatch("a record tile", String(want), JSON.stringify(records));
      }
      const paces = await text(app, "#body .stats-goals .sc-pace");
      if (!paces.some((p) => /^Experience New best for levels \d+.\d+ 7,200an hour 3,000 XP in 25m/.test(p))) throw mismatch("the experience pace of the latest run", "New best, 7,200an hour, 3,000 XP in 25m", JSON.stringify(paces));
      const sparks = await app.evaluate(`document.querySelectorAll("#body .stats-goals .stat-trend .sc-spark").length`);
      if (sparks < 2) throw mismatch("trend lines under the rates", "at least 2", String(sparks));
      await app.evaluate(`[...document.querySelectorAll("#body .stats-goals .sc-record")].find((r) => /Most XP/.test(r.innerText)).click()`);
      await app.until(`/3,000 XP in 25m/.test(${BODY})`, "the record opens the run with its experience");
    },
  },
  {
    lane: "app",
    name: "the Activity page draws the longest day, week and streak, this week against earlier weeks, and the current streak",
    slow: true,
    async run(ctx) {
      const app = await openGrind(ctx, "activity", /Records/);
      const records = await text(app, "#body .goals-sheet .sc-record");
      for (const want of [/^Longest day 25m /, /^Most played week 1h 15m /, new RegExp(`^Longest streak 6 days ${shortDay(GRIND.sessions[0].start * 1000)} to ${shortDay(GRIND.sessions[5].start * 1000)}`)]) {
        if (!records.some((r) => want.test(r))) throw mismatch("a record tile", String(want), JSON.stringify(records));
      }
      const pace = (await text(app, "#body .goals-sheet .sc-pace"))[0] ?? "";
      if (new Date().getDay() === 1) expectEqual("this week's pace tile on a Monday", pace, "");
      else if (!/^Played this week through yesterday .*(Middle half|\d+[smhd]$)/.test(pace)) throw mismatch("this week's tile", "Played this week through yesterday, with Middle half only once 3 weeks exist", pace);
      expectNoMatch("a comparison before 3 weeks exist", await app.evaluate(BODY), /of 3 weeks to compare/);
      const streak = (await text(app, "#body .goals-sheet .sc-goal"))[0] ?? "";
      if (!/^Current streak \d+ days? \/ 6 days?/.test(streak)) throw mismatch("the current streak goal", "Current streak N days / 6 days", streak);
      await app.evaluate(`[...document.querySelectorAll("#body .goals-sheet .sc-record")].find((r) => /Longest day/.test(r.innerText)).click()`);
      await app.until(`/25m/.test(${BODY}) && location.hash.startsWith("#sessions/")`, "the longest day opens its run");
      await open(app, "activity", /Records/);
      const week = (await text(app, "#body .goals-sheet .sc-record")).find((r) => /^Most played week /.test(r));
      const played = week?.match(/^Most played week (\d+h \d+m) /)?.[1];
      if (!played) throw mismatch("the tile of the most played week", "Most played week 1h 15m", String(week));
      await app.evaluate(`[...document.querySelectorAll("#body .goals-sheet .sc-record")].find((r) => /Most played week/.test(r.innerText)).click()`);
      await app.until(`/-days$/.test(location.hash) && document.querySelector("#body .recap")`, "the most played week opens its days");
      const opened = await app.evaluate(BODY);
      expectMatch("the opened week's played time", opened, new RegExp(`${SHOWN.grind} · .* · ${played} played`));
      if (OTHER_GRIND.test(opened)) throw mismatch("the opened week's characters", `only ${SHOWN.grind}`, excerpt(opened));
      expectEqual("the characters of the opened week", await text(app, "#body .recap .sc-seg button"), []);
    },
  },
  {
    lane: "app",
    name: "the Log page heads the list with each run's duration, experience, gold and kills, and a mark where a run set a new best",
    slow: true,
    async run(ctx) {
      const app = await openGrind(ctx, "log", /Event types/);
      await app.until(`document.querySelectorAll("#body .lg-cell").length === ${GRIND.sessions.length}`, "a summary for each run");
      const cells = await text(app, "#body .lg-cell");
      if (!/^25m .* XP 3,000 Gold 0 Kills 10 New best experience/.test(cells[0])) throw mismatch("the newest run's summary", "25m ... XP 3,000 ... New best experience", cells[0]);
      if (/New best/.test(cells[cells.length - 1])) throw mismatch("the oldest run's summary", "no New best", cells[cells.length - 1]);
      const shown = `document.querySelector('#body select[aria-label="Session"]').selectedOptions[0].textContent`;
      const lit = `[...document.querySelectorAll("#body .lg-cell")].map((c) => c.classList.contains("on"))`;
      const height = `parseFloat(document.querySelector("#body .tl-abs").style.height)`;
      expectEqual("the window the Log opens on", await app.evaluate(shown), "Latest session");
      expectEqual("the run lit as the Log opens", await app.evaluate(lit), GRIND.sessions.map((_, i) => i === 0));
      await app.until(`document.querySelectorAll("#body .tl-row").length > 0`, "the newest run's lines are drawn");
      expectEqual("the newest run's first line drawn", await app.evaluate(`document.querySelector("#body .tl-row").dataset.code`), "ES");
      await app.evaluate(`document.querySelector("#body .tl-scroll").scrollTop = 1e9`);
      await app.until(`[...document.querySelectorAll("#body .tl-row")].at(-1)?.dataset.code === "S"`, "the newest run's last line drawn is its start");
      const latestHeight = await app.evaluate(height);
      await app.evaluate(`(() => { const s = document.querySelector('#body select[aria-label="Session"]'); s.value = ""; s.dispatchEvent(new Event("change")); })()`);
      await app.until(`${height} > ${latestHeight}`, "Whole history draws every run's lines");
      expectEqual("the run lit over the whole history", await app.evaluate(lit), GRIND.sessions.map(() => false));
      await app.evaluate(`document.querySelectorAll("#body .lg-cell")[1].click()`);
      await app.until(`document.querySelectorAll("#body .lg-cell.on").length === 1`, "a run is picked");
      expectEqual("the window named for a picked run", await app.evaluate(shown), await app.evaluate(`document.querySelectorAll("#body .lg-cell")[1].querySelector(".lg-head span").textContent`));
      await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Reset").click()`);
      expectEqual("the window after Reset", [await app.evaluate(shown), await app.evaluate(lit)], ["Latest session", GRIND.sessions.map((_, i) => i === 0)]);
      await app.evaluate(`document.querySelectorAll("#body .lg-cell")[1].click()`);
      await app.until(`document.querySelectorAll("#body .lg-cell.on").length === 1`, "a run is picked");
      await selectCharacter(app, "");
      await app.until(`document.querySelectorAll("#body .lg-cell").length > 0 && [...document.querySelectorAll("#body .lg-cell")].every((c) => c.innerText.includes(${js(SHOWN.alt)}))`, "a summary of both characters");
      expectEqual("summaries of both characters: one for each WoW run, not for each session", (await text(app, "#body .lg-cell")).length, GRIND.sessions.length);
      const account = await text(app, "#body .lg-cell");
      if (!account.every((c) => new RegExp(`^30m .* ${SHOWN.grind}, ${SHOWN.alt} XP [\\d,]+ Gold 0 Kills 20`).test(c)) || !/XP 6,000 /.test(account[0])) throw mismatch("a WoW run of both characters", `30m ... ${SHOWN.grind}, ${SHOWN.alt} XP 6,000 Gold 0 Kills 20 for the newest`, JSON.stringify(account));
      await selectCharacter(app, GRIND.name);
    },
  },
  {
    lane: "app",
    name: "the run summary carries one titled recap for each character",
    async run(ctx) {
      const app = running(ctx);
      const summary = await app.evaluate(`(async () => (await import("/bridge.js")).invoke("run_summary", { from: 1795000000000, to: 1795000130000 }))()`);
      expectEqual("the summary fields", Object.keys(summary).sort(), ["chars", "from", "paces", "played", "recaps", "sessions", "to"]);
      expectEqual("recaps in the run", summary.recaps.map((r) => r.character), ["Testa-Fixture"]);
      const recap = summary.recaps[0];
      expectEqual("the recap title", recap.title, { rule: "level", text: "Level 5 to 6 in Elwynn Forest" });
      expectEqual("the recap levels", recap.level, [5, 6]);
      expectEqual("experience by source", [recap.xp.kills, recap.xp.quests], [205, 1400]);
      expectEqual("the buckets", [recap.buckets.secs, recap.buckets.xp.length, recap.buckets.xp.reduce((a, b) => a + b, 0)], [300, 1, 1605]);
      expectEqual("each session row has a title", summary.sessions.every((s) => typeof s.title === "string" && s.title.length > 0), true);
    },
  },
  {
    lane: "app",
    name: "the sessions list is newest first, steps through sessions, and follows the session mode",
    async run(ctx) {
      const app = running(ctx);
      const file = path.join(ctx.site.app.home, "settings.json");
      const cards = () => app.evaluate(`[...document.querySelectorAll("#body .sc-sessions > *")].map((c) => c.innerText.replace(/\\s+/g, " "))`);
      const cardCount = (n, what) => app.until(`document.querySelectorAll("#body .sc-sessions > *").length === ${n}`, what);
      const press = (text, scope = "#body button") => app.evaluate(`[...document.querySelectorAll(${JSON.stringify(scope)})].find((b) => b.textContent === ${js(text)}).click()`);
      const modeSaved = async (mode) => {
        let saved;
        for (let i = 0; i < 150; i++) {
          saved = JSON.parse(read(file));
          if (saved.session_mode === mode) break;
          await sleep(20);
        }
        expectEqual("session_mode in settings.json", saved.session_mode, mode);
        return saved;
      };
      await selectCharacter(app, "");
      await app.evaluate(`location.hash = "sessions"`);
      await cardCount(3, "the list shows three WoW runs");
      const [newest, middle, oldest] = await cards();
      expectMatch("the newest card", newest, /Probe Lane/);
      expectMatch("the second card", middle, /2m in Westfall/);
      expectMatch("the oldest card", oldest, /Level 5 to 6 in Elwynn Forest/);

      await app.evaluate(`document.querySelector("#body .sc-sessions > *").click()`);
      await app.until(`/^#sessions\\/\\d+-\\d+$/.test(location.hash) && document.querySelector("#body .recap-actions select")`, "a card opens its session page with the session select");
      const bar = await app.evaluate(`({ older: !!document.querySelector('#body [aria-label="Older session"]'), newer: !!document.querySelector('#body [aria-label="Newer session"]'), options: [...document.querySelectorAll("#body .recap-actions select option")].map((o) => o.textContent) })`);
      expectEqual("the newest session has an Older button and no Newer button", [bar.older, bar.newer], [true, false]);
      expectEqual("sessions in the select", bar.options.length, 3);
      expectMatch("the first option of the select", bar.options[0], /Probe Lane/);
      await app.evaluate(`document.querySelector('#body [aria-label="Older session"]').click()`);
      await app.until(`/Level 5 to 6|Westfall/.test(${BODY}) && document.querySelector('#body [aria-label="Newer session"]')`, "Older opens the session before it");

      await app.evaluate(`location.hash = "sessions"`);
      await cardCount(3, "the list is back");
      await press("Days", "#body .sc-seg button");
      await modeSaved("day");
      await cardCount(3, "Days shows one card for each of the three days");
      await app.evaluate(`document.querySelector("#body .sc-sessions > *").click()`);
      await app.until(`/(?:Sun|Mon|Tue|Wed|Thu|Fri|Sat) [A-Z][a-z]{2} \\d{1,2}(?: \\d{4})? .* · 1 session · .* played/.test(${BODY})`, "a day's page reads as a day");
      await app.evaluate(`location.hash = "sessions"`);
      await cardCount(3, "the list is back in Days");
      await press("WoW runs", "#body .sc-seg button");
      await modeSaved("auto");
      await cardCount(3, "WoW runs shows three cards again");

      const saved = JSON.parse(read(file));
      fs.writeFileSync(file, JSON.stringify({ ...saved, session_marks: [{ from: 1795000040000, to: 1795000100000 }] }));
      await press("Manual", "#body .sc-seg button");
      await modeSaved("manual");
      await cardCount(1, "Manual shows the one marked session");
      expectMatch("the marked session's card", (await cards())[0], /1m /);
      await app.evaluate(`document.querySelector("#body .sc-sessions > *").click()`);
      await app.until(`/1m played/.test(${BODY}) && /205 XP in/.test(${BODY}) && !/1,605/.test(${BODY})`, "a marked session's page holds only the minute inside it");
      await app.evaluate(`location.hash = "sessions"`);
      await cardCount(1, "the list is back in Manual");
      await press("Start session");
      await cardCount(2, "Start session adds a card");
      expectMatch("the card of the running session", (await cards())[0], /In progress/);
      await app.until(`[...document.querySelectorAll("#body button")].some((b) => b.textContent === "Stop session")`, "Stop session is offered");
      await press("Stop session");
      await cardCount(1, "Stop session leaves only the marked session");
      await press("WoW runs", "#body .sc-seg button");
      await modeSaved("auto");
      await cardCount(3, "WoW runs shows three cards after Manual");
      fs.writeFileSync(file, JSON.stringify({ ...JSON.parse(read(file)), session_marks: [] }));
    },
  },
  {
    lane: "app",
    name: "a Sessions card draws its route on the survey picture and lists five players with a count of the rest, friends and guild mates first",
    slow: true,
    async run(ctx) {
      const app = await openBand(ctx);
      const cards = await bandCards(app);
      const [, , , routed] = cards;
      expectEqual("the routed card's survey picture", routed.image, String(ELWYNN));
      if (routed.lines < 1) throw mismatch("the route lines of the routed card", "one or more", String(routed.lines));
      expectMatch("the zone label", routed.zone, /^Elwynn Forest$/);
      expectEqual("a card with no route shows its zone's survey sheet over the whole band with no route marks and the zone label", [cards[2].lines, cards[2].marks, cards[2].image, cards[2].covered, cards[2].zone], [0, 0, String(ELWYNN), true, "Elwynn Forest"]);
      expectEqual("a card with no route that spent most of its time on a map with no sheet shows the sheet of the zone that has one", [cards[1].lines, cards[1].marks, cards[1].image, cards[1].covered], [0, 0, String(ELWYNN), true]);
      expectMatch("and its label still names the zone it spent the most time in", cards[1].zone, /^Folder Land/);
      if (routed.marks < 2) throw mismatch("the start ring and end diamond of the routed card", "two or more", String(routed.marks));
      expectEqual("the five players shown", routed.mates.length, 5);
      expectEqual("the players shown in order", routed.mates, ["Arlo Testwick", "Nima Samplet", "Ila Sampler", "Kesh Dummer", "Pell Example"]);
      expectEqual("the count of the rest, which leaves out the account's own character", routed.more, ["With", "+3 more"]);
      expectMatch("the level range", routed.chars[0], /Band Lane 20 to 21$/);
      expectEqual("the rate below the cap", [routed.figure, routed.unit], ["7,200", "XP an hour"]);
      expectMatch("the totals", routed.totals, /^10 kills$/);
      expectEqual("only the first card is the hero", cards.map((c) => c.hero), [true, false, false, false]);
      await app.screenshot(path.join(ctx.dir, "band-sessions.png"));
      await app.evaluate(`document.querySelectorAll("#body .sc-sessions > .sb")[3].click()`);
      await app.until(`/^#sessions\\/\\d+-\\d+$/.test(location.hash) && document.querySelector("#body .recap-route .rt-line")`, "the card opens its session page with the route");
      await app.screenshot(path.join(ctx.dir, "band-session-page.png"));
      await app.evaluate(`location.hash = "sessions"`);
    },
  },
  {
    lane: "app",
    name: "a Sessions card lists every character of the run with its own time and rate",
    slow: true,
    async run(ctx) {
      const app = await openBand(ctx);
      const both = (await bandCards(app))[2];
      expectEqual("the characters of the two-character card", both.chars.length, 2);
      expectMatch("the first character", both.chars[0], /^Band Lane 20 · 25m$/);
      expectMatch("the second character with its own rate", both.chars[1], /^Cap Lane 60 · 20m · 7g 20s an hour$/);
      expectEqual("the headline rate is the first character's", [both.figure, both.unit], ["7,200", "XP an hour"]);
    },
  },
  {
    lane: "app",
    name: "a Sessions card at the level cap tells gold an hour, net of spending, as the session page's pace does",
    slow: true,
    async run(ctx) {
      const app = await openBand(ctx);
      const cards = await bandCards(app);
      const [loss, gain] = cards;
      expectEqual("the unit at the cap", [loss.unit, gain.unit], ["gold an hour", "gold an hour"]);
      expectMatch("a gain, net of what was spent", gain.figure, /^9g92s/);
      expectMatch("a loss is drawn signed", loss.figure, /^[−-]9g60s/);
      expectMatch("the money that came in and went out", gain.totals, /5g 37s earned · 1g 23s spent/);
      expectEqual("the hero draws a column for each bucket", loss.bars > 0 && gain.bars === 0, true);
      const zooms = await screenPixelsPerSheetPixel(app);
      console.log(`  sheet pixel on screen, per card: ${zooms.map((z) => z.toFixed(2)).join(", ")}`);
      if (loss.lines < 1) throw mismatch("the route lines of the short-route hero", "one or more", String(loss.lines));
      if (zooms.some((z) => z > 1.01)) throw mismatch("the screen pixels a survey sheet pixel covers on a band card", "at most 1, so a short route is never drawn on a blown-up sheet", zooms.map((z) => z.toFixed(2)).join(", "));
      await app.screenshot(path.join(ctx.dir, "band-short-route.png"));
      const listed = await app.evaluate(`(async () => (await (await import("/bridge.js")).invoke("session_cards", { ch: null })).cards.map((c) => [c.from, c.to]))()`);
      for (const [i, [from, to]] of listed.slice(0, 2).entries()) {
        const summary = await app.evaluate(`(async () => { const bridge = await import("/bridge.js"); return { run: await bridge.invoke("run_summary", { from: ${from}, to: ${to}, ch: null, clip: true }), extras: await bridge.invoke("session_extras", { ch: null, spans: [[${from}, ${to}]] }) }; })()`);
        const pace = summary.run.paces.flat().find((p) => p.key === "gold_h");
        const rate = summary.extras[0].cast[0].rate;
        expectEqual(`the card ${i} rate kind`, rate.kind, "gold");
        expectEqual(`the card ${i} rate is the session page's gold pace`, rate.perHour, Math.round(pace.rate));
      }
      const [from, to] = listed[0];
      const grown = await app.evaluate(`(async () => (await (await import("/bridge.js")).invoke("session_extras", { ch: null, spans: [[${from}, ${to - 60000}], [${from + 1}, ${to}]] })).map((x) => [x.from, x.to, x.cast.length]))()`);
      expectEqual("a card listed before its session grew still gets its extras, and a start no session has gets none", grown, [[from, to - 60000, 1]]);
    },
  },
  {
    lane: "app",
    name: "the timeline reads each hit of a death recap",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "log", /a fall for 640/);
      const search = async (term, shows) => {
        await app.evaluate(`(() => { const q = document.querySelector('#body input[placeholder^="Search"]'); q.value = ${js(term)}; q.dispatchEvent(new Event("input")); })()`);
        await app.until(`${patternExpression(shows)}.test(${BODY})`, `the timeline searched for ${term} shows ${shows}`);
      };
      await search("avoidable", /^(?=.*Reaper Slam \(5101\) for 412 from Harvest Reaper \(115\), the killing blow \(37 overkill\), avoidable, deadly, the killer was a creature \(level 12, elite\), 7 hits in the recap)(?=.*a fall for 640, the killing blow \(12 overkill\), avoidable, 2 hits in the recap)(?!.*from the environment)/);
      await search("before death", /^(?=.*a melee swing for 88 from Harvest Reaper, 1s before death)(?=.*Reaper Slam \(5101\) for 150 from Harvest Reaper, 55 absorbed, 3s before death)(?=.*a ranged shot for 61 from Defias Thug)(?=.*Rust Bleed \(5102\) for 20 from Harvest Reaper, 7 resisted, 3 blocked, 5s before death)(?=.*a melee swing for 70 from Harvest Reaper, 8s before death)(?!.*spell \?)/);
    },
  },
  {
    lane: "app",
    name: "a death counts once and a fall is named as the killer",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      const spots = (map, ch) => app.evaluate(`(async () => (await import("/bridge.js")).invoke("map_layers", { map: ${map}, ch: ${js(ch)} }))().then((l) => l.deaths.length)`);
      await open(app, "character", /Deaths .* 2 deaths\. Killed most by (Fall|Harvest Reaper), 1 time\./);
      await open(app, "stats", / 2 Deaths /);
      await open(app, "stats", /What killed you (Fall 1 Harvest Reaper 1|Harvest Reaper 1 Fall 1) /);
      expectEqual("death places of Testa in Westfall", await spots(WESTFALL, TESTA), 2);
      const killers = JSON.parse(read(path.join(ctx.site.app.out, TESTA, "overview.json"))).killers;
      expectEqual("killers in Testa-Fixture/overview.json", JSON.stringify(killers.map((k) => `${k.name} ${k.n}`).sort()), JSON.stringify(["Fall 1", "Harvest Reaper 1"]));
      await selectCharacter(app, PROBE);
      await open(app, "character", /Deaths .* 1 death\. Killed most by Kobold Vermin, 1 time\./, /2 deaths/);
      await open(app, "stats", / 1 Deaths /);
      await open(app, "stats", /What killed you Kobold Vermin 1 /, /Kobold Vermin 2/);
      expectEqual("death places of Probe in Elwynn", await spots(ELWYNN, PROBE), 1);
    },
  },
  {
    lane: "app",
    name: "feats are counted locally and send nothing while uploading is off, and lead to the website settings",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, TESTA);
      await open(app, "feats", FEATS_LOCAL);
      await selectCharacter(app, "");
      await open(app, "feats", FEATS_LOCAL_ALL);
      await sleep(300);
      expectEqual("requests the website address received", ctx.website.seen, []);
      await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Website settings").click()`);
      await app.until(`location.hash === "#settings/website"`, "the button opens the website settings");
    },
  },
  {
    lane: "app",
    name: "the feats page search and collection chips narrow the account block and the character rows",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "feats", FEATS_LOCAL_ALL);
      const feats = () => app.evaluate(`document.querySelectorAll("#body .feats-account .sc-wall li").length`);
      const blocks = () => app.evaluate(`[...document.querySelectorAll("#body .feats-block")].filter((b) => !b.hidden).length`);
      const settle = (expression, label) => app.until(expression, label);
      const all = await feats();
      const rows = await blocks();
      if (!(all > 1)) throw new Error(`the account block shows ${all} feats`);
      const chips = await app.evaluate(`[...document.querySelectorAll("#body .feats-view > .feats-controls .sc-chipbtn")].map((b) => b.textContent)`);
      if (!/^All \d+$/.test(chips[0]) || Number(chips[0].slice(4)) < all) throw new Error(`the first chip reads ${chips[0]}, the account block shows ${all}`);
      if (chips.length < 3) throw new Error(`only ${chips.length} chips: ${chips}`);
      await app.evaluate(`(() => {
        const input = document.querySelector("#body .feats-view > .feats-controls input");
        input.value = "zzzz";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await settle(`document.querySelectorAll("#body .feats-account .sc-wall li").length === 0 && /No feats match\\./.test(${BODY})`, "a search with no match shows No feats match.");
      expectEqual("blocks left with nothing matching", await blocks(), 0);
      const name = await app.evaluate(`(() => {
        const input = document.querySelector("#body .feats-view > .feats-controls input");
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        return document.querySelector("#body .feats-account .sc-wall li button").title.slice(0, 4).toLowerCase();
      })()`);
      await settle(`document.querySelectorAll("#body .feats-account .sc-wall li").length === ${all}`, "clearing the search restores every feat");
      await app.evaluate(`(() => {
        const input = document.querySelector("#body .feats-view > .feats-controls input");
        input.value = ${JSON.stringify(name)};
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await settle(`(() => { const n = document.querySelectorAll("#body .feats-account .sc-wall li").length; return n > 0 && n < ${all}; })()`, `typing "${name}" narrows the feats`);
      await app.evaluate(`(() => {
        const input = document.querySelector("#body .feats-view > .feats-controls input");
        input.value = "";
        input.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
      await settle(`document.querySelectorAll("#body .feats-account .sc-wall li").length === ${all}`, "search cleared");
      await app.evaluate(`document.querySelectorAll("#body .feats-view > .feats-controls .sc-chipbtn")[1].click()`);
      await settle(`(() => { const n = document.querySelectorAll("#body .feats-account .sc-wall li").length; return n > 0 && n < ${all}; })()`, "a collection chip narrows the feats");
      await app.evaluate(`document.querySelectorAll("#body .feats-view > .feats-controls .sc-chipbtn")[0].click()`);
      await settle(`document.querySelectorAll("#body .feats-account .sc-wall li").length === ${all}`, "All restores every feat");
      expectEqual("character rows shown again", await blocks(), rows);
    },
  },
  {
    lane: "app",
    name: "with motion on, the entrance ends on the numbers reduced motion shows",
    slow: true,
    async run(ctx) {
      prepareSite(ctx, ctx.site.motion);
      const moving = await entrancePages(ctx, false);
      const still = await entrancePages(ctx, true);
      for (const [key] of ENTRANCE_PAGES) {
        expectEqual(`the ${key} entrance ran with motion on`, moving.played[key], true);
        expectEqual(`the ${key} entrance never ran under reduced motion`, still.played[key], false);
        if (moving.pages[key] !== still.pages[key]) throw mismatch(`${key} after its entrance`, excerpt(still.pages[key]), excerpt(moving.pages[key]));
      }
    },
  },
  {
    lane: "app",
    name: "the character filter works",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "characters", new RegExp(`^(?=.*Last session)(?=.*${SHOWN.testa})(?=.*${SHOWN.probe})`));
      await selectCharacter(app, PROBE);
      await open(app, "character", /Probe Lane Level 3 Gnome Mage/, new RegExp(`Totals|Whole life|${SHOWN.testa}`));
    },
  },
  {
    lane: "app",
    name: "the website settings offer Counts from other addons and Scarlet errors, on, and say what the errors hold",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await app.evaluate(`location.hash = "settings/website"`);
      await app.until(
        `[...document.querySelectorAll("#body .switch")].some((s) => s.textContent.includes("Counts from other addons") && s.classList.contains("on") && s.getAttribute("aria-checked") === "true")`,
        "the website settings show Counts from other addons switched on",
      );
      await app.until(
        `[...document.querySelectorAll("#body .switch")].some((s) => s.textContent.includes("Scarlet errors") && s.classList.contains("on") && s.getAttribute("aria-checked") === "true") && ${BODY}.includes("Never local values or another addon's errors")`,
        "the website settings show Scarlet errors switched on with what it holds",
      );
      expectEqual("requests the website address received", ctx.website.seen, []);
    },
  },
  {
    lane: "app",
    name: "the Scarletweb.io tab vets the connection once, shows it encrypted, draws recent uploads, opens the searchable log and unlinks a character and the account",
    slow: true,
    async run(ctx) {
      const s = ctx.site.webtab;
      const credential = `Scarlet e2e webtab ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      const who = gatherer(ctx.now).name;
      fs.mkdirSync(s.home, { recursive: true });
      writeGatherer(s.wow, ctx.now);
      expectEqual("exporting the gatherer fixture", exportSite(ctx, s).code, 0);
      const uploads = await listenUploads();
      const at = Math.floor(ctx.now / 1000);
      const run = (ago, extra) => ({ at: at - ago * 86_400, parts: 0, sessions: 0, sent: 0, characters: [], repeats: 0, ...extra });
      fs.writeFileSync(
        path.join(s.out, "upload-state.json"),
        JSON.stringify({
          v: 1,
          installs: {},
          characters: {},
          log: [
            run(7, { parts: 20, sessions: 4, sent: 30_000, characters: ["Name-Surname"] }),
            run(6, { error: "The Scarletweb.io server did not answer." }),
            run(5, { sent: 800, repeats: 3 }),
            run(4, { parts: 8, sessions: 2, sent: 12_000, characters: ["Name-Surname"] }),
            run(3, { parts: 2, sessions: 1, sent: 2_048, characters: ["Name-Surname"] }),
            run(2, { sent: 400 }),
          ],
        }),
      );
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      const click = (label, within = "#body") => app.evaluate(`[...document.querySelectorAll(${js(`${within} button`)})].find((b) => b.textContent.trim() === ${js(label)}).click()`);
      const has = (label, within = "#body") => `[...document.querySelectorAll(${js(`${within} button`)})].some((b) => b.textContent.trim() === ${js(label)})`;
      try {
        await booted(app);
        await app.evaluate(`location.hash = "settings/website"`);
        await app.until(`/Uploading is off/.test(${BODY}) && /Uploads are encrypted between this PC and Scarletweb\\.io\\./.test(${BODY})`, "the off state with the encrypted line");
        expectEqual("the tab names", await app.evaluate(`[...document.querySelectorAll("#viewtabs a")].map((a) => a.textContent).includes("Scarletweb.io")`), true);
        expectEqual("the page names the encryption plainly", await app.evaluate(`/E2EE|Ed25519|TLS/.test(${BODY})`), false);
        expectEqual("no server edit control on the default host", await app.evaluate(has("Change")), false);
        expectEqual("requests made while uploading is off", uploads.calls, []);
        expectEqual("the header carries no event count or date range", await app.evaluate(`/events| to [A-Z][a-z]{2} \\d/.test(document.querySelector("header").textContent)`), false);

        const FOOT = `document.querySelector("#foot")`;
        await app.until(`/Uploading is off/.test(${FOOT}.textContent) && ${has("Connect Scarletweb.io", "#foot")}`, "the foot offers Connect Scarletweb.io while uploading is off");
        expectEqual("the foot uses flat sections with no rounded box background", await app.evaluate(`[...document.querySelectorAll("#foot > *")].every((n) => { const s = getComputedStyle(n); return s.borderRadius === "0px" && s.backgroundColor === "rgba(0, 0, 0, 0)"; })`), true);
        await app.evaluate(`location.hash = "settings"`);
        await app.until(`location.hash === "#settings"`, "the General tab");
        await click("Connect Scarletweb.io", "#foot");
        await app.until(`location.hash === "#settings/website"`, "Connect Scarletweb.io opens the Scarletweb.io tab");
        await app.until(`/Uploads are encrypted between this PC and Scarletweb\\.io\\./.test(${BODY})`, "the Scarletweb.io tab drawn");

        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_set_server", { server: ${js(uploads.url)} }))()`);
        await app.evaluate(`location.hash = "settings"`);
        await app.until(`location.hash === "#settings"`, "reload after server override");
        await app.evaluate(`location.hash = "settings/website"`);
        await app.until(`/Server/.test(${BODY}) && ${BODY}.includes(${js(uploads.url)})`, "the custom address shown read-only");
        await app.evaluate(`document.querySelector("#body .switch").click()`);
        await app.until(`/Connected/.test(${BODY}) && /\\d+ ms/.test(${BODY}) && /Linked to your account/.test(${BODY})`, "the connection check says connected and linked", 30000);
        await app.until(`/Unencrypted local address/.test(${BODY})`, "a local address is not called encrypted");
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(who)} && c.last_sync > 0))()`, "the character is uploaded", 30000);
        await app.until(`(async () => !(await (await import("/bridge.js")).invoke("upload_get")).busy)()`, "the upload ends", 30000);
        const GREEN = "rgb(67, 181, 129)";
        const footRow = (label) => `(() => { const r = [...document.querySelectorAll("#foot .foot-row")].find((r) => r.querySelector("b")?.textContent === ${js(label)}); return r && { dot: getComputedStyle(r.querySelector(".foot-dot")).backgroundColor, stamp: !!r.querySelector("time[data-ago]") }; })()`;
        await app.until(`!${has("Connect Scarletweb.io", "#foot")} && /Scarletweb\\.io/.test(document.querySelector("#foot .foot-head")?.textContent ?? "") && ${footRow("Uploaded")} && ${footRow("Game data ready")}`, "the foot shows the live status once linked and uploaded", 30000);
        expectEqual("the game row in the foot", await app.evaluate(footRow("Game data ready")), { dot: GREEN, stamp: true });
        expectEqual("the upload row in the foot", await app.evaluate(footRow("Uploaded")), { dot: GREEN, stamp: true });

        await app.evaluate(`location.hash = "settings"`);
        await app.until(`document.querySelector("#viewtabs a[aria-current='page']")?.dataset.tab === "settings"`, "the General tab");
        await app.evaluate(`location.hash = "settings/website"`);
        await app.until(`/Connected/.test(${BODY}) && /Recent uploads/.test(${BODY})`, "the tab drawn again");
        const meCalls = () => uploads.calls.filter((c) => c.method === "GET" && c.route === "/installs/me").length;
        const before = meCalls();
        for (let i = 0; i < 65 && meCalls() === before; i++) await sleep(100);
        expectEqual("live connection ms polls while the tab stays open", meCalls() > before, true);

        const shape = await app.evaluate(`({ tiles: document.querySelectorAll("#body .web-metrics .sc-tile").length, bars: document.querySelectorAll("#body .web-chart .web-bar").length, tips: [...document.querySelectorAll("#body .web-bar")].every((b) => b.dataset.tip.includes("|")), feed: document.querySelectorAll("#body .web-feed .web-run").length, badgeRadius: getComputedStyle(document.querySelector("#body .web-badge")).borderRadius, charColored: Boolean(document.querySelector("#body .web-char .switch .lab")?.style.color) })`);
        expectEqual("the summary tiles, chart bars with tips, feed rows, square badges and class color", [shape.tiles, shape.bars >= 6, shape.tips, shape.feed, shape.badgeRadius, shape.charColored], [3, true, true, 5, "0px", true]);
        expectMatch("the link to the full log", await app.evaluate(BODY), /Full searchable log \(\d+\) →/);
        expectMatch("the footer link to the full log", await app.evaluate(BODY), /View all \d+ entries in searchable log →/);

        await click("View all " + (await app.evaluate(`/View all (\\d+) entries/.exec(${BODY})[1]`)) + " entries in searchable log →");
        await app.until(`location.hash === "#settings/website/log" && /Upload log/.test(${BODY}) && /Showing \\d+ of \\d+ runs/.test(${BODY})`, "the full log");
        await app.until(`document.querySelector("#viewtabs a[aria-current='page']")?.dataset.tab === "settings/website"`, "the Scarletweb.io tab stays current on the log");
        const total = Number(await app.evaluate(`/Showing \\d+ of (\\d+) runs/.exec(${BODY})[1]`));
        expectEqual("runs in the log", total >= 7, true);
        await app.evaluate(`(() => { const i = document.querySelector("#body .web-filter input"); i.value = "did not answer"; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
        await app.until(`/Showing 1 of ${total} runs · 0 sent/.test(${BODY})`, "the search narrows the log to the failed run");
        await click("Reset");
        await app.evaluate(`[...document.querySelectorAll("#body .web-chips .chip")].find((c) => c.textContent.startsWith("Failed")).click()`);
        await app.until(`/Showing 1 of ${total} runs/.test(${BODY})`, "the Failed chip shows one run");
        await app.evaluate(`[...document.querySelectorAll("#body .web-chips .chip")].find((c) => c.textContent.startsWith("Sent")).click()`);
        await app.until(`document.querySelectorAll("#body .web-loglist .web-run.sent").length >= 3 && document.querySelectorAll("#body .web-loglist .web-run.failed").length === 0`, "the Sent chip shows only sent runs");

        await app.evaluate(`location.hash = "settings/website"`);
        await app.until(`/Connected/.test(${BODY}) && /Linked to your account/.test(${BODY})`, "the tab drawn linked");
        uploads.account.relink = true;
        await click("Check again");
        await app.until(`/Not linked/.test(${BODY}) && ${has("Link to my account")}`, "an install whose account can no longer sign in is offered the link again", 30000);
        uploads.account.relink = false;
        await click("Check again");
        await app.until(`/Linked to your account/.test(${BODY}) && !${has("Link to my account")}`, "linked again once the website no longer says relink", 30000);
        await app.until(`/Characters/.test(${BODY}) && ${has("Unlink")}`, "the character list with Unlink");
        await app.evaluate(`[...document.querySelectorAll("#body .web-char")].find((r) => r.innerText.includes(${js(who.replace("-", " "))})).querySelector(".linkbtn").click()`);
        await app.until(`/Remove .* from Scarletweb\\.io and turn off uploading for it\\? Your data in this app stays\\./.test(${BODY})`, "the character unlink question");
        await click("Unlink character");
        await app.until(`/Removed .* from Scarletweb\\.io/.test(${BODY})`, "the character unlink result");
        expectEqual("the character removal request", uploads.calls.filter((c) => c.method === "DELETE" && c.route.startsWith("/upload/characters/")).map((c) => c.route), [`/upload/characters/${who}`]);
        expectEqual("uploading for the character in settings.json", JSON.parse(read(settingsFile)).upload.characters[who], false);
        expectEqual("the character's switch", await app.evaluate(`[...document.querySelectorAll("#body .web-char .switch")].find((s) => s.textContent.includes(${js(who.replace("-", " "))})).getAttribute("aria-checked")`), "false");

        await click("Unlink account");
        await app.until(`/Unlink this PC from your Scarletweb\\.io account and turn uploading off\\? Data already uploaded stays on your account\\./.test(${BODY})`, "the account unlink question");
        const syncsBeforeUnlink = uploads.calls.filter((c) => c.route === "/upload/sync").length;
        await click("Unlink this PC");
        await app.until(`${has("Link to my account")} && /Uploading is off/.test(${BODY})`, "the account is unlinked and uploading is turned off", 30000);
        await app.until(`/Uploading is off/.test(document.querySelector("#foot").textContent) && ${has("Connect Scarletweb.io", "#foot")}`, "the foot offers Connect Scarletweb.io again after unlinking");
        expectEqual("uploading in settings.json after account unlink", JSON.parse(read(settingsFile)).upload.enabled, false);
        expectEqual("the account unlink requests", uploads.calls.filter((c) => c.method === "DELETE" && c.route === "/installs/me/link").length, 1);
        expectEqual("no upload sync fired after account unlink", uploads.calls.filter((c) => c.route === "/upload/sync").length, syncsBeforeUnlink);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "a setting survives",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "settings", /Group characters by game account/);
      await app.evaluate(
        `[...document.querySelectorAll("#body .switch")].find((s) => s.textContent.includes("Group characters by game account")).click()`,
      );
      const file = path.join(ctx.site.app.home, "settings.json");
      let saved;
      for (let i = 0; i < 150; i++) {
        saved = JSON.parse(read(file));
        if (saved.group_by_account === true) break;
        await sleep(20);
      }
      expectEqual("group_by_account in settings.json", saved.group_by_account, true);
      await open(app, "characters", new RegExp(`^(?=.*game account E2EONE)(?=.*game account E2ETWO)(?=.*${SHOWN.testa})(?=.*${SHOWN.probe})`, "i"));
    },
  },
  {
    lane: "app",
    name: "the header shows a light blue Beta label after Scarlet while the update track is Beta, and the choice in Settings changes it at once",
    async run(ctx) {
      const app = running(ctx);
      const header = `(() => { const b = document.querySelector("#beta"); const t = document.querySelector("header .title"); return { text: b.textContent, color: getComputedStyle(b).color, after: b.previousElementSibling === t, title: document.title }; })()`;
      const choose = (name) => app.evaluate(`[...document.querySelectorAll("#body .seg button")].find((b) => b.textContent === "${name}").click()`);
      await open(app, "settings", /Updates from/, null, "settings/updates");
      await choose("Release");
      await app.until(`document.querySelector("#beta").hidden`, "the Beta label is hidden on the Release track");
      await choose("Beta");
      await app.until(`!document.querySelector("#beta").hidden`, "the Beta label shows once Beta is chosen");
      const beta = await app.evaluate(header);
      expectEqual("the label", [beta.text, beta.after, beta.title], ["Beta", true, "Scarlet"]);
      expectEqual("the label's colour", beta.color, "rgb(124, 196, 255)");
      expectEqual("track in settings.json", JSON.parse(read(path.join(ctx.site.app.home, "settings.json"))).track, "beta");
      const shot = process.env.SCARLET_BETA_SHOT;
      if (shot) {
        fs.mkdirSync(path.dirname(shot), { recursive: true });
        await app.screenshot(shot);
      }
      await choose("Release");
      await app.until(`document.querySelector("#beta").hidden`, "the Beta label goes again on Release");
    },
  },
  {
    lane: "app",
    name: "Ctrl+K opens the item spotlight, which lists what each character holds, opens the Items view on Enter and closes on Esc",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "characters", /Totals/);
      const key =(target, name, extra = "") =>
        app.evaluate(`${target}.dispatchEvent(new KeyboardEvent("keydown", { key: ${JSON.stringify(name)}, bubbles: true, cancelable: true${extra} }))`);
      const spot = `document.querySelector(".sp")`;
      const typeIn = (value) =>
        app.evaluate(`(() => { const i = document.querySelector(".sp input"); i.value = ${js(value)}; i.dispatchEvent(new Event("input", { bubbles: true })); })()`);
      const rows = () => text(app, ".sp li");
      await app.evaluate(`document.querySelector("#char").focus()`);
      expectEqual("the spotlight before Ctrl+K", await app.evaluate(`${spot} === null`), true);
      await key("window", "k", ", ctrlKey: true");
      await app.until(`${spot} !== null && document.activeElement === document.querySelector(".sp input")`, "Ctrl+K opens the spotlight with its box focused");
      expectEqual("the empty spotlight", await app.evaluate(`document.querySelector(".sp-note").textContent`), "Type an item name or ID.");

      await typeIn("linen");
      await app.until(`document.querySelectorAll(".sp li").length > 0`, "linen finds items");
      const found = await rows();
      const linen = found.find((r) => r.startsWith("Linen Cloth "));
      if (!linen) throw mismatch("a row for Linen Cloth", "Linen Cloth first", JSON.stringify(found));
      expectMatch("the Linen Cloth row", linen, /^Linen Cloth 28 .*Warband bank \(E2EONE\) 20.*Warband bank \(E2ETWO\) 5.*Testa Fixture · Bags 3/);
      expectNoMatch("a shared bank named for a character", linen, /(Testa Fixture|Probe Lane) · Warband/);
      expectEqual("the row marked as chosen", await app.evaluate(`document.querySelector(".sp li").getAttribute("aria-selected")`), "true");
      await app.screenshot(path.join(ctx.dir, "spotlight-linen.png"));

      await typeIn("zzzzzz");
      await app.until(`document.querySelectorAll(".sp li").length === 0 && document.querySelector(".sp-note").textContent === "No item matches."`, "a name nothing holds says so");
      await typeIn("linen");
      await app.until(`document.querySelectorAll(".sp li").length === ${found.length}`, "linen again lists the same items");

      const at = found.indexOf(linen);
      for (let i = 0; i < at; i++) await key(`document.querySelector(".sp input")`, "ArrowDown");
      await app.until(`document.querySelectorAll(".sp li")[${at}]?.getAttribute("aria-selected") === "true"`, "the arrow keys move to Linen Cloth");
      await key(`document.querySelector(".sp input")`, "Enter");
      await app.until(
        `location.hash === "#items" && ${spot} === null && document.querySelector("#body .it input")?.value === "Linen Cloth" && /Linen Cloth/.test(${BODY})`,
        "Enter opens the Items view searched for Linen Cloth",
      );
      await app.until(`/Warband bank \\(E2EONE\\)/.test(${BODY}) && /Warband bank \\(E2ETWO\\)/.test(${BODY})`, "the Items view names the same shared banks as the spotlight");

      await app.evaluate(`document.querySelector("#char").focus()`);
      await key("window", "k", ", ctrlKey: true");
      await app.until(`${spot} !== null`, "Ctrl+K opens the spotlight again");
      await key(`document.querySelector(".sp input")`, "Escape");
      await app.until(`${spot} === null && document.activeElement === document.querySelector("#char")`, "Esc closes the spotlight and returns focus");
      await open(app, "items", /Linen Cloth/);
    },
  },
  {
    lane: "app",
    name: "the item search hotkey is off in Settings and nothing is saved for it",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      await open(app, "settings", /Item search hotkey/);
      const row = JSON.parse(
        await app.evaluate(`(() => {
          const sw = [...document.querySelectorAll("#body .switch")].find((s) => s.textContent.includes("Item search hotkey"));
          return JSON.stringify({ on: sw.getAttribute("aria-checked"), key: document.querySelector("#body .hk-key").value });
        })()`),
      );
      expectEqual("the hotkey row", row, { on: "false", key: "Ctrl+Shift+Space" });
      expectEqual("the hotkey in settings.json", "spotlight_hotkey" in JSON.parse(read(path.join(ctx.site.app.home, "settings.json"))), false);
      expectEqual("the hotkey problem", await app.evaluate(`window.__TAURI_INTERNALS__.invoke("hotkey_error")`), null);
      await app.screenshot(path.join(ctx.dir, "settings-hotkey.png"));
    },
  },
  {
    lane: "app",
    name: "characters of unlisted game accounts keep their own warband banks",
    async run(ctx) {
      const app = running(ctx);
      const wow = ctx.site.app.wow;
      await selectCharacter(app, "");
      for (const c of CHARACTERS) fs.rmSync(savedVariablesPath(wow, c));
      try {
        await open(app, "settings", /WoW folders/);
        await open(
          app,
          "items",
          /Linen Cloth 3 looted Testa Fixture 3 Warband bank \(account unknown, Probe Lane\) 5 Warband bank \(account unknown, Testa Fixture\) 20 28 42s 1s ?50c each .* Guild bank 98g ?76s 7 items · 1 kind · Last read .* by Probe Lane/,
          /Warband bank \(E2E|Guild bank \(/,
        );
      } finally {
        writeWow(wow);
      }
    },
  },
  {
    lane: "app",
    name: "open folder is allowed and takes a folder key, not a path",
    async run(ctx) {
      const app = running(ctx);
      const answer = (args) =>
        app.evaluate(
          `window.__TAURI_INTERNALS__.invoke("open_folder", ${JSON.stringify(args)}).then(() => "opened", (e) => String(e))`,
        );
      expectEqual("open_folder with an unknown key", await answer({ which: "elsewhere" }), "Scarlet has no folder called elsewhere.");
      const raw = await answer({ path: ctx.site.app.home });
      if (!/missing required key which/.test(raw)) throw mismatch("open_folder with a raw path", "an answer that names the missing key", raw);
    },
  },
  {
    lane: "app",
    name: "run setup again walks the three steps",
    async run(ctx) {
      const app = running(ctx);
      const clickSetup = async (name) => {
        await app.until(
          `[...document.querySelectorAll("#setup button")].some((b) => b.textContent === ${js(name)})`,
          `the setup shows the ${name} button`,
        );
        await app.evaluate(`[...document.querySelectorAll("#setup button")].find((b) => b.textContent === ${js(name)}).click()`);
      };
      await open(app, "settings", /WoW folders/);
      await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Run setup again").click()`);
      await app.until(
        `document.querySelector("#setup")?.innerText.includes("Find WoW Forever") && document.querySelector("#shell").hidden === true`,
        "the setup shows step 1 and hides the shell",
      );
      await clickSetup("Continue");
      await app.until(`document.querySelector("#setup")?.innerText.includes("Install the Scarlet addon")`, "the setup shows step 2");
      await clickSetup("Skip");
      await app.until(`document.querySelector("#setup")?.innerText.includes("Link this app to scarletweb.io")`, "the setup shows step 3");
      await clickSetup("Not now");
      await app.until(`!document.querySelector("#setup") && document.querySelector("#shell").hidden === false`, "the setup closed and the shell is back");
      const file = path.join(ctx.site.app.home, "settings.json");
      let saved;
      for (let i = 0; i < 150; i++) {
        saved = JSON.parse(read(file));
        if (saved.setup_done === true) break;
        await sleep(20);
      }
      expectEqual("setup_done in settings.json", saved.setup_done, true);
      await sleep(300);
      expectEqual("requests the website address received", ctx.website.seen, []);
    },
  },
  {
    lane: "app",
    name: "the Storage page sizes what Scarlet keeps, clears thumbnails, and deletes only the game logs that have a full copy",
    slow: true,
    async run(ctx) {
      const s = ctx.site.storage;
      fs.mkdirSync(s.home, { recursive: true });
      writeCombat(s.wow);
      writeCombatLog(s.wow, "all");
      const logs = path.join(s.wow, "_forever_", "Logs");
      ageFile(path.join(logs, COMBAT_LOGS.advanced), 1);
      expectEqual("exporting the combat log fixture", exportSite(ctx, s).code, 0);
      writeCombatLog(s.wow, "plain");
      ageFile(path.join(logs, COMBAT_LOGS.plain), 1);
      const shots = path.join(s.out, "shots");
      fs.mkdirSync(shots, { recursive: true });
      fs.writeFileSync(path.join(shots, "a.jpg"), Buffer.alloc(2048, 1));
      fs.writeFileSync(path.join(shots, "b.jpg"), Buffer.alloc(1024, 2));
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const tree = (dir) => {
        const total = { bytes: 0, files: 0 };
        for (const entry of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
          const one = entry.isDirectory() ? tree(path.join(dir, entry.name)) : { bytes: fs.statSync(path.join(dir, entry.name)).size, files: 1 };
          total.bytes += one.bytes;
          total.files += one.files;
        }
        return total;
      };
      const size = (n) => {
        const units = ["bytes", "KB", "MB", "GB"];
        let v = n;
        let i = 0;
        while (v >= 1024 && i < units.length - 1) {
          v /= 1024;
          i++;
        }
        return i === 0 ? `${v} ${v === 1 ? "byte" : "bytes"}` : `${v.toFixed(1)} ${units[i]}`;
      };
      const files = (n) => `${n} ${n === 1 ? "file" : "files"}`;
      const copy = path.join(s.out, "combatlogs", `${COMBAT_LOGS.advanced}.zst`);
      const advanced = fs.statSync(path.join(logs, COMBAT_LOGS.advanced)).size;
      const plain = fs.statSync(path.join(logs, COMBAT_LOGS.plain)).size;
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await open(app, "storage", /Scarlet data folder .* Game folder/);
        const rows = () =>
          app.evaluate(`Object.fromEntries([...document.querySelectorAll("#body .st-item")].map((i) => [i.dataset.key, { size: i.querySelector(".st-size").textContent, files: i.querySelector(".st-files").textContent, clear: i.querySelector(".st-act button")?.textContent ?? null }]))`);
        const view = () => app.evaluate(`(async () => (await import("/bridge.js")).invoke("storage"))()`);
        const before = await rows();
        expectEqual("the thumbnails row", before.shots, { size: "3.0 KB", files: "2 files", clear: "Delete thumbnails" });
        const payloads = tree(path.join(s.out, COMBAT.name, "payloads"));
        expectEqual("the recordings row", [before.payloads.size, before.payloads.files, before.payloads.clear], [size(payloads.bytes), files(payloads.files), null]);
        expectEqual("the combat log copies row", [before.copies.size, before.copies.files, before.copies.clear], [size(fs.statSync(copy).size), "1 file", "Delete copies"]);
        expectEqual("the combat logs row", before.logs, { size: size(advanced + plain), files: "2 files", clear: "Delete copied logs" });
        expectMatch("the SavedVariables row", before.variables.files, /^[1-9]\d* files?$/);
        expectEqual("SavedVariables cannot be cleared", before.variables.clear, null);
        const wholeView = await view();
        expectEqual("the data folder total", wholeView.data_folder.bytes, tree(s.out).bytes);
        expectEqual("the game folder total", wholeView.game_folder.bytes, wholeView.rows.filter((r) => r.group === "game").reduce((n, r) => n + r.bytes, 0));
        const segments = await app.evaluate(`[...document.querySelectorAll("#body .st-seg")].map((x) => x.title)`);
        expectEqual("the thumbnails segment of the bar", segments.includes("Screenshot thumbnails: 3.0 KB"), true);
        await app.screenshot(path.join(ctx.dir, "storage.png"), { full: true });

        const clear = async (key, label, then) => {
          await app.evaluate(`document.querySelector('#body .st-item[data-key="${key}"] .st-act button').click()`);
          const asked = await app.until(`document.querySelector('#body .st-item[data-key="${key}"] .st-confirm')?.textContent ?? null`, `the confirm for ${key}`);
          expectMatch(`the confirm for ${key} names what is deleted and what it frees`, asked, new RegExp(`^Delete .*Frees ${then}`));
          await app.evaluate(`document.querySelector('#body .st-item[data-key="${key}"] .st-confirm .danger').click()`);
          await app.until(`(() => { const t = document.querySelector("#body .status")?.textContent ?? ""; return t !== "Deleting…" && t !== "" ? t : null; })()`, `${label} finishes`, 20000);
          expectMatch(`the status after ${label}`, await app.evaluate(`document.querySelector("#body .status").textContent`), /^Freed /);
        };
        await clear("shots", "clearing thumbnails", "3\\.0 KB");
        expectEqual("thumbnails left on disk", fs.readdirSync(shots), []);
        const afterShots = await rows();
        expectEqual("the thumbnails row after the clear", afterShots.shots, { size: "0 bytes", files: "0 files", clear: null });
        expectEqual("the status after the clear", await app.evaluate(`document.querySelector("#body .status").textContent`), "Freed 3.0 KB.");
        expectEqual("the recordings are kept", afterShots.payloads, before.payloads);

        await clear("logs", "clearing game logs", size(advanced).replace(".", "\\."));
        expectEqual("the copied log is deleted and the one without a copy stays", [fs.existsSync(path.join(logs, COMBAT_LOGS.advanced)), fs.existsSync(path.join(logs, COMBAT_LOGS.plain)), fs.existsSync(copy)], [false, true, true]);
        const afterLogs = await rows();
        expectEqual("the combat logs row after the clear", afterLogs.logs, { size: size(plain), files: "1 file", clear: null });
        expectEqual("the copies row after the clear", afterLogs.copies, before.copies);

        await app.evaluate(`location.hash = "data"`);
        await app.until(`document.querySelector("#body .st-folders") && location.hash.includes("storage")`, "the old data address lands on Storage");
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "an export from inside the app refreshes it",
    async run(ctx) {
      const app = running(ctx);
      await selectCharacter(app, "");
      const before = await footEvents(app);
      writeWow(ctx.site.app.wow, { later: true });
      await open(app, "storage", /Export now/);
      await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Export now").click()`);
      await app.until(`/^Exported in/.test(document.querySelector("#body .status")?.textContent ?? "")`, "the export reports success", 30000);
      await app.until(`(async () => (await import("/bridge.js")).invoke("app_state"))().then((s) => s.sessions === 4)`, "app_state reports 4 sessions after Export now", 5000);
      const events = await app.until(`(() => { const n = Number(document.querySelector("#foot .foot-meta b")?.title.replace(/,/g, "") || NaN); return n > ${before} ? n : 0; })()`, `the events in the foot rise above ${before}`, 5000);
      expectEqual("events the foot gained", events - before, LATER.lines.length);
      const data = path.join(ctx.site.app.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      const host = escapeRegExp(ctx.website.url.replace(/^https?:\/\//, ""));
      expectMatch("Digest.lua says uploading is off and no character has a page", read(path.join(data, "Digest.lua")), new RegExp(`^  web = \\{ upload = false, linked = false, host = "${host}", sync = 0 \\},$`, "m"));
      expectNoMatch("Digest.lua gives no character a web page while uploading is off", read(path.join(data, "Digest.lua")), /page = /);
    },
  },
  {
    lane: "app",
    name: "the Storage page writes events.csv and scarlet.txt only when the switch is on, and a delete removes the files and the switch file",
    slow: true,
    async run(ctx) {
      const s = ctx.site.textApp;
      fs.mkdirSync(s.home, { recursive: true });
      writeWow(s.wow);
      expectEqual("exporting with the switch off", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const marker = path.join(s.out, "text-exports");
      const names = CHARACTERS.map((c) => c.name);
      const present = () => names.flatMap((n) => ["scarlet.txt", "tables/events.csv"].filter((f) => fs.existsSync(path.join(s.out, n, f))).map((f) => `${n}/${f}`));
      const held = () => present().reduce((n, f) => n + fs.statSync(path.join(s.out, f)).size, 0);
      const size = (n) => {
        const units = ["bytes", "KB", "MB", "GB"];
        let v = n;
        let i = 0;
        while (v >= 1024 && i < units.length - 1) {
          v /= 1024;
          i++;
        }
        return i === 0 ? `${v} ${v === 1 ? "byte" : "bytes"}` : `${v.toFixed(1)} ${units[i]}`;
      };
      const switchOn = `(() => { const b = [...document.querySelectorAll("#body .switch")].find((x) => x.textContent === "Write events.csv and scarlet.txt"); return b ? b.getAttribute("aria-checked") === "true" : null; })()`;
      const flip = `[...document.querySelectorAll("#body .switch")].find((x) => x.textContent === "Write events.csv and scarlet.txt").click()`;
      const exportNow = async () => {
        await app.evaluate(`document.querySelector("#body .status").textContent = ""`);
        await app.evaluate(`[...document.querySelectorAll("#body button")].find((b) => b.textContent === "Export now").click()`);
        await app.until(`/^Exported in|no new/i.test(document.querySelector("#body .status")?.textContent ?? "")`, "the export reports success", 30000);
      };
      const choose = async (button, outcome) => {
        await app.evaluate(flip);
        const asked = await app.until(`document.querySelector("#body .st-confirm")?.textContent ?? null`, "the confirm for the text files");
        expectMatch("the confirm names both files and what they free", asked, /^Delete events\.csv and scarlet\.txt\? Frees \d/);
        expectEqual("the confirm's buttons", await app.evaluate(`[...document.querySelectorAll("#body .st-confirm button")].map((b) => b.textContent)`), ["Delete", "Keep"]);
        await app.evaluate(`[...document.querySelectorAll("#body .st-confirm button")].find((b) => b.textContent === ${JSON.stringify(button)}).click()`);
        await app.until(`document.querySelector("#body .st-confirm") === null && ${switchOn} === false`, `the switch turns off after ${button}`);
        expectEqual(`the switch file after ${button}`, fs.existsSync(marker), false);
        outcome();
      };
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await open(app, "storage", /Write events\.csv and scarlet\.txt/);
        expectEqual("the switch by default", await app.evaluate(switchOn), false);
        expectEqual("the files before the switch", present(), []);

        await app.evaluate(flip);
        await app.until(`${switchOn} === true`, "the switch turns on");
        expectEqual("the switch file once on", fs.existsSync(marker), true);
        writeWow(s.wow, { later: true });
        await exportNow();
        expectEqual("the files once on", present().sort(), [...names.map((n) => `${n}/tables/events.csv`), `${LATER.character}/scarlet.txt`].sort());

        const freed = held();
        await choose("Delete", () => {});
        const status = await app.until(`(() => { const t = document.querySelector("#body .status")?.textContent ?? ""; return /^Freed /.test(t) ? t : null; })()`, "the status after the delete");
        expectEqual("the status after the delete", status, `Freed ${size(freed)}.`);
        expectEqual("the files after Delete", present(), []);

        await app.evaluate(flip);
        await app.until(`${switchOn} === true`, "the switch turns on again");
        await exportNow();
        expectEqual("events.csv once on again", present().sort(), names.map((n) => `${n}/tables/events.csv`).sort());
        const kept = present().sort();
        await choose("Keep", () => {});
        expectEqual("the files after Keep", present().sort(), kept);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Storage page says the game's store started over and how many recordings could not be read",
    slow: true,
    async run(ctx) {
      const s = ctx.site.restart;
      fs.mkdirSync(s.home, { recursive: true });
      writeReset(s.wow, "before");
      expectEqual("exporting the first store", exportSite(ctx, s).code, 0);
      writeReset(s.wow, "after", { unreadable: true });
      expectEqual("exporting the store that started over", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "storage", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await open(app, "storage", /Export now/);
        const notes = await app.until(`(() => { const n = [...document.querySelectorAll("#body .store-notes .status")].map((x) => x.textContent); return n.length === 3 ? n : null; })()`, "the Storage page lists the store's notes");
        expectMatch("the note for the store", notes[0], new RegExp(`^${RESTARTED.source}$`));
        expectMatch("the note for the addon store", notes[1], new RegExp(`^${ADDONS_RESTARTED.source}$`));
        expectEqual("the note for the chunk that did not decode", notes[2], "1 recording in SavedVariables could not be read.");
        const failed = await app.evaluate(`[...document.querySelectorAll("#body .store-notes .status")].map((x) => x.className)`);
        expectEqual("which notes are errors", failed.map((c) => c.includes("err")), [false, false, true]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "the Storage page shows other addons' recent lines 25 to a page",
    slow: true,
    async run(ctx) {
      const s = ctx.site.pager;
      fs.mkdirSync(s.home, { recursive: true });
      writeReset(s.wow, "before", { moreAddonLines: 59 });
      expectEqual("exporting 60 addon lines", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "storage", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        await open(app, "storage", /Recent lines/);
        const panel = `[...document.querySelectorAll("#body .panel")].find((p) => p.querySelector("h3")?.textContent === "Recent lines")`;
        const seen = () => app.evaluate(`(() => { const p = ${panel}; const pager = p.querySelector(".recent-pager"); const [newer, older] = pager.querySelectorAll("button");
          return JSON.stringify({ rows: p.querySelectorAll("tbody tr").length, first: p.querySelector("tbody tr td:last-child")?.textContent, range: pager.querySelector("span").textContent, shown: getComputedStyle(pager).display !== "none", newer: !newer.disabled, older: !older.disabled }); })()`).then(JSON.parse);
        const click = (label) => app.evaluate(`[...${panel}.querySelectorAll(".recent-pager button")].find((b) => b.textContent === ${js(label)}).click()`);
        const first = await seen();
        expectEqual("the first page", { ...first, first: undefined }, { rows: 25, first: undefined, range: "1–25 of 60", shown: true, newer: false, older: true });
        await click("Older");
        const second = await seen();
        expectEqual("the second page", { ...second, first: undefined }, { rows: 25, first: undefined, range: "26–50 of 60", shown: true, newer: true, older: true });
        if (second.first === first.first) throw new Error(`the second page starts with the first page's line: ${second.first}`);
        await click("Older");
        expectEqual("the last page", { ...(await seen()), first: undefined }, { rows: 10, first: undefined, range: "51–60 of 60", shown: true, newer: true, older: false });
        await click("Newer");
        expectEqual("back one page", (await seen()).first, second.first);
        await app.evaluate(`(() => { const pick = ${panel}.querySelector("select"); pick.selectedIndex = 1; pick.dispatchEvent(new Event("change")); })()`);
        expectEqual("a filter starts again on the first page", await seen(), first);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "sessions recorded through two sources come out whole, once each and in time order",
    slow: true,
    async run(ctx) {
      const s = ctx.site.sources;
      const name = "Source-Fixture";
      const at = (minutes) => 1795100000000 + minutes * 60000;
      const early = [[0, "S"], [1, "K", "1"], [2, "K", "2"], [3, "ES"]];
      const cutFirst = [[60, "S"], [61, "K", "3"]];
      const cutRest = [[62, "K", "4"], [63, "ES"]];
      const late = [[120, "S"], [121, "K", "5"], [122, "ES"]];
      const line = ([minutes, code, ...fields]) => [at(minutes), code, ...fields].join("\t");
      const payload = (rows) => zlib.zstdCompressSync(Buffer.from([`scarlet\t1\t${name}`, ...rows.map(line), ""].join("\n")));
      const dir = path.join(s.out, name, "payloads");
      fs.mkdirSync(dir, { recursive: true });
      fs.mkdirSync(s.wow, { recursive: true });
      fs.mkdirSync(s.home, { recursive: true });
      fs.writeFileSync(path.join(dir, "1-1.scl"), payload([...late, ...cutFirst]));
      fs.writeFileSync(path.join(dir, "2-2.scl"), payload([...early, ...cutRest, ...late]));
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "sessions", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
      try {
        await booted(app);
        const rows = await app.evaluate(`(async () => (await import("/bridge.js")).invoke("sessions", { ch: null }))()`);
        expectEqual("session starts, in the store's order", rows.map((r) => r.start), [at(0), at(60), at(120)]);
        expectEqual("kills of each session", rows.map((r) => r.kills), [2, 2, 1]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
    },
  },
  {
    lane: "app",
    name: "a session's recap links to the website only when the website shows that same session",
    slow: true,
    async run(ctx) {
      const s = ctx.site.link;
      const first = JOINED.loads[0].start;
      const settingsFile = path.join(s.home, "settings.json");
      const credential = `Scarlet e2e link ${process.pid}`;
      fs.mkdirSync(s.home, { recursive: true });
      writeJoined(s.wow, "reloaded");
      expectEqual("exporting the joined loads", exportSite(ctx, s).code, 0);
      const uploads = await listenUploads();
      const settings = { wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } };
      fs.writeFileSync(settingsFile, JSON.stringify(settings));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      const press = (text) => app.evaluate(`[...document.querySelectorAll("#body .sc-seg button")].find((b) => b.textContent === ${js(text)}).click()`);
      const webButton = `[...document.querySelectorAll("#body .recap-actions button")].find((b) => b.textContent.startsWith("Open on the website"))`;
      const recapOpen = async (hash) => {
        await app.evaluate(`location.hash = ${JSON.stringify(hash)}`);
        await app.until(`document.querySelectorAll("#body .sc-sessions > *").length === 1`, "the list shows one session");
        await app.evaluate(`document.querySelector("#body .sc-sessions > *").click()`);
        await app.until(`/^#sessions\\/\\d+-\\d+$/.test(location.hash) && document.querySelector("#body .recap-actions select")`, "a card opens its session page");
        return app.evaluate(`(() => { const button = ${webButton}; return button ? button.dataset.href : null; })()`);
      };
      try {
        await booted(app);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(JOINED.name)} && c.last_sync > 0))()`, "the joined loads are uploaded", 30000);
        await app.evaluate(`window.dispatchEvent(new Event("scarlet:web"))`);

        const address = await recapOpen("sessions");
        expectEqual("the Open on the website address of the run", address, `${uploads.url}/c/${JOINED.name}/sessions/${first}`);
        expectMatch("the address ends in the first load's start", address ?? "", new RegExp(`/sessions/${first}$`));

        await app.evaluate(`location.hash = "sessions"`);
        await app.until(`document.querySelector("#body .sc-seg") && document.querySelectorAll("#body .sc-sessions > *").length === 1`, "the list is back");
        fs.writeFileSync(settingsFile, JSON.stringify({ ...JSON.parse(read(settingsFile)), session_marks: [{ from: (first + 1000) * 1000, to: (first + 2000) * 1000 }] }));
        await press("Manual");
        for (let i = 0; i < 150 && JSON.parse(read(settingsFile)).session_mode !== "manual"; i++) await sleep(20);
        expectEqual("session_mode in settings.json", JSON.parse(read(settingsFile)).session_mode, "manual");
        await app.until(`(() => { const cards = document.querySelectorAll("#body .sc-sessions > *"); return cards.length === 1 && !/2h/.test(cards[0].innerText); })()`, "Manual shows the marked stretch alone");
        expectEqual("the Open on the website address of a mark that cuts the run", await recapOpen("sessions"), null);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "nothing was reported",
    run(ctx) {
      expectEqual("exceptions, console errors and failed requests", running(ctx).problems, []);
    },
  },
  {
    lane: "app",
    name: "talents of a character first read with every point spent are drawn from the baseline, with no pick date",
    slow: true,
    async run(ctx) {
      const app = await fullApp(ctx);
      const [first, second] = fullBuild(ctx.now).sessions.map((s) => s.start * 1000 + 5000);
      await open(app, "character", /Points spent 9 \/ 9/, /No talent lines recorded|Select a character/, "character/talents");
      const body = await app.evaluate(BODY);
      expectMatch("the points head and the tabs", body, /Points spent 9 \/ 9 .* Unspent 0 .* Arms · 6 points .* Fury · 3 points/);
      expectMatch("the build's read", body, new RegExp(`Talents .* Read ${daysAgo(second)} days ago`));
      expectMatch("the timeline's one row", body, new RegExp(`Order points were taken Level 20 9 points already spent in 5 talents when Scarlet first read group 1 Read ${daysAgo(first)} days ago Every point was already spent when Scarlet first read this character`));
      expectNoMatch("respecs with none recorded", body, /Respecs/);
      expectNoMatch("a pick in the timeline", body, /Picked|Refunded|Switched choice|Changed while not tracked|point \d+ ·/);
      expectEqual("the ranks drawn", (await text(app, "#body .tf-tab .tf-slot .tf-rank")).sort(), ["1/1", "1/1", "2/2", "2/2", "3/3"]);
      expectEqual("every drawn talent is at its maximum", await app.evaluate(`[...document.querySelectorAll("#body .tf-tab .tf-slot")].map((s) => s.dataset.state)`), Array(5).fill("maxed"));
      const held = await app.evaluate(`(() => { const t = document.querySelector("#body .tp-pick.held time"); return { text: t.textContent, title: t.title, ago: Number(t.dataset.ago) }; })()`);
      expectEqual("the held row's read", held, { text: `Read ${daysAgo(first)} days ago`, title: exactStamp(first), ago: first });
      expectEqual("rows that carry a pick", await app.evaluate(`document.querySelectorAll("#body .tp-pick:not(.held)").length`), 0);
    },
  },
  {
    lane: "app",
    name: "Legacy of a character first read with every rank taken draws them from the baseline, with no rank history dated at the read",
    slow: true,
    async run(ctx) {
      const app = await fullApp(ctx);
      await open(app, "legacy", /Earned 30 \/ 30/, /No Legacy lines recorded|Select a character/);
      const body = await app.evaluate(BODY);
      expectMatch("the points head", body, /Earned 30 \/ 30 .* Spent 30 To spend 0/);
      expectMatch("the trees' points", body, /Professions · 12 points .* Adventure · 8 points .* Progression · 10 points/);
      expectEqual("talents drawn at their maximum", await app.evaluate(`document.querySelectorAll("#body .tf-slot[data-state=maxed]").length`), 9);
      const lines = await text(app, "#body .leg-hist li");
      expectEqual("history lines", lines.length, 9);
      for (const line of lines) expectMatch("a history line", line, /^Rank \d Already held when Scarlet first read this character$/);
      expectNoMatch("a dated rank change", body, /\d→\d/);
      expectEqual("dates on the rank history", await app.evaluate(`document.querySelectorAll("#body .leg-hist time").length`), 0);
    },
  },
  {
    lane: "app",
    name: "a skill missing from a later baseline whose category was listed shows as unlearned, with its last rank and when it was last held",
    slow: true,
    async run(ctx) {
      const app = await tradesApp(ctx);
      const held = trades(ctx.now).sessions[0].start * 1000 + 6000;
      await open(app, "character", /Unlearned/, /Select a character/);
      const groups = await skillGroups(app);
      expectEqual("professions drawn as held", groups.Professions.map((r) => r.split(" ")[0]).sort(), ["Herbalism", "Mining"]);
      expectEqual("weapons drawn as held", groups["Weapons and defense"].map((r) => r.split(" ")[0]), ["Swords"]);
      expectEqual("the unlearned group", groups.Unlearned, [`Alchemy 225 / 225 Last held ${daysAgo(held)} days ago`]);
      const row = await app.evaluate(`(() => { const t = document.querySelector("#body .sc-gone time"); return { title: t.title, ago: Number(t.dataset.ago), bars: document.querySelectorAll("#body .sc-gone .sg-t").length }; })()`);
      expectEqual("the last held moment", row, { title: exactStamp(held), ago: held, bars: 0 });
      const goals = await tradesSkills(app, `skills.map((s) => [s.name, s.unlearned && [s.unlearned.last_held_ms, s.unlearned.rank, s.unlearned.max]]).sort()`);
      expectEqual("the skills of the goals command", goals, [["Alchemy", [held, 225, 225]], ["Herbalism", null], ["Mining", null], ["Swords", null]]);
    },
  },
  {
    lane: "app",
    name: "a skill missing from a baseline that lacks its whole category stays learned, and unlearned professions leave the roster",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const skills = await tradesSkills(app, `skills.filter((s) => !s.unlearned).map((s) => s.name).sort()`);
      expectEqual("skills still learned after a baseline with only Swords", skills, ["Herbalism", "Mining", "Swords"]);
      const roster = JSON.parse(await app.evaluate(`(async () => JSON.stringify((await (await import("/bridge.js")).invoke("roster")).chars.find((c) => c.name === "Trades-Fixture").professions.map((p) => p.name).sort()))()`));
      expectEqual("the roster's professions", roster, ["Herbalism", "Mining"]);
    },
  },
  {
    lane: "app",
    name: "the only profession dropped, read as an expanded and empty Professions header, shows as unlearned once, and a collapsed Secondary Skills header whose skills are known changes nothing",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const character = dropped(ctx.now);
      await selectCharacter(app, character.name);
      const held = character.sessions[0].start * 1000 + 6000;
      await open(app, "character", /Unlearned/, /Select a character/);
      const groups = await skillGroups(app);
      expectEqual("the unlearned group", groups.Unlearned, [`Alchemy 225 / 225 Last held ${daysAgo(held)} days ago`]);
      expectEqual("skills still learned", Object.entries(groups).filter(([title]) => title !== "Unlearned").flatMap(([, rows]) => rows.map((r) => r.split(" ")[0])).sort(), ["Cooking", "Swords"]);
      const goals = await tradesSkills(app, `skills.map((s) => [s.name, s.unlearned && [s.unlearned.last_held_ms, s.unlearned.rank, s.unlearned.max]]).sort()`, character.name);
      expectEqual("the skills of the goals command", goals, [["Alchemy", [held, 225, 225]], ["Cooking", null], ["Swords", null]]);
    },
  },
  {
    lane: "app",
    name: "a profession whose header is collapsed in the later baseline stays learned",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const character = collapsed(ctx.now);
      const skills = await tradesSkills(app, `skills.filter((s) => !s.unlearned).map((s) => s.name).sort()`, character.name);
      expectEqual("skills still learned", skills, ["Alchemy", "Cooking", "Swords"]);
      await selectCharacter(app, character.name);
      await open(app, "character", /Alchemy/, /Select a character/);
      expectEqual("a group for unlearned skills", (await skillGroups(app)).Unlearned, undefined);
    },
  },
  {
    lane: "app",
    name: "older data from a client in another language still finds a skill's category by its id, and both ids of a profession are one skill",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const character = german(ctx.now);
      const goals = await tradesSkills(app, `skills.map((s) => [s.name, Boolean(s.unlearned)]).sort()`, character.name);
      expectEqual("how many skills the goals command reports and which of them are unlearned", goals.map(([, gone]) => gone).sort(), [false, false, true]);
      const roster = JSON.parse(await app.evaluate(`(async () => JSON.stringify((await (await import("/bridge.js")).invoke("roster")).chars.find((c) => c.name === ${js(character.name)}).professions.map((p) => p.name)))()`));
      expectEqual("the roster's professions leave out the unlearned one under either name", roster.filter((n) => n === "Alchemy" || n === "Alchimie"), []);
    },
  },
  {
    lane: "app",
    name: "a skill the client renamed between reads stays learned, shows once, and stays on the roster",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const character = relabeled(ctx.now);
      const goals = await tradesSkills(app, `skills.map((s) => [s.name, Boolean(s.unlearned)]).sort()`, character.name);
      expectEqual("the skills of the goals command", goals, [["Mining", false], ["Swords", false]]);
      await selectCharacter(app, character.name);
      await open(app, "character", /Mining/, /Select a character/);
      const groups = await skillGroups(app);
      expectEqual("a group for unlearned skills", groups.Unlearned, undefined);
      expectEqual("the professions drawn", groups.Professions.map((r) => r.split(" ")[0]), ["Mining"]);
      const roster = JSON.parse(await app.evaluate(`(async () => JSON.stringify((await (await import("/bridge.js")).invoke("roster")).chars.find((c) => c.name === ${js(character.name)}).professions.map((p) => p.name)))()`));
      expectEqual("the roster's professions", roster, ["Mining"]);
    },
  },
  {
    lane: "app",
    name: "a profession learned after an expanded and empty Professions header stays learned when the next read has the header collapsed",
    async run(ctx) {
      const app = await tradesApp(ctx);
      const skills = await tradesSkills(app, `skills.filter((s) => !s.unlearned).map((s) => s.name).sort()`, upgraded(ctx.now).name);
      expectEqual("skills still learned", skills, ["Mining", "Swords"]);
    },
  },
  {
    lane: "app",
    name: "every date reads month first with a 12-hour clock, and a shortened one keeps its exact value on hover",
    async run(ctx) {
      const app = running(ctx);
      await open(app, "characters", /Last session/);
      await selectCharacter(app, TESTA);
      let seen = 0;
      let axes = 0;
      for (const [key, hash, shows] of [["characters", "characters", /Last session/], ["storage", "storage", /Storage|Export now/], ["items", "items", /Warband and guild banks/], ["character", "character/talents", /Points spent|Order points were taken/], ["legacy", "legacy", /Earned/], ["sessions", "sessions", /Elwynn Forest/], ["log", "log", /Event types/], ["activity", "activity", /Records/], ["stats", "stats", /Experience over time/]]) {
        await open(app, key, shows, null, hash);
        expectNoMatch(`${hash}: a date in an old shape`, await app.evaluate(BODY), OLD_DATE_SHAPE);
        const stamps = await app.evaluate(`[...document.querySelectorAll("#body time[data-ago]")].map((t) => ({ ago: Number(t.dataset.ago), text: t.textContent, hover: t.title || t.dataset.tip || t.closest("[data-tip]")?.dataset.tip || "" }))`);
        for (const t of stamps) {
          expectMatch(`${hash}: a moment`, t.text, new RegExp(`^(?:[A-Za-z ]+ )?${MOMENT}$`));
          expectMatch(`${hash}: the exact value of ${t.text}`, t.hover, new RegExp(escapeRegExp(exactStamp(t.ago))));
        }
        const axis = await app.evaluate(`[...document.querySelectorAll("#body .chart-x span")].map((s) => s.textContent)`);
        for (const label of axis) expectMatch(`${hash}: an axis day`, label, /^(?:[A-Z][a-z]{2} \d{1,2}(?: \d{4})?|\d{1,2}:\d\d [AP]M)$/);
        axes += axis.length;
        seen += stamps.length;
      }
      if (axes < 2) throw mismatch("axis labels found across the pages", "at least 2", String(axes));
      if (seen < 8) throw mismatch("moments found across the pages", "at least 8", String(seen));
    },
  },
  {
    lane: "app",
    name: "the window closes cleanly",
    async run(ctx) {
      const app = running(ctx);
      const code = await app.close();
      ctx.app = null;
      if (code === 3) ctx.breach = true;
      if (code === null) throw new Error("the app was still running 10 s after the close button");
      expectEqual("exit code of the app", code, 0);
      expectEqual("entries of the app's default settings, profile, Documents and build folders, and the Run key", footprint(), ctx.footprint);
    },
  },
  {
    lane: "app",
    name: "session cards and the run page show what a haul sold for later",
    slow: true,
    async run(ctx) {
      const app = await salesApp(ctx);
      await open(app, "sessions", /sold later/);
      const cards = await app.evaluate(`[...document.querySelectorAll("#body .sc-sessions > *")].map((c) => c.innerText.replace(/\\s+/g, " "))`);
      expectEqual("session cards of the sales character", cards.length, 3);
      expectNoMatch("the newest card, whose sales were of older hauls", cards[0], /sold later/);
      expectMatch("the second card", cards[1], /11s sold later/);
      expectMatch("the oldest card", cards[2], /44s 80c sold later/);
      await app.screenshot(path.join(ctx.dir, "sold-later-list.png"));
      const { sessions } = JSON.parse(await app.evaluate(`(async () => JSON.stringify(await (await import("/bridge.js")).invoke("session_list", { ch: ${js(sales(ctx.now).name)} })))()`));
      const oldest = sessions[sessions.length - 1];
      await open(app, "sessions", /Earned 2s · spent 0c · sold later 44s 80c|2s in 2m .* sold later 44s 80c/, null, `sessions/${oldest.from}-${oldest.to}`);
      await app.screenshot(path.join(ctx.dir, "sold-later.png"));
    },
  },
  {
    lane: "app",
    name: "the Professions view totals gathering and crafting, ranks places by gold an hour and counts reagent cost and profit",
    slow: true,
    async run(ctx) {
      const app = await gathererApp(ctx);
      await openProfessions(app, "all");
      const tabs = (await text(app, "#body .pf-tabs a")).map((t) => t.replace(/\s+\d.*$/, ""));
      expectEqual("tabs", tabs, ["All professions", "Herbalism", "Mining", "Tailoring", "Fishing"]);
      const basisButtons = await app.evaluate(`[...document.querySelectorAll('#body .seg[aria-label="Prices"] button')].map((b) => [b.textContent, b.disabled, b.getAttribute("aria-pressed")].join())`);
      expectEqual("with no prices by day held, At the time is off and Current is chosen", basisButtons, ["At the time,true,false", "Current,false,true"]);
      expectEqual("with no prices by day held, no figure names another price", await app.evaluate(`document.querySelectorAll("#body .fd, #body .dl").length`), 0);
      const all = await professionsView(app, ctx, "all");
      expectEqual("gathered worth and crafting profit of all professions", [all.figs.worth, all.figs.cost, all.figs.profit, all.figs.total], [16270, 1560, 1560, 17830]);
      expectEqual("attempts and crafts", [all.figs.attempts, all.figs.crafts], [73, 8]);
      expectEqual("crafts with no recipe on record, the recipes read again with no reagents counted as not read", all.no_recipe, 2);
      expectEqual("the All tab total on the All tab", all.all_total, 17830);
      for (const tab of ["herb", "c197"]) expectEqual(`the All tab total on the ${tab} tab`, (await professionsView(app, ctx, tab)).all_total, 17830);
      const strip = (await text(app, "#body .pf-tabs a")).map((t) => t.replace(/\s+/g, ""));
      expectEqual("the tab strip shows the total on All professions and the figure of each tab", strip[0], `Allprofessions${coins(17830)}`);
      expectEqual("characters of the All tab", all.characters.map((c) => c.figure), [17830]);
      expectEqual("characters of a gathering tab", (await professionsView(app, ctx, "herb")).characters.map((c) => c.figure), [9700]);
      expectEqual("characters of a crafting tab", (await professionsView(app, ctx, "c197")).characters.map((c) => c.figure), [1560]);
      expectEqual("places on the All tab", all.places.length, 5);
      const rates = all.places.map((p) => p.rate);
      expectEqual("places ranked best to worst, a place under 5 minutes last", rates, [...rates].sort((a, b) => (b ?? -1) - (a ?? -1)));
      expectEqual("the place under 5 minutes shows no rate", all.places.filter((p) => p.rate == null).map((p) => [p.zone, p.x, p.y]), [["Elwynn Forest", 46.5, 31.5]]);
      const page = await app.evaluate(BODY);
      expectMatch("the chart of the All tab is titled by its total", page, /Total by (day|week)/);
      expectNoMatch("the chart of the All tab", page, /Worth by/);
      expectMatch("the figures and the note", page,/^(?=.*Total)(?=.*Gathered)(?=.*Crafting profit)(?=.*2 crafts have no recipe on record and are left out of profit)(?=.*Best zone)(?=.*Best item)(?=.*Best profession)/);
      expectEqual("one row a zone on the All tab, its spots and professions under its name", (await text(app, "#body .pf-place .pf-pl small")).map((t) => t.split(" · ")).map(([spots, names]) => `${spots} · ${names.split(", ").sort().join(", ")}`).sort(), ["2 spots · Herbalism, Mining", "3 spots · Fishing, Herbalism, Mining"]);
      const heads = await text(app, "#body .pf-table th");
      expectEqual("item columns, with no price change while no prices by day are held", heads, ["Item", "Quantity", "Each", "Worth", "Cost", "Profit"]);
      expectEqual("items on the All tab", (await text(app, "#body .pf-table tbody tr")).length, all.items.length);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "a gathering tab lists its places best to worst beside the zone and searches its items with how each is farmed",
    slow: true,
    async run(ctx) {
      const app = await gathererApp(ctx);
      const herb = await professionsView(app, ctx, "herb");
      expectEqual("herb places", herb.places.map((p) => [p.zone, p.x, p.y, p.attempts]), [["Westfall", 52.5, 44.5, 26], ["Elwynn Forest", 34.5, 62.5, 16]]);
      if (!(herb.places[0].rate > herb.places[1].rate)) throw mismatch("the better herb place first", "a higher rate first", JSON.stringify(herb.places.map((p) => p.rate)));
      expectEqual("herb worth", herb.figs.worth, 9700);
      expectEqual("herb skill gained", herb.figs.skill_ups, 1);
      const ore = await professionsView(app, ctx, "ore");
      expectEqual("ore places, the one under 5 minutes without a rate and last", ore.places.map((p) => [p.zone, p.rate == null]), [["Westfall", false], ["Elwynn Forest", true]]);
      await openProfessions(app, "herb");
      expectMatch("the chart of a gathering tab", await app.evaluate(BODY), /Worth by (day|week)/);
      expectEqual("place rows", (await text(app, "#body .pf-place")).length, 2);
      const key = (selector, k, index = 0) => app.evaluate(`(() => { const n = document.querySelectorAll(${js(selector)})[${index}]; n.focus(); const e = new KeyboardEvent("keydown", { key: ${js(k)}, bubbles: true, cancelable: true }); n.dispatchEvent(e); return e.defaultPrevented; })()`);
      const opened = `document.querySelector("#body .pf-detail .pf-detail-name")?.textContent`;
      await app.until(`document.querySelector("#body .pf-table tbody tr").classList.contains("pf-on") && ${opened}`, "the first item open when the tab opens");
      const first = await app.evaluate(opened);
      expectEqual("Space on an item row opens it and stops the page scrolling", await key("#body .pf-table tbody tr", " ", 1), true);
      await app.until(`document.querySelectorAll("#body .pf-table tbody tr")[1].classList.contains("pf-on") && ${opened} && ${opened} !== ${JSON.stringify(first)}`, "the second item row opened with Space");
      expectEqual("Enter on the first item row opens that item", await key("#body .pf-table tbody tr", "Enter", 0), true);
      await app.until(`document.querySelector("#body .pf-table tbody tr").classList.contains("pf-on") && ${opened} === ${JSON.stringify(first)}`, "the first item row opened with Enter");
      await app.evaluate(`document.querySelectorAll("#body .pf-place")[1].focus()`);
      expectEqual("place rows are buttons, which Space and Enter press", await app.evaluate(`document.querySelectorAll("#body .pf-place")[1].tagName`), "BUTTON");
      await app.until(`document.querySelector("#body .pf-map canvas.pf-heat")`, "the zone's sheet drawn with its heat");
      const heat = await app.evaluate(`(() => { const c = document.querySelector("#body .pf-map canvas.pf-heat"); const d = c.getContext("2d").getImageData(0, 0, c.width, c.height).data; let n = 0; for (let i = 3; i < d.length; i += 4) if (d[i] > 0) n++; return n; })()`);
      if (!(heat > 100)) throw mismatch("pixels of heat on the zone's sheet", "more than 100", String(heat));
      expectEqual("no numbered pins on the zone's sheet", await app.evaluate(`document.querySelectorAll("#body .pf-map button").length`), 0);
      expectMatch("the heat's key", await app.evaluate(`document.querySelector("#body .pf-heat-key").innerText.replace(/\\s+/g, " ")`), /^Less ?More ?Gold gathered$/);
      await app.screenshot(path.join(ctx.dir, "professions-heat.png"));
      const search = `(() => { const q = document.querySelector("#body .pf-items input"); q.value = "bloom"; q.dispatchEvent(new Event("input")); })()`;
      await app.evaluate(search);
      await app.until(`document.querySelectorAll("#body .pf-table tbody tr").length === 1`, "the search narrows to one item");
      await app.evaluate(`document.querySelector("#body .pf-table tbody tr").click()`);
      await app.until(`/Where you get it, best to worst/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "the item's detail names where it is farmed");
      const detail = await app.evaluate(`document.querySelector("#body .pf-detail").innerText.replace(/\\s+/g, " ")`);
      expectMatch("the detail", detail, /^Fixture Bloom .*Quantity 26 .*Where you get it, best to worst 1\s*Westfall 52\.5, 44\.5 .*an hour/);
      expectNoMatch("a valued item's rates are gold an hour, not items", detail, /items an hour/);
      const bloom = await professionItem(app, ctx, "herb", 2450, false);
      expectEqual("the bloom's value each", bloom.each, 250);
      const rate = Math.round(bloom.best_rate * bloom.each);
      expectMatch("the best rate tile in gold an hour", detail, new RegExp(`Best rate ${coins(rate).replace(/([gsc])(?=\\d)/g, "$1 ?")} ?an hour`));
      expectEqual("each place's rate in the list is its items an hour times the value", bloom.places.map((w) => Math.round(w.per_hour * bloom.each)).sort((a, b) => b - a), bloom.places.map((w) => Math.round(w.per_hour * bloom.each)));
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "a crafting tab shows worth, reagent cost and profit, and an item's reagents with their cost",
    slow: true,
    async run(ctx) {
      const app = await gathererApp(ctx);
      const view = await professionsView(app, ctx, "c197");
      expectEqual("crafts, recipes and skill gained", [view.figs.crafts, view.figs.recipes, view.figs.skill_ups], [8, 2, 1]);
      expectEqual("reagent cost and profit", [view.figs.cost, view.figs.profit], [1560, 1560]);
      expectEqual("crafts with no recipe on record", view.no_recipe, 2);
      await openProfessions(app, "c197");
      expectEqual("item columns", await text(app, "#body .pf-table th"), ["Item", "Quantity", "Each", "Worth", "Cost", "Profit"]);
      const rows = await text(app, "#body .pf-table tbody tr");
      expectMatch("the bolt first, by profit", rows[0], /^Fixture Bolt 6 /);
      await app.evaluate(`document.querySelector("#body .pf-table tbody tr").click()`);
      await app.until(`/Reagents used/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "the bolt's reagents listed");
      const detail = await app.evaluate(`document.querySelector("#body .pf-detail").innerText.replace(/\\s+/g, " ")`);
      expectMatch("the reagents of all six bolts, their cost adding up to the Cost tile", detail, /Reagents used Reagent Count Each Cost Fixture Linen 12 1s ?30c 15s ?60c/);
      expectMatch("one figure each while no prices by day are held", detail, /Quantity 6 Worth 31s ?20c Cost 15s ?60c Profit 15s ?60c/);
      const bolt = await professionItem(app, ctx, "c197", 2996, true);
      expectEqual("reagent costs of the bolt add up to the row's cost", [bolt.reagents.reduce((n, r) => n + r.cost, 0), bolt.row.cost], [1560, 1560]);
      expectEqual("the mantle, whose recipe was only read with no reagents, has none", (await professionItem(app, ctx, "c197", 3000, true)).reagents, []);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the Professions totals, places and chart count the same attempts in 7 days, 30 days and all time, an item by its attempt",
    slow: true,
    async run(ctx) {
      const app = await straddleApp(ctx);
      const ch = straddler(ctx.now).name;
      const dayLabel = (back) => {
        const d = new Date(ctx.now);
        const from = new Date(d.getFullYear(), d.getMonth(), d.getDate() - back);
        return `${from.getFullYear()}-${String(from.getMonth() + 1).padStart(2, "0")}-${String(from.getDate()).padStart(2, "0")}`;
      };
      const straddlerHerbDays = [...Array(14).fill(dayLabel(30)), ...Array(14).fill(dayLabel(29)), ...Array(15).fill(dayLabel(7)), ...Array(27).fill(dayLabel(6))];
      for (const [period, days] of [["all", null], ["30", 30], ["7", 7]]) {
        const view = await professionsView(app, ctx, "herb", period, ch);
        const appToday = days ? view.days.list.at(-1).day : dayLabel(0);
        const fromDay = days ? dayShift(appToday, days - 1) : null;
        const attempts = straddlerHerbDays.filter((d) => !days || (d >= fromDay && d <= appToday)).length;
        expectEqual(`attempts in ${period}`, view.figs.attempts, attempts);
        expectEqual(`worth in ${period}, a herb each at 1s`, view.figs.worth, attempts * 100);
        expectEqual(`attempts of the places in ${period}`, view.places.reduce((n, p) => n + p.attempts, 0), attempts);
        expectEqual(`herbs of the place in ${period}, one an attempt`, view.places.reduce((n, p) => n + p.top.reduce((m, t) => m + t.qty, 0), 0), attempts);
        expectEqual(`herbs of the item list in ${period}`, view.items.reduce((n, r) => n + r.qty, 0), attempts);
        if (days) {
          expectEqual(`days of the chart in ${period}`, [view.days.list.length, view.days.list[0].day, [dayLabel(0), dayLabel(-1)].includes(appToday)], [days, fromDay, true]);
          expectEqual(`the chart adds up to the total in ${period}`, view.days.list.reduce((n, d) => n + d.value, 0), view.figs.total);
        }
      }
      await open(app, "professions", /All professions/, null, "professions/herb");
      await app.evaluate(`(async () => {
        const press = (label) => [...document.querySelectorAll("#body .seg button")].find((b) => b.textContent === label).click();
        press("7 days");
        press("30 days");
        press("All time");
      })()`);
      await app.until(`document.querySelector('#body .seg button[aria-pressed="true"]')?.textContent === "All time"`, "the last period pressed");
      await new Promise((done) => setTimeout(done, 800));
      expectMatch("the page shows the last period chosen after three quick presses", await app.evaluate(BODY), /Items gathered 70 70 attempts/);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "Treasury charts the three bands of each day from the balances, bank lists and warband bank",
    slow: true,
    async run(ctx) {
      const app = await ledgerApp(ctx);
      const worth = await treasury(app, "treasury_worth", { ch: COIN_NAME });
      const at = (back) => worth.days.find((d) => d.day === ledgerDay(ctx, back));
      const today = worth.days.at(-1).day;
      const shift = (Date.parse(today) - Date.parse(utcDay(ctx.now))) / DAY_MS;
      expectEqual("days charted, from the opening balance to today", [worth.days.length, worth.days[0].day, [0, 1].includes(shift)], [COIN_DAYS.opening + 1 + shift, ledgerDay(ctx, COIN_DAYS.opening), true]);
      expectEqual("the opening day", at(COIN_DAYS.opening), { day: ledgerDay(ctx, COIN_DAYS.opening), liquid: 50000, items: 15000, warband: 22000 });
      expectEqual("a day between the opening and the quest, nothing changed", [at(30).liquid, at(30).items, at(30).warband], [50000, 15000, 22000]);
      expectEqual("the quest day", at(COIN_DAYS.quest), { day: ledgerDay(ctx, COIN_DAYS.quest), liquid: 65000, items: 15000, warband: 22000 });
      expectEqual("the day the bank and warband bank were read again", at(COIN_DAYS.reread), { day: ledgerDay(ctx, COIN_DAYS.reread), liquid: 65000, items: 17000, warband: 23000 });
      expectEqual("the economy day", at(COIN_DAYS.economy), { day: ledgerDay(ctx, COIN_DAYS.economy), liquid: 99550, items: 19000, warband: 23000 });
      expectEqual("today equals the last day of the economy", [worth.days.at(-1).liquid, worth.days.at(-1).items, worth.days.at(-1).warband], [99550, 19000, 23000]);
      expectEqual("the basis, item kinds held and unpriced", [worth.basis, worth.recorded_from, worth.stacks, worth.unpriced], ["today", null, 2, 0]);
      expectEqual("every character together is the same economy", await treasury(app, "treasury_worth", { ch: null }), worth);
      await open(app, "treasury", /Net worth over time/, null, "treasury");
      const page = await app.evaluate(BODY);
      expectMatch("the four tiles", page, new RegExp(`Net worth 14g15s all characters, \\d{4}-\\d\\d-\\d\\d Carried gold 9g95s ${COIN_DAYS.opening + 1 + shift} days charted Items carried 1g90s 2 kinds held Warband bank 2g30s Gold and items`));
      expectMatch("the basis said literally, with the item kinds priced", page, /Items valued at today's price on every day\. 2 of 2 item kinds priced\./);
      expectEqual("a band each of the three, stacked", await app.evaluate(`[...document.querySelectorAll("#body .tr-band")].map((b) => b.dataset.band)`), ["liquid", "items", "warband"]);
      expectEqual("a hover column for each day", await app.evaluate(`document.querySelectorAll("#body .tr-hit").length`), COIN_DAYS.opening + 1 + shift);
      expectMatch("the tooltip of the last day", await app.evaluate(`[...document.querySelectorAll("#body .tr-hit")].at(-1).dataset.tip`), new RegExp(`^${today}\\|Carried gold 9g 95s · Items carried 1g 90s · Warband bank 2g 30s · Total 14g 15s$`));
      expectNoMatch("the page", page, NOT_A_NUMBER);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "Treasury maps each money line to a category over 7 days, 30 days and all time",
    slow: true,
    async run(ctx) {
      const app = await ledgerApp(ctx);
      const flowOf = async (days) => {
        const f = await treasury(app, "treasury_flow", { ch: COIN_NAME, days });
        const row = (r) => [r.category, r.copper, r.lines];
        return { income: f.income.map(row), spending: f.spending.map(row), moved: [f.moved_in.map(row), f.moved_out.map(row)], totals: [f.income_total, f.spending_total, f.net, f.lines] };
      };
      const spending = [["Repairs", 1200, 1], ["Auction deposits and cuts", 1000, 2], ["Trades", 1000, 1], ["Flights", 900, 1]];
      const moved = [[["Alt transfers", 6000, 1]], [["Warband bank", 1000, 1]]];
      const week = { income: [["Auction sales", 20000, 1], ["Quests", 8000, 1], ["Mail money", 2500, 1], ["Vendor sales", 2100, 1], ["Other", 700, 1], ["Loot", 350, 1]], spending, moved, totals: [33650, 4100, 29550, 12] };
      const month = { income: [["Quests", 23000, 2], ["Auction sales", 20000, 1], ["Mail money", 2500, 1], ["Vendor sales", 2100, 1], ["Other", 700, 1], ["Loot", 350, 1]], spending, moved, totals: [48650, 4100, 44550, 13] };
      expectEqual("7 days: the quest of 20 days ago is out", await flowOf(7), week);
      expectEqual("30 days", await flowOf(30), month);
      expectEqual("all time, the same lines", await flowOf(null), month);
      expectEqual("net earned minus spent, plus what moved between own gold, is exactly what the balance moved", month.totals[2] + 6000 - 1000, 99550 - 50000);
      await open(app, "treasury", /Gold in and out, last 30 days/, null, "treasury/flow");
      const rows = (title) => panelRows(app, title, "");
      expectEqual("the Gold in table over 30 days", await rows("Gold in"), [
        ["Quests", "2g30s", "47%", "2lines"],
        ["Auctionsales", "2g", "41%", "1line"],
        ["Mailmoney", "25s", "5%", "1line"],
        ["Vendorsales", "21s", "4%", "1line"],
        ["Other", "7s", "1%", "1line"],
        ["Loot", "3s50c", "1%", "1line"],
        ["Total", "4g86s", "", ""],
      ]);
      expectEqual("gold moved between own gold is listed apart, not earned or spent", [await rows("Moved in, not counted in Net"), await rows("Moved out, not counted in Net")], [
        [["Alttransfers", "60s", "100%", "1line"], ["Total", "60s", "", ""]],
        [["Warbandbank", "10s", "100%", "1line"], ["Total", "10s", "", ""]],
      ]);
      expectEqual("the Gold out table over 30 days", await rows("Gold out"), [
        ["Repairs", "12s", "29%", "1line"],
        ["Auctiondepositsandcuts", "10s", "24%", "2lines"],
        ["Trades", "10s", "24%", "1line"],
        ["Flights", "9s", "22%", "1line"],
        ["Total", "41s", "", ""],
      ]);
      expectEqual("a node for each category, the net between them", await app.evaluate(`["in", "out", "net"].map((k) => document.querySelectorAll("#body .tr-node." + k).length)`), [6, 4, 1]);
      expectEqual("a band from each category to the net", await app.evaluate(`document.querySelectorAll("#body path.tr-flow").length`), 10);
      expectMatch("the tiles", await app.evaluate(BODY), /Gold in 4g86s 6 categories Gold out 41s 4 categories Net \+4g45s 13 money lines, last 30 days/);
      await app.evaluate(`[...document.querySelectorAll("#body .seg button")].find((b) => b.textContent === "7 days").click()`);
      await app.until(`/Gold in and out, last 7 days/.test(document.querySelector("#body").innerText) && document.querySelector("#body .tr-table td")?.textContent === "Auction sales"`, "the week's rows");
      expectMatch("the tiles over 7 days", await app.evaluate(BODY), /Gold in 3g36s 6 categories Gold out 41s 4 categories Net \+2g95s 12 money lines, last 7 days/);
      expectEqual("the week's quest row", (await rows("Gold in")).find((r) => r[0] === "Quests"), ["Quests", "80s", "24%", "1line"]);
      expectNoMatch("the page", await app.evaluate(BODY), NOT_A_NUMBER);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "Treasury lists the craft the materials on hand allow, the surge it cannot measure and the stack that did not move",
    slow: true,
    async run(ctx) {
      const app = await ledgerApp(ctx);
      const banks = await treasury(app, "treasury_banks", { ch: COIN_NAME });
      expectEqual("crafts", banks.crafts, [
        {
          spell: COIN.spell,
          recipe: "Smelt Ledger Bar",
          item: COIN.bar,
          makes: "Ledger Bar",
          known_by: [COIN_NAME],
          crafts_possible: 6,
          margin_each: 3000,
          total: 18000,
          reagents: [{ item: COIN.ore, name: "Ledger Ore", count: 2, held: 12 }],
        },
      ]);
      const opened = Date.parse(`${utcDay(ctx.now)}T12:00:00Z`) - COIN_DAYS.opening * DAY_MS + 11_000;
      expectEqual("dead stock, the relics of the bank and no ore, which was added to", banks.dead, [{ item: COIN.relic, name: "Ledger Relic", held: 4, place: "Bank", owner: COIN_NAME, since: opened, value: 10000 }]);
      expectEqual("surges, held days and kinds", [banks.surges, banks.held_days, banks.stacks], [[], false, 2]);
      await open(app, "treasury", /Crafts from materials on hand/, null, "treasury/banks");
      const rows = (title) => panelRows(app, title, " ");
      expectEqual("the craft row", await rows("Crafts from materials on hand, 1 recipe"),[["Ledger BarSmelt Ledger Bar", "Coin Ledger", "6", "30s", "1g80s", "12/2 Ledger Ore"]]);
      expectEqual("the dead stock row", await rows("Dead stock in banks, 1 stack"), [["Ledger Relic", "4", "BankCoin Ledger", utcDay(opened), "1g"]]);
      const page = await app.evaluate(BODY);
      expectMatch("the surge panel says why it is empty", page, /Price surges on held items No prices by day recorded yet, so surges cannot be measured\./);
      expectMatch("the titles carry their sample sizes", page, /Crafts from materials on hand, 1 recipe .* Dead stock in banks, 1 stack/);
      expectNoMatch("the page", page, NOT_A_NUMBER);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "Treasury shows an empty state, and no NaN or undefined, for a character with no money lines",
    slow: true,
    async run(ctx) {
      const app = await ledgerApp(ctx);
      const idle = idler(ctx.now).name;
      expectEqual("worth of the idle character", await treasury(app, "treasury_worth", { ch: idle }), { days: [], basis: "today", recorded_from: null, stacks: 0, unpriced: 0 });
      const flow = await treasury(app, "treasury_flow", { ch: idle, days: null });
      expectEqual("flow of the idle character", [flow.income, flow.spending, flow.income_total, flow.spending_total, flow.net, flow.lines], [[], [], 0, 0, 0, 0]);
      expectEqual("banks of the idle character", await treasury(app, "treasury_banks", { ch: idle }), { crafts: [], surges: [], dead: [], held_days: false, stacks: 0 });
      await selectCharacter(app, idle);
      for (const [hash, shows] of [["treasury", /No money lines recorded yet\./], ["treasury/flow", /No money moved in the last \d+ days\./], ["treasury/banks", /No bags or banks recorded yet\./]]) {
        await open(app, "treasury", shows, null, hash);
        expectNoMatch(`${hash} of the idle character`, await app.evaluate(BODY), NOT_A_NUMBER);
      }
      await selectCharacter(app, "");
      for (const hash of ["treasury", "treasury/flow", "treasury/banks"]) {
        await open(app, "treasury", /\d/, null, hash);
        expectNoMatch(`${hash} of every character`, await app.evaluate(BODY), NOT_A_NUMBER);
      }
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "an item with no value shows its rate in items an hour",
    slow: true,
    async run(ctx) {
      const app = await straddleApp(ctx);
      await open(app, "professions", /All professions/, null, "professions/ore");
      await allTime(app);
      await app.evaluate(`document.querySelector("#body .pf-table tbody tr").click()`);
      await app.until(`/Fixture Ore/.test(document.querySelector("#body .pf-detail")?.innerText ?? "") && /Where you get it/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "the ore's detail");
      const detail = await app.evaluate(`document.querySelector("#body .pf-detail").innerText.replace(/\\s+/g, " ")`);
      expectMatch("the best rate and the place's rate in items an hour", detail, /Best rate \d+ items an hour .*Where you get it, best to worst 1\s*Westfall \d+\.\d, \d+\.\d \d+ items an hour/);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the Professions view draws at 1280 and 960 pixels wide",
    slow: true,
    async run(ctx) {
      const app = await gathererApp(ctx);
      const shoot = (name, width, height) => app.screenshot(path.join(ctx.dir, `professions-${name}-${width}.png`), { clip: { x: 0, y: 0, width, height } });
      const scrollTo = (selector) => app.evaluate(`document.querySelector(${JSON.stringify(selector)})?.scrollIntoView({ block: "start" })`);
      for (const [width, height] of [[1280, 840], [960, 620]]) {
        await app.viewport(width, height);
        for (const [label, tab] of [["all", "all"], ["herb", "herb"], ["crafting", "c197"]]) {
          await openProfessions(app, tab);
          if (tab !== "c197") await app.until(`document.querySelector("#body .pf-map canvas.pf-heat")`, "the heat drawn");
          const wide = await app.evaluate(`document.documentElement.scrollWidth > document.documentElement.clientWidth`);
          expectEqual(`${label} at ${width}: no sideways scroll`, wide, false);
          await shoot(label, width, height);
          await scrollTo("#body .pf-split, #body .pf-ranked");
          await shoot(`${label}-lists`, width, height);
        }
        await openProfessions(app, "herb");
        await app.evaluate(`document.querySelectorAll("#body .pf-table tbody tr")[1].click()`);
        await app.until(`/Where you get it/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "an item's detail");
        await scrollTo("#body .pf-detail");
        await shoot("item", width, height);
        const gaps = await app.evaluate(`[...document.querySelectorAll("#body .pf-detail .pf-h4")].map((h) => {
          const box = h.getBoundingClientRect();
          const below = h.nextElementSibling?.getBoundingClientRect();
          const above = h.parentElement.previousElementSibling?.getBoundingClientRect();
          return { name: h.textContent, below: below ? Math.round(below.top - box.bottom) : null, above: above ? Math.round(box.top - above.bottom) : null };
        })`);
        if (gaps.length < 2) throw mismatch(`section headings of an item's detail at ${width}`, "at least 2", JSON.stringify(gaps));
        for (const g of gaps) if (g.below == null || g.below < 6 || g.above == null || g.above < 12) throw mismatch(`space around "${g.name}" at ${width}`, "at least 6 below and 12 above", JSON.stringify(g));
      }
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the Professions view reads market values from the website over a request signed on the path alone, credits them and draws an item's 30 day price",
    slow: true,
    async run(ctx) {
      const s = ctx.site.prices;
      const credential = `Scarlet e2e prices ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writeGatherer(s.wow, ctx.now);
      expectEqual("exporting the gatherer fixture", exportSite(ctx, s).code, 0);
      const market = new Map([
        [2447, { copper: 120, from: "market" }],
        [2450, { copper: 300, from: "market" }],
        [2771, { copper: 500, from: "market" }],
        [6358, { copper: 70, from: "vendor" }],
        [2589, { copper: 150, from: "market" }],
        [2996, { copper: 600, from: "market" }],
      ]);
      const uploads = await listenUploads({ market, scannedAt: new Date(ctx.now - 2 * 3_600_000).toISOString() });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      const invoke = (command, args = {}) => app.evaluate(`(async () => JSON.stringify(await (await import("/bridge.js")).invoke(${js(command)}, ${js(args)})))()`).then(JSON.parse);
      try {
        await booted(app);
        await selectCharacter(app, gatherer(ctx.now).name);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(gatherer(ctx.now).name)} && c.last_sync > 0))()`, "the gatherer is uploaded and the install registered", 30000);
        await open(app, "professions", /All professions/, null, "professions");
        await allTime(app);
        await app.until(`/Auction prices from Fixture Ledger/.test(document.querySelector("#body .pf-prices")?.innerText ?? "")`, "the credit line", 15000);
        const line = await app.evaluate(`document.querySelector("#body .pf-prices").innerText.replace(/\\s+/g, " ")`);
        expectMatch("the credit line", line, /^Auction prices from Fixture Ledger, scans to 2 hours ago\. Worth is the market price, or the vendor price when that is higher\./);
        expectEqual("every item-values request was signed over the path alone", uploads.priceCalls.filter((c) => !c.signed), []);
        const first = uploads.priceCalls.find((c) => c.route === "/installs/me/item-values");
        if (!first || !/^\?ids=\d+(,\d+)*$/.test(first.query)) throw mismatch("the id list of the first price request", "?ids=...", JSON.stringify(first));
        expectEqual("ids in each price request", uploads.priceCalls.filter((c) => c.route === "/installs/me/item-values").every((c) => c.query.slice(5).split(",").length <= 500), true);
        const values = await invoke("item_values_get", { ids: [2450, 6358, 2770] });
        expectEqual("market, website vendor and own vendor values", [values[2450], values[6358], values[2770]].map((v) => [v.copper, v.source]), [[300, "market"], [70, "site_vendor"], [150, "own_vendor"]]);
        const all = await professionsView(app, ctx, "all");
        expectEqual("figures at website prices differ from the offline ones", [all.figs.worth, all.figs.cost, all.figs.profit, all.figs.total], [19530, 1800, 1800, 21330]);
        await app.viewport(1280, 840);
        await app.screenshot(path.join(ctx.dir, "professions-website-prices-1280.png"), { clip: { x: 0, y: 0, width: 1280, height: 840 } });
        await openProfessions(app, "herb");
        await app.evaluate(`document.querySelectorAll("#body .pf-table tbody tr")[0].click()`);
        await app.until(`/Market price, last 30 days/.test(document.querySelector("#body .pf-detail")?.innerText ?? "") && document.querySelector("#body .pf-detail svg")`, "the item's 30 day price chart", 15000);
        await app.evaluate(`document.querySelector("#body .pf-detail").scrollIntoView({ block: "start" })`);
        await app.screenshot(path.join(ctx.dir, "professions-item-website-1280.png"), { clip: { x: 0, y: 0, width: 1280, height: 840 } });

        const askedDays = () => uploads.priceCalls.filter((c) => c.route === "/installs/me/item-values/days").map((c) => ({ ...c, ids: new URLSearchParams(c.query).get("ids").split(","), from: new URLSearchParams(c.query).get("from") }));
        const earliest = gatherer(ctx.now).sessions[0].start;
        const wantFrom = [11, 12, 13].map((n) => utcDay((earliest + n) * 1000));
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("prices_refresh"))()`);
        const dayCalls = askedDays();
        if (dayCalls.length < 2) throw mismatch("day value requests after two refreshes", "at least 2", String(dayCalls.length));
        expectEqual("every day value request was signed over the path alone", dayCalls.filter((c) => !c.signed), []);
        expectEqual("ids in each day value request", dayCalls.every((c) => c.ids.length > 0 && c.ids.length <= 200), true);
        if (!wantFrom.includes(dayCalls[0].from)) throw mismatch("the first day value request asks from the UTC day of the earliest attempt", wantFrom.join(" or "), dayCalls[0].from);
        expectEqual("every later day value request asks from the newest day held, yesterday", [...new Set(dayCalls.slice(1).map((c) => c.from))], [utcDay(Date.now() - DAY_MS)]);
        const held = JSON.parse(fs.readFileSync(path.join(s.home, "item-day-values.json"), "utf8"));
        expectEqual("every item asked about is held, one the website has no day value for with no days", [Object.keys(held.items).sort(), Object.keys(held.items["2770"].days)], [["2447", "2450", "2589", "2770", "2771", "2996", "3000", "6358"], []]);
        expectEqual("a held item's first day, range and newest day", [held.items["2447"].first, held.items["2447"].to], [utcDay(Date.now() - 20 * DAY_MS), utcDay(Date.now() - DAY_MS)]);
        expectEqual("the website's vendor-priced item has no first day and is held every day", [held.items["6358"].first, Object.keys(held.items["6358"].days).length >= 3], [null, true]);
        expectEqual("today is never held", Object.keys(held.items["2447"].days).includes(utcDay(Date.now())), false);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the app asks for day values 200 ids at a time and, on a second refresh, only from the newest day held",
    slow: true,
    async run(ctx) {
      const s = ctx.site.hoard;
      const credential = `Scarlet e2e hoard ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writeHoarder(s.wow, ctx.now);
      expectEqual("exporting the hoarder fixture", exportSite(ctx, s).code, 0);
      const market = new Map(Array.from({ length: HOARD_ITEMS }, (_, n) => [50000 + n, { copper: 100 + n, from: "market" }]));
      const uploads = await listenUploads({ market, scannedAt: new Date(ctx.now - 3_600_000).toISOString() });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      const refresh = () => app.evaluate(`(async () => (await import("/bridge.js")).invoke("prices_refresh"))()`);
      const askedDays = () => uploads.priceCalls.filter((c) => c.route === "/installs/me/item-values/days").map((c) => ({ ...c, ids: new URLSearchParams(c.query).get("ids").split(","), from: new URLSearchParams(c.query).get("from") }));
      try {
        await booted(app);
        await selectCharacter(app, hoarder(ctx.now).name);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(hoarder(ctx.now).name)} && c.last_sync > 0))()`, "the hoarder is uploaded and the install registered", 30000);
        await refresh();
        const first = askedDays();
        expectEqual("ids in the day value requests of the first refresh", first.map((c) => c.ids.length), [200, 200, 50]);
        expectEqual("every item is asked for once", [...new Set(first.flatMap((c) => c.ids))].length, HOARD_ITEMS);
        expectEqual("every day value request was signed over the path alone", first.filter((c) => !c.signed), []);
        expectEqual("the first refresh asks every batch from the same day", new Set(first.map((c) => c.from)).size, 1);
        await refresh();
        const second = askedDays().slice(first.length);
        expectEqual("ids in the day value requests of the second refresh", second.map((c) => c.ids.length), [200, 200, 50]);
        expectEqual("the second refresh asks only from the newest day held", [...new Set(second.map((c) => c.from))], [utcDay(Date.now() - DAY_MS)]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the app fetches the website's market and world answers on its own once uploading is on and the install is registered, caches them and rewrites Market.lua and World.lua",
    slow: true,
    async run(ctx) {
      const s = ctx.site.intelApp;
      const credential = `Scarlet e2e intel ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      const dir = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData");
      fs.mkdirSync(s.home, { recursive: true });
      writeIntel(s.wow, ctx.now);
      expectEqual("exporting the intel fixture", exportSite(ctx, s).code, 0);
      expectMatch("World.lua before the app has asked", read(path.join(dir, "World.lua")), /from="local"/);
      const intel = intelAnswers();
      const uploads = await listenUploads({ intel });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      try {
        await booted(app);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.last_sync > 0))()`, "the install is registered", 30000);
        const until = Date.now() + 60_000;
        while (Date.now() < until && !/from="site"/.test(fs.existsSync(path.join(dir, "World.lua")) ? read(path.join(dir, "World.lua")) : "")) await sleep(500);
        expectEqual("the app's requests for the market and the world", [...new Set(intel.calls.map((c) => [c.route, c.query, c.signed].join(" ")))].sort(), ["/installs/me/market  true", "/installs/me/world ?levels=10 true"]);
        expectMatch("Market.lua carries the website's price", read(path.join(dir, "Market.lua")), /\[2589\]=\{150,420,13,0,\}/);
        expectMatch("World.lua carries the website's counts", read(path.join(dir, "World.lua")), /\[1436\]=\{cells=\{191,7,210,5,\},deaths=12,killers=\{115,9,\},\}[\s\S]*from="site"/);
        expectEqual("the cached market", JSON.parse(read(path.join(s.out, "site", "market.json"))).items.length, 2);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the app asks the website for no market or world answers while uploading is off",
    slow: true,
    async run(ctx) {
      const s = ctx.site.intelOff;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writeIntel(s.wow, ctx.now);
      expectEqual("exporting the intel fixture", exportSite(ctx, s).code, 0);
      const intel = intelAnswers();
      const uploads = await listenUploads({ intel });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      try {
        await booted(app);
        await sleep(28_000);
        expectEqual("requests the website saw", intel.calls, []);
        expectEqual("a site folder", fs.existsSync(path.join(s.out, "site")), false);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        uploads.server.close();
      }
    },
  },
  {
    lane: "cli",
    needs: "the Windows credential store",
    name: "upload sync keeps the website's armory answer and the renders it names: an unchanged answer is asked for with its ETag, a render is fetched once, one the answer stops naming is removed, a bad name, type or size is refused and a bad body keeps the old answer",
    async run(ctx) {
      const s = ctx.site.armorySync;
      const [main, avatar, next] = [renderOf(pngOf([200, 30, 60]), "png"), renderOf(jpgOf("avatar"), "jpg"), renderOf(pngOf([30, 90, 200]), "png")];
      const armory = armoryTwin([main, avatar], '"armory-1"');
      armory.files.set(next.name, next.file);
      const uploads = await listenUploads({ armory });
      const cli = uploadCli(ctx, s);
      const cached = (...names) => path.join(s.out, "site", ...names);
      const renderNames = () => (fs.existsSync(cached("renders")) ? fs.readdirSync(cached("renders")).sort() : []);
      const pair = () => ({ json: read(cached("armory.json")), etag: read(cached("armory.etag")), renders: renderNames() });
      try {
        writeIntel(s.wow, ctx.now);
        expectEqual("exit code of the export", exportSite(ctx, s, cli.settings).code, 0);
        expectEqual("exit code of turning uploading on", (await cli.run("set", "--enable", "--server", uploads.url)).code, 0);
        const first = await cli.run("sync");
        expectEqual(`exit code of the first sync (${first.err})`, first.code, 0);
        expectEqual("the first armory request", armory.calls.map((c) => [c.signed, c.tag]), [[true, null]]);
        expectEqual("the cached armory answer holds what the website sent", isDeepStrictEqual(JSON.parse(read(cached("armory.json"))), armory.answer), true);
        expectEqual("the armory's ETag kept beside it", read(cached("armory.etag")), armory.etag);
        expectEqual("the cached renders", renderNames(), [main.name, avatar.name].sort());
        expectEqual("a cached render's bytes", fs.readFileSync(cached("renders", main.name)).equals(main.file.bytes), true);
        expectEqual("the renders fetched", armory.renderCalls.slice().sort(), [main.path, avatar.path].sort());
        const before = pair();
        const second = await cli.run("sync");
        expectEqual(`exit code of the second sync (${second.err})`, second.code, 0);
        expectEqual("the second armory request carries the ETag", armory.calls.map((c) => c.tag), [null, armory.etag]);
        expectEqual("the cache after a 304", pair(), before);
        expectEqual("renders fetched again after a 304", armory.renderCalls.length, 2);
        armory.etag = '"armory-2"';
        armory.answer = armoryAnswer([main, next]);
        expectEqual("exit code of a sync after the answer changed", (await cli.run("sync")).code, 0);
        expectEqual("the renders after the answer stopped naming one", renderNames(), [main.name, next.name].sort());
        expectEqual("only the new render fetched", armory.renderCalls.slice(2), [next.path]);
        expectEqual("the ETag after the change", read(cached("armory.etag")), '"armory-2"');
        const wrongType = renderOf(pngOf([1, 2, 3]), "png", "text/html");
        const tooBig = renderOf(Buffer.concat([pngOf([4, 5, 6]), Buffer.alloc(4 * 1024 * 1024)]), "png");
        for (const r of [wrongType, tooBig]) armory.files.set(r.name, r.file);
        const upper = main.path.replace(main.name, main.name.toUpperCase());
        const answer = armoryAnswer([main, next]);
        answer.characters[0].art = { main: wrongType.path, avatar: tooBig.path };
        answer.characters.push({ name: "Other-Fixture", art: { main: "/game-art/renders/../../../escape.png", avatar: upper } });
        answer.characters.push({ name: "Third-Fixture", art: { main: "/game-art/renders/..%2f..%2fescape.png", avatar: `https://elsewhere.example/game-art/renders/${main.name}` } });
        armory.etag = '"armory-3"';
        armory.answer = answer;
        const asked = armory.renderCalls.length;
        expectEqual("exit code of a sync naming bad renders", (await cli.run("sync")).code, 0);
        expectEqual("the answer with bad render names is still kept", read(cached("armory.etag")), '"armory-3"');
        expectEqual("render requests for a bad name", armory.renderCalls.slice(asked).sort(), [tooBig.path, wrongType.path].sort());
        expectEqual("the cached renders after bad ones, none of them kept", renderNames(), []);
        expectEqual("files the site folder holds", fs.readdirSync(cached()).sort(), ["armory.etag", "armory.json", "renders"]);
        const kept = pair();
        armory.etag = '"armory-4"';
        armory.answer = { v: 2, characters: [] };
        expectEqual("exit code of a sync with a body of another version", (await cli.run("sync")).code, 0);
        expectEqual("the armory answer after a body of another version", pair(), kept);
        armory.answer = { v: 1, characters: {} };
        expectEqual("exit code of a sync with a body whose characters are no list", (await cli.run("sync")).code, 0);
        expectEqual("the armory answer after a body with no character list", pair(), kept);
        expectEqual("exit code of switching uploading off", (await cli.run("set", "--disable")).code, 0);
        expectEqual("the cached files after uploading is switched off", fs.readdirSync(cached()), []);
      } finally {
        await cli.run("forget-identity");
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the Character page shows the avatar, guild, rank and lifetime record of a character the website's armory holds, nothing of the record for one it holds no such facts of, and the Class page, which shares its heading, is unchanged",
    slow: true,
    async run(ctx) {
      const s = ctx.site.armoryApp;
      const credential = `Scarlet e2e armory ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writeIntel(s.wow, ctx.now);
      expectEqual("exporting the intel fixture", exportSite(ctx, s).code, 0);
      const [main, avatar] = [renderOf(pngOf([200, 30, 60]), "png"), renderOf(pngOf([240, 180, 40]), "png")];
      const armory = armoryTwin([main, avatar], '"armory-app"', ARMORY_LIFETIME);
      const uploads = await listenUploads({ armory });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      try {
        await booted(app);
        const sub = `document.querySelector("#body .ch-sub").textContent`;
        await app.evaluate(`window.__nav("character")`);
        await app.until(`document.querySelector("#body .ch-head") !== null`, "the character heading", 15000);
        expectEqual("avatars before the website has answered", await app.evaluate(`document.querySelectorAll("#body .ch-avatar").length`), 0);
        expectNoMatch("the heading before the website has answered", await app.evaluate(sub), /Lantern Hall/);
        const whole = `[...document.querySelectorAll("#body .mod")].find((m) => m.querySelector("h2")?.textContent === "Whole life")`;
        const wholeTiles = () => app.evaluate(`[...(${whole}?.querySelectorAll(".sc-tile") ?? [])].map((t) => [t.querySelector(".sc-label").textContent, t.querySelector(".sc-num").dataset.to, t.querySelector(".sc-sub").textContent])`);
        expectEqual("the Whole life tile labels before the website has answered", (await wholeTiles()).map((t) => t[0]), []);
        expectEqual("no milestones before the website has answered", await app.evaluate(`document.querySelectorAll("#body .ms-list").length`), 0);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.last_sync > 0))()`, "the install is registered", 30000);
        const renders = path.join(s.out, "site", "renders");
        const until = Date.now() + 60_000;
        while (Date.now() < until && !(fs.existsSync(renders) && fs.readdirSync(renders).length === 2)) await sleep(500);
        expectEqual("the cached renders", fs.readdirSync(renders).sort(), [main.name, avatar.name].sort());
        await app.evaluate(`window.__nav("legacy")`);
        await app.evaluate(`window.__nav("character")`);
        await app.until(`document.querySelector("#body .ch-avatar")?.complete === true`, "the avatar on the character page", 15000);
        expectEqual("avatars in the heading", await app.evaluate(`document.querySelectorAll("#body .ch-avatar").length`), 1);
        expectEqual("the avatar decoded at its own size", await app.evaluate(`(() => { const i = document.querySelector("#body .ch-avatar"); return [i.naturalWidth, Math.round(i.getBoundingClientRect().width)]; })()`), [48, 96]);
        expectMatch("the heading names the guild and the rank", await app.evaluate(sub), /Lantern Hall, rank 1/);
        expectMatch("the heading keeps the level", await app.evaluate(sub), /Level 14/);
        expectEqual("the avatar sits left of the name", await app.evaluate(`document.querySelector("#body .ch-avatar").getBoundingClientRect().right <= document.querySelector("#body .ch-name").getBoundingClientRect().left`), true);
        await app.screenshot(path.join(ctx.dir, "armory-character.png"));
        await app.until(`[...document.querySelectorAll("#body .mod .sc-num")].every((n) => !n.dataset.to || n.textContent.replace(/,/g, "") === n.dataset.to)`, "the Whole life tiles have counted", 15000);
        expectEqual(
          "the Whole life tiles are the website's lifetime totals and their split, and no others",
          await wholeTiles(),
          [["Kills", "3412", "120 recorded by Scarlet · 3,000 before Scarlet · 292 not recorded by Scarlet"], ["Quests completed", "187", "187 recorded by Scarlet"], ["Deaths", "29", "29 not recorded by Scarlet"]],
        );
        expectEqual("the Kills tile shows the thousands separator", await app.evaluate(`${whole}.querySelector(".sc-tile .sc-num").textContent`), "3,412");
        const dayOf = (iso) => app.evaluate(`(async () => (await import("/dates.js")).shortDay(Date.parse(${JSON.stringify(iso)})))()`);
        expectEqual(
          "the Milestones list, newest first, a snapshot window as between two days",
          await app.evaluate(`[...${whole}.querySelectorAll(".ms-row")].map((r) => [r.querySelector(".ms-at").textContent, r.querySelector(".ms-label").textContent])`),
          [[await dayOf("2026-03-03T12:00:00Z"), "Reached level 10"], [`between ${await dayOf("2026-01-10T12:00:00Z")} and ${await dayOf("2026-02-01T12:00:00Z")}`, "Explore Ashfall"]],
        );
        expectEqual("the Milestones heading", await app.evaluate(`[...${whole}.querySelectorAll("h3")].map((h) => h.textContent)`).then((h) => h[0]), "Milestones");
        await app.screenshot(path.join(ctx.dir, "armory-whole-life.png"));
        await app.until(`document.querySelectorAll("#body .armory-record").length === 1`, "the lifetime record on the character page", 15000);
        const mod = (title) => `[...document.querySelectorAll("#body .armory-record .mod")].find((m) => m.querySelector("h2")?.textContent === ${JSON.stringify(title)})`;
        const rows = (title) => app.evaluate(`[...(${mod(title)}?.querySelectorAll(".cap-list p") ?? [])].map((p) => [p.firstChild.textContent, p.lastChild.textContent])`);
        await app.until(`[...document.querySelectorAll("#body .armory-record .sc-tile .sc-num")].every((n) => !n.dataset.to || n.textContent.replace(/,/g, "") === n.dataset.to)`, "the record tiles have counted", 15000);
        expectEqual("the record's tiles", await app.evaluate(`[...document.querySelectorAll("#body .armory-record .sc-tile")].slice(0, 7).map((t) => [t.querySelector(".sc-label").textContent, t.querySelector(".sc-num").textContent])`), [["Achievement points", "120"], ["Achievements completed", "2"], ["Quests completed", "2"], ["Honorable kills", "44"], ["Mounts", "1"], ["Pets", "2"], ["Toys", "1"]]);
        const login = await app.evaluate(`(async () => [document.querySelector("#body .armory-record .sc-tile:nth-child(8) .sc-num").textContent, (await import("/lib.js")).dayTime(Date.parse("2026-11-30T21:04:11Z"))])()`);
        expectEqual("the last login tile reads the answer's time in local time", login[0], login[1]);
        const achievements = await rows("Achievements");
        expectEqual("the achievements, newest first, by the names the answer gives", achievements.map(([name]) => name), ["Ten Quests", "Level 10"]);
        expectMatch("the achievements' dates", achievements.map(([, day]) => day).join(" "), /^Nov \d+ 2023 Nov \d+ 2023$/);
        expectEqual("the statistics, most first", await rows("Statistics"), [["Coin looted", "3,000"], ["Total kills", "12"]]);
        expectEqual("the reputations, highest tier first", await rows("Reputation"), [["Hollow Guard", "Exalted"], ["Lantern Reach", "Friendly"]]);
        expectEqual("the titles and the active one", await rows("Titles"), [["Private", "Active"], ["Sergeant", ""]]);
        expectEqual("the professions and the recipes known", await app.evaluate(`[...${mod("Professions")}.querySelectorAll(".sg-l, .sg-n, .sc-sub")].map((n) => n.textContent.replace(/\\s+/g, " ").trim())`), ["Alchemy", "150 / 300", "Skill 999", "12 / 75", "3 recipes known"]);
        await app.evaluate(`document.querySelector("#body .armory-record").scrollIntoView()`);
        await app.screenshot(path.join(ctx.dir, "armory-record.png"));
        await app.evaluate(`document.querySelector("#body .armory-record").lastElementChild.scrollIntoView({ block: "end" })`);
        await app.screenshot(path.join(ctx.dir, "armory-record-lists.png"));
        await app.evaluate(`window.__nav("character/class")`);
        await app.until(`document.querySelector("#body .ch-head") !== null`, "the class page heading", 15000);
        expectEqual("avatars on the Class page, which shares the heading", await app.evaluate(`document.querySelectorAll("#body .ch-avatar").length`), 0);
        expectNoMatch("the Class page heading", await app.evaluate(sub), /Lantern Hall/);
        await app.screenshot(path.join(ctx.dir, "armory-class.png"));
        const bare = { v: 1, revision: "bare", characters: [{ name: INTEL.character, src: { id: "battlenet" } }], guilds: [], names: {} };
        fs.writeFileSync(path.join(s.out, "site", "armory.json"), JSON.stringify(bare));
        await app.evaluate(`window.__nav("legacy")`);
        await app.evaluate(`window.__nav("character")`);
        await app.until(`document.querySelector("#body .ch-head") !== null && document.querySelector("#body .sheet") !== null`, "the character page without the record", 15000);
        expectEqual("record sections for a character with only a name", await app.evaluate(`document.querySelectorAll("#body .armory-record").length`), 0);
        expectEqual("the Whole life tile labels of an answer without history", (await wholeTiles()).map((t) => t[0]), []);
        expectEqual("no milestones for an answer without history", await app.evaluate(`document.querySelectorAll("#body .ms-list").length`), 0);
        await app.screenshot(path.join(ctx.dir, "armory-record-none.png"));
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the Professions view prices a haul at the value of its day, today's at today's value, one before the first price on record at that first price, and sold money the same on both bases",
    slow: true,
    async run(ctx) {
      const s = ctx.site.pricer;
      const credential = `Scarlet e2e pricer ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writePricer(s.wow, ctx.now);
      expectEqual("exporting the pricer fixture", exportSite(ctx, s).code, 0);
      const FIRST_AGO = 3;
      const RECORDED_AGO = 5;
      const market = new Map([
        [2447, { copper: 120, from: "market" }],
        [2450, { copper: 300, from: "market" }],
      ]);
      const uploads = await listenUploads({ market, scannedAt: new Date(ctx.now - 3_600_000).toISOString(), firstDaysAgo: FIRST_AGO, recordedDaysAgo: RECORDED_AGO });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      const who = pricer(ctx.now);
      const [sixAgo, twoAgo, today] = who.sessions.map((run) => Math.round((Date.parse(utcDay(Date.now())) - Date.parse(utcDay(run.start * 1000))) / DAY_MS));
      const priceOn = (item, copper, ago) => (ago === 0 ? copper : evenIdsRoseOddIdsFellPrice(item, copper, Math.min(ago, FIRST_AGO)));
      const lots = [
        [2447, 120, 100, [[sixAgo, 8], [twoAgo, 6], [today, 4]]],
        [2450, 300, 250, [[twoAgo, 6], [today, 4]]],
      ];
      const worthOf = (item, then) => {
        const [, copper, vendor, by] = lots.find((l) => l[0] === item);
        return by.reduce((sum, [ago, qty]) => sum + qty * Math.max(vendor, then ? priceOn(item, copper, ago) : copper), 0);
      };
      try {
        await booted(app);
        await selectCharacter(app, who.name);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(who.name)} && c.last_sync > 0))()`, "the pricer is uploaded and the install registered", 30000);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("prices_refresh"))()`);
        expectEqual("a day a haul was priced on is a day before the first price, one is after it, one is today", [sixAgo > FIRST_AGO, twoAgo < FIRST_AGO, today], [true, true, 0]);
        const thenView = await professionsPairs(app, ctx, "herb", "all", who.name, "then");
        const nowView = await professionsPairs(app, ctx, "herb", "all", who.name, "now");
        const row = (view, item) => view.items.find((r) => r.item === item && !r.crafted);
        for (const item of [2447, 2450]) {
          expectEqual(`item ${item} worth at the time, as the chosen figure and the other`, row(thenView, item).worth, { chosen: worthOf(item, true), other: worthOf(item, false) });
          expectEqual(`item ${item} worth at current prices, as the chosen figure and the other`, row(nowView, item).worth, { chosen: worthOf(item, false), other: worthOf(item, true) });
        }
        expectEqual("the tab's worth at the time and at current prices", thenView.figs.worth, { chosen: worthOf(2447, true) + worthOf(2450, true), other: worthOf(2447, false) + worthOf(2450, false) });
        expectEqual("a haul on an earlier day is not worth what it is today", worthOf(2447, true) !== worthOf(2447, false), true);
        const todayDay = thenView.days.list[thenView.days.list.length - 1];
        const localDayLabel = (at) => {
          const d = new Date(at);
          return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        };
        const gatheredOnLastDay = (first) =>
          [0, 1, 2, 3].filter((n) => localDayLabel((who.sessions[2].start + first + 3 + n * 25) * 1000) === todayDay.day).length;
        const todayUnits = [120 * gatheredOnLastDay(10), 300 * gatheredOnLastDay(400)];
        expectEqual("today's haul is worth the same on both bases", [todayDay.value.chosen, todayDay.value.other, todayDay.value.chosen > 0], [todayUnits[0] + todayUnits[1], todayUnits[0] + todayUnits[1], true]);
        const detail = await professionItemPairs(app, ctx, "herb", 2447, false, "all", "then", who.name);
        expectEqual("the 8 herbs before the first price on record take the first price on record", detail.fallback, { units: 8, before: utcDay(Date.now() - FIRST_AGO * DAY_MS) });
        expectEqual("the average at the time is the worth of the lots over their units", detail.average_then, Math.round(worthOf(2447, true) / 18));
        expectEqual("the item's detail pairs its each", detail.each, { chosen: Math.round(worthOf(2447, true) / 18), other: 120 });
        expectEqual("the website's first price on record and the days the herb was gathered", [thenView.record, detail.days.map((d) => d.qty)], [{ from: utcDay(Date.now() - RECORDED_AGO * DAY_MS), earlier: 8 }, [8, 6, 4]]);
        const detailNow = await professionItemPairs(app, ctx, "herb", 2447, false, "all", "now", who.name);
        expectEqual("sold money is real coin, the same on both bases", [detail.sold.vendor.copper, detailNow.sold.vendor.copper, detail.sold.auction.copper, detailNow.sold.auction.copper], [300, 300, 0, 0]);
        expectEqual("held units are the same on both bases and their worth follows the basis", [detail.sold.held.units, detailNow.sold.held.units, detail.sold.held.copper.chosen === detailNow.sold.held.copper.other, detail.sold.held.copper.chosen !== detailNow.sold.held.copper.chosen], [15, 15, true, true]);

        const percentText = (item) => {
          const r = (worthOf(item, false) - worthOf(item, true)) / worthOf(item, true);
          const p = Math.abs(r) * 100;
          return `${r > 0 ? "▲" : "▼"} ${Math.round(p * 10) / 10 < 10 ? (Math.round(p * 10) / 10).toFixed(1) : Math.round(p)}%`;
        };
        const rowText = (name) => app.evaluate(`[...document.querySelectorAll("#body .pf-table tbody tr")].find((r) => /^${name}/.test(r.innerText))?.innerText.replace(/\\s+/g, " ").trim() ?? ""`);
        const pressed = (label) => app.evaluate(`[...document.querySelectorAll('#body .seg[aria-label="${label}"] button')].find((b) => b.getAttribute("aria-pressed") === "true")?.textContent ?? ""`);
        const pick = async (label, text) => {
          await app.evaluate(`window.__top = document.querySelector("#body .pf-top"); [...document.querySelectorAll('#body .seg[aria-label="${label}"] button')].find((b) => b.textContent === ${js(text)}).click()`);
          await app.until(`document.querySelector("#body .pf-top") !== window.__top && [...document.querySelectorAll('#body .seg[aria-label="${label}"] button')].find((b) => b.getAttribute("aria-pressed") === "true")?.textContent === ${js(text)} && document.querySelectorAll("#body .pf-table tbody tr").length > 0`, `${text} chosen and the view redrawn`);
        };
        const stored = () => app.evaluate(`localStorage.getItem("scarlet.professionsBasis")`);

        await openProfessions(app, "herb");
        expectEqual("Current is chosen until the switch is used", [await pressed("Prices"), await stored()], ["Current", null]);
        await app.until(`/Fixture Herb/.test(document.querySelector("#body .pf-table")?.innerText ?? "")`, "the pricer's herbs listed");
        expectEqual("item columns, with the price change once prices by day are held", await text(app, "#body .pf-table th"), ["Item", "Quantity", "Each", "Price change", "Worth"]);
        expectEqual("At the time can be chosen once prices by day are held", await app.evaluate(`[...document.querySelectorAll('#body .seg[aria-label="Prices"] button')].every((b) => !b.disabled)`), true);
        const herbNow = await rowText("Fixture Herb");
        const bloomNow = await rowText("Fixture Bloom");
        expectMatch("a herb that fell since is amber ▼ at current prices", herbNow, new RegExp(percentText(2447)));
        expectMatch("a bloom that rose since is green ▲ at current prices", bloomNow, new RegExp(percentText(2450)));
        expectEqual("the chips take their direction's colour", await app.evaluate(`[...document.querySelectorAll("#body .pf-table tbody tr .dl")].map((n) => [n.textContent.slice(0, 1), n.classList.contains("up"), n.classList.contains("dn")]).sort().map((x) => x.join())`), ["▲,true,false", "▼,false,true"]);
        await pick("Prices", "At the time");
        expectEqual("the choice is stored", await stored(), "then");
        const herbThen = await rowText("Fixture Herb");
        const bloomThen = await rowText("Fixture Bloom");
        expectMatch("the herb is still ▼ at the time", herbThen, new RegExp(percentText(2447)));
        expectMatch("the bloom is still ▲ at the time", bloomThen, new RegExp(percentText(2450)));
        expectEqual("the figures change with the switch", [herbNow !== herbThen, bloomNow !== bloomThen], [true, true]);
        const line = await app.evaluate(`document.querySelector("#body .pf-prices").innerText.replace(/\\s+/g, " ")`);
        expectMatch("the prices line at the time", line, /Worth is the market price on the day each item was gathered, or the vendor price when that is higher\. Prices on record start .*\. Earlier hauls use the first price on record\./);
        expectEqual("the day chart has a tick for the other basis", await app.evaluate(`document.querySelectorAll("#body .pf-days rect.alt").length > 0`), true);
        await open(app, "stats", /Rates by run/);
        await open(app, "professions", /All professions/, null, "professions/herb");
        await app.until(`document.querySelectorAll("#body .pf-table tbody tr").length > 0`, "the herb tab drawn again");
        expectEqual("the view reopens at the time with the same figures", [await pressed("Prices"), await rowText("Fixture Herb"), await rowText("Fixture Bloom")], ["At the time", herbThen, bloomThen]);
        await app.evaluate(`[...document.querySelectorAll("#body .pf-table tbody tr")].find((r) => /^Fixture Herb/.test(r.innerText)).click()`);
        const pairs = await app.until(`(() => { const t = document.querySelector("#body .pf-detail")?.innerText.replace(/\\s+/g, " ") ?? ""; return /before .* use the first price on record/.test(t) ? t : ""; })()`, "the herb's detail names the haul priced at the first price on record");
        expectMatch("the detail pairs and the first price sentence", pairs, /Each, at the time .*Each, current .*Worth, at the time .*Worth, current .*8 from before .* use the first price on record\./);
        await pick("Prices", "Current");
        expectEqual("switching back stores Current and brings the first figures back", [await stored(), await rowText("Fixture Herb")], ["now", herbNow]);
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the Professions view costs a reagent at the lowest vendor ask, leaves a craft with an unpriced reagent uncosted, links the credit outside the window, and an item's sold and held equal what scarlet-part reads from the same upload",
    slow: true,
    async run(ctx) {
      const s = ctx.site.asks;
      const credential = `Scarlet e2e asks ${process.pid}`;
      const settingsFile = path.join(s.home, "settings.json");
      fs.mkdirSync(s.home, { recursive: true });
      writeGatherer(s.wow, ctx.now, true);
      expectEqual("exporting the gatherer fixture", exportSite(ctx, s).code, 0);
      const market = new Map([
        [2447, { copper: 120, from: "market" }],
        [2450, { copper: 300, from: "market" }],
        [2770, { copper: 150, from: "market" }],
        [2771, { vendor_buy: 300 }],
        [2589, { copper: 150, from: "market", vendor_buy: 90 }],
        [2996, { copper: 600, from: "market" }],
      ]);
      const credit = "http://localhost:9/fixture-ledger";
      const uploads = await listenUploads({ market, scannedAt: new Date(ctx.now - 2 * 3_600_000).toISOString(), credit });
      fs.writeFileSync(settingsFile, JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: true, server: uploads.url } }));
      const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
        uploads.server.close();
        throw error;
      });
      try {
        await booted(app);
        await selectCharacter(app, gatherer(ctx.now).name);
        await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
        await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(gatherer(ctx.now).name)} && c.last_sync > 0))()`, "the gatherer is uploaded and the install registered", 30000);
        await openProfessions(app, "c197");
        await app.until(`/Auction prices from Fixture Ledger/.test(document.querySelector("#body .pf-prices")?.innerText ?? "")`, "the credit line", 15000);

        const bolt = await professionItem(app, ctx, "c197", 2996, true);
        const reagents = [...bolt.reagents].sort((a, b) => a.item - b.item).map((r) => [r.name, r.count, r.each, r.cost, r.vendor]);
        expectEqual("the bolt's reagents at the lowest vendor ask, linen from the player's own list at 60 and tin at the 300 the website gives with no value", reagents, [["Fixture Linen", 12, 60, 720, true], ["Fixture Tin", 6, 300, 1800, true]]);
        expectEqual("the bolt's cost and profit, against 4200 and -600 at the items' values", [bolt.row.cost, bolt.row.profit], [2520, 1080]);
        const mantle = await professionItem(app, ctx, "c197", 3000, true);
        expectEqual("the mantle, whose tin is cheap and whose other reagent has no price, stays uncosted with no reagents listed", [mantle.row.cost, mantle.row.profit, mantle.reagents], [null, null, []]);
        const view = await professionsView(app, ctx, "c197");
        expectEqual("crafts with a reagent no price covers", view.unpriced_crafts, 2);
        expectEqual("the crafting tab's cost and profit count the bolt alone", [view.figs.cost, view.figs.profit], [2520, 1080]);

        await app.viewport(1280, 840);
        await app.evaluate(`[...document.querySelectorAll("#body .pf-table tbody tr")].find((r) => /Fixture Bolt/.test(r.innerText)).click()`);
        await app.until(`/Reagents used/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "the bolt's reagents listed");
        expectEqual("the vendor tag beside both bolt reagents", await text(app, "#body .pf-detail small.dim"), ["vendor", "vendor"]);
        const detail = await app.evaluate(`document.querySelector("#body .pf-detail").innerText.replace(/\\s+/g, " ")`);
        expectMatch("the bolt's reagent rows", detail, /Fixture Tin vendor 6 3s 18s Fixture Linen vendor 12 60c 7s ?20c/);
        await app.evaluate(`document.querySelector("#body .pf-detail").scrollIntoView({ block: "start" })`);
        await app.screenshot(path.join(ctx.dir, "professions-vendor-reagents-1280.png"), { clip: { x: 0, y: 0, width: 1280, height: 840 } });

        const link = await app.evaluate(`(() => {
          const a = document.querySelector("#body .pf-prices a");
          const before = location.href;
          let prevented = null;
          document.addEventListener("click", (e) => { prevented = e.defaultPrevented; }, { once: true });
          a.click();
          return { text: a.textContent, href: a.getAttribute("href"), prevented, same: location.href === before };
        })()`);
        expectEqual("the credit link: its name, the address the website gave, a click kept out of the window", link, { text: "Fixture Ledger", href: credit, prevented: true, same: true });

        const sold = async (tab, item) => {
          const d = await professionItem(app, ctx, tab, item, false);
          return { auction: d.sold.auction, vendor: d.sold.vendor, held: d.sold.held, each: d.each };
        };
        const rows = partSales(uploads.storedStream());
        for (const [tab, item] of [["herb", 2447], ["ore", 2770]]) {
          const mine = rows.filter((r) => r.item_id === item);
          const flow = (via) => mine.filter((r) => r.t === "sale" && r.via === via).reduce((n, r) => ({ copper: n.copper + r.copper, units: n.units + r.units }), { copper: 0, units: 0 });
          const heldUnits = mine.filter((r) => r.t === "holding").reduce((n, r) => n + r.units, 0);
          const shown = await sold(tab, item);
          expectEqual(`item ${item}: sold at auction and to a vendor equal the crate's`, [shown.auction, shown.vendor], [flow("auction"), flow("vendor")]);
          expectEqual(`item ${item}: units held equal the crate's, valued at the item's each`, shown.held, { copper: heldUnits * shown.each, units: heldUnits });
          if (shown.vendor.units === 0 && shown.held.units === 0) throw mismatch(`item ${item}: sold or held`, "some of either", JSON.stringify(shown));
        }
        await openProfessions(app, "herb");
        await app.evaluate(`[...document.querySelectorAll("#body .pf-table tbody tr")].find((r) => /^Fixture Herb/.test(r.innerText)).click()`);
        await app.until(`/Sold to vendors/.test(document.querySelector("#body .pf-detail")?.innerText ?? "")`, "the herb's sold and held");
        await app.evaluate(`document.querySelector("#body .pf-detail").scrollIntoView({ block: "start" })`);
        await app.screenshot(path.join(ctx.dir, "professions-item-sold-held-1280.png"), { clip: { x: 0, y: 0, width: 1280, height: 840 } });
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
        await new Promise((done) => {
          const child = spawn(ctx.cli, ["upload", "forget-identity", "--out", s.out, "--settings", settingsFile], { env: { ...process.env, SCARLET_UPLOAD_CRED: credential }, timeout: 60_000, windowsHide: true });
          child.on("close", done);
        });
        uploads.server.close();
      }
    },
  },
  {
    lane: "app",
    name: "the Professions view opens a zone in the Map view with its best places numbered by gold an hour",
    slow: true,
    async run(ctx) {
      const accent = `(() => {
        const canvas = document.querySelector("#map-canvas");
        const px = canvas.getContext("2d", { willReadFrequently: true }).getImageData(0, 0, canvas.width, canvas.height).data;
        let n = 0;
        for (let i = 0; i < px.length; i += 4) if (px[i] > 240 && px[i + 1] < 70 && px[i + 2] > 70 && px[i + 2] < 100 && px[i + 3] > 250) n++;
        return n;
      })()`;
      const layerButtons = `[...document.querySelectorAll("#body .map-layers button")].map((b) => [b.textContent.trim(), b.getAttribute("aria-pressed")])`;
      const app = await gathererApp(ctx);
      const herb = await professionsView(app, ctx, "herb");
      await openProfessions(app, "herb");
      await app.until(`document.querySelector("#body .pf-map canvas.pf-heat") && document.querySelector("#body .pf-open")`, "the zone's sheet with its link to the Map");
      await app.evaluate(`document.querySelector("#body .pf-open").click()`);
      await app.until(`document.querySelector("#nav .item.active")?.dataset.key === "world" && document.querySelector("#body[data-ready='1'] .map-best:not([hidden])")`, "the Map view opened on the zone");
      expectEqual("the route", await app.evaluate(`location.hash`), `#map/${herb.places[0].map}`);
      expectEqual("the open zone, marked in the list of maps", await text(app, "#body .map-item.active"), [herb.places[0].zone]);
      expectEqual("the best places layer", (await app.evaluate(layerButtons)).find(([name]) => name === "Best places")[1], "true");
      expectEqual("the note", await app.evaluate(`document.querySelector("#body .map-best").textContent`), "Best places for Herbalism, All time. 1 of 2 are on this map");
      await app.until(`document.querySelector("#map-canvas").width > 0`, "the canvas sized");
      for (const [width, height] of [[1280, 840], [960, 620]]) {
        await app.viewport(width, height);
        await app.until(`document.querySelector("#map-canvas").clientWidth > 300`, "the canvas follows the window");
        const withPin = await app.evaluate(accent);
        await app.screenshot(path.join(ctx.dir, `map-best-${width}.png`), { clip: { x: 0, y: 0, width, height } });
        await app.evaluate(`[...document.querySelectorAll("#body .map-layers button")].find((b) => b.textContent.trim() === "Best places").click()`);
        await app.until(`document.querySelector("#body .map-best").hidden`, "the layer switched off");
        const without = await app.evaluate(accent);
        if (withPin - without < 100) throw mismatch("scarlet pixels the best place's pin adds", "at least 100", `${withPin} with, ${without} without`);
        await app.evaluate(`[...document.querySelectorAll("#body .map-layers button")].find((b) => b.textContent.trim() === "Best places").click()`);
        await app.until(`!document.querySelector("#body .map-best").hidden`, "the layer switched back on");
      }
      await app.evaluate(`location.hash = "map/1438"`);
      await app.until(`document.querySelector("#body")?.dataset.route === "map/1438" && document.querySelector("#body[data-ready='1'] .map-best:not([hidden])")`, "a zone with no walked path and none of the places");
      expectEqual("the zone with none of the places, listed and open", (await text(app, "#body .map-item.active")).length, 1);
      expectEqual("the note for a zone with none of the places", await app.evaluate(`document.querySelector("#body .map-best").textContent`), "Best places for Herbalism, All time. 0 of 2 are on this map");
      await app.evaluate(`location.hash = "map"`);
      await app.until(`document.querySelector("#body")?.dataset.route === "map" && document.querySelector("#body[data-ready='1']")`, "the plain Map route");
      expectEqual("the plain route does not turn the best places on", await app.evaluate(`document.querySelector("#body .map-best:not([hidden])") === null`), true);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "the window opens where it was left: its place, its size and whether it was maximized, after a close and a restart",
    slow: true,
    async run(ctx) {
      const s = ctx.site.placed;
      const settingsFile = path.join(s.home, "settings.json");
      const left = { left: 200, top: 150, right: 1300, bottom: 850 };
      const wanted = [left.left, left.top, left.right, left.bottom];
      const base = { wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } };
      const savedWindow = () => JSON.parse(read(settingsFile)).window;
      const started = async (home) => {
        const app = await launch({ exe: ctx.exe, home, reducedMotion: true });
        await booted(app);
        return app;
      };
      fs.mkdirSync(s.wow, { recursive: true });
      fs.mkdirSync(s.home, { recursive: true });
      fs.writeFileSync(settingsFile, JSON.stringify({ ...base, window: { ...left, maximized: false } }));

      let app = await started(s.home);
      try {
        expectEqual("the window shown at the saved rectangle", await windowState(app), { shown: true, rect: wanted });
        expectEqual("the page's visibility", await app.evaluate(`document.visibilityState`), "visible");
        await app.evaluate(`document.querySelector("#win-max").click()`);
        await app.until(`document.documentElement.classList.contains("maximized")`, "the window maximized");
        expectEqual("exceptions, console errors and failed requests", app.problems, []);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
      expectEqual("the window saved on close", savedWindow(), { ...left, maximized: true });

      app = await started(s.home);
      try {
        await app.until(`document.documentElement.classList.contains("maximized")`, "the window opened maximized");
        const maximized = await windowState(app);
        expectEqual("the maximized window shown", maximized.shown, true);
        if (maximized.rect[2] - maximized.rect[0] < left.right - left.left + 100) throw mismatch("width of the maximized window", "wider than the saved rectangle", maximized.rect);
        await app.evaluate(`document.querySelector("#win-max").click()`);
        await app.until(`!document.documentElement.classList.contains("maximized")`, "the window restored");
        expectEqual("the restored window back at the saved rectangle", (await windowState(app, wanted)).rect, wanted);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
      expectEqual("the window saved on close after a restore", savedWindow(), { ...left, maximized: false });

      fs.writeFileSync(settingsFile, JSON.stringify({ ...base, window: { left: -40000, top: -40000, right: -38900, bottom: -39300, maximized: false } }));
      app = await started(s.home);
      try {
        const rescued = await windowState(app);
        expectEqual("a window saved on a monitor that is gone opens on a monitor, at its size", [rescued.shown, rescued.rect[0] > -20000 && rescued.rect[1] > -20000, rescued.rect[2] - rescued.rect[0], rescued.rect[3] - rescued.rect[1]], [true, true, 1100, 700]);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }

      const fresh = path.join(path.dirname(s.home), "fresh");
      fs.mkdirSync(fresh, { recursive: true });
      fs.writeFileSync(path.join(fresh, "settings.json"), JSON.stringify(base));
      app = await started(fresh);
      try {
        const opened = await windowState(app);
        expectEqual("a home with no saved window shows the window", opened.shown && opened.rect[2] - opened.rect[0] > 900, true);
        expectEqual("the default size of the page", await app.evaluate(`[innerWidth, innerHeight]`), [1280, 840]);
      } finally {
        if ((await app.close()) === 3) ctx.breach = true;
      }
      const written = JSON.parse(read(path.join(fresh, "settings.json"))).window;
      expectEqual("the window saved on the first close", [written.maximized, written.right > written.left, written.bottom > written.top], [false, true, true]);
    },
  },
  {
    lane: "app",
    name: "next hour asks for a character before it ranks anything",
    slow: true,
    async run(ctx) {
      const app = await planApp(ctx);
      await open(app, "plan", /^Select a character\.$/);
      expectEqual("rows with no character", (await planPage(app)).rows.length, 0);
    },
  },
  {
    lane: "app",
    name: "next hour ranks the places of the level band by fastest XP and draws the best route of the top three",
    slow: true,
    async run(ctx) {
      const app = await planApp(ctx);
      await selectCharacter(app, ROUTE.scout.name);
      const page = await planPage(app, "xp");
      expectEqual("the goals", page.chips, [["Fastest XP", true], ["Safest XP", false], ["Best gold an hour", false], ["Closest feats", false]]);
      expectEqual("the band and the hours of evidence", page.band, "Level 12. Using levels 10 to 14, 3.33 hours of play.");
      expectEqual("the places by XP an hour", briefRows(page), [
        ["1", "Elwynn Forest", "Zone", "5,600 XP an hour", "18s an hour · 1 death an hour", "1 hour, 2 characters"],
        ["2", "Redridge Mountains", "Zone", "3,000 XP an hour", "30s an hour · 0 deaths an hour", "0.33 hours, 1 character"],
        ["3", "Westfall", "Zone", "2,100 XP an hour", "2g 40s an hour · 0 deaths an hour", "2 hours, 2 characters"],
      ]);
      expectEqual("the best stretch under each place", page.rows.map((r) => [r.lines > 0, r.caption]), [
        [true, "Best stretch: 10m at 6,000 XP an hour, 2 loot windows marked."],
        [true, "Best stretch: 10m at 3,000 XP an hour, 2 loot windows marked."],
        [true, "Best stretch: 10m at 2,400 XP an hour, 1 loot window marked."],
      ]);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    },
  },
  {
    lane: "app",
    name: "next hour ranks by fewest deaths and by gold an hour with the same evidence",
    slow: true,
    async run(ctx) {
      const app = await planApp(ctx);
      await selectCharacter(app, ROUTE.scout.name);
      const safe = await planPage(app, "safe");
      expectEqual("the places by deaths an hour, under 30 minutes left out", briefRows(safe), [
        ["1", "Westfall", "Zone", "0 deaths an hour", "2,100 XP an hour · 2g 40s an hour", "2 hours, 2 characters"],
        ["2", "Elwynn Forest", "Zone", "1 death an hour", "5,600 XP an hour · 18s an hour", "1 hour, 2 characters"],
      ]);
      expectEqual("the best stretches for the fewest deaths", safe.rows.map((r) => [r.lines > 0, r.caption]), [
        [true, "Best stretch: 10m at 0 deaths an hour, 1 loot window marked."],
        [true, "Best stretch: 10m at 0 deaths an hour, 2 loot windows marked."],
      ]);
      expectEqual("the band for the safe goal", safe.band, "Level 12. Using levels 10 to 14, 3.33 hours of play.");
      const gold = await planPage(app, "gold");
      expectEqual("the places by gold an hour", briefRows(gold), [
        ["1", "Westfall", "Zone", "2g 40s an hour", "2,100 XP an hour · 0 deaths an hour", "2 hours, 2 characters"],
        ["2", "Redridge Mountains", "Zone", "30s an hour", "3,000 XP an hour · 0 deaths an hour", "0.33 hours, 1 character"],
        ["3", "Elwynn Forest", "Zone", "18s an hour", "5,600 XP an hour · 1 death an hour", "1 hour, 2 characters"],
        ["4", "Westfall", "Gathering", "12s 86c an hour", "", "0.93 hours, 1 character"],
      ]);
      expectEqual("the best stretches for gold", gold.rows.map((r) => [r.lines > 0, r.caption]), [
        [true, "Best stretch: 10m at 3g an hour, 2 loot windows marked."],
        [true, "Best stretch: 10m at 30s an hour, 2 loot windows marked."],
        [true, "Best stretch: 10m at 18s an hour, 1 loot window marked."],
        [false, ""],
      ]);
    },
  },
  {
    lane: "app",
    name: "next hour widens the band when it holds under 2 hours, says what is missing, and lists the closest feats",
    slow: true,
    async run(ctx) {
      const app = await planApp(ctx);
      await selectCharacter(app, ROUTE.alt.name);
      const alt = await planPage(app, "xp");
      expectEqual("the widened band", alt.band, "Level 30. Using levels 25 to 35, 0.05 hours of play. The nearest levels hold under 2 hours.");
      expectEqual("the places of a band without 10 minutes", [alt.rows.length, alt.empty], [0, "No place has 10 minutes of recorded play at levels 25 to 35."]);
      const feats = await planPage(app, "feats");
      expectEqual("the closest feats of the alt", feats.feats, [
        ["Veteran", "Not earned · 1.4 hours played · 0.6 to Uncommon", ""],
        ["Unbroken", "Rare · 30 levels reached without dying · 5 to Epic", ""],
        ["Summit", "Rare · 30 levels reached · 10 to Epic", ""],
      ]);
      await selectCharacter(app, ROUTE.scout.name);
      expectEqual("the closest feats of the scout", (await planPage(app, "feats")).feats, [
        ["Windfall", "Uncommon · 3 gold earned in one session · 7 to Rare", ""],
        ["Summit", "Uncommon · 12 levels reached · 8 to Rare", ""],
        ["Unbroken", "Uncommon · 12 levels reached without dying · 8 to Rare", ""],
      ]);
      await planPage(app, "xp");
      await app.evaluate(`document.querySelector('#body .plan-chips .chip[data-goal="safe"]').click()`);
      await app.until(`location.hash === "#plan/safe" && document.querySelector("#body .plan-chips .chip.active")?.dataset.goal === "safe"`, "a goal chip opens its goal");
    },
  },
];

async function planApp(ctx) {
  if (ctx.plan) return ctx.plan;
  ctx.site.plan ??= site(path.join(ctx.dir, "plan"));
  const s = ctx.site.plan;
  fs.mkdirSync(s.home, { recursive: true });
  writeRoute(s.wow);
  expectEqual("exporting the route fixture", exportSite(ctx, s).code, 0);
  fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
  ctx.plan = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
  await booted(ctx.plan);
  await ctx.plan.viewport(1280, 1400);
  await selectCharacter(ctx.plan, "");
  return ctx.plan;
}

const briefRows = (page) => page.rows.map((r) => [r.rank, r.name, r.kind, r.big, r.small, r.evidence]);

const planPage = async (app, goal = null) => {
  if (goal) {
    await app.evaluate(`location.hash = ${JSON.stringify(`plan/${goal}`)}`);
    await app.until(
      `document.querySelector("#nav .item.active")?.dataset.key === "sessions" && document.querySelector("#body")?.dataset.ready === "1" && document.querySelector("#body .plan-chips .chip.active")?.dataset.goal === ${JSON.stringify(goal)} && !document.querySelector("#body .loading")`,
      `the ${goal} goal of next hour`,
    );
  }
  return app.evaluate(`(() => {
    const words = (n) => (n?.textContent ?? "").replace(/\\s+/g, " ").trim();
    return {
      chips: [...document.querySelectorAll("#body .plan-chips .chip")].map((c) => [words(c), c.classList.contains("active")]),
      band: words(document.querySelector("#body .plan-band")),
      empty: words(document.querySelector("#body .empty")),
      feats: [...document.querySelectorAll("#body .plan-feat")].map((f) => [words(f.querySelector(".plan-name")), words(f.querySelector(".plan-small")), words(f.querySelector(".plan-evidence"))]),
      rows: [...document.querySelectorAll("#body .plan-row")].map((r) => ({
        rank: words(r.querySelector(".plan-rank")),
        name: words(r.querySelector(".plan-name")),
        kind: words(r.querySelector(".plan-kind")),
        big: words(r.querySelector(".plan-big")),
        small: words(r.querySelector(".plan-small")),
        evidence: words(r.querySelector(".plan-evidence")),
        lines: r.querySelectorAll(".plan-route .rt-line polyline").length,
        caption: words(r.querySelector(".plan-route figcaption")),
      })),
    };
  })()`);
};

async function keepEvidence(ctx, check, number) {
  if (!ctx.app) return;
  const stem = path.join(ctx.dir, `fail-${number}`);
  try {
    await ctx.app.screenshot(`${stem}.png`);
    fs.writeFileSync(`${stem}.txt`, await ctx.app.evaluate(`document.body.innerText`));
    console.log(`  screenshot ${stem}.png\n  page text  ${stem}.txt`);
  } catch (error) {
    console.log(`  no screenshot: ${error.message}`);
  }
  if (ctx.app.exitCode() === 3) ctx.breach = true;
  ctx.keep = true;
}

async function runChecks(checks, ctx) {
  let failed = 0;
  const fast = [];
  const began = performance.now();
  for (const [index, check] of checks.entries()) {
    const at = performance.now();
    let error = null;
    try {
      await check.run(ctx);
    } catch (caught) {
      error = caught;
    }
    if (!check.slow) fast.push({ name: check.name, seconds: (performance.now() - at) / 1000 });
    const ms = String(Math.round(performance.now() - at)).padStart(5);
    if (!error) {
      console.log(`ok   ${ms}ms  ${check.lane}  ${check.name}`);
      continue;
    }
    failed++;
    if (error.launcherExit === 3) ctx.breach = true;
    console.log(`FAIL ${ms}ms  ${check.lane}  ${check.name}`);
    console.log(String(error.message ?? error).replace(/^/gm, "  "));
    if (check.lane === "app") await keepEvidence(ctx, check, index);
  }
  return { failed, seconds: (performance.now() - began) / 1000, fast };
}

function overFastBudget(fast, budget) {
  const seconds = fast.reduce((sum, check) => sum + check.seconds, 0);
  console.log(`fast set: ${fast.length} checks, ${seconds.toFixed(1)}s of the ${budget}s --fast-budget allows`);
  if (seconds <= budget) return false;
  const slowest = fast.toSorted((a, b) => b.seconds - a.seconds).slice(0, 8);
  console.log(`THE FAST SET IS OVER ITS BUDGET: the checks a ship runs took ${seconds.toFixed(1)}s together. Give a check \`slow: true\` to leave it to the whole run, or make it faster. The slowest:`);
  for (const check of slowest) console.log(`  ${check.seconds.toFixed(1)}s  ${check.name}`);
  return true;
}

function build(crates) {
  const began = performance.now();
  const timeout = process.env.SHIP_GATE === "1" ? 0 : 900_000;
  for (const crate of crates) {
    const run = spawnSync("cargo", ["build", "-q"], { cwd: path.join(REPO, crate), encoding: "utf8", timeout, windowsHide: true });
    if (run.status !== 0) {
      const reason = run.error?.message ?? run.signal ?? `exit ${run.status}`;
      console.error(`build failed in ${crate}/ (${reason})\n${(run.stderr ?? "").split("\n").slice(-25).join("\n")}`);
      process.exit(1);
    }
  }
  return (performance.now() - began) / 1000;
}

function options() {
  try {
    const { values } = parseArgs({
      args: process.argv.slice(2),
      options: { fast: { type: "boolean" }, "fast-budget": { type: "string" }, only: { type: "string" }, match: { type: "string" }, "no-build": { type: "boolean" }, exe: { type: "string" }, cli: { type: "string" }, keep: { type: "string" } },
      strict: true,
    });
    if (values.only && !["cli", "app"].includes(values.only)) throw new Error(`--only takes cli or app, not ${values.only}`);
    if (values["fast-budget"] !== undefined && !(Number(values["fast-budget"]) > 0)) throw new Error(`--fast-budget takes seconds above 0, not ${values["fast-budget"]}`);
    return values;
  } catch (error) {
    console.error(`${error.message}\n${USAGE}`);
    process.exit(2);
  }
}

function removeFolder(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 50, retryDelay: 100 });
  } catch (error) {
    console.log(`files kept in ${dir}: ${error.message}`);
  }
}

async function main() {
  const given = options();
  let lanes = given.only ? [given.only] : ["cli", "app"];
  if (lanes.includes("app") && !WINDOWS) {
    console.log("skip app: the app lane needs Windows");
    lanes = lanes.filter((lane) => lane !== "app");
  }
  const inLanes = CHECKS.filter((check) => lanes.includes(check.lane) && (!given.match || new RegExp(given.match, "i").test(check.name)));
  const here = WINDOWS ? inLanes : inLanes.filter((check) => !check.needs);
  if (here.length < inLanes.length) console.log(`skip ${inLanes.length - here.length} upload checks: uploading needs the Windows credential store`);
  const checks = given.fast ? here.filter((check) => !check.slow) : here;
  if (checks.length < here.length) console.log(`skip ${here.length - checks.length} slow checks: --fast leaves them to the whole run`);
  const needsApp = lanes.includes("app");
  const buildSeconds = given["no-build"] ? 0 : build(needsApp ? ["companion", "app"] : ["companion"]);

  const cli = path.resolve(given.cli ?? path.join(debugDir("companion"), WINDOWS ? "scarlet.exe" : "scarlet"));
  const exe = path.resolve(given.exe ?? path.join(debugDir("app"), "scarlet-app.exe"));
  for (const [what, file] of [["scarlet", cli], ...(needsApp ? [["scarlet-app.exe", exe]] : [])]) {
    if (!fs.existsSync(file)) {
      console.error(`${what} is not at ${file}: build it, or point --${what === "scarlet" ? "cli" : "exe"} at it\n${USAGE}`);
      process.exit(2);
    }
  }

  const dir = given.keep ? path.resolve(given.keep) : fs.mkdtempSync(path.join(os.tmpdir(), "scarlet-lane-"));
  fs.mkdirSync(dir, { recursive: true });
  const website = await listenWebsite();
  const ctx = { dir, cli, exe, website, keep: Boolean(given.keep), app: null, coin: null, grind: null, band: null, full: null, trades: null, sales: null, gatherer: null, now: Date.now(), site: { cli: site(path.join(dir, "cli")), app: site(path.join(dir, "app")), motion: site(path.join(dir, "motion")), grind: site(path.join(dir, "grind")), band: site(path.join(dir, "band")), full: site(path.join(dir, "full")), trades: site(path.join(dir, "trades")), sales: site(path.join(dir, "sales")), gatherer: site(path.join(dir, "gatherer")), addon: site(path.join(dir, "addon")), intel: site(path.join(dir, "intel")), intelSync: site(path.join(dir, "intelsync")), intelApp: site(path.join(dir, "intelapp")), intelOff: site(path.join(dir, "inteloff")), armorySync: site(path.join(dir, "armorysync")), armoryApp: site(path.join(dir, "armoryapp")), straddle: site(path.join(dir, "straddle")), hoard: site(path.join(dir, "hoard")), pricer: site(path.join(dir, "pricer")), prices: site(path.join(dir, "prices")), asks: site(path.join(dir, "asks")), reset: site(path.join(dir, "reset")), legacy: site(path.join(dir, "legacy")), restart: site(path.join(dir, "restart")), pager: site(path.join(dir, "pager")), clock: site(path.join(dir, "clock")), ahead: site(path.join(dir, "ahead")), aheadOld: site(path.join(dir, "aheadold")), blank: site(path.join(dir, "blank")), joined: site(path.join(dir, "joined")), link: site(path.join(dir, "link")), joinedOld: site(path.join(dir, "joinedold")), floats: site(path.join(dir, "floats")), upload: site(path.join(dir, "upload")), webtab: site(path.join(dir, "webtab")), escape: site(path.join(dir, "escape")), faulted: site(path.join(dir, "faulted")), strangers: site(path.join(dir, "strangers")), cached: site(path.join(dir, "cached")), renamed: site(path.join(dir, "renamed")), renamedOff: site(path.join(dir, "renamedoff")), renamedWas: site(path.join(dir, "renamedwas")), renamedStuck: site(path.join(dir, "renamedstuck")), joinCmd: site(path.join(dir, "joincmd")), split: site(path.join(dir, "split")), splitSeen: site(path.join(dir, "splitseen")), sources: site(path.join(dir, "sources")), sheets: site(path.join(dir, "sheets")), dungeons: site(path.join(dir, "dungeons")), plans: site(path.join(dir, "plans")), combat: site(path.join(dir, "combat")), combatCopy: site(path.join(dir, "combatcopy")), combatUp: site(path.join(dir, "combatup")), fights: site(path.join(dir, "fights")), rulesCold: site(path.join(dir, "rulescold")), rulesHeld: site(path.join(dir, "rulesheld")), rulesWatch: site(path.join(dir, "ruleswatch")), combatApp: site(path.join(dir, "combatapp")), masks: site(path.join(dir, "masks")), placed: site(path.join(dir, "placed")), instanced: site(path.join(dir, "instanced")), coin: site(path.join(dir, "coin")), ledger: site(path.join(dir, "ledger")), shots: site(path.join(dir, "shots")), storage: site(path.join(dir, "storage")), digest: site(path.join(dir, "digest")), live: site(path.join(dir, "live")), neighbours: site(path.join(dir, "neighbours")), share: site(path.join(dir, "share")), journey: site(path.join(dir, "journey")), long: site(path.join(dir, "long")), download: site(path.join(dir, "download")), bundled: site(path.join(dir, "bundled")), liveDefault: site(path.join(dir, "livedefault")), mapSettings: site(path.join(dir, "mapsettings")), ingame: site(path.join(dir, "ingame")), textOn: site(path.join(dir, "texton")), textOff: site(path.join(dir, "textoff"), false), textApp: site(path.join(dir, "textapp"), false) } };
  writeWow(ctx.site.cli.wow);

  let result = { failed: 1, seconds: 0, fast: [] };
  try {
    result = await runChecks(checks, ctx);
  } finally {
    if ((await ctx.app?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.grind?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.band?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.full?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.trades?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.sales?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.gatherer?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.straddle?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.coin?.close().catch(() => null)) === 3) ctx.breach = true;
    if ((await ctx.plan?.close().catch(() => null)) === 3) ctx.breach = true;
    website.server.close();
    if (ctx.keep || result.failed) console.log(`files kept in ${dir}`);
    else removeFolder(dir);
  }
  console.log(`e2e: ${checks.length} checks, ${result.failed} failed, checks ${result.seconds.toFixed(1)}s, build ${buildSeconds.toFixed(1)}s`);
  if (ctx.breach) {
    console.log("THE LAUNCHER EXITED 3: a window of the app was found on the desktop in use");
    process.exit(3);
  }
  const overBudget = given["fast-budget"] !== undefined && overFastBudget(result.fast, Number(given["fast-budget"]));
  process.exit(result.failed || overBudget ? 1 : 0);
}

await main();
