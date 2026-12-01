// Next hour: the places the recordings show paying best at the character's level for a chosen goal, each with the
// best recorded stretch drawn on the map for the top three.

import { invoke, el, elText, state, num, money, dur } from "../lib.js";
import { routeCard } from "../components.js";
import { sheetArt } from "./mapart.js";
import { closestFor } from "./feats.js";

const KIND = { zone: "Zone", dungeon: "Dungeon", gathering: "Gathering" };
const FEAT_PLACES = ["slayer", "questing", "gatherer"];
const FEAT_ROWS = 5;
const ROUTE_HEIGHT = 240;

const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const hoursText = (h) => `${h} ${h === 1 ? "hour" : "hours"}`;

const xpText = (xp) => (xp == null ? "" : `${num(xp)} XP an hour`);
const goldText = (gold) => `${money(gold)} an hour`;
const deathText = (deaths) => (deaths == null ? "" : `${deaths} ${deaths === 1 ? "death" : "deaths"} an hour`);

const FORMATS = {
  xp: [(p) => xpText(p.xp_per_hour), (p) => goldText(p.gold_per_hour), (p) => deathText(p.deaths_per_hour)],
  safe: [(p) => deathText(p.deaths_per_hour), (p) => xpText(p.xp_per_hour), (p) => goldText(p.gold_per_hour)],
  gold: [(p) => goldText(p.gold_per_hour), (p) => xpText(p.xp_per_hour), (p) => deathText(p.deaths_per_hour)],
};
const BEST_FORMAT = { xp: xpText, safe: deathText, gold: goldText };

let drawn = 0;

function mapArt() {
  const sheets = new Map();
  return (map) => {
    if (!sheets.has(map)) sheets.set(map, sheetArt(map).catch(() => null));
    return sheets.get(map);
  };
}

function chips(view) {
  const row = el("div", "plan-chips");
  for (const g of view.goals) {
    const chip = elText("button", g.id === view.goal ? "chip active" : "chip", g.label);
    chip.type = "button";
    chip.dataset.goal = g.id;
    chip.onclick = () => {
      location.hash = `#plan/${g.id}`;
    };
    row.append(chip);
  }
  return row;
}

function header(view) {
  const [lo, hi] = view.band;
  const text = `Level ${view.level}. Using levels ${lo} to ${hi}, ${hoursText(view.band_hours)} of play.`;
  const line = elText("p", "plan-band", text);
  if (view.widened) line.append(" The nearest levels hold under 2 hours.");
  return line;
}

function lootFracs(best) {
  const last = best.path.length - 1;
  const fracs = [];
  let from = 0;
  for (const [x, y] of best.loot) {
    const at = best.path.findIndex(([px, py], i) => i >= from && px === x && py === y);
    if (at < 0) continue;
    from = at;
    fracs.push({ frac: last > 0 ? at / last : 0 });
  }
  return fracs;
}

function route(best, goal, art) {
  const fig = el("figure", "plan-route");
  const levels = lootFracs(best);
  fig.append(routeCard({ sheet: best.sheet }, { levels, height: ROUTE_HEIGHT, art, around: true }));
  const secs = (best.end_ms - best.start_ms) / 1000;
  const loot = levels.length ? `, ${plural(levels.length, "loot window", "loot windows")} marked` : "";
  fig.append(elText("figcaption", "", `Best stretch: ${dur(secs)} at ${BEST_FORMAT[goal](best.rate)}${loot}.`));
  return fig;
}

function row(pick, rank, goal, art) {
  const item = el("li", "plan-row");
  const [big, ...small] = FORMATS[goal].map((f) => f(pick));
  const place = el("div", "plan-place");
  place.append(elText("span", "plan-name", pick.name), elText("span", "plan-kind", KIND[pick.kind]));
  const side = el("div", "plan-side");
  side.append(elText("span", "plan-small", small.filter(Boolean).join(" · ")));
  side.append(elText("span", "plan-evidence", `${hoursText(pick.hours)}, ${plural(pick.characters, "character", "characters")}`));
  const head = el("div", "plan-head");
  head.append(elText("span", "plan-rank", String(rank)), place, elText("span", "plan-big", big), side);
  item.append(head);
  if (pick.best) item.append(route(pick.best, goal, art));
  return item;
}

function ranked(view, art) {
  const goal = view.goal;
  if (!view.options.length) {
    const min = view.goals.find((g) => g.id === goal).min_minutes;
    const [lo, hi] = view.band;
    return elText("div", "empty", `No place has ${min} minutes of recorded play at levels ${lo} to ${hi}.`);
  }
  const list = el("ol", "plan-list");
  view.options.forEach((pick, i) => list.append(row(pick, i + 1, goal, art)));
  return list;
}

function featRow(card, counts) {
  const item = el("li", "plan-feat");
  item.dataset.key = card.key;
  item.append(elText("span", "plan-name", card.name));
  const bits = [card.tier_name, card.counted, card.to_next].filter(Boolean);
  item.append(elText("span", "plan-small", bits.join(" · ")));
  const places = FEAT_PLACES.includes(card.key) ? counts[card.key] : [];
  if (places.length) {
    item.append(elText("span", "plan-evidence", `Most in: ${places.map((p) => `${p.name} (${num(p.count)})`).join(", ")}`));
  }
  return item;
}

async function feats(view) {
  const cards = await closestFor(state.ch, FEAT_ROWS).catch(() => []);
  if (!cards.length) return elText("div", "empty", "No feats counted for this character yet.");
  const list = el("ol", "plan-list plan-feats");
  for (const card of cards) list.append(featRow(card, view.counts));
  return list;
}

export async function render(body, sub) {
  const mine = ++drawn;
  body.innerHTML = "";
  if (!state.ch) {
    body.append(elText("div", "empty", "Select a character."));
    return;
  }
  body.append(el("p", "loading", "Loading…"));
  const view = await invoke("plan_view", { ch: state.ch, goal: sub ?? "xp" });
  const closest = view.goal === "feats" ? await feats(view) : null;
  if (mine !== drawn || !body.isConnected) return;
  body.innerHTML = "";
  const root = el("div", "plan");
  root.append(chips(view));
  if (closest) {
    root.append(closest);
  } else if (!view.level) {
    root.append(elText("div", "empty", "No level recorded for this character yet."));
  } else {
    root.append(header(view), ranked(view, mapArt()));
  }
  body.append(root);
}
