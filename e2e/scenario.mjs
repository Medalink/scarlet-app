// The invented recording every e2e lane starts from: two game accounts, two characters, three sessions, written as the
// SavedVariables files the Scarlet addon would leave in a World of Warcraft folder (Scarlet's docs/FORMAT.md).
// Nothing here is a real player's: the names, the times and every number are made up, and the same call writes the
// same bytes.
import fs from "node:fs";
import path from "node:path";
import zlib from "node:zlib";

export const ELWYNN = 1429;
export const WESTFALL = 1436;
export const GUILD = "Ember Guard";
const TEN_YEARS = 315360000;

const session = (start, lines) => ({ start, lines });

const hit = (pos, h) => [
  "DR", h.spell ?? "", h.amount, h.source ?? "", h.env ?? 0, pos, h.over ?? "", h.hp, 1800, h.before ?? 0, h.school ?? 1,
  h.kind ?? "", h.level ?? "", h.rank ?? "", h.race ?? "", h.guild ?? "", h.hits ?? "",
  h.event, h.type ?? "", h.absorbed ?? 0, h.resisted ?? 0, h.blocked ?? 0, h.flags ?? "", h.npc ?? "",
];

const walk = (from, map, points) => points.map(([x, y, facing], i) => [from + i * 5, "P", map, x, y, facing]);

export const CHARACTERS = [
  {
    name: "Testa-Fixture",
    account: "E2EONE",
    sessions: [
      session(1795000000, [
        [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 1200, 2800, 3500, 60],
        [0, "GR", "normal", 0],
        [0, "LM", "solo", "", "", 1, "s"],
        [0, "ST", 5, 3500, 26, 21, 24, 20, 21, 180, 220, 100, 8],
        [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
        [1, "SZ", ELWYNN, "Goldshire", 4210, 6580],
        [2, "GU", "s", GUILD, "Initiate", 0, 0],
        [3, "TP", 5400, 900],
        [10, "QN", 783, "A Threat Within"],
        [10, "Q", 1, 783],
        ...walk(12, ELWYNN, [[4210, 6580, 0], [4260, 6620, 14], [4320, 6660, 13], [4390, 6700, 13], [4450, 6760, 12], [4510, 6830, 12]]),
        [42, "W", "f", 310, 30, 2, "4,19"],
        [43, "N", 113, "Stonetusk Boar"],
        [43, "NS", 113, 5, "normal", "Beast", 1, "Boar", 5, 2, ELWYNN, 45, 68],
        [44, "F", 1],
        [46, "SN", 78, "Heroic Strike"],
        [46, "C", 78, ""],
        [52, "K", 113, 1],
        [52, "F", 0, 8],
        [52, "X", 95, 1295, 2800, "k", 113],
        [53, "LO", "c", 113, 3, "769x1,2589x2,2592x1", 0],
        [53, "IN", 769, "Chunk of Boar Meat"],
        [53, "O", 769, 1, 0, "", ""],
        [53, "I", 769, 1, "l", 113, 4],
        [53, "IN", 2589, "Linen Cloth"],
        [53, "O", 2589, 2, 0, "", ""],
        [53, "I", 2589, 2, "l", 113, 13],
        [53, "M", 37, 0, 3537],
        [53, "IQ", 769, 1],
        [53, "IQ", 2589, 1],
        [53, "RL", 1, 769],
        [53, "RW", "w", 769],
        [54, "IQ", 2592, 2],
        [54, "IQ", 4306, 3],
        [54, "LT", "x", "Fixture Stranger", 2592, 1],
        [54, "LT", "x", "Fixture Stranger", 4306, 1],
        [60, "N", 38, "Defias Thug"],
        [60, "NS", 38, 6, "normal", "Humanoid", 7, "", 0, 2, ELWYNN, 46, 69],
        [61, "F", 1],
        [70, "K", 38, 1],
        [70, "F", 0, 9],
        [70, "X", 110, 1405, 2800, "k", 38],
        [71, "LO", "c", 38, 1, "2589x1", 0],
        [71, "O", 2589, 1, 0, "", ""],
        [71, "I", 2589, 1, "l", 38, 13],
        [71, "M", 52, 0, 3589],
        ...walk(80, ELWYNN, [[4510, 6830, 4], [4450, 6760, 4], [4390, 6700, 5], [4320, 6660, 5], [4260, 6620, 6], [4210, 6580, 6]]),
        [110, "W", "f", 310, 30, 0, ""],
        [112, "QD", "c", 783, 197],
        [113, "Q", 2, 783, 1400, 250],
        [113, "X", 1400, 5, 3600, "q", 783],
        [113, "M", 250, 0, 3839],
        [113, "L", 6],
        [114, "ST", 6, 3839, 28, 22, 26, 20, 22, 190, 250, 100, 9],
        [120, "N", 54, "Corina Steele"],
        [120, "NI", "v", 54, "Corina Steele", "Stormwind", 1],
        [121, "I", 769, -1, "v", 54, 4],
        [121, "M", 4, 0, 3843],
        [129, "IN", 6948, "Hearthstone"],
        [129, "IN", 2592, "Wool Cloth"],
        [129, "QB", 1234, "783,100,200"],
        [129, "KT", 3, "1,2,3"],
        [129, "EB", "1429:5,1436:2,1411:1"],
        [129, "IS", "Blackfathom Deeps", 48, 1, TEN_YEARS, 1, 0, 0, 5, 1, 4, "s"],
        [129, "IS", "Gnomeregan", 90, 1, 60, 1, 0, 0, 5, 4, 4, "s"],
        [129, "IS", "Lord Kazzak", 12, "", TEN_YEARS, 1, 0, 2, "", "", "", "s"],
        [129, "AQ", "c", 2589, 125, 5400, 12, "", ""],
        [129, "AQ", "c", 2589, 150, 5000, 11, "", ""],
        [129, "SN", 2963, "Bolt of Linen Cloth"],
        [129, "IN", 2996, "Bolt of Linen Cloth"],
        [129, "RQ", 2963, 2996, 1, 1, "2589:2", 0, 1],
        [130, "BC", "b", "2589:3,6948:1"],
        [130, "BC", "w", "2589:20"],
        [130, "BC", "g", "2592:4"],
        [130, "BK", "a", 2, 123456],
        [130, "BK", "a", 1, 250000],
        [130, "RO", 0, 3600, 1],
        [130, "ES"],
      ]),
      session(1795090000, [
        [0, "S", "1.15.8", "WARRIOR", "Human", 6, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
        [0, "ST", 6, 3843, 28, 22, 26, 20, 22, 190, 250, 100, 9],
        [1, "Z", WESTFALL, 0, "none", 0, "Westfall", "Sentinel Hill"],
        [1, "SZ", WESTFALL, "Sentinel Hill", 5650, 4760],
        [3, "TP", 5540, 20],
        [4, "TY", 161, "Arms"],
        [4, "TY", 162, "Fury"],
        [4, "SN", 7001, "Improved Heroic Strike"],
        [4, "SN", 7002, "Deflection"],
        [4, "SN", 7003, "Overpower"],
        [4, "SN", 7004, "Slam"],
        [4, "SN", 7005, "Whirlwind"],
        [4, "SN", 7010, "Rampage"],
        [4, "SN", 7011, "Bloodthirst"],
        [4, "TV", 1, 1, 6, "a1b2c3d4"],
        [4, "TD", 1, 9001, 1020, 2130, 1, 3, 161, "9001:7001:3", "9002:0"],
        [4, "TD", 1, 9002, 1020, 2730, 0, 2, 161, "9002:7002:2", ""],
        [4, "TD", 1, 9003, 1620, 2730, 0, 1, 161, "9003:7003:1", ""],
        [4, "TD", 1, 9004, 2820, 33300, 2, 1, 161, "9004:7004:1,9005:7005:1", ""],
        [4, "TD", 1, 9010, 5020, 2130, 0, 1, 162, "9010:7010:1", "9011:0"],
        [4, "TD", 1, 9011, 5620, 3330, 0, 2, 162, "9011:7011:2", ""],
        [5, "TG", "s", 1, 1, "", "", 1, "161:3:0,162:0:3", 0, 1, 1, ""],
        [5, "TA", 1, 9001, 9001, 1, "", 3, 7001, 161, "s"],
        [5, "TA", 1, 9002, 9002, 2, "", 2, 7002, 161, "s"],
        [6, "TA", 1, 9001, 9001, 2, 1, 3, 7001, 161, "c"],
        [6, "SN", 1225499, "Gourmand"],
        [6, "SN", 1249519, "Well Fed"],
        [6, "LB", 2, 2, 0, 2, 65, 0, 0, 0, "s"],
        [6, "LE", 1189, 110313, 136867, 1225499, 1, 3, "Increases the duration of beneficial effects from eating food by 33%."],
        [6, "LE", 1189, 110313, 136867, 1225499, 2, 3, "Increases the duration of beneficial effects from eating food by 67%."],
        [6, "LE", 1189, 110313, 136867, 1225499, 3, 3, "Increases the duration of beneficial effects from eating food by 100%."],
        [7, "A", 1, 1249519, 1, 900, 1, ""],
        [8, "LN", 1189, 110313, 136867, 1, 0, 1, 3, 1225499, "c", ""],
        [9, "A", 1, 1249519, 1, 1200, 1, ""],
        ...walk(8, WESTFALL, [[5650, 4760, 8], [5600, 4820, 8], [5540, 4890, 9], [5480, 4960, 9], [5420, 5040, 9]]),
        [30, "W", "f", 260, 25, 1, "11"],
        [31, "N", 115, "Harvest Reaper"],
        [31, "NS", 115, 12, "normal", "Mechanical", 9, "", 0, 2, WESTFALL, 54, 50],
        [32, "F", 1],
        [38, "SN", 5101, "Reaper Slam"],
        [38, "SN", 5102, "Rust Bleed"],
        [39, "D"],
        [39, "DL", WESTFALL, 5420, 5040],
        [39, ...hit(1, { spell: 5101, amount: 412, source: "Harvest Reaper", over: 37, hp: 0, kind: "c", level: 12, rank: "elite", hits: 7, event: "SPELL_DAMAGE", flags: "ad", npc: 115 })],
        [39, ...hit(2, { spell: "?", amount: 88, source: "Harvest Reaper", hp: 412, before: 1, event: "SWING_DAMAGE" })],
        [39, ...hit(3, { spell: 5101, amount: 150, source: "Harvest Reaper", hp: 500, before: 3, event: "SPELL_DAMAGE", absorbed: 55 })],
        [39, ...hit(4, { amount: 61, source: "Defias Thug", hp: 650, before: 4, event: "RANGE_DAMAGE" })],
        [39, ...hit(5, { spell: 5102, amount: 20, source: "Harvest Reaper", hp: 711, before: 5, event: "SPELL_PERIODIC_DAMAGE", resisted: 7, blocked: 3 })],
        [39, ...hit(6, { amount: 74, source: "Harvest Reaper", hp: 731, before: 6, event: "SWING_DAMAGE" })],
        [39, ...hit(7, { amount: 70, source: "Harvest Reaper", hp: 805, before: 8, event: "SWING_DAMAGE" })],
        [39, "F", 0, 7],
        [45, "R"],
        [90, "U"],
        ...walk(95, WESTFALL, [[5420, 5040, 0], [5480, 4960, 1], [5540, 4890, 1], [5600, 4820, 0], [5650, 4760, 0]]),
        [118, "D"],
        [118, "DL", WESTFALL, 5650, 4760],
        [118, ...hit(1, { amount: 640, env: 1, over: 12, hp: 0, event: "ENVIRONMENTAL_DAMAGE", type: "Falling", hits: 2, flags: "a" })],
        [118, ...hit(2, { amount: 35, source: "Harvest Reaper", hp: 640, before: 2, event: "SWING_DAMAGE" })],
        [119, "R"],
        [120, "W", "f", 260, 25, 0, ""],
        [124, "U"],
        [125, "BC", "b", "2589:3,6948:1"],
        [125, "RO", 0, 3600, 0],
        [125, "ES"],
      ]),
    ],
  },
  {
    name: "Probe-Lane",
    account: "E2ETWO",
    sessions: [
      session(1795180000, [
        [0, "S", "1.15.8", "MAGE", "Gnome", 3, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 300, 1400, 120, 60],
        [0, "ST", 3, 120, 15, 18, 17, 26, 24, 40, 90, 180, 4],
        [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Northshire Valley"],
        [1, "SZ", ELWYNN, "Northshire Valley", 4840, 4180],
        [3, "TP", 1300, 400],
        ...walk(5, ELWYNN, [[4840, 4180, 0], [4880, 4130, 15], [4930, 4090, 15], [4990, 4060, 14]]),
        [25, "W", "f", 190, 20, 0, ""],
        [26, "N", 6, "Kobold Vermin"],
        [26, "NS", 6, 2, "normal", "Humanoid", 7, "", 0, 2, ELWYNN, 49, 40],
        [27, "F", 1],
        [28, "SN", 133, "Fireball"],
        [28, "C", 133, 1.5],
        [31, "K", 6, 1],
        [31, "F", 0, 4],
        [31, "X", 60, 360, 1400, "k", 6],
        [32, "M", 9, 0, 129],
        ...[34, 35].flatMap((at) => [
          [at, "D"],
          [at, "DL", ELWYNN, 4990, 4060],
        ]),
        ...[35, 36].flatMap((at) => [
          [at, "DR", 133, 15, "Kobold Vermin", 0, 1, 3, 0, 120, 0, 4],
          [at, "DR", "", 9, "Kobold Vermin", 0, 2, "", 15, 120, 3, 4],
          [at, "DR", "", 7, "Kobold Vermin", 0, 3, "", 24, 120, 5, 4],
        ]),
        [39, "IN", 6948, "Hearthstone"],
        [40, "BC", "b", "6948:1"],
        [40, "IN", 2592, "Wool Cloth"],
        [40, "BC", "w", "2589:5"],
        [40, "BC", "g", "2592:7"],
        [40, "BK", "a", 2, 50000],
        [40, "BK", "a", 1, 987654],
        [40, "GU", "s", GUILD, "Initiate", 0, 0],
        [40, "RO", 0, 1400, 0],
        [40, "ES"],
      ]),
    ],
  },
];

const GRIND_START = new Date(2026, 10, 13, 12).getTime() / 1000;
const GRIND_DAY = 86400;
const GRIND_RUN = 1500;
const ALT_RUN = 1200;
const ALT_OFFSET = 600;

const grindSession = (n, { offset = 0, run = GRIND_RUN } = {}) => {
  const kills = Array.from({ length: 10 }, (_, k) => [100 * (k + 1), [["K", 6, 1], ["X", 50 * (n + 1), 360, 1400, "k", 6]]]).flatMap(([at, rows]) => rows.map((row) => [at, ...row]));
  const death = n % 2 ? [[200, "D"], [200, "DL", ELWYNN, 4990, 4060], [210, "R"]] : [];
  return session(GRIND_START + offset + n * GRIND_DAY, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...kills,
    ...death,
    [run, "ES"],
  ]);
};

/** A character that played six runs of 25 minutes on six days, each earning more experience an hour than the last. */
export const GRIND = { name: "Grind-Lane", account: "E2EGRIND", sessions: Array.from({ length: 6 }, (_, n) => grindSession(n)) };

/** A second character that played 20 minutes on each of the same six days, starting 10 minutes into the run of `GRIND`. */
export const ALT = { name: "Alt-Lane", account: "E2EALT", sessions: Array.from({ length: 6 }, (_, n) => grindSession(n, { offset: ALT_OFFSET, run: ALT_RUN })) };

const SQUARE_MAP = 1463;
export const IRONFORGE = 1455;
export const FOLDER_MAP = 7777;
const SHEET_START = 1795600000;
const SHEET_RUN = 170;

const sheetSession = (day, map, area, points) =>
  session(SHEET_START + day * GRIND_DAY, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3500, 60],
    [1, "Z", map, 0, "none", 0, area, area],
    ...walk(2, map, points),
    [SHEET_RUN, "ES"],
  ]);

const longWalk = Array.from({ length: 30 }, (_, i) => [2000 + i * 180, 7500 - i * 130 + (i % 2) * 60, i % 16]);
const tallWalk = Array.from({ length: 30 }, (_, i) => [4800 + (i % 2) * 400, 300 + i * 324, i % 16]);
const shortWalk = (x, y) => Array.from({ length: 5 }, (_, i) => [x + i * 20, y + i * 15, i]);

const BAND_START = new Date(2026, 10, 16, 12).getTime() / 1000;
const BAND_XP_PER_KILL = 300;

/** The players of the first band session: [name, class, joined at, friend, guild]. The last is the account's own character. */
export const BAND_MATES = [
  ["Ila-Sampler", "", 20, 0, 0],
  ["Kesh-Dummer", "DRUID", 40, 0, 0],
  ["Pell-Example", "SHAMAN", 60, 0, 0],
  ["Juno-Stubbs", "HUNTER", 80, 0, 0],
  ["Vexa-Fixton", "WARLOCK", 100, 0, 0],
  ["Dorn-Mockley", "PALADIN", 120, 0, 0],
  ["Arlo-Testwick", "ROGUE", 300, 1, 0],
  ["Nima-Samplet", "PRIEST", 320, 0, 1],
  ["Cap-Lane", "WARRIOR", 20, 0, 0],
];

const bandSession = (day, { offset = 0, run = GRIND_RUN, level = 20, kills = 0, route = null, coin = [], mates = [], elwynnFrom = 1 }) => {
  const rows = Array.from({ length: kills }, (_, k) => [100 * (k + 1), [["K", 6, 1], ["X", BAND_XP_PER_KILL, 360, 1400, "k", 6]]]).flatMap(([at, row]) => row.map((r) => [at, ...r]));
  const lines = [
    ...(route ? walk(2, ELWYNN, route) : []),
    ...(mates.length ? [[5, "GP", 1, 9]] : []),
    ...mates.flatMap(([name, cls, at, friend, guild]) => [
      [at - 1, "GL", "m", name, "d", 0, 0, "", guild, friend, level, cls, 1],
      [at, "GM", 1, name],
    ]),
    ...rows,
    ...(route && kills ? [[600, "L", level + 1]] : []),
    ...coin.map(([at, delta], i) => [at, "M", delta, "", 100000 + coin.slice(0, i + 1).reduce((a, [, d]) => a + d, 0)]),
  ].sort((a, b) => a[0] - b[0]);
  return session(BAND_START + offset + day * GRIND_DAY, [
    [0, "S", "1.15.8", "WARRIOR", "Human", level, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 100000, 60],
    ...(elwynnFrom > 1 ? [[1, "Z", FOLDER_MAP, 0, "none", 0, "Folder Land", "Folder Land"]] : []),
    [elwynnFrom, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...lines,
    [run, "ES"],
  ].sort((a, b) => a[0] - b[0]));
};

/**
 * A character at level 20 with two sessions that earn experience: a long route on Elwynn with eight other players, one
 * of them a friend, one a guild mate and one of the account's own characters, and a day shared with `CAP`.
 */
export const BAND = {
  name: "Band-Lane",
  account: "E2EBAND",
  sessions: [bandSession(0, { kills: 10, route: longWalk, mates: BAND_MATES }), bandSession(1, { kills: 10 })],
};

/**
 * A character at the level cap with three sessions that earn money: 20 minutes on the day it shares with `BAND`, a
 * gain with no route that spends its first 1000 seconds on a map with no dark sheet, and a loss on a short route.
 */
export const CAP = {
  name: "Cap-Lane",
  account: "E2ECAP",
  sessions: [
    bandSession(1, { offset: ALT_OFFSET, run: ALT_RUN, level: 60, coin: [[300, 24000]] }),
    bandSession(2, { level: 60, coin: [[300, 40000], [700, 13700], [900, -12350]], elwynnFrom: 1000 }),
    bandSession(3, { level: 60, route: shortWalk(4210, 6580), coin: [[300, 5000], [900, -45000]] }),
  ],
};

/** Writes a World of Warcraft folder that holds `BAND` and `CAP`. */
export function writeBand(wow) {
  for (const character of [BAND, CAP]) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/**
 * A character with a long route on Elwynn, a short one there, a short one on a square continent map, a short one on a
 * map that has no dark sheet, one in the corner of Elwynn, and one as tall as its map on Elwynn, on the square map and
 * in Ironforge, whose sheet has no land drawn around it.
 */
export const SHEETS = {
  name: "Sheet-Lane",
  account: "E2ESHEET",
  sessions: [
    sheetSession(0, ELWYNN, "Elwynn Forest", longWalk),
    sheetSession(1, ELWYNN, "Elwynn Forest", shortWalk(4210, 6580)),
    sheetSession(2, SQUARE_MAP, "Square Land", shortWalk(5000, 5000)),
    sheetSession(3, FOLDER_MAP, "Folder Land", shortWalk(3000, 4000)),
    sheetSession(4, ELWYNN, "Elwynn Forest", shortWalk(100, 100)),
    sheetSession(5, ELWYNN, "Elwynn Forest", tallWalk),
    sheetSession(6, SQUARE_MAP, "Square Land", tallWalk),
    sheetSession(7, IRONFORGE, "Ironforge", tallWalk),
  ],
};

/** The `from` and `to` of a session of `SHEETS`, in milliseconds. */
export const sheetSpan = (n) => [(SHEET_START + n * GRIND_DAY) * 1000, (SHEET_START + n * GRIND_DAY + SHEET_RUN) * 1000];

const crcOf = (bytes) => {
  const crc = zlib.crc32(bytes);
  const out = Buffer.alloc(4);
  out.writeUInt32BE(crc);
  return out;
};

const pngChunk = (type, data) => {
  const body = Buffer.concat([Buffer.from(type), data]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(data.length);
  return Buffer.concat([size, body, crcOf(body)]);
};

/** A 96 by 64 picture in a gradient, as a PNG. */
export function gradientPng() {
  const rows = Buffer.alloc(64 * (1 + 96 * 3));
  for (let y = 0; y < 64; y++) {
    for (let x = 0; x < 96; x++) {
      const at = y * (1 + 96 * 3) + 1 + x * 3;
      rows[at] = 60 + x;
      rows[at + 1] = 90 + y * 2;
      rows[at + 2] = 70;
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(96, 0);
  head.writeUInt32BE(64, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", head), pngChunk("IDAT", zlib.deflateSync(rows)), pngChunk("IEND", Buffer.alloc(0))]);
}

/** Writes a World of Warcraft folder that holds `SHEETS` alone, and the `maps` folder next to `out` with a picture of `FOLDER_MAP`. */
export function writeSheets(wow, out) {
  const maps = path.join(path.dirname(out), "maps");
  fs.mkdirSync(maps, { recursive: true });
  fs.writeFileSync(path.join(maps, `${FOLDER_MAP}.png`), gradientPng());
  fs.writeFileSync(path.join(maps, "index.json"), JSON.stringify({ maps: [{ id: FOLDER_MAP, name: "Folder Land", file: `${FOLDER_MAP}.png` }] }));
  const file = savedVariablesPath(wow, SHEETS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(SHEETS, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const INSTANCE_START = 1795800000;

/** A character with one run on Elwynn that steps into an instance, fights and loots there (no position is recorded inside), and walks on after. */
export const INSTANCED = {
  name: "Instance-Lane",
  account: "E2EINST",
  sessions: [
    session(INSTANCE_START, [
      [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3500, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      ...walk(2, ELWYNN, shortWalk(4210, 6580)),
      [30, "F", 1],
      [31, "O", 2589, 1, 0, "", ""],
      [40, "Z", 1581, 36, "party", 1, "The Deadmines", "The Deadmines"],
      [41, "F", 1],
      [42, "O", 2592, 1, 0, "", ""],
      [60, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      ...walk(70, ELWYNN, shortWalk(4400, 6700)),
      [100, "F", 1],
      [110, "ES"],
    ]),
  ],
};

/** Writes a World of Warcraft folder that holds `INSTANCED`. */
export function writeInstanced(wow) {
  const file = savedVariablesPath(wow, INSTANCED);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(INSTANCED, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const DELVE_START = 1795700000;
export const DEADMINES = 9036;
const FLOOR_TILES = 12;
const FILLER_HALLS = 30;

const deadminesSession = (day, full) => {
  const spot = (npc, x, y, z = 150) => ["KP", npc, DEADMINES, x, y, z];
  const kill = (npc, key, x, y) => [["K", npc, 1, key], spot(npc, x, y)];
  const inside = full
    ? [
        ["N", 1000, "Defias Pillager"],
        ["NS", 1000, 12, "normal", "Humanoid"],
        ["N", 1001, "Defias Miner"],
        ["NS", 1001, 11, "normal", "Humanoid"],
        ["N", 2001, "Foreman Ashgrove"],
        ["N", 2002, "Gearwright Mox"],
        ["IN", 5001, "Rusted Cutlass"],
        ["IQ", 5001, 1],
        ["IN", 5002, "Ashgrove's Mallet"],
        ["IQ", 5002, 3],
        ...kill(1000, "a1", 10000, 8000),
        ["LO", "c", 1000, 2, "5001x1,mx12", 0, "a1"],
        ...kill(1000, "a2", 10000, 8000),
        ...kill(1000, "a3", 10400, 8400),
        ...kill(1001, "b1", 10200, 8200),
        ...kill(1001, "b2", 10300, 8100),
        ...kill(1000, "a4", 30000, 9000),
        ["E", 1, 2001, 1, 5, "Foreman Ashgrove"],
        ...kill(2001, "c1", 10100, 8300),
        ["E", 0, 2001, 1, 95],
        ["B", 2001, "Foreman Ashgrove"],
        ["EL", 2001, 5002, 1, "Delve-Lane", "WARRIOR"],
        ["E", 1, 2002, 1, 5, "Gearwright Mox"],
        ["E", 0, 2002, 0, 40],
        ["D"],
      ]
    : [
        ...kill(1000, "d1", 10000, 8000),
        ["E", 1, 2002, 1, 5, "Gearwright Mox"],
        ...kill(2002, "d2", 10050, 8050),
        ["E", 0, 2002, 1, 70],
        ["B", 2002, "Gearwright Mox"],
      ];
  let at = 100;
  return session(DELVE_START + day * GRIND_DAY, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [60, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [61, "GP", 1, 5],
    ...inside.map((row) => [at++, ...row]),
    [at + 20, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [at + 30, "ES"],
  ]);
};

/** A character with two runs of an invented dungeon, kills recorded with places (some outside its minimap floor), three bosses and loot. */
export const DELVE = { name: "Delve-Lane", account: "E2EDELVE", sessions: [deadminesSession(0, true), deadminesSession(1, false)] };

const DELVE_FLOOR_YARDS = [16100, 16000, 300];
const stem = (kind, floor, n) => `${kind}${floor}t${String(n).padStart(2, "0")}`;

const lines = (...rows) => rows.join("\n") + "\n";

const floorTiles = (kind, floor) => Array.from({ length: FLOOR_TILES }, (_, n) => `"${stem(kind, floor, n)}"`).join(", ");

/** A 256 by 256 uncompressed 24-bit TGA with a grid and a gradient that differ per tile. */
export function tilePicture(seed) {
  const size = 256;
  const head = Buffer.alloc(18);
  head[2] = 2;
  head.writeUInt16LE(size, 12);
  head.writeUInt16LE(size, 14);
  head[16] = 24;
  head[17] = 0x20;
  const body = Buffer.alloc(size * size * 3);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const at = (y * size + x) * 3;
      const line = x % 64 === 0 || y % 64 === 0;
      const level = line ? 235 : 60 + ((x * 3 + y * 2 + seed * 17) % 120);
      body[at] = level;
      body[at + 1] = line ? 230 : level - 20;
      body[at + 2] = line ? 225 : level - 40;
    }
  }
  return Buffer.concat([head, body]);
}

/**
 * Writes a World of Warcraft folder that holds `DELVE` and an invented OpenMap: a dungeon with a drawn floor that has
 * no yards and a minimap floor that has them, boss pins on both, and a second dungeon `DELVE` never entered.
 */
export function writeDungeons(wow) {
  const file = savedVariablesPath(wow, DELVE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(DELVE, null));
  const addons = path.join(wow, "_forever_", "Interface", "AddOns");
  fs.mkdirSync(path.join(addons, "Scarlet"), { recursive: true });
  const map = path.join(addons, "OpenMap");
  const data = path.join(map, "Data", "Forever");
  const art = path.join(map, "Media", "Textures", "Forever");
  for (const dir of [data, path.join(art, "MapZones"), path.join(art, "MapDungeonDrawn"), path.join(art, "MapDungeonMinimap")]) fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(map, "OpenMap.toc"), lines("## Title: OpenMap", "## Version: 9.9.9", "Data\\Forever\\ZoneArt.lua"));
  fs.writeFileSync(path.join(data, "ZoneArt.lua"), lines("local _, ns = ...", "ns.MapZoneArt = {}"));
  fs.writeFileSync(
    path.join(data, "Places.lua"),
    lines(
      "local _, ns = ...",
      "ns.MapPlaces = {",
      '  instances = { { "Eastern Kingdoms", 0, 1, {',
      `    { ${DEADMINES}, "The Deadmines", false, 10, 20 },`,
      '    { 33, "Shadowfang Keep", false, 14, 24 },',
      ...Array.from({ length: FILLER_HALLS }, (_, n) => `    { ${900 + n}, "Fixture Hall ${n + 1}", false, ${30 + n}, ${40 + n} },`),
      "  } } },",
      "  bosses = {",
      `    [${DEADMINES}] = { "Foreman Ashgrove", "Gearwright Mox", "Captain Vane" },`,
      '    [33] = { "Baron Hollow" },',
      "  },",
      "}",
    ),
  );
  fs.writeFileSync(
    path.join(data, "DungeonDrawn.lua"),
    lines("local _, ns = ...", "ns.MapDungeonDrawn = {", `  [${DEADMINES}] = { { name = "Upper Mine", credit = "Invented floor", tiles = { ${floorTiles("dd", 1)} } } },`, "}"),
  );
  fs.writeFileSync(
    path.join(data, "DungeonMinimap.lua"),
    lines(
      "local _, ns = ...",
      "ns.MapDungeonMinimap = {",
      `  [${DEADMINES}] = { { name = "Foundry", yards = { ${DELVE_FLOOR_YARDS.join(", ")} }, tiles = { ${floorTiles("mm", 2)} } } },`,
      "}",
    ),
  );
  fs.writeFileSync(
    path.join(data, "DungeonBosses.lua"),
    lines(
      "local _, ns = ...",
      "ns.MapDungeonBosses = {",
      `  [${DEADMINES}] = { ["Foreman Ashgrove"] = { 1, 0.3, 0.4 }, ["Gearwright Mox"] = { 1, 0.7, 0.6 } },`,
      `  ["minimap:${DEADMINES}"] = { ["Captain Vane"] = { 1, 0.5, 0.2 } },`,
      "}",
    ),
  );
  for (const [kind, dir, floor] of [["dd", "MapDungeonDrawn", 1], ["mm", "MapDungeonMinimap", 2]]) {
    for (let n = 0; n < FLOOR_TILES; n++) fs.writeFileSync(path.join(art, dir, `${stem(kind, floor, n)}.tga`), tilePicture(floor * 20 + n));
  }
  return wow;
}

export const GNOMEREGAN = 90;

/**
 * Kill places in Gnomeregan (map 90, five levels in `app/maps-dark/instances/plans.json`), in world yards. The levels
 * each belongs to are `levelsOf` those plans. `z` is absent for a place recorded without a height.
 */
export const PLAN_SPOTS = {
  slime: { npc: 3001, name: "Irradiated Slime", x: -500, y: 300, z: -160, kills: 3 },
  leper: { npc: 3002, name: "Leper Gnome", x: -500, y: 300, z: -250, kills: 2 },
  agent: { npc: 3003, name: "Dark Iron Agent", x: -400, y: 200, kills: 2 },
  above: { npc: 3001, name: "Irradiated Slime", x: -450, y: 250, z: -100, kills: 1 },
  outside: { npc: 3001, name: "Irradiated Slime", x: 0, y: 0, z: -160, kills: 1 },
  grubbis: { npc: 4001, name: "Grubbis", x: -600, y: 200, z: -195, kills: 1, boss: true },
  thermaplugg: { npc: 4002, name: "Mekgineer Thermaplugg", x: -700, y: 600, z: -330, kills: 1, boss: true },
};

const PLAN_START = 1795700000 + 6 * 86400;

const plansSession = () => {
  const kill = (s, key) => [["K", s.npc, 1, key], ["KP", s.npc, GNOMEREGAN, s.x * 10, s.y * 10, ...(s.z == null ? [] : [s.z * 10])]];
  const kills = (s) => Array.from({ length: s.kills }, (_, i) => kill(s, `${s.npc}-${s.x}-${i}`)).flat();
  const boss = (s) => [["E", 1, s.npc, 1, 5, s.name], ...kills(s), ["E", 0, s.npc, 1, 95], ["B", s.npc, s.name]];
  const { slime, leper, agent, above, outside, grubbis, thermaplugg } = PLAN_SPOTS;
  const named = Object.values(PLAN_SPOTS).map((s) => ["N", s.npc, s.name]);
  const inside = [
    ...named,
    ...kills(slime),
    ...kills(leper),
    ...kills(agent),
    ...kills(above),
    ...kills(outside),
    ...boss(grubbis),
    ...boss(thermaplugg),
    ["E", 1, 4003, 1, 5, "Electrocutioner 6000"],
    ["K", 4003, 1, "e1"],
    ["E", 0, 4003, 1, 95],
    ["B", 4003, "Electrocutioner 6000"],
    ["E", 1, 4004, 1, 5, "Test Boss Unplaced"],
    ["K", 4004, 1, "u1"],
    ["E", 0, 4004, 1, 95],
    ["B", 4004, "Test Boss Unplaced"],
  ];
  let at = 100;
  return session(PLAN_START, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [60, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [61, "GP", 1, 5],
    [62, "N", 1000, "Defias Pillager"],
    [63, "K", 1000, 1, "m1"],
    [64, "KP", 1000, DEADMINES, 10000, 8000, 1500],
    [90, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [95, "Z", 1581, GNOMEREGAN, "party", 1, "Gnomeregan", "Gnomeregan"],
    [96, "GP", 1, 5],
    ...inside.map((row) => [at++, ...row]),
    [at + 20, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [at + 30, "ES"],
  ]);
};

/** A character with kills in Gnomeregan, which the app carries floor plans for, and in the Deadmines, which it does not. */
export const PLANS = { name: "Plans-Lane", account: "E2EPLANS", sessions: [plansSession()] };

/** Writes a World of Warcraft folder that holds `PLANS` and no OpenMap. */
export function writePlans(wow) {
  const file = savedVariablesPath(wow, PLANS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(PLANS, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const MASK_PICTURE = [2004, 1336];

/** Whether a plan of plans.json has floor at the world point (`x` north, `y` west, in yards): its frame holds it and its mask, if any, is set there. */
export function planHasFloor(plan, point) {
  const at = shareOf(plan, point);
  if (!at) return false;
  if (!plan.mask) return true;
  const { cell, width, height } = plan.mask;
  const bytes = Buffer.from(plan.mask.bits, "base64");
  const column = Math.min(width - 1, Math.floor((at[0] * MASK_PICTURE[0]) / cell));
  const row = Math.min(height - 1, Math.floor((at[1] * MASK_PICTURE[1]) / cell));
  const n = row * width + column;
  return ((bytes[n >> 3] >> (n & 7)) & 1) === 1;
}

const shareOf = (plan, { x, y }) => {
  const { xNorth, xSouth, yWest, yEast } = plan.frame;
  const at = [(yWest - y) / (yWest - yEast), (xNorth - x) / (xNorth - xSouth)];
  return at[0] >= 0 && at[0] <= 1 && at[1] >= 0 && at[1] <= 1 ? at : null;
};

/**
 * The keys of the plans a kill place at `point` (`x`, `y`, and `z` in yards, none for a place recorded without a height) goes
 * on, by the rule in `app/maps-dark/README.md`: among the plans that have floor there, with a height the lowest cut at or
 * above it, else the highest cut; without one all of them; and the frames alone when no plan has floor there.
 */
export function levelsOf(plans, point) {
  const framed = plans.filter((plan) => shareOf(plan, point));
  const floored = framed.filter((plan) => planHasFloor(plan, point));
  const held = floored.length ? floored : framed;
  if (point.z == null) return held.map((plan) => plan.key);
  const byCut = [...held].sort((a, b) => a.cut - b.cut);
  const level = byCut.find((plan) => plan.cut >= point.z) ?? byCut.at(-1);
  return level ? [level.key] : [];
}

export const MASK_HALL = 9990;

const MASK_FRAME = { xNorth: 100, xSouth: -200, yWest: 250, yEast: -200 };

const maskOf = (isSet) => {
  const cell = 16;
  const width = Math.ceil(MASK_PICTURE[0] / cell);
  const height = Math.ceil(MASK_PICTURE[1] / cell);
  const bits = Buffer.alloc(Math.ceil((width * height) / 8));
  for (let row = 0; row < height; row++) {
    for (let column = 0; column < width; column++) {
      const n = row * width + column;
      if (isSet(column, row)) bits[n >> 3] |= 1 << (n & 7);
    }
  }
  return { cell, width, height, bits: bits.toString("base64") };
};

const maskPicture = (mask, tone) => {
  const [w, h] = [501, 334];
  const bytes = Buffer.from(mask.bits, "base64");
  const rows = Buffer.alloc(h * (1 + w * 3));
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const n = Math.min(mask.height - 1, y >> 2) * mask.width + Math.min(mask.width - 1, x >> 2);
      const floor = ((bytes[n >> 3] >> (n & 7)) & 1) === 1;
      const at = y * (1 + w * 3) + 1 + x * 3;
      [rows[at], rows[at + 1], rows[at + 2]] = floor ? tone : [18, 20, 26];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", head), pngChunk("IDAT", zlib.deflateSync(rows)), pngChunk("IEND", Buffer.alloc(0))]);
};

/**
 * Two levels of the invented map `MASK_HALL` over one frame: `l1` (cut 0) has floor in the western 56 columns and in the
 * southern 24 rows, `l2` (cut 100) in the eastern 56 columns. Their floors overlap in the south-east, and nothing has floor
 * between the two halves in the north.
 */
export const MASK_PLANS = [
  { key: "l1", name: "Ground Hall", cut: 0, tone: [150, 158, 168], isSet: (column, row) => column <= 55 || row >= 60 },
  { key: "l2", name: "Upper Hall", cut: 100, tone: [168, 150, 176], isSet: (column) => column >= 70 },
].map((plan) => {
  const mask = maskOf(plan.isSet);
  return { key: plan.key, name: plan.name, file: `${MASK_HALL}.${plan.key}.png`, frame: MASK_FRAME, cut: plan.cut, low: null, floor: [-20, plan.cut], width: 2004, height: 1336, mask, picture: maskPicture(mask, plan.tone) };
});

/**
 * Kill places in `MASK_HALL`, in world yards, and the levels each belongs to by the placing rule. The gap between the halves
 * is x -50, y 25. `z` is absent for a place recorded without a height.
 */
export const MASK_SPOTS = {
  ash: { npc: 9001, name: "Ash Wisp", x: -50, y: 160, kills: 3, levels: ["l1"] },
  bright: { npc: 9002, name: "Bright Wisp", x: -50, y: -110, kills: 2, levels: ["l2"] },
  cinder: { npc: 9003, name: "Cinder Wisp", x: -50, y: 25, kills: 1, levels: ["l1", "l2"] },
  echo: { npc: 9004, name: "Echo Wisp", x: -50, y: -110, z: -20, kills: 1, levels: ["l2"] },
  flint: { npc: 9005, name: "Flint Wisp", x: -155, y: -110, z: -20, kills: 1, levels: ["l1"] },
  gale: { npc: 9006, name: "Gale Wisp", x: -155, y: -110, z: 50, kills: 1, levels: ["l2"] },
  hush: { npc: 9007, name: "Hush Wisp", x: -155, y: -110, kills: 1, levels: ["l1", "l2"] },
  drift: { npc: 9008, name: "Drift Wisp", x: 1000, y: 0, kills: 1, levels: [] },
  ox: { npc: 9101, name: "Hallkeeper Ox", x: -50, y: -110, z: 150, kills: 1, levels: ["l2"], boss: true },
  ume: { npc: 9102, name: "Gatekeeper Ume", x: -50, y: 160, z: 50, kills: 1, levels: ["l1"], boss: true },
  ivo: { npc: 9103, name: "Cellar Keeper Ivo", x: -50, y: 25, z: -20, kills: 1, levels: ["l1"], boss: true },
  ada: { npc: 9104, name: "Twin Keeper Ada", x: -155, y: -110, kills: 1, levels: ["l1", "l2"], boss: true },
};

const MASK_START = 1795700000 + 10 * 86400;

const masksSession = () => {
  const kill = (s, key) => [["K", s.npc, 1, key], ["KP", s.npc, MASK_HALL, s.x * 10, s.y * 10, ...(s.z == null ? [] : [s.z * 10])]];
  const kills = (s) => Array.from({ length: s.kills }, (_, i) => kill(s, `${s.npc}-${i}`)).flat();
  const boss = (s) => [["E", 1, s.npc, 1, 5, s.name], ...kills(s), ["E", 0, s.npc, 1, 95], ["B", s.npc, s.name]];
  const spots = Object.values(MASK_SPOTS);
  const inside = [...spots.map((s) => ["N", s.npc, s.name]), ...spots.flatMap((s) => (s.boss ? boss(s) : kills(s)))];
  let at = 100;
  return session(MASK_START, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [60, "Z", 1581, MASK_HALL, "party", 1, "Mask Hall", "Mask Hall"],
    [61, "GP", 1, 5],
    ...inside.map((row) => [at++, ...row]),
    [at + 20, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [at + 30, "ES"],
  ]);
};

/** A character with kills in `MASK_HALL`, an instance only the folder from `writeMaskHall` carries plans for. */
export const MASKS = { name: "Masks-Lane", account: "E2EMASKS", sessions: [masksSession()] };

/** Writes a World of Warcraft folder that holds `MASKS` and no OpenMap. */
export function writeMasks(wow) {
  const file = savedVariablesPath(wow, MASKS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(MASKS, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** Writes the plans of `MASK_HALL`, `plans.json` and the pictures it names, to `dir` (`dark/instances` of an app folder). */
export function writeMaskHall(dir) {
  fs.mkdirSync(dir, { recursive: true });
  const plans = MASK_PLANS.map(({ picture, ...plan }) => ({ ...plan, bytes: picture.length }));
  fs.writeFileSync(path.join(dir, "plans.json"), JSON.stringify({ [MASK_HALL]: { name: "Mask Hall", plans } }));
  for (const plan of MASK_PLANS) fs.writeFileSync(path.join(dir, plan.file), plan.picture);
}

/**
 * Kills in Gnomeregan that the addon recorded without a place, in world yards: the combat log supplies the place.
 * Inside an instance the client hides creatures, so each kill is `K ? ?` and the session has no `N` line for its
 * creature (the one named kill is the pup's); names come from the creature cache (`COMBAT_NAMES`).
 * `flags` is the creature's flags in the log (0xa48 hostile, 0xa28 neutral, 0x10000 more while it is the player's target).
 */
export const COMBAT_SPOTS = {
  slime: { npc: 3001, name: "Irradiated Slime", x: -500, y: 300, kills: 3, flags: "0xa48" },
  agent: { npc: 3003, name: "Dark Iron Agent", x: -400, y: 200, kills: 2, flags: "0xa48" },
  pup: { npc: 3004, name: "Gnome Pup", x: -300, y: 100, kills: 1, flags: "0xa28" },
  rust: { npc: 3005, name: "Rust Sentry", x: -450, y: 250, kills: 1, flags: "0xa48" },
  bolt: { npc: 3006, name: "Bolt Sentry", x: -470, y: 270, kills: 1, flags: "0xa48" },
  grubbis: { npc: 4001, name: "Grubbis", x: -600, y: 200, kills: 1, flags: "0x10a48", boss: true },
  thermaplugg: { npc: 4002, name: "Mekgineer Thermaplugg", x: -700, y: 600, kills: 1, flags: "0x10a48", boss: true },
};

const COMBAT_START = 1795700000 + 8 * 86400;
const COMBAT_ZONE_OFFSET = -6;
export const COMBAT_PLAYER = { guid: "Player-4242-0A1B2C3D", x: 1234.5, y: -4321.5 };

const combatBuild = () => {
  const kills = [];
  const rows = [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [60, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [61, "GP", 1, 5],
    [62, "N", 1000, "Defias Pillager"],
    [63, "K", 1000, 1, "m1"],
    [63, "KP", 1000, DEADMINES, 10000, 8000, 1500],
    [65, "K", 1001, 1, "m2"],
    [90, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [91, "K", 5001, 1, "o1"],
    [95, "Z", 1581, GNOMEREGAN, "party", 1, "Gnomeregan", "Gnomeregan"],
    [96, "GP", 1, 5],
  ];
  kills.push({ npc: 1000, map: DEADMINES, at: 63, own: true }, { npc: 1001, map: DEADMINES, at: 65 }, { npc: 5001, map: 0, at: 91 });
  const { slime, agent, pup, rust, bolt, grubbis, thermaplugg } = COMBAT_SPOTS;
  const order = [
    ...[0, 1, 2].map(() => ({ spot: slime })),
    { spot: agent },
    { spot: pup, named: true },
    { spot: agent, sameSecond: true, deathBefore: 100 },
    { spot: rust, deathBefore: 100 },
    { spot: bolt, sameSecond: true },
    { spot: grubbis },
    { spot: thermaplugg },
  ];
  let at = 100;
  let killAt = at;
  const count = {};
  for (const { spot, named, sameSecond, deathBefore } of order) {
    if (spot.boss) rows.push([at++, "E", 1, spot.npc, 1, 5, spot.name]);
    if (!sameSecond) killAt = at++;
    const n = (count[spot.npc] = (count[spot.npc] ?? -1) + 1);
    rows.push([killAt, "K", ...(named ? [spot.npc, 1, `${spot.npc}-${n}`] : ["?", "?"])]);
    kills.push({ npc: spot.npc, map: GNOMEREGAN, at: killAt, spot, named: !!named, deathBefore: deathBefore ?? 300 });
    if (spot.boss) rows.push([at++, "E", 0, spot.npc, 1, 95], [at++, "B", spot.npc, spot.name]);
  }
  rows.push([at + 20, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"], [at + 30, "ES"]);
  return { rows, kills };
};

const combatBuilt = combatBuild();

/** A character whose kills in Gnomeregan have no `KP` line: the addon cannot read its position inside an instance. */
export const COMBAT = { name: "Combat-Lane", account: "E2ECOMBAT", sessions: [session(COMBAT_START, combatBuilt.rows)] };

/** Each kill of `COMBAT` with its time in epoch milliseconds and, for a kill in Gnomeregan, the line that gives it a place. */
export const COMBAT_KILLS = combatBuilt.kills.map((k) => {
  const ms = (COMBAT_START + k.at) * 1000;
  return { ...k, ms, place: k.spot ? `${ms + 1}\tKP\t${k.npc}\t${GNOMEREGAN}\t${k.spot.x * 10}\t${k.spot.y * 10}\t` : null };
});

const combatStamp = (ms) => {
  const t = new Date(ms + COMBAT_ZONE_OFFSET * 3_600_000);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${t.getUTCMonth() + 1}/${t.getUTCDate()}/${t.getUTCFullYear()} ${p(t.getUTCHours())}:${p(t.getUTCMinutes())}:${p(t.getUTCSeconds())}.${p(t.getUTCMilliseconds(), 3)}${COMBAT_ZONE_OFFSET}`;
};

const combatInfo = (guid, x, y, map) => `${guid},0000000000000000,500,1000,0,0,0,0,0,0,100,0,0,0,${x.toFixed(2)},${y.toFixed(2)},${map},1.5708,60`;

const combatGuid = (map, npc, n) => `Creature-0-4242-${map}-${100 + (n % 7)}-${npc}-${(0x1a000000 + n).toString(16).toUpperCase().padStart(10, "0")}`;

const COMBAT_NAMES = { 1000: "Defias Pillager", 1001: "Defias Watchman", 3001: "Irradiated Slime", 3003: "Dark Iron Agent", 3004: "Gnome Pup", 3005: "Rust Sentry", 3006: "Bolt Sentry", 4001: "Grubbis, the Fat", 4002: "Mekgineer Thermaplugg", 5001: "Young Wolf" };

/** The creature names of the invented client cache: what the app shows for a creature the session never named. */
export const COMBAT_CACHE = { 1000: "Defias Pillager", 1001: "Defias Watchman", 3001: "Irradiated Slime", 3003: "Dark Iron Agent", 3004: "Gnome Pup", 3005: "Rust Sentry", 3006: "Bolt Sentry", 4001: "Grubbis", 4002: "Mekgineer Thermaplugg", 5001: "Young Wolf" };

const creatureCache = (names) => {
  const header = Buffer.alloc(24);
  header.write("BOMW", 0, "latin1");
  header.writeUInt32LE(4, 16);
  const records = Object.entries(names).map(([id, name]) => {
    const text = Buffer.from(name, "utf8");
    const payload = Buffer.alloc(Math.max(16, 15 + text.length + 1));
    payload.writeUInt16LE(text.length + 1, 4);
    text.copy(payload, 15);
    const head = Buffer.alloc(8);
    head.writeUInt32LE(Number(id), 0);
    head.writeUInt32LE(payload.length, 4);
    return Buffer.concat([head, payload]);
  });
  return Buffer.concat([header, ...records, Buffer.alloc(8)]);
};

const COMBAT_HEADER = "COMBAT_LOG_VERSION,22,ADVANCED_LOG_ENABLED,1,BUILD_VERSION,1.15.8,PROJECT_ID,5";

const combatLines = ({ advanced }) => {
  const lines = [[COMBAT_KILLS[0].ms - 30_000, COMBAT_HEADER]];
  const player = COMBAT_PLAYER;
  COMBAT_KILLS.forEach((k, n) => {
    if (advanced && !k.spot && !k.own && k.map !== 0) return;
    const spot =k.spot ?? { name: COMBAT_NAMES[k.npc], flags: "0xa48", x: 0, y: 0 };
    const guid = combatGuid(k.map, k.npc, n);
    const name = `"${COMBAT_NAMES[k.npc] ?? spot.name}"`;
    const hit = (ms, info, how) => (advanced ? [ms, how(info)] : [ms, how(null)]);
    const spell = (info) => `SPELL_DAMAGE,${player.guid},"${COMBAT.name}",0x511,0x0,${guid},${name},${spot.flags},0x0,133,"Fireball",0x4,${info ?? "0000000000000000,0000000000000000"},41,-1,4,0,0,0,1,nil,nil`;
    const swing = (info) => `SWING_DAMAGE,${player.guid},"${COMBAT.name}",0x511,0x0,${guid},${name},${spot.flags},0x0,${info ?? "0000000000000000,0000000000000000"},12,-1,1,0,0,0,nil,nil,nil`;
    const heal = (info) => `SPELL_HEAL,${player.guid},"${COMBAT.name}",0x511,0x0,${player.guid},"${COMBAT.name}",0x511,0x0,2061,"Flash Heal",0x2,${info ?? "0000000000000000,0000000000000000"},30,0,0,nil`;
    const first = advanced ? combatInfo(guid, spot.x + 5.25, spot.y - 4.75, k.map) : null;
    const last = advanced ? combatInfo(guid, spot.x + 0.04, spot.y + 0.04, k.map) : null;
    const died = k.ms - (k.deathBefore ?? 300);
    lines.push(hit(died - 600, first, spell));
    lines.push(hit(died - 400, advanced ? combatInfo(player.guid, player.x, player.y, k.map) : null, heal));
    lines.push(hit(died - 100, last, swing));
    lines.push([died, `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${guid},${name},${spot.flags},0x0`]);
    if (k.npc === 3003 && k.ms === COMBAT_KILLS.find((c) => c.npc === 3003).ms) {
      const pet = combatGuid(k.map, 3003, 900 + n);
      lines.push(hit(k.ms - 150, advanced ? combatInfo(pet, 4567.8, -3456.7, k.map) : null, (info) => `SWING_DAMAGE,${pet},"Imp",0x1148,0x0,${guid},${name},${spot.flags},0x0,${info ?? "0000000000000000,0000000000000000"},5,-1,1,0,0,0,nil,nil,nil`));
      lines.push([k.ms - 100, `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${pet},"Imp",0x1148,0x0`]);
    }
  });
  return lines.sort((a, b) => a[0] - b[0]).map(([ms, text]) => `${combatStamp(ms)}  ${text}\n`);
};

export const COMBAT_LOGS = { advanced: "WoWCombatLog-120126_201500.txt", plain: "WoWCombatLog-120126_233000.txt" };

/** Writes the World of Warcraft folder of `COMBAT`, with its creature cache and no combat log yet. */
export function writeCombat(wow) {
  const file = savedVariablesPath(wow, COMBAT);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(COMBAT, null));
  const cache = path.join(wow, "_forever_", "Cache", "WDB", "enUS");
  fs.mkdirSync(cache, { recursive: true });
  fs.writeFileSync(path.join(cache, "creaturecache.wdb"), creatureCache(COMBAT_CACHE));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/**
 * Writes or grows a combat log in the game folder's `Logs`. `plain` is a log without advanced positions. For the
 * advanced one, `first` writes the first half and the start of the next line, `rest` appends the rest, and `all`
 * writes it whole.
 */
export function writeCombatLog(wow, stage) {
  const dir = path.join(wow, "_forever_", "Logs");
  fs.mkdirSync(dir, { recursive: true });
  if (stage === "plain") return fs.writeFileSync(path.join(dir, COMBAT_LOGS.plain), combatLines({ advanced: false }).join(""));
  const lines = combatLines({ advanced: true });
  const whole = lines.join("");
  const cut = lines.slice(0, Math.floor(lines.length / 2)).join("");
  const halfway = cut + lines[Math.floor(lines.length / 2)].slice(0, 40);
  const file = path.join(dir, COMBAT_LOGS.advanced);
  if (stage === "first") return fs.writeFileSync(file, halfway);
  if (stage === "rest") return fs.appendFileSync(file, whole.slice(halfway.length));
  return fs.writeFileSync(file, whole);
}

const FIGHTS_START = 1795700000 + 20 * 86400;
const FIGHTS_AT = 100;
const FIGHTS_BEAR = 2001;

/** A mage that logged one fight in Gnomeregan with a priest, who dies in it. The names are invented. */
export const FIGHTS = {
  name: "Ember-Vale",
  ally: "Rook-Dune",
  stranger: "Stray-Walker",
  account: "E2EFIGHTS",
  sessions: [
    session(FIGHTS_START, [
      [0, "S", "1.15.8", "MAGE", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", 1581, GNOMEREGAN, "party", 1, "Gnomeregan", "Gnomeregan"],
      [150, "DP", 1, "Ember-Vale", "MAGE", 3000],
      [150, "DP", 1, "Rook Dune", "PRIEST", 100],
      [190, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [200, "ES"],
    ]),
  ],
};

export const FIGHTS_LOGS = { first: "WoWCombatLog-121326_201500.txt", stranger: "WoWCombatLog-121326_221500.txt" };

export const FIGHTS_SPOT = { x: 100.5, y: -50.5, map: 4242 };

export const FIGHTS_TIMES = { session: FIGHTS_START, fight: (FIGHTS_START + FIGHTS_AT) * 1000 };

const fightLines = (logger, ally, atSecond) => {
  const t0 = (FIGHTS_START + atSecond) * 1000;
  const me = { guid: `Player-4242-${logger.id}`, name: `"${logger.name}-Hollow"`, flags: "0x511" };
  const friend = { guid: `Player-4242-${ally.id}`, name: `"${ally.name}-Hollow"`, flags: "0x514" };
  const bear = { guid: combatGuid(GNOMEREGAN, FIGHTS_BEAR, 1), name: '"Cave Bear"', flags: "0xa48" };
  const spot = FIGHTS_SPOT;
  const damage = (at, from, to, spellId, spellName, amount, over) =>
    [t0 + at, `SPELL_DAMAGE,${from.guid},${from.name},${from.flags},0x0,${to.guid},${to.name},${to.flags},0x0,${spellId},"${spellName}",0x4,${combatInfo(from.guid, spot.x, spot.y, spot.map)},${amount},${amount},${over},4,0,0,0,nil,nil,nil,nil`];
  const aura = (at, event, spellId, spellName) =>
    [t0 + at, `${event},${me.guid},${me.name},${me.flags},0x0,${me.guid},${me.name},${me.flags},0x0,${spellId},"${spellName}",0x1,BUFF`];
  const lines = [
    [t0 - 30_000, COMBAT_HEADER],
    aura(500, "SPELL_AURA_APPLIED", 1459, "Arcane Intellect"),
    damage(0, me, bear, 133, "Fireball", 110, -1),
    damage(2000, bear, me, 501, "Maul", 40, -1),
    [t0 + 3000, `SPELL_HEAL,${friend.guid},${friend.name},${friend.flags},0x0,${me.guid},${me.name},${me.flags},0x0,2061,"Flash Heal",0x2,${combatInfo(friend.guid, spot.x, spot.y, spot.map)},60,60,10,0,nil`],
    damage(4000, me, bear, 133, "Fireball", 120, -1),
    [t0 + 5000, `SPELL_INTERRUPT,${friend.guid},${friend.name},${friend.flags},0x0,${bear.guid},${bear.name},${bear.flags},0x0,15487,"Silence",0x20,5116,"Roar",0x1`],
    damage(7000, me, bear, 133, "Fireball", 105, -1),
    damage(9000, bear, friend, 501, "Maul", 400, 250),
    [t0 + 9100, `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${friend.guid},${friend.name},${friend.flags},0x0`],
    damage(11000, me, bear, 133, "Fireball", 115, -1),
    damage(13000, me, bear, 133, "Fireball", 125, -1),
    damage(15000, me, bear, 133, "Fireball", 90, -1),
    damage(16900, me, bear, 133, "Fireball", 130, 55),
    [t0 + 17000, `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${bear.guid},${bear.name},${bear.flags},0x0`],
    aura(19000, "SPELL_AURA_REMOVED", 1459, "Arcane Intellect"),
  ];
  return lines;
};

/**
 * Writes the combat logs of `FIGHTS`: one that the mage logged, and one that a stranger, who is no character here,
 * logged an hour later. Both are dated ten minutes ago, so that they have been quiet long enough for their last
 * fight to count as finished.
 */
export function writeFightLogs(wow) {
  const dir = path.join(wow, "_forever_", "Logs");
  fs.mkdirSync(dir, { recursive: true });
  const text = (lines) => lines.sort((a, b) => a[0] - b[0]).map(([ms, line]) => `${combatStamp(ms)}  ${line}\n`).join("");
  fs.writeFileSync(path.join(dir, FIGHTS_LOGS.first), text(fightLines({ name: FIGHTS.name, id: "0A1B2C01" }, { name: FIGHTS.ally, id: "0A1B2C02" }, FIGHTS_AT)));
  fs.writeFileSync(path.join(dir, FIGHTS_LOGS.stranger), text(fightLines({ name: FIGHTS.stranger, id: "0A1B2C03" }, { name: FIGHTS.ally, id: "0A1B2C04" }, FIGHTS_AT + 3600)));
  const quiet = new Date(Date.now() - 600_000);
  for (const name of Object.values(FIGHTS_LOGS)) fs.utimesSync(path.join(dir, name), quiet, quiet);
}

/** Writes the World of Warcraft folder of `FIGHTS` with no combat log yet. */
export function writeFights(wow) {
  const file = savedVariablesPath(wow, FIGHTS);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(FIGHTS, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const RULES_LOG = "WoWCombatLog-121426_190000.txt";

/** The first hit of each fight in `rulesLog()` that a character's fights hold, in epoch milliseconds, with who logged it. */
export const RULES_FIGHTS = [[10, FIGHTS.name], [60, FIGHTS.name], [300, FIGHTS.stranger], [900, FIGHTS.name]].map(([second, who]) => [(FIGHTS_START + second) * 1000, who]);

/**
 * One combat log that holds, in order: a relog of the mage's client with its header stamped two minutes after its
 * first lines, two fights of the mage (a fall, a creature the mage's pet owns, a miss-only spell, a level-up, a
 * player's death), a segment of another character, a segment with advanced logging off, a segment of an older
 * version, and the mage again.
 */
export function rulesLog() {
  const t = (second) => Math.round((FIGHTS_START + second) * 1000);
  const mage = { guid: "Player-4242-0A1B2C01", name: `"${FIGHTS.name}-Hollow"`, flags: "0x511" };
  const friend = { guid: "Player-4242-0A1B2C02", name: `"${FIGHTS.ally}-Hollow"`, flags: "0x514" };
  const stray = { guid: "Player-4242-0A1B2C03", name: `"${FIGHTS.stranger}-Hollow"`, flags: "0x511" };
  const bear = (n) => ({ guid: combatGuid(GNOMEREGAN, FIGHTS_BEAR, n), name: '"Cave Bear"', flags: "0xa48" });
  const imp = { guid: combatGuid(GNOMEREGAN, 3003, 77), name: '"Imp"', flags: "0xa48" };
  const spot = FIGHTS_SPOT;
  const info = (guid, level, owner = "0000000000000000") =>
    `${guid},${owner},500,1000,0,0,0,0,0,0,100,0,0,0,${spot.x.toFixed(2)},${spot.y.toFixed(2)},${spot.map},1.5708,${level}`;
  const ends = "nil,nil,nil,nil";
  const damage = (at, from, to, level, amount, over, owner) => [t(at), `SPELL_DAMAGE,${from.guid},${from.name},${from.flags},0x0,${to.guid},${to.name},${to.flags},0x0,133,"Fireball",0x4,${info(from.guid, level, owner)},${amount},${amount},${over},4,0,0,0,${ends}`];
  const died = (at, who) => [t(at), `UNIT_DIED,0000000000000000,nil,0x80000000,0x80000000,${who.guid},${who.name},${who.flags},0x0`];
  const fall = (at, who, level, amount) => [t(at), `ENVIRONMENTAL_DAMAGE,0000000000000000,nil,0x80000000,0x80000000,${who.guid},${who.name},${who.flags},0x0,${info(who.guid, level)},Falling,${amount},${amount},0,1,0,0,0,nil,nil,nil`];
  const volley = (at, from, to, level) => [0, 1, 2, 3, 4, 5].map((i) => damage(at + i, from, to, level, 100 + i, i === 5 ? 20 : -1));
  const header = (at, version = 22, advanced = 1) => [t(at), `COMBAT_LOG_VERSION,${version},ADVANCED_LOG_ENABLED,${advanced},BUILD_VERSION,1.15.8,PROJECT_ID,5`];
  const heal = (at, level) => [t(at), `SPELL_HEAL,${friend.guid},${friend.name},${friend.flags},0x0,${mage.guid},${mage.name},${mage.flags},0x0,2061,"Flash Heal",0x2,${info(friend.guid, level)},60,60,10,0,nil`];
  const lines = [
    header(130),
    damage(10, mage, bear(1), 60, 110, -1),
    heal(11, 60),
    damage(14, mage, bear(1), 60, 130, 20),
    died(14.04, bear(1)),
    damage(16, mage, bear(2), 60, 120, -1),
    fall(18, mage, 60, 250),
    damage(19, imp, bear(2), 60, 30, -1, mage.guid),
    damage(21, mage, bear(2), 60, 140, 30),
    died(21.055, bear(2)),
    died(21.5, imp),
    [t(60), `SPELL_MISSED,${mage.guid},${mage.name},${mage.flags},0x0,${bear(3).guid},${bear(3).name},${bear(3).flags},0x0,116,"Frostbolt",0x10,MISS,nil`],
    damage(62, mage, bear(3), 61, 120, -1),
    heal(63, 60),
    fall(64, friend, 60, 400),
    died(64.01, friend),
    damage(66, mage, bear(3), 61, 150, 40),
    died(66.07, bear(3)),
    header(400),
    ...volley(300, stray, bear(4), 60),
    died(305.035, bear(4)),
    header(520, 22, 0),
    [t(500), `SWING_DAMAGE,${mage.guid},${mage.name},${mage.flags},0x0,${bear(5).guid},${bear(5).name},${bear(5).flags},0x0,12,-1,1,0,0,0,nil,nil,nil`],
    [t(503), `SWING_DAMAGE,${mage.guid},${mage.name},${mage.flags},0x0,${bear(5).guid},${bear(5).name},${bear(5).flags},0x0,22,-1,1,0,0,0,nil,nil,nil`],
    died(503.04, bear(5)),
    header(720, 21, 1),
    ...volley(700, mage, bear(6), 61),
    died(705.03, bear(6)),
    header(1020),
    ...volley(900, mage, bear(7), 61),
    died(905.045, bear(7)),
  ];
  return lines.map(([ms, text]) => `${combatStamp(ms)}  ${text}\n`).join("");
}

/** Writes `rulesLog()` whole into the game folder's `Logs`, dated ten minutes ago. */
export function writeRulesLog(wow) {
  const dir = path.join(wow, "_forever_", "Logs");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, RULES_LOG);
  fs.writeFileSync(file, rulesLog());
  const quiet = new Date(Date.now() - 600_000);
  fs.utimesSync(file, quiet, quiet);
  return file;
}

const noonDaysAgo = (now, days) => {
  const d = new Date(now);
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() - days, 12).getTime() / 1000);
};

const utcNoonDaysAgo = (now, days) =>
  Math.floor(Date.parse(new Date(now).toISOString().slice(0, 10)) / 1000) + 12 * 3600 - days * 86400;

const FULL_TALENTS = [
  [9001, 7001, "Improved Heroic Strike", 3, 161, 1020, 2130, "9002:0"],
  [9002, 7002, "Deflection", 2, 161, 1020, 2730, ""],
  [9003, 7003, "Overpower", 1, 161, 1620, 2730, ""],
  [9010, 7010, "Rampage", 1, 162, 5020, 2130, "9011:0"],
  [9011, 7011, "Bloodthirst", 2, 162, 5620, 3330, ""],
];

const FULL_LEGACY = [
  [1187, 110289, 1225457, "Master Chef", 5],
  [1187, 110290, 1225451, "Working Overtime", 5],
  [1187, 110286, 1225459, "Bartering", 2],
  [1188, 110305, 1225477, "High Alert", 2],
  [1188, 110301, 1225478, "Well Rested", 5],
  [1188, 110298, 1225474, "Talented", 1],
  [1189, 110313, 1225499, "Gourmand", 3],
  [1189, 110316, 1225502, "Permanence", 2],
  [1189, 110319, 1225501, "For Great Honor", 5],
];

const fullSession = (start) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [4, "TY", 161, "Arms"],
    [4, "TY", 162, "Fury"],
    ...FULL_TALENTS.map(([, spell, name]) => [4, "SN", spell, name]),
    [4, "TV", 1, 1, 6, "a1b2c3d4"],
    ...FULL_TALENTS.map(([node, spell, , max, tab, x, y, edges]) => [4, "TD", 1, node, x, y, 1, max, tab, `${node}:${spell}:${max}`, edges]),
    [5, "TG", "s", 1, 1, "", "Arms", 1, "161:6:0,162:3:0", 0, 0, 1, ""],
    ...FULL_TALENTS.map(([node, spell, , max, tab]) => [5, "TA", 1, node, node, max, "", max, spell, tab, "s"]),
    ...FULL_LEGACY.map(([, , spell, name]) => [6, "SN", spell, name]),
    [6.1, "LB", 30, 0, 30, 30, 30, 12, 8, 10, "s"],
    ...[1187, 1188, 1189].flatMap((tree, i) =>
      FULL_LEGACY.filter(([t]) => t === tree).map(([, node, spell, , max]) => [6.4 + i * 0.7, "LN", tree, node, node + 1000, max, "", max, max, spell, "s", ""]),
    ),
    [60, "ES"],
  ]);

/** A character first read with every talent and Legacy rank already taken, in two sessions that read the same build; its times are counted back from `now`. */
export const fullBuild = (now = Date.now()) => ({
  name: "Full-Build",
  account: "E2EFULL",
  sessions: [fullSession(noonDaysAgo(now, 4)), fullSession(noonDaysAgo(now, 2))],
});

const TRADES = [
  [171, "Alchemy", 11],
  [182, "Herbalism", 11],
  [186, "Mining", 11],
  [43, "Swords", 6],
];

const tradesSession = (start, held) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...held.flatMap(([id, rank, max]) => {
      const [, name, category] = TRADES.find(([n]) => n === id);
      return [[5, "KN", id, name, category], [6, "SL", id, rank, max, 0, "s"]];
    }),
    [60, "ES"],
  ]);

/**
 * A character that listed Alchemy, Herbalism, Mining and Swords, then Herbalism, Mining and Swords without Alchemy, then
 * only Swords: the header of the professions was collapsed, so the third read says nothing about them. Its times are
 * counted back from `now`.
 */
export const trades = (now = Date.now()) => ({
  name: "Trades-Fixture",
  account: "E2ETRADES",
  sessions: [
    tradesSession(noonDaysAgo(now, 5), [[171, 225, 225], [182, 100, 300], [186, 150, 225], [43, 90, 200]]),
    tradesSession(noonDaysAgo(now, 3), [[182, 120, 300], [186, 160, 225], [43, 92, 200]]),
    tradesSession(noonDaysAgo(now, 1), [[43, 95, 200]]),
  ],
});

export const FAULTS = [
  [5, "ER", "e", "Gather.lua:621", 1, "attempt to index field 'hud' (a nil value)", "Gather.lua:621<UI.lua:753<Kit.lua:410"],
  [6, "ER", "b", "Gather.lua:621", 1, "UNKNOWN()", "Gather.lua:621<Gather.lua:1193<UI.lua:753"],
  [7, "ER", "b", "Gather.lua:621", 2, "UNKNOWN()", "Gather.lua:621<Gather.lua:1193<UI.lua:753"],
];

const faultedSession = (start, faults) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...faults,
    [60, "ES"],
  ]);

/** A character whose first session hit the addon's own errors (`FAULTS`) and whose second hit none; its times are counted back from `now`. */
export const faulted = (now = Date.now()) => ({
  name: "Fault-Fixture",
  account: "E2EFAULT",
  sessions: [faultedSession(noonDaysAgo(now, 2), FAULTS), faultedSession(noonDaysAgo(now, 1), [])],
});

const HEADED = [
  [43, "Swords", 6],
  [171, "Alchemy", 11],
  [2937, "Alchemy", 11],
  [185, "Cooking", 9],
  [2939, "Cooking", 9],
];

const headedSession = (start, headers) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...headers.flatMap(([title, expanded, held]) => [
      ...held.flatMap(([id, rank, max]) => {
        const [, name, category] = HEADED.find(([n]) => n === id);
        return [[5, "KN", id, name, category], [6, "SL", id, rank, max, 0, "s"]];
      }),
      [6, "SV", title, expanded ? 0 : 1, [...new Set(held.map(([id]) => HEADED.find(([n]) => n === id)[2]))].sort((a, b) => a - b).join(",")],
    ]),
    [60, "ES"],
  ]);

const ALCHEMY = [[171, 225, 225], [2937, 225, 225]];
const COOKING = [[185, 120, 225], [2939, 120, 225]];
const SWORDS = [[43, 90, 200]];

/**
 * A character that listed Swords, Alchemy and Cooking under the headers of the skills list with every header expanded,
 * then listed only Swords with the Professions header expanded and empty and the Secondary Skills header collapsed.
 * Its times are counted back from `now`.
 */
export const dropped = (now = Date.now()) => ({
  name: "Dropped-Fixture",
  account: "E2EDROPPED",
  sessions: [
    headedSession(noonDaysAgo(now, 4), [["Weapon Skills", true, SWORDS], ["Secondary Skills", true, COOKING], ["Professions", true, ALCHEMY]]),
    headedSession(noonDaysAgo(now, 2), [["Weapon Skills", true, SWORDS], ["Secondary Skills", false, []], ["Professions", true, []]]),
  ],
});

/** The same first session as `dropped`, then a read with the Professions header collapsed. */
export const collapsed = (now = Date.now()) => ({
  name: "Collapsed-Fixture",
  account: "E2ECOLLAPSED",
  sessions: [
    headedSession(noonDaysAgo(now, 4), [["Weapon Skills", true, SWORDS], ["Secondary Skills", true, COOKING], ["Professions", true, ALCHEMY]]),
    headedSession(noonDaysAgo(now, 2), [["Weapon Skills", true, SWORDS], ["Secondary Skills", true, COOKING], ["Professions", false, []]]),
  ],
});

const GERMAN = [
  [43, "Schwerter", 6],
  [171, "Alchimie", 11],
  [2937, "Alchimie", 11],
  [182, "Kräuterkunde", 11],
  [2944, "Kräuterkunde", 11],
];



const germanSession = (start, held) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...held.flatMap(([id, rank, max]) => {
      const [, name, category] = GERMAN.find(([n]) => n === id);
      return [[5, "KN", id, name, category], [6, "SL", id, rank, max, 0, "s"]];
    }),
    [60, "ES"],
  ]);

/**
 * A character on a German client, with no header lines (an older addon): Schwerter, Alchimie and Kräuterkunde, then
 * Schwerter and Kräuterkunde. The names its skills carry differ from the ones other characters wrote for the same ids.
 */
export const german = (now = Date.now()) => ({
  name: "Deutsch-Fixture",
  account: "E2EGERMAN",
  sessions: [
    germanSession(noonDaysAgo(now, 4), [[43, 90, 200], ...[171, 2937].map((id) => [id, 225, 225]), ...[182, 2944].map((id) => [id, 100, 300])]),
    germanSession(noonDaysAgo(now, 2), [[43, 92, 200], ...[182, 2944].map((id) => [id, 110, 300])]),
  ],
});

const relabeledSession = (start, name, rank) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [5, "KN", 43, "Swords", 6],
    [6, "SL", 43, 90, 200, 0, "s"],
    [7, "KN", 186, name, 11],
    [8, "SL", 186, rank, 225, 0, "s"],
    [60, "ES"],
  ]);

/**
 * A character whose client switched language between reads: skill 186 is named Bergbau in the first read and Mining in the
 * two after it, and every read lists it. Its times are counted back from `now`.
 */
export const relabeled = (now = Date.now()) => ({
  name: "Relabeled-Fixture",
  account: "E2ERELABELED",
  sessions: [
    relabeledSession(noonDaysAgo(now, 5), "Bergbau", 150),
    relabeledSession(noonDaysAgo(now, 3), "Mining", 170),
    relabeledSession(noonDaysAgo(now, 1), "Mining", 190),
  ],
});

/**
 * A character whose first read after the addon wrote header lines showed the Professions header expanded and empty, who
 * then learned Mining, and whose next read has the Professions header collapsed.
 */
export const upgraded = (now = Date.now()) => ({
  name: "Upgraded-Fixture",
  account: "E2EUPGRADED",
  sessions: [
    session(noonDaysAgo(now, 4), [
      [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [5, "KN", 43, "Swords", 6],
      [6, "SL", 43, 90, 200, 0, "s"],
      [6, "SV", "Weapon Skills", 0, "6"],
      [6, "SV", "Professions", 0, ""],
      [30, "KN", 186, "Mining", 11],
      [31, "SL", 186, 1, 75, 0, ""],
      [60, "ES"],
    ]),
    session(noonDaysAgo(now, 2), [
      [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [5, "KN", 43, "Swords", 6],
      [6, "SL", 43, 92, 200, 0, "s"],
      [6, "SV", "Weapon Skills", 0, "6"],
      [6, "SV", "Professions", 1, ""],
      [60, "ES"],
    ]),
  ],
});

const ADDON_LINES = [[20, "gm", "N", ELWYNN, 4390, 6700, 2447]];

const text = (lines) => {
  let last = 0;
  return lines.map(([at, ...fields]) => {
    const dt = Math.round((at - last) * 100);
    last = at;
    return [dt, ...fields].join("\t");
  });
};

class Raw {
  constructor(source) {
    this.source = source;
  }
}

const lua = (value, depth = 0) => {
  if (value instanceof Raw) return value.source;
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return '"' + value.replace(/\\/g, "\\\\").replace(/"/g, '\\"').replace(/\n/g, "\\n") + '"';
  const pad = "\t".repeat(depth + 1);
  const body = Array.isArray(value)
    ? value.map((v) => pad + lua(v, depth + 1) + ",")
    : Object.entries(value).map(([k, v]) => `${pad}["${k}"] = ${lua(v, depth + 1)},`);
  return "{\n" + body.join("\n") + "\n" + "\t".repeat(depth) + "}";
};

const chunk = (q, name, start, lines, encoding) => {
  const joined = lines.join("\n");
  const z = encoding === "d64" ? zlib.deflateRawSync(Buffer.from(joined)).toString("base64") : joined;
  return { q, c: name, s: start, t: start, n: lines.length, e: encoding, z };
};

/** A session recorded after the first export: what a later export has to pick up. */
export const LATER = { character: "Testa-Fixture", start: 1795270000, lines: [
  [0, "S", "1.15.8", "WARRIOR", "Human", 6, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
  [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
  [20, "ES"],
] };

export const savedVariables = (character, extra) => {
  const chunks = character.sessions.map((s, i) => chunk(i + 1, character.name, s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  if (extra) chunks.push(chunk(chunks.length + 1, character.name, extra.start, text(extra.lines), "d64"));
  const tables = [`ScarletDB = ${lua({ v: 1, seq: chunks.length, chunks, buf: [], chars: { [character.name]: { v: 1, ...(character.guid ? { guid: character.guid } : {}), ...(character.was ? { was: character.was } : {}) } } })}`];
  if (character.name === CHARACTERS[0].name) {
    const start = character.sessions[0].start;
    const addons = { v: 1, seq: 1, chunks: [chunk(1, character.name, start, text(ADDON_LINES), "txt")], buf: [] };
    tables.push(`ScarletAddonsDB = ${lua(addons)}`);
  }
  return ["", ...tables, ""].join("\n");
};

/** The SavedVariables file of a character's account under a World of Warcraft folder. */
export const savedVariablesPath = (wow, character) => path.join(wow, "_forever_", "WTF", "Account", character.account, "SavedVariables", "Scarlet.lua");

/** The Fishing Log's saved variables for one character and its account (Scarlet's FORMAT.md, "The Fishing Log"). */
export const FISHING = {
  character: "Testa-Fixture",
  rival: "Rival-Angler",
  account: `TheFishingLogDB = {
["lastSeen"] = 1795300000,
["fishNames"] = {
[6362] = "Raw Rockscale Cod",
},
["spotNames"] = {
["a977"] = "Wavestrider Beach",
},
["spotWhere"] = {
["a977"] = {
["map"] = 1446,
["x"] = 0.5,
["y"] = 0.25,
["mine"] = true,
},
},
["spots"] = {
["a977"] = {
["seasonID"] = 24322,
["fish"] = {
[6362] = {
["h"] = "Rival Angler-SomeRealm",
["t"] = 1795100000,
["w"] = 15.5,
},
},
["season"] = {
[6362] = {
["h"] = "Testa-Fixture",
["t"] = 1795200000,
["w"] = 13.3,
},
},
},
},
["factions"] = {
["rivalangler"] = "A",
},
}
`,
  char: `TheFishingLogChar = {
["records"] = {
["a977"] = {
[6362] = {
["when"] = 1795200000,
["weight"] = 13.3,
["name"] = "Raw Rockscale Cod",
["specimen"] = true,
},
},
},
["history"] = {
{
["when"] = 1795200500,
["zone"] = "Tanaris",
["sub"] = "Wavestrider Beach",
["duration"] = 600,
["count"] = 4,
["total"] = 30.25,
["biggest"] = 13.3,
["biggestName"] = "Raw Rockscale Cod",
["solo"] = true,
["outcomes"] = {
["casts"] = 5,
["landed"] = 4,
},
},
},
["profile"] = {
["updated"] = 1795200600,
["xp"] = 120,
["journal"] = {
[6362] = {
["c"] = 4,
["b"] = 13.3,
["s"] = 13.3,
},
},
},
}
`,
};

/** Writes the World of Warcraft folder; `later` adds the chunk a second export has to find. */
export function writeWow(wow, { later = false } = {}) {
  for (const character of CHARACTERS) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, later && character.name === LATER.character ? LATER : null));
  }
  const angler = CHARACTERS.find((c) => c.name === FISHING.character);
  const account = path.join(wow, "_forever_", "WTF", "Account", angler.account);
  const charFile = path.join(account, "91", angler.name, "SavedVariables", "TheFishingLog.lua");
  fs.mkdirSync(path.dirname(charFile), { recursive: true });
  fs.writeFileSync(charFile, FISHING.char);
  fs.writeFileSync(path.join(account, "SavedVariables", "TheFishingLog.lua"), FISHING.account);
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const JOINED_START = 1795500000;
const joinedSession = (start, seconds) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [seconds, "ES"],
  ]);

/**
 * A character who played two hours as two loads with a /reload ten seconds apart, then one two-hour session a day later.
 * The addon's rows of the two loads carry `o`, the key of the first; the row ring the later file holds has forgotten them.
 */
export const JOINED = {
  name: "Joined-Fixture",
  account: "E2EJOINED",
  loads: [joinedSession(JOINED_START, 3600), joinedSession(JOINED_START + 3610, 3600)],
  single: joinedSession(JOINED_START + 86400, 7200),
};

/**
 * Writes the World of Warcraft folder of `JOINED`: the two loads, and with `stage` "later" the two-hour session as well.
 * `marked` false leaves `o` off the rows (what the addon wrote before it joined loads); `floats` adds a `resume` table
 * with the raw floats the addon's saved state holds, `1e-05` and `-2.5E+3`.
 */
export function writeJoined(wow, stage, { marked = true, floats = false } = {}) {
  const sessions = stage === "later" ? [...JOINED.loads, JOINED.single] : JOINED.loads;
  const chunks = sessions.map((s, i) => chunk(i + 1, JOINED.name, s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  const rows =
    stage === "later"
      ? [{ t: JOINED.single.start, p: 7200 }]
      : JOINED.loads.map((s) => ({ t: s.start, p: 3600, ...(marked ? { o: JOINED_START } : {}) }));
  const character = { v: 1, ov: { sess: rows } };
  if (floats) character.resume = { c: JOINED.name, at: JOINED_START + 3600, g: new Raw("1e-05"), drift: new Raw("-2.5E+3") };
  const file = savedVariablesPath(wow, JOINED);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", `ScarletDB = ${lua({ v: 1, seq: chunks.length, chunks, buf: [], chars: { [JOINED.name]: character } })}`, ""].join("\n"));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** Writes a World of Warcraft folder that holds `GRIND`, and `ALT` with `alt`. */
export function writeGrind(wow, { alt = false } = {}) {
  for (const character of alt ? [GRIND, ALT] : [GRIND]) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const resetSession = (start, level) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", level, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [20, "ES"],
  ]);

/**
 * A character whose saved store started over: three sessions at levels 2 to 4 numbered q 1 to 3, then a new store
 * that numbers three later sessions at levels 5 to 7 from q 1 again, so both runs are named 1-3 and 1-1 (addons).
 */
export const RESET = {
  name: "Reset-Fixture",
  account: "E2ERESET",
  before: [resetSession(1795400000, 2), resetSession(1795407200, 3), resetSession(1795414400, 4)],
  after: [resetSession(1795500000, 5), resetSession(1795507200, 6), resetSession(1795514400, 7)],
  addon: { before: { start: 1795400000, lines: [[20, "gm", "N", ELWYNN, 4390, 6700, 2447]] }, after: { start: 1795500000, lines: [[20, "gm", "N", ELWYNN, 4400, 6710, 2447]] } },
};

/**
 * Writes the World of Warcraft folder of `RESET` as the first store (`stage` "before") or the one that began again ("after");
 * `unreadable` adds a chunk in an encoding no reader knows, `moreAddonLines` that many addon lines after the first.
 */
export function writeReset(wow, stage, { unreadable = false, moreAddonLines = 0 } = {}) {
  const sessions = RESET[stage];
  const chunks = sessions.map((s, i) => chunk(i + 1, RESET.name, s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  if (unreadable) chunks.push({ ...chunk(chunks.length + 1, RESET.name, sessions[0].start + 86400, ["0\tES"], "txt"), e: "zz" });
  const more = Array.from({ length: moreAddonLines }, (_, i) => [21 + i, "gm", "N", ELWYNN, 4400 + i, 6710, 2447]);
  const addons = { v: 1, seq: 1, chunks: [chunk(1, RESET.name, RESET.addon[stage].start, text([...RESET.addon[stage].lines, ...more]), "txt")], buf: [] };
  const tables = [
    `ScarletDB = ${lua({ v: 1, seq: chunks.length, chunks, buf: [], chars: { [RESET.name]: { v: 1 } } })}`,
    `ScarletAddonsDB = ${lua(addons)}`,
  ];
  const file = savedVariablesPath(wow, RESET);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", ...tables, ""].join("\n"));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/**
 * A character whose chunks are numbered 9 and 10 while the clock stepped back between them, so chunk 10 starts 50 s before
 * chunk 9; then a store that started over (q 1 and 2, much later).
 */
export const CLOCK = {
  name: "Clock-Fixture",
  account: "E2ECLOCK",
  before: [[9, resetSession(1795600200, 2)], [10, resetSession(1795600150, 3)]],
  after: [[1, resetSession(1795700000, 4)], [2, resetSession(1795700600, 5)]],
};

/** A character whose chunk 2 was written with the clock days ahead, then a store that started over and numbered five chunks, so its `seq` passed the old highest `q` (3) before the app saw it. */
export const AHEAD = {
  name: "Ahead-Fixture",
  account: "E2EAHEAD",
  before: [[1, resetSession(1795900000, 2)], [2, resetSession(1795900000 + 5 * 86400, 3)], [3, resetSession(1795907200, 4)]],
  after: [1, 2, 3, 4, 5].map((q) => [q, resetSession(1795950000 + (q - 1) * 7200, q + 4)]),
};

/** Writes the World of Warcraft folder of a numbered scenario (`CLOCK` or `AHEAD`) with the chunks of `stage` (`before` or `after`). */
export function writeClock(wow, stage, scenario = CLOCK) {
  const numbered = scenario[stage];
  const chunks = numbered.map(([q, s]) => chunk(q, scenario.name, s.start, text(s.lines), q % 2 ? "txt" : "d64"));
  const seq = Math.max(...numbered.map(([q]) => q));
  const file = savedVariablesPath(wow, scenario);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", `ScarletDB = ${lua({ v: 1, seq, chunks, buf: [], chars: { [scenario.name]: { v: 1 } } })}`, ""].join("\n"));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** A character whose recording holds lines with one empty field (`EM` and `AO`, and an addon line), in two chunks. */
export const BLANK = {
  name: "Blank-Fixture",
  account: "E2EBLANK",
  sessions: [
    session(1795800000, [
      [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [2, "EM", ""],
      [3, "AO", ""],
      [20, "ES"],
    ]),
    session(1795807200, [
      [0, "S", "1.15.8", "WARRIOR", "Human", 6, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [2, "EM", ""],
      [20, "ES"],
    ]),
  ],
  addon: { start: 1795800000, lines: [[20, "gm", "N", ELWYNN, 4390, 6700, ""], [21, "gm", "X", ""]] },
};

/** Writes the World of Warcraft folder of `BLANK`. */
export function writeBlank(wow) {
  const chunks = BLANK.sessions.map((s, i) => chunk(i + 1, BLANK.name, s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  const addons = { v: 1, seq: 1, chunks: [chunk(1, BLANK.name, BLANK.addon.start, text(BLANK.addon.lines), "txt")], buf: [] };
  const file = savedVariablesPath(wow, BLANK);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(
    file,
    ["", `ScarletDB = ${lua({ v: 1, seq: chunks.length, chunks, buf: [], chars: { [BLANK.name]: { v: 1 } } })}`, `ScarletAddonsDB = ${lua(addons)}`, ""].join("\n"),
  );
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** Writes a World of Warcraft folder that holds `fullBuild(now)` alone. */
export function writeFullBuild(wow, now = Date.now()) {
  const character = fullBuild(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** Writes a World of Warcraft folder that holds `trades(now)`, `dropped(now)`, `collapsed(now)`, `german(now)`, `upgraded(now)` and `relabeled(now)`. */
export function writeTrades(wow, now = Date.now()) {
  for (const character of [trades(now), dropped(now), collapsed(now), german(now), upgraded(now), relabeled(now)]) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** Writes a World of Warcraft folder that holds `faulted(now)` alone. */
export function writeFaulted(wow, now = Date.now()) {
  const character = faulted(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const HERB = 2447;
const ORE = 2770;
const BOLT = 2996;
const TRINKET = 9999;

const salesSession = (start, lines) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [2, "TP", 100000, 0],
    ...lines,
    [118, "TP", 100116, 0],
    [120, "ES"],
  ]);

/**
 * A character whose haul sells in later sessions, counted back from `now`.
 * Session 1: 20 herbs and 10 ore are looted, 5 herbs are mailed away, 4 ore go to a vendor, 6 ore go to the bank and come
 * back, and 5 herbs are posted.
 * Session 2: 10 herbs are posted and sell for 2850 after the cut, 4 ore are looted, 3 bolts are crafted, posted and sell at
 * once, and the 5 herbs' auction runs out.
 * Session 3, three days later: the 5 herbs come back, are posted again and sell for 1330, the invoice of the 3 bolts, 900,
 * is read, 10 ore go to a vendor for 500 (6 of session 1, 4 of session 2), and one trinket nobody here looted sells for 475.
 * The sales add up to 6255 copper: 5780 credited to sessions 1 and 2 and 475 to no session.
 */
export const sales = (now = Date.now()) => ({
  name: "Sales-Fixture",
  account: "E2ESALES",
  sessions: [
    salesSession(noonDaysAgo(now, 6), [
      [10, "IN", HERB, "Fixture Herb"],
      [10, "I", HERB, 20, "l", 113, ""],
      [11, "IN", ORE, "Fixture Ore"],
      [11, "I", ORE, 10, "l", 113, ""],
      [20, "I", ORE, -4, "v", 54, 50],
      [20, "M", 200, 0, 3000],
      [21, "I", ORE, -6, "b"],
      [22, "I", ORE, 6, "b"],
      [30, "ML", "s", "Fixture Friend", 0, 0, `${HERB}:5`, 0],
      [30, "I", HERB, -5, "m"],
      [41, "I", HERB, -5, "a"],
      [41, "AU", "p", 1002, HERB, 5, 1500, 1500, 48, 0],
    ]),
    salesSession(noonDaysAgo(now, 4), [
      [10, "I", HERB, -10, "a"],
      [10, "AU", "p", 1001, HERB, 10, 3000, 3000, 48, 0],
      [20, "AU", "s", 1001, HERB, 10],
      [25, "AV", "seller", "Fixture Herb", 10, 3000, 3000, 100, 150, "i"],
      [30, "IN", ORE, "Fixture Ore"],
      [30, "I", ORE, 4, "l", 113, ""],
      [40, "IN", BOLT, "Fixture Bolt"],
      [40, "I", BOLT, 3, "c"],
      [45, "I", BOLT, -3, "a"],
      [45, "AU", "p", 1004, BOLT, 3, 950, 950, 48, 0],
      [50, "AU", "s", 1004, BOLT, 3],
    ]),
    salesSession(noonDaysAgo(now, 1), [
      [5, "AU", "e", 1002, HERB, 5],
      [6, "I", HERB, 5, "m"],
      [10, "I", HERB, -5, "a"],
      [10, "AU", "p", 1003, HERB, 5, 1400, 1400, 48, 0],
      [20, "AU", "s", 1003, HERB, 5],
      [22, "AV", "seller", "Fixture Herb", 5, 1400, 1400, 60, 70, "i"],
      [4, "AV", "seller", "Fixture Bolt", 3, 950, 950, 40, 50, "i"],
      [50, "I", ORE, -10, "v", 54, 50],
      [60, "IN", TRINKET, "Fixture Trinket"],
      [60, "AU", "s", 1005, TRINKET, 1],
      [61, "AV", "seller", "Fixture Trinket", 1, 500, 500, 25, 25, "i"],
    ]),
  ],
});

/** Writes a World of Warcraft folder that holds `sales(now)` alone. */
export function writeSales(wow, now = Date.now()) {
  const character = sales(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const FISH_SPELL = 7620;
const GATHER_SPELLS = { herb: 2366, ore: 2575 };
const GOODS = { herb: 2447, bloom: 2450, ore: 2770, tin: 2771, fish: 6358, linen: 2589, bolt: 2996, mantle: 3000 };
const UNPRICED_REAGENT = 9999;
const GATHER_SELLS ={ [GOODS.herb]: 100, [GOODS.bloom]: 250, [GOODS.ore]: 150, [GOODS.tin]: 400, [GOODS.fish]: 60, [GOODS.linen]: 130, [GOODS.bolt]: 520, [GOODS.mantle]: 900 };
const GATHER_NAMES = [
  [GOODS.herb, "Fixture Herb"],
  [GOODS.bloom, "Fixture Bloom"],
  [GOODS.ore, "Fixture Ore"],
  [GOODS.tin, "Fixture Tin"],
  [GOODS.fish, "Fixture Fish"],
  [GOODS.linen, "Fixture Linen"],
  [GOODS.bolt, "Fixture Bolt"],
  [GOODS.mantle, "Fixture Mantle"],
];

const gatherAt = (from, { map, x, y, kind, count, every, item, qty, node, up = null }) =>
  Array.from({ length: count }, (_, n) => {
    const at = from + 2 + n * every;
    const loot = at + (kind === "fish" ? 9 : 1);
    return [
      [at - 1, "P", map, x, y, 0],
      ...(kind === "fish" ? [[at, "C", FISH_SPELL, ""], [at + 8, "CH", FISH_SPELL, 8]] : [[at, "C", GATHER_SPELLS[kind], 1.5]]),
      [loot, "LO", "g", node, 1, `${item}x${qty}`, 0],
      [loot, "I", item, qty, "l"],
      ...(up && up.at === n ? [[loot + 1, "SL", up.line, up.rank, 300, 0, "c"]] : []),
    ];
  }).flat();

const gathererSession = (start, lines) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...GATHER_NAMES.map(([id, name]) => [1, "IN", id, name]),
    ...GATHER_NAMES.map(([id]) => [1, "II", id, 7, 0, "", 1, 0, GATHER_SELLS[id], 0, 20]),
    ...lines.sort((a, b) => a[0] - b[0]),
  ]);

const craftAt = (from, { recipe, item, count, every = 10 }) =>
  Array.from({ length: count }, (_, n) => {
    const at = from + n * every;
    return [[at, "CB"], [at + 3, "CR", item, 1, 0, 0, recipe, 0], [at + 3, "I", item, 1, "c"]];
  }).flat();

/**
 * A character who gathers and crafts, counted back from `now`.
 * Session 1, three days ago: herbs at two places (16 attempts each), ore at two (12 and 7), 12 fish. Place 2 of the herbs
 * and the 12 ore are the best gold an hour, the 7 ore span under 5 minutes and show no rate.
 * Session 2, a day ago: 10 more herbs at the best herb place, 6 bolts crafted from a recipe on record (2 linen each), 2
 * mantles crafted from a recipe with no `RQ` line, and some herbs and ore sold to a vendor. Late in session 2 the bolt's
 * recipe and the mantle's are read again with no reagents, which leaves the bolt's complete list in force and the mantle
 * with no recipe on record.
 * With `asks`, the bolt takes a tin as well as 2 linen, the mantle's recipe is on record with a tin and a reagent no
 * price covers, and a vendor lists linen at 60 copper each.
 */
export const gatherer = (now = Date.now(), asks = false) => ({
  name: "Gatherer-Fixture",
  account: "E2EGATHER",
  sessions: [
    gathererSession(noonDaysAgo(now, 3), [
      [1, "SL", 182, 1, 300, 0, "s"],
      [1, "SL", 186, 1, 300, 0, "s"],
      [1, "SL", 356, 1, 300, 0, "s"],
      ...gatherAt(10, { map: ELWYNN, x: 3410, y: 6270, kind: "herb", count: 16, every: 25, item: GOODS.herb, qty: 2, node: 1617, up: { at: 4, line: 182, rank: 2 } }),
      ...gatherAt(400, { map: WESTFALL, x: 5230, y: 4410, kind: "herb", count: 16, every: 25, item: GOODS.bloom, qty: 1, node: 1618 }),
      ...gatherAt(800, { map: WESTFALL, x: 3070, y: 7120, kind: "ore", count: 12, every: 40, item: GOODS.tin, qty: 1, node: 1731, up: { at: 6, line: 186, rank: 2 } }),
      ...gatherAt(1260, { map: ELWYNN, x: 4620, y: 3150, kind: "ore", count: 7, every: 40, item: GOODS.ore, qty: 1, node: 1732 }),
      ...gatherAt(1520, { map: WESTFALL, x: 6100, y: 5300, kind: "fish", count: 12, every: 30, item: GOODS.fish, qty: 1, node: 180 }),
      [1900, "ES"],
    ]),
    gathererSession(noonDaysAgo(now, 1), [
      [1, "SL", 182, 2, 300, 0, "s"],
      [1, "SL", 197, 1, 300, 0, "s"],
      [2, "RQ", 2963, GOODS.bolt, 1, 1, asks ? `${GOODS.linen}:2,${GOODS.tin}:1` : `${GOODS.linen}:2`, 0, 1],
      ...(asks ? [[2, "RQ", 3001, GOODS.mantle, 1, 1, `${GOODS.tin}:1,${UNPRICED_REAGENT}:1`, 0, 1], [3, "VS", 4001, 1, `${GOODS.linen}:120:2:-1:`]] : []),
      [3, "I", GOODS.linen, 12, "l"],
      ...gatherAt(10, { map: WESTFALL, x: 5230, y: 4410, kind: "herb", count: 10, every: 25, item: GOODS.bloom, qty: 1, node: 1618 }),
      [300, "TS", 1, 197],
      ...craftAt(310, { recipe: 2963, item: GOODS.bolt, count: 6 }),
      [364, "SL", 197, 2, 300, 0, "c"],
      ...craftAt(380, { recipe: 3001, item: GOODS.mantle, count: 2 }),
      [420, "I", GOODS.herb, -6, "v", 54, 100],
      [421, "I", GOODS.ore, -4, "v", 54, 150],
      [450, "RQ", 2963, GOODS.bolt, 1, 1, "", 0, 1],
      [451, "RQ", 3001, GOODS.mantle, 1, 1, "", 0, 1],
      [500, "ES"],
    ]),
  ],
});

/** Writes a World of Warcraft folder that holds `gatherer(now, asks)` alone. */
export function writeGatherer(wow, now = Date.now(), asks = false) {
  const character = gatherer(now, asks);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const INTEL = { character: "Intel-Fixture", rival: "Rival-Fixture", account: "E2EINTEL" };

/** One level 14 character who dies once to a creature and once to another player, for Market.lua and World.lua. */
export const intelCharacter = (now = Date.now()) => ({
  name: INTEL.character,
  account: INTEL.account,
  sessions: [
    session(noonDaysAgo(now, 2), [
      [0, "S", "1.15.8", "WARRIOR", "Human", 14, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", WESTFALL, 0, "none", 0, "Westfall", "Sentinel Hill"],
      [1, "IN", 2589, "Linen Cloth"],
      [1, "II", 2589, 7, 0, "", 1, 0, 13, 0, 20],
      [30, "N", 115, "Harvest Reaper"],
      [60, "D"],
      [60, "DL", WESTFALL, 5420, 5040],
      [60, ...hit(1, { spell: 5101, amount: 300, source: "Harvest Reaper", over: 5, hp: 0, kind: "c", level: 12, rank: "elite", hits: 2, event: "SPELL_DAMAGE", flags: "ad", npc: 115 })],
      [61, "R"],
      [120, "D"],
      [120, "DL", WESTFALL, 5650, 4760],
      [120, ...hit(1, { spell: 5201, amount: 280, source: INTEL.rival, over: 3, hp: 0, kind: "p", level: 14, hits: 2, event: "SPELL_DAMAGE", flags: "ad" })],
      [121, "R"],
      [200, "ES"],
    ]),
  ],
});

/** Writes a World of Warcraft folder that holds `intelCharacter(now)` alone. */
export function writeIntel(wow, now = Date.now()) {
  const character = intelCharacter(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const midnightDaysAgo = (now, days) => {
  const d = new Date(now);
  return Math.floor(new Date(d.getFullYear(), d.getMonth(), d.getDate() - days).getTime() / 1000);
};

const straddleRun = (start, extra = []) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [1, "IN", GOODS.herb, "Fixture Herb"],
    [1, "II", GOODS.herb, 7, 0, "", 1, 0, GATHER_SELLS[GOODS.herb], 0, 20],
    ...[...gatherAt(0, { map: ELWYNN, x: 3410, y: 6270, kind: "herb", count: 14, every: 25, item: GOODS.herb, qty: 1, node: 1617 }), ...extra].sort((a, b) => a[0] - b[0]),
    [900, "ES"],
  ]);

const STRADDLE_ORE = () => [
  [1, "IN", GOODS.ore, "Fixture Ore"],
  ...gatherAt(400, { map: WESTFALL, x: 3070, y: 7120, kind: "ore", count: 10, every: 40, item: GOODS.ore, qty: 1, node: 1731 }),
];

/**
 * A herbalist whose herbs sell to a vendor for 1s, one run of 14 herbs at one place in each of five sessions: at noon 30, 29,
 * 7 and 6 days ago, and one that starts 3 seconds before the local midnight that begins the last 7 days, so its first
 * herb is picked a second before that midnight and its loot lands on it. The last session also mines 10 ore at one place;
 * the ore has no price.
 */
export const straddler = (now = Date.now()) => ({
  name: "Straddle-Fixture",
  account: "E2ESTRADDLE",
  sessions: [noonDaysAgo(now, 30), noonDaysAgo(now, 29), noonDaysAgo(now, 7), midnightDaysAgo(now, 6) - 3, noonDaysAgo(now, 6)].map((start, n) => straddleRun(start, n === 4 ? STRADDLE_ORE() : [])),
});

/** Writes a World of Warcraft folder that holds `straddler(now)` alone. */
export function writeStraddler(wow, now = Date.now()) {
  const character = straddler(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const HOARD_ITEMS = 450;
const HOARD_FIRST_ITEM = 50000;

/**
 * A herbalist who picks one herb of each of 450 different kinds, one place and one minute apart, in a session at noon
 * three days ago.
 */
export const hoarder = (now = Date.now()) => ({
  name: "Hoard-Fixture",
  account: "E2EHOARD",
  sessions: [
    session(noonDaysAgo(now, 3), [
      [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      ...Array.from({ length: HOARD_ITEMS }, (_, n) => [1, "IN", HOARD_FIRST_ITEM + n, `Fixture Herb ${n}`]),
      ...Array.from({ length: HOARD_ITEMS }, (_, n) => gatherAt(10 + n * 60, { map: ELWYNN, x: 3410, y: 6270, kind: "herb", count: 1, every: 25, item: HOARD_FIRST_ITEM + n, qty: 1, node: 1617 })).flat(),
      [10 + HOARD_ITEMS * 60 + 60, "ES"],
    ]),
  ],
});

/** Writes a World of Warcraft folder that holds `hoarder(now)` alone. */
export function writeHoarder(wow, now = Date.now()) {
  const character = hoarder(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const LEDGER_START = 1796000000;
export const LEDGER_KILLS = 5100;
export const LEDGER_MATES = ["Bram-Lane", "Cora-Lane", "Dax-Lane", "Edda-Lane"];
const LEDGER_HEADER = [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60];

/**
 * A character for the Ledger: two fights with every meter (one damage total of 9,050 over 100 seconds recorded as 90.5 a
 * second), a death written twice a second apart by the addon before 2026-11-22 and a later one, a Deadmines run with four
 * group members, and 5,100 kills of one creature.
 */
export const LEDGER = {
  name: "Ledger-Lane",
  account: "E2ELEDGER",
  sessions: [
    session(LEDGER_START, [
      LEDGER_HEADER,
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [20, "AQ", "c", 3002, 100, 5, 5, "", ""],
      [30, "BC", "b", "3002:5"],
      [40, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [50, "BC", "b", "3002:12"],
      [60, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [80, "BC", "b", "3002:9"],
      [90, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [100, "DM", "d", 9050, 90.5, 100],
      [100, "DM", "h", 1200, 12, 100],
      [100, "DM", "t", 3000, 30, 100],
      [100, "DM", "a", 400, 4, 100],
      [100, "DM", "i", 2, 0.02, 100],
      [100, "DM", "x", 1, 0.01, 100],
      [300, "DM", "d", 4000, 40, 100],
      [300, "DM", "h", 6000, 60, 100],
      [300, "DM", "t", 500, 5, 100],
      [400, "D"],
      [400, "DL", ELWYNN, 4990, 4060],
      [401, "D"],
      [401, "DL", ELWYNN, 4990, 4060],
      [600, "D"],
      [600, "DL", ELWYNN, 4990, 4060],
      [650, "IN", 3001, "Ledger Blade"],
      [650, "O", 3001, 1, 0, "", ""],
      [650, "I", 3001, 1, "l", 113, 4],
      [650, "IQ", 3001, 4],
      [651, "IN", 3002, "Ledger Cloth"],
      [651, "O", 3002, 1, 0, "", ""],
      [651, "I", 3002, 1, "l", 113, 4],
      [651, "IQ", 3002, 1],
      [700, "ES"],
    ]),
    session(LEDGER_START + GRIND_DAY, [
      LEDGER_HEADER,
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [60, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
      [61, "GP", 1, 5],
      ...LEDGER_MATES.map((name, i) => [62 + i, "GM", 1, name]),
      [100, "N", 2001, "Foreman Ashgrove"],
      [101, "E", 1, 2001, 1, 5, "Foreman Ashgrove"],
      [190, "K", 2001, 1, "c1"],
      [196, "E", 0, 2001, 1, 95],
      [196, "B", 2001, "Foreman Ashgrove"],
      [1800, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [1810, "ES"],
    ]),
    session(LEDGER_START + 2 * GRIND_DAY, [
      LEDGER_HEADER,
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [2, "N", 113, "Stonetusk Boar"],
      ...Array.from({ length: LEDGER_KILLS }, (_, n) => [10 + n, "K", 113, 1]),
      [10 + LEDGER_KILLS + 10, "ES"],
    ]),
  ],
};

/** Writes a World of Warcraft folder that holds `LEDGER` alone. */
export function writeLedger(wow) {
  const file = savedVariablesPath(wow, LEDGER);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(LEDGER, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

const pricerRun = (start, lines) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...[GOODS.herb, GOODS.bloom].flatMap((id) => [[1, "IN", id, id === GOODS.herb ? "Fixture Herb" : "Fixture Bloom"], [1, "II", id, 7, 0, "", 1, 0, GATHER_SELLS[id], 0, 20]]),
    ...lines.sort((a, b) => a[0] - b[0]),
    [900, "ES"],
  ]);

const herbsAt = (count) => gatherAt(10, { map: ELWYNN, x: 3410, y: 6270, kind: "herb", count, every: 25, item: GOODS.herb, qty: 1, node: 1617 });
const bloomsAt = (count) => gatherAt(400, { map: WESTFALL, x: 5230, y: 4410, kind: "herb", count, every: 25, item: GOODS.bloom, qty: 1, node: 1618 });

const startToday = (now) => {
  const seconds = Math.floor(now / 1000);
  return Math.max(seconds - 1200,Math.floor(Date.parse(new Date(now).toISOString().slice(0, 10)) / 1000) + 1);
};

/**
 * A herbalist who gathers at two places, counted back from `now`: 8 herbs at noon UTC six days ago, 6 herbs and 6
 * blooms at noon UTC two days ago, 3 of the herbs sold to a vendor for 100 each after the blooms, and 4 herbs and 4
 * blooms in a session that starts twenty minutes ago, on today's UTC day. The sessions are dated by UTC day, the same
 * clock the day-price check in e2e/run.mjs counts on, so the check holds in the evening west of UTC too.
 */
export const pricer = (now = Date.now()) => ({
  name: "Pricer-Fixture",
  account: "E2EPRICER",
  sessions: [
    pricerRun(utcNoonDaysAgo(now, 6), herbsAt(8)),
    pricerRun(utcNoonDaysAgo(now, 2), [...herbsAt(6), ...bloomsAt(6), [700, "I", GOODS.herb, -3, "v", 54, 100]]),
    pricerRun(startToday(now), [...herbsAt(4), ...bloomsAt(4)]),
  ],
});

/** Writes a World of Warcraft folder that holds `pricer(now)` alone. */
export function writePricer(wow, now = Date.now()) {
  const character = pricer(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const COIN = { ore: 41001, bar: 41002, relic: 41003, scrap: 41004, spell: 41500 };
const COIN_ITEMS = [
  [COIN.ore, "Ledger Ore", 1000],
  [COIN.bar, "Ledger Bar", 5000],
  [COIN.relic, "Ledger Relic", 2500],
  [COIN.scrap, "Ledger Scrap", 700],
];
export const COIN_DAYS = { opening: 45, quest: 20, reread: 10, economy: 3 };

const ledgerRun = (start, balance, lines) =>
  session(start, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, balance, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...COIN_ITEMS.flatMap(([id, name, sell]) => [[1, "IN", id, name], [1, "II", id, 7, 0, "", 1, 0, sell, 0, 20]]),
    ...lines.sort((a, b) => a[0] - b[0]),
    [600, "ES"],
  ]);

/**
 * A character with a small economy, counted back from `now` at noon UTC. Vendors buy ore at 1s, a bar at 5s, a relic at
 * 2s 50c and scrap at 70c; a known recipe turns 2 ore into a bar.
 * 45 days ago: 5g balance, 2g on the warband bank, 1 ore in the bags, 4 ore and 4 relics in the bank, 2 ore in the
 * warband bank and the recipe.
 * 20 days ago: a quest pays 1g 50s.
 * 10 days ago: the bank is read again with 6 ore and the same 4 relics, the warband bank with 3 ore.
 * 3 days ago: a quest pays 80s, 3 scrap sell for 21s, a repair costs 12s, a flight 9s, an auction is posted for a 2s
 * deposit and sells for 2g (the sale invoice is read from the inbox first, as `i`, and the payout 1g 92s after a 10s house
 * cut is taken from the mail later), 60s come from an alt, 25s from mail, 10s go in a trade, 7s have no line to explain
 * them, 3s 50c are looted and 10s go into the warband bank. The bags then hold 3 ore.
 */
export const coinLedger = (now = Date.now()) => ({
  name: "Coin-Ledger",
  account: "E2ELEDGER",
  sessions: [
    ledgerRun(utcNoonDaysAgo(now, COIN_DAYS.opening), 50000, [
      [5, "BK", "a", 2, 20000],
      [10, "BC", "b", `${COIN.ore}:1`],
      [11, "BC", "k", `${COIN.ore}:4,${COIN.relic}:4`],
      [12, "BC", "w", `${COIN.ore}:2`],
      [20, "SN", COIN.spell, "Smelt Ledger Bar"],
      [21, "RQ", COIN.spell, COIN.bar, 1, 1, `${COIN.ore}:2`, 0, 1],
    ]),
    ledgerRun(utcNoonDaysAgo(now, COIN_DAYS.quest), 50000, [
      [10, "Q", 2, 9101, 100, 15000],
      [11, "M", 15000, 0, 65000],
    ]),
    ledgerRun(utcNoonDaysAgo(now, COIN_DAYS.reread), 65000, [
      [10, "BC", "k", `${COIN.ore}:6,${COIN.relic}:4`],
      [11, "BC", "w", `${COIN.ore}:3`],
    ]),
    ledgerRun(utcNoonDaysAgo(now, COIN_DAYS.economy), 65000, [
      [10, "Q", 2, 9102, 200, 8000],
      [11, "M", 8000, 0, 73000],
      [30, "I", COIN.scrap, -3, "v", 54, 700],
      [31, "M", 2100, 0, 75100],
      [50, "RE", 1200],
      [51, "M", -1200, 0, 73900],
      [70, "TF", 100, 101, 900],
      [71, "M", -900, 0, 73000],
      [90, "AU", "p", 7001, COIN.bar, 1, 20000, 20000, 48, 0],
      [91, "M", -200, 0, 72800],
      [100, "AV", "seller", "Ledger Bar", 1, 20000, 20000, 200, 1000, "i"],
      [120, "ML", "m", "Auction House", 19200],
      [121, "M", 19200, 0, 92000],
      [150, "M", 6000, 6000, 98000],
      [180, "ML", "m", "Coin-Friend", 2500],
      [181, "M", 2500, 0, 100500],
      [210, "TR", 0, "Coin-Friend", 1, 1000, 0, "", ""],
      [211, "M", -1000, 0, 99500],
      [240, "M", 700, 0, 100200],
      [270, "LO", "g", 1234, 1, "", 0],
      [271, "M", 350, 0, 100550],
      [280, "BK", "d", 2, 1000],
      [281, "M", -1000, 0, 99550],
      [300, "BC", "b", `${COIN.ore}:3`],
    ]),
  ],
});

/** A character with no gold, bags or bank on record: a session that never read a balance. */
export const idler = (now = Date.now()) => ({
  name: "Coin-Idle",
  account: "E2EIDLE",
  sessions: [
    session(utcNoonDaysAgo(now, 2), [
      [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [60, "ES"],
    ]),
  ],
});

/** Writes a World of Warcraft folder that holds `coinLedger(now)` and `idler(now)`. */
export function writeCoin(wow, now = Date.now()) {
  for (const character of [coinLedger(now), idler(now)]) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const RENAME = { before: "Ember-Fixture", after: "Cinder-Fixture", account: "E2ERENAME", guid: "Player-4242-0A1B2C3D", alt: "Player-4242-0E0F1A2B" };

/**
 * The haul of `sales(now)` as the addon leaves it around a rename. "before": the first two sessions under the old name,
 * which holds the GUID. "after": the character is called the new name, the table `chars` moved with its GUID, every old
 * chunk's `c` was rewritten to the new name (the addon does it at login) and the third session is new. "taken": as
 * "after", and a new character of the account with a GUID of its own took the old name; its Fishing Log file and the
 * renamed character's changed and neither holds the old catches.
 */
export function writeRenamed(wow, stage, now = Date.now(), { guid = true, was = true } = {}) {
  const all = sales(now).sessions;
  const character = stage === "before"
    ? { name: RENAME.before, account: RENAME.account, guid: guid ? RENAME.guid : null, sessions: all.slice(0, 2) }
    : { name: RENAME.after, account: RENAME.account, guid: RENAME.guid, was: was ? [RENAME.before] : null, sessions: all };
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const saved = savedVariables(character, null);
  fs.writeFileSync(file, stage === "taken" ? saved.replace(`["${RENAME.after}"] = {`, `["${RENAME.before}"] = {\n["v"] = 1,\n["guid"] = "${RENAME.alt}",\n},\n["${RENAME.after}"] = {`) : saved);
  const account = path.join(wow, "_forever_", "WTF", "Account", RENAME.account);
  const own = (name) => path.join(account, "91", name, "SavedVariables", "TheFishingLog.lua");
  fs.mkdirSync(path.dirname(own(character.name)), { recursive: true });
  fs.writeFileSync(own(character.name), stage === "before" ? FISHING.char.replace('["duration"] = 600,', '["duration"] = 600,\n["elapsed"] = 600,') : stage === "taken" ? "TheFishingLogChar = {\n}\n\n" : "TheFishingLogChar = {\n}\n");
  if (stage === "taken") fs.writeFileSync(own(RENAME.before), "TheFishingLogChar = {\n}\n\n");
  fs.mkdirSync(path.join(account, "SavedVariables"), { recursive: true });
  fs.writeFileSync(path.join(account, "SavedVariables", "TheFishingLog.lua"), FISHING.account);
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return all.map((s) => s.start);
}

export const SPLIT = { before: "Birch-Fixture", after: "Rowan-Fixture", account: "E2ESPLIT", guid: "Player-4242-0B0C0D0E" };

/**
 * The haul of `sales(now)` as an addon that recorded no GUIDs leaves it around a forced rename. "before": the first two
 * sessions under the old name, whose table holds a GUID only with `guid`. "after": the character came back under the
 * new name, so the addon made a second table for it beside the old one; with `guid` the addon recorded GUIDs by then,
 * and the new table holds one and no `was`. The old chunks keep the old name, and the third session is the new name's.
 * With `guid` and `was`, "after" is instead what an addon that recorded GUIDs leaves: the table moved to the new name,
 * holds the GUID and lists the old name in `was`, and every chunk names the new name.
 */
export function writeSplit(wow, stage, now = Date.now(), { guid = false, was = false } = {}) {
  const all = sales(now).sessions;
  const name = (i) => (stage === "before" || (i < 2 && !was) ? SPLIT.before : SPLIT.after);
  const sessions = stage === "before" ? all.slice(0, 2) : all;
  const chunks = sessions.map((s, i) => chunk(i + 1, name(i), s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  const chars = stage === "before"
    ? { [SPLIT.before]: { v: 1, ...(guid ? { guid: SPLIT.guid } : {}) } }
    : was
      ? { [SPLIT.after]: { v: 1, guid: SPLIT.guid, was: [SPLIT.before] } }
      : { [SPLIT.before]: { v: 1 }, [SPLIT.after]: { v: 1, ...(guid ? { guid: SPLIT.guid } : {}) } };
  const file = savedVariablesPath(wow, { account: SPLIT.account });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", `ScarletDB = ${lua({ v: 1, seq: chunks.length, chunks, buf: [], chars })}`, ""].join("\n"));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return all.map((s) => s.start);
}

/** A SavedVariables store whose chunks carry character names that may not name a folder: one that climbs out of the
 * data folder with `..`, and one the game could never write. A good chunk beside them still exports. */
export const ESCAPE = { name: "Good-Fixture", account: "E2EBAD" };

export function writeEscape(wow) {
  const lines = text([
    [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [10, "ES"],
  ]);
  const chunks = [
    chunk(1, ESCAPE.name, 1796100000, lines, "txt"),
    chunk(2, "../Escape", 1796100100, lines, "txt"),
    chunk(3, "?", 1796100200, lines, "txt"),
  ];
  const db = { v: 1, seq: chunks.length, chunks, buf: [], chars: { [ESCAPE.name]: { v: 1 } } };
  const file = savedVariablesPath(wow, ESCAPE);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", `ScarletDB = ${lua(db)}`, ""].join("\n"));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

export const REDRIDGE = 1433;
export const ROUTE_ACCOUNT = "E2EROUTE";
const ROUTE_START = new Date(2026, 10, 20, 12).getTime() / 1000;
const ROUTE_TICK = 30;
const ROUTE_HERB = 2447;
const ROUTE_HERBS = 12;
const ROUTE_SPELL = 2366;

const routeSession = (day, { level, map, zone, sub, secs, xp, copper, death = null, loot = [], herbs = 0 }) => {
  const ticks = Array.from({ length: secs / ROUTE_TICK }, (_, k) => {
    const at = (k + 1) * ROUTE_TICK;
    return [
      [at, "P", map, 3000 + 40 * k, 4000 + (k % 2) * 300 + 20 * k, 0],
      [at, "X", xp, 1295, 2800, "k", 113],
      [at, "M", copper, 0, 1000 + copper * (k + 1)],
    ];
  }).flat();
  const gathers = Array.from({ length: herbs }, (_, j) => {
    const at = ((j + 1) * secs) / herbs - ROUTE_TICK + 1;
    return [
      [at, "C", ROUTE_SPELL, 1.5],
      [at + 1, "LO", "g", 1617, 1, `${ROUTE_HERB}x1`, 0],
      [at + 1, "I", ROUTE_HERB, 1, "l"],
    ];
  }).flat();
  const loots = loot.map((at) => [at, "LO", "c", 113, 3, "2589x1", 0]);
  const deaths = death ? [[death, "D"], [death, "DL", map, 4990, 4060], [death + 8, "R"]] : [];
  return session(ROUTE_START + day * 86400, [
    [0, "S", "1.15.8", "WARRIOR", "Human", level, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [0, "IN", ROUTE_HERB, "Fixture Herb"],
    [0, "II", ROUTE_HERB, 7, 0, "", 1, 0, 100, 0, 20],
    [1, "Z", map, 0, "none", 0, zone, sub],
    ...[...ticks, ...gathers, ...loots, ...deaths].sort((a, b) => a[0] - b[0]),
    [secs + ROUTE_TICK, "ES"],
  ]);
};

/**
 * Two characters on one account, one session a day with a position every 30 s. Route-Scout ends at level 12.
 * Elwynn Forest: Route-Scout 40 minutes at level 12 (50 XP and 15 copper every 30 s, one death) and Route-Alt 20 minutes at
 * level 11. Westfall: 1 hour each at levels 12 (with 12 herbs) and 10, slower and without deaths but with more money.
 * Redridge Mountains: Route-Scout 20 minutes at level 12. Elwynn Forest at level 9 and Westfall at level 30 (Route-Alt,
 * 3 minutes) fall outside the band of level 12.
 */
export const ROUTE = {
  scout: { name: "Route-Scout", account: ROUTE_ACCOUNT },
  alt: { name: "Route-Alt", account: ROUTE_ACCOUNT },
  sessions: [
    ["scout", routeSession(0, { level: 9, map: ELWYNN, zone: "Elwynn Forest", sub: "Goldshire", secs: 1200, xp: 30, copper: 10 })],
    ["scout", routeSession(1, { level: 12, map: ELWYNN, zone: "Elwynn Forest", sub: "Goldshire", secs: 2400, xp: 50, copper: 15, death: 1232, loot: [102, 402, 1802] })],
    ["alt", routeSession(2, { level: 11, map: ELWYNN, zone: "Elwynn Forest", sub: "Goldshire", secs: 1200, xp: 40, copper: 15, loot: [202] })],
    ["scout", routeSession(3, { level: 12, map: WESTFALL, zone: "Westfall", sub: "Sentinel Hill", secs: 3600, xp: 15, copper: 250, herbs: ROUTE_HERBS })],
    ["alt", routeSession(4, { level: 10, map: WESTFALL, zone: "Westfall", sub: "Sentinel Hill", secs: 3600, xp: 20, copper: 150, loot: [302] })],
    ["scout", routeSession(5, { level: 12, map: REDRIDGE, zone: "Redridge Mountains", sub: "Lakeshire", secs: 1200, xp: 25, copper: 25, loot: [202, 602] })],
    ["alt", routeSession(6, { level: 30, map: WESTFALL, zone: "Westfall", sub: "Sentinel Hill", secs: 180, xp: 100, copper: 20 })],
  ],
};

/** Writes a World of Warcraft folder that holds `ROUTE` alone: both characters in the one store of their account. */
export function writeRoute(wow) {
  const chunks = ROUTE.sessions.map(([who, s], i) => chunk(i + 1, ROUTE[who].name, s.start, text(s.lines), i % 2 ? "txt" : "d64"));
  const chars = Object.fromEntries([ROUTE.scout, ROUTE.alt].map((c) => [c.name, { v: 1 }]));
  const db = { v: 1, seq: chunks.length, chunks, buf: [], chars };
  const file = savedVariablesPath(wow, ROUTE.scout);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, ["", `ScarletDB = ${lua(db)}`, ""].join("\n"));
  return wow;
}

const inOrder = (rows) => rows.map((row, i) => [row, i]).sort(([a, i], [b, j]) => a[0] - b[0] || i - j).map(([row]) => row);
const DIGEST_BEFORE = new Date(2026, 10, 17, 12).getTime() / 1000;
const DIGEST_NOW = new Date(2026, 10, 24, 12).getTime() / 1000;
const DIGEST_REAPER = 4000;
const REAPER_HIT = { spell: 5101, amount: 300, source: "Pit Reaper", over: 0, hp: 0, kind: "c", level: 12, rank: "elite", hits: 3, event: "SPELL_DAMAGE", flags: "ad", npc: DIGEST_REAPER };
const RIVAL_HIT = { amount: 400, source: "Ghost-Rival", over: 0, hp: 0, hits: 1, event: "SWING_DAMAGE", flags: "a" };
const FALL_HIT = { amount: 640, env: 1, over: 12, hp: 0, event: "ENVIRONMENTAL_DAMAGE", type: "Falling", hits: 2, flags: "a" };
const DIGEST_START = (level) => [0, "S", "1.15.8", "WARRIOR", "Human", level, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60];
const DIGEST_ZONE = [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"];

/** The other character of the same player: grouped with `DIGEST` for longer than anyone, but not a companion. */
export const DIGEST_ALT = {
  name: "Digest-Alt",
  account: "E2EDIGESTALT",
  sessions: [session(DIGEST_NOW + 3600, inOrder([DIGEST_START(10), DIGEST_ZONE, [60, "ES"]]))],
};

/** A character with a week of play the week before and a week after it: both levels bands, every superlative, camps, deaths and purchases. */
export const DIGEST = {
  name: "Digest-Lane",
  account: "E2EDIGEST",
  sessions: [
    session(DIGEST_BEFORE, inOrder([
      DIGEST_START(9),
      DIGEST_ZONE,
      [2, "N", DIGEST_REAPER, "Pit Reaper"],
      [3, "SN", 78, "Heroic Strike"],
      [4, "C", 78, ""],
      [5, "C", 78, ""],
      [6, "C", 78, ""],
      [20, "K", 113, 1],
      [30, "K", 113, 1],
      [25, "IN", 5002, "Ashgrove's Mallet"],
      [26, "IQ", 5002, 3],
      [26, "O", 5002, 1, 0, "", ""],
      [30, "W", "f", 1760, 300, 4, ""],
      [31, "W", "m", 3520, 200, 2, ""],
      [40, "GM", 1, "Mira-Vale"],
      [45, "GM", 1, DIGEST_ALT.name],
      [50, "EM", "WAVE"],
      [51, "EM", "WAVE"],
      [52, "EM", "LOL"],
      [53, "WD", "lol", 3],
      [60, "CP", 1, 818, 0],
      [100, "D"],
      [101, ...hit(1, REAPER_HIT)],
      [200, "D"],
      [201, ...hit(1, REAPER_HIT)],
      [300, "D"],
      [301, ...hit(1, FALL_HIT)],
      [420, "TR", 1, "Mira-Vale"],
      [421, "TR", 0, "Mira-Vale", 1, 0, 0, "", ""],
      [430, "IN", 3000, "Digest Longsword"],
      [431, "VB", "b", 3000, 1, 25000, 54],
      [433, "IN", 3001, "Digest Arrow"],
      [434, "VB", "b", 3001, 20, 60000, 54],
      [435, "VB", "r", 3000, 1, 90000, 54],
      [432, "M", -25000, 0, 10000],
      [440, "M", 3500, 0, 13500],
      [500, "Q", 2, 783, 1400, 250],
      [510, "L", 10],
      [540, "CP", 0, 480],
      [600, "GM", 0, "Mira-Vale", 560],
      [645, "GM", 0, DIGEST_ALT.name, 600],
      [520, "SS", "WoWScrnShot_111726_120520.jpg", "c", "lv"],
      [521, "PN", ELWYNN, 4210, 6580, 100, "", "", "Nice spot"],
      [700, "ES"],
    ])),
    session(DIGEST_NOW, inOrder([
      DIGEST_START(10),
      DIGEST_ZONE,
      [2, "N", DIGEST_REAPER, "Pit Reaper"],
      [3, "C", 78, ""],
      [4, "C", 78, ""],
      [20, "K", 113, 1],
      [30, "K", 113, 1],
      [40, "K", 113, 1],
      [50, "IQ", 5002, 3],
      [51, "O", 5002, 1, 0, "", ""],
      [60, "W", "f", 880, 300, 3, ""],
      [61, "W", "a", 880, 120, 0, ""],
      [70, "CP", 1, 818, 0],
      [310, "CP", 0, 240],
      [80, "GM", 1, "Mira-Vale"],
      [85, "GM", 1, DIGEST_ALT.name],
      [380, "GM", 0, "Mira-Vale", 300],
      [885, "GM", 0, DIGEST_ALT.name, 800],
      ...[110, 140, 170, 200].flatMap((at) => [[at, "D"], [at + 1, ...hit(1, RIVAL_HIT)]]),
      [230, "D"],
      [231, ...hit(1, REAPER_HIT)],
      [250, "IN", 5003, "Bolt Pattern"],
      [251, "AU", "y", 9001, 5003, 1, 40000, 0, 0, 0],
      [252, "M", -40000, 0, 5000],
      [300, "Q", 2, 784, 1800, 300],
      [320, "L", 11],
      [330, "SS", "WoWScrnShot_112426_120530.jpg", "c", "lv"],
      [331, "PN", ELWYNN, 4210, 6580, 100, "", "", "Back again"],
      [900, "ES"],
    ])),
  ],
};

/** Writes a World of Warcraft folder that holds `DIGEST` and `DIGEST_ALT`. */
export function writeDigest(wow) {
  for (const character of [DIGEST, DIGEST_ALT]) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}

/** How many lines the recording holds for one character, or for all of them, as the export counts them. */
export const lineCount = ({ later = false, character = null } = {}) =>
  CHARACTERS.filter((c) => !character || c.name === character).reduce(
    (n, c) => n + c.sessions.reduce((m, s) => m + s.lines.length, 0) + (later && c.name === LATER.character ? LATER.lines.length : 0),
    0,
  );

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  const wow = process.argv[2];
  if (!wow) {
    console.error("usage: node e2e/scenario.mjs <folder to write the World of Warcraft folder into> [--later]");
    process.exit(2);
  }
  writeWow(wow, { later: process.argv.includes("--later") });
  console.log(`${wow}: ${CHARACTERS.length} characters, ${lineCount({ later: process.argv.includes("--later") })} lines`);
}

const SHOTS_START = new Date(2026, 10, 22, 12).getTime() / 1000;
const SHOTS_RUN = 175;

const twoDigits = (n) => String(n).padStart(2, "0");

/** The name the client gives a screenshot taken `at` seconds into `SHOTS`, from the local clock. */
export const shotFile = (at, ext, start = SHOTS_START) => {
  const d = new Date((start + at) * 1000);
  return `WoWScrnShot_${twoDigits(d.getMonth() + 1)}${twoDigits(d.getDate())}${twoDigits(d.getFullYear() % 100)}_${twoDigits(d.getHours())}${twoDigits(d.getMinutes())}${twoDigits(d.getSeconds())}.${ext}`;
};

const SHOT_WIDTH = 160;
const SHOT_HEIGHT = 96;

const shotPixel = (base, x, y) => {
  if (x < 4 || y < 4 || x >= SHOT_WIDTH - 4 || y >= SHOT_HEIGHT - 4) return [235, 235, 225];
  return [base[0] + Math.floor(x / 2), base[1] + y, base[2]];
};

const shotPng = (base) => {
  const rows = Buffer.alloc(SHOT_HEIGHT * (1 + SHOT_WIDTH * 3));
  for (let y = 0; y < SHOT_HEIGHT; y++) {
    for (let x = 0; x < SHOT_WIDTH; x++) rows.set(shotPixel(base, x, y), y * (1 + SHOT_WIDTH * 3) + 1 + x * 3);
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(SHOT_WIDTH, 0);
  head.writeUInt32BE(SHOT_HEIGHT, 4);
  head[8] = 8;
  head[9] = 2;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), pngChunk("IHDR", head), pngChunk("IDAT", zlib.deflateSync(rows)), pngChunk("IEND", Buffer.alloc(0))]);
};

const shotTga = (base) => {
  const head = Buffer.alloc(18);
  head[2] = 2;
  head.writeUInt16LE(SHOT_WIDTH, 12);
  head.writeUInt16LE(SHOT_HEIGHT, 14);
  head[16] = 24;
  head[17] = 0x20;
  const body = Buffer.alloc(SHOT_WIDTH * SHOT_HEIGHT * 3);
  for (let y = 0; y < SHOT_HEIGHT; y++) {
    for (let x = 0; x < SHOT_WIDTH; x++) {
      const [r, g, b] = shotPixel(base, x, y);
      body.set([b, g, r], (y * SHOT_WIDTH + x) * 3);
    }
  }
  return Buffer.concat([head, body]);
};

const shotJpeg = (base) => {
  const out = [0xff, 0xd8];
  const segment = (marker, body) => out.push(0xff, marker, (body.length + 2) >> 8, (body.length + 2) & 255, ...body);
  segment(0xdb, [0, ...Array(64).fill(8)]);
  segment(0xc0, [8, SHOT_HEIGHT >> 8, SHOT_HEIGHT & 255, SHOT_WIDTH >> 8, SHOT_WIDTH & 255, 3, 1, 0x11, 0, 2, 0x11, 0, 3, 0x11, 0]);
  segment(0xc4, [0x00, 0, 0, 0, 9, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8]);
  segment(0xc4, [0x10, 1, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]);
  segment(0xda, [3, 1, 0x00, 2, 0x00, 3, 0x00, 0, 63, 0]);
  let bits = 0;
  let count = 0;
  const put = (value, length) => {
    for (let i = length - 1; i >= 0; i--) {
      bits = (bits << 1) | ((value >> i) & 1);
      if (++count === 8) {
        out.push(bits);
        if (bits === 0xff) out.push(0);
        bits = count = 0;
      }
    }
  };
  const last = [0, 0, 0];
  for (let by = 0; by < SHOT_HEIGHT / 8; by++) {
    for (let bx = 0; bx < SHOT_WIDTH / 8; bx++) {
      const [r, g, b] = shotPixel(base, bx * 8 + 4, by * 8 + 4);
      const planes = [0.299 * r + 0.587 * g + 0.114 * b, 128 - 0.168736 * r - 0.331264 * g + 0.5 * b, 128 + 0.5 * r - 0.418688 * g - 0.081312 * b];
      planes.forEach((value, c) => {
        const level = Math.round(Math.min(255, Math.max(0, value))) - 128;
        const diff = level - last[c];
        last[c] = level;
        const size = diff === 0 ? 0 : Math.floor(Math.log2(Math.abs(diff))) + 1;
        put(size, 4);
        if (size) put(diff > 0 ? diff : diff + (1 << size) - 1, size);
        put(0, 1);
      });
    }
  }
  while (count) put(1, 1);
  out.push(0xff, 0xd9);
  return Buffer.from(out);
};

const shotsSession = (extra = []) =>
  session(SHOTS_START, inOrder([
    [0, "S", "1.15.8", "WARRIOR", "Human", 5, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3500, 60],
    [0, "ST", 5, 3500, 26, 21, 24, 20, 21, 180, 220, 100, 8],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [1, "SZ", ELWYNN, "Goldshire", 4210, 6580],
    ...walk(5, ELWYNN, [[4210, 6580, 0], [4260, 6620, 14], [4320, 6660, 13], [4390, 6700, 13], [4450, 6760, 12], [4510, 6830, 12]]),
    [30, "N", 113, "Stonetusk Boar"],
    [36, "K", 113, 1],
    [36, "F", 0, 8],
    [36, "X", 95, 1295, 2800, "k", 113],
    [50, "L", 6],
    [51, "SS", shotFile(51, "jpg"), "", "lv"],
    [70, "B", 2001, "Foreman Ashgrove"],
    [71, "SS", shotFile(71, "jpg"), "", "bk"],
    [90, "PN", ELWYNN, 4390, 6700, 82, 113, 40, "Boar farm spot"],
    [91, "SS", shotFile(91, "jpg"), "", "pn"],
    [100, "SS", shotFile(100, "png"), "", "de"],
    [101, "SS", shotFile(101, "png"), "", "ep"],
    [110, "PN", ELWYNN, 4510, 6830, 55, "", "", "Second spot"],
    [115, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [116, "GP", 1, 5],
    [120, "N", 2002, "Gearwright Mox"],
    [121, "E", 1, 2002, 1, 5, "Gearwright Mox"],
    [122, "K", 2002, 1, "m1"],
    [123, "E", 0, 2002, 1, 60],
    [124, "B", 2002, "Gearwright Mox"],
    [125, "SS", shotFile(125, "jpg"), "", "bk"],
    [127, "N", 2003, "Shade of Mox"],
    [128, "B", 2003, "Shade of Mox"],
    [140, "Z", 33, 33, "party", 1, "Shadowfang Keep", "Shadowfang Keep"],
    [141, "GP", 1, 5],
    [150, "SS", shotFile(150, "png"), "", "bk"],
    [156, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [157, "GP", 1, 5],
    [165, "SS", shotFile(165, "png"), "", "bk"],
    [170, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [SHOTS_RUN, "ES"],
    ...extra,
  ]));

/** A character with a level up, a boss kill, a death, an epic item and two pins, most of them with a screenshot in a folder `writeShots` fills. */
export const SHOTS = { name: "Shot-Lane", account: "E2ESHOT", sessions: [shotsSession()] };

/** `SHOTS` with the death its screenshot belongs to, a walked route in Elwynn Forest and a level up: every moment a share card can be made of. */
export const SHARE = { name: "Share-Lane", account: "E2ESHARE", sessions: [shotsSession([[100, "D"], [100, "DL", ELWYNN, 4390, 6700], [108, "R"], ...walk(55, ELWYNN, [[4510, 6830, 12], [4560, 6900, 11], [4600, 6980, 10], [4640, 7060, 10], [4700, 7120, 9]])])] };

/** The `from` and `to` of the session of `SHOTS`, in milliseconds. */
export const shotsSpan = () => [SHOTS_START * 1000, (SHOTS_START + SHOTS_RUN) * 1000];

/**
 * Writes a World of Warcraft folder that holds `SHOTS` and its invented screenshots: a JPEG named for the second of its
 * line, a PNG one second later than its line says, a TGA on the line's second but not its extension, two PNGs a second
 * apart that are each a second later than their lines say, a boss kill in a second dungeon between two runs of the
 * first, a last one in the second run, and a picture no line belongs to. Returns the names of the
 * pictures in the order of the moments they match.
 */
export function writeShots(wow, character = SHOTS) {
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  const shots = path.join(wow, "_forever_", "Screenshots");
  fs.mkdirSync(shots, { recursive: true });
  const names = [shotFile(51, "jpg"), shotFile(72, "png"), shotFile(91, "tga"), shotFile(101, "png"), shotFile(102, "png"), shotFile(125, "png"), shotFile(150, "png"), shotFile(165, "png")];
  fs.writeFileSync(path.join(shots, names[0]), shotJpeg([40, 60, 140]));
  fs.writeFileSync(path.join(shots, names[1]), shotPng([150, 40, 50]));
  fs.writeFileSync(path.join(shots, names[2]), shotTga([40, 120, 60]));
  fs.writeFileSync(path.join(shots, names[3]), shotPng([30, 200, 60]));
  fs.writeFileSync(path.join(shots, names[4]), shotPng([60, 60, 220]));
  fs.writeFileSync(path.join(shots, names[5]), shotPng([200, 150, 40]));
  fs.writeFileSync(path.join(shots, names[6]), shotPng([40, 200, 50]));
  fs.writeFileSync(path.join(shots, names[7]), shotPng([60, 40, 200]));
  fs.writeFileSync(path.join(shots, "WoWScrnShot_010100_000000.jpg"), shotJpeg([90, 90, 90]));
  return names;
}

const clearedSession = () => {
  const bosses = [[2001, "Foreman Ashgrove"], [2002, "Gearwright Mox"], [2003, "Captain Vane"]];
  const inside = bosses.flatMap(([npc, name], i) => [["N", npc, name], ["E", 1, npc, 1, 5, name], ["K", npc, 1, `c${i}`], ["KP", npc, DEADMINES, 10100 + i * 100, 8300, 150], ["E", 0, npc, 1, 95], ["B", npc, name]]);
  let at = 100;
  return session(DELVE_START + 5 * GRIND_DAY, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [60, "Z", 1581, DEADMINES, "party", 1, "The Deadmines", "The Deadmines"],
    [61, "GP", 1, 5],
    ...inside.map((row) => [at++, ...row]),
    [at + 20, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    [at + 30, "ES"],
  ]);
};

/** A character with one complete run of the invented dungeon of `DELVE`: all three of its bosses killed. */
export const CLEARED = { name: "Clear-Lane", account: "E2ECLEAR", sessions: [clearedSession()] };

/** Writes a World of Warcraft folder that holds `SHARE` with its screenshots, `CLEARED` and the dungeon catalog of `DELVE`. */
export function writeShare(wow) {
  writeShots(wow, SHARE);
  writeDungeons(wow);
  const file = savedVariablesPath(wow, CLEARED);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(CLEARED, null));
  return wow;
}

const JOURNEY_START = new Date(2026, 10, 23, 12).getTime() / 1000;
const JOURNEY_RUN = 120;
const journeyShot = (at, ext) => shotFile(at, ext, JOURNEY_START);

const journeySession = () =>
  session(JOURNEY_START, [
    [0, "S", "1.15.8", "WARRIOR", "Human", 1, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 1, 3600, 0, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
    ...walk(5, ELWYNN, [[4210, 6580, 0], [4260, 6620, 14], [4320, 6660, 13], [4390, 6700, 13], [4450, 6760, 12], [4510, 6830, 12], [4600, 6880, 11], [4700, 6900, 10], [4800, 6860, 9], [4880, 6800, 8], [4940, 6700, 7]]),
    [22, "L", 2],
    [23, "SS", journeyShot(23, "png"), "", "lv"],
    [32, "D"],
    [32, "DL", ELWYNN, 4800, 6860],
    [32, ...hit(1, { amount: 300, source: "Defias Thug", over: 5, hp: 0, kind: "c", level: 5, rank: "normal", hits: 1, event: "SWING_DAMAGE", flags: "ad", npc: 38 })],
    [42, "B", 2001, "Foreman Ashgrove"],
    [43, "SS", journeyShot(43, "png"), "", "bk"],
    [58, "Z", WESTFALL, 0, "none", 0, "Westfall", "Sentinel Hill"],
    ...walk(60, WESTFALL, [[5650, 4760, 0], [5600, 4900, 1], [5520, 5050, 2], [5420, 5200, 3], [5300, 5300, 3], [5180, 5280, 4], [5080, 5160, 5], [5020, 5000, 6], [5100, 4860, 7], [5240, 4780, 8]]),
    [70, "IN", 2802, "Fixture Blade of Embers"],
    [70, "IQ", 2802, 4],
    [70, "O", 2802, 1, 0, "", ""],
    [71, "SS", journeyShot(71, "jpg"), "", "ep"],
    [88, "PN", WESTFALL, 5080, 5160, 82, 113, 40, "Lookout over the farm"],
    [JOURNEY_RUN, "ES"],
  ]);

/** A character whose recorded path crosses Elwynn Forest into Westfall with a level-up, a death, a boss kill, an epic item and a pin; the death has no screenshot, the pin none of its own. */
export const JOURNEY = { name: "Trail-Lane", account: "E2EJOURNEY", sessions: [journeySession()] };

const LONG_VISITS = 1600;
const LONG_DUNGEON = 1581;

const longSession = () => {
  const lines = [
    [0, "S", "1.15.8", "WARRIOR", "Human", 1, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 1, 3600, 0, 60],
    [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
  ];
  let at = 2;
  let n = 0;
  const circle = (i) => {
    const angle = (i * 25) / 3000;
    return [Math.round(5000 + 3000 * Math.cos(angle)), Math.round(5000 + 3000 * Math.sin(angle)), i % 7];
  };
  for (let v = 0; v < LONG_VISITS; v++) {
    for (let k = 0; k < 5; k++, n++) lines.push([at++, "P", ELWYNN, ...circle(n)]);
    const [x, y, f] = circle(n);
    if (v < LONG_VISITS - 1) for (let k = 0; k < 2 + (v % 2); k++) lines.push([at++, "P", WESTFALL, x, y, f]);
    if (v === 20) lines.push([at++, "L", 2]);
  }
  lines.push([at++, "Z", WESTFALL, 0, "none", 0, "Westfall", "Sentinel Hill"]);
  for (let k = 0; k < 200; k++) lines.push([at++, "P", WESTFALL, 5000 + k * 10, 4000 + k * 5, k % 8]);
  lines.push([at++, "Z", LONG_DUNGEON, 36, "party", 1, "The Deadmines", "The Deadmines"]);
  lines.push([at + 5, "B", 2001, "Mr. Smite"], [at + 7, "B", 2002, "Cookie"]);
  at += 30;
  lines.push([at, "D"], [at, "DL", LONG_DUNGEON, 2500, 3500]);
  lines.push([at, ...hit(1, { amount: 300, source: "Defias Thug", over: 5, hp: 0, kind: "c", level: 5, rank: "normal", hits: 1, event: "SWING_DAMAGE", flags: "ad", npc: 38 })]);
  lines.push([at + 40, "ES"]);
  return session(JOURNEY_START + 7200, lines);
};

/** A character with years of play in miniature: thousands of path points in one zone with border flicker into the next, a real walk, then a dungeon with no path rows where two bosses fall and the character dies. */
export const LONG = { name: "Long-Lane", account: "E2ELONG", sessions: [longSession()] };

/** Writes a World of Warcraft folder that holds `LONG`. */
export function writeLong(wow) {
  const file = savedVariablesPath(wow, LONG);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(LONG, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
}

/** A character with a session and a level-up but no path points, so it has no journey. */
export const NO_PATH = {
  name: "Still-Lane",
  account: "E2ESTILL",
  sessions: [
    session(JOURNEY_START + 3600, [
      [0, "S", "1.15.8", "MAGE", "Gnome", 3, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 1, 3600, 0, 60],
      [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
      [20, "L", 4],
      [60, "ES"],
    ]),
  ],
};

/**
 * Writes a World of Warcraft folder that holds `JOURNEY`, `NO_PATH` and the pictures for the level-up, the boss kill
 * and the epic item. Returns their names in that order.
 */
export function writeJourney(wow) {
  for (const who of [JOURNEY, NO_PATH]) {
    const file = savedVariablesPath(wow, who);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(who, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  const shots = path.join(wow, "_forever_", "Screenshots");
  fs.mkdirSync(shots, { recursive: true });
  const names = [journeyShot(23, "png"), journeyShot(43, "png"), journeyShot(71, "jpg")];
  fs.writeFileSync(path.join(shots, names[0]), shotPng([40, 60, 200]));
  fs.writeFileSync(path.join(shots, names[1]), shotPng([180, 50, 60]));
  fs.writeFileSync(path.join(shots, names[2]), shotJpeg([60, 150, 80]));
  return names;
}

const wdbFile = (magic, version, records) => {
  const head = Buffer.alloc(24);
  head.write(magic, 0, "latin1");
  head.writeUInt32LE(71139, 4);
  head.write("SUne", 8, "latin1");
  head.writeUInt32LE(version, 16);
  const body = records.map(([id, payload]) => {
    const start = Buffer.alloc(8);
    start.writeUInt32LE(id, 0);
    start.writeUInt32LE(payload.length, 4);
    return Buffer.concat([start, payload]);
  });
  return Buffer.concat([head, ...body, Buffer.alloc(8)]);
};

const creatureRecord = (name, [type, family, rank]) => {
  const cstring = Buffer.from(`${name}\0`);
  const head = Buffer.alloc(15);
  head.writeUInt16LE(cstring.length, 4);
  const tail = Buffer.alloc(40);
  tail[12] = type;
  tail.writeUInt32LE(family, 13);
  tail[17] = rank;
  return Buffer.concat([head, cstring, tail]);
};

const objectRecord = (name) => {
  const head = Buffer.alloc(8);
  head.writeUInt32LE(3, 0);
  return Buffer.concat([head, Buffer.from(`${name}\0`), Buffer.alloc(60)]);
};

const hotfixFile = (entries) => {
  const head = Buffer.alloc(44);
  head.write("XFTH", 0, "latin1");
  head.writeUInt32LE(9, 4);
  head.writeUInt32LE(71139, 8);
  return Buffer.concat([
    head,
    ...entries.map(([table, id, name]) => {
      const data = Buffer.from(`${name}\0`);
      const entry = Buffer.alloc(32);
      entry.write("XFTH", 0, "latin1");
      entry.writeInt32LE(91, 4);
      entry.writeUInt32LE(table, 16);
      entry.writeInt32LE(id, 20);
      entry.writeUInt32LE(data.length, 24);
      entry[28] = 1;
      return Buffer.concat([entry, data]);
    }),
  ]);
};

export const CACHED = {
  boar: 90002,
  humanoid: 90003,
  named: 90004,
  pinned: 90005,
  incubus: 90006,
  ally: 90007,
  threat: 90008,
  typedLater: 90009,
  object: 90101,
  spell: 90201,
  item: 90301,
};

const INCUBUS_FAMILY = 302;

const cachedOpening = [
  [0, "S", "1.15.8", "WARRIOR", "Human", 20, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
  [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
];

const cachedSession = (start) =>
  session(start, [
    ...cachedOpening,
    [5, "K", CACHED.boar, 1, ""],
    [6, "NS", CACHED.humanoid, 5, "elite", "Humanoid", 7, "", "", 4, ELWYNN, 100, 100],
    [7, "N", CACHED.named, "Own Name"],
    [8, "K", CACHED.named, 1, ""],
    [9, "LO", "g", CACHED.object, 1, "", "", ""],
    [10, "C", CACHED.spell, ""],
    [11, "O", CACHED.item, 1, "", "", ""],
    [12, "VG", "s", 501, 0, CACHED.pinned, ELWYNN, 5000, 5000, ""],
    [13, "K", CACHED.incubus, 1, ""],
    [14, "K", CACHED.ally, 0, ""],
    [15, "K", CACHED.threat, 2, ""],
    [16, "K", CACHED.typedLater, 1, ""],
    [60, "ES"],
  ]);

const cachedLaterSession = (start) =>
  session(start, [
    ...cachedOpening,
    [5, "K", CACHED.boar, 1, ""],
    [6, "NS", CACHED.typedLater, 9, "normal", "Beast", 1, "", "", 4, ELWYNN, 100, 100],
    [60, "ES"],
  ]);

/**
 * A character whose sessions use creatures, an object, a spell and an item that only the client's caches name: a boar
 * killed in both sessions, a creature only on a map pin, one a party member killed, one that died on the player's
 * threat list, one the second session's own `NS` types, and one of a family id above 255. Its time is counted back
 * from `now`.
 */
export const cached = (now = Date.now()) => ({
  name: "Cache-Fixture",
  account: "E2ECACHE",
  sessions: [cachedSession(noonDaysAgo(now, 1)), cachedLaterSession(noonDaysAgo(now, 1) + 2 * 3600)],
});

/** Writes a World of Warcraft folder that holds `cached(now)` and the client caches that name what it uses. */
export function writeCached(wow, now = Date.now()) {
  const character = cached(now);
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  const wdb = path.join(wow, "_forever_", "Cache", "WDB", "enUS");
  const adb = path.join(wow, "_forever_", "Cache", "ADB", "enUS");
  fs.mkdirSync(wdb, { recursive: true });
  fs.mkdirSync(adb, { recursive: true });
  fs.writeFileSync(
    path.join(wdb, "creaturecache.wdb"),
    wdbFile("BOMW", 4, [
      [CACHED.boar, creatureRecord("Cache Boar", [1, 5, 1])],
      [CACHED.humanoid, creatureRecord("Cache Humanoid", [7, 0, 0])],
      [CACHED.named, creatureRecord("Cache Named", [7, 0, 2])],
      [CACHED.pinned, creatureRecord("Cache Pinned", [7, 0, 4])],
      [CACHED.incubus, creatureRecord("Cache Incubus", [3, INCUBUS_FAMILY, 0])],
      [CACHED.ally, creatureRecord("Cache Ally", [7, 0, 1])],
      [CACHED.threat, creatureRecord("Cache Threat", [6, 0, 0])],
      [CACHED.typedLater, creatureRecord("Cache Typed Later", [7, 0, 1])],
    ]),
  );
  fs.writeFileSync(path.join(wdb, "gameobjectcache.wdb"), wdbFile("BOGW", 4, [[CACHED.object, objectRecord("Cache Chest")]]));
  fs.writeFileSync(
    path.join(adb, "DBCache.bin"),
    hotfixFile([
      [0x46c66698, CACHED.spell, "Cache Bolt"],
      [0x198e28b5, CACHED.item, "Cache Ore"],
    ]),
  );
  return wow;
}
