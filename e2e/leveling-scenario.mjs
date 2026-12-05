// An invented character for the Leveling tab and the level estimates: three sessions that climb from level 10 to 18.

import fs from "node:fs";
import path from "node:path";
import { ELWYNN, WESTFALL, savedVariables, savedVariablesPath } from "./scenario.mjs";

/** The XP each level needs to reach the next, as `NEED` in the companion's overview.rs, for levels 10 to 18. */
export const NEED = { 10: 7600, 11: 8800, 12: 10100, 13: 11400, 14: 12900, 15: 14400, 16: 16000, 17: 17700, 18: 19400 };

export const KILLS = 30;
export const KILL_EVERY = 40;
/** The XP of each kill of a level. */
export const amountOf = (level) => Math.round(NEED[level] / KILLS);
const DAY = 86400;
const REDRIDGE = 1433;

/**
 * Level-Lane starts level 10 six days before `now`, with 1200 s on each level, 30 kills of equal XP each:
 * - session 1 (6 days back): all of level 10, all of 11, half of 12;
 * - session 2 (3 days back): the rest of 12, all of 13 and 14 and half of 15;
 * - session 3 (1 day back): the rest of 15, all of 16 and 17, 10 kills of level 18, and 800 rested XP at logout.
 * Levels 13, 14 and 16 hold two AFK stretches of 120 s each (240 s of 1200). Levels 11 to 17 are complete.
 * Each level's kills by their index k: 0 to 2 gray, 3 to 8 green, 9 to 20 yellow, 21 to 26 orange, 27 to 29 red.
 * Every ST line records a trivial range of TRIVIAL_RANGE except the one at the ding to 18, which records none.
 * The buffs: the XP food (FOOD_POINTS percent) is on from the first kill of level 16 to 1 s after the first kill of
 * level 17; a Boosted Rest gain marks a camp tent top-up on levels 13 and 17 (level 18 holds one already on at log-in,
 * which is no top-up); level 14 holds one camp visit of CAMP_SECONDS and level 16 a visit the addon continued from an
 * earlier log-in; Well Rested is on at the end. Session 3's XO line also reports the food reminder off, the camp
 * reminder on, and "near" as when to remind.
 */
export const LEVELER = { name: "Level-Lane", account: "E2ELEVEL", class: "WARRIOR", race: "Human" };

/** Kill `k` of a level is of this colour (0 gray to 4 red) to the player. */
export const bandOfKill = (k) => (k < 3 ? 0 : k < 9 ? 1 : k < 21 ? 2 : k < 27 ? 3 : 4);

/** How many levels below the player a mob stays green, as the fixture's ST lines record it. */
export const TRIVIAL_RANGE = 5;
const MOB_LEVEL_OVER = [-TRIVIAL_RANGE - 3, -TRIVIAL_RANGE, 0, 3, 5];
export const npcOf = (level, band) => 1000 + level * 10 + band;
const mobLevel = (level, band) => level + MOB_LEVEL_OVER[band];

/** Seconds of combat of each kill: kills 2 and 3 are one fight of 10 s, kill 7 is a party member's and has none. */
export const FIGHT_SECONDS = 6;
export const SHARED_FIGHT = 10;
export const PARTY_KILL = 7;

/** Where each level is played: the zone, as the check expects it. */
export const ZONES = [
  { from: 15, map: REDRIDGE, name: "Redridge Mountains", sub: "Lakeshire" },
  { from: 13, map: WESTFALL, name: "Westfall", sub: "Sentinel Hill" },
  { from: 0, map: ELWYNN, name: "Elwynn Forest", sub: "Goldshire" },
];
const zoneOf = (level) => ZONES.find((z) => level >= z.from);

const questInfo = (id, level, group = 0) => ["QI", id, level, 0, 7, 0, group, 0, 0, ""];
const teleport = (kind) => ["TE", kind, 8690, kind === "i" ? 6948 : "", ELWYNN, 0.4, 0.5, ELWYNN, 0.6, 0.6, 10, 10, "cast"];

/** Spell ids of build 1.60.1.71139 the buff lines record. */
export const FOOD = 1243969;
export const BOOSTED_REST = 1229451;
export const WELL_RESTED = 1225478;
const CAMPFIRE = 818;
/** The XP food's boost in percent, as its gain line records it. */
export const FOOD_POINTS = 5;
const FOOD_SECONDS_17 = 1200;
export const CAMP_SECONDS = 120;
const boostedRest = ["A", 1, BOOSTED_REST, 1, 3600, "", "", ""];

/** Lines at kill `k` of a level, as [seconds after the kill, ...line]. */
export const EXTRA = {
  11: {
    0: [[0, "XR", 20]],
    1: [[0, "XR", 20]],
    2: [[0, "XR", 20]],
    4: [[2, ...teleport("i")]],
    5: [[2, ...questInfo(1001, 13)], [2, ...questInfo(1002, 8)], [3, ...questInfo(1003, 11)], [3, ...questInfo(1004, 14, 5)]],
    6: [[4, "Q", 3, 1002]],
    14: [[2, ...teleport("i")]],
    20: [[2, ...teleport("s")]],
  },
  12: { 0: [[2, ...questInfo(1001, 13)]] },
  13: { 1: [[1, ...boostedRest]], 7: [[3, "D"], [33, "U"]] },
  14: {
    2: [[1, "CP", 1, CAMPFIRE, 0]],
    4: [[1, "CP", 0, CAMP_SECONDS]],
    9: [[1, "GP", 1, 3]],
    19: [[1, "GP", 0, 1]],
  },
  16: {
    0: [[1, "A", 1, FOOD, 1, 3600, "", "", FOOD_POINTS]],
    3: [[2, ...questInfo(1010, 18)]],
    4: [[2, "MO", 1, 458, 12, 0, ""]],
    5: [[4, "Q", 3, 1010]],
    6: [[12, "MO", 0, 458, 12, 90]],
    10: [[1, "CP", 1, CAMPFIRE, 1]],
    15: [[2, ...teleport("i")]],
  },
  17: {
    0: [[0, "XR", 33], [1, "A", 0, FOOD, FOOD_SECONDS_17]],
    1: [[1, ...boostedRest]],
    3: [[2, "T", 1, ELWYNN, 0.4, 0.5]],
    5: [[12, "T", 0, ELWYNN, 0.5, 0.6, 90]],
  },
  18: { 5: [[1, "A", 1, WELL_RESTED, 1, 0, "", "", ""]], 6: [[1, "A", 1, BOOSTED_REST, 1, 3600, "", "s", ""]] },
};

export const levelerSessions = (now = Math.floor(Date.now() / 1000)) => {
  const sessions = [];
  const seen = new Set();
  let session = null;
  let t = 0;
  const open = (back, level, kills, n) => {
    session = { start: now - back * DAY, lines: [] };
    t = 0;
    const xp = kills * amountOf(level);
    const zone = zoneOf(level);
    session.lines.push([0, "S", "1.15.8", LEVELER.class, LEVELER.race, level, "Alliance", "0.9.0", 1, "Forever", 1, 11508, xp, NEED[level], 12345, 60]);
    session.lines.push([0, "ST", level, 12345, 20, 20, 20, 20, 20, 100, 400 + 15 * level, 100, level + 6, TRIVIAL_RANGE]);
    session.lines.push([1, "Z", zone.map, 0, "none", 0, zone.name, zone.sub]);
    session.lines.push([2, "GR", "normal", 1]);
    session.lines.push(n === 2 ? [3, "HB", "Stormwind City", "s"] : [3, "HB", "Goldshire", ""]);
    session.lines.push(n === 2 ? [3, "QT", 3, 4200] : [3, "QT", 1, 300]);
    session.lines.push(n === 2 ? [4, "XO", 1, "hour", 10, 1, 0, 1, 100, 0, 1, "near"] : [4, "XO", 1, "quarter", 4, 1, 1, 1, 0]);
    sessions.push(session);
  };
  const run = (level, from, to, { afk = false } = {}) => {
    for (let k = from; k < to; k++) {
      t += KILL_EVERY;
      const band = bandOfKill(k);
      const npc = npcOf(level, band);
      if (!seen.has(npc)) {
        seen.add(npc);
        session.lines.push([t - 7, "NS", npc, mobLevel(level, band), "normal", "Beast", 1, "Wolf", 1, 2, ELWYNN, 3, 4]);
      }
      if (k !== PARTY_KILL && k !== 3) session.lines.push([t - 6, "F", 1]);
      session.lines.push([t, "K", npc, k === PARTY_KILL ? 0 : 1]);
      session.lines.push([t, "X", amountOf(level), amountOf(level) * (k + 1), NEED[level], "k", npc]);
      if (k !== PARTY_KILL && k !== 2) session.lines.push([t, "F", 0, k === 3 ? SHARED_FIGHT : FIGHT_SECONDS]);
      for (const [after, ...line] of EXTRA[level]?.[k] ?? []) session.lines.push([t + after, ...line]);
      if (afk && k === 5) session.lines.push([t + 1, "AFK", 1]);
      if (afk && k === 8) session.lines.push([t + 1, "AFK", 0]);
      if (afk && k === 18) session.lines.push([t + 1, "AFK", 1]);
      if (afk && k === 21) session.lines.push([t + 1, "AFK", 0]);
    }
  };
  const ding = (level) => {
    const next = level + 1;
    session.lines.push([t + 1, "L", next]);
    session.lines.push([t + 1, "ST", next, 12345, 20, 20, 20, 20, 20, 100, 400 + 15 * next, 100, next + 6, next === 18 ? "" : TRIVIAL_RANGE]);
    const zone = zoneOf(next);
    if (zone !== zoneOf(level)) session.lines.push([t + 1, "Z", zone.map, 0, "none", 0, zone.name, zone.sub]);
  };
  const full = (level, opts) => {
    run(level, 0, KILLS, opts);
    ding(level);
  };
  const close = () => session.lines.sort((a, b) => a[0] - b[0]);

  open(6, 10, 0, 0);
  full(10);
  full(11);
  run(12, 0, 15);
  session.lines.push([t + 10, "ES"]);
  close();

  open(3, 12, 15, 1);
  run(12, 15, KILLS);
  ding(12);
  full(13, { afk: true });
  full(14, { afk: true });
  run(15, 0, 15);
  session.lines.push([t + 10, "ES"]);
  close();

  open(1, 15, 15, 2);
  run(15, 15, KILLS);
  ding(15);
  full(16, { afk: true });
  full(17);
  run(18, 0, 10);
  session.lines.push([t + 5, "RO", 800, NEED[18], 1]);
  session.lines.push([t + 10, "ES"]);
  close();
  return sessions;
};

/** Writes a World of Warcraft folder that holds Level-Lane alone. */
export function writeLeveler(wow, now) {
  const character = { name: LEVELER.name, account: LEVELER.account, sessions: levelerSessions(now) };
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}
