// Professions: what each gathering and crafting profession made, from the player's own lines and today's prices.
// Gathering tabs rank places by gold an hour and show the zone's sheet beside the list; crafting tabs show profit
// after reagents. The prices come from the website when it answers, else from what the player saw in the game.

import { invoke, el, elText, state, esc, num, dur, money, moneyHtml, displayName, tile, tiles, stack, lineChart, wireLineCharts, wireTips, stamp, keyMs, shortDay } from "../lib.js";
import { surveyArt, restyle } from "./mapart.js";

const PERIOD_KEY = "scarlet.professionsPeriod";
const PERIODS = [["7", "7 days"], ["30", "30 days"], ["all", "All time"]];
const BASIS_KEY = "scarlet.professionsBasis";
const BASES = [["then", "At the time"], ["now", "Current"]];
const PRICE_EVERY_MS = 15 * 60 * 1000;
const PLACES_PER_PAGE = 10;
const ITEMS_PER_PAGE = 25;
const MAX_PINS = 40;
const ART_WIDTH = 900;
const ART_KEEP = 6;
const MIN_RATE_SECS = 300;
const PLACE_SORTS = [["rate", "Gold an hour"], ["worth", "Total gold"], ["secs", "Time spent"]];
const FLOW_COLORS = { auction: "--alt-3", vendor: "--alt-2", held: "--alt-4" };

let timer = 0;
let alive = null;

export function cleanup() {
  clearInterval(timer);
  timer = 0;
  alive = null;
}

const readPeriod = () => {
  try {
    const saved = localStorage.getItem(PERIOD_KEY);
    if (PERIODS.some(([key]) => key === saved)) return saved;
  } catch {}
  return "30";
};

const savePeriod = (key) => {
  try {
    localStorage.setItem(PERIOD_KEY, key);
  } catch {}
};

const TAB_KEY = "scarlet.professionsTab";

const readBasis = () => {
  try {
    const saved = localStorage.getItem(BASIS_KEY);
    if (BASES.some(([key]) => key === saved)) return saved;
  } catch {}
  return "now";
};

const saveBasis = (key) => {
  try {
    localStorage.setItem(BASIS_KEY, key);
  } catch {}
};

let basis = readBasis();
let pricedByDay = false;

/** The period, tab and price basis the Professions view last showed, which the Map view's best places layer ranks by. */
export function placesScope() {
  let tab = "all";
  try {
    tab = localStorage.getItem(TAB_KEY) || "all";
  } catch {}
  const period = readPeriod();
  return { period, tab, basis: readBasis(), periodLabel: PERIODS.find(([key]) => key === period)[1] };
}

const saveTab = (key) => {
  try {
    localStorage.setItem(TAB_KEY, key.startsWith("c") ? "all" : key);
  } catch {}
};

let ui = { key: "", pSort: "rate", pPage: 0, pSel: null, iKey: null, iDir: -1, iQ: "", iPage: 0, sel: null };

function resetUi(key) {
  if (ui.key === key) return;
  ui = { key, pSort: "rate", pPage: 0, pSel: null, iKey: null, iDir: -1, iQ: "", iPage: 0, sel: null };
}

const artCache = new Map();

async function artFor(map, openmap) {
  if (artCache.has(map)) return artCache.get(map);
  let out = null;
  try {
    const found = await surveyArt(map, openmap);
    if (found) {
      let source;
      let asp;
      if (found.source === "dark") {
        source = await createImageBitmap(new Blob([found.raw]));
        asp = source.height / source.width;
      } else {
        const styled = await restyle(found.raw, found.source, map);
        source = styled.sheet;
        asp = styled.asp;
      }
      const canvas = document.createElement("canvas");
      canvas.width = Math.min(source.width, ART_WIDTH);
      canvas.height = Math.round(canvas.width * asp);
      canvas.getContext("2d").drawImage(source, 0, 0, canvas.width, canvas.height);
      source.close?.();
      out = { canvas, asp };
    }
  } catch {}
  artCache.set(map, out);
  while (artCache.size > ART_KEEP) artCache.delete(artCache.keys().next().value);
  return out;
}

const dash = '<span class="dim">—</span>';
const moneyOr = (c) => (c == null ? dash : moneyHtml(c));
const coords = (p) => `${p.x.toFixed(1)}, ${p.y.toFixed(1)}`;
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

const nowThen = (pair) => (basis === "now" ? [pair.chosen, pair.other] : [pair.other, pair.chosen]);

function change(pair) {
  const [now, then] = nowThen(pair);
  return now == null || then == null || then <= 0 ? null : (now - then) / then;
}

function percent(r) {
  const p = Math.abs(r) * 100;
  return Math.round(p * 10) / 10 < 10 ? (Math.round(p * 10) / 10).toFixed(1) : String(Math.round(p));
}

function chip(pair, flat = false) {
  const r = change(pair);
  if (r == null) return "";
  if (Math.abs(r) < 0.005) return flat ? '<span class="dl flat">same</span>' : "";
  return `<span class="dl ${r > 0 ? "up" : "dn"}">${r > 0 ? "▲" : "▼"} ${percent(r)}%</span>`;
}

function otherText(pair) {
  if (pair.other == null || pair.other === pair.chosen) return "";
  return `${basis === "now" ? "was" : "now"} ${moneyHtml(pair.other)}`;
}

function under(pair) {
  const up = chip(pair);
  const other = otherText(pair);
  if (!up && !other) return null;
  const box = el("div", "fd");
  box.innerHTML = `${up}${other ? `<span>${other}</span>` : ""}`;
  return box;
}

const pairSum = (list, pick) => ({ chosen: list.reduce((a, x) => a + pick(x).chosen, 0), other: list.reduce((a, x) => a + pick(x).other, 0) });

function rateHtml(rate) {
  return rate == null ? '<span class="dim">Under 5 min</span>' : `${moneyHtml(rate)}<small>an hour</small>`;
}

function itemRateHtml(perHour, each) {
  if (perHour == null) return '<span class="dim">Under 5 min</span>';
  if (each == null) return `${num(Math.round(perHour))} <small>items an hour</small>`;
  return rateHtml(Math.round(perHour * each));
}

function segment(label, options, current, pick, off = {}) {
  const seg = el("div", "seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  for (const [value, text] of options) {
    const b = el("button", "", text);
    b.type = "button";
    b.disabled = value in off;
    if (b.disabled) b.title = off[value];
    b.setAttribute("aria-pressed", String(current() === value));
    b.onclick = () => {
      if (current() === value) return;
      pick(value);
      seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
    };
    seg.append(b);
  }
  return seg;
}

function pager(total, page, size, go) {
  const bar = el("div", "pf-pager");
  const last = Math.max(0, Math.ceil(total / size) - 1);
  if (last === 0) return bar;
  const prev = el("button", "sc-btn quiet small", "Previous");
  const next = el("button", "sc-btn quiet small", "Next");
  prev.type = next.type = "button";
  prev.disabled = page <= 0;
  next.disabled = page >= last;
  prev.onclick = () => go(page - 1);
  next.onclick = () => go(page + 1);
  const from = page * size + 1;
  bar.append(prev, elText("span", "dim", `${num(from)} to ${num(Math.min(total, from + size - 1))} of ${num(total)}`), next);
  return bar;
}

function creditLink(credit) {
  const a = el("a", "", credit.name);
  a.href = credit.url;
  a.onclick = (e) => {
    e.preventDefault();
    invoke("open_prices_credit").catch(() => {});
  };
  return a;
}

function pricesLine(view, onRefresh) {
  const p = view.prices;
  const line = el("div", "pf-prices");
  const live = p.from_site > 0;
  const dot = el("span", `sc-dot${live ? "" : " off"}`);
  const text = el("span", "pf-prices-text");
  if (live && p.credit) {
    text.append("Auction prices from ", creditLink(p.credit));
    const at = p.scanned_at ? Date.parse(p.scanned_at) : NaN;
    if (basis === "now" && Number.isFinite(at)) text.append(", scans to ", stamp(at));
  } else if (live) {
    text.append("Prices from the website");
  } else {
    text.append("Prices seen by you in the game");
  }
  const verb = view.tab === "all" ? "gathered or crafted" : view.tab.startsWith("c") ? "crafted" : "gathered";
  text.append(
    basis === "now"
      ? ". Worth is the market price, or the vendor price when that is higher."
      : `. Worth is the market price on the day each item was ${verb}, or the vendor price when that is higher.`,
  );
  if (view.record?.earlier > 0) {
    text.append(` Prices on record start ${shortDay(keyMs(view.record.from))}. Earlier hauls use the first price on record.`);
  }
  const refresh = el("button", "sc-btn quiet small", "Refresh");
  refresh.type = "button";
  refresh.onclick = async () => {
    refresh.disabled = true;
    refresh.textContent = "Refreshing";
    await onRefresh();
  };
  line.append(dot, text, refresh);
  return line;
}

function tabsNav(view) {
  const nav = el("nav", "subnav pf-tabs");
  nav.setAttribute("aria-label", "Professions");
  const add = (key, name, figure) => {
    const a = el("a");
    a.href = `#professions/${key}`;
    if (view.tab === key) a.setAttribute("aria-current", "true");
    a.append(name);
    if (figure != null) a.insertAdjacentHTML("beforeend", ` <span class="pf-tab-fig">${moneyHtml(figure)}</span>`);
    nav.append(a);
  };
  add("all", "All professions", view.all_total.chosen);
  for (const t of view.tabs) add(t.key, t.name, t.figure.chosen);
  return nav;
}

function rateTile(f) {
  const note = f.rate.chosen == null && f.secs < MIN_RATE_SECS ? "Under 5 minutes of time" : `${dur(f.secs)} spent`;
  return tile("Gold an hour", f.rate.chosen == null ? dash : moneyHtml(f.rate.chosen), note, { size: "md", extra: under(f.rate) });
}

function figTiles(view) {
  const f = view.figs;
  const craft = view.tab.startsWith("c");
  const md = (label, pair, note) => tile(label, moneyHtml(pair.chosen), note, { size: "md", extra: under(pair) });
  if (view.tab === "all") {
    const gathered = pairSum(view.professions.filter((p) => !p.craft), (p) => p.figure);
    return tiles([
      md("Total", f.total, ""),
      md("Gathered", gathered, `${plural(f.attempts, "attempt", "attempts")}`),
      md("Crafting profit", f.profit, `${plural(f.crafts, "craft", "crafts")}`),
      rateTile(f),
    ], 4);
  }
  if (craft) {
    return tiles([
      md("Worth crafted", f.worth, `${num(f.qty)} items`),
      md("Reagent cost", f.cost, "Of crafts with a recipe on record"),
      md("Profit", f.profit, ""),
      tile("Items crafted", num(f.qty), `${plural(f.crafts, "craft", "crafts")}, ${plural(f.recipes, "recipe", "recipes")}`, { size: "md" }),
      tile("Skill gained", num(f.skill_ups), "", { size: "md" }),
    ], 5);
  }
  return tiles([
    md("Worth", f.worth, ""),
    rateTile(f),
    tile("Items gathered", num(f.qty), `${plural(f.attempts, "attempt", "attempts")}`, { size: "md" }),
    tile("Skill gained", num(f.skill_ups), "", { size: "md" }),
  ], 4);
}

function notes(view) {
  const lines = [];
  if (view.no_recipe > 0) lines.push(`${plural(view.no_recipe, "craft has", "crafts have")} no recipe on record and ${view.no_recipe === 1 ? "is" : "are"} left out of profit`);
  if (view.unpriced_crafts > 0) lines.push(`${plural(view.unpriced_crafts, "craft has", "crafts have")} an item with no price and ${view.unpriced_crafts === 1 ? "is" : "are"} left out of profit`);
  if (view.unpriced_items > 0) lines.push(`${plural(view.unpriced_items, "item has", "items have")} no price and ${view.unpriced_items === 1 ? "adds" : "add"} nothing to worth`);
  if (view.unplaced > 0) lines.push(`${plural(view.unplaced, "item has", "items have")} no place and ${view.unplaced === 1 ? "counts" : "count"} in totals only`);
  const box = el("div", "pf-notes");
  for (const l of lines) box.append(elText("p", "dim", `${l[0].toUpperCase()}${l.slice(1)}.`));
  return box;
}

function callouts(view, open) {
  const c = view.callouts;
  const cards = [];
  const card = (label, name, line, click) => {
    const b = el(click ? "button" : "div", "pf-call");
    if (click) {
      b.type = "button";
      b.onclick = click;
    }
    b.append(elText("span", "sc-label", label), elText("span", "pf-call-name", name));
    b.append(line instanceof Node ? line : el("span", "sc-sub", line));
    cards.push(b);
  };
  if (c.place) {
    const p = c.place;
    const pair = p.rate.chosen == null ? p.worth : p.rate;
    const line = el("span", "sc-sub", `${p.rate.chosen == null ? moneyHtml(p.worth.chosen) : `${moneyHtml(p.rate.chosen)} an hour`} ${chip(pair)} at ${coords(p)}`);
    card("Best place", p.zone, line, () => open.place(p));
  }
  if (c.item) card("Best item", c.item.name, el("span", "sc-sub", `${moneyHtml(c.item.figure.chosen)} ${c.item.crafted ? "profit" : "worth"} ${chip(c.item.figure)}`), () => open.item(c.item));
  if (c.profession) {
    const p = c.profession;
    card("Best profession", p.name, el("span", "sc-sub", `${moneyHtml(p.figure.chosen)} ${p.craft ? "profit" : "worth"} ${chip(p.figure)}`), () => (location.hash = `professions/${p.key}`));
  }
  if (c.character) card("Best character", displayName(c.character.name), el("span", "sc-sub", `${moneyHtml(c.character.figure.chosen)} ${chip(c.character.figure)}`), null);
  const grid = el("div", "pf-calls");
  grid.append(...cards);
  return grid;
}

function rankedRows(rows, max, label, value) {
  const list = el("div", "pf-ranked");
  for (const r of rows) {
    const row = el("div", "pf-rank");
    const w = max > 0 ? Math.max(0, (r.figure.chosen / max) * 100) : 0;
    row.innerHTML = `<span class="pf-rank-name">${label(r)}</span><span class="pf-rank-v">${value(r)} ${chip(r.figure)}</span><span class="pf-track"><i style="width:${w.toFixed(1)}%"></i></span>`;
    list.append(row);
  }
  return list;
}

function allTab(view) {
  const wrap = el("div", "two-col pf-all");
  const prof = el("div", "panel");
  prof.append(elText("h3", "", "Professions"));
  const max = Math.max(1, ...view.professions.map((p) => p.figure.chosen));
  prof.append(
    rankedRows(
      view.professions,
      max,
      (p) => `<a href="#professions/${esc(p.key)}">${esc(p.name)}</a> <small class="dim">${p.craft ? "profit" : "gathered"}</small>`,
      (p) => moneyHtml(p.figure.chosen),
    ),
  );
  const people = el("div", "panel");
  people.append(elText("h3", "", "Characters"));
  const top = Math.max(1, ...view.characters.map((c) => c.figure.chosen));
  people.append(rankedRows(view.characters, top, (c) => esc(displayName(c.name)), (c) => moneyHtml(c.figure.chosen)));
  wrap.append(prof, people);
  return wrap;
}

function daysPanel(view) {
  const list = view.days.list;
  const p = el("div", "panel");
  const craft = view.tab.startsWith("c");
  const what = view.tab === "all" ? "Total" : craft ? "Profit" : "Worth";
  p.append(elText("h3", "", `${what} by ${view.days.weekly ? "week" : "day"}`));
  if (list.length < 2) {
    p.append(elText("div", "empty", "Fewer than two days to chart."));
    return p;
  }
  const figures = list.flatMap((d) => [d.value.chosen, d.value.other]);
  const top = Math.max(1, ...figures);
  const span = top - Math.min(0, ...figures);
  const at = (v) => ((top - v) / span) * 100;
  const bar = (v) => {
    const height = Math.max(v ? 1.5 : 0, Math.abs(at(v) - at(0)));
    return `y="${v < 0 ? at(0) : at(0) - height}" height="${height}"`;
  };
  const best = list.reduce((b, d, i) => (d.value.chosen > list[b].value.chosen ? i : b), 0);
  const unit = view.days.weekly ? "week" : "day";
  const bars = list
    .map((d, i) => {
      const tip = esc(`${shortDay(keyMs(d.day))}|${money(d.value.chosen)}${d.value.other ? `, ${basis === "now" ? "at the time" : "current"} ${money(d.value.other)}` : ""}`);
      const mine = `<rect${i === best ? ' class="best"' : ""} x="${i + 0.12}" ${bar(d.value.chosen)} width="0.76" data-tip="${tip}"/>`;
      const other = d.value.other ? `<rect class="alt" x="${i + 0.04}" y="${at(d.value.other) - 0.8}" width="0.92" height="1.6" data-tip="${tip}"/>` : "";
      return mine + other;
    })
    .join("");
  const head = el("div", "pf-head");
  head.append(p.querySelector("h3"), elText("span", "dim", `Best ${unit} ${shortDay(keyMs(list[best].day))}, ${money(list[best].value.chosen)}`));
  p.prepend(head);
  const chart = el("div");
  chart.innerHTML = `<svg class="pf-days" viewBox="0 0 ${list.length} 100" preserveAspectRatio="none">${bars}</svg>
    <div class="pf-daysx"><span>${shortDay(keyMs(list[0].day))}</span><span class="pf-key"><i class="k sq"></i>${basis === "now" ? "Current" : "At the time"}<i class="k tick"></i>${basis === "now" ? "At the time" : "Current"}</span><span>${shortDay(keyMs(list[list.length - 1].day))}</span></div>`;
  p.append(chart);
  return p;
}

function sortedPlaces(list, key) {
  if (key === "rate") return list;
  return [...list].sort((a, b) => (key === "secs" ? b[key] - a[key] : b[key].chosen - a[key].chosen) || (a.id < b.id ? -1 : 1));
}

async function mapBox(sorted, selected, pick, openmap, token) {
  const box = el("div", "pf-map");
  const here = sorted.map((p, i) => ({ p, rank: i + 1 })).filter((x) => x.p.map === selected.map);
  const head = el("div", "pf-map-h");
  const open = elText("a", "pf-open", "Open in Map");
  open.href = `#map/${selected.map}`;
  head.append(elText("b", "", selected.zone), elText("span", "dim", `${num(here.length)} of ${plural(sorted.length, "place", "places")}`), open);
  const frame = el("div", "pf-mapbox");
  box.append(head, frame);
  const art = await artFor(selected.map, openmap);
  if (token !== alive) return box;
  if (art) {
    const c = el("canvas");
    c.width = art.canvas.width;
    c.height = art.canvas.height;
    c.getContext("2d").drawImage(art.canvas, 0, 0);
    frame.style.aspectRatio = `1 / ${art.asp}`;
    frame.append(c);
  } else {
    frame.style.aspectRatio = "3 / 2";
    frame.append(elText("span", "pf-noart", "No map art for this zone"));
  }
  for (const { p, rank } of here.slice(0, MAX_PINS)) {
    const pin = el("button", `pf-pin${p.id === selected.id ? " on" : ""}`, String(rank));
    pin.type = "button";
    pin.style.left = `${p.x}%`;
    pin.style.top = `${p.y}%`;
    pin.title = `${p.zone}, ${coords(p)}`;
    pin.onclick = () => pick(p);
    frame.append(pin);
  }
  return box;
}

const underHtml = (pair) => under(pair)?.outerHTML ?? "";

function otherRanks(list, key) {
  if (key === "secs") return null;
  if (key === "rate") return new Map(list.map((p) => [p.id, p.rank_other]));
  const order = [...list].sort((a, b) => b.worth.other - a.worth.other || (a.id < b.id ? -1 : 1));
  return new Map(order.map((p, i) => [p.id, i + 1]));
}

function rankMove(rank, otherRank) {
  if (otherRank == null) return "";
  const [now, then] = basis === "now" ? [rank, otherRank] : [otherRank, rank];
  if (now === then) return "";
  return `<span class="dl pf-mvr ${then > now ? "up" : "dn"}" title="Ranked ${then} at the time, ${now} at current prices">${then > now ? "▲" : "▼"}${Math.abs(then - now)}</span>`;
}

function placeTrack(p, scope) {
  const { key, scale } = scope;
  if (key === "secs") return `<span class="pf-track"><i style="width:${scale > 0 ? ((p.secs / scale) * 100).toFixed(1) : 0}%"></i></span>`;
  const pair = key === "worth" ? p.worth : p.rate;
  if (pair.chosen == null || pair.other == null) return "";
  const at = (v) => ((v / scale) * 100).toFixed(1);
  const [now, then] = nowThen(pair);
  const lo = Math.min(now, then);
  return `<span class="pf-db"><i class="ln ${now >= then ? "up" : "dn"}" style="left:${at(lo)}%;width:${at(Math.max(now, then) - lo)}%"></i><i class="d${basis === "then" ? " on" : ""}" style="left:${at(then)}%"></i><i class="d${basis === "now" ? " on" : ""}" style="left:${at(now)}%"></i></span>`;
}

function placeRow(p, rank, on, withProfession, pick, scope) {
  const row = el("button", `pf-place${on ? " on" : ""}`);
  row.type = "button";
  const byWorth = scope.key === "worth";
  row.innerHTML = `<span class="pf-no">${rank}</span>
    <span class="pf-pl"><b>${esc(p.zone)}</b><small>${coords(p)}${withProfession ? ` · ${esc(p.profession)}` : ""}</small></span>
    <span class="pf-v">${rateHtml(p.rate.chosen)}${byWorth ? "" : underHtml(p.rate)}</span>
    <span class="pf-w">${moneyHtml(p.worth.chosen)}<small>${dur(p.secs)}</small>${byWorth ? underHtml(p.worth) : ""}</span>
    ${rankMove(rank, scope.ranks?.get(p.id))}${placeTrack(p, scope)}`;
  row.onclick = () => pick(p);
  return row;
}

function placeScope(list, key) {
  const peak = (p) => (key === "secs" ? p.secs : Math.max((key === "worth" ? p.worth : p.rate).chosen ?? 0, (key === "worth" ? p.worth : p.rate).other ?? 0));
  const scale = Math.max(1, ...list.map(peak)) * (key === "secs" ? 1 : 1.02);
  return { key, scale, ranks: otherRanks(list, key) };
}

function basisKey() {
  const k = el("span", "pf-key");
  k.innerHTML = `<i class="k${basis === "then" ? " on" : ""}"></i>At the time <i class="k${basis === "now" ? " on" : ""}"></i>Current`;
  return k;
}

function placesPanel(view, redraw, openmap, token) {
  const p = el("div", "panel pf-places");
  p.append(elText("h3", "", "Places"));
  if (!view.places.length) {
    p.append(elText("div", "empty", view.has_positions ? "No place made any gold." : "These attempts have no position recorded."));
    return p;
  }
  const sorted = sortedPlaces(view.places, ui.pSort);
  const selected = sorted.find((x) => x.id === ui.pSel) ?? sorted[0];
  const scope = placeScope(sorted, ui.pSort);
  const bar = el("div", "pf-bar2");
  bar.append(
    segment("Sort places", PLACE_SORTS, () => ui.pSort, (v) => {
      ui.pSort = v;
      ui.pPage = 0;
      redraw();
    }),
  );
  if (ui.pSort !== "secs") bar.append(basisKey());
  const split = el("div", "pf-split");
  const list = el("div", "pf-list");
  const all = view.tab === "all";
  const start = ui.pPage * PLACES_PER_PAGE;
  const pick = (place) => {
    ui.pSel = place.id;
    redraw();
  };
  sorted.slice(start, start + PLACES_PER_PAGE).forEach((x, i) => list.append(placeRow(x, start + i + 1, x.id === selected.id, all, pick, scope)));
  list.append(pager(sorted.length, ui.pPage, PLACES_PER_PAGE, (n) => {
    ui.pPage = n;
    redraw();
  }));
  const side = el("div");
  split.append(list, side);
  p.append(bar, split);
  mapBox(sorted, selected, pick, openmap, token).then((box) => {
    if (token === alive) side.replaceChildren(box);
  });
  return p;
}

const COLUMNS = {
  gather: [["name", "Item"], ["qty", "Quantity", 1], ["each", "Each", 1], ["change", "Price change", 1], ["worth", "Worth", 1]],
  craft: [["name", "Item"], ["qty", "Quantity", 1], ["each", "Each", 1], ["change", "Price change", 1], ["worth", "Worth", 1], ["cost", "Cost", 1], ["profit", "Profit", 1]],
};

function sortRows(rows, key, dir) {
  const val = (r) => (key === "name" ? r.name.toLowerCase() : key === "change" ? change(r.worth) : (r[key]?.chosen ?? r[key]));
  return [...rows].sort((a, b) => {
    const x = val(a);
    const y = val(b);
    if (x == null || y == null) return x == null && y == null ? 0 : x == null ? 1 : -1;
    const c = typeof x === "string" ? x.localeCompare(y) : x - y;
    return (c ? c * dir : 0) || a.name.localeCompare(b.name) || a.item - b.item;
  });
}

function itemsPanel(view, redraw, showDetail) {
  const p = el("div", "panel pf-items");
  p.append(elText("h3", "", "Items"));
  const cols = (view.tab.startsWith("c") || view.tab === "all" ? COLUMNS.craft : COLUMNS.gather).filter(([k]) => pricedByDay || k !== "change");
  const defaultKey = view.tab.startsWith("c") ? "profit" : view.tab === "all" ? "figure" : "worth";
  const key = ui.iKey ?? defaultKey;
  const dir = ui.iKey ? ui.iDir : -1;
  const bar = el("div", "pf-bar2");
  const q = el("input");
  q.placeholder = "Search items";
  q.setAttribute("aria-label", "Search items");
  q.value = ui.iQ;
  q.style.width = "240px";
  bar.append(q);
  const split = el("div", "pf-split pf-items-split");
  const left = el("div");
  const right = el("div", "pf-detail");
  split.append(left, right);
  p.append(bar, split);
  const draw = () => {
    const needle = ui.iQ.trim().toLowerCase();
    const rows = sortRows(
      view.items.filter((r) => !needle || r.name.toLowerCase().includes(needle) || String(r.item) === needle),
      key,
      dir,
    );
    left.replaceChildren();
    if (!rows.length) {
      left.append(elText("div", "empty", view.items.length ? "No items match." : "No items yet."));
      right.replaceChildren();
      return;
    }
    const page = Math.min(ui.iPage, Math.max(0, Math.ceil(rows.length / ITEMS_PER_PAGE) - 1));
    ui.iPage = page;
    const shown = rows.slice(page * ITEMS_PER_PAGE, (page + 1) * ITEMS_PER_PAGE);
    const sel = rows.find((r) => ui.sel && r.item === ui.sel.item && r.crafted === ui.sel.crafted) ?? rows[0];
    const table = el("table", "pf-table");
    const head = el("tr");
    for (const [k, label, num_] of cols) {
      const th = el("th", num_ ? "num" : "", label);
      th.dataset.k = k;
      th.tabIndex = 0;
      th.setAttribute("aria-sort", key === k ? (dir > 0 ? "ascending" : "descending") : "none");
      const go = () => {
        ui.iDir = key === k ? -dir : k === "name" ? 1 : -1;
        ui.iKey = k;
        ui.iPage = 0;
        redraw();
      };
      th.onclick = go;
      th.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          go();
        }
      };
      head.append(th);
    }
    const thead = el("thead");
    thead.append(head);
    table.append(thead);
    const tbody = el("tbody");
    for (const r of shown) {
      const tr = el("tr", `click${r === sel ? " pf-on" : ""}`);
      tr.tabIndex = 0;
      const tag = view.tab === "all" && r.crafted ? ' <small class="dim">crafted</small>' : "";
      const cell = {
        name: `<td>${esc(r.name)}${tag}</td>`,
        qty: `<td class="num">${num(r.qty)}</td>`,
        each: `<td class="num">${moneyOr(r.each.chosen)}</td>`,
        change: `<td class="num pf-chg">${chip(r.worth, true) || dash}</td>`,
        worth: `<td class="num">${moneyOr(r.worth.chosen)}</td>`,
        cost: `<td class="num">${moneyOr(r.cost?.chosen)}</td>`,
        profit: `<td class="num">${moneyOr(r.profit?.chosen)}</td>`,
      };
      tr.innerHTML = cols.map(([k]) => cell[k]).join("");
      const open = () => {
        ui.sel = { item: r.item, crafted: r.crafted };
        draw();
      };
      tr.onclick = open;
      tr.onkeydown = (e) => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          open();
        }
      };
      tbody.append(tr);
    }
    table.append(tbody);
    const scroll = el("div", "scroll-x");
    scroll.append(table);
    left.append(scroll, pager(rows.length, page, ITEMS_PER_PAGE, (n) => {
      ui.iPage = n;
      draw();
    }));
    showDetail(right, sel);
  };
  let deb = 0;
  q.oninput = () => {
    clearTimeout(deb);
    deb = setTimeout(() => {
      ui.iQ = q.value;
      ui.iPage = 0;
      draw();
    }, 120);
  };
  draw();
  return p;
}

function pairCells(name, pair) {
  const [now, then] = nowThen(pair);
  const cell = (label, value, mine, extra = "") => `<div${mine ? "" : ' class="off"'}><dt>${label}</dt><dd>${moneyOr(value)}${extra}</dd></div>`;
  if (!pricedByDay) return cell(name, now, true);
  return cell(`${name}, at the time`, then, basis === "then") + cell(`${name}, current`, now, basis === "now", chip(pair));
}

function pairTiles(row, detail) {
  const zero = { chosen: 0, other: 0 };
  const quantity = (wide) => `<div${wide ? ' class="wide"' : ""}><dt>Quantity</dt><dd>${num(row?.qty ?? 0)}</dd></div>`;
  const cells = detail.crafted
    ? [quantity(pricedByDay), pairCells("Worth", row?.worth ?? zero), pairCells("Cost", row?.cost ?? zero), pairCells("Profit", row?.profit ?? zero)]
    : [
        quantity(false),
        `<div><dt>Best rate</dt><dd>${detail.best_rate == null ? dash : itemRateHtml(detail.best_rate, detail.each.chosen)}</dd></div>`,
        pairCells("Each", detail.each),
        pairCells("Worth", row?.worth ?? zero),
      ];
  const list = el("dl", "pf-pairs");
  list.innerHTML = cells.join("");
  return list;
}

function fallbackNote(detail) {
  if (!detail.fallback) return null;
  const { units, before } = detail.fallback;
  return elText("p", "dim", `${num(units)} from before ${shortDay(keyMs(before))} use the first price on record.`);
}

function whereList(detail) {
  if (!detail.places.length) return null;
  const top = Math.max(0, ...detail.places.map((w) => w.per_hour ?? 0));
  const box = el("div", "pf-sec");
  box.append(elText("h4", "pf-h4", "Where you get it, best to worst"));
  const list = el("div", "pf-ranked");
  detail.places.slice(0, 5).forEach((w, i) => {
    const row = el("div", "pf-rank");
    const width = top > 0 && w.per_hour != null ? (w.per_hour / top) * 100 : 0;
    const rate = itemRateHtml(w.per_hour, detail.each.chosen);
    row.innerHTML = `<span class="pf-rank-name"><span class="pf-no">${i + 1}</span>${esc(w.zone)} <small class="dim">${coords(w)}</small></span><span class="pf-rank-v">${rate}</span><span class="pf-track"><i style="width:${width.toFixed(1)}%"></i></span>`;
    list.append(row);
  });
  box.append(list);
  return box;
}

function reagentsTable(detail) {
  if (!detail.reagents.length) return null;
  const box = el("div", "pf-sec");
  box.append(elText("h4", "pf-h4", "Reagents used"));
  const table = el("table");
  table.innerHTML = `<thead><tr><th>Reagent</th><th class="num">Count</th><th class="num">Each</th><th class="num">Cost</th></tr></thead><tbody>${detail.reagents
    .map((r) => `<tr><td>${esc(r.name)}${r.vendor ? ' <small class="dim">vendor</small>' : ""}</td><td class="num">${num(r.count)}</td><td class="num">${moneyOr(r.each.chosen)}</td><td class="num">${moneyOr(r.cost.chosen)}</td></tr>`)
    .join("")}</tbody>`;
  box.append(table);
  return box;
}

function soldBlock(detail) {
  const s = detail.sold;
  const rows = [
    ["Sold at auction", s.auction, "auction"],
    ["Sold to vendors", s.vendor, "vendor"],
    ["Held", s.held, "held"],
  ].filter(([, f]) => f.units > 0);
  if (!rows.length) return null;
  const box = el("div", "pf-sec");
  box.append(elText("h4", "pf-h4", "Sold and held"));
  box.append(stack(rows.map(([label, f, k]) => [label, f.units, FLOW_COLORS[k], `${num(f.units)} · ${money(f.copper.chosen ?? f.copper)}`])));
  return box;
}

function byCharBlock(detail) {
  if (detail.chars.length < 2) return null;
  const top = Math.max(1, ...detail.chars.map((c) => c.worth.chosen));
  const box = el("div", "pf-sec");
  box.append(elText("h4", "pf-h4", "By character"));
  const list = el("div", "pf-ranked");
  for (const c of [...detail.chars].sort((a, b) => b.worth.chosen - a.worth.chosen)) {
    const row = el("div", "pf-rank");
    row.innerHTML = `<span class="pf-rank-name">${esc(displayName(c.name))}</span><span class="pf-rank-v">${num(c.qty)} · ${moneyHtml(c.worth.chosen)}</span><span class="pf-track"><i style="width:${((c.worth.chosen / top) * 100).toFixed(1)}%"></i></span>`;
    list.append(row);
  }
  box.append(list);
  return box;
}

async function priceBlock(view, item, detail, token) {
  const days = await invoke("item_value_days", { item }).catch(() => []);
  if (token !== alive || days.length < 2) return null;
  const box = el("div", "pf-sec");
  box.append(elText("h4", "pf-h4", "Market price, last 30 days"));
  const holder = el("div");
  const priced = new Map(days.map((d) => [d.day, d.copper]));
  const [nowEach] = nowThen(detail.each);
  const biggest = Math.max(1, ...detail.days.map((d) => d.qty));
  const marks = ({ xPct, yPct }) => {
    const average = detail.average_then == null ? "" : `<i class="avg" style="top:${yPct(detail.average_then).toFixed(2)}%"></i>`;
    const gathered = detail.days
      .filter((d) => priced.has(d.day))
      .map((d) => `<i class="gd" style="left:${xPct(keyMs(d.day)).toFixed(2)}%;top:${yPct(priced.get(d.day)).toFixed(2)}%;--z:${(6 + (d.qty / biggest) * 6).toFixed(1)}px"></i>`)
      .join("");
    const last = days[days.length - 1];
    const today = `<i class="nowd" style="left:${xPct(keyMs(last.day)).toFixed(2)}%;top:${yPct(nowEach ?? last.copper).toFixed(2)}%"></i>`;
    return `<span class="pf-chart-marks">${average}${gathered}${today}</span>`;
  };
  holder.innerHTML = lineChart(days.map((d) => [keyMs(d.day), d.copper]), "#d9a336", 110, (v) => money(v), marks);
  wireLineCharts(holder);
  box.append(holder);
  const keys = el("div", "pf-keys");
  const verb = detail.crafted ? "crafted" : "gathered";
  keys.innerHTML = [
    detail.days.some((d) => priced.has(d.day)) ? `<span class="pf-key"><i class="k"></i>Days you ${verb} it</span>` : "",
    detail.average_then == null ? "" : `<span class="pf-key"><i class="k dash"></i>Your average, ${esc(money(detail.average_then))}</span>`,
    nowEach == null ? "" : `<span class="pf-key"><i class="k on"></i>Now, ${esc(money(nowEach))}</span>`,
  ].join("");
  box.append(keys);
  if (view.prices.credit) {
    const credit = el("p", "dim");
    credit.append("Prices from ", creditLink(view.prices.credit));
    box.append(credit);
  }
  return box;
}

function detailPane(view) {
  let seq = 0;
  return async (into, row) => {
    const mine = ++seq;
    const token = alive;
    const detail = await invoke("profession_item", { ch: state.ch, period: readPeriod(), tab: view.tab, item: row.item, crafted: row.crafted, basis });
    if (mine !== seq || token !== alive) return;
    const box = el("div");
    box.append(elText("h3", "pf-detail-name", detail.name));
    if (detail.crafted) box.append(elText("p", "dim", "Crafted"));
    box.append(pairTiles(detail.row, detail));
    for (const part of [fallbackNote(detail), detail.crafted ? reagentsTable(detail) : whereList(detail), soldBlock(detail), byCharBlock(detail)]) if (part) box.append(part);
    into.replaceChildren(box);
    const price = await priceBlock(view, row.item, detail, token);
    if (price && mine === seq && token === alive) box.append(price);
  };
}

export async function render(body, sub) {
  cleanup();
  const token = {};
  alive = token;
  const tabKey = sub && sub !== "all" ? decodeURIComponent(sub) : "all";
  let period = readPeriod();
  basis = readBasis();
  saveTab(tabKey);
  const status = await invoke("map_art_status").catch(() => ({ art: "dark", installed: false }));
  if (token !== alive) return;
  const openmap = status.art === "openmap" && status.installed;
  const page = el("div", "pf");
  body.replaceChildren(page);

  let loads = 0;
  let current = null;
  const load = async () => {
    const mine = ++loads;
    const view = await invoke("professions_view", { ch: state.ch, period, tab: tabKey, basis });
    if (token !== alive || mine !== loads) return;
    pricedByDay = Boolean(view.record);
    if (!pricedByDay && basis === "then") {
      basis = "now";
      return load();
    }
    current = view;
    resetUi(`${state.ch ?? ""}|${view.tab}`);
    paint(view);
  };

  const refresh = async () => {
    await invoke("prices_refresh").catch(() => {});
    if (token === alive) await load();
  };

  const readPricesOnOpen = async () => {
    const info = await invoke("prices_refresh").catch(() => null);
    if (token !== alive || !info || JSON.stringify(info) === JSON.stringify(current?.prices)) return;
    await load();
  };

  const paint = (view) => {
    const redraw = () => paint(view);
    const showDetail = detailPane(view);
    const bar = el("div", "pf-top");
    const prices = el("div", "pf-pick");
    prices.append(
      elText("span", "pf-label", "Prices"),
      segment(
        "Prices",
        BASES,
        () => basis,
        (v) => {
          basis = v;
          saveBasis(v);
          load();
        },
        pricedByDay ? {} : { then: "Needs prices by day from the website" },
      ),
    );
    bar.append(
      segment("Period", PERIODS, () => period, (v) => {
        period = v;
        savePeriod(v);
        ui.pPage = 0;
        ui.iPage = 0;
        load();
      }),
      prices,
    );
    const parts = [bar, pricesLine(view, refresh)];
    if (view.state === "no_data") {
      parts.push(elText("div", "empty", "No gathering or crafting recorded yet."));
    } else {
      parts.push(tabsNav(view));
      if (view.state === "empty_period") {
        parts.push(elText("div", "empty", period === "all" ? "Nothing recorded." : `Nothing gathered or crafted in the last ${period} days.`));
      } else {
        const open = {
          place: (p) => {
            ui.pSel = p.id;
            ui.pPage = 0;
            redraw();
          },
          item: (it) => {
            ui.sel = { item: it.item, crafted: it.crafted };
            redraw();
          },
        };
        parts.push(figTiles(view), notes(view), callouts(view, open));
        if (view.tab === "all") parts.push(allTab(view));
        parts.push(daysPanel(view));
        if (!view.tab.startsWith("c")) parts.push(placesPanel(view, redraw, openmap, token));
        parts.push(itemsPanel(view, redraw, showDetail));
      }
    }
    page.replaceChildren(...parts);
    wireTips();
  };

  await load();
  if (token !== alive) return;
  timer = setInterval(refresh, PRICE_EVERY_MS);
  readPricesOnOpen();
}
