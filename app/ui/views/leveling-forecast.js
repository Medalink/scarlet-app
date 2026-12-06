// Leveling: the strip, "When you reach each level", and the tuner that changes the estimate.

import { el, elText, esc, invoke, num, shortDay, makeSwitch, setSwitch } from "../lib.js";
import { className } from "./overview.js";
import { hoursText, section, seg, note, plainLine } from "./leveling-kit.js";

const XP_FIELDS = ["xk", "xd", "xq", "xe", "xo"];
const WINDOWS = [
  ["last5", "Last 5 levels"],
  ["days14", "Last 14 days"],
  ["all", "All levels"],
  ["best", "Best runs"],
];
const WINDOW_TEXT = { last5: "your last 5 levels", days14: "your last 14 days", all: "all your levels", best: "your best runs" };
const BUFFS = ["spendRested", "campTent", "xpFood"];
const BUFFS_KEY = "scarlet.levelingBuffs";
const MIN_SAVING = 60;
const MIN_HOURS = 1;
const MAX_HOURS = 24;

/** The estimate's starting tuning, with the buff switches the player last set. */
export function savedTuning() {
  const tune = { window: "all", hoursPerDay: null, spendRested: true, campTent: false, xpFood: false, dropAfk: false };
  try {
    const saved = JSON.parse(localStorage.getItem(BUFFS_KEY) || "{}");
    for (const key of BUFFS) if (typeof saved?.[key] === "boolean") tune[key] = saved[key];
  } catch {}
  return tune;
}

const saveBuffs = (tune) => {
  try {
    localStorage.setItem(BUFFS_KEY, JSON.stringify(Object.fromEntries(BUFFS.map((key) => [key, tune[key]]))));
  } catch {}
};

export const levelXp = (l) => XP_FIELDS.reduce((a, k) => a + (l?.[k] || 0), 0);

/** XP an hour on a level, from what was recorded on it; null when under five minutes of it were seen. */
export const levelRate = (l) => (l && l.p >= 300 ? (levelXp(l) / l.p) * 3600 : null);

export const peerRows = (peers) => (peers?.state === "peers" && peers.peers?.bracket && peers.peers?.ruleset ? peers.peers : null);

/** The median time the peers took from your point on this level to reach `target`, or null when they have no figure. */
export function medianSecs(peerData, level, fraction, target) {
  const reach = (n) => peerData?.reach?.find((r) => r.level === n)?.median;
  const spent = peerData?.spent?.find((r) => r.level === level)?.median;
  const at = reach(level);
  const there = reach(target);
  if (at == null || there == null || spent == null) return null;
  return Math.max(0, there - (at + spent * fraction));
}

const paceAt = (eta, level, current) => eta.xpH * (1 + eta.growth) ** (level - 1 - current);

function stripCell(label, value, small = "") {
  return `<dl><dt>${esc(label)}</dt><dd>${value}</dd>${small ? `<small>${esc(small)}</small>` : ""}</dl>`;
}

function deathsSince(ov, level) {
  const from = level < 10 ? 1 : Math.floor(level / 10) * 10;
  let total = 0;
  for (const [n, l] of Object.entries(ov.levels || {})) if (Number(n) >= from) total += l.dd || 0;
  return [level < 10 ? "Deaths so far" : `Deaths at ${from}+`, total];
}

/** The strip at the top: where the level stands, the pace, and the two forecasts. */
export function strip(ctx, eta) {
  const { lv, ov } = ctx;
  const cur = ov.levels?.[lv.level];
  const share = ov.xpMax > 0 ? ov.xp / ov.xpMax : 0;
  const rate = levelRate(cur);
  const rested = ov.rested?.x ? Math.min(1 - share, ov.rested.x / (ov.xpMax || 1)) : 0;
  const recent = lv.recent && (lv.recent.xp15 || lv.recent.xp60) ? `Last 15 min ${num(lv.recent.xp15 * 4)}\nLast 60 min ${num(lv.recent.xp60)}` : "";
  const next = eta?.targets?.[0];
  const goal = eta?.targets?.[eta.targets.length - 1];
  const dateOf = (t) => (t?.date ? shortDay(t.date * 1000) : "");
  const [deathLabel, deaths] = deathsSince(ov, lv.level);
  const cells = [
    stripCell("XP an hour", rate == null ? "–" : num(rate), recent),
    stripCell(`On level ${lv.level}`, cur?.p ? hoursText(cur.p) : "–", cur?.p ? "played" : ""),
    stripCell("Next level in", next ? hoursText(next.secs) : "–", dateOf(next)),
    stripCell(`Level ${lv.cap} in`, goal ? hoursText(goal.secs) : "–", dateOf(goal)),
    stripCell(deathLabel, num(deaths)),
  ];
  const pct = Math.round(share * 100);
  const restedText = ov.rested?.x ? ` · ${num(ov.rested.x)} rested` : "";
  const bar = `<div class="lv-xpbar" role="img" aria-label="${pct}% of level ${lv.level}"><i style="width:${pct}%"></i><b style="left:${pct}%;width:${(rested * 100).toFixed(1)}%"></b></div>`;
  return `<div><h2>Level ${lv.level}</h2><p>${num(ov.xp)} of ${num(ov.xpMax)} XP${esc(restedText)}</p>${bar}</div>${cells.join("")}`;
}

function dateCell(t, ctx, mode) {
  if (mode === "played") return hoursText(ctx.ov.played + t.secs);
  return t.date ? shortDay(t.date * 1000) : "–";
}

function tableHtml(state, ctx) {
  const { eta, mode, all } = state;
  const { lv, ov } = ctx;
  const peerData = peerRows(ctx.peers);
  const frac = ov.xpMax > 0 ? ov.xp / ov.xpMax : 0;
  const name = peerData ? `${className(ctx.peers.peers.class)} median` : "";
  const rows = eta.targets.filter((t, i) => all || i < 10 || t.level === state.target || i === eta.targets.length - 1);
  const head = `<tr><th>Level</th><th>${mode === "played" ? "Played by then" : "Date"}</th><th class="num">Played from now</th><th class="num">Pace there</th>${peerData ? `<th class="num">${esc(name)}</th>` : ""}</tr>`;
  const body = rows
    .map((t) => {
      const mid = peerData ? medianSecs(peerData, lv.level, frac, t.level) : null;
      let peerCell = "";
      if (peerData) {
        const tone = mid == null ? "" : t.secs <= mid ? "lv-up" : "lv-dn";
        peerCell = `<td class="num ${tone}">${mid == null ? "–" : hoursText(mid)}</td>`;
      }
      return `<tr${t.level === state.target ? ' class="target"' : ""}><td>${t.level}</td><td>${esc(dateCell(t, ctx, mode))}</td><td class="num">${hoursText(t.secs)}</td><td class="num">${num(paceAt(eta, t.level, lv.level))} XP/h</td>${peerCell}</tr>`;
    })
    .join("");
  return `<div class="scroll-x"><table class="lv-table">${head}${body}</table></div>`;
}

function basisText(state) {
  const { eta, tune } = state;
  const hours = `${eta.hoursPerDay.toFixed(1)} h a day`;
  const grow = eta.growth > 0 ? `, rising ${(eta.growth * 100).toFixed(1)}% a level` : "";
  const rest = tune.spendRested ? ", rested XP spent first" : "";
  const killPct = Math.round(eta.killShare * 100);
  const tent = tune.campTent ? `, a camp tent top-up every hour of play (${eta.tentPercent}% of a level, kills ${killPct}% of your XP)` : "";
  const food = tune.xpFood && eta.foodPoints != null ? `, XP food kept up (+${eta.foodPoints}% on kills, on for ${Math.round(eta.foodUptime * 100)}% of your play so far)` : "";
  return `From ${WINDOW_TEXT[tune.window]}: ${num(eta.xpH)} XP an hour at level ${state.level}${grow}, ${hours}${rest}${tent}${food}.`;
}

function readout(state) {
  const { eta, target, date } = state;
  if (!eta) return "No estimate yet.";
  const t = eta.targets.find((x) => x.level === target);
  if (!t) return "";
  if (!date) return `Level ${target} takes ${hoursText(t.secs)} of play. Pick a date to see if you are on track.`;
  const days = (date.getTime() - Date.now()) / 86400000;
  if (days <= 0) return "That date has passed.";
  const need = t.secs / 3600 / days;
  if (need <= eta.hoursPerDay) return `On track. ${hoursText(t.secs)} to play, ${need.toFixed(1)} h a day; you average ${eta.hoursPerDay.toFixed(1)}.`;
  if (eta.hoursPerDay <= 0) return `Behind. Needs ${need.toFixed(1)} h a day.`;
  const xph = paceAt(eta, target, state.level) * (t.secs / (days * eta.hoursPerDay * 3600));
  return `Behind. Needs ${need.toFixed(1)} h a day, or ${num(xph)} XP an hour at your hours.`;
}

/** Seconds of play switch `key` saves on the way to the target level, from the estimates with it off and on at one pace; null when either has no figure. */
export function savingSecs(state, key) {
  const at = (eta) => eta?.targets?.find((t) => t.level === state.target)?.secs;
  const off = at(state.pairs?.[key]?.off);
  const on = at(state.pairs?.[key]?.on);
  if (off == null || on == null) return null;
  return off - on;
}

function savingText(state, key) {
  const secs = savingSecs(state, key);
  if (secs == null) return ["", ""];
  const to = ` to level ${state.target}`;
  if (Math.abs(secs) < MIN_SAVING) return [`No change${to}`, ""];
  return secs > 0 ? [`Saves ${hoursText(secs)}${to}`, "lv-up"] : [`Adds ${hoursText(-secs)}${to}`, "lv-dn"];
}

function tuner(state, ctx, refresh) {
  const box = el("div", "lv-tune");
  const row = (label, ...kids) => {
    const r = el("div", "lv-tune-row");
    r.append(elText("span", "lv-tune-label", label), ...kids);
    return r;
  };
  const windowSeg = seg(WINDOWS, state.tune.window, (key) => {
    state.tune.window = key;
    refresh();
  });
  const slider = el("input");
  slider.type = "range";
  slider.min = String(MIN_HOURS);
  slider.max = String(MAX_HOURS);
  slider.step = "0.25";
  slider.setAttribute("aria-label", "Hours a day");
  const field = el("input", "lv-hours-field");
  field.type = "number";
  field.min = String(MIN_HOURS);
  field.max = String(MAX_HOURS);
  field.step = "any";
  field.inputMode = "decimal";
  field.setAttribute("aria-label", "Hours a day");
  const hoursBox = el("label", "lv-hours");
  hoursBox.append(field, " h");
  const hoursFigure = (v) => String(Math.round(v * 100) / 100);
  const shownHours = () => state.tune.hoursPerDay ?? state.eta?.hoursPerDay ?? state.eta?.ownHoursPerDay ?? state.first?.ownHoursPerDay ?? 2;
  const showHours = () => {
    if (document.activeElement !== field) field.value = hoursFigure(shownHours());
  };
  let wait = 0;
  const setHours = (v) => {
    state.tune.hoursPerDay = v;
    clearTimeout(wait);
    wait = setTimeout(refresh, 150);
  };
  slider.oninput = () => {
    field.value = hoursFigure(Number(slider.value));
    setHours(Number(slider.value));
  };
  field.oninput = () => {
    const v = Number(field.value);
    const ok = field.value.trim() !== "" && v >= MIN_HOURS && v <= MAX_HOURS;
    field.setAttribute("aria-invalid", String(!ok));
    if (!ok) return;
    slider.value = String(v);
    setHours(v);
  };
  field.onchange = () => {
    field.removeAttribute("aria-invalid");
    const typed = Number(field.value);
    if (field.value.trim() === "" || Number.isNaN(typed)) {
      field.value = hoursFigure(shownHours());
      return;
    }
    const v = Math.min(MAX_HOURS, Math.max(MIN_HOURS, typed));
    field.value = hoursFigure(v);
    slider.value = String(v);
    if (v !== state.tune.hoursPerDay) setHours(v);
  };
  field.onkeydown = (e) => {
    if (e.key === "Enter") field.blur();
  };
  const use = elText("button", "linkbtn", "use it");
  use.type = "button";
  use.onclick = () => {
    state.tune.hoursPerDay = null;
    refresh();
  };
  const ownLine = el("p", "lv-own");
  state.syncTuner = () => {
    const own = state.eta?.ownHoursPerDay ?? state.first?.ownHoursPerDay ?? null;
    slider.value = String(Math.min(MAX_HOURS, Math.max(MIN_HOURS, shownHours())));
    showHours();
    ownLine.replaceChildren();
    if (own == null) ownLine.append("No recent days to average.");
    else ownLine.append(`Your last 14 days: ${own.toFixed(1)} h a day · `, use);
  };
  state.syncTuner();
  const buffSwitch = (label, key) => {
    const sw = makeSwitch("", state.tune[key]);
    const lab = sw.querySelector(".lab");
    const name = el("span");
    const save = el("span", "lv-save");
    lab.append(name, save);
    sw.setLabel = (text) => {
      name.textContent = text;
    };
    sw.setLabel(label);
    sw.syncSave = () => {
      const [text, tone] = savingText(state, key);
      save.textContent = text;
      save.className = `lv-save ${tone}`;
      save.hidden = !text;
    };
    sw.onclick = () => {
      state.tune[key] = !state.tune[key];
      saveBuffs(state.tune);
      setSwitch(sw, state.tune[key]);
      refresh();
    };
    return sw;
  };
  const rested = buffSwitch("Spend rested XP first", "spendRested");
  const tent = buffSwitch("Top up at a camp tent every hour", "campTent");
  const food = buffSwitch("Keep XP food up", "xpFood");
  const syncFood = () => {
    const points = state.eta?.foodPoints ?? state.first?.foodPoints ?? null;
    food.hidden = points == null;
    food.setLabel(`Keep XP food up (+${points ?? 0}% kills)`);
  };
  state.syncSaves = () => {
    for (const sw of [rested, tent, food]) sw.syncSave();
  };
  const syncHours = state.syncTuner;
  state.syncTuner = () => {
    syncHours();
    syncFood();
    state.syncSaves();
  };
  state.syncTuner();
  const hoursRow = row("Hours a day", el("div", "lv-slider"));
  hoursRow.querySelector(".lv-slider").append(slider, hoursBox);
  box.append(row("Pace from", windowSeg), hoursRow, ownLine, rested, tent, food);
  return box;
}

function goalBox(state, ctx, repaint) {
  const { lv, name } = ctx;
  const box = el("div", "lv-goal");
  const select = el("select");
  select.setAttribute("aria-label", "Level");
  for (let l = lv.level + 1; l <= lv.cap; l++) select.append(new Option(String(l), String(l)));
  select.value = String(state.target);
  const date = el("input");
  date.type = "date";
  date.setAttribute("aria-label", "By date");
  date.min = new Date(Date.now() - new Date().getTimezoneOffset() * 60000).toISOString().slice(0, 10);
  date.value = state.dateText || "";
  const line = el("div", "lv-goal-row");
  line.append("Reach level ", select, " by ", date);
  const out = el("p", "lv-readout");
  const save = elText("button", "btn primary", "");
  save.type = "button";
  const status = el("p", "status err");
  status.hidden = true;
  const paint = () => {
    out.textContent = readout(state);
    save.textContent = state.saved ? "Tracking as a goal ✓" : "Track as a goal";
    save.disabled = !state.date || state.saved || state.saving;
  };
  const changed = () => {
    state.saved = false;
    repaint();
  };
  select.onchange = () => {
    state.target = Number(select.value);
    changed();
  };
  date.onchange = () => {
    state.dateText = date.value;
    state.date = date.value ? new Date(`${date.value}T23:59:59`) : null;
    changed();
  };
  save.onclick = async () => {
    if (!state.date || state.saved || state.saving) return;
    state.saving = true;
    status.hidden = true;
    paint();
    try {
      await invoke("ledger_goal_save", { goal: { id: "", title: `Reach level ${state.target}`, ch: name, kind: { type: "level_by", level: state.target, by: Math.floor(state.date.getTime() / 1000) } } });
      state.saved = true;
    } catch (e) {
      status.textContent = String(e);
      status.hidden = false;
    }
    state.saving = false;
    state.paintGoal?.();
  };
  box.append(line, out, save, status);
  state.paintGoal = paint;
  return box;
}

/**
 * The strip and the two modules that share an estimate. Returns `{ head, forecast, tune }`; the nodes repaint themselves
 * when the player changes the pace window, the hours or the rested switch.
 */
export function createForecast(ctx) {
  const { lv, name } = ctx;
  const target = Math.min(lv.cap, Math.max(lv.level + 1, Math.ceil((lv.level + 1) / 10) * 10));
  const state = (ctx.forecast ??= { eta: ctx.eta, first: ctx.eta, level: lv.level, mode: "dates", all: false, target, date: null, dateText: "", saved: false, tune: savedTuning() });
  const head = el("section", "week lv-week");
  head.style.setProperty("--n", "5");
  const table = el("div", "lv-forecast");
  const basis = note("");
  const tuneBox = el("div");
  state.seq ??= 0;
  state.head = head;

  const paint = () => {
    head.innerHTML = strip(ctx, state.eta);
    table.innerHTML = "";
    if (!state.eta) {
      table.append(plainLine("There are not enough recorded levels yet to estimate. Play a few more levels with Scarlet recording."));
      basis.textContent = "";
    } else {
      table.insertAdjacentHTML("beforeend", tableHtml(state, ctx));
      if (state.eta.targets.length > 10) {
        const more = elText("button", "linkbtn", state.all ? "Show the next levels only" : `Show all ${state.eta.targets.length} levels`);
        more.type = "button";
        more.onclick = () => {
          state.all = !state.all;
          paint();
        };
        table.append(more);
      }
      basis.textContent = basisText(state);
    }
    state.syncSaves?.();
    state.paintGoal?.();
  };

  const fetchEta = (over = {}) => {
    const t = state.tune;
    const tuning = { window: t.window, hoursPerDay: t.hoursPerDay, spendRested: t.spendRested, campTent: t.campTent, xpFood: t.xpFood, dropAfk: false, ...over };
    return invoke("leveling_eta", { ch: name, tuning }).catch(() => null);
  };
  const fetchPairs = async () => {
    const answers = await Promise.all(BUFFS.flatMap((key) => [false, true].map((on) => fetchEta({ [key]: on, netRested: true }))));
    return Object.fromEntries(BUFFS.map((key, i) => [key, { off: answers[2 * i], on: answers[2 * i + 1] }]));
  };
  const refresh = async () => {
    const mine = ++state.seq;
    const [answer, pairs] = await Promise.all([fetchEta(), fetchPairs()]);
    if (mine !== state.seq) return;
    state.eta = answer;
    state.pairs = pairs;
    if (!state.head.isConnected) return;
    state.syncTuner();
    state.paint();
  };
  state.paint = paint;
  if (!state.pairs && state.eta) {
    const mine = state.seq;
    fetchPairs().then((pairs) => {
      if (mine !== state.seq) return;
      state.pairs = pairs;
      if (state.head.isConnected) state.syncSaves?.();
    });
  }

  const toggle = seg([["dates", "Dates"], ["played", "Played time"]], state.mode, (key) => {
    state.mode = key;
    paint();
  });
  const forecast = section("w8 first", "When you reach each level", toggle, table, basis);
  tuneBox.append(tuner(state, ctx, refresh), goalBox(state, ctx, paint));
  const tune = section("w4 last", "Tune the estimate", null, tuneBox);
  paint();
  return { head, forecast, tune };
}

/** The strip at the level cap: the history, since there is nothing left to forecast. */
export function capStrip(ctx) {
  const { lv, ov } = ctx;
  let played = 0;
  let deaths = 0;
  let best = 0;
  for (const [n, l] of Object.entries(ov.levels || {})) {
    if (Number(n) >= lv.cap) continue;
    played += l.p || 0;
    deaths += l.dd || 0;
    const rate = levelRate(l);
    if (rate && rate > best) best = rate;
  }
  const cells = [stripCell("Played to the cap", played ? hoursText(played) : "–"), stripCell("Deaths on the way", num(deaths)), stripCell("Best XP an hour", best ? num(best) : "–")];
  return `<div><h2>Level ${lv.level}</h2><p>At the level cap</p></div>${cells.join("")}`;
}
