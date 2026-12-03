// Overview: one character at a glance (docs/OVERVIEW.md, "The page").
// The model comes from the `overview` command, the same rows the export
// writes to ScarletData\Digest.lua for the game. Section order: header, this week,
// experience by level and gold, dungeons, played with and deaths, play time
// by day and by zone, play history.

import { invoke, esc, displayName, num, dur, niceTicks, moneyHtml, dayKey, dayRange, shortDay, weekdayDay, clockTime, dayTime, monthName, weekStart, stampHtml, SERIES, state, wireTips } from "../lib.js";
import { countMarked, play } from "../motion.js";
import { goalsSheet } from "./goals-section.js";
import { CLASS_COLOR } from "../tiers.js";
import { shareButton } from "../sharecard.js";
import { overviewSpec, levelSpec } from "../sharespecs.js";

export { CLASS_COLOR };
const CLASS_NAME = { DEATHKNIGHT: "Death Knight", DEMONHUNTER: "Demon Hunter" };
const RACE_NAME = { Scourge: "Undead" };

// XP sources in stacking order, bottom first.
const XP_PARTS = [
  ["xk", "Kills", SERIES[0]],
  ["xd", "Dungeon kills", SERIES[1]],
  ["xq", "Quests", SERIES[2]],
  ["xe", "Exploring", SERIES[3]],
  ["xo", "Other", SERIES[4]],
];

const HEAT_WEEKS = 20;
const GOLD_POINTS = 30;
const HISTORY_ROWS = 10;
const HISTORY_MAX = 200;
const MAX_PIPS = 40;

let xpMode = "xp";
let histMode = "sessions";
let histAll = false;
let xpPinned = null;
let current = null;
let life = null;
let goals = null;
let armory = null;
let groups = null;
let sessionMode = "auto";
let renders = 0;
let entering = false;

export const className = (c) => CLASS_NAME[c] || (c ? c[0] + c.slice(1).toLowerCase() : "");
export const raceName = (r) => RACE_NAME[r] || String(r || "").replace(/([a-z])([A-Z])/g, "$1 $2");
export const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const net = (s) => (s.g || 0) - (s.s || 0);

export const longDur = dur;

/** A play time to the minute: "33m", "2h 5m", "3d 2h". */
export function playTime(secs) {
  const m = Math.round(secs / 60);
  return m < 60 ? `${m}m` : dur(m * 60);
}

export const signed = (c) => (c ? `<span class="${c > 0 ? "pos" : "neg"}">${moneyHtml(c, true)}</span>` : `<span class="neg">${moneyHtml(0)}</span>`);

export const empty = (text) => `<div class="empty">${esc(text)}</div>`;

export function mod(cls, title, inner, head = "") {
  const h = head ? `<div class="mod-head"><h2>${esc(title)}</h2>${head}</div>` : `<h2>${esc(title)}</h2>`;
  return `<section class="mod ${cls}">${h}${inner}</section>`;
}

function segButtons(options, active, key) {
  return `<div class="seg" role="group">${options
    .map(([k, label]) => `<button type="button" data-${key}="${k}" aria-pressed="${k === active}">${esc(label)}</button>`)
    .join("")}</div>`;
}

function rank(rows) {
  const top = Math.max(...rows.map((r) => r.v), 1);
  return `<ol class="rank">${rows
    .map(
      (r) => `<li><span class="who"${r.color ? ` style="color:${r.color}"` : ""} title="${esc(r.who)}">${esc(r.who)}</span>
        <span class="val">${r.val}</span><div class="track"><i style="width:${r.v > 0 ? Math.max(1, (r.v / top) * 100) : 0}%"></i></div></li>`
    )
    .join("")}</ol>`;
}

// Header ------------------------------------------------------------------

const atLevelCap = (ov) => Boolean(ov.cap && ov.cap.level > 0 && ov.level >= ov.cap.level);

const identityOf = (ov) => [ov.level ? `Level ${ov.level}` : "", raceName(ov.race), className(ov.class)].filter(Boolean).join(" ");

export async function identityHtml(name) {
  const shown = name ? await invoke("overview", { ch: name }).catch(() => null) : null;
  return shown?.ov ? header(shown.ov, name) : "";
}

function guildBit(card) {
  if (!card?.guild) return "";
  if (card.rank == null) return card.guild;
  return card.rank === 0 ? `${card.guild}, Guild Master` : `${card.guild}, rank ${card.rank}`;
}

function header(ov, name, card = null) {
  const color = CLASS_COLOR[ov.class] || "#ff2d55";
  const identity = identityOf(ov);
  const bits = [identity, ov.faction, guildBit(card), ov.zone ? `in ${ov.zone}` : "", ov.played ? `${playTime(ov.played)} played` : ""].filter(Boolean);
  const first = ov.sessions.length ? ov.sessions[ov.sessions.length - 1].t : 0;
  const since = first
    ? `Recorded since ${shortDay(first * 1000)}${ov.firstLevel > 1 ? `, from level ${ov.firstLevel}` : ""}`
    : "";
  const holes = ov.gaps
    ? `${plural(ov.gaps, "stretch", "stretches")} of play not recorded${ov.gapSecs ? `, about ${playTime(ov.gapSecs)}` : ""}`
    : "";
  const notes = [since, holes].filter(Boolean).map((t) => `<p class="ch-note">${esc(t)}</p>`);
  const last = ov.through ? `<p class="ch-note">${stampHtml(ov.through * 1000, "Last session ")}</p>` : "";
  const who = `<div>
      <h1 class="ch-name">${esc(displayName(name))}</h1>
      <p class="ch-sub"><i class="dot"></i>${bits.map((b) => `<span>${esc(b)}</span>`).join("")}</p>
    </div>`;
  const lead = card?.avatar ? `<div class="ch-who"><img class="ch-avatar" alt="" src="${esc(card.avatar)}">${who}</div>` : who;
  return `<section class="ch-head" style="--cls:${color}">
    ${lead}
    <div>${notes.join("")}${last}</div>
  </section>`;
}

// This week -----------------------------------------------------------------

function week(ov) {
  const monday = weekStart();
  const sunday = new Date(monday);
  sunday.setDate(monday.getDate() + 6);
  const range = dayRange(monday.getTime(), sunday.getTime());
  const rows = ov.sessions.filter((s) => s.t * 1000 >= monday.getTime());
  const sum = rows.reduce(
    (a, s) => ({ p: a.p + (s.p || 0), r: a.r + (s.r || 0), q: a.q + (s.q || 0), gold: a.gold + net(s) }),
    { p: 0, r: 0, q: 0, gold: 0 }
  );
  const zones = new Set(rows.flatMap((s) => Object.keys(s.zn || {})));
  const cells = [
    [sum.p, "Played", playTime(sum.p)],
    [sum.r, "Dungeons", num(sum.r)],
    [sum.q, "Quests", num(sum.q)],
    [sum.gold, "Gold", signed(sum.gold)],
    [zones.size, "Zones", num(zones.size)],
  ].filter(([n]) => n);
  return `<section class="week" style="grid-template-columns:minmax(0,1.25fr) repeat(${Math.max(1, cells.length)},minmax(0,1fr))"><div><h2>This week</h2><p>${range}</p></div>${cells
    .map(([, l, v]) => `<dl><dt>${l}</dt><dd>${v}</dd></dl>`)
    .join("")}</section>`;
}

// Experience by level --------------------------------------------------------

function levelXp(l) {
  return XP_PARTS.reduce((a, [k]) => a + (l[k] || 0), 0);
}

function levelRows(ov) {
  return Object.entries(ov.levels)
    .map(([lv, l]) => [Number(lv), l])
    .sort((a, b) => a[0] - b[0])
    .filter(([, l]) => (xpMode === "xp" ? levelXp(l) : l.complete ? l.p : 0) > 0);
}

const axisXp = (v) => num(v);

export function axisTime(secs) {
  const h = secs / 3600;
  return h >= 1 ? `${Math.round(h * 10) / 10}h` : `${Math.round(secs / 60)}m`;
}

/** Round ticks, top first, for a duration axis: the unit is hours from an hour up, else minutes. */
export function timeTicks(maxSecs) {
  const unit = maxSecs >= 3600 ? 3600 : 60;
  return niceTicks(maxSecs / unit, 3).map((v) => v * unit);
}

function levelRead(level, l, last) {
  const head = `<b>Level ${level}${last ? " so far" : ""}</b>`;
  if (xpMode === "time") {
    const bits = [dur(l.p || 0)];
    if (l.at) bits.push(`reached ${shortDay(l.at * 1000)}`);
    if (l.zone) bits.push(`mostly in ${l.zone}`);
    bits.push(plural(l.k || 0, "kill", "kills"), plural(l.q || 0, "quest", "quests"), plural(l.dd || 0, "death", "deaths"));
    return `${head} · ${bits.map(esc).join(" · ")}`;
  }
  const total = levelXp(l) || 1;
  const parts = XP_PARTS.filter(([k]) => (l[k] || 0) / total >= 0.005).map(
    ([k, name]) => `${name.toLowerCase()} ${Math.round((l[k] / total) * 100)}%`
  );
  const part = l.whole ? "" : " · recorded part only";
  return `${head} · ${num(total)} XP · ${parts.join(" · ")}${part}`;
}

// Below the cap the chart sits beside Gold; with max level focus it is the Levelling section.
function levelsChart(ov, focus = false) {
  const head = segButtons([["xp", "XP sources"], ["time", "Time per level"]], xpMode, "xp");
  const levels = levelRows(ov);
  const cls = focus ? "w12 first last" : "w8 first";
  const title = focus ? "Levelling" : "Experience by level";
  if (!levels.length) {
    const text = xpMode === "xp" ? "No experience recorded." : "No full level recorded from start to finish.";
    return mod(cls, title, empty(text), head);
  }
  const total = (l) => (xpMode === "xp" ? levelXp(l) : l.p);
  const peak = Math.max(...levels.map(([, l]) => total(l)), 1);
  const ticks = xpMode === "xp" ? niceTicks(peak, 3) : timeTicks(peak);
  const max = ticks[ticks.length - 1] || peak;
  const bars = levels
    .map(([, l]) => {
      const segs =
        xpMode === "xp"
          ? XP_PARTS.filter(([k]) => l[k])
              .map(([k, , c]) => `<i style="height:${(l[k] / max) * 100}%;background:${c}"></i>`)
              .join("")
          : `<i class="c-time" style="height:${(l.p / max) * 100}%"></i>`;
      return `<div class="xp-bar">${segs}</div>`;
    })
    .join("");
  const many = levels.length > 12;
  const xTicks = levels
    .map(([lv], i) => `<span>${!many || lv === 1 || lv % 10 === 0 || (i === 0 && levels.length < 4) ? lv : ""}</span>`)
    .join("");
  const yAxis = [...ticks].reverse().map((v) => `<span>${xpMode === "xp" ? axisXp(v) : v === 0 ? "0" : axisTime(v)}</span>`).join("");
  const solo = levels.length === 1 ? " solo" : "";
  const lines = ticks.filter((v) => v > 0).map((v) => `linear-gradient(var(--line), var(--line)) 0 ${((1 - v / max) * 100).toFixed(2)}% / 100% 1px no-repeat`).join(",");
  const key =
    xpMode === "xp"
      ? `<ul class="key">${XP_PARTS.map(([, name, c]) => `<li><i style="background:${c}"></i>${name}</li>`).join("")}</ul>`
      : "";
  return mod(
    cls,
    title,
    `<div class="xp">
      <div class="xp-plot">
        <div class="xp-y">${yAxis}</div>
        <div class="xp-bars${solo}" id="xp-bars" tabindex="0"${lines ? ` style="background:${lines}"` : ""}>${bars}</div>
        <div class="xp-x${solo}">${xTicks}</div>
      </div>
      ${key}
      <p class="readout" id="xp-out"></p>
    </div>`,
    head
  );
}

function wireLevels(body, ov) {
  const bars = body.querySelector("#xp-bars");
  if (!bars) return;
  const levels = levelRows(ov);
  const out = body.querySelector("#xp-out");
  const lastIdx = levels.length - 1;
  let pinned = xpPinned === null || xpPinned > lastIdx ? lastIdx : xpPinned;
  const read = (i, live) => {
    const [lv, l] = levels[i];
    [...bars.children].forEach((b, k) => b.classList.toggle("on", k === i));
    bars.classList.toggle("has-on", !!live);
    out.innerHTML = levelRead(lv, l, lv === ov.level);
  };
  const at = (e) => {
    const r = bars.getBoundingClientRect();
    return Math.max(0, Math.min(lastIdx, Math.floor(((e.clientX - r.left) / r.width) * levels.length)));
  };
  bars.addEventListener("pointermove", (e) => read(at(e), true));
  bars.addEventListener("pointerleave", () => read(pinned));
  bars.addEventListener("click", (e) => {
    pinned = xpPinned = at(e);
    read(pinned, true);
  });
  bars.addEventListener("blur", () => read(pinned));
  bars.addEventListener("keydown", (e) => {
    const step = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
    if (!step) return;
    e.preventDefault();
    pinned = xpPinned = Math.max(0, Math.min(lastIdx, pinned + step));
    read(pinned, true);
  });
  read(pinned);
}

// Gold -------------------------------------------------------------------------

function goldMod(ov, cls = "last", focus = false) {
  if (ov.money === undefined) return mod(cls, "Gold", empty("No balance recorded"));
  const recent = ov.sessions.slice(0, 7);
  const change = recent.reduce((a, s) => a + net(s), 0);
  let sub = recent.length ? `<p class="sub">${signed(change)} over the last ${plural(recent.length, "session", "sessions")}</p>` : "";
  if (focus) {
    const a = capShare(ov);
    sub =
      `<p class="sub">${moneyHtml(a.g)} earned and ${moneyHtml(a.s)} spent at max level</p>` +
      `<p class="sub">${signed(a.perHour)} an hour</p>` +
      sub;
  }
  const pts = goldPoints(ov);
  let plot = "";
  if (pts.length > 1) {
    plot = `<div class="gold-plot">
        <svg id="g-svg" viewBox="0 0 300 100" preserveAspectRatio="none"></svg>
        <div class="gold-axis"><span>${shortDay(pts[0].t * 1000)}</span><span>${shortDay(pts[pts.length - 1].t * 1000)}</span></div>
      </div>
      <p class="readout" id="g-out"></p>`;
  }
  return mod(cls, "Gold", `<p class="big">${moneyHtml(ov.money)}</p>${sub}${plot}`);
}

function goldPoints(ov) {
  const own = ov.gold.slice(-GOLD_POINTS);
  const before = ((ov.imported && ov.imported.gold) || []).filter((p) => !own.length || p.t < own[0].t).slice(-GOLD_POINTS);
  const source = ov.imported ? ov.imported.sources.join(" and ") : "";
  return [...before.map((p) => ({ ...p, from: source })), ...own];
}

function wireGold(body, ov) {
  const svg = body.querySelector("#g-svg");
  if (!svg) return;
  const out = body.querySelector("#g-out");
  const pts = goldPoints(ov);
  const lead = pts.filter((p) => p.from).length;
  const lo = Math.min(...pts.map((p) => p.m));
  const hi = Math.max(...pts.map((p) => p.m));
  const gx = (i) => (i / (pts.length - 1)) * 300;
  const gy = (m) => 94 - ((m - lo) / (hi - lo || 1)) * 86;
  const trace = (from, to) => pts.slice(from, to).map((p, k) => `${k ? "L" : "M"}${gx(from + k).toFixed(1)} ${gy(p.m).toFixed(1)}`).join("");
  const start = Math.max(lead - 1, 0);
  const line = trace(start, pts.length);
  const earlier = lead > 1 ? trace(0, lead) : "";
  svg.innerHTML = `<path d="${line}L300 100L${gx(start).toFixed(1)} 100Z" fill="rgba(217,178,95,0.1)"/>
    ${earlier ? `<path d="${earlier}" fill="none" stroke="#d9b25f" stroke-width="2" stroke-dasharray="5 4" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>` : ""}
    <path d="${line}" fill="none" stroke="#d9b25f" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke"/>
    <line id="g-x" y1="0" y2="100" stroke="rgba(240,241,243,0.5)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/>`;
  const rest = () => {
    out.innerHTML = `Between ${moneyHtml(lo)} and ${moneyHtml(hi)} over the last ${plural(pts.length - lead, "session", "sessions")}${lead ? ` and ${plural(lead, "earlier day", "earlier days")} from ${esc(pts[0].from)}` : ""}`;
    svg.querySelector("#g-x").setAttribute("visibility", "hidden");
  };
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((e.clientX - r.left) / r.width) * (pts.length - 1))));
    const cross = svg.querySelector("#g-x");
    cross.setAttribute("x1", gx(i));
    cross.setAttribute("x2", gx(i));
    cross.setAttribute("visibility", "visible");
    out.innerHTML = pts[i].from
      ? `<b>${weekdayDay(pts[i].t * 1000)}</b> · ${moneyHtml(pts[i].m)} · ${esc(pts[i].from)}`
      : `<b>${dayTime(pts[i].t * 1000)}</b> · ${moneyHtml(pts[i].m)}`;
  });
  svg.addEventListener("pointerleave", rest);
  rest();
}

// Max level ---------------------------------------------------------------------------
// With an hour at the cap the page leads with what the character does there (docs/OVERVIEW.md,
// "Max level"). The cap level's share of `levels` holds time, gold, runs, kills, deaths and
// quests; `ov.cap` holds the rest.

function capShare(ov) {
  const l = (ov.cap && ov.levels[ov.cap.level]) || {};
  const p = Math.max(l.p || 0, (ov.cap && ov.cap.p) || 0);
  const hours = Math.max(p / 3600, 1);
  const g = l.g || 0;
  const s = l.s || 0;
  return { g, s, r: l.r || 0, k: l.k || 0, dd: l.dd || 0, q: l.q || 0, p, perHour: Math.round((g - s) / hours), hours };
}

function capStrip(ov) {
  const c = ov.cap;
  const a = capShare(ov);
  const first = ov.sessions.length ? ov.sessions[ov.sessions.length - 1].t : 0;
  const since = c.reached ? `since ${shortDay(c.reached * 1000)}` : `since first seen ${first ? shortDay(first * 1000) : ""}`.trim();
  const cells = [
    ["Time at max level", playTime(a.p)],
    ["Gold an hour", signed(a.perHour)],
    ["Dungeons and raids", num(a.r)],
    ["Deaths", num(a.dd)],
    ["Item level", c.ilvl ? num(c.ilvl) : "–"],
    ["Items looted", num(c.loot)],
  ];
  return `<section class="week cap-strip"><div><h2>At max level</h2><p>${esc(since)}</p></div>${cells
    .map(([l, v]) => `<dl><dt>${l}</dt><dd>${v}</dd></dl>`)
    .join("")}</section>`;
}

function capRunsMod(ov) {
  const c = ov.cap;
  const a = capShare(ov);
  if (!c.runs.length) return mod("", "Dungeons and raids", empty("No dungeon or raid runs at max level"));
  const rows = c.runs.map((r) => ({
    who: r.name,
    v: r.n,
    val: `${plural(r.n, "run", "runs")} · ${dur(r.p)} · ${plural(r.b, "boss", "bosses")}`,
  }));
  return mod("", "Dungeons and raids", `${rank(rows)}<p class="total">${plural(a.r, "run", "runs")} and ${plural(c.bosses, "boss kill", "boss kills")} at max level.</p>`);
}

function capDeathsMod(ov) {
  const c = ov.cap;
  const a = capShare(ov);
  if (!a.dd) return mod("last", "Deaths", empty("No deaths at max level"));
  const rows = c.dz.slice(0, 4).map((z) => ({ who: z.name, v: z.n, val: num(z.n) }));
  const k = c.killers[0];
  const killer = k ? ` Killed most by <span class="who">${esc(k.name)}</span>, ${plural(k.n, "time", "times")}.` : "";
  return mod("last", "Deaths", `${rows.length ? rank(rows) : ""}<p class="total">${plural(a.dd, "death", "deaths")}, ${(a.dd / a.hours).toFixed(1)} an hour.${killer}</p>`);
}

function capRepMod(ov) {
  const c = ov.cap;
  const rows = c.rep.slice(0, 5).map((r) => ({ who: r.name, v: r.n, val: `+${num(r.n)}` }));
  const skills = `<p class="total">${plural(c.skillups, "skill-up", "skill-ups")} at max level.</p>`;
  if (!rows.length) return mod("first", "Reputation and professions", empty("No reputation gained at max level") + skills);
  return mod("first", "Reputation and professions", rank(rows) + skills);
}

function capLegacyMod(ov) {
  const c = ov.cap;
  const rows = [
    ["Legacy Challenges", c.ltotal ? `${num(c.ldone)} of ${num(c.ltotal)}` : num(c.ldone)],
    ["Legacy points", num(c.lpoints)],
    ["Honorable kills", num(c.hks)],
    ["Honor", num(c.honor)],
  ];
  return mod("", "Legacy and PvP", `<div class="cap-list">${rows.map(([l, v]) => `<p><span>${l}</span><b>${v}</b></p>`).join("")}</div>`);
}

// Dungeons, people, deaths --------------------------------------------------------

function runsMod(ov, cls) {
  if (!ov.runs.length) return "";
  const rows = ov.runs.slice(0, 5).map((r) => ({ who: r.name, v: r.n, val: plural(r.n, "run", "runs") }));
  return mod(cls, "Dungeons and raids", `${rank(rows)}<p class="total">${plural(ov.runsTotal, "run", "runs")} in total.</p>`);
}

function matesMod(ov, cls = "") {
  if (!ov.mates.length) return "";
  const rows = ov.mates.slice(0, 4).map((m) => ({
    who: displayName(m.name),
    v: m.p,
    val: `${dur(m.p)} · ${plural(m.n, "session", "sessions")}`,
    color: CLASS_COLOR[m.class] || "",
  }));
  return mod(cls, "Played with", rank(rows));
}

function deathsMod(ov, cls) {
  if (!ov.deathZones.length) return "";
  const rows = ov.deathZones.slice(0, 4).map((z) => ({ who: z.name, v: z.n, val: num(z.n) }));
  const all = ov.deathZones.reduce((a, z) => a + z.n, 0);
  const k = ov.killers[0];
  const killer = k ? ` Killed most by <span class="who">${esc(k.name)}</span>, ${plural(k.n, "time", "times")}.` : "";
  return mod(cls, "Deaths", `${rank(rows)}<p class="total">${plural(all, "death", "deaths")}.${killer}</p>`);
}

function trio(ov) {
  const have = [[runsMod, ov.runs.length], [matesMod, ov.mates.length], [deathsMod, ov.deathZones.length]].filter(([, n]) => n).map(([f]) => f);
  const span = ["w12", "w6", ""][have.length - 1] ?? "";
  return have.map((f, i) => f(ov, `${span} ${i === 0 ? "first" : ""} ${i === have.length - 1 ? "last" : ""}`.replace(/\s+/g, " ").trim())).join("");
}

// Play time by day and by zone -----------------------------------------------------

function heatDays(ov) {
  const byDay = new Map();
  for (const s of ov.sessions) {
    const key = dayKey(s.t * 1000);
    const d = byDay.get(key) || { p: 0, n: 0 };
    d.p += s.p || 0;
    d.n += 1;
    byDay.set(key, d);
  }
  const start = weekStart();
  start.setDate(start.getDate() - (HEAT_WEEKS - 1) * 7);
  const today = Date.now();
  const days = [];
  for (let i = 0; i < HEAT_WEEKS * 7; i++) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const hit = byDay.get(dayKey(d.getTime())) || { p: 0, n: 0 };
    days.push({ t: d.getTime(), p: hit.p, n: hit.n, future: d.getTime() > today });
  }
  return days;
}

const heatLevel = (p) => (p <= 0 ? 0 : p < 3600 ? 1 : p < 7200 ? 2 : p < 14400 ? 3 : 4);

function heatMod(ov) {
  if (!ov.sessions.length) return mod("w5 first", "Play time by day", empty("No sessions recorded"));
  const days = heatDays(ov);
  let months = "<span></span>";
  let was = -1;
  for (let w = 0; w < HEAT_WEEKS; w++) {
    const m = monthName(days[w * 7].t);
    months += `<span>${m === was ? "" : m}</span>`;
    was = m;
  }
  const names = ["Mon", "", "Wed", "", "Fri", "", ""].map((d) => `<span>${d}</span>`).join("");
  const cells = days
    .map((d, i) => `<i data-i="${i}" data-l="${heatLevel(d.p)}"${d.future ? ' class="off"' : ""}></i>`)
    .join("");
  const key = `<p class="heat-key"><span>0</span><i style="background:rgba(255,255,255,.055)"></i><i style="background:#4b1626"></i><i style="background:#861a34"></i><i style="background:#cf1f45"></i><i style="background:#ff5d7e"></i><span>over 4h</span></p>`;
  return mod(
    "w5 first",
    "Play time by day",
    `<div class="heat" id="heat"><div class="heat-months">${months}</div><div class="heat-cells">${names}${cells}</div></div>${key}<p class="readout" id="heat-out"></p>`
  );
}

function wireHeat(body, ov) {
  const heat = body.querySelector("#heat");
  if (!heat) return;
  const days = heatDays(ov);
  const out = body.querySelector("#heat-out");
  const say = (d) => {
    out.innerHTML = d.p
      ? `<b>${weekdayDay(d.t)}</b> · ${playTime(d.p)} in ${plural(d.n, "session", "sessions")}`
      : `<b>${weekdayDay(d.t)}</b> · not played`;
  };
  const pick = (e) => {
    const c = e.target.closest("i[data-i]");
    if (!c || c.classList.contains("off")) return;
    heat.querySelectorAll("i.on").forEach((n) => n.classList.remove("on"));
    c.classList.add("on");
    say(days[+c.dataset.i]);
  };
  heat.addEventListener("pointerover", pick);
  heat.addEventListener("click", pick);
  const played = days.filter((d) => d.p);
  if (played.length) say(played[played.length - 1]);
}

function zonesMod(ov) {
  const zones = [...ov.zones].filter((z) => z.p > 0).sort((a, b) => b.p - a.p);
  if (!zones.length) return mod("w7 last", "Time by zone", empty("No zones recorded"));
  const rows = zones.slice(0, 6).map((z) => ({ who: z.name, v: z.p, val: `${longDur(z.p)} · ${plural(z.k || 0, "kill", "kills")}` }));
  const more = zones.length > 6 ? `<p class="total">Top 6 of ${num(zones.length)} zones.</p>` : "";
  return mod("w7 last", "Time by zone", rank(rows) + more);
}

// Play history ----------------------------------------------------------------------

function levelSpan(lo, hi) {
  if (!lo && !hi) return "";
  return lo === hi || !lo ? String(hi) : `${lo} → ${hi}`;
}

function levelChip(lo, hi) {
  if (!lo && !hi) return `<span class="ph-lv"></span>`;
  if (lo && hi && lo !== hi) return `<span class="ph-lv"><em class="ph-chip" data-tip="Level ${lo} to level ${hi}">${lo} → ${hi}</em></span>`;
  return `<span class="ph-lv"><em class="ph-at">Level ${hi || lo}</em></span>`;
}

function rowFigures(rows) {
  const zones = new Set(rows.flatMap((s) => Object.keys(s.zn || {})));
  const lows = rows.map((s) => s.l0 || 0).filter(Boolean);
  return {
    p: rows.reduce((a, s) => a + (s.p || 0), 0),
    lo: lows.length ? Math.min(...lows) : 0,
    hi: Math.max(0, ...rows.map((s) => s.l1 || 0)),
    q: rows.reduce((a, s) => a + (s.q || 0), 0),
    gold: rows.reduce((a, s) => a + net(s), 0),
    zones: zones.size || Math.max(0, ...rows.map((s) => s.z || 0)),
  };
}

const secs = (ms) => Math.floor(ms / 1000);

function holdsStart(s, g) {
  return s.t >= secs(g.from) && s.t * 1000 <= g.to;
}

function overlapsGroup(s, g) {
  return s.t * 1000 < g.to && (s.t + (s.p || 0)) * 1000 > g.from;
}

function sessionsByGroup(ov, list) {
  const bins = list.map(() => []);
  const oldestFirst = list.map((_, i) => i).reverse();
  for (const s of ov.sessions) {
    const at = oldestFirst.find((i) => holdsStart(s, list[i])) ?? oldestFirst.find((i) => overlapsGroup(s, list[i]));
    if (at !== undefined) bins[at].push(s);
  }
  return bins;
}

function sessionGroups(ov) {
  if (!groups || !groups.length) {
    return ov.sessions.map((s) => ({ from: s.t * 1000, to: (s.t + (s.p || 0)) * 1000, live: false, linked: false, ...rowFigures([s]) }));
  }
  const bins = sessionsByGroup(ov, groups);
  return groups.map((g, i) => {
    const f = rowFigures(bins[i]);
    return { from: g.from, to: g.to, live: g.live, linked: true, ...f, p: sessionMode === "manual" || !f.p ? g.played : f.p };
  });
}

const figure = (n, one, many) => (n ? `<span class="ph-fig"><b>${num(n)}</b> ${n === 1 ? one : many}</span>` : `<span class="ph-fig zero">–</span>`);

const figures = (q, gold, zones) =>
  `${figure(q, "quest", "quests")}${gold ? `<span class="ph-fig">${signed(gold)}</span>` : `<span class="ph-fig zero">–</span>`}${figure(zones, "zone", "zones")}`;

const playedBar = (p, most) => `<span class="ph-played"><b>${playTime(p)}</b><i style="--w:${p ? Math.max(1.5, (p / most) * 100) : 0}%"></i></span>`;

function sessionRows(ov) {
  const all = sessionGroups(ov);
  const most = Math.max(...all.map((g) => g.p), 1);
  return {
    name: "sessions",
    rows: all.map((g) => {
      const when = g.live ? "In progress" : `${weekdayDay(g.from)} <small>${clockTime(g.from)}</small>`;
      const cells = `<span class="ph-when">${when}</span>${playedBar(g.p, most)}${levelChip(g.lo, g.hi)}${figures(g.q, g.gold, g.zones)}`;
      return g.linked ? `<a class="ph-row" href="#sessions/${g.from}-${g.to}">${cells}</a>` : `<div class="ph-row">${cells}</div>`;
    }),
  };
}

function dayRows(ov) {
  const days = new Map();
  for (const s of ov.sessions) {
    const key = dayKey(s.t * 1000);
    const d = days.get(key) || { t: s.t * 1000, rows: [] };
    d.rows.push(s);
    days.set(key, d);
  }
  const all = [...days.values()].map((d) => ({ t: d.t, ...rowFigures(d.rows) }));
  const most = Math.max(...all.map((d) => d.p), 1);
  return {
    name: "days",
    rows: all.map((d) => `<div class="ph-row"><span class="ph-when">${weekdayDay(d.t)}</span>${playedBar(d.p, most)}${levelChip(d.lo, d.hi)}${figures(d.q, d.gold, d.zones)}</div>`),
  };
}

function levelRowsHtml(ov) {
  const all = Object.entries(ov.levels)
    .map(([lv, l]) => [Number(lv), l])
    .sort((a, b) => b[0] - a[0]);
  const most = Math.max(...all.map(([, l]) => (l.complete ? l.p || 0 : 0)), 1);
  return {
    name: "levels",
    rows: all.map(([lv, l]) => {
      const bar = l.complete
        ? playedBar(l.p || 0, most)
        : `<span class="ph-played part" data-tip="Not recorded for the whole level"><b>–</b><i style="--w:0%"></i></span>`;
      const bits = [`${num(levelXp(l))} XP`, plural(l.k || 0, "kill", "kills"), plural(l.q || 0, "quest", "quests"), plural(l.dd || 0, "death", "deaths")];
      const where = [l.zone, l.at ? `reached ${shortDay(l.at * 1000)}` : "before recording"].filter(Boolean);
      return `<div class="ph-row ph-level"${l.at ? ` data-level="${lv}"` : ""}><span class="ph-when">Level ${lv}</span>${bar}<span class="ph-bits">${esc(bits.join(" · "))}</span><span class="ph-where">${esc(where.join(" · "))}</span></div>`;
    }),
  };
}

function historyMod(ov) {
  const head = segButtons([["sessions", "Sessions"], ["days", "Days"], ["levels", "Levels"]], histMode, "hist");
  if (!ov.sessions.length && histMode !== "levels") return mod("w12 first last", "Play history", empty("No sessions recorded"), head);
  const { rows, name } = histMode === "levels" ? levelRowsHtml(ov) : histMode === "days" ? dayRows(ov) : sessionRows(ov);
  if (!rows.length) return mod("w12 first last", "Play history", empty("No levels recorded"), head);
  const cap = histAll ? HISTORY_MAX : HISTORY_ROWS;
  let more = "";
  if (rows.length > HISTORY_ROWS) {
    more = `<button class="linkbtn" id="hist-more" type="button">${histAll ? `Show the latest ${HISTORY_ROWS}` : `Show ${rows.length > HISTORY_MAX ? `the latest ${HISTORY_MAX} of ${num(rows.length)}` : `all ${num(rows.length)}`} ${name}`}</button>`;
  }
  return mod("w12 first last", "Play history", `<div class="ph-list ph-${name}">${rows.slice(0, cap).join("")}</div>${more}`, head);
}


const IMPORT_DAYS = 14;
const IMPORT_ITEMS = 10;

function importedMod(ov) {
  const im = ov.imported;
  if (!im || (!im.sales && !im.buys && !im.gold.length)) return "";
  const source = im.sources.join(" and ");
  const seen = im.dropped.sales + im.dropped.buys;
  const lines = [
    im.sales || im.buys
      ? `<p class="sub">${plural(im.sales, "sale", "sales")} for ${moneyHtml(im.sales_copper)} and ${plural(im.buys, "purchase", "purchases")} for ${moneyHtml(im.buys_copper)}, ${dayRange(im.first, im.last)}.</p>`
      : "",
    `<p class="sub">${esc(source)} kept these and Scarlet did not.${seen ? ` ${num(seen)} more matched what Scarlet recorded and are not counted twice.` : ""} Other views and totals leave them out.</p>`,
  ].join("");
  const days = im.days.slice(0, IMPORT_DAYS);
  const peak = Math.max(...days.flatMap((d) => [d.sold_copper, d.bought_copper]), 1);
  const side = (n, copper, cls, verb) =>
    !n && !copper
      ? `<span class="im-side none"></span>`
      : `<span class="im-side ${cls}"><span class="im-t"><b>${moneyHtml(copper)}</b> ${verb} ${plural(n, "item", "items")}</span><i style="--w:${copper ? Math.max(1.5, (copper / peak) * 100) : 0}%"></i></span>`;
  const dayRows = days.length
    ? `<h3>Sales and purchases by day</h3><ul class="sc-key im-key"><li><i style="background:var(--alt-4)"></i>Received</li><li><i style="background:var(--alt-1)"></i>Paid</li></ul>
      <div class="im-list">${days
        .map((d) => `<div class="im-day"><span class="im-when">${weekdayDay(d.d * 1000)}</span>${side(d.sold, d.sold_copper, "got", "for")}${side(d.bought, d.bought_copper, "paid", "for")}</div>`)
        .join("")}</div>`
    : "";
  const sold = im.items.filter((i) => i.sold > 0).sort((a, b) => b.sold_copper - a.sold_copper).slice(0, IMPORT_ITEMS);
  const top = Math.max(...sold.map((i) => i.sold_copper), 1);
  const itemRows = sold.length
    ? `<h3>Sale prices by item</h3><div class="im-list">${sold
        .map(
          (i) => `<div class="im-item"><span class="im-name">${esc(i.name || `Item ${i.id}`)}</span>
            <span class="im-side got"><span class="im-t"><b>${moneyHtml(i.sold_copper)}</b> received</span><i style="--w:${Math.max(1.5, (i.sold_copper / top) * 100)}%"></i></span>
            <span class="im-n"><b>${num(i.sold)}</b> sold</span><span class="im-each">${i.low === i.high ? moneyHtml(i.low) : `${moneyHtml(i.low)} to ${moneyHtml(i.high)}`} each</span></div>`
        )
        .join("")}</div>`
    : "";
  if (!dayRows && !itemRows) return "";
  return mod("w12 first last", `Imported from ${source}`, lines + dayRows + itemRows);
}

function lockRow(l) {
  const known = l.done != null && l.total != null && l.total > 0;
  const bar =
    known && l.total <= MAX_PIPS
      ? `<span class="lk-pips" data-tip="${l.done} of ${l.total} bosses defeated">${Array.from({ length: l.total }, (_, i) => `<i${i < l.done ? ' class="on"' : ""}></i>`).join("")}</span>`
      : "";
  const pips = known ? `${bar}<b>${l.done}/${l.total}</b>` : `<span class="dim">–</span>`;
  const difficulty = l.kind === "world boss" ? "World boss" : l.difficulty || "–";
  return `<div class="lk-row"><span class="lk-name">${esc(l.name)}${l.extended ? ' <em class="ph-at">extended</em>' : ""}</span><span class="lk-diff">${esc(difficulty)}</span>
    <span class="lk-boss">${pips}</span><span class="lk-reset">${stampHtml(l.reset_at * 1000, ["Reset ", "Resets "], { tip: true })}</span></div>`;
}

function lifeSplit(row) {
  const parts = [];
  if (row.scarlet > 0 && row.total > 0) parts.push(`${num(row.scarlet)} recorded by Scarlet`);
  if (row.before_scarlet > 0) parts.push(`${num(row.before_scarlet)} before Scarlet`);
  if (row.uncounted > 0) parts.push(`${num(row.uncounted)} not recorded by Scarlet`);
  return parts.join(" · ");
}

function lifeTile(label, total, sub) {
  return `<div class="sc-tile"><span class="sc-label">${label}</span><span class="sc-num sc-num-xl" data-to="${total}" data-as="num">${num(total)}</span><span class="sc-sub">${sub}</span></div>`;
}

function milestoneWhen(m) {
  const at = Date.parse(m.at);
  if (Number.isNaN(at)) return "";
  const from = m.from ? Date.parse(m.from) : NaN;
  return Number.isNaN(from) ? shortDay(at) : `between ${shortDay(from)} and ${shortDay(at)}`;
}

function milestoneRow(m) {
  return `<div class="ms-row"><span class="ms-at">${esc(milestoneWhen(m))}</span><span class="ms-label">${esc(m.label)}</span></div>`;
}

function lifetimeMod(life, history = null) {
  const rows = Object.fromEntries((history?.lifetime ?? []).map((r) => [r.key, r]));
  const milestones = history?.milestones ?? [];
  const counts = [
    rows.kills && ["Kills", rows.kills.total, esc(lifeSplit(rows.kills))],
    rows.quests ? ["Quests completed", rows.quests.total, esc(lifeSplit(rows.quests))] : life?.quests?.total && ["Quests completed", life.quests.total, stampHtml(life.quests.at * 1000, "Last read ")],
    rows.deaths && ["Deaths", rows.deaths.total, esc(lifeSplit(rows.deaths))],
    life?.titles?.total && ["Titles known", life.titles.total, stampHtml(life.titles.at * 1000, "Last read ")],
    life?.explored?.total && ["Zone maps explored", life.explored.total, stampHtml(life.explored.at * 1000, "Last read ")],
  ].filter(Boolean);
  const locks = life?.locks ?? [];
  if (!counts.length && !locks.length && !milestones.length) return "";
  const countTiles = counts.length
    ? `<div class="sc-grid" style="grid-template-columns:repeat(${counts.length},minmax(0,1fr))">${counts.map(([label, total, sub]) => lifeTile(label, total, sub)).join("")}</div>`
    : "";
  const mileRows = milestones.length ? `<h3>Milestones</h3><div class="ms-list">${milestones.map(milestoneRow).join("")}</div>` : "";
  const lockRows = locks.length ? `<h3>Instance locks</h3><div class="lk-list">${locks.map(lockRow).join("")}</div>` : "";
  return mod("w12 first last", "Whole life", countTiles + mileRows + lockRows);
}

// Page --------------------------------------------------------------------------------

function selectShownCharacter() {
  if (state.ch || !current) return;
  const select = document.querySelector("#char");
  if (select) select.value = current.name;
  state.ch = current.name;
}

function draw(body, refocus = null) {
  const top = body.scrollTop;
  body.innerHTML = "";
  if (!current) {
    body.innerHTML = `<section class="panel"><h3>Overview</h3>${empty("No characters recorded yet")}</section>`;
    return;
  }
  const { name, ov, eta, focus } = current;
  // An hour at the cap: max level data first, the levelling content in its own section below.
  const sawLevelling = !(ov.firstLevel && ov.cap && ov.firstLevel >= ov.cap.level);
  const layout = focus
    ? `${header(ov, name, armory)}${capStrip(ov)}
    <div class="sheet">${lifetimeMod(life, armory?.history)}${goldMod(ov, "first", true)}${capRunsMod(ov)}${capDeathsMod(ov)}${capRepMod(ov)}${capLegacyMod(ov)}${matesMod(ov, "last")}${heatMod(ov)}${zonesMod(ov)}${sawLevelling ? levelsChart(ov, true) : ""}${historyMod(ov)}${importedMod(ov)}</div>`
    : `${header(ov, name, armory)}${week(ov)}
    <div class="sheet">${lifetimeMod(life, armory?.history)}${levelsChart(ov)}${goldMod(ov)}${trio(ov)}${heatMod(ov)}${zonesMod(ov)}${historyMod(ov)}${importedMod(ov)}</div>`;
  body.insertAdjacentHTML("beforeend", layout);
  body.querySelector(".ch-head > div:last-child")?.append(shareButton(() => overviewSpec(name, ov, identityOf(ov), playTime(ov.played))));
  body.querySelectorAll(".ph-level[data-level]").forEach((row) => {
    const lv = Number(row.dataset.level);
    row.append(shareButton(() => levelSpec(name, ov, lv, ov.levels[lv], playTime(ov.levels[lv].p || 0))));
  });
  if (goals) body.querySelector(".ch-head").after(goalsSheet(goals, ov, eta, { atCap: atLevelCap(ov), onOpen: selectShownCharacter }));
  afterDraw?.(body, name);
  countMarked(body, { num, money: moneyHtml });
  wireLevels(body, ov);
  wireGold(body, ov);
  wireHeat(body, ov);

  body.querySelectorAll("[data-xp]").forEach((n) => {
    n.onclick = () => {
      xpMode = n.dataset.xp;
      xpPinned = null;
      draw(body, `[data-xp="${xpMode}"]`);
    };
  });
  body.querySelectorAll("a.ph-row").forEach((link) => {
    link.onclick = selectShownCharacter;
  });
  body.querySelectorAll("[data-hist]").forEach((n) => {
    n.onclick = () => {
      histMode = n.dataset.hist;
      histAll = false;
      draw(body, `[data-hist="${histMode}"]`);
    };
  });
  const more = body.querySelector("#hist-more");
  if (more) {
    more.onclick = () => {
      histAll = !histAll;
      draw(body, "#hist-more");
    };
  }
  body.scrollTop = top;
  if (refocus) body.querySelector(refocus)?.focus({ preventScroll: true });
  if (entering) {
    entering = false;
    play(body);
  }
}

export const shownName = () => current?.name ?? null;
export const hasJourney = () => current?.journey === true;

async function load(ch) {
  const first = ch ? null : await invoke("overview", { ch });
  const name = ch ?? first?.name ?? null;
  const [overview, lifetime, listed, reached, card] = await Promise.all([
    first ?? invoke("overview", { ch }),
    name ? invoke("lifetime", { ch: name }) : null,
    name ? invoke("session_list", { ch: name }).catch(() => null) : null,
    name ? invoke("goals", { ch: name }).catch(() => null) : null,
    name ? invoke("armory_card", { ch: name }).catch(() => null) : null,
  ]);
  return { overview, lifetime, listed, reached, card };
}

let afterDraw = null;

/** `after(body, name)` runs each time the page is drawn, so a section placed by the caller outlives a redraw. */
export async function render(body, ch = state.ch, after = null) {
  afterDraw = after;
  wireTips();
  const mine = ++renders;
  const { overview, lifetime, listed, reached, card } = await load(ch);
  if (mine !== renders) return;
  current = overview;
  life = lifetime;
  goals = reached;
  armory = card;
  groups = listed?.sessions ?? null;
  sessionMode = listed?.prefs.mode ?? "auto";
  xpPinned = null;
  entering = true;
  draw(body);
}
