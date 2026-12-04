// Leveling: "Pace by level", one bar per level with the curve the estimate uses and the peers' middle half.

import { el, num } from "../lib.js";
import { className } from "./overview.js";
import { levelChart } from "./leveling-chart.js";
import { isLeveling, legend, hoursText, section, seg, plainLine } from "./leveling-kit.js";
import { levelRate, peerRows } from "./leveling-forecast.js";

const MODES = [
  ["rate", "XP an hour"],
  ["hours", "Hours a level"],
  ["played", "Played to reach"],
];

const hourAxis = (v) => `${Math.round(v * 10) / 10}h`;
const rateAxis = (v) => num(v);

/** Played seconds at the ding into each level seen: the game's own count where read, else the recorded time below it. */
export function reachedAt(ov) {
  const seen = Object.keys(ov.levels || {}).map(Number).sort((a, b) => a - b);
  const anchors = seen.filter((n) => ov.levels[n].pd > 0);
  const recorded = (from, to) => {
    let secs = 0;
    for (let n = from; n < to; n++) secs += ov.levels[n]?.p || 0;
    return secs;
  };
  const joined = (a, b) => {
    for (let k = Math.min(a, b) + 1; k < Math.max(a, b); k++) if (!ov.levels[k]) return false;
    return true;
  };
  const out = new Map();
  for (const n of seen) {
    if (ov.levels[n].pd > 0) {
      out.set(n, ov.levels[n].pd);
      continue;
    }
    if (n === seen[0] && ov.firstLevel > 1) continue;
    const near = anchors.filter((a) => joined(a, n)).reduce((best, a) => (best == null || Math.abs(a - n) < Math.abs(best - n) ? a : best), null);
    if (near != null) {
      const at = ov.levels[near].pd;
      out.set(n, Math.max(0, near < n ? at + recorded(near, n) : at - recorded(n, near)));
    } else if (!(ov.firstLevel > 1)) {
      out.set(n, recorded(seen[0], n));
    }
  }
  return out;
}

function build(ctx, mode) {
  const { lv, ov, eta } = ctx;
  const peerData = peerRows(ctx.peers);
  const seen = Object.keys(ov.levels || {}).map(Number).sort((a, b) => a - b);
  const first = seen[0];
  const keep = (n) => mode === "played" || isLeveling(ctx, n);
  const last = lv.atCap ? (mode === "played" ? lv.cap : lv.cap - 1) : Math.min(lv.cap, Math.max(lv.level + 8, seen[seen.length - 1]));
  const reached = reachedAt(ov);
  const kind = (n) => (n === lv.level ? "now" : ov.levels[n].complete ? "full" : "partial");
  const bars = [];
  const median = [];
  const band = [];
  const line = [];
  const peer = (list, n) => list?.find((r) => r.level === n);
  for (const n of seen) {
    if (!keep(n)) continue;
    const l = ov.levels[n];
    let value = null;
    if (mode === "rate") value = levelRate(l);
    else if (mode === "hours") value = l.p ? l.p / 3600 : null;
    else value = reached.has(n) ? reached.get(n) / 3600 : null;
    if (value != null && n <= last) bars.push({ level: n, value, kind: kind(n) });
  }
  if (peerData && mode !== "rate") {
    for (let n = first; n <= last; n++) {
      const row = peer(mode === "hours" ? peerData.spent : peerData.reach, n);
      if (!row) continue;
      median.push({ level: n, value: row.median / 3600 });
      band.push({ level: n, lo: row.q1 / 3600, hi: row.q3 / 3600 });
    }
  }
  if (eta && !lv.atCap) {
    const t = eta.targets;
    if (mode === "rate") {
      for (let n = lv.level; n <= last; n++) line.push({ level: n, value: eta.xpH * (1 + eta.growth) ** (n - lv.level) });
    } else if (mode === "hours") {
      for (let i = 0; i + 1 < t.length && t[i].level <= last; i++) line.push({ level: t[i].level, value: (t[i + 1].secs - t[i].secs) / 3600 });
    } else {
      line.push({ level: lv.level, value: ov.played / 3600 });
      for (const x of t) if (x.level <= last) line.push({ level: x.level, value: (ov.played + x.secs) / 3600 });
    }
  }
  const name = peerData ? className(ctx.peers.peers.class) : "";
  const fmtValue = (v) => (mode === "rate" ? `${num(v)} XP/h` : hoursText(v * 3600));
  const tipFor = (n) => {
    const you = bars.find((b) => b.level === n);
    const mid = median.find((m) => m.level === n);
    const est = line.find((m) => m.level === n);
    const parts = [];
    if (you) parts.push(`You: ${fmtValue(you.value)}`);
    if (est && !you) parts.push(`Estimate: ${fmtValue(est.value)}`);
    if (mid) parts.push(`${name} median: ${fmtValue(mid.value)}`);
    if (!parts.length) return "";
    return `Level ${n}${n === lv.level ? " (now)" : ""}|${parts.join(" · ")}`;
  };
  const html = levelChart({ first, last, bars, line, median, band, fmt: mode === "rate" ? rateAxis : hourAxis, tipFor });
  const items = [["", "var(--accent)", "You"]];
  if (line.length > 1) items.push(["line", "var(--fg)", "Curve the estimate uses"]);
  if (median.length > 1) items.push(["dash", "var(--text)", `${name} median`], ["band", "rgba(255,255,255,0.07)", `Middle half of ${name}s`]);
  if (bars.some((b) => b.kind !== "full")) items.push(["faint", "var(--accent)", "Not seen whole"]);
  return { html, items };
}

export function paceModule(ctx) {
  const holder = el("div", "lv-pace");
  const draw = (mode) => {
    ctx.view.pace = mode;
    holder.innerHTML = "";
    const seen = Object.keys(ctx.ov.levels || {}).length;
    if (seen < 2) {
      holder.append(plainLine("There are not enough levels seen yet to draw a pace."));
      return;
    }
    const { html, items } = build(ctx, mode);
    holder.insertAdjacentHTML("beforeend", html);
    holder.append(legend(items));
  };
  const mode = ctx.view.pace ?? "rate";
  draw(mode);
  return section("w12 first last", "Pace by level", seg(MODES, mode, draw), holder);
}
