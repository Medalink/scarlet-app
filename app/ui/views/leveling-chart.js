// Leveling: a chart with one slot per level, for bars, the curve the estimate uses and the peers' band.

import { niceTicks } from "../lib.js";

const WIDTH = 1000;
const PAD = 8;

/**
 * One slot per level from `first` to `last`. bars: [{level, value, kind: "full" | "partial" | "now"}]. line, median: [{level, value}].
 * band: [{level, lo, hi}]. `fmt` writes an axis value and `tipFor(level)` the hover text, "title|detail". Returns HTML.
 */
export function levelChart({ first, last, bars = [], line = [], median = [], band = [], series = [], fmt, tipFor, height = 240 }) {
  const levels = [];
  for (let l = first; l <= last; l++) levels.push(l);
  const n = levels.length;
  if (!n) return "";
  const slot = WIDTH / n;
  const all = [...bars.map((b) => b.value), ...line.map((p) => p.value), ...median.map((p) => p.value), ...band.map((p) => p.hi), ...series.flatMap((s) => s.points.map((p) => p.value))];
  const top = Math.max(...all, 1);
  const ticks = niceTicks(top, 4, 0);
  const yHi = ticks[ticks.length - 1] || 1;
  const plot = height - 2 * PAD;
  const Y = (v) => PAD + (1 - Math.min(v, yHi) / yHi) * plot;
  const cx = (level) => (level - first + 0.5) * slot;
  const path = (points) => points.map((p, i) => `${i ? "L" : "M"} ${cx(p.level).toFixed(1)} ${Y(p.value).toFixed(1)}`).join(" ");
  const grid = ticks.map((v) => `<line x1="0" x2="${WIDTH}" y1="${Y(v).toFixed(1)}" y2="${Y(v).toFixed(1)}" stroke="rgba(255,255,255,0.07)" vector-effect="non-scaling-stroke"/>`).join("");
  const labels = ticks.map((v) => `<span style="top:${((Y(v) / height) * 100).toFixed(2)}%">${fmt(v)}</span>`).join("");
  const sorted = [...band].sort((a, b) => a.level - b.level);
  const bandPath = sorted.length > 1 ? `<path d="${sorted.map((p, i) => `${i ? "L" : "M"} ${cx(p.level).toFixed(1)} ${Y(p.hi).toFixed(1)}`).join(" ")} ${[...sorted].reverse().map((p) => `L ${cx(p.level).toFixed(1)} ${Y(p.lo).toFixed(1)}`).join(" ")} Z" fill="rgba(255,255,255,0.07)"/>` : "";
  const opacity = { full: 1, partial: 0.35, now: 0.6 };
  const barMarks = bars
    .map((b) => {
      const y = Y(b.value);
      return `<rect x="${((b.level - first) * slot + slot * 0.2).toFixed(1)}" width="${(slot * 0.6).toFixed(1)}" y="${y.toFixed(1)}" height="${Math.max(0, height - PAD - y).toFixed(1)}" fill="var(--accent)" opacity="${opacity[b.kind] ?? 1}"/>`;
    })
    .join("");
  const medianLine = median.length > 1 ? `<path d="${path([...median].sort((a, b) => a.level - b.level))}" fill="none" stroke="var(--text)" stroke-width="1.5" stroke-dasharray="5 4" vector-effect="non-scaling-stroke"/>` : "";
  const curve = line.length > 1 ? `<path d="${path([...line].sort((a, b) => a.level - b.level))}" fill="none" stroke="var(--fg)" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>` : "";
  const lines = series
    .filter((s) => s.points.length > 1)
    .map((s) => `<path d="${path(s.points)}" fill="none" stroke="${s.color}" stroke-width="2" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>`)
    .join("");
  const hits = levels
    .map((l) => {
      const text = tipFor(l);
      return text ? `<rect class="lv-hit" x="${((l - first) * slot).toFixed(1)}" width="${slot.toFixed(1)}" y="0" height="${height}" fill="transparent" data-tip="${text.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;")}"/>` : "";
    })
    .join("");
  const every = Math.max(1, Math.ceil(n / 14));
  const xs = levels
    .filter((l, i) => i % every === 0)
    .map((l) => `<span style="left:${(((l - first + 0.5) / n) * 100).toFixed(2)}%">${l}</span>`)
    .join("");
  return `<div class="chart-wrap lv-chart">
    <div class="chart-frame">
      <div class="chart-y">${labels}</div>
      <div class="chart-plot">
        <svg viewBox="0 0 ${WIDTH} ${height}" preserveAspectRatio="none" class="chart" style="height:${height}px" role="img" aria-label="By level">
          ${grid}${bandPath}${barMarks}${medianLine}${curve}${lines}${hits}
        </svg>
      </div>
    </div>
    <div class="lv-x">${xs}</div>
  </div>`;
}
