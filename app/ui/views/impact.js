// Impact: fight medians before and after each gear, enchant, talent and Legacy change, and what the character wore and had at each level.

import { invoke, el, elText, esc, num, exactStamp, levelTicks, stampHtml, shownCharacter } from "../lib.js";

const MIN_FIGHTS = 5;
const SHOWN_CHANGES = 6;

const KINDS = [
  ["all", "All", ""],
  ["gear", "Gear", "gear"],
  ["enchant", "Enchants", "enchant"],
  ["talents", "Talents", "talent"],
  ["legacy", "Legacy", "Legacy"],
];

const TABS = [
  ["upgrades", "Upgrades"],
  ["timeline", "Timeline"],
];

const METRICS = [
  { key: "dps", name: "Damage per second", better: 1, fmt: (v) => v.toLocaleString("en-US", { minimumFractionDigits: 1, maximumFractionDigits: 1 }) },
  { key: "ttk", name: "Time to kill", better: -1, fmt: (v) => `${v.toFixed(1)}s` },
  { key: "downtime", name: "Downtime between fights", better: -1, fmt: (v) => `${v.toFixed(1)}s` },
];

let kindFilter = "all";
let requested = 0;

const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

function tabs(active) {
  const nav = el("div", "subnav");
  nav.setAttribute("role", "tablist");
  for (const [key, name] of TABS) {
    const a = elText("a", "", name);
    a.href = key === "upgrades" ? "#impact" : `#impact/${key}`;
    a.setAttribute("role", "tab");
    a.setAttribute("aria-selected", String(key === active));
    nav.append(a);
  }
  return nav;
}

function empty(body, text, active) {
  body.innerHTML = "";
  body.append(tabs(active), elText("div", "empty", text));
}

const levelSpan = (levels) => (!levels ? "" : levels[0] === levels[1] ? `, level ${levels[0]}` : `, levels ${levels[0]} to ${levels[1]}`);

function sideHead(name, w) {
  return `<th class="num" scope="col">${name}<small>${plural(w.fights, "fight", "fights")}${levelSpan(w.levels)}</small></th>`;
}

function metricRow(m, before, after) {
  const [b, a] = [before, after].map((w) => ({ value: w[`${m.key}_median`], n: w[`${m.key}_n`] }));
  const few = b.n < MIN_FIGHTS || a.n < MIN_FIGHTS;
  const cell = (side, s) =>
    `<td class="num im-cell${s.n < MIN_FIGHTS ? " im-dim" : ""}" data-metric="${m.key}" data-side="${side}">${s.value == null ? "—" : m.fmt(s.value)}<small>median of ${plural(s.n, "fight", "fights")}</small></td>`;
  let change;
  if (few) change = `<span class="im-few">too few fights</span>`;
  else if (!(b.value > 0)) change = "—";
  else {
    const pct = ((a.value - b.value) / b.value) * 100;
    const shown = Math.abs(pct).toFixed(1);
    const tone = shown === "0.0" ? "" : pct * m.better > 0 ? " im-up" : " im-down";
    change = `<span class="im-pct${tone}">${pct < 0 ? "−" : "+"}${shown}%</span>`;
  }
  return `<tr><td>${m.name}</td>${cell("before", b)}${cell("after", a)}<td class="num im-change" data-metric="${m.key}">${change}</td></tr>`;
}

function milestoneRow(m) {
  const row = el("article", "im-row");
  const shown = m.changes.slice(0, SHOWN_CHANGES);
  const more = m.changes.length - shown.length;
  row.innerHTML = `
    <div class="im-head">
      ${m.level ? `<h3>Level ${m.level}</h3>` : ""}
      <span class="im-when">${stampHtml(m.ms)}</span>
    </div>
    <ul class="im-changes">${shown.map((c) => `<li data-kind="${c.kind}">${esc(c.label)}</li>`).join("")}${more > 0 ? `<li class="im-more">and ${num(more)} more</li>` : ""}</ul>
    <table class="im-table">
      <thead><tr><th scope="col"></th>${sideHead("Before", m.before)}${sideHead("After", m.after)}<th class="num" scope="col">Change</th></tr></thead>
      <tbody>${METRICS.map((metric) => metricRow(metric, m.before, m.after)).join("")}</tbody>
    </table>`;
  return row;
}

function chips(data, redraw) {
  const bar = el("div", "im-chips");
  for (const [key, name] of KINDS) {
    const count = key === "all" ? data.milestones.length : data.milestones.filter((m) => m.changes.some((c) => c.kind === key)).length;
    const b = el("button", `chip${key === kindFilter ? " active" : ""}`, `${name}<span class="n">${num(count)}</span>`);
    b.type = "button";
    b.dataset.kind = key;
    b.setAttribute("aria-pressed", String(key === kindFilter));
    b.addEventListener("click", () => {
      kindFilter = key;
      redraw();
    });
    bar.append(b);
  }
  return bar;
}

async function upgrades(body, ch) {
  const data = await invoke("impact", { ch });
  if (!body.isConnected) return;
  if (!data?.fights) return empty(body, "No fights recorded yet.", "upgrades");
  if (!data.milestones.length) return empty(body, "No gear, enchant, talent or Legacy changes recorded yet.", "upgrades");
  const list = el("div", "im-list");
  const draw = () => {
    body.innerHTML = "";
    const shown = data.milestones.filter((m) => kindFilter === "all" || m.changes.some((c) => c.kind === kindFilter));
    list.replaceChildren(...shown.map(milestoneRow));
    if (!shown.length) list.append(elText("div", "empty", `No ${KINDS.find(([k]) => k === kindFilter)[2]} changes recorded yet.`));
    body.append(tabs("upgrades"), chips(data, draw), list);
  };
  draw();
}

const STAT_NAMES = {
  str: "Strength",
  agi: "Agility",
  sta: "Stamina",
  int: "Intellect",
  spi: "Spirit",
  armor: "Armor",
  hp: "Health",
  mp: "Mana",
  ap: "Attack power",
  rap: "Ranged attack power",
  crit: "Crit chance",
  rcrit: "Ranged crit chance",
  scrit: "Spell crit chance",
  sp: "Spell power",
  heal: "Healing power",
  hit: "Hit chance",
  shit: "Spell hit chance",
  exp: "Expertise",
  haste: "Haste",
  rhaste: "Ranged haste",
  shaste: "Spell haste",
  swing: "Swing time",
  regen: "Mana regeneration",
  dodge: "Dodge chance",
  parry: "Parry chance",
  block: "Block chance",
  ilvl: "Item level",
};

const PERCENT = new Set(["crit", "rcrit", "scrit", "hit", "shit", "haste", "rhaste", "shaste", "dodge", "parry", "block"]);

const statValue = (key, v) => (PERCENT.has(key) ? `${v.toFixed(2)}%` : Number.isInteger(v) ? num(v) : v.toFixed(2));

const SNAPSHOT = [
  ["str", "Strength"],
  ["agi", "Agility"],
  ["sta", "Stamina"],
  ["int", "Intellect"],
  ["spi", "Spirit"],
  ["armor", "Armor"],
  ["max_health", "Health"],
  ["max_power", "Power"],
  ["item_level", "Item level"],
];

function section(title, inner, cls = "") {
  const box = el("section", `im-sec ${cls}`.trim());
  box.append(elText("h3", "", title));
  if (typeof inner === "string") box.insertAdjacentHTML("beforeend", inner);
  else box.append(inner);
  return box;
}

function gearTable(gear) {
  if (!gear.length) return `<div class="empty">No gear recorded by then.</div>`;
  return `<table class="im-gear"><thead><tr><th scope="col">Slot</th><th scope="col">Item</th><th scope="col">Enchant and gems</th></tr></thead><tbody>${gear
    .map((s) => `<tr data-slot="${s.slot}"><td>${esc(s.name)}</td><td>${esc(s.item)}</td><td class="im-extra">${esc([s.enchant, ...s.gems].filter(Boolean).join(", ")) || "—"}</td></tr>`)
    .join("")}</tbody></table>`;
}

function snapshotTiles(snap) {
  if (!snap) return `<div class="empty">No character snapshot recorded for this level.</div>`;
  return `<dl class="im-snap">${SNAPSHOT.filter(([k]) => snap[k] != null)
    .map(([k, name]) => `<div data-key="${k}"><dt>${name}</dt><dd>${num(snap[k])}</dd></div>`)
    .join("")}</dl>`;
}

function statList(stats) {
  if (!stats.length) return `<div class="empty">No stats recorded by then.</div>`;
  const known = Object.keys(STAT_NAMES);
  const order = (s) => (known.includes(s.key) ? known.indexOf(s.key) : known.length);
  return `<dl class="im-snap">${[...stats]
    .sort((a, b) => order(a) - order(b) || a.key.localeCompare(b.key))
    .map((s) => `<div data-key="${esc(s.key)}"><dt>${esc(STAT_NAMES[s.key] ?? s.key)}</dt><dd>${statValue(s.key, s.value)}</dd></div>`)
    .join("")}</dl>`;
}

function talentTree(build) {
  if (!build) return `<div class="empty">No talent build recorded by then.</div>`;
  const tabsHtml = build.tabs
    .map((t) => {
      const taken = t.nodes.filter((n) => n.rank > 0);
      return `<div class="im-tab"><h4>${esc(t.name)}<small>${num(t.spent)} points</small></h4><ul>${
        taken.map((n) => `<li>${esc(n.name)}<span>${n.rank}/${n.max_ranks}</span></li>`).join("") || `<li class="im-none">None taken</li>`
      }</ul></div>`;
    })
    .join("");
  return `<div class="im-build"><div class="im-spec">${esc(build.spec)}</div>${tabsHtml}</div>`;
}

function legacyRanks(ranks) {
  if (!ranks.length) return `<div class="empty">No Legacy ranks bought by then.</div>`;
  const trees = [...new Set(ranks.map((r) => r.tree))];
  return `<div class="im-build">${trees
    .map(
      (tree) =>
        `<div class="im-tab"><h4>${esc(tree)}</h4><ul>${ranks
          .filter((r) => r.tree === tree)
          .map((r) => `<li>${esc(r.name)}<span>${r.rank}/${r.max_ranks}</span></li>`)
          .join("")}</ul></div>`,
    )
    .join("")}</div>`;
}

function drawMoment(into, m) {
  into.innerHTML = "";
  const head = el("div", "im-moment-head");
  head.innerHTML = `<h2 class="sc-h">Level ${m.level}</h2><span class="im-when">${esc(exactStamp(m.ms))}</span>`;
  into.append(
    head,
    section("Gear", gearTable(m.gear), "im-gear-sec"),
    section("Snapshot at the level", snapshotTiles(m.snapshot), "im-snap-sec"),
    section("Stats", statList(m.stats), "im-stats-sec"),
    section("Talents", talentTree(m.talents), "im-talents-sec"),
    section("Legacy", legacyRanks(m.legacy), "im-legacy-sec"),
  );
}

function scrubber(stops, onPick) {
  const first = stops.reduce((lo, s) => Math.min(lo, s.level), Infinity);
  const last = stops.reduce((hi, s) => Math.max(hi, s.level), 0);
  const box = el("div", "im-scrub");
  const input = el("input");
  input.type = "range";
  input.id = "im-level";
  input.min = String(first);
  input.max = String(last);
  input.step = "1";
  input.value = String(last);
  input.disabled = first === last;
  input.setAttribute("aria-label", "Level");
  const label = elText("output", "im-pick", `Level ${last}`);
  label.setAttribute("for", "im-level");
  const ticks = el("div", "im-ticks");
  const at = (l) => (last === first ? 0 : ((l - first) / (last - first)) * 100);
  const marks = new Set([...levelTicks(last, first).filter((l) => l % 10 === 0 || l === first), last]);
  for (const l of [...marks].sort((a, b) => a - b)) {
    const t = elText("span", "im-tick", String(l));
    t.style.left = `${at(l)}%`;
    ticks.append(t);
  }
  input.addEventListener("input", () => {
    label.textContent = `Level ${input.value}`;
    onPick(Number(input.value));
  });
  box.append(label, input, ticks);
  return { box, last };
}

async function timeline(body, ch) {
  const stops = await invoke("impact_levels", { ch });
  if (!body.isConnected) return;
  if (!stops.length) return empty(body, "No levels recorded yet.", "timeline");
  const moment = el("div", "im-moment");
  let asking = false;
  let wanted = null;
  const show = async (level) => {
    wanted = level;
    if (asking) return;
    asking = true;
    try {
      while (wanted !== null) {
        const at = wanted;
        wanted = null;
        const mine = ++requested;
        const m = await invoke("impact_moment", { ch, level: at });
        if (mine === requested && moment.isConnected && m) drawMoment(moment, m);
      }
    } finally {
      asking = false;
    }
  };
  const { box, last } = scrubber(stops, show);
  body.innerHTML = "";
  body.append(tabs("timeline"), box, moment);
  await show(last);
}

export async function render(body, sub) {
  const ch = await shownCharacter();
  const active = sub === "timeline" ? "timeline" : "upgrades";
  if (!ch) return empty(body, "Select a character.", active);
  return active === "timeline" ? timeline(body, ch) : upgrades(body, ch);
}
