// Digest: one character's week against the week before, and its journey book by level band.

import { invoke, el, elText, esc, num, dur, money, moneyHtml, displayName, tile, tiles, shownCharacter } from "../lib.js";
import { weekStart, shortDay, keyMs, dayKey, hourName } from "../dates.js";
import { shareButton } from "../sharecard.js";
import { weekSpec } from "../sharespecs.js";

const TABS = [["week", "Week"], ["journey", "Journey Book"]];
const WEEK_DAYS = 7;
const MILES_WHOLE_FROM = 10;
const TILE_COLS = 4;

const miles = (m) => `${m >= MILES_WHOLE_FROM ? m.toFixed(1) : m.toFixed(2)} <small>mi</small>`;
const milesText = (m) => `${m >= MILES_WHOLE_FROM ? m.toFixed(1) : m.toFixed(2)} mi`;
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

const thisWeekKey = () => dayKey(weekStart().getTime());

const shiftWeek = (key, weeks) => {
  const d = weekStart(keyMs(key));
  d.setDate(d.getDate() + weeks * WEEK_DAYS);
  return dayKey(d.getTime());
};

export function cleanup() {}

export async function render(body, sub) {
  const [tab, arg] = String(sub ?? "").split("/");
  const key = TABS.some(([k]) => k === tab) ? tab : "week";
  body.innerHTML = "";
  const tabs = el("div", "subnav");
  tabs.setAttribute("role", "tablist");
  for (const [k, name] of TABS) {
    const a = elText("a", "", name);
    a.href = `#digest/${k}`;
    a.setAttribute("role", "tab");
    a.setAttribute("aria-selected", String(k === key));
    tabs.append(a);
  }
  const page = el("div");
  body.append(tabs, page);
  const name = await shownCharacter();
  if (!page.isConnected) return;
  if (!name) {
    page.append(elText("div", "empty", "No character recorded yet."));
    return;
  }
  if (key === "journey") return drawJourney(page, name);
  const start = weekStart(/^\d{4}-\d{2}-\d{2}$/.test(arg ?? "") ? keyMs(arg) : NaN);
  const wanted = Number.isNaN(start.getTime()) ? thisWeekKey() : dayKey(start.getTime());
  return drawWeek(page, name, wanted);
}

function heading(text, ...extras) {
  const row = el("div", "title-line");
  row.append(elText("h3", "section-title", text), ...extras.filter(Boolean));
  return row;
}

function weekNav(key) {
  const nav = el("div", "dg-nav");
  const prev = elText("a", "dg-step", "Previous");
  prev.href = `#digest/week/${shiftWeek(key, -1)}`;
  nav.append(prev);
  const next = elText(key >= thisWeekKey() ? "span" : "a", "dg-step", "Next");
  if (key >= thisWeekKey()) next.setAttribute("aria-disabled", "true");
  else next.href = `#digest/week/${shiftWeek(key, 1)}`;
  nav.append(next);
  return nav;
}

function weekTiles(now, before, previous) {
  const row = (label, a, b, html, text) => tile(label, html(a), `${previous} ${text(b)}`);
  return [
    row("Time played", now.secs, before.secs, dur, dur),
    row("Levels gained", now.levels, before.levels, num, num),
    row("Kills", now.kills, before.kills, num, num),
    row("Deaths", now.deaths, before.deaths, num, num),
    row("Gold in", now.gold_in, before.gold_in, moneyHtml, money),
    row("Gold out", now.gold_out, before.gold_out, moneyHtml, money),
    row("Quests", now.quests, before.quests, num, num),
    row("Jumps", now.jumps, before.jumps, num, num),
    row("Walked", now.walked_mi, before.walked_mi, miles, milesText),
    row("Mounted", now.mounted_mi, before.mounted_mi, miles, milesText),
    row("Flown", now.flown_mi, before.flown_mi, miles, milesText),
    row("Swum", now.swum_mi, before.swum_mi, miles, milesText),
    row("Screenshots", now.shots, before.shots, num, num),
    row("Pins", now.pins, before.pins, num, num),
  ];
}

async function drawWeek(page, name, key) {
  const from = weekStart(keyMs(key)).getTime();
  const view = await invoke("digest_week", { ch: name, from });
  if (!page.isConnected) return;
  const title = `${displayName(view?.name ?? name)}'s week of ${shortDay(from)}`;
  if (!view) {
    page.append(heading(title, weekNav(key)), elText("div", "empty", "Nothing recorded for this character."));
    return;
  }
  const current = key >= thisWeekKey();
  const panel = el("div", "panel");
  panel.append(heading(title, weekNav(key), view.now.secs ? shareButton(() => weekSpec(view, from)) : null));
  if (view.now.secs === 0) {
    panel.append(elText("div", "empty", current ? `${displayName(view.name)} did not play this week.` : "No play recorded in this week."));
  }
  panel.append(tiles(weekTiles(view.now, view.before, current ? "Last week" : "Week before"), TILE_COLS));
  page.append(panel);
}

function superlativeTiles(s) {
  const out = [];
  if (s.nemesis) out.push(tile("Nemesis Mob", esc(s.nemesis.name), `Killed you ${plural(s.nemesis.n, "time", "times")}`, { size: "md" }));
  if (s.companion) out.push(tile("Most Loyal Companion", esc(displayName(s.companion.name)),`${dur(s.companion.n)} grouped`, { size: "md" }));
  if (s.luckiest_hour) {
    const h = s.luckiest_hour;
    const at = hourName(new Date(2000, 0, 1, h.hour).getTime());
    out.push(tile("Luckiest Hour", at, `${plural(h.items, "rare item", "rare items")} in ${dur(h.secs)}, ${h.per_hour.toFixed(1)} an hour`, { size: "md" }));
  }
  if (s.campfire) out.push(tile("Favorite Campfire", esc(s.campfire.name), `${dur(s.campfire.secs)} over ${plural(s.campfire.camps, "camp", "camps")}`, { size: "md" }));
  if (s.spell) out.push(tile("Most Cast Spell", esc(s.spell.name), `${plural(s.spell.n, "cast", "casts")}`, { size: "md" }));
  if (s.purchase) {
    const p = s.purchase;
    const what = p.item ? (p.count > 1 ? `${num(p.count)} × ${p.item}` : p.item) : p.count > 1 ? `${num(p.count)} items` : "";
    out.push(tile("Biggest Single Purchase", moneyHtml(p.copper), [what, p.via], { size: "md" }));
  }
  if (s.miles) {
    const m = s.miles;
    const legs = [["walked", m.walked], ["mounted", m.mounted], ["flown", m.flown]];
    out.push(tile("Miles Walked vs Mounted vs Flown", legs.map(([name, v]) => `<span class="dg-leg">${milesText(v)} <small>${name}</small></span>`).join(""), "", { size: "md" }));
  }
  return out;
}

function ranking(title, rows, fmt, label = String) {
  if (!rows?.length) return null;
  const box = el("div", "dg-rank");
  box.append(elText("span", "sc-label", title));
  for (const r of rows) {
    const line = el("div", "dg-row");
    line.append(elText("span", "dg-name", label(r.name)), elText("span", "dg-val", fmt(r.n)));
    box.append(line);
  }
  return box;
}

function chapterPanel(c) {
  const panel = el("div", "panel dg-chapter");
  panel.append(elText("h3", "", `Levels ${c.from_level} to ${c.to_level}`));
  const emotes = c.emote_top.map((e) => `${e.name} ${num(e.n)}`).join(", ");
  panel.append(
    tiles(
      [
        tile("Time spent", dur(c.secs), c.levels ? `${plural(c.levels, "level", "levels")} gained` : ""),
        tile("Kills", num(c.kills), `${plural(c.deaths, "death", "deaths")}`),
        tile("Walked", miles(c.walked_mi), ""),
        tile("Mounted", miles(c.mounted_mi), ""),
        tile("Flown", miles(c.flown_mi), ""),
        tile("Swum", miles(c.swum_mi), ""),
        tile("Jumps", num(c.jumps), ""),
        tile("Camps", num(c.camps), c.camp_secs ? `${dur(c.camp_secs)} at camp` : ""),
        tile("Emotes", num(c.emotes), emotes),
        tile("Trades", num(c.trades), ""),
      ],
      TILE_COLS,
    ),
  );
  const lists = el("div", "dg-lists");
  for (const box of [
    ranking("Zones", c.zones, dur),
    ranking("Companions", c.companions, dur, displayName),
    ranking("Words", c.words, num),
    ranking("What killed you", c.killers, num),
  ]) {
    if (box) lists.append(box);
  }
  if (lists.children.length) panel.append(lists);
  return panel;
}

async function drawJourney(page, name) {
  const view = await invoke("digest_journey", { ch: name });
  if (!page.isConnected) return;
  if (!view || !view.chapters.length) {
    page.append(heading("Journey Book"), elText("div", "empty", "No leveled play recorded for this character."));
    return;
  }
  const top = el("div", "panel");
  top.append(heading(`${displayName(view.name)}'s Journey Book`));
  const sup = superlativeTiles(view.superlatives);
  if (sup.length) top.append(tiles(sup, 3));
  page.append(top);
  for (const c of view.chapters) page.append(chapterPanel(c));
}
