// Components of DESIGN.md: the same drawn parts as the website and the addon, built from fills, lines and SVG paths.
// lib.js re-exports everything here.

import { el, elText, num, dur, displayName, money, moneyHtml } from "./lib.js";
import { GLYPHS, svg } from "./glyphs.js";
import { drawCrest } from "./crests.js";
import { BY_KEY } from "./feats-catalog.js";
import { counted } from "./motion.js";
import { CLASS_COLOR } from "./tiers.js";
import { clockTime, dayHeading, hourName, shortDay } from "./dates.js";
import { aroundRect } from "./around.js";

const HALF_MILE_YD = 880;
const YARDS_PER_MILE = 1760;

export const distanceHtml = (yd) => (yd < HALF_MILE_YD ? `${num(yd)}<small>yd</small>` : `${(yd / YARDS_PER_MILE).toFixed(1)}<small>mi</small>`);
export const distanceText = (yd) => (yd < HALF_MILE_YD ? `${num(yd)} yd` : `${(yd / YARDS_PER_MILE).toFixed(1)} mi`);

let tipEl = null;

/** The hover readout shared by every chart: "title|detail" at the pointer, or hidden with no text. */
export function tip(ev, text) {
  if (!tipEl) {
    tipEl = el("div", "sc-tip");
    document.body.append(tipEl);
  }
  if (!text) {
    tipEl.classList.remove("on");
    return;
  }
  const [a, b] = text.split("|");
  tipEl.replaceChildren(document.createTextNode(a), ...(b ? [elText("small", "", b)] : []));
  tipEl.classList.add("on");
  const w = tipEl.offsetWidth;
  tipEl.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, ev.clientX + 14))}px`;
  tipEl.style.top = `${ev.clientY + 16}px`;
}

let tipsWired = false;

/** Elements with a `data-tip` attribute show it on hover. */
export function wireTips() {
  if (tipsWired) return;
  tipsWired = true;
  const at = (ev) => ev.target.closest?.("[data-tip]");
  document.addEventListener("mouseover", (ev) => {
    const t = at(ev);
    if (t) tip(ev, t.dataset.tip);
  });
  document.addEventListener("mousemove", (ev) => {
    const t = at(ev);
    if (t && !t.closest("svg[data-own]")) tip(ev, t.dataset.tip);
  });
  document.addEventListener("mouseout", (ev) => {
    if (at(ev)) tip();
  });
}

const joined = (parts) => parts.filter((p) => p != null && p !== "").flatMap((p, i) => (i ? [" · ", p] : [p]));

/** A line made of text and nodes, `parts` told apart by a middle dot, so a note can hold a stamp that keeps itself current. */
export const noteLine = (cls, parts, tag = "span") => {
  const line = el(tag, cls);
  line.append(...joined([parts].flat()));
  return line;
};

/**
 * A stat tile: label, the number (HTML so a unit can sit in a `<small>`), one note line. `count` is `[n, format]`: the
 * number counts up from 0 to `n` when the page plays, `format(n)` giving its HTML. `note` is text, a node or a list of both.
 */
export function tile(label, value, note, { size = "", best = "", extra = null, count = null } = {}) {
  const t = el("div", "sc-tile");
  t.append(elText("span", "sc-label", label));
  const number = el("span", `sc-num${size ? ` sc-num-${size}` : ""}`, value);
  if (count) counted(number, ...count);
  t.append(number);
  if (note && !(Array.isArray(note) && !note.some(Boolean))) t.append(noteLine("sc-sub", note));
  if (extra) t.append(extra);
  if (best) t.append(elText("span", "best", best));
  return t;
}

/** Tiles on one hairline grid; a tile is never a separate card. A last row that falls short is filled by the last tile. */
export function fillRow(list, cols) {
  const loose = cols ? list.length % cols : 0;
  if (loose) list[list.length - 1].style.gridColumn = `span ${cols - loose + 1}`;
  return list;
}

/** Tiles on one hairline grid; a tile is never a separate card. */
export function tiles(list, cols = 4) {
  const g = el("div", "sc-grid");
  g.style.gridTemplateColumns = `repeat(${cols}, minmax(0, 1fr))`;
  g.append(...list);
  return g;
}

/** The progress ring: one arc filled clockwise from the top for `value` (0 to 1), `inner` in the middle. */
export function progressRing(value, { size = 120, color = "#ff2d55", inner = null } = {}) {
  const host = el("span", "sc-ring");
  host.style.width = host.style.height = `${size}px`;
  const root = svg("svg", { viewBox: "0 0 100 100", width: size, height: size });
  const share = Math.round(Math.max(0, Math.min(1, value)) * 10000) / 100;
  const sw = size < 60 ? 10 : 5;
  const r = 50 - sw / 2;
  root.append(svg("circle", { cx: 50, cy: 50, r, fill: "none", stroke: "rgba(255,255,255,0.10)", "stroke-width": sw }));
  if (share > 0) {
    root.append(svg("circle", {
      class: "arc", cx: 50, cy: 50, r, fill: "none", stroke: color, "stroke-width": sw, "stroke-linecap": "round",
      pathLength: 100, "stroke-dasharray": `${share} 100`, transform: "rotate(-90 50 50)",
    }));
  }
  host.append(root);
  if (inner) {
    const c = el("span", "sc-ring-in");
    c.append(inner);
    host.append(c);
  }
  return host;
}

/** A sparkline (a 2 px line with an end dot) or, with `form: "cols"`, columns with the newest in scarlet. */
export function spark(values, { w = 96, h = 26, form = "line", color = "#ff2d55" } = {}) {
  const max = Math.max(...values, 1);
  const root = svg("svg", { viewBox: `0 0 ${w} ${h}`, width: w, height: h, class: "sc-spark" });
  if (form === "cols") {
    const bw = (w - (values.length - 1) * 2) / values.length;
    values.forEach((x, i) =>
      root.append(
        svg("rect", {
          x: i * (bw + 2), y: h - Math.max(1, (x / max) * h), width: bw, height: Math.max(1, (x / max) * h),
          fill: i === values.length - 1 ? color : x ? "rgba(255,255,255,0.3)" : "rgba(255,255,255,0.1)",
        }),
      ),
    );
  } else if (values.length > 1) {
    const pts = values.map((x, i) => [(i / (values.length - 1)) * (w - 6) + 3, h - 3 - (x / max) * (h - 6)]);
    root.append(svg("polyline", { points: pts.map((p) => p.join(",")).join(" "), fill: "none", stroke: color, "stroke-width": 2, "stroke-linejoin": "round", "stroke-linecap": "round" }));
    const last = pts[pts.length - 1];
    root.append(svg("circle", { cx: last[0], cy: last[1], r: 3, fill: color, stroke: "#141416", "stroke-width": 2 }));
  }
  return root;
}

/** Stacked bar with its key. rows: [[label, value, cssVar, text?]], drawn in the order given with 2 px gaps. */
export function stack(rows, { key = true, h = 12 } = {}) {
  const host = el("div");
  const sum = rows.reduce((a, r) => a + r[1], 0) || 1;
  const bar = el("div", "sc-stack");
  bar.style.height = `${h}px`;
  const legend = el("div", "sc-key");
  for (const [label, value, c, text] of rows) {
    const i = el("i");
    i.style.flex = String(value);
    i.style.setProperty("--c", `var(${c})`);
    i.dataset.tip = `${label}|${text || num(value)} · ${Math.round((value / sum) * 100)}%`;
    bar.append(i);
    const k = el("span");
    k.style.setProperty("--c", `var(${c})`);
    k.append(`${label} `, elText("b", "", text || num(value)));
    legend.append(k);
  }
  host.append(bar);
  if (key) host.append(legend);
  return host;
}

/** The design's bar list: label left, value right, a 4 px bar under both. rows: [[label, value, text?, cssVar?]]. */
export function bars(rows) {
  const host = el("div", "sc-bars");
  const max = Math.max(...rows.map((r) => r[1]), 1);
  rows.forEach(([label, value, text, c], n) => {
    const row = el("div", "row");
    const i = el("i");
    i.style.setProperty("--w", `${(value / max) * 100}%`);
    i.style.setProperty("--n", String(n));
    if (c) i.style.setProperty("--c", `var(${c})`);
    row.append(elText("span", "", label), elText("b", "", text ?? num(value)), i);
    host.append(row);
  });
  return host;
}

/**
 * The compare strip: a hairline axis, the 10th to 90th percentile as a thin band, the middle half as a thick one, the
 * median tick and your scarlet diamond. `spread` is `{ p10, p25, p50, p75, p90, you }`; the axis runs `lo` to `hi`.
 */
export function compare(spread, { lo = 0, hi, name = "You", text } = {}) {
  const top = hi ?? (Math.max(spread.p90, spread.you) * 1.1 || 1);
  const x = (v) => `${Math.max(0, Math.min(100, ((v - lo) / (top - lo)) * 100))}%`;
  const w = (a, b) => `${Math.max(0, ((b - a) / (top - lo)) * 100)}%`;
  const mk = (cls, left, width) => {
    const e = el("span", cls);
    e.style.left = left;
    if (width) e.style.width = width;
    return e;
  };
  const host = el("span", "sc-cmp");
  host.append(mk("axis", 0), mk("wide", x(spread.p10), w(spread.p10, spread.p90)), mk("mid", x(spread.p25), w(spread.p25, spread.p75)), mk("med", x(spread.p50)), mk("you", x(spread.you)));
  host.dataset.tip = `${name}: ${text ?? spread.you}|Middle half ${spread.p25} to ${spread.p75} · median ${spread.p50}`;
  return host;
}

/**
 * Progress to a ceiling: the name and `value / cap` over a bar that fills, and under it the share and `eta` when given.
 * `size: "lg"` makes the figure a headline. A bar at its cap reads "Max", or `doneText`. `count` is off for a list of many.
 * `format(n)` gives the figure's HTML, so money can show as coins.
 */
export function goal(value, cap, { label = "", eta = "", size = "", color = "", note = "", count = true, format = num, doneText = "Max" } = {}) {
  const share = cap > 0 ? Math.max(0, Math.min(1, value / cap)) : 0;
  const done = cap > 0 && value >= cap;
  const box = el("div", `sc-goal${size ? ` ${size}` : ""}${done ? " done" : ""}`);
  const head = el("div", "sg-h");
  const figure = el("span", "sg-n");
  const now = el("b", "", format(value));
  if (count) counted(now, value, format);
  figure.append(now, el("em", "", ` / ${format(cap)}`));
  head.append(elText("span", "sg-l", label), figure);
  const track = el("div", "sg-t");
  const fill = el("i");
  fill.style.setProperty("--w", `${share * 100}%`);
  if (color) fill.style.setProperty("--c", color);
  track.append(fill);
  const foot = el("div", "sg-f");
  foot.append(elText("span", "", done ? doneText : `${Math.floor(share * 100)}%`), noteLine("", [note, eta]));
  box.append(head, track, foot);
  return box;
}

/**
 * A rate per hour played as a headline over the compare strip of the character's own history. `spread` is
 * `{ p10, p25, p50, p75, p90 }` or null: with null the strip is replaced by why there is none (`qualifies` false: the
 * session is under 15 minutes; else `peers` of the 3 needed). `peak` is the best of the history, `{ value, from }`;
 * `total` is the line under the rate. `band` is `[low, high]`, the levels the history was drawn from, which every
 * mention of a best then names; `record` is the all-time best when it is higher, `{ value, level, href }`.
 * `format(v)` gives HTML, `text(v)` plain text for the strip's hover. `noun` names what is compared when there are too few.
 */
export function pace(rate, spread, { label, unit = "an hour", total = "", format = num, text = (v) => num(v), best = false, newBest = false, peak = null, peers = 0, qualifies = true, band = null, record = null, onOpen = null, noun = "sessions" } = {}) {
  const t = el("div", "sc-tile sc-pace");
  const head = el("div", "sg-h");
  head.append(elText("span", "sc-label", label));
  const levels = band ? `levels ${band[0]}–${band[1]}` : "";
  const scope = levels ? ` for ${levels}` : "";
  const flag = best && newBest ? `New best${scope}` : newBest ? `Best when set${scope}` : best ? `Best${scope}` : "";
  if (flag) head.append(elText("span", `best${best && newBest ? " new" : ""}`, flag));
  const number = el("span", "sc-num sc-num-xl", `${format(rate)}<small>${unit}</small>`);
  counted(number, rate, (v) => `${format(v)}<small>${unit}</small>`);
  t.append(head, number);
  if (total) t.append(elText("span", "sc-sub", total));
  if (spread) {
    const tenth = (v) => Math.round(v * 10) / 10;
    const you = tenth(rate);
    const rounded = Object.fromEntries(Object.entries(spread).map(([k, v]) => [k, tenth(v)]));
    const lo = Math.min(0, rounded.p10, you);
    const top = Math.max(rounded.p90, you, 0);
    t.append(compare({ ...rounded, you }, { lo, hi: lo + (top - lo) * 1.08 || 1, name: label, text: text(rate) }));
    t.append(elText("span", "sc-sub", `Middle half ${text(spread.p25)} to ${text(spread.p75)} · median ${text(spread.p50)}`));
  } else {
    t.append(elText("span", "sc-sub", qualifies ? `${peers} of 3 ${noun} to compare` : "Under 15 minutes"));
  }
  if (peak && !best && (spread || peak.value > rate)) t.append(elText("span", "sc-sub", `Best${levels ? ` at ${levels}` : ""}: ${text(peak.value)} · ${shortDay(peak.from)}`));
  if (record) {
    const line = elText(record.href ? "a" : "span", "sc-sub sc-pace-record", `Record ${text(record.value)} · level ${record.level}`);
    if (record.href) line.href = record.href;
    if (record.href && onOpen) line.onclick = onOpen;
    t.append(line);
  }
  return t;
}

/** The show-off tile: the label, the value, the date it was set, and a link to that session. */
export function record(label, value, when, href, { count = null, note = "", onOpen = null } = {}) {
  const t = tile(label, value, [when, note], { size: "xl", count });
  if (!href) return t;
  const a = el("a", "sc-tile sc-record");
  a.href = href;
  if (onOpen) a.onclick = onOpen;
  a.append(...t.childNodes);
  return a;
}

const clockOf = (sec) => clockTime(sec * 1000);

/**
 * The session strip: zones in order, XP per bucket, combat, moments and the clock. Drawn from the recap's `buckets`,
 * `zones`, `levels` and `moments`; `compact` drops the clock row and the labels, as on session cards.
 */
export function strip(r, { compact = false } = {}) {
  const W = compact ? 1200 : 960;
  const secs = r.buckets.secs || 300;
  const xp = r.buckets.xp;
  const spanS = Math.max(r.end - r.start, 1);
  const x = (s) => (s / spanS) * W;
  const inside = (px, half) => Math.max(half, Math.min(W - half, px));
  const reach = (i) => Math.max(0, Math.min(secs, spanS - i * secs));
  const zh = compact ? 8 : 20;
  const ph = compact ? 24 : 46;
  const py = zh + 6;
  const cy = py + ph + 4;
  const ey = cy + 11;
  const marked = r.moments.length > 0 || r.levels.length > 0;
  const H = compact && !marked ? cy + 8 : ey + (compact ? 18 : 22) + (compact ? 0 : 16);
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", class: "sc-svg", "data-own": "" });
  root.style.aspectRatio = `${W} / ${H}`;
  r.zones.forEach((z, i) => {
    const x0 = x(z.at);
    const wd = x(z.at + z.secs) - x0;
    root.append(svg("rect", { class: "st-zone", x: x0 + (i ? 1 : 0), y: 0, width: Math.max(1, wd - (i ? 1 : 0)), height: zh, fill: i % 2 ? "rgba(255,255,255,0.07)" : "rgba(255,255,255,0.12)" }));
    if (!compact && wd > z.name.length * 6.4 + 12) {
      const t = svg("text", { x: x0 + 7, y: zh / 2 + 4, class: "strong st-late" });
      t.textContent = z.name;
      root.append(t);
    }
  });
  const max = Math.max(...xp, 1);
  xp.forEach((v, i) => {
    if (!reach(i)) return;
    const h = Math.max(1, (v / max) * ph);
    const gap = reach(i) < secs ? 0 : 1;
    root.append(svg("rect", { class: "st-xp", style: `--i:${i}`, x: x(i * secs) + gap, y: py + ph - h, width: Math.max(1, x(reach(i)) - gap * 2), height: h, fill: v === max ? "#ff2d55" : "rgba(255,45,85,0.62)" }));
  });
  root.append(svg("rect", { x: 0, y: py + ph, width: W, height: 1, fill: "rgba(255,255,255,0.13)" }));
  r.buckets.combat.forEach((c, i) => {
    if (c > 0 && reach(i)) root.append(svg("rect", { class: "st-combat", style: `--i:${i}`, x: x(i * secs), y: cy, width: Math.max(1.5, x(reach(i)) * Math.min(1, c / reach(i))), height: 3, fill: "#c0102e" }));
  });
  for (const lv of r.levels) {
    const ex = inside(x(lv.at), 6);
    root.append(svg("rect", { class: "st-late", x: ex - 0.5, y: 0, width: 1, height: ey + 4, fill: "rgba(240,241,243,0.45)" }));
    root.append(svg("rect", { class: "st-late", x: ex - 5, y: ey + 3, width: 10, height: 10, fill: "#f0f1f3", transform: `rotate(45 ${ex} ${ey + 8})` }));
    if (!compact) {
      const t = svg("text", { x: ex + 11, y: ey + 12, class: "strong st-late" });
      t.textContent = String(lv.level);
      root.append(t);
    }
  }
  for (const m of r.moments) {
    const ex = inside(x(m.at), 9);
    if (m.kind === "death") {
      const g = svg("g", { class: "st-late", transform: `translate(${ex - 7} ${ey + 1}) scale(0.6)`, fill: "none", stroke: "#f0f1f3", "stroke-width": 2.2, "stroke-linecap": "round", "stroke-linejoin": "round" });
      g.innerHTML = GLYPHS.deaths;
      root.append(g);
    } else if (m.kind === "feat") {
      const cat = BY_KEY.get(m.feat);
      const host = document.createElement("span");
      Object.assign(host.dataset, { crest: cat?.glyph ?? "kills", scope: cat?.crest ?? "character", tier: m.tier || 2, size: 18, progress: 0, label: "" });
      drawCrest(host);
      const mark = host.firstChild;
      mark.setAttribute("x", String(ex - 9));
      mark.setAttribute("y", String(ey - 1));
      mark.classList.add("st-late");
      root.append(mark);
    } else {
      root.append(svg("rect", { class: "st-late", x: ex - 1.5, y: ey + 6.5, width: 3, height: 3, fill: "#8a8a93" }));
    }
  }
  if (!compact) {
    const lab = (s, text, anchor) => {
      const t = svg("text", { x: x(s), y: H - 2, "text-anchor": anchor || "middle" });
      t.textContent = text;
      root.append(t);
    };
    lab(0, clockOf(r.start), "start");
    lab(spanS, clockOf(r.start + spanS), "end");
    const next = new Date(r.start * 1000);
    next.setMinutes(0, 0, 0);
    next.setHours(next.getHours() + 1);
    for (let t = next.getTime() / 1000; t < r.start + spanS - 480; t += 3600) {
      if (t - r.start > 840) lab(t - r.start, hourName(t * 1000));
    }
  }
  const cross = svg("rect", { x: -9, y: 0, width: 1, height: ey + 20, fill: "#f0f1f3", opacity: 0.5 });
  root.append(cross);
  root.addEventListener("mousemove", (ev) => {
    const b = root.getBoundingClientRect();
    const mx = ((ev.clientX - b.left) / b.width) * W;
    const s = Math.max(0, Math.min(spanS, (mx / W) * spanS));
    cross.setAttribute("x", String(x(s)));
    const zone = [...r.zones].reverse().find((z) => z.at <= s)?.name ?? r.zone;
    const near = [...r.moments, ...r.levels.map((l) => ({ at: l.at, text: `Level ${l.level} reached` }))].find((m) => Math.abs(m.at - s) < spanS / 90 && m.text);
    const i = Math.min(xp.length - 1, Math.floor(s / secs));
    tip(ev, `${clockOf(r.start + s)} · ${zone}|${near ? near.text : `${num(xp[i] ?? 0)} XP in ${dur(reach(i) || secs)}`}`);
  });
  root.addEventListener("mouseleave", () => {
    cross.setAttribute("x", "-9");
    tip();
  });
  return root;
}

let routes = 0;

/**
 * The recorded path on a hairline grid: scarlet, newest brightest, flights dashed violet, a start ring, an end diamond
 * and a diamond at each level. With `reveal` the path draws itself start to end when the page plays. `route.sheet` is
 * the shape the addon reads: x, y pairs with the long side at 1000 and y up, `aspect` (width over height), `breaks`
 * (the 1-based point where each leg after the first starts) and `air` (true at a point reached by a flight). With
 * `art` (`map => Promise<{ href, around, dark } | null>`: the address of the map's picture, of the picture of the land
 * around it or null, and whether it is the shipped dark sheet) and `sheet.map` and `sheet.frame` (the part of the map's
 * picture the sheet shows, as fractions of it), the map's picture is drawn behind the path. With `around` the land
 * around the picture is drawn under it, wherever the card reaches past it.
 */
export function routeCard(route, { levels = [], height = 356, reveal = false, art = null, around = false } = {}) {
  const W = 640;
  const H = height;
  const root = svg("svg", { viewBox: `0 0 ${W} ${H}`, width: "100%", class: "sc-svg", preserveAspectRatio: "xMidYMid slice" });
  root.style.height = `${H}px`;
  const backdrop = svg("g", { class: "rt-art" });
  root.append(backdrop);
  for (let gx = 40; gx < W; gx += 40) root.append(svg("rect", { x: gx, y: 0, width: 1, height: H, fill: "rgba(255,255,255,0.035)" }));
  for (let gy = 40; gy < H; gy += 40) root.append(svg("rect", { x: 0, y: gy, width: W, height: 1, fill: "rgba(255,255,255,0.035)" }));
  const sheet = route?.sheet;
  if (!sheet || sheet.points.length < 4) return root;
  const pad = 34;
  const aspect = sheet.aspect || 1;
  const boxW = Math.min(W - 2 * pad, (H - 2 * pad) * aspect);
  const boxH = boxW / aspect;
  const ox = (W - boxW) / 2;
  const oy = (H - boxH) / 2;
  const unit = boxW / (aspect >= 1 ? 1000 : 1000 * aspect);
  const [fx0, fy0, fx1, fy1] = sheet.frame ?? [];
  if (art && sheet.map && fx1 > fx0 && fy1 > fy0) {
    const fullW = boxW / (fx1 - fx0);
    const fullH = boxH / (fy1 - fy0);
    art(sheet.map)
      .then((found) => {
        if (!found) return;
        placeArt(backdrop, found, { x: ox - fx0 * fullW, y: oy - fy0 * fullH, width: fullW, height: fullH }, sheet.map, around);
      })
      .catch(() => {});
  }
  drawPath(root, sheet, { ox, oy, boxH, unit, levels, mask: reveal ? [W, H] : null });
  return root;
}

function placeArt(backdrop, found, rect, map, around) {
  if (around && found.around) {
    const a = aroundRect(rect);
    backdrop.append(svg("image", { href: found.around, x: a.x, y: a.y, width: a.width, height: a.height, preserveAspectRatio: "none", "data-around": map }));
  }
  backdrop.append(svg("image", { href: found.href, ...rect, preserveAspectRatio: "none", "data-map": map }));
}

function drawPath(root, sheet, { ox, oy, boxH, unit, levels, k = 1, mask = null }) {
  const pts = [];
  for (let i = 0; i + 1 < sheet.points.length; i += 2) pts.push([ox + sheet.points[i] * unit, oy + boxH - sheet.points[i + 1] * unit]);
  const starts = new Set((sheet.breaks ?? []).map((b) => b - 1));
  const air = sheet.air ?? [];
  const runs = [];
  for (let i = 1; i < pts.length; i++) {
    if (starts.has(i)) continue;
    const flown = Boolean(air[i]);
    const run = runs[runs.length - 1];
    if (run && run.flown === flown && run.end === i - 1) {
      run.pts.push(pts[i]);
      run.end = i;
    } else {
      runs.push({ flown, pts: [pts[i - 1], pts[i]], end: i });
    }
  }
  const step = Math.max(2, Math.ceil(pts.length / 6));
  const line = svg("g", { class: "rt-line" });
  if (mask) {
    const id = `rt-reveal-${++routes}`;
    const path = svg("path", { class: "rt-reveal", d: `M${pts.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join(" L")}`, pathLength: 1, fill: "none", stroke: "#fff", "stroke-width": 16 * k, "stroke-linecap": "round", "stroke-linejoin": "round" });
    root.append(svg("defs", {}, svg("mask", { id, maskUnits: "userSpaceOnUse", x: 0, y: 0, width: mask[0], height: mask[1] }, path)));
    line.setAttribute("mask", `url(#${id})`);
  }
  root.append(line);
  const glow = svg("g", { opacity: 0.3, style: `filter:blur(${(6 * k).toFixed(2)}px)` });
  const casing = svg("g", { opacity: 0.85 });
  const cores = svg("g", {});
  line.append(glow, casing, cores);
  const underlay = (group, seg, flown, stroke, width) => {
    group.append(svg("path", {
      d: `M${seg.map((p) => p.map((n) => n.toFixed(1)).join(" ")).join(" L")}`, fill: "none", stroke, "stroke-width": width * k,
      "stroke-dasharray": flown ? `${5 * k} ${5 * k}` : null, "stroke-linejoin": "round", "stroke-linecap": "round",
    }));
  };
  for (const run of runs) {
    const size = run.flown ? run.pts.length : step;
    for (let at = 0; at < run.pts.length - 1; at += size - 1) {
      const seg = run.pts.slice(at, at + size);
      const age = (run.end - run.pts.length + 1 + at + seg.length - 1) / Math.max(1, pts.length - 1);
      underlay(glow, seg, run.flown, run.flown ? "#9a7df2" : "#ff2d55", 14);
      underlay(casing, seg, run.flown, "#141416", 4.4);
      cores.append(
        svg("polyline", {
          points: seg.map((p) => p.map((n) => n.toFixed(1)).join(",")).join(" "), fill: "none",
          stroke: run.flown ? "#9a7df2" : "#ff2d55", "stroke-width": (run.flown ? 1.6 : 2) * k, "stroke-dasharray": run.flown ? `${5 * k} ${5 * k}` : null,
          "stroke-linejoin": "round", "stroke-linecap": "round", opacity: Math.min(1, 0.38 + age * 0.62),
        }),
      );
    }
  }
  const first = pts[0];
  const last = pts[pts.length - 1];
  root.append(svg("circle", { cx: first[0], cy: first[1], r: 4.5 * k, fill: "#141416", stroke: "#f0f1f3", "stroke-width": 1.8 * k }));
  for (const lv of levels) {
    const p = pts[Math.min(pts.length - 1, Math.round(lv.frac * (pts.length - 1)))];
    root.append(svg("rect", { class: "rt-level", style: `--at:${lv.frac.toFixed(3)}`, x: p[0] - 4.5 * k, y: p[1] - 4.5 * k, width: 9 * k, height: 9 * k, fill: "#f0f1f3", stroke: "#141416", "stroke-width": 1.5 * k, transform: `rotate(45 ${p[0]} ${p[1]})` }));
  }
  root.append(svg("rect", { class: "rt-end", x: last[0] - 5.5 * k, y: last[1] - 5.5 * k, width: 11 * k, height: 11 * k, fill: "#ff2d55", stroke: "#141416", "stroke-width": 2 * k, transform: `rotate(45 ${last[0]} ${last[1]})` }));
}

const ZONE_LABEL_STRIP = 26;

/**
 * A map's picture with a route on it for a card of the sessions list, cropped tight to the route, which stays clear of
 * the strip along the bottom where the card writes the zone. A `map` with no points is the whole sheet, cropped to
 * cover the band, with no route on it. `map` is what
 * `session_extras` answers (`sheet` fields plus `levels`, each level-up as a fraction of the session); `art` is as in
 * `routeCard`. `size` is the width and height the card shows it at, to keep the marks at their size on screen.
 * With `around` and a shipped dark sheet that has a sheet of the land around it, the view has the card's own shape, is
 * centred on the route and stays inside that land, so the card has no blank side; it is drawn once both pictures are
 * in, so it does not jump. Other art, and a card with no art, are cropped to the route as before.
 * With `around`, the card never zooms in past the art's own pixels: a sheet pixel covers at most one screen pixel at
 * `size`, so a short route shows more of the land around it, kept on the map's own sheet, and the view never grows past
 * the whole sheet, so small art still fills the card.
 */
export function routeBand(map, { art = null, around = false, size = [270, 120] } = {}) {
  const root = svg("svg", { preserveAspectRatio: "xMidYMid meet", class: "sb-route" });
  const backdrop = svg("g", { class: "rt-art" });
  root.append(backdrop);
  if (!map?.points) return root;
  const [fx0, fy0, fx1, fy1] = map.frame ?? [];
  if (around && art && map.map && fx1 > fx0 && fy1 > fy0 && map.points.length >= 4) {
    art(map.map)
      .catch(() => null)
      .then((found) => (found?.dark && found.around ? filledBand(root, backdrop, map, found, size) : plainBand(root, backdrop, map, { found, size })));
    return root;
  }
  plainBand(root, backdrop, map, { art, size });
  return root;
}

const within = (at, len, lo, span) => (len >= span ? lo + (span - len) / 2 : Math.min(Math.max(at, lo), lo + span - len));

function sharpestZoom(found, sheet, root, [w, h]) {
  if (!found?.width) return 0;
  const box = root.getBoundingClientRect();
  const shown = box.width && box.height ? Math.max(1, box.width / w, box.height / h) : 1;
  return Math.min((sheet.width / found.width) * shown, sheet.width / w, sheet.height / h);
}

function keepRouteIn(lo, hi, sheetLo, sheetHi, reachLo = -Infinity, reachHi = Infinity) {
  const from = Math.max(reachLo, Math.min(sheetLo, lo));
  const to = Math.min(reachHi, Math.max(sheetHi, hi));
  return [from, to - from];
}

function filledBand(root, backdrop, map, found, size) {
  const aspect = map.aspect || 1;
  const boxW = aspect >= 1 ? 1000 : 1000 * aspect;
  const boxH = boxW / aspect;
  const [fx0, fy0, fx1, fy1] = map.frame;
  const sheet = { x: (-fx0 * boxW) / (fx1 - fx0), y: (-fy0 * boxH) / (fy1 - fy0), width: boxW / (fx1 - fx0), height: boxH / (fy1 - fy0) };
  const reach = aroundRect(sheet);
  const xs = [];
  const ys = [];
  for (let i = 0; i + 1 < map.points.length; i += 2) {
    xs.push(map.points[i]);
    ys.push(boxH - map.points[i + 1]);
  }
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const pad = 46;
  const [cw, ch] = size;
  const rim = 9;
  const room = ch - ZONE_LABEL_STRIP;
  const fit = Math.max((x1 - x0 + 2 * pad) / cw, (y1 - y0 + 2 * pad) / room, (x1 - x0) / (cw - 2 * rim), (y1 - y0) / (room - 2 * rim));
  const k = Math.max(fit, sharpestZoom(found, sheet, root, size));
  const vw = k * cw;
  const vh = k * ch;
  const zoomedOut = k > fit;
  const [bx, bw] = zoomedOut ? keepRouteIn(x0 - pad, x1 + pad, sheet.x, sheet.x + sheet.width, reach.x, reach.x + reach.width) : [reach.x, reach.width];
  const [by, bh] = zoomedOut ? keepRouteIn(y0 - pad, y1 + pad, sheet.y, sheet.y + sheet.height, reach.y, reach.y + reach.height) : [reach.y, reach.height];
  const vx = within((x0 + x1) / 2 - vw / 2, vw, bx, bw);
  const aboveStrip = vh - ZONE_LABEL_STRIP * k;
  const routeMeetsStrip = y1 - aboveStrip;
  const lowestInsideArt = by + bh - vh;
  const centred = within((y0 + y1) / 2 - aboveStrip / 2, vh, by, bh);
  const vy = Math.max(centred, Math.min(routeMeetsStrip + rim * k, Math.max(lowestInsideArt, routeMeetsStrip)));
  root.setAttribute("preserveAspectRatio", "xMidYMid slice");
  root.setAttribute("viewBox", `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`);
  placeArt(backdrop, found, sheet, map.map, true);
  drawPath(root, map, { ox: 0, oy: 0, boxH, unit: 1, levels: (map.levels ?? []).map((frac) => ({ frac })), k });
}

function plainBand(root, backdrop, map, { art = null, found = null, size }) {
  const aspect = map.aspect || 1;
  const boxW = aspect >= 1 ? 1000 : 1000 * aspect;
  const boxH = boxW / aspect;
  const [fx0, fy0, fx1, fy1] = map.frame ?? [];
  const framed = Boolean(map.map) && fx1 > fx0 && fy1 > fy0;
  const full = framed ? { x: (-fx0 * boxW) / (fx1 - fx0), y: (-fy0 * boxH) / (fy1 - fy0), width: boxW / (fx1 - fx0), height: boxH / (fy1 - fy0) } : null;
  let k = 1;
  if (map.points.length === 0) {
    root.setAttribute("preserveAspectRatio", "xMidYMid slice");
    root.setAttribute("viewBox", `0 0 ${boxW.toFixed(1)} ${boxH.toFixed(1)}`);
  } else if (map.points.length < 4) {
    return;
  } else {
    const pad = 46;
    const xs = [];
    const ys = [];
    for (let i = 0; i + 1 < map.points.length; i += 2) {
      xs.push(map.points[i]);
      ys.push(boxH - map.points[i + 1]);
    }
    let vx = Math.max(-pad, Math.min(...xs) - pad);
    let vy = Math.max(-pad, Math.min(...ys) - pad);
    let vw = Math.min(boxW + pad, Math.max(...xs) + pad) - vx;
    let routeH = Math.min(boxH + pad, Math.max(...ys) + pad) - vy;
    const room = size[1] - ZONE_LABEL_STRIP;
    const fit = Math.max(vw / size[0], routeH / room);
    k = Math.max(fit, full ? sharpestZoom(found, full, root, size) : 0);
    if (k > fit) {
      const [bx, bw] = keepRouteIn(vx, vx + vw, full.x, full.x + full.width);
      const [by, bh] = keepRouteIn(vy, vy + routeH, full.y, full.y + full.height);
      vx = within(vx + vw / 2 - (k * size[0]) / 2, k * size[0], bx, bw);
      vy = within(vy + routeH / 2 - (k * room) / 2, k * room, by, bh);
      vw = k * size[0];
      routeH = k * room;
    }
    const vh = routeH + ZONE_LABEL_STRIP * k;
    root.setAttribute("viewBox", `${vx.toFixed(1)} ${vy.toFixed(1)} ${vw.toFixed(1)} ${vh.toFixed(1)}`);
  }
  if (found && full) placeArt(backdrop, found, full, map.map, false);
  else if (art && full) {
    art(map.map)
      .then((got) => {
        if (got) placeArt(backdrop, got, full, map.map, false);
      })
      .catch(() => {});
  }
  if (map.points.length) drawPath(root, map, { ox: 0, oy: 0, boxH, unit: 1, levels: (map.levels ?? []).map((frac) => ({ frac })), k });
}

/**
 * A collection row: the name, `6 of 11`, then every feat as a crest at 48 with its name. `draw.crest(feat)` draws one; `onPick(feat)` runs on a click.
 */
export function collectionRow(name, feats, { draw, onPick = null, picked = null, all = feats }) {
  const row = el("section", "sc-coll");
  const earned = all.filter((f) => f.tier > 0).length;
  const head = el("div");
  head.append(elText("h3", "sc-coll-h", name));
  const n = el("p", "sc-coll-n");
  n.append(`${earned} of ${all.length}`);
  head.append(n);
  const wall = el("ul", "sc-wall");
  for (const f of feats) {
    const li = el("li", `t${f.tier}${picked === f.key ? " on" : ""}`);
    const btn = el("button", "sc-wall-b");
    btn.type = "button";
    btn.title = `${f.name}${f.counted ? `: ${f.counted}` : ""}`;
    btn.append(draw.crest(f), elText("span", "", f.name));
    const note = draw.note?.(f);
    if (note) btn.append(elText("small", "sc-wall-note", note));
    if (onPick) btn.onclick = () => onPick(f);
    li.append(btn);
    wall.append(li);
  }
  row.append(head, wall);
  return row;
}

/**
 * A session card: date line, the title, the compact strip, one line of totals and a chip for each feat earned.
 * `onOpen` makes the whole card a link. `live` ends the time range on "now"; `others` are more characters in the card.
 */
export function sessionCard(r, { onOpen = null, who = true, chip = null, live = false, others = [] } = {}) {
  const card = el(onOpen ? "a" : "div", "sc-session");
  if (onOpen) {
    card.href = "#";
    card.onclick = (e) => {
      e.preventDefault();
      onOpen();
    };
  }
  const head = el("p", "sc-session-d");
  if (who) {
    const dot = el("i", "dot");
    dot.style.background = CLASS_COLOR[r.class] ?? "var(--muted)";
    head.append(dot, elText("b", "", [r.character, ...others].map(displayName).join(", ")), " · ");
  }
  head.append(`${dayHeading(r.start * 1000)} · ${clockOf(r.start)} to ${live ? "now" : clockOf(r.end)}`);
  card.append(head, elText("h3", "sc-session-t", r.title.text));
  if (r.buckets?.xp?.length) card.append(strip(r, { compact: true }));
  const parts = [dur(r.played)];
  const count = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
  if (r.counters?.kills) parts.push(count(r.counters.kills, "kill", "kills"));
  if (r.counters?.quests) parts.push(count(r.counters.quests, "quest", "quests"));
  const xp = Object.values(r.xp).reduce((a, v) => a + v, 0);
  const deaths = (r.moments ?? []).filter((m) => m.kind === "death").length;
  if (deaths) parts.push(count(deaths, "death", "deaths"));
  if (xp) parts.push(`${num(xp)} XP`);
  if (xp && r.played >= 900) parts.push(`${num(xp / (r.played / 3600))} XP an hour`);
  const later = (r.sold_later?.auction ?? 0) + (r.sold_later?.vendor ?? 0);
  if (later) parts.push(`${money(later)} sold later`);
  card.append(elText("p", "sc-session-n", parts.join(" · ")));
  if (chip && r.feats?.earned?.length) {
    const row = el("div", "sc-session-f");
    for (const f of r.feats.earned) row.append(chip(f));
    card.append(row);
  }
  return card;
}

const levelText = ([from, to]) => (from === to ? String(from) : `${from} to ${to}`);
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const classDot = (cls) => {
  const dot = el("i", "sb-dot");
  dot.style.background = CLASS_COLOR[cls] ?? "var(--muted)";
  return dot;
};

const rateText = (rate) => (rate.kind === "gold" ? `${money(rate.perHour)} an hour` : `${num(rate.perHour)} XP an hour`);

function rateBlock(rate, bars) {
  const box = el("div", "sb-rate");
  if (!rate) return box;
  box.append(el("b", "", rate.kind === "gold" ? moneyHtml(rate.perHour) : num(rate.perHour)), elText("span", "", rate.kind === "gold" ? "gold an hour" : "XP an hour"));
  const top = Math.max(0, ...bars);
  if (bars.length && top > 0) {
    const w = 190;
    const h = 30;
    const step = w / bars.length;
    const root = svg("svg", { viewBox: `0 0 ${w} ${h}`, preserveAspectRatio: "none", class: "sb-cols" });
    bars.forEach((v, i) => {
      const bh = Math.max(1.5, (v / top) * h);
      root.append(svg("rect", { class: `sb-col${rate.kind === "gold" ? " gold" : ""}${v ? "" : " zero"}`, x: (i * step).toFixed(1), y: (h - bh).toFixed(1), width: (step - 2).toFixed(1), height: bh.toFixed(1) }));
    });
    box.append(root);
  }
  return box;
}

/**
 * A session card with the map of its route as a band: date line, title, the characters with their levels, one line of
 * totals, the players grouped with them and the rate on the right. `card` is a row of `session_cards`; `extras` is its
 * entry of `session_extras` (`null` draws the card without the route, the cast and the mates). `hero` makes it taller;
 * `art` is as in `routeCard`; `who` shows the character names; `onOpen` makes the whole card a link.
 */
export function sessionBand(card, extras, { hero = false, who = true, onOpen = null, art = null, around = false } = {}) {
  const r = card.recap;
  const root = el(onOpen ? "a" : "div", `sb${hero ? " hero" : ""}`);
  if (onOpen) {
    root.href = "#";
    root.onclick = (e) => {
      e.preventDefault();
      onOpen();
    };
  }
  const zones = new Set((r.zones ?? []).map((z) => z.name));
  const more = Math.max(0, zones.size - 1);
  const map = el("div", "sb-map");
  map.append(routeBand(extras?.map ?? null, { art, around, size: hero ? [350, 212] : [270, 108] }));
  const zone = elText("span", "sb-zone", r.zone);
  if (more) zone.append(elText("i", "", `+${more} ${more === 1 ? "zone" : "zones"}`));
  map.append(zone);

  const cast = extras?.cast?.length ? extras.cast : [{ name: r.character, class: r.class, level: r.level, played: r.played, rate: null }];
  const lead = cast[0].rate ?? null;
  const when = elText("p", "sb-when", `${dayHeading(r.start * 1000)} · ${clockOf(r.start)} to ${card.live ? "now" : clockOf(r.end)} · ${dur(r.played)}`);
  const chars = el("div", "sb-chars");
  cast.forEach((c, i) => {
    const row = el("span");
    row.append(classDot(c.class));
    if (who || cast.length > 1) row.append(elText("b", "", displayName(c.name)), " ");
    row.append(levelText(c.level));
    if (cast.length > 1) row.append(` · ${dur(c.played)}`);
    if (i > 0 && c.rate) row.append(" · ", elText("em", "", rateText(c.rate)));
    chars.append(row);
  });

  const c = r.counters ?? {};
  const deaths = (r.moments ?? []).filter((m) => m.kind === "death").length;
  const parts = [];
  if (c.kills) parts.push(plural(c.kills, "kill", "kills"));
  if (c.quests) parts.push(plural(c.quests, "quest", "quests"));
  if (r.runs) parts.push(plural(r.runs, "dungeon run", "dungeon runs"));
  if (deaths) parts.push(plural(deaths, "death", "deaths"));
  if (lead?.kind === "gold" && c.earned) parts.push(`${money(c.earned)} earned`);
  if (lead?.kind === "gold" && c.spent) parts.push(`${money(c.spent)} spent`);
  const later = (r.sold_later?.auction ?? 0) + (r.sold_later?.vendor ?? 0);
  if (later) parts.push(`${money(later)} sold later`);
  const line = el("div", "sb-line");
  line.append(chars);
  if (parts.length) line.append(elText("p", "sb-totals", parts.join(" · ")));

  const body = el("div", "sb-body");
  body.append(when, elText("h3", "sb-title", r.title.text), line);
  const mates = extras?.mates;
  if (mates?.top?.length) {
    const row = el("p", "sb-with");
    row.append(elText("em", "", "With"));
    for (const m of mates.top) {
      const item = el("span");
      item.append(classDot(m.class), displayName(m.name));
      const tag = [m.friend ? "Friend" : "", m.guild ? "Guild" : ""].filter(Boolean).join(", ");
      if (tag) item.title = tag;
      row.append(item);
    }
    if (mates.more > 0) row.append(elText("em", "", `+${mates.more} more`));
    body.append(row);
  }
  const bars = !hero ? [] : lead?.kind === "gold" ? (extras?.gold ?? []) : (r.buckets?.xp ?? []);
  root.append(map, body, rateBlock(lead, bars));
  return root;
}

/** One hairline row: a sentence and one quiet button. Never a modal. */
export function linkRow(text, label, onClick, { hide = null } = {}) {
  const row = el("div", "sc-link");
  row.append(elText("span", "", text));
  const b = elText("button", "sc-btn quiet small", label);
  b.type = "button";
  b.onclick = onClick;
  row.append(b);
  if (hide) {
    const h = elText("button", "linkbtn muted", "Hide");
    h.type = "button";
    h.onclick = hide;
    row.append(h);
  }
  return row;
}
