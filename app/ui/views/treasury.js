// Treasury: net worth by day, where gold came in and went out, and what the banks could earn.
// The numbers come from the `treasury_worth`, `treasury_flow` and `treasury_banks` commands.

import { invoke, el, elText, esc, displayName, num, money, moneyHtml, niceTicks, state, tile, tiles, wireTips } from "../lib.js";
import { play } from "../motion.js";

const DAY_MS = 86_400_000;
const TABS = [
  ["", "Net worth"],
  ["flow", "Gold in and out"],
  ["banks", "Bank opportunities"],
];
const PERIODS = [
  [7, "7 days"],
  [30, "30 days"],
  [null, "All"],
];
const BANDS = [
  ["liquid", "Carried gold", "--gold"],
  ["items", "Items carried", "--s-2"],
  ["warband", "Warband bank", "--s-4"],
];
const NONE = "–";

let period = 30;
let alive = null;

export function cleanup() {
  alive = null;
}

const dayOf = (ms) => new Date(ms).toISOString().slice(0, 10);
const itemName = (id, name) => esc(name || `Item ${id}`);
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

function segment(label, options, current, pick) {
  const seg = el("div", "seg");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", label);
  for (const [value, text] of options) {
    const b = el("button", "", text);
    b.type = "button";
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

function tabsNav(tab) {
  const nav = el("nav", "subnav");
  nav.setAttribute("aria-label", "Treasury");
  for (const [key, name] of TABS) {
    const a = el("a");
    a.href = key ? `#treasury/${key}` : "#treasury";
    if (key === tab) a.setAttribute("aria-current", "true");
    a.append(name);
    nav.append(a);
  }
  return nav;
}

function panel(title, ...parts) {
  const p = el("div", "panel");
  p.append(elText("h3", "", title), ...parts);
  return p;
}

const scopeName = () => (state.ch ? displayName(state.ch) : "all characters");

function basisLine(w) {
  const priced = w.stacks - w.unpriced;
  const kinds = `${num(priced)} of ${plural(w.stacks, "item kind", "item kinds")} priced`;
  if (w.basis === "day") return `Items valued at each day's recorded price, from ${w.recorded_from}. Days before an item's first recorded price use that first price; days with no recorded price, and items never recorded, use today's price. ${kinds}.`;
  return `Items valued at today's price on every day. ${kinds}.`;
}

function worthChart(days) {
  const W = 920;
  const H = 280;
  const L = 74;
  const R = 14;
  const T = 12;
  const B = 28;
  const t = days.map((d) => Date.parse(`${d.day}T00:00:00Z`));
  const span = Math.max(t[t.length - 1] - t[0], DAY_MS);
  const x = (i) => (days.length === 1 ? (i ? W - R : L) : L + ((t[i] - t[0]) / span) * (W - L - R));
  const total = (d) => d.liquid + d.items + d.warband;
  const ticks = niceTicks(Math.max(...days.map(total), 1), 4);
  const hi = ticks[ticks.length - 1] || 1;
  const y = (v) => T + (1 - v / hi) * (H - T - B);
  const pts = days.length === 1 ? [days[0], days[0]] : days;
  const layers = BANDS.map(([key, label, color], k) => {
    const lower = pts.map((d) => BANDS.slice(0, k).reduce((a, [f]) => a + d[f], 0));
    const upper = pts.map((d, i) => lower[i] + d[key]);
    const top = pts.map((_, i) => `${x(i).toFixed(1)},${y(upper[i]).toFixed(1)}`).join(" L");
    const bottom = pts.map((_, i) => `${x(pts.length - 1 - i).toFixed(1)},${y(lower[pts.length - 1 - i]).toFixed(1)}`).join(" L");
    return `<path class="tr-band" data-band="${key}" d="M${top} L${bottom} Z" style="--c:var(${color})"><title>${esc(label)}</title></path>`;
  });
  const grid = ticks
    .map((v) => `<line class="tr-grid" x1="${L}" x2="${W - R}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}"/><text class="tr-tick" x="${L - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end">${esc(money(v))}</text>`)
    .join("");
  const labelAt = [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])];
  const axis = labelAt
    .map((i, n) => `<text class="tr-tick" x="${x(i).toFixed(1)}" y="${H - 8}" text-anchor="${n === 0 ? "start" : n === labelAt.length - 1 ? "end" : "middle"}">${days[i].day}</text>`)
    .join("");
  const step = days.length === 1 ? W - L - R : (W - L - R) / (days.length - 1);
  const hover = days
    .map((d, i) => {
      const tipText = `${d.day}|${BANDS.map(([f, label]) => `${label} ${money(d[f])}`).join(" · ")} · Total ${money(total(d))}`;
      return `<rect class="tr-hit" x="${(x(i) - step / 2).toFixed(1)}" y="${T}" width="${step.toFixed(1)}" height="${H - T - B}" data-tip="${esc(tipText)}"/>`;
    })
    .join("");
  const host = el("div", "tr-chart");
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Net worth by day">${grid}${layers.join("")}${axis}${hover}</svg>`;
  return host;
}

function legend(basis) {
  const k = el("div", "sc-key");
  for (const [, label, color] of BANDS) {
    const s = el("span");
    s.style.setProperty("--c", `var(${color})`);
    s.append(label);
    k.append(s);
  }
  k.append(elText("span", "tr-basis", basis));
  return k;
}

async function worthTab(body, token) {
  const w = await invoke("treasury_worth", { ch: state.ch });
  if (token !== alive) return;
  if (!w.days.length) {
    body.append(elText("div", "empty", "No money lines recorded yet."));
    return;
  }
  const last = w.days[w.days.length - 1];
  const sum = last.liquid + last.items + last.warband;
  const stats = tiles(
    [
      tile("Net worth", moneyHtml(sum), `${scopeName()}, ${last.day}`, { size: "xl" }),
      tile("Carried gold", moneyHtml(last.liquid), `${plural(w.days.length, "day", "days")} charted`, { size: "xl" }),
      tile("Items carried", moneyHtml(last.items), `${plural(w.stacks, "kind", "kinds")} held`, { size: "xl" }),
      tile("Warband bank", moneyHtml(last.warband), "Gold and items", { size: "xl" }),
    ],
    4,
  );
  body.append(stats, panel("Net worth over time", worthChart(w.days), legend(basisLine(w))));
}

function lane(rows, scale, gap, y0) {
  let y = y0;
  return rows.map((r) => {
    const h = Math.max(3, r.copper * scale);
    const band = { ...r, y, h };
    y += h + gap;
    return band;
  });
}

function joined(bands, y0) {
  let y = y0;
  return bands.map((b) => {
    const seg = { y, h: b.h };
    y += b.h;
    return seg;
  });
}

function spread(bands) {
  let floor = -Infinity;
  for (const b of bands) {
    b.label = Math.max(b.y + b.h / 2, floor + 17);
    floor = b.label;
  }
}

function flowDiagram(f) {
  const W = 920;
  const BAR = 12;
  const LEFT = 250;
  const RIGHT = W - 250;
  const CENTER = W / 2;
  const GAP = 4;
  const TOP = 20;
  const peak = Math.max(f.income_total, f.spending_total, 1);
  const rows = Math.max(f.income.length, f.spending.length);
  const H = Math.max(200, rows * 26 + 60);
  const scale = (H - 60 - GAP * rows) / peak;
  const inc = lane(f.income, scale, GAP, TOP);
  const out = lane(f.spending, scale, GAP, TOP);
  spread(inc);
  spread(out);
  const incMid = joined(inc, TOP);
  const outMid = joined(out, TOP);
  const height = (list) => list.reduce((a, b) => a + b.h, 0);
  const coreH = Math.max(height(inc), height(out));
  const flowPath = (x1, y1, x2, y2, h) => {
    const c = (x2 - x1) / 2;
    return `M${x1},${y1.toFixed(1)} C${x1 + c},${y1.toFixed(1)} ${x2 - c},${y2.toFixed(1)} ${x2},${y2.toFixed(1)} L${x2},${(y2 + h).toFixed(1)} C${x2 - c},${(y2 + h).toFixed(1)} ${x1 + c},${(y1 + h).toFixed(1)} ${x1},${(y1 + h).toFixed(1)} Z`;
  };
  const left = inc
    .map(
      (b, i) =>
        `<path class="tr-flow in" d="${flowPath(LEFT + BAR, b.y, CENTER - BAR / 2, incMid[i].y, b.h)}"/><rect class="tr-node in" x="${LEFT}" y="${b.y.toFixed(1)}" width="${BAR}" height="${b.h.toFixed(1)}"/><text class="tr-name" x="${LEFT - 8}" y="${(b.label + 4).toFixed(1)}" text-anchor="end">${esc(b.category)} ${esc(money(b.copper))}</text>`,
    )
    .join("");
  const right = out
    .map(
      (b, i) =>
        `<path class="tr-flow out" d="${flowPath(CENTER + BAR / 2, outMid[i].y, RIGHT, b.y, b.h)}"/><rect class="tr-node out" x="${RIGHT}" y="${b.y.toFixed(1)}" width="${BAR}" height="${b.h.toFixed(1)}"/><text class="tr-name" x="${RIGHT + BAR + 8}" y="${(b.label + 4).toFixed(1)}">${esc(b.category)} ${esc(money(b.copper))}</text>`,
    )
    .join("");
  const host = el("div", "tr-chart");
  const core = `<rect class="tr-node net" x="${CENTER - BAR / 2}" y="${TOP}" width="${BAR}" height="${coreH.toFixed(1)}"/><text class="tr-name" x="${CENTER}" y="${(TOP + coreH + 18).toFixed(1)}" text-anchor="middle">Net ${esc(money(f.net))}</text>`;
  host.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Gold in and out">${left}${right}${core}</svg>`;
  return host;
}

function flowTable(title, rows, total, noun) {
  const body = rows
    .map(
      (r) =>
        `<tr data-category="${esc(r.category)}"><td>${esc(r.category)}</td><td class="num">${moneyHtml(r.copper)}</td><td class="num">${total ? Math.round((r.copper / total) * 100) : 0}%</td><td class="num dim">${plural(r.lines, "line", "lines")}</td></tr>`,
    )
    .join("");
  const t = el("table", "tr-table");
  t.innerHTML = `<thead><tr><th>${noun}</th><th class="num">Copper</th><th class="num">Share</th><th class="num">Sample</th></tr></thead><tbody>${body}<tr class="tr-total"><td>Total</td><td class="num">${moneyHtml(total)}</td><td class="num"></td><td class="num"></td></tr></tbody>`;
  return panel(title, t);
}

async function flowTab(body, token, again) {
  const bar = el("div", "tr-top");
  bar.append(
    segment("Period", PERIODS, () => period, (v) => {
      period = v;
      again();
    }),
  );
  const f = await invoke("treasury_flow", { ch: state.ch, days: period });
  if (token !== alive) return;
  body.append(bar);
  const label = period === null ? "all time" : `last ${period} days`;
  const moved = f.moved_in.length || f.moved_out.length;
  if (!f.income.length && !f.spending.length && !moved) {
    body.append(elText("div", "empty", period === null ? "No money lines recorded yet." : `No money moved in the last ${period} days.`));
    return;
  }
  const net = f.net;
  body.append(
    tiles(
      [
        tile("Gold in", moneyHtml(f.income_total), plural(f.income.length, "category", "categories"), { size: "xl" }),
        tile("Gold out", moneyHtml(f.spending_total), plural(f.spending.length, "category", "categories"), { size: "xl" }),
        tile("Net", moneyHtml(net, true), `${plural(f.lines, "money line", "money lines")}, ${label}`, { size: "xl" }),
      ],
      3,
    ),
    panel(`Gold in and out, ${label}`, flowDiagram(f)),
    flowTable("Gold in", f.income, f.income_total, "Source"),
    flowTable("Gold out", f.spending, f.spending_total, "Spent on"),
  );
  for (const [title, rows] of [["Moved in, not counted in Net", f.moved_in], ["Moved out, not counted in Net", f.moved_out]]) {
    if (rows.length) body.append(flowTable(title, rows, rows.reduce((a, r) => a + r.copper, 0), "Between"));
  }
}

function craftsPanel(rows) {
  if (!rows.length) return panel("Crafts from materials on hand", elText("div", "empty", "No known recipe pays more than selling its materials."));
  const body = rows
    .map((r) => {
      const needs = r.reagents.map((g) => `${num(g.held)}/${num(g.count)} ${itemName(g.item, g.name)}`).join(" · ");
      return `<tr data-spell="${r.spell}"><td>${itemName(r.item, r.makes)}<div class="dim">${esc(r.recipe)}</div></td><td>${esc(r.known_by.map(displayName).join(", "))}</td><td class="num">${num(r.crafts_possible)}</td><td class="num">${moneyHtml(r.margin_each)}</td><td class="num">${moneyHtml(r.total)}</td><td class="dim">${needs}</td></tr>`;
    })
    .join("");
  const t = el("table", "tr-table");
  t.innerHTML = `<thead><tr><th>Makes</th><th>Known by</th><th class="num">Crafts possible</th><th class="num">Margin each</th><th class="num">Total</th><th>Materials held/needed</th></tr></thead><tbody>${body}</tbody>`;
  return panel(`Crafts from materials on hand, ${plural(rows.length, "recipe", "recipes")}`, t);
}

function surgesPanel(b) {
  const title = "Price surges on held items";
  if (!b.held_days) return panel(title, elText("div", "empty", "No prices by day recorded yet, so surges cannot be measured."));
  if (!b.surges.length) return panel(title, elText("div", "empty", "No held item is up 1.5× or more over 30 days."));
  const body = b.surges
    .map(
      (s) =>
        `<tr data-item="${s.item}"><td>${itemName(s.item, s.name)}<div class="dim">${esc(s.places.join(", "))}</div></td><td class="num">${num(s.held)}</td><td class="num">${moneyHtml(s.value_then)}</td><td class="num">${moneyHtml(s.value_now)}</td><td class="num">${moneyHtml(s.gain, true)}</td></tr>`,
    )
    .join("");
  const t = el("table", "tr-table");
  t.innerHTML = `<thead><tr><th>Item</th><th class="num">Held</th><th class="num">30 days ago</th><th class="num">Now</th><th class="num">Gain</th></tr></thead><tbody>${body}</tbody>`;
  return panel(`${title}, ${plural(b.surges.length, "item", "items")}`, t);
}

function deadPanel(rows) {
  const title = "Dead stock in banks";
  if (!rows.length) return panel(title, elText("div", "empty", "No bank stack has stayed unchanged for 30 days."));
  const body = rows
    .map(
      (d) =>
        `<tr data-item="${d.item}"><td>${itemName(d.item, d.name)}</td><td class="num">${num(d.held)}</td><td>${esc(d.place)}<div class="dim">${esc(displayName(d.owner))}</div></td><td class="num">${dayOf(d.since)}</td><td class="num">${moneyHtml(d.value)}</td></tr>`,
    )
    .join("");
  const t = el("table", "tr-table");
  t.innerHTML = `<thead><tr><th>Item</th><th class="num">Held</th><th>Where</th><th class="num">Unchanged since</th><th class="num">Value</th></tr></thead><tbody>${body}</tbody>`;
  return panel(`${title}, ${plural(rows.length, "stack", "stacks")}`, t);
}

async function banksTab(body, token) {
  const b = await invoke("treasury_banks", { ch: state.ch });
  if (token !== alive) return;
  if (!b.stacks) {
    body.append(elText("div", "empty", "No bags or banks recorded yet."));
    return;
  }
  body.append(craftsPanel(b.crafts), surgesPanel(b), deadPanel(b.dead));
}

export async function render(body, route) {
  const token = {};
  alive = token;
  const tab = route === "flow" || route === "banks" ? route : "";
  const page = el("div", "tr");
  body.replaceChildren(page);
  const draw = async () => {
    const content = el("div", "tr-body");
    page.replaceChildren(tabsNav(tab), content);
    const again = () => {
      if (token === alive) draw();
    };
    if (tab === "flow") await flowTab(content, token, again);
    else if (tab === "banks") await banksTab(content, token);
    else await worthTab(content, token);
    if (token !== alive) return;
    wireTips();
    play(content);
  };
  await draw();
}
