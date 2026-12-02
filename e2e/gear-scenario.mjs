// Invented characters for the Gear section of the Character page: Gear-Bench, with two sessions of gear lines in both
// forms of `G`, and Bare-Bench, which has recorded none.

import fs from "node:fs";
import path from "node:path";
import { ELWYNN, savedVariables, savedVariablesPath } from "./scenario.mjs";

export const GEAR = { name: "Gear-Bench", account: "E2EGEAR", start: 1795600000 };
export const BARE = { name: "Bare-Bench", account: "E2EBARE", start: 1795600000 };

export const GEAR_ITEMS = {
  oldHelm: 11000,
  helm: 11001,
  pendant: 11002,
  cloak: 11003,
  shirt: 11004,
  mace: 11005,
  chest: 11006,
  ring: 11007,
  trinket: 11008,
  ruby: 11101,
};

export const HELM_TIP = "Gladiator Helm of the Wolf | Binds when equipped | Head | Plate | 120 Armor | +14 Stamina | Enchanted: Arcanum of Focus | Requires Level 50";
export const CHEST_TIP = "Bonebreaker Chest of the Bear | Binds when picked up | Chest | Mail | 210 Armor | +22 Strength | +9 Stamina | Socket Bonus: +2 Strength";
export const TRINKET_TIP = "Use: Spins a cog | Cooldown 2 min";

export const gearLines = () => {
  const lines = [];
  const at = (seconds, ...fields) => lines.push([seconds, ...fields]);
  const I = GEAR_ITEMS;
  at(0, "S", "1.15.8", "WARRIOR", "Human", 60, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60);
  at(1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire");
  for (const [id, name] of [[I.oldHelm, "Dented Helm"], [I.helm, "Gladiator Helm"], [I.pendant, "Pendant of Stone"], [I.cloak, "Plain Cloak"], [I.shirt, "Worn Shirt"], [I.mace, "Iron Mace"], [I.chest, "Bonebreaker Chest"], [I.ring, "Ring of Wit"], [I.trinket, "Cog Trinket"], [I.ruby, "Bold Ruby"]]) at(1, "IN", id, name);
  at(1, "IQ", I.oldHelm, 1);
  at(1, "IQ", I.helm, 4);
  at(1, "IQ", I.pendant, 3);
  at(1, "IQ", I.cloak, 1);
  at(1, "IQ", I.chest, 2);
  at(1, "IQ", I.ring, 0);
  at(1, "IQ", I.trinket, 5);
  at(1, "II", I.pendant, 4, 0, "INVTYPE_NECK", 52, 40, 12345, 2, 1);
  at(1, "II", I.mace, 2, 4, "INVTYPE_WEAPONMAINHAND", 30, 25, 900, 1, 1);
  at(1, "II", I.chest, 4, 3, "INVTYPE_CHEST", 48, 40, 5000, 1, 1);
  at(1, "IT", I.trinket, TRINKET_TIP);
  at(2, "G", 1, I.oldHelm, 0, 0, 0, 0, "");
  at(2, "GT", 1, I.oldHelm, "Dented Helm | Head | Cloth | 12 Armor");
  at(2, "G", 2, I.pendant, 0, 0, 0, 0, "");
  at(2, "G", 15, I.cloak, 0, 0, 0);
  at(2, "G", 4, I.shirt, 0, 0, 0, 0, "");
  at(2, "G", 5, I.chest, 0, 0, 0, 1891, String(I.ruby));
  at(2, "GT", 5, I.chest, CHEST_TIP);
  at(2, "G", 16, I.mace, 0, 0, 0, 0, "");
  at(2, "G", 11, I.ring, 0, 0, 0, 0, "");
  at(2, "G", 13, I.trinket, 0, 0, 0, 0, "");
  at(3, "SC", "s", "str", 120);
  at(3, "SC", "s", "sta", 150);
  at(3, "SC", "s", "armor", 2345);
  at(3, "SC", "s", "ap", 410);
  at(3, "SC", "s", "crit", 4);
  at(3, "SC", "s", "hit", 3);
  at(3, "SC", "s", "swing", 2.6);
  at(3, "SC", "s", "sp", 88);
  at(3, "SC", "s", "dodge", 4.5);
  at(3, "SC", "s", "rfire", 10);
  at(3, "SC", "s", "ilvl", 45);
  for (const [key, value] of [["agi",80],["int",40],["spi",45],["hp",4200],["mp",100],["exp",2],["haste",0],["scrit",1.5],["shit",0],["shaste",0],["regen",0],["parry",5],["rholy",0],["rnature",0],["rfrost",5],["rshadow",25],["rarcane",0]]) at(3, "SC", "s", key, value);
  at(3, "SC", "s", "unlisted", 1);
  at(60, "EN", 15, I.cloak, 849, "", "0", "");
  at(100, "G", 1, I.helm, 0, 0, 0, 2564, String(I.ruby));
  at(100, "EN", 1, I.helm, 2564, String(I.ruby), "0", "");
  at(100, "GT", 1, I.helm, HELM_TIP);
  at(101, "G", 4, 0, 0, 0, 0, 0, "");
  at(110, "SC", "g", "crit", 5.25);
  at(120, "ES");
  return lines;
};

export const gearLaterLines = () => {
  const I = GEAR_ITEMS;
  return [
    [0, "S", "1.15.8", "WARRIOR", "Human", 60, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
    [1, "G", 11, I.ring, 0, 0, 0, 0, String(I.ruby)],
    [2, "G", 16, I.mace, 0, 0, 0, 0, ""],
    [30, "ES"],
  ];
};

/** Writes a World of Warcraft folder that holds the two gear characters. */
export function writeGear(wow) {
  const characters = [
    { ...GEAR, sessions: [{ start: GEAR.start, lines: gearLines() },{ start: GEAR.start + 86400, lines: gearLaterLines() }] },
    {
      ...BARE,
      sessions: [
        {
          start: BARE.start,
          lines: [
            [0, "S", "1.15.8", "WARRIOR", "Human", 12, "Alliance", "0.9.0", 1, "Forever", 1, 11508, 5, 3600, 3843, 60],
            [1, "Z", ELWYNN, 0, "none", 0, "Elwynn Forest", "Goldshire"],
            [30, "ES"],
          ],
        },
      ],
    },
  ];
  for (const character of characters) {
    const file = savedVariablesPath(wow, character);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, savedVariables(character, null));
  }
  fs.mkdirSync(path.join(wow, "_forever_", "Interface", "AddOns", "Scarlet"), { recursive: true });
  return wow;
}
