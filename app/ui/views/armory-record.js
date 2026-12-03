// The Character page's Battle.net record: the lifetime facts the website's armory answer holds of the character,
// drawn from the `armory_record` command. A fact the answer lacks has no tile, list or module.

import { el, elText, esc, num, tile, tiles, fillRow, goal, shortDay, exactStamp, dayTime, stamp } from "../lib.js";
import { mod, goalList, TIERS } from "./goals-section.js";

const SHOWN = 8;

function counts(r) {
  const list = [];
  const add = (name, n, note) => n && list.push(tile(name, num(n), note, { size: "xl", count: [n, num] }));
  add("Achievement points", r.points);
  add("Achievements completed", r.achievements);
  add("Quests completed", r.quests);
  add("Honorable kills", r.kills);
  add("Mounts", r.mounts);
  add("Pets", r.pets);
  add("Toys", r.toys);
  if (r.last_login) list.push(tile("Last login", dayTime(r.last_login), stamp(r.last_login), { size: "md" }));
  if (!list.length) return null;
  const cols = Math.min(4, list.length);
  return tiles(fillRow(list, cols), cols);
}

function rowList(rows, noun) {
  const body = el("div");
  let all = false;
  const draw = () => {
    const list = el("div", "cap-list");
    list.innerHTML = (all ? rows : rows.slice(0, SHOWN)).join("");
    body.replaceChildren(list);
    if (rows.length > SHOWN) {
      const more = elText("button", "linkbtn", all ? `Show the first ${SHOWN}` : `Show all ${num(rows.length)} ${noun}`);
      more.type = "button";
      more.onclick = () => {
        all = !all;
        draw();
      };
      body.append(more);
    }
  };
  draw();
  return body;
}

const line = (name, value, tip = "") => `<p><span>${esc(name)}</span><b${tip ? ` title="${esc(tip)}"` : ""}>${esc(value)}</b></p>`;

function achievementsMod(r) {
  if (!r.earned.length) return null;
  const rows = r.earned.map((a) => line(a.name, shortDay(a.at), exactStamp(a.at)));
  return mod("", "Achievements", rowList(rows, "achievements"));
}

function professionsMod(r) {
  if (!r.professions.length) return null;
  const bars = r.professions.map((p) => goal(p.skill, p.max, { label: p.name ?? `Skill ${p.id}`, count: false }));
  const kids = [goalList(bars)];
  if (r.recipes) kids.push(elText("p", "sc-sub", `${num(r.recipes)} ${r.recipes === 1 ? "recipe" : "recipes"} known`));
  return mod("", "Professions", ...kids);
}

function reputationsMod(r) {
  const known = r.reputations.filter((x) => TIERS[x.tier]);
  if (!known.length) return null;
  return mod("", "Reputation", rowList(known.map((x) => line(x.name, TIERS[x.tier])), "reputations"));
}

function titlesMod(r) {
  if (!r.titles.length) return null;
  return mod("", "Titles", rowList(r.titles.map((t) => line(t, t === r.title ? "Active" : "")), "titles"));
}

function statsMod(r) {
  if (!r.stats.length) return null;
  return mod("w12 first last", "Statistics", rowList(r.stats.map((s) => line(s.name, num(s.value))), "statistics"));
}

function row(...mods) {
  const found = mods.filter(Boolean);
  found.forEach((m, n) => {
    m.className = `mod ${found.length === 1 ? "w12 first last" : n === 0 ? "w7 first" : "w5 last"}`;
  });
  return found;
}

/** The Battle.net record of a character as one sheet, or null when `record` holds no fact to show. */
export function recordSheet(record) {
  if (!record) return null;
  const sheet = el("div", "sheet goals-sheet armory-record");
  const grid = counts(record);
  if (grid) sheet.append(mod("w12 first last", "Battle.net record", grid));
  sheet.append(...row(achievementsMod(record), professionsMod(record)), ...row(reputationsMod(record), titlesMod(record)), ...row(statsMod(record)));
  return sheet.children.length ? sheet : null;
}
