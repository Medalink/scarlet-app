// Leveling: the small pieces every part of the tab draws with.

import { el, elText, esc, dur, num } from "../lib.js";

/** Hours and minutes the way a leveling chart reads: "52m", "4h 52m", "3d 2h". */
export function hoursText(secs) {
  const s = Math.max(0, Math.round(secs));
  if (s >= 86400) return dur(s);
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
}

/** Whether a level counts as leveling: every level below the cap, and none at or above it once the character is there. */
export const isLeveling = (ctx, level) => !ctx.lv.atCap || level < ctx.lv.cap;

/** The levels the character has seen that count as leveling, lowest first. */
export const levelingLevels = (ctx) =>
  Object.keys(ctx.ov.levels || {})
    .map(Number)
    .filter((n) => isLeveling(ctx, n))
    .sort((a, b) => a - b);

export const MOB_COLORS = [
  ["Gray", "--lv-gray"],
  ["Green", "--lv-green"],
  ["Yellow", "--lv-yellow"],
  ["Orange", "--lv-orange"],
  ["Red", "--lv-red"],
];

export const percent = (part, whole) => (whole > 0 ? Math.round((part / whole) * 100) : 0);

export const plain = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

/** A `data-tip` attribute: a title and a detail line. */
export const tipAttr = (title, detail = "") => ` data-tip="${esc(String(title).replaceAll("|", "/"))}${detail ? `|${esc(String(detail).replaceAll("|", "/"))}` : ""}"`;

/** A module of the sheet: its heading, the controls beside it, then the children. */
export function section(cls, title, controls = null, ...kids) {
  const box = el("section", `mod ${cls}`);
  if (controls) {
    const head = el("div", "mod-head");
    head.append(elText("h2", "", title), controls);
    box.append(head);
  } else {
    box.append(elText("h2", "", title));
  }
  box.append(...kids.filter(Boolean));
  return box;
}

export const sub = (text) => elText("h3", "sc-h3 lv-sub", text);

export const note = (text) => elText("p", "note lv-note", text);

export const plainLine = (text) => elText("p", "lv-line", text);

/** A button group where one is pressed. options: [[key, label]]. */
export function seg(options, active, onPick) {
  const box = el("div", "seg");
  box.setAttribute("role", "group");
  for (const [key, label] of options) {
    const b = elText("button", "", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(key === active));
    b.onclick = () => {
      if (b.getAttribute("aria-pressed") === "true") return;
      for (const x of box.children) x.setAttribute("aria-pressed", String(x === b));
      onPick(key);
    };
    box.append(b);
  }
  return box;
}

/** A list of figures: label left, value right. rows: [[label, html]]; empty values leave the row out. */
export function kv(rows) {
  const dl = el("dl", "lv-kv");
  for (const [label, value] of rows) {
    if (value == null || value === "") continue;
    dl.append(elText("dt", "", label), el("dd", "", value));
  }
  return dl;
}

export function legend(items) {
  const box = el("div", "legend lv-legend");
  for (const [kind, color, label] of items) {
    const s = el("span");
    const i = el("i", kind);
    i.style.setProperty("--c", color);
    s.append(i, label);
    box.append(s);
  }
  return box;
}

/** Label, a bar, a value: one row of a share list. rows: [[label, share 0..1, color, value]]. */
export function rowBars(rows) {
  const box = el("div", "lv-rowbars");
  for (const [label, share, color, value, tip] of rows) {
    const bar = el("div", "lv-bar");
    const width = Math.max(0, Math.min(1, share || 0)) * 100;
    if (width > 0) {
      const fill = el("i");
      fill.style.width = `${width}%`;
      fill.style.background = color;
      bar.append(fill);
    }
    const row = el("div", "lv-rowbar");
    if (tip) row.dataset.tip = tip;
    row.append(elText("span", "", label), bar, elText("b", "", value));
    box.append(row);
  }
  return box;
}

export const tag = (text) => `<span class="lv-tag">${esc(text)}</span>`;

export function fillHtml(share, rested = 0) {
  const done = Math.max(0, Math.min(1, share)) * 100;
  const extra = Math.max(0, Math.min(1 - share, rested)) * 100;
  return `<div class="lv-xpbar"><i style="width:${done}%"></i><b style="left:${done}%;width:${extra}%"></b></div>`;
}

export const empty = (text) => elText("div", "empty", text);
