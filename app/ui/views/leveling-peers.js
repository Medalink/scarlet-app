// Leveling: "Compared with others", and the figures that come from the website.

import { el, elText, invoke, num, compare, SERIES, displayName } from "../lib.js";
import { className } from "./overview.js";
import { levelChart } from "./leveling-chart.js";
import { hoursText, legend, rowBars, section, seg, plainLine, plain } from "./leveling-kit.js";
import { peerRows } from "./leveling-forecast.js";
import { reachedAt } from "./leveling-pace.js";

const RATES = [
  ["xp_h", "Experience an hour", (v) => num(v)],
  ["kills_h", "Kills an hour", (v) => num(v)],
  ["quests_h", "Quests an hour", (v) => (v >= 10 ? num(v) : v.toFixed(1))],
  ["deaths_h", "Deaths an hour", (v) => v.toFixed(2)],
];

const BEATS = [
  ["level_h", "Hours a level"],
  ["deaths_h", "Deaths an hour"],
];

const hours = (secs) => secs / 3600;

function ownSeries(ctx) {
  const points = [...reachedAt(ctx.ov)].map(([level, secs]) => ({ level, value: hours(secs) }));
  return { name: displayName(ctx.name), color: SERIES[0], points };
}

function levelsOf(series) {
  const levels = series.flatMap((s) => s.points.map((p) => p.level));
  return [Math.min(...levels), Math.max(...levels)];
}

function drawSeries(series, extras) {
  const [first, last] = levelsOf([...series, ...(extras.band ? [{ points: extras.band.map((b) => ({ level: b.level })) }] : [])]);
  const tipFor = (n) => {
    const parts = series.map((s) => [s.name, s.points.find((p) => p.level === n)]).filter(([, p]) => p).map(([name, p]) => `${name}: ${hoursText(p.value * 3600)}`);
    const mid = extras.median?.find((m) => m.level === n);
    if (mid) parts.push(`${extras.label} median: ${hoursText(mid.value * 3600)}`);
    return parts.length ? `Level ${n}|${parts.join(" · ")}` : "";
  };
  const html = levelChart({ first, last, series, median: extras.median || [], band: extras.band || [], fmt: (v) => `${Math.round(v * 10) / 10}h`, tipFor });
  const items = series.map((s) => ["line", s.color, s.name]);
  if (extras.median?.length > 1) items.push(["dash", "var(--text)", `${extras.label} median`], ["band", "rgba(255,255,255,0.07)", `Middle half of ${extras.label}s`]);
  const box = el("div");
  box.insertAdjacentHTML("beforeend", html);
  box.append(legend(items));
  return box;
}

async function alts(ctx) {
  const chars = await invoke("race_characters").catch(() => []);
  const names = [ctx.name, ...chars.map((c) => c.character).filter((n) => n !== ctx.name)].slice(0, 5);
  if (names.length < 2) return [];
  const lines = await invoke("level_race", { chars: names }).catch(() => []);
  return lines
    .map((l, i) => {
      const pts = [];
      if (l.start) pts.push({ level: l.start[1], value: hours(l.start[0]) });
      for (const [at, level] of l.dings) pts.push({ level, value: hours(at) });
      return { name: displayName(l.character), color: SERIES[i % SERIES.length], points: pts };
    })
    .filter((s) => s.points.length > 1);
}

/** "Compared with others": your other characters' time to each level, and the class's median with its middle half. */
export function compareModule(ctx, cls) {
  const peerData = peerRows(ctx.peers);
  const options = [["alts", "Your characters"]];
  if (peerData) options.push(["class", `${className(peerData.class)} curve`]);
  const holder = el("div");
  let seq = 0;
  const draw = async (mode) => {
    const mine = ++seq;
    holder.innerHTML = "";
    if (mode === "alts") {
      const series = await (ctx.view.alts ??= alts(ctx));
      if (mine !== seq || !holder.isConnected) return;
      if (series.length < 2) {
        holder.append(plainLine("Compare needs a second character with recorded levels."));
        return;
      }
      holder.append(drawSeries(series, {}));
      return;
    }
    const label = className(peerData.class);
    const own = ownSeries(ctx);
    const [from, to] = own.points.length ? levelsOf([own]) : [ctx.lv.level, ctx.lv.level];
    const near = peerData.reach.filter((r) => r.level >= from && r.level <= Math.min(ctx.lv.cap, to + 8));
    if (!near.length) {
      holder.append(plainLine(`The website has no ${label} curve for these levels yet.`));
      return;
    }
    const median = near.map((r) => ({ level: r.level, value: hours(r.median) }));
    const band = near.map((r) => ({ level: r.level, lo: hours(r.q1), hi: hours(r.q3) }));
    holder.append(drawSeries(own.points.length ? [own] : [], { median, band, label }));
  };
  const saved = ctx.view.compare;
  const mode = saved === "alts" || (saved === "class" && peerData) ? saved : peerData ? "class" : "alts";
  const pick = (m) => {
    ctx.view.compare = m;
    ctx.view.compareDrawn = draw(m);
  };
  const box = section(cls, "Compared with others", options.length > 1 ? seg(options, mode, pick) : null, holder);
  const link = elText("a", "linkbtn", "Leveling race ›");
  link.href = "#race";
  box.append(link);
  ctx.view.compareDrawn = draw(mode);
  return box;
}

/** The percentile rows from the website: where the character stands among the same class at its level. */
export function peersModule(ctx, cls) {
  const answer = ctx.peers;
  if (!answer || answer.state === "off") return null;
  const box = section(cls, "Against the same class");
  if (answer.state === "error") {
    box.append(elText("p", "status err", `The website could not give the figures: ${answer.message}`));
    return box;
  }
  if (!peerRows(answer)) {
    box.append(plainLine("The website has no figures for this character yet. They appear once enough characters of its class and ruleset have uploaded."));
    return box;
  }
  const p = answer.peers;
  const [lo, hi] = p.bracket || [];
  box.append(plainLine(`${className(p.class)}s at levels ${lo} to ${hi}, ${p.ruleset?.name ?? ""}${p.ruleset?.hardcore ? ", Hardcore" : ""}.`));
  const beats = BEATS.map(([key, label]) => [key, label, p.peers?.find((x) => x.key === key)]).filter(([, , x]) => x);
  if (beats.length) {
    box.append(rowBars(beats.map(([, label, x]) => [label, x.percent / 100, "var(--accent)", `Beats ${Math.round(x.percent)}%`, `${label}|Among ${plain(x.n, "character", "characters")}`])));
  }
  const rows = el("div", "lv-cmp");
  for (const [key, label, fmt] of RATES) {
    const r = p.rates?.find((x) => x.key === key);
    if (!r) continue;
    const row = el("div", "lv-cmp-row");
    const spread = { p10: r.p10, p25: r.p25, p50: r.p50, p75: r.p75, p90: r.p90, you: r.you };
    row.append(elText("span", "", label), compare(spread, { hi: Math.max(r.p90, r.you) * 1.1 || 1, text: fmt(r.you) }), elText("b", "", `${fmt(r.you)} · median ${fmt(r.p50)}`));
    rows.append(row);
  }
  if (rows.children.length) box.append(rows);
  return box;
}
