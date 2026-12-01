// Leveling race: level, gold and experience source of 2 to 6 characters against the time each has played.

import { invoke, el, esc, num, dur, money, niceTicks, displayName, dayTime, PALETTE, SERIES } from "../lib.js";
import { CLASS_COLOR } from "../tiers.js";
import { panel } from "./chartkit.js";
import { play } from "../motion.js";

const MIN_PICK = 2;
const MAX_PICK = 6;
const DEFAULT_PICK = 4;
const DASHES = ["", "7 4", "2 4"];
const SOURCES = [
  ["k", "Kills", SERIES[0]],
  ["q", "Quests", SERIES[1]],
  ["e", "Exploration", SERIES[3]],
  ["o", "Other", SERIES[4]],
];
const WIDTH = 1000;
const PAD = 8;

const model = { chars: [], picked: [], lines: [] };

const colorOf = (cls, i) => CLASS_COLOR[cls] ?? PALETTE[i % PALETTE.length];

function looks(lines) {
  const seen = new Map();
  return lines.map((l, i) => {
    const color = colorOf(l.class_file, i);
    const n = seen.get(color) ?? 0;
    seen.set(color, n + 1);
    return { color, dash: DASHES[n % DASHES.length] };
  });
}

function levelPoints(l) {
  const pts = [];
  if (l.start) pts.push([l.start[0], l.start[1]]);
  for (const [at, level] of l.dings) {
    if (pts.length) pts.push([at, pts[pts.length - 1][1]]);
    pts.push([at, level]);
  }
  if (l.end && pts.length) pts.push([l.end[0], pts[pts.length - 1][1]]);
  return pts;
}

const lastAt = (pts, t) => {
  let found = null;
  for (const p of pts) if (p[0] <= t) found = p;
  return found;
};

function span(rows) {
  let lo = Infinity;
  let hi = -Infinity;
  for (const r of rows) for (const [x] of r.pts) [lo, hi] = [Math.min(lo, x), Math.max(hi, x)];
  return Number.isFinite(lo) ? [lo, hi > lo ? hi : lo + 60] : [0, 60];
}

function xAxis(lo, hi) {
  const hours = hi - lo >= 7200;
  const unit = hours ? 3600 : 60;
  const ticks = niceTicks(hi / unit, 4, Math.floor(lo / unit));
  return { ticks: ticks.map((t) => t * unit), label: (t) => `${Math.round((t / unit) * 10) / 10}${hours ? "h" : "m"}` };
}

function chart(rows, { h, y }) {
  const [t0, t1] = span(rows);
  const xs = xAxis(t0, t1);
  const x0 = xs.ticks[0];
  const x1 = Math.max(xs.ticks[xs.ticks.length - 1], t1);
  const plot = h - 2 * PAD;
  const X = (t) => ((t - x0) / (x1 - x0 || 1)) * WIDTH;
  const yPct = (v) => ((PAD + (1 - (v - y.lo) / (y.hi - y.lo || 1)) * plot) / h) * 100;
  const Y = (v) => (yPct(v) / 100) * h;
  const grid = y.ticks.map((v) => `<line x1="0" x2="${WIDTH}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="rgba(255,255,255,0.07)" vector-effect="non-scaling-stroke"/>`).join("");
  const paths = rows
    .filter((r) => r.pts.length)
    .map((r) => {
      const d = r.pts.map(([t, v], i) => `${i ? "L" : "M"} ${X(t).toFixed(1)} ${Y(v).toFixed(1)}`).join(" ");
      const dash = r.dash ? ` stroke-dasharray="${r.dash}"` : "";
      return `<path d="${d}" fill="none" stroke="${r.color}" stroke-width="2" stroke-linejoin="round"${dash} vector-effect="non-scaling-stroke"/>`;
    })
    .join("");
  const pins = rows
    .flatMap((r) => r.pins.map((p) => ({ ...p, color: r.color })))
    .map((p) => `<button type="button" class="race-pin" style="left:${((X(p.x) / WIDTH) * 100).toFixed(2)}%;top:${yPct(p.y).toFixed(2)}%;background:${p.color}" aria-label="${esc(p.text)}" data-text="${esc(p.text)}"></button>`)
    .join("");
  const labels = y.ticks.map((v) => `<span style="top:${yPct(v).toFixed(2)}%">${y.fmt(v)}</span>`).join("");
  const days = xs.ticks.map((t) => `<span>${xs.label(t)}</span>`).join("");
  const wrap = el("div", "chart-wrap");
  wrap.innerHTML = `<div class="chart-frame">
      <div class="chart-y">${labels}</div>
      <div class="chart-plot">
        <svg viewBox="0 0 ${WIDTH} ${h}" preserveAspectRatio="none" class="chart" style="height:${h}px">${grid}${paths}<line class="chart-cross" y1="0" y2="${h}" stroke="rgba(240,241,243,0.45)" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/></svg>
        ${pins}
      </div>
    </div>
    <div class="chart-x">${days}</div>
    <p class="chart-readout"></p>`;
  const svg = wrap.querySelector("svg");
  const cross = wrap.querySelector(".chart-cross");
  const out = wrap.querySelector(".chart-readout");
  svg.addEventListener("pointermove", (e) => {
    const r = svg.getBoundingClientRect();
    if (!r.width) return;
    const t = x0 + Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)) * (x1 - x0);
    const x = X(t).toFixed(1);
    cross.setAttribute("x1", x);
    cross.setAttribute("x2", x);
    cross.setAttribute("visibility", "visible");
    const parts = rows.map((row) => row.show(t)).filter(Boolean);
    out.innerHTML = `<b>${dur(t)} played</b>${parts.length ? ` · ${parts.join(" · ")}` : ""}`;
  });
  const clear = () => {
    cross.setAttribute("visibility", "hidden");
    out.textContent = "";
  };
  svg.addEventListener("pointerleave", clear);
  for (const pin of wrap.querySelectorAll(".race-pin")) {
    const say = () => (out.textContent = pin.dataset.text);
    pin.addEventListener("pointerenter", say);
    pin.addEventListener("focus", say);
    pin.addEventListener("pointerleave", clear);
    pin.addEventListener("blur", clear);
  }
  return wrap;
}

const nameOf = (l) => displayName(l.character);

function levelChart(lines, lk) {
  const rows = lines.map((l, i) => {
    const pts = levelPoints(l);
    return {
      color: lk[i].color,
      dash: lk[i].dash,
      pts,
      pins: l.deaths.map(([at, level, ms]) => ({ x: at, y: level, text: `${nameOf(l)} died at level ${level}, ${dayTime(ms)}, ${dur(at)} played` })),
      show: (t) => {
        const p = lastAt(pts, t);
        return p ? `<span style="color:${lk[i].color}">${esc(nameOf(l))}</span> level ${p[1]}` : null;
      },
    };
  });
  const levels = rows.flatMap((r) => r.pts.map((p) => p[1]));
  if (!levels.length) return panel("Level", `<div class="empty">No levels recorded yet.</div>`);
  const lo = Math.floor(Math.min(...levels));
  const hi = Math.max(Math.ceil(Math.max(...levels)), lo + 1);
  const ticks = niceTicks(hi, 4, lo);
  return panel("Level", chart(rows, { h: 280, y: { lo: ticks[0], hi: ticks[ticks.length - 1], ticks, fmt: (v) => String(v) } }));
}

function goldChart(lines, lk) {
  const rows = lines.map((l, i) => ({
    color: lk[i].color,
    dash: lk[i].dash,
    pts: l.gold,
    pins: [],
    show: (t) => {
      const p = lastAt(l.gold, t);
      return p ? `<span style="color:${lk[i].color}">${esc(nameOf(l))}</span> ${money(p[1])}` : null;
    },
  }));
  const values = rows.flatMap((r) => r.pts.map((p) => p[1]));
  if (!values.length) return panel("Gold", `<div class="empty">No gold recorded yet.</div>`);
  const ticks = niceTicks(Math.max(...values), 3, 0);
  return panel("Gold", chart(rows, { h: 200, y: { lo: ticks[0], hi: ticks[ticks.length - 1], ticks, fmt: money } }));
}

function sourceChart(lines, lk) {
  const totals = lines.map((l) => l.xp_by_source.reduce((a, [, xp]) => a + xp, 0));
  const top = Math.max(...totals, 0);
  if (!top) return panel("Experience by source", `<div class="empty">No experience recorded yet.</div>`);
  const rows = lines
    .map((l, i) => {
      const parts = SOURCES.map(([key, label, color]) => [label, l.xp_by_source.find(([k]) => k === key)?.[1] ?? 0, color]).filter((p) => p[1] > 0);
      const bar = parts.map(([label, xp, color]) => `<div style="flex:${xp};background:${color}" title="${esc(label)} ${num(xp)}"></div>`).join("");
      return `<div class="race-xp"><span class="race-xp-name"><i style="background:${lk[i].color}"></i>${esc(nameOf(l))}</span><div class="stack" style="width:${(totals[i] / top) * 100}%">${bar}</div><span class="race-xp-total">${num(totals[i])}</span></div>`;
    })
    .join("");
  const legend = SOURCES.map(([, label, color]) => `<span><i style="background:${color}"></i>${label}</span>`).join("");
  const holder = el("div", "", `${rows}<div class="legend">${legend}</div>`);
  return panel("Experience by source", holder);
}

function key(lines, lk) {
  const box = el("div", "legend race-key");
  box.innerHTML = lines
    .map((l, i) => {
      const dash = lk[i].dash ? ` stroke-dasharray="${lk[i].dash}"` : "";
      const notes = [l.hardcore ? "Hardcore" : "", l.estimated ? "played time estimated from recorded sessions" : ""].filter(Boolean);
      return `<span><svg width="22" height="8" aria-hidden="true"><line x1="0" y1="4" x2="22" y2="4" stroke="${lk[i].color}" stroke-width="2"${dash}/></svg>${esc(nameOf(l))}${notes.length ? ` · ${notes.join(" · ")}` : ""}</span>`;
    })
    .join("");
  return box;
}

function picker(onChange) {
  const row = el("div", "race-pick");
  for (const c of model.chars) {
    const on = model.picked.includes(c.character);
    const b = el("button", `chip${on ? " active" : ""}`);
    b.type = "button";
    b.setAttribute("aria-pressed", String(on));
    b.disabled = on ? model.picked.length <= MIN_PICK : model.picked.length >= MAX_PICK;
    b.innerHTML = `<i class="race-dot" style="background:${colorOf(c.class_file, 0)}"></i>${esc(displayName(c.character))} · ${c.level}${c.hardcore ? " · Hardcore" : ""}`;
    b.onclick = () => {
      model.picked = on ? model.picked.filter((n) => n !== c.character) : [...model.picked, c.character];
      onChange();
    };
    row.append(b);
  }
  return row;
}

export async function render(body) {
  model.chars = await invoke("race_characters");
  body.innerHTML = "";
  if (!model.chars.length) {
    body.append(el("div", "empty", "No characters recorded yet."));
    return;
  }
  const names = new Set(model.chars.map((c) => c.character));
  model.picked = model.picked.filter((n) => names.has(n));
  if (!model.picked.length) model.picked = model.chars.slice(0, DEFAULT_PICK).map((c) => c.character);
  const holder = el("div", "race");
  body.append(holder);
  const draw = async () => {
    model.lines = await invoke("level_race", { chars: model.picked });
    const lk = looks(model.lines);
    holder.replaceChildren(picker(draw), key(model.lines, lk), levelChart(model.lines, lk), goldChart(model.lines, lk), sourceChart(model.lines, lk));
  };
  await draw();
  play(body);
}
