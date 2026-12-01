// The share card: a 1200 x 675 PNG of one moment in the dark survey look, drawn on a canvas at those pixels whatever the
// screen's scale, copied to the clipboard or saved from a small preview. Views hand `shareButton` a function that builds
// the card's spec when the button is pressed, or call `shareCard(spec)` themselves.

import { invoke, el, elText, displayName, makeSwitch, setSwitch, shortDay, clockTime } from "./lib.js";
import { CLASS_COLOR } from "./tiers.js";
import { crest } from "./featcard.js";
import { aroundRect } from "./around.js";

export const CARD_WIDTH = 1200;
export const CARD_HEIGHT = 675;

const INK = "#141416";
const ACCENT = "#ff2d55";
const FLIGHT = "#9a7df2";
const FG = "#f0f1f3";
const MUTED = "#8a8a93";
const DISPLAY = '"Sofia Sans Extra Condensed", "Bahnschrift", "Arial Narrow", sans-serif';
const BODY = '"Sofia Sans", "Bahnschrift", "Segoe UI", system-ui, sans-serif';
const MONO = '"Martian Mono", ui-monospace, "Cascadia Mono", Consolas, monospace';
const FONTS = [`700 64px ${DISPLAY}`, `600 30px ${BODY}`, `500 20px ${BODY}`, `500 17px ${MONO}`];

const MARGIN = 56;
const TEXT_WIDTH = 500;
const MAP_BOX = { x: 500, y: 80, width: 650, height: 515 };
const MIN_SPAN = 160;
const LINE = 2;
const FIGURES_MAX = 4;
const WEB_COPY_MS = 2500;
const CRESTS_MAX = 5;
const CREST_SIZE = 72;
const CREST_RENDER = 144;
const KINDS = new Set(["recap", "overview", "level", "dungeon", "death", "week"]);

const fontsReady = () => Promise.all(FONTS.map((f) => document.fonts.load(f).catch(() => null)));

const loadImage = (src) =>
  new Promise((done) => {
    const img = new Image();
    img.onload = () => done(img);
    img.onerror = () => done(null);
    img.src = src;
  });

async function bytesImage(raw, type) {
  if (!raw?.byteLength) return null;
  const url = URL.createObjectURL(new Blob([raw], { type }));
  const img = await loadImage(url);
  URL.revokeObjectURL(url);
  return img;
}

async function mapArt(map) {
  const { sheetArt } = await import("./views/recap.js");
  const found = await sheetArt(map).catch(() => null);
  if (!found) return null;
  const [sheet, around] = await Promise.all([loadImage(found.href), found.around ? loadImage(found.around) : null]);
  return sheet ? { sheet, around } : null;
}

async function crestImage(c) {
  const host = crest(c.glyph, c.tier, { size: CREST_RENDER, scope: c.scope, label: c.label });
  const svg = host.querySelector("svg");
  if (!svg) return null;
  svg.setAttribute("width", CREST_RENDER);
  svg.setAttribute("height", CREST_RENDER);
  const text = new XMLSerializer().serializeToString(svg);
  const url = URL.createObjectURL(new Blob([text], { type: "image/svg+xml" }));
  const img = await loadImage(url);
  URL.revokeObjectURL(url);
  return img;
}

async function loadParts(spec) {
  const route = spec.route ?? null;
  const [art, shot, crests] = await Promise.all([
    route?.map ? mapArt(route.map) : null,
    spec.screenshot
      ? invoke("screenshot_image", { file: spec.screenshot, size: "full" })
          .then((raw) => bytesImage(raw, "image/jpeg"))
          .catch(() => null)
      : null,
    Promise.all((spec.crests ?? []).slice(0, CRESTS_MAX).map((c) => crestImage(c).catch(() => null))),
  ]);
  await fontsReady();
  return { art, shot, crests: crests.filter(Boolean) };
}

function sheetBox(route) {
  const aspect = route.aspect || 1;
  const width = aspect >= 1 ? 1000 : 1000 * aspect;
  return { width, height: width / aspect };
}

function routePoints(route, box) {
  const out = [];
  for (let i = 0; i + 1 < (route.points?.length ?? 0); i += 2) out.push([route.points[i], box.height - route.points[i + 1]]);
  return out;
}

function placement(route, box, pts) {
  const target = MAP_BOX;
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  if (pts.length < 2) {
    const s = Math.max((CARD_WIDTH * 0.62) / box.width, CARD_HEIGHT / box.height);
    return { s, tx: cx - (box.width / 2) * s, ty: cy - (box.height / 2) * s };
  }
  const xs = pts.map((p) => p[0]);
  const ys = pts.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const s = Math.min(target.width / Math.max(x1 - x0, MIN_SPAN), target.height / Math.max(y1 - y0, MIN_SPAN));
  return { s, tx: cx - ((x0 + x1) / 2) * s, ty: cy - ((y0 + y1) / 2) * s };
}

function drawGrid(ctx) {
  ctx.fillStyle = INK;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
  ctx.fillStyle = "rgba(255,255,255,0.035)";
  for (let x = 60; x < CARD_WIDTH; x += 60) ctx.fillRect(x, 0, 1, CARD_HEIGHT);
  for (let y = 60; y < CARD_HEIGHT; y += 60) ctx.fillRect(0, y, CARD_WIDTH, 1);
}

function drawArt(ctx, route, box, at, art) {
  const [fx0, fy0, fx1, fy1] = route.frame ?? [];
  if (!art || !(fx1 > fx0 && fy1 > fy0)) return;
  const sheet = { x: (-fx0 * box.width) / (fx1 - fx0), y: (-fy0 * box.height) / (fy1 - fy0), width: box.width / (fx1 - fx0), height: box.height / (fy1 - fy0) };
  const place = (img, r) => ctx.drawImage(img, at.tx + r.x * at.s, at.ty + r.y * at.s, r.width * at.s, r.height * at.s);
  if (art.around) place(art.around, aroundRect(sheet));
  place(art.sheet, sheet);
}

function strokePath(ctx, seg, flown, color, width) {
  ctx.beginPath();
  seg.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
  ctx.strokeStyle = color;
  ctx.lineWidth = width;
  ctx.setLineDash(flown ? [5 * LINE, 5 * LINE] : []);
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  ctx.stroke();
}

function diamond(ctx, x, y, half, fill, stroke, width) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(Math.PI / 4);
  ctx.fillStyle = fill;
  ctx.strokeStyle = stroke;
  ctx.lineWidth = width;
  ctx.beginPath();
  ctx.rect(-half, -half, half * 2, half * 2);
  ctx.fill();
  ctx.stroke();
  ctx.restore();
}

function drawRoute(ctx, route, box, at, pts) {
  if (pts.length < 2) return;
  const px = pts.map(([x, y]) => [at.tx + x * at.s, at.ty + y * at.s]);
  const starts = new Set((route.breaks ?? []).map((b) => b - 1));
  const air = route.air ?? [];
  const runs = [];
  for (let i = 1; i < px.length; i++) {
    if (starts.has(i)) continue;
    const flown = Boolean(air[i]);
    const run = runs[runs.length - 1];
    if (run && run.flown === flown && run.end === i - 1) {
      run.pts.push(px[i]);
      run.end = i;
    } else {
      runs.push({ flown, pts: [px[i - 1], px[i]], end: i });
    }
  }
  const step = Math.max(2, Math.ceil(px.length / 6));
  const segments = [];
  for (const run of runs) {
    const size = run.flown ? run.pts.length : step;
    for (let from = 0; from < run.pts.length - 1; from += size - 1) {
      const seg = run.pts.slice(from, from + size);
      const age = (run.end - run.pts.length + 1 + from + seg.length - 1) / Math.max(1, px.length - 1);
      segments.push({ seg, flown: run.flown, age });
    }
  }
  ctx.save();
  ctx.filter = `blur(${6 * LINE}px)`;
  ctx.globalAlpha = 0.55;
  for (const { seg, flown } of segments) strokePath(ctx, seg, flown, flown ? FLIGHT : ACCENT, 14 * LINE);
  ctx.restore();
  ctx.save();
  ctx.globalAlpha = 0.85;
  for (const { seg, flown } of segments) strokePath(ctx, seg, flown, INK, 4.4 * LINE);
  ctx.restore();
  for (const { seg, flown, age } of segments) {
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.38 + age * 0.62);
    strokePath(ctx, seg, flown, flown ? FLIGHT : ACCENT, (flown ? 1.6 : 2) * LINE);
    ctx.restore();
  }
  ctx.setLineDash([]);
  const [first, last] = [px[0], px[px.length - 1]];
  ctx.beginPath();
  ctx.arc(first[0], first[1], 4.5 * LINE, 0, Math.PI * 2);
  ctx.fillStyle = INK;
  ctx.fill();
  ctx.strokeStyle = FG;
  ctx.lineWidth = 1.8 * LINE;
  ctx.stroke();
  for (const frac of route.levels ?? []) {
    const p = px[Math.min(px.length - 1, Math.round(frac * (px.length - 1)))];
    diamond(ctx, p[0], p[1], 4.5 * LINE, FG, INK, 1.5 * LINE);
  }
  diamond(ctx, last[0], last[1], 5.5 * LINE, ACCENT, INK, 2 * LINE);
}

function drawShot(ctx, img) {
  const k = Math.max(CARD_WIDTH / img.width, CARD_HEIGHT / img.height);
  const w = img.width * k;
  const h = img.height * k;
  ctx.drawImage(img, (CARD_WIDTH - w) / 2, (CARD_HEIGHT - h) / 2, w, h);
  ctx.fillStyle = "rgba(20,20,22,0.72)";
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);
}

function drawScrim(ctx) {
  const side = ctx.createLinearGradient(0, 0, 700, 0);
  side.addColorStop(0, "rgba(20,20,22,0.96)");
  side.addColorStop(0.6, "rgba(20,20,22,0.82)");
  side.addColorStop(1, "rgba(20,20,22,0)");
  ctx.fillStyle = side;
  ctx.fillRect(0, 0, 700, CARD_HEIGHT);
  const foot = ctx.createLinearGradient(0, CARD_HEIGHT - 120, 0, CARD_HEIGHT);
  foot.addColorStop(0, "rgba(20,20,22,0)");
  foot.addColorStop(1, "rgba(20,20,22,0.7)");
  ctx.fillStyle = foot;
  ctx.fillRect(0, CARD_HEIGHT - 120, CARD_WIDTH, 120);
}

function fitted(ctx, text, weight, family, size, width, floor = 20) {
  let px = size;
  ctx.font = `${weight} ${px}px ${family}`;
  while (ctx.measureText(text).width > width && px > floor) {
    px -= 2;
    ctx.font = `${weight} ${px}px ${family}`;
  }
  let out = text;
  while (ctx.measureText(out).width > width && out.length > 1) out = out.slice(0, -1);
  return out === text ? text : `${out.trimEnd()}…`;
}

const momentLine = (spec) => {
  const when = spec.at ? `${shortDay(spec.at, 0)} ${clockTime(spec.at)}` : "";
  return [spec.where, when].filter(Boolean).join("  ·  ");
};

function drawText(ctx, spec, parts) {
  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = CLASS_COLOR[String(spec.class ?? "").toUpperCase()] ?? FG;
  const name = fitted(ctx, displayName(spec.name), 700, DISPLAY, 76, TEXT_WIDTH, 40);
  ctx.fillText(name, MARGIN, 120);
  ctx.fillStyle = FG;
  ctx.fillText(fitted(ctx, spec.title ?? "", 600, BODY, 32, TEXT_WIDTH, 20), MARGIN, 166);
  ctx.fillStyle = MUTED;
  ctx.fillText(fitted(ctx, momentLine(spec), 500, MONO, 17, TEXT_WIDTH, 12), MARGIN, 200);
  const figures = (spec.figures ?? []).slice(0, FIGURES_MAX);
  const column = TEXT_WIDTH / 2;
  figures.forEach((f, i) => {
    const x = MARGIN + (i % 2) * column;
    const y = 290 + Math.floor(i / 2) * 118;
    ctx.fillStyle = FG;
    ctx.fillText(fitted(ctx, String(f.value), 700, DISPLAY, 84, column - 24, 36), x, y);
    ctx.fillStyle = MUTED;
    ctx.fillText(fitted(ctx, String(f.label), 500, BODY, 21, column - 24, 14), x, y + 30);
  });
  parts.crests.forEach((img, i) => ctx.drawImage(img, MARGIN + i * (CREST_SIZE + 12), 500, CREST_SIZE, CREST_SIZE));
  ctx.fillStyle = ACCENT;
  ctx.font = `700 22px ${DISPLAY}`;
  ctx.letterSpacing = "5px";
  ctx.fillText("SCARLET", MARGIN, CARD_HEIGHT - 36);
  ctx.letterSpacing = "0px";
}

/** Draws the card of `spec` on `canvas` at 1200 x 675. `parts` is what `loadParts` gave; `backdrop` puts the screenshot behind. */
function paint(canvas, spec, parts, backdrop) {
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const ctx = canvas.getContext("2d");
  drawGrid(ctx);
  const route = spec.route ?? null;
  const useShot = backdrop && parts.shot;
  if (useShot) drawShot(ctx, parts.shot);
  if (route?.points) {
    const box = sheetBox(route);
    const pts = routePoints(route, box);
    const at = placement(route, box, pts);
    if (!useShot) drawArt(ctx, route, box, at, parts.art);
    if (!useShot || pts.length) drawRoute(ctx, route, box, at, pts);
  }
  drawScrim(ctx);
  drawText(ctx, spec, parts);
}

const toBlob = (canvas) => new Promise((done, fail) => canvas.toBlob((b) => (b ? done(b) : fail(new Error("The share card could not be made."))), "image/png"));

/** Copies the PNG `blob` to the clipboard: the page's own clipboard first, the Windows clipboard when the page is refused. Resolves `web` or `native`. */
export async function copyPng(blob) {
  let timer = 0;
  try {
    const refused = new Promise((_, no) => {
      timer = setTimeout(() => no(new Error("The page's clipboard did not answer.")), WEB_COPY_MS);
    });
    await Promise.race([navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]), refused]);
    return "web";
  } catch {
    const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
    await invoke("share_card_copy", { bytes });
    return "native";
  } finally {
    clearTimeout(timer);
  }
}

let open = null;

/**
 * Opens the preview of a share card. `spec` is a spec, or a function that returns one or a promise of one, called once
 * the preview is open. A spec is `{ kind, title, name, class, figures, route, crests, at, where, screenshot }`: `kind`
 * one of recap, overview, level, dungeon, death, week (it names the saved file); `title` the line under the name;
 * `name` the character as stored and `class` its class key; `figures` up to four `{ value, label }`; `route` a
 * `share_route` or `session_extras` map (`{ map, frame, aspect, points, breaks, air, levels }`) or null; `crests` up to
 * five `{ glyph, tier, scope, label }`; `at` the moment in ms; `where` a place name; `screenshot` the file of a matching
 * screenshot (`moments`) or null. Resolves when the card is drawn.
 */
export function shareCard(spec) {
  open?.close();
  const from = document.activeElement;
  const back = el("dialog", "share-box");
  back.setAttribute("aria-label", "Share card");
  const panel = el("div", "share-panel");
  const stage = el("div", "share-stage");
  const canvas = el("canvas", "share-canvas");
  canvas.width = CARD_WIDTH;
  canvas.height = CARD_HEIGHT;
  const status = elText("div", "share-status", "Preparing the card");
  status.setAttribute("role", "status");
  const actions = el("div", "share-actions");
  const copyBtn = elText("button", "sc-btn", "Copy share card");
  const saveBtn = elText("button", "sc-btn quiet", "Save PNG");
  const closeBtn = elText("button", "sc-btn quiet", "Close");
  for (const b of [copyBtn, saveBtn, closeBtn]) b.type = "button";
  copyBtn.disabled = saveBtn.disabled = true;
  const backdrop = makeSwitch("Screenshot as backdrop", false);
  backdrop.hidden = true;
  actions.append(backdrop, copyBtn, saveBtn, closeBtn);
  stage.append(canvas);
  panel.append(stage, status, actions);
  back.append(panel);

  let built = null;
  let parts = null;
  let closed = false;
  const say = (text, how = "") => {
    status.textContent = text;
    status.dataset.how = how;
  };
  const redraw = () => paint(canvas, built, parts, backdrop.classList.contains("on"));
  const close = () => {
    if (closed) return;
    closed = true;
    window.removeEventListener("hashchange", close);
    back.close();
    back.remove();
    open = null;
    from?.focus?.();
  };
  back.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  back.onclick = (e) => {
    if (e.target === back) close();
  };
  closeBtn.onclick = close;
  backdrop.onclick = () => {
    setSwitch(backdrop, !backdrop.classList.contains("on"));
    redraw();
  };
  copyBtn.onclick = async () => {
    copyBtn.disabled = true;
    try {
      const how = await copyPng(await toBlob(canvas));
      say("Copied. Paste it into a chat.", how);
    } catch (e) {
      say(`Could not copy: ${e?.message ?? e}`, "error");
    }
    copyBtn.disabled = false;
  };
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const folder = await invoke("browse_data", { purpose: "share" });
      if (folder) {
        const bytes = Array.from(new Uint8Array(await (await toBlob(canvas)).arrayBuffer()));
        const path = await invoke("share_card_save", { folder, name: built.kind, bytes });
        say(`Saved to ${path}`, "saved");
      }
    } catch (e) {
      say(`Could not save: ${e?.message ?? e}`, "error");
    }
    saveBtn.disabled = false;
  };

  document.body.append(back);
  back.showModal();
  window.addEventListener("hashchange", close);
  open = { close };
  copyBtn.focus();

  return (async () => {
    try {
      built = await (typeof spec === "function" ? spec() : spec);
      if (closed) return;
      if (!built || !KINDS.has(built.kind)) throw new Error("There is nothing to share here yet.");
      parts = await loadParts(built);
      if (closed) return;
      backdrop.hidden = !parts.shot;
      redraw();
      copyBtn.disabled = saveBtn.disabled = false;
      say("");
    } catch (e) {
      say(e?.message ?? String(e), "error");
    }
  })();
}

/** A small button that opens the share card its `build` function returns (a spec, or a promise of one). */
export function shareButton(build, { label = "Share card", cls = "sc-btn quiet small" } = {}) {
  const b = elText("button", `${cls} share-btn`, label);
  b.type = "button";
  b.onclick = (e) => {
    e.stopPropagation();
    shareCard(build);
  };
  return b;
}
