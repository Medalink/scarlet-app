// The Character page's Gear section: the equipment slots of the character's last reading, drawn as the game's character
// screen, with the stats between the two columns. Drawn from the `gear` command.

import { invoke, el, elText, num, money } from "../lib.js";

const SLOT_NAME = {
  1: "Head",
  2: "Neck",
  3: "Shoulders",
  4: "Shirt",
  5: "Chest",
  6: "Waist",
  7: "Legs",
  8: "Feet",
  9: "Wrists",
  10: "Hands",
  11: "Finger",
  12: "Finger",
  13: "Trinket",
  14: "Trinket",
  15: "Back",
  16: "Main hand",
  17: "Off hand",
  18: "Ranged",
  19: "Tabard",
};

const LEFT = [1, 2, 3, 15, 5, 4, 19, 9];
const RIGHT = [10, 6, 7, 8, 11, 12, 13, 14];
const WEAPONS = [16, 17, 18];

const QUALITY = ["poor", "common", "uncommon", "rare", "epic", "legendary"];

const EQUIP_NAME = {
  HEAD: "Head",
  NECK: "Neck",
  SHOULDER: "Shoulders",
  BODY: "Shirt",
  CHEST: "Chest",
  ROBE: "Chest",
  WAIST: "Waist",
  LEGS: "Legs",
  FEET: "Feet",
  WRIST: "Wrists",
  HAND: "Hands",
  FINGER: "Finger",
  TRINKET: "Trinket",
  CLOAK: "Back",
  WEAPON: "One-hand",
  SHIELD: "Off hand",
  "2HWEAPON": "Two-hand",
  WEAPONMAINHAND: "Main hand",
  WEAPONOFFHAND: "Off hand",
  HOLDABLE: "Off hand",
  RANGED: "Ranged",
  RANGEDRIGHT: "Ranged",
  THROWN: "Thrown",
  RELIC: "Relic",
  TABARD: "Tabard",
};

const ARMOR_TYPE = { 1: "Cloth", 2: "Leather", 3: "Mail", 4: "Plate", 6: "Shield" };
const WEAPON_TYPE = {
  0: "Axe",
  1: "Two-handed axe",
  2: "Bow",
  3: "Gun",
  4: "Mace",
  5: "Two-handed mace",
  6: "Polearm",
  7: "Sword",
  8: "Two-handed sword",
  10: "Staff",
  13: "Fist weapon",
  14: "Miscellaneous",
  15: "Dagger",
  16: "Thrown",
  18: "Crossbow",
  19: "Wand",
  20: "Fishing pole",
};
const BIND = { 1: "Binds when picked up", 2: "Binds when equipped", 3: "Binds when used", 4: "Quest item" };

const PERCENT = new Set(["crit", "rcrit", "scrit", "hit", "shit", "haste", "rhaste", "shaste", "dodge", "parry", "block"]);

const GROUPS = [
  ["Base", [["str", "Strength"], ["agi", "Agility"], ["sta", "Stamina"], ["int", "Intellect"], ["spi", "Spirit"], ["armor", "Armor"], ["hp", "Health"], ["mp", "Power"], ["ilvl", "Item level"]]],
  ["Melee", [["ap", "Attack power"], ["crit", "Crit chance"], ["hit", "Hit chance"], ["haste", "Haste"], ["exp", "Expertise"], ["swing", "Swing time"]]],
  ["Ranged", [["rap", "Attack power"], ["rcrit", "Crit chance"], ["rhaste", "Haste"]]],
  ["Spell", [["sp", "Spell power"], ["heal", "Healing power"], ["scrit", "Crit chance"], ["shit", "Hit chance"], ["shaste", "Haste"], ["regen", "Mana regeneration"]]],
  ["Defenses", [["dodge", "Dodge chance"], ["parry", "Parry chance"], ["block", "Block chance"]]],
  ["Resistances", [["rholy", "Holy"], ["rfire", "Fire"], ["rnature", "Nature"], ["rfrost", "Frost"], ["rshadow", "Shadow"], ["rarcane", "Arcane"]]],
];

const statValue = (key, v) => (PERCENT.has(key) ? `${v.toFixed(2)}%` : Number.isInteger(v) ? num(v) : v.toFixed(2));

const qualityName = (q) => QUALITY[q] ?? null;
const qualityVar = (q) => (QUALITY[q] ? `var(--q-${QUALITY[q]})` : "var(--text)");

const icons = new Map();
const waiting = [];
let flying = 0;
const IN_FLIGHT = 4;

function pump() {
  while (flying < IN_FLIGHT && waiting.length) {
    const next = waiting.shift();
    flying += 1;
    invoke("gear_icon", { itemId: next.id })
      .then(next.resolve, () => next.resolve(null))
      .finally(() => {
        flying -= 1;
        pump();
      });
  }
}

function iconFor(id) {
  if (!icons.has(id)) icons.set(id, new Promise((resolve) => (waiting.push({ id, resolve }), pump())));
  return icons.get(id);
}

function equipName(loc) {
  return EQUIP_NAME[loc.replace(/^INVTYPE_/, "")] ?? null;
}

function typeName(s) {
  if (s.class_id === 4) return ARMOR_TYPE[s.subclass_id] ?? null;
  if (s.class_id === 2) return WEAPON_TYPE[s.subclass_id] ?? null;
  return null;
}

function tooltipLines(s) {
  if (s.tooltip.length) return s.tooltip;
  const lines = [s.name];
  if (s.item_level != null) lines.push(`Item Level ${s.item_level}`);
  if (BIND[s.bind_type]) lines.push(BIND[s.bind_type]);
  const where = equipName(s.equip_loc);
  const type = typeName(s);
  if (where || type) lines.push([where, type].filter(Boolean).join(" · "));
  if (s.required_level) lines.push(`Requires level ${s.required_level}`);
  if (s.enchant) lines.push(`Enchanted: ${s.enchant}`);
  for (const g of s.gems) lines.push(g);
  if (s.sell_price) lines.push(`Sell price: ${money(s.sell_price)}`);
  return lines;
}

let tipEl = null;

function tipNode() {
  if (!tipEl) {
    tipEl = el("div", "sc-tip gr-tip");
    tipEl.id = "gr-tip";
    tipEl.setAttribute("role", "tooltip");
    document.body.append(tipEl);
    addEventListener("hashchange", hideTip);
  }
  return tipEl;
}

function hideTip() {
  tipEl?.classList.remove("on");
}

function showTip(tile, s) {
  const node = tipNode();
  node.replaceChildren(
    ...tooltipLines(s).map((line, n) => {
      const row = elText("div", n ? "gr-tl" : "gr-tl gr-tt", line);
      if (!n) row.style.color = qualityVar(s.quality);
      return row;
    }),
  );
  node.classList.add("on");
  const box = tile.getBoundingClientRect();
  const w = node.offsetWidth;
  const h = node.offsetHeight;
  const room = innerWidth - box.right - 12;
  const left = room >= w ? box.right + 8 : Math.max(8, box.left - w - 8);
  node.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, left))}px`;
  node.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, box.top))}px`;
}

function slotTile(slot, s) {
  const tile = el("div", s ? `gr-slot gq-${qualityName(s.quality) ?? "none"}` : "gr-slot empty");
  tile.dataset.slot = String(slot);
  const icon = el("span", "gr-ic");
  const text = el("span", "gr-txt");
  if (!s) {
    text.append(elText("b", "gr-name", SLOT_NAME[slot]));
    tile.append(icon, text);
    return tile;
  }
  tile.tabIndex = 0;
  tile.setAttribute("aria-describedby", "gr-tip");
  const name = elText("b", "gr-name", s.name);
  name.style.color = qualityVar(s.quality);
  tile.style.setProperty("--gq", qualityVar(s.quality));
  text.append(name, elText("span", "gr-sub", [s.enchant, ...s.gems].filter(Boolean).join(" · ")));
  tile.append(icon, text);
  tile.addEventListener("mouseenter", () => showTip(tile, s));
  tile.addEventListener("mouseleave", hideTip);
  tile.addEventListener("focus", () => showTip(tile, s));
  tile.addEventListener("blur", hideTip);
  tile.addEventListener("keydown", (ev) => {
    if (ev.key === "Escape") hideTip();
  });
  iconFor(s.item_id).then((data) => {
    if (!data || !icon.isConnected) return;
    icon.style.backgroundImage = `url("${data}")`;
    icon.classList.add("loaded");
  });
  return tile;
}

function statGroups(stats) {
  const by = new Map(stats.map((s) => [s.key, s.value]));
  const box = el("div", "gr-stats");
  for (const [title, keys] of GROUPS) {
    const rows = keys.filter(([k]) => by.has(k));
    if (!rows.length) continue;
    const group = el("dl", "gr-group");
    group.dataset.group = title.toLowerCase();
    group.append(elText("h3", "", title));
    for (const [k, label] of rows) {
      const row = el("div", "gr-stat");
      row.dataset.key = k;
      row.append(elText("dt", "", label), elText("dd", "", statValue(k, by.get(k))));
      group.append(row);
    }
    box.append(group);
  }
  return box;
}

function screen(data) {
  const worn = new Map(data.slots.map((s) => [s.slot, s]));
  const column = (cls, slots) => {
    const col = el("div", `gr-col ${cls}`);
    col.append(...slots.map((n) => slotTile(n, worn.get(n))));
    return col;
  };
  const weapons = column("gr-weapons", WEAPONS);
  const grid = el("div", "gr");
  grid.append(column("gr-left", LEFT), statGroups(data.stats), column("gr-right", RIGHT), weapons);
  return grid;
}

function section(data) {
  const mod = el("section", "mod w12 first last gear");
  mod.append(elText("h2", "", "Gear"));
  mod.append(data ? screen(data) : elText("div", "empty", "No gear recorded yet."));
  return mod;
}

let cache = null;

/** Forgets the reading, so the next page draws the character's newest. */
export function forget() {
  cache = null;
  hideTip();
}

/** Puts the Gear section first under the character's head. It stays put when the overview draws again. */
export function place(page, name) {
  const head = page.querySelector(".ch-head");
  if (!head) return;
  page.querySelector(".gear-sheet")?.remove();
  const sheet = el("div", "sheet gear-sheet");
  head.after(sheet);
  if (cache?.name === name) {
    sheet.append(section(cache.data));
    return;
  }
  invoke("gear", { ch: name })
    .catch(() => null)
    .then((data) => {
      if (!sheet.isConnected) return;
      cache = { name, data };
      sheet.append(section(data));
    });
}
