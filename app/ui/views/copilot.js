// Co-Pilot: the current run of one character against its earlier runs, in one narrow column for a second monitor.

import { invoke, el, elText, esc, state, num, dur, money, niceTicks, displayName, tile, tiles, makeSwitch, setSwitch } from "../lib.js";
import { stamp, stampHtml } from "../dates.js";
import { BY_KEY } from "../feats-catalog.js";
import { TIER_NAMES } from "../glyphs.js";
import { countText, amount } from "../featcard.js";
import { paceTiles } from "./paces.js";
import { lockRow } from "./overview.js";

export const SOLO = new URLSearchParams(location.search).has("solo");

const PACE_KEYS = ["xp_h", "gold_h", "kills_h"];
const TOP_KEY = "scarlet.copilot.top";
const CHART_HEIGHT = 150;
const CHART_WIDTH = 1000;
const CHART_PAD = 8;
const goldAxis = (c) => (c === 0 || Math.abs(c) >= 10000 ? `${c < 0 ? "−" : ""}${+(Math.abs(c) / 10000).toFixed(Math.abs(c) < 100000 ? 1 : 0)}g` : money(c));

const MEASURES = {
  xp: { label: "XP", at: 1, axis: num, text: (v) => `${num(v)} XP` },
  gold: { label: "Gold", at: 2, axis: goldAxis, text: money },
};

let model = null;
let measure = "xp";
let timer = null;
let topApplied = false;

const stopTimer = () => {
  clearInterval(timer);
  timer = null;
};

function readTop() {
  try {
    return localStorage.getItem(TOP_KEY) === "1";
  } catch {
    return false;
  }
}

function saveTop(on) {
  try {
    localStorage.setItem(TOP_KEY, on ? "1" : "0");
  } catch {
    return;
  }
}

function head(m) {
  const row = el("div", "cp-head");
  const who = el("div", "cp-who");
  who.append(elText("b", "", displayName(m.character)));
  const status = el("span", `cp-status${m.live ? " live" : ""}`);
  status.innerHTML = m.live ? `<span class="sc-dot"></span>${stampHtml(m.run.to, "In progress, updated at your last reload, ")}` : stampHtml(m.run.to, "Last run ended ");
  who.append(status);
  row.append(who);
  if (SOLO) {
    const top = makeSwitch("Keep on top", readTop());
    top.onclick = () => {
      const on = !top.classList.contains("on");
      setSwitch(top, on);
      saveTop(on);
      invoke("copilot_on_top", { on });
    };
    row.append(top);
  } else {
    const open = elText("button", "btn", "Open in its own window");
    open.type = "button";
    open.onclick = () => invoke("open_copilot_window");
    row.append(open);
  }
  return row;
}

function runSeconds(m) {
  if (!m.live) return m.run.seconds;
  const closed = Math.max(0, m.run.seconds - (m.run.to - m.run.since) / 1000);
  return closed + (Date.now() - m.run.since) / 1000;
}

function tileGrid(m) {
  const time = tile("Run time", dur(runSeconds(m)), stamp(m.live ? m.run.since : m.run.from, "Started "), { size: "xl" });
  time.classList.add("cp-time");
  const pace = paceTiles(m.paces, m.run.seconds, { keys: PACE_KEYS });
  return tiles([time, ...(pace ? [...pace.children] : [])].map((t) => {
    t.style.gridColumn = "";
    return t;
  }), 2);
}

function bounds(m) {
  const column = MEASURES[measure].at;
  const values = [0, ...m.curve.map((p) => p[column]), ...m.ghost.map((p) => p[column])];
  return [Math.min(...values), Math.max(...values)];
}

const hasData = (m) => bounds(m).some((v) => v !== 0);

function chart(m) {
  const column = MEASURES[measure].at;
  const own = m.curve.map((p) => p[column]);
  const ghost = m.ghost.map((p) => p[column]);
  const last = Math.max(m.axis, 2) - 1;
  if (!hasData(m)) return `<div class="empty">No ${MEASURES[measure].label.toLowerCase()} in this run yet.</div>`;
  const [low, high] = bounds(m);
  const ticks = niceTicks(high, 3, low);
  const yBottom = ticks[0];
  const yTop = ticks[ticks.length - 1];
  const yPct = (v) => ((CHART_PAD + ((yTop - v) / (yTop - yBottom)) * (CHART_HEIGHT - 2 * CHART_PAD)) / CHART_HEIGHT) * 100;
  const xPct = (minute) => (minute / last) * 100;
  const path = (values) => values.map((v, i) => `${i ? "L" : "M"} ${((xPct(i) / 100) * CHART_WIDTH).toFixed(1)} ${((yPct(v) / 100) * CHART_HEIGHT).toFixed(1)}`).join(" ");
  const grid = ticks.map((v) => `<line x1="0" x2="${CHART_WIDTH}" y1="${((yPct(v) / 100) * CHART_HEIGHT).toFixed(1)}" y2="${((yPct(v) / 100) * CHART_HEIGHT).toFixed(1)}" stroke="rgba(255,255,255,0.07)" vector-effect="non-scaling-stroke"/>`).join("");
  const labels = ticks.map((v) => `<span style="top:${yPct(v).toFixed(2)}%">${MEASURES[measure].axis(v)}</span>`).join("");
  const days = [0, last / 2, last].map((minute) => `<span>${dur(Math.round(minute) * 60)}</span>`).join("");
  const end = own.length - 1;
  return `<div class="chart-wrap cp-chart">
    <div class="chart-frame">
      <div class="chart-y">${labels}</div>
      <div class="chart-plot">
        <svg viewBox="0 0 ${CHART_WIDTH} ${CHART_HEIGHT}" preserveAspectRatio="none" class="chart" style="height:${CHART_HEIGHT}px">
          ${grid}
          ${ghost.length > 1 ? `<path class="cp-ghost" d="${path(ghost)}" fill="none" stroke-width="1.5" stroke-dasharray="6 5" vector-effect="non-scaling-stroke"/>` : ""}
          <path class="cp-run" d="${path(own)}" fill="none" stroke-width="2.2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>
        </svg>
        <i class="chart-dot cp-end" style="left:${xPct(end)}%;top:${yPct(own[end]).toFixed(2)}%"></i>
      </div>
    </div>
    <div class="chart-x">${days}</div>
  </div>`;
}

function readout(m) {
  if (!hasData(m)) return "";
  const column = MEASURES[measure].at;
  const now = m.curve[m.curve.length - 1];
  if (!m.ghost.length) return `${MEASURES[measure].text(now[column])} so far. No earlier runs to compare.`;
  if (now[0] >= m.ghost.length) return `${MEASURES[measure].text(now[column])} so far. Too few earlier runs lasted this long to compare.`;
  const usual = m.ghost[now[0]][column];
  const gap = now[column] - usual;
  const when = dur(now[0] * 60);
  const sign = gap < 0 ? "−" : "+";
  return `At ${when}: <b>${esc(MEASURES[measure].text(now[column]))}</b>, your usual ${esc(MEASURES[measure].text(usual))} (${sign}${esc(MEASURES[measure].text(Math.abs(gap)))})`;
}

function chartPanel(m) {
  const box = el("section", "panel");
  box.append(elText("h3", "", "Run against your usual"));
  const pick = el("div", "seg");
  for (const [key, { label }] of Object.entries(MEASURES)) {
    const b = elText("button", "", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(key === measure));
    b.onclick = () => {
      measure = key;
      pick.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
      plot.innerHTML = chart(m);
      note.innerHTML = readout(m);
      legend.hidden = !hasData(m);
    };
    pick.append(b);
  }
  const plot = el("div", "cp-plot", chart(m));
  const note = el("p", "chart-readout", readout(m));
  const legend = el("div", "legend", `<span><i class="cp-key run"></i>This run</span>${m.ghost.length ? `<span><i class="cp-key ghost"></i>Your usual</span>` : ""}`);
  legend.hidden = !hasData(m);
  box.append(pick, plot, legend, note);
  return box;
}

function featRow(f) {
  const cat = BY_KEY.get(f.key);
  if (!cat) return "";
  const left = f.left == null ? "" : `${amount(cat, f.left)} to ${TIER_NAMES[f.tier + 1]}`;
  return `<div class="sc-goal cp-feat"><div class="sg-h"><span class="sg-l">${esc(cat.name)}</span><span class="sg-n">${esc(countText(cat, f.value))}</span></div>
    <div class="sg-t"><i style="--w:${(f.progress * 100).toFixed(1)}%"></i></div>
    <div class="sg-f"><span>${Math.floor(f.progress * 100)}%</span><span>${esc(left)}</span></div></div>`;
}

function featsPanel(m) {
  const rows = m.feats.map(featRow).join("");
  return section("Closest feats", rows ? `<div class="cp-feats">${rows}</div>` : empty("No feats counted yet"));
}

function restPanel(m) {
  const r = m.rest;
  if (!r) return section("Rested", empty("No rested experience recorded"));
  const parts = [];
  if (r.resting != null) parts.push(`<span class="cp-fact"><b>${r.resting ? "Resting" : "Not resting"}</b></span>`);
  if (r.restedXp != null) {
    const share = r.xpMax ? ` of ${num(r.xpMax)} (${Math.round((r.restedXp / r.xpMax) * 100)}%)` : "";
    parts.push(`<span class="cp-fact"><b>${num(r.restedXp)}</b> rested XP${share}</span>`);
  }
  return section("Rested", `<div class="cp-facts">${parts.join("")}</div><p class="chart-readout">${stampHtml(r.at, "Recorded ")}</p>`);
}

function locksPanel(m) {
  return section("Instance locks", m.locks.length ? `<div class="lk-list">${m.locks.map(lockRow).join("")}</div>` : empty("No instance locks"));
}

const empty = (text) => `<div class="empty">${esc(text)}</div>`;

function section(title, inner) {
  const box = el("section", "panel");
  box.innerHTML = `<h3>${esc(title)}</h3>${inner}`;
  return box;
}

function startTimer(page, m) {
  stopTimer();
  if (!m.live) return;
  timer = setInterval(() => {
    const number = page.querySelector(".cp-time .sc-num");
    if (number) number.textContent = dur(runSeconds(m));
  }, 1000);
}

export async function render(body) {
  stopTimer();
  model = await invoke("copilot", { ch: state.ch ?? null });
  const page = el("div", "cp");
  body.replaceChildren(page);
  if (!model) {
    page.append(section("Co-Pilot", empty("No runs recorded yet")));
    return;
  }
  if (SOLO && !topApplied) {
    topApplied = true;
    if (readTop()) invoke("copilot_on_top", { on: true });
  }
  page.append(head(model), tileGrid(model), chartPanel(model), featsPanel(model), restPanel(model), locksPanel(model));
  startTimer(page, model);
}

export function cleanup() {
  stopTimer();
}
