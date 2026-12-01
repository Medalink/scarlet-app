// An invented character for the Impact page: one session of 48 fights around two milestones.

import fs from "node:fs";
import path from "node:path";
import { ELWYNN, savedVariables, savedVariablesPath } from "./scenario.mjs";

const NPC = 113;

/**
 * Upgrade-Bench holds one session that starts at level 29 and ends at level 31:
 * - 24 fights at level 29. The first four are outliers that the 20-fight window leaves out. Of the other 20, one has
 *   no kill, a zone change and a 400 s pause leave two without a downtime, and the last has 500 damage per second.
 * - Two gear changes and an enchant with a gem, 4 to 11 s after the last of those fights: one milestone at level 29.
 * - 21 fights after it, 15 s apart, 24 s long with 2 kills each. The seventh has no damage meter line, the fourth
 *   follows a zone change, level 30 arrives after the tenth and the last has 9999 damage per second.
 * - A Legacy rank bought after them: a second milestone at level 30, followed by 3 fights and level 31.
 */
export const BENCH = { name: "Upgrade-Bench", account: "E2EBENCH", start: 1795500000 };

export const BENCH_ITEMS = { rustyHelm: 1001, chestplate: 1005, steelHelm: 2001, pauldrons: 2003, ruby: 3001 };

export const benchLines = () => {
  const lines = [];
  const at = (seconds, ...fields) => lines.push([seconds, ...fields]);
  const fight = (start, { seconds, kills, dps }) => {
    at(start, "F", 1);
    for (let kill = 0; kill < kills; kill++) at(start + seconds - 1, "K", NPC, 1);
    at(start + seconds, "F", 0, seconds);
    if (dps != null) at(start + seconds + 1, "DM", "d", dps * seconds, dps, seconds);
    return start + seconds;
  };
  const zone = (seconds) => at(seconds, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire");

  at(0, "S", "1.15.8", "WARRIOR", "Human", 29, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60);
  zone(1);
  at(1, "IN", BENCH_ITEMS.rustyHelm, "Rusty Helm");
  at(1, "IN", BENCH_ITEMS.chestplate, "Worn Chestplate");
  at(1, "IN", BENCH_ITEMS.steelHelm, "Steel Helm");
  at(1, "IN", BENCH_ITEMS.pauldrons, "Steel Pauldrons");
  at(1, "IN", BENCH_ITEMS.ruby, "Bold Ruby");
  at(2, "G", 1, BENCH_ITEMS.rustyHelm, 0, 0, 0);
  at(2, "G", 5, BENCH_ITEMS.chestplate, 0, 0, 0);
  at(3, "EN", 5, BENCH_ITEMS.chestplate, 1891, "", "0", "");
  at(4, "SC", "s", "ap", 120);
  at(4, "SC", "s", "crit", 5.25);
  at(4, "TY", 161, "Warfare");
  at(4, "TY", 162, "Guardianship");
  at(4, "SN", 7001, "Bench Strike");
  at(4, "SN", 7002, "Bench Guard");
  at(4, "TV", 1, 1, 29, "a1b2c3d4");
  at(4, "TD", 1, 9001, 1020, 2130, 1, 3, 161, "9001:7001:3", "9002:0");
  at(4, "TD", 1, 9002, 1020, 2730, 0, 2, 161, "9002:7002:2", "");
  at(5, "TG", "s", 1, 1, "", "", 1, "161:1:0,162:0:1", 0, 1, 1, "");
  at(5, "TA", 1, 9001, 9001, 1, "", 3, 7001, 161, "s");
  at(5, "ST", 29, 81234, 40, 31, 38, 20, 22, 300, 500, 100, 12);

  let start = 10;
  let end = 0;
  for (let i = 0; i < 24; i++) {
    const outlier = i < 4;
    const kill = i - (i > 9 ? 5 : 4);
    end = fight(start, {
      seconds: outlier || i === 9 ? 30 : [20, 30, 40][kill % 3],
      kills: i === 9 ? 0 : 2,
      dps: outlier ? 9999 : i === 23 ? 500 : 100 + i - 4,
    });
    if (i === 11) zone(end + 10);
    start = end + (i === 15 ? 400 : 20);
  }

  at(end + 4, "G", 1, BENCH_ITEMS.steelHelm, 0, 0, 0);
  at(end + 9, "G", 3, BENCH_ITEMS.pauldrons, 0, 0, 0);
  at(end + 11, "EN", 1, BENCH_ITEMS.steelHelm, 2564, String(BENCH_ITEMS.ruby), "0", "");

  start = end + 15;
  for (let j = 0; j < 21; j++) {
    end = fight(start, { seconds: 24, kills: 2, dps: j === 7 ? null : j === 20 ? 9999 : 130 + j });
    if (j === 2) zone(end + 7);
    if (j === 9) {
      at(end + 5, "L", 30);
      at(end + 6, "ST", 30, 82000, 44, 33, 41, 20, 23, 330, 540, 100, 14);
      at(end + 6, "SC", "l", "ap", 138);
      at(end + 6, "SC", "l", "crit", 6.5);
    }
    start = end + 15;
  }

  at(end + 5, "LN", 1189, 110400, 136900, 1, 0, 1, 3, 1225600, "c", "Hardy Traveller");

  start = end + 15;
  for (const dps of [160, 170, 180]) {
    end = fight(start, { seconds: 24, kills: 2, dps });
    start = end + 15;
  }

  at(end + 10, "L", 31);
  at(end + 11, "ST", 31, 83000, 48, 35, 44, 21, 24, 360, 580, 110, 16);
  at(end + 11, "SC", "l", "ap", 150);
  at(end + 11, "SC", "l", "crit", 7.75);
  at(end + 40, "ES");
  return lines;
};

/** Writes a World of Warcraft folder that holds Upgrade-Bench alone. */
export function writeBench(wow) {
  const character = { name: BENCH.name, account: BENCH.account, sessions: [{ start: BENCH.start, lines: benchLines() }] };
  const file = savedVariablesPath(wow, character);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, savedVariables(character, null));
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}
