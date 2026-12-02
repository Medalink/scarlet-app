// Map: P points per uiMapID as glowing polylines over the map's art, with zoom and pan. The survey
// look is a dark sheet: the shipped one when the app has it, else drawn from the art at hand (the `maps`
// folder, or the player's OpenMap). Settings' Map art choice OpenMap adds the game look, the art as
// OpenMap draws it, when its addon is installed. The game look colours the paths by session and draws
// a teleport as a dashed jump. The survey look draws the paths in one colour with place names and the
// layers the buttons switch. With the live_maps setting on, the map's detail file, when it has one, draws
// the survey look live over the sheet (maplive.js).

import { invoke, el, dur, esc, PALETTE, state, openmapMissing } from "../lib.js";
import { mergeLabels, drawLabels, drawLayers, drawMark, LAYERS } from "./mapstyle.js";
import { surveyArt, restyle } from "./mapart.js";
import { aroundRect } from "../around.js";
import { placesScope } from "./professions.js";
import { createReplay } from "./replay.js";
import { momentsOf, momentCard, lightbox } from "../shots.js";
import { dayKey, keyMs, shortDay } from "../dates.js";
import { openLive, closeLive, paintLive, warmLive, liveGone } from "./maplive.js";
import { createNeighbours } from "./mapneighbours.js";

const OPENMAP_CREDIT = "Map art © Blizzard Entertainment, read from your OpenMap install";
const SURVEY_CREDIT = "Terrain © Blizzard Entertainment. Drawn by Scarlet.";

// Art by "<source>:<look>:<map id>", oldest first. One map is about 11 MB of GPU bitmap, so few are kept.
const styled = new Map();
const KEEP = 6;
const loadsInFlight = new Map();
let keyBeingDrawn = null;

// Which art the map shows: `game` the zone art as OpenMap draws it, `survey` the dark sheet.
const LOOK_KEY = "scarlet.mapLook";

// Which layers the survey look draws, by LAYERS key.
const LAYERS_KEY = "scarlet.mapLayers";
const layersOn = { paths: true, names: true, travel: true, deaths: true, met: false, gather: true, people: false, quests: false, found: true, camps: true, best: false, pins: false };
try {
  const saved = JSON.parse(localStorage.getItem(LAYERS_KEY) || "{}");
  for (const [k] of LAYERS) if (k !== "best" && typeof saved[k] === "boolean") layersOn[k] = saved[k];
} catch {}
// The mark drawn on a layer's button; the others have none.
const SWATCH = { paths: "paths", met: "met", names: "names", travel: "teleport", deaths: "death", gather: "gather", people: "npc", quests: "quest", found: "found", camps: "camp", best: "best", pins: "pin" };

let replayOn = false, replayMap = null, lastBody = null;

let onScreen = null;

function releaseLive(found) {
  found.abort?.abort();
  found.abort = undefined;
  found.opening = null;
  found.nb?.dispose();
  found.nb = undefined;
  if (found.live) closeLive(found.live);
  found.live = undefined;
  if (onScreen === found) onScreen = null;
}

function adopt(found) {
  if (onScreen && onScreen !== found) releaseLive(onScreen);
  onScreen = found;
}

function startLive(found, map) {
  if (found.live !== undefined) return Promise.resolve();
  if (!found.opening) {
    const abort = new AbortController();
    const opening = openLive(map, abort.signal).then((handle) => {
      if (found.opening === opening) {
        found.opening = null;
        found.abort = undefined;
      }
      if (found.evicted || onScreen !== found || abort.signal.aborted) {
        if (handle) closeLive(handle);
      } else found.live = handle;
    });
    found.opening = opening;
    found.abort = abort;
  }
  return found.opening;
}

let dispose = null;
let leaving = 0;
export function cleanup() {
  dispose?.();
  dispose = null;
  clearTimeout(leaving);
  leaving = setTimeout(() => {
    if (onScreen) releaseLive(onScreen);
  }, 0);
}

async function bestPlaces(map) {
  const scope = placesScope();
  const got = await invoke("professions_places", { ch: state.ch, period: scope.period, tab: scope.tab, map, basis: scope.basis }).catch(() => null);
  return got && { ...got, periodLabel: scope.periodLabel, basis: scope.basis };
}

export async function render(body, sub) {
  cleanup();
  clearTimeout(leaving);
  const asked = /^\d+$/.test(sub ?? "") ? Number(sub) : null;
  if (body !== lastBody) replayOn = false;
  lastBody = body;
  layersOn.best = asked !== null;
  // Ask first and clear after, so the page this one replaces is not emptied for a render that is
  // then stacked under another.
  const [status, walked, zone, moments] = await Promise.all([
    invoke("map_art_status").catch(() => ({ art: "dark", installed: false })),
    invoke("map_list", { ch: state.ch }).catch(() => state.store?.maps ?? []),
    asked === null ? null : bestPlaces(asked),
    momentsOf(state.ch),
  ]);
  const pinList = moments.some((m) => m.file) ? moments.filter((m) => m.kind === "pin" && m.map != null && m.x != null && m.y != null) : [];
  const maps = asked === null || walked.some((m) => m.id === asked) ? walked : [{ id: asked, name: zone?.zone ?? `Map ${asked}`, seconds: 0 }, ...walked];
  body.innerHTML = "";
  if (!maps.length) {
    body.appendChild(el("div", "empty", "No paths recorded yet"));
    return;
  }
  const openmap = status.art === "openmap" && status.installed;
  // Survey unless OpenMap is the art and installed, and then what the player last picked.
  let look = "survey";
  try { if (openmap && asked === null && localStorage.getItem(LOOK_KEY) === "game") look = "game"; } catch {}

  const wrap = el("div", "map-wrap");
  const side = el("div", "map-side");
  const canvas = el("canvas");
  canvas.id = "map-canvas";
  const stage = el("div", "map-stage");
  const seg = el("div", "seg map-look");
  seg.setAttribute("role", "group");
  seg.setAttribute("aria-label", "Map art");
  for (const [key, label] of openmap ? [["game", "Game map"], ["survey", "Survey"]] : []) {
    const b = el("button", "", label);
    b.type = "button";
    b.dataset.look = key;
    b.setAttribute("aria-pressed", String(look === key));
    b.onclick = () => {
      if (look === key) return;
      look = key;
      try { localStorage.setItem(LOOK_KEY, key); } catch {}
      seg.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x.dataset.look === key)));
      toggles.hidden = look !== "survey";
      load(); // the same map and view, the other art
    };
    seg.appendChild(b);
  }
  const toggles = el("div", "map-layers");
  toggles.setAttribute("role", "group");
  toggles.setAttribute("aria-label", "Map layers");
  toggles.hidden = look !== "survey";
  for (const [key, label] of LAYERS) {
    if (key === "pins" && !pinList.length) continue;
    const b = el("button", "", label);
    b.type = "button";
    b.setAttribute("aria-pressed", String(layersOn[key]));
    if (SWATCH[key]) {
      const sw = el("canvas");
      sw.width = sw.height = 16 * devicePixelRatio;
      sw.style.width = sw.style.height = "16px";
      const c = sw.getContext("2d");
      c.scale(devicePixelRatio, devicePixelRatio);
      drawMark(c, SWATCH[key], 8, 8);
      b.prepend(sw);
    }
    b.onclick = async () => {
      layersOn[key] = !layersOn[key];
      b.setAttribute("aria-pressed", String(layersOn[key]));
      try { localStorage.setItem(LAYERS_KEY, JSON.stringify(layersOn)); } catch {}
      if (key === "best") {
        const mine = current;
        const got = layersOn.best ? await bestPlaces(mine) : null;
        if (mine !== current) return;
        best = got;
        setBestNote();
      }
      draw();
    };
    toggles.appendChild(b);
  }
  // One line over the art: where it comes from, or that OpenMap was chosen and is missing.
  const note = el("div", "map-credit");
  note.hidden = true;
  const bestNote = el("div", "map-best");
  bestNote.hidden = true;
  const readout = el("div", "map-readout");
  readout.hidden = true;
  const zoomCtl = el("div", "map-zoom");
  zoomCtl.setAttribute("role", "group");
  zoomCtl.setAttribute("aria-label", "Map zoom");
  const zIn = el("button", "", "+");
  zIn.type = "button";
  zIn.title = "Zoom in";
  zIn.setAttribute("aria-label", "Zoom in");
  const zOut = el("button", "", "−");
  zOut.type = "button";
  zOut.title = "Zoom out";
  zOut.setAttribute("aria-label", "Zoom out");
  const zFit = el("button", "", "Fit");
  zFit.type = "button";
  zFit.title = "Reset zoom";
  zFit.setAttribute("aria-label", "Reset zoom");
  zoomCtl.append(zIn, zOut, zFit);

  const replayBtn = el("button", "rp-toggle", "Replay");
  replayBtn.type = "button";
  replayBtn.setAttribute("aria-pressed", String(replayOn));
  const tools = el("div", "map-tools");
  tools.append(...(openmap ? [seg] : []), replayBtn);
  stage.append(canvas, note, bestNote, readout, zoomCtl, tools);
  const panes = el("div", "map-panes");
  panes.appendChild(stage);
  const replayHost = el("div", "rp-host");
  replayHost.hidden = !replayOn;
  const history = el("div", "map-history");
  const historyLabel = el("label", "", "Trail");
  const historyRange = el("input");
  historyRange.type = "range";
  historyRange.id = historyLabel.htmlFor = "map-history";
  historyRange.min = historyRange.max = historyRange.value = "0";
  historyRange.disabled = true;
  const historyOut = el("output");
  historyOut.htmlFor = "map-history";
  historyOut.value = "Full history";
  history.append(historyLabel, historyRange, historyOut);
  const main = el("div", "map-main");
  main.append(toggles, history, panes, replayHost);
  wrap.append(side, main);
  body.appendChild(wrap);

  const listed = maps;
  let current = asked ?? (replayOn && listed.some((m) => m.id === replayMap) ? replayMap : listed[0].id);
  let best = null;
  let view = null; // {x, y, w, h} in map-percent space

  for (const m of listed) {
    const active = m.id === current;
    const item = el("button", "map-item" + (active ? " active" : ""));
    item.type = "button";
    if (active) item.setAttribute("aria-current", "true");
    item.innerHTML = `<div>${esc(m.name)}</div>${m.seconds > 0 ? `<div class="pts">${dur(m.seconds)}</div>` : ""}`;
    item.onclick = () => {
      current = m.id;
      replayMap = current;
      side.querySelectorAll(".map-item").forEach((i) => {
        i.classList.remove("active");
        i.removeAttribute("aria-current");
      });
      item.classList.add("active");
      item.setAttribute("aria-current", "true");
      view = null;
      since = null;
      load();
    };
    side.appendChild(item);
  }

  const ctx = canvas.getContext("2d");
  let polys = [], shown = [], playDays = [], since = null;
  let replay = null;
  // The survey look's data for the map: the walked lines in the recorded unit (map coordinates
  // times 10000), the other layers, and the place names merged from the client's table and the
  // player's own lines.
  let walks = [], layers = {}, names = [];
  // The map's art, darkened: {img, asp} with asp = height / width, or null.
  // The view is in map-percent space with y scaled by asp, so the art keeps
  // its shape and a point (x, y) sits at (x, y * asp).
  let art = null;

  // The art bytes of one source, or null when it has none for the map.
  async function fetchArt(cmd, map, extra) {
    const raw = await invoke(cmd, { map, ...extra });
    return raw.byteLength ? raw : null;
  }

  // The game look is OpenMap's art as cut. The survey look is the shipped dark sheet when there
  // is one, else a sheet drawn from the art at hand: OpenMap first when it is the chosen art, else
  // the `maps` folder, then OpenMap. A map no source has keeps the plain canvas; if the restyle throws,
  // the art is darkened instead. `source` names where the art came from. Loaded art is kept (a few,
  // newest last) so going back is instant.
  async function loadArt(map, want) {
    const key = `${openmap ? "o" : "d"}:${want}:${map}`;
    keyBeingDrawn = key;
    const hit = styled.get(key);
    if (hit) {
      styled.delete(key);
      styled.set(key, hit);
      return hit;
    }
    let pending = loadsInFlight.get(key);
    if (!pending) {
      pending = drawArt(key, map, want).finally(() => loadsInFlight.delete(key));
      loadsInFlight.set(key, pending);
    }
    return pending;
  }

  async function drawArt(key, map, want) {
    try {
      if (want === "game") {
        const raw = await fetchArt("map_image_openmap", map);
        if (!raw) return null;
        const bmp = await createImageBitmap(new Blob([raw]));
        const img = document.createElement("canvas");
        img.width = bmp.width;
        img.height = bmp.height;
        img.getContext("2d").drawImage(bmp, 0, 0);
        const asp = bmp.height / bmp.width;
        bmp.close();
        return keep(key, { img: await createImageBitmap(img), asp, source: "openmap" });
      }
      const found = await surveyArt(map, openmap, { around: true });
      if (!found) return null;
      if (found.source === "dark") {
        const bmp = await createImageBitmap(new Blob([found.raw]));
        const around = found.around ? await createImageBitmap(new Blob([found.around])).catch(() => null) : null;
        return keep(key, { img: bmp, around, asp: bmp.height / bmp.width, source: "dark" });
      }
      const { sheet, asp } = await restyle(found.raw, found.source, map);
      // A bitmap stays on the GPU, so redraws while moving do not upload the pixels again.
      return keep(key, { img: await createImageBitmap(sheet), asp, source: found.source });
    } catch {
      return null;
    }
  }

  function keep(key, found) {
    styled.set(key, found);
    for (const [old, gone] of styled) {
      if (styled.size <= KEEP) break;
      if (gone === onScreen || old === keyBeingDrawn) continue;
      gone.img.close();
      gone.around?.close();
      gone.evicted = true;
      releaseLive(gone);
      styled.delete(old);
    }
    return found;
  }

  async function showLive(found) {
    await startLive(found, current);
    if (ac.signal.aborted || found !== art) return;
    if (found.live && !found.nb && status.live) found.nb = createNeighbours(found, current, draw);
    draw();
  }

  function setNote() {
    note.textContent = "";
    note.hidden = false;
    if (art?.source === "openmap") note.textContent = OPENMAP_CREDIT;
    else if (status.art === "openmap" && !status.installed) openmapMissing(note, status);
    else if (art?.source === "dark") note.textContent = SURVEY_CREDIT;
    else note.hidden = true;
  }

  function setBestNote() {
    bestNote.hidden = !(layersOn.best && best && look === "survey");
    if (bestNote.hidden) return;
    const what = [best.tab, best.periodLabel, best.basis === "then" ? "prices at the time" : ""].filter(Boolean).join(", ");
    bestNote.textContent = best.total
      ? `Best places for ${what}. ${best.pins.length} of ${best.total} are on this map`
      : `No places recorded for ${what}`;
  }

  function resize() {
    canvas.width = canvas.clientWidth * devicePixelRatio;
    canvas.height = canvas.clientHeight * devicePixelRatio;
    draw();
  }

  // The map `view` is framed for. A load of that map keeps the view (the other look on it, or an
  // update); a load of another map, or while the view is not set yet, frames the paths.
  let token = 0, viewMap = null;
  async function load() {
    const mine = ++token;
    const asking = Promise.all([
      invoke("map_data", { map: current, ch: state.ch }),
      loadArt(current, look),
      invoke("map_layers", { map: current, ch: state.ch }).catch(() => null),
      invoke("map_labels", { map: current }).catch(() => []),
      layersOn.best ? bestPlaces(current) : null,
      replay?.prepare(),
    ]);
    if (status.live && look === "survey") warmLive();
    const [got, found, extra, table, pins, showRoutes] = await asking;
    if (mine !== token || ac.signal.aborted) return;
    const before = art ? art.asp : 1;
    art = found;
    adopt(found);
    best = pins;
    setNote();
    setBestNote();
    if (found && status.live && look === "survey") showLive(found);
    const asp = art ? art.asp : 1;
    polys = got.map((p) => ({ ...p, day: p.start ? dayKey(p.start) : "", pts: p.pts.map(([x, y]) => [x, y * asp]) }));
    playDays = [...new Set(polys.map((p) => p.day).filter(Boolean))].sort();
    if (since !== null && !playDays.includes(since)) since = null;
    layers = extra || {};
    names = mergeLabels(table, layers.places, layers.found);
    // Session index -> colour, stable across maps.
    const ids = [...new Set(polys.map((p) => p.session))];
    for (const p of polys) p.color = PALETTE[Math.max(0, ids.indexOf(p.session)) % PALETTE.length];
    showSince();
    showRoutes?.();
    if (view && viewMap === current) {
      // The view's y runs in the art's aspect, which the other look may not share.
      const k = asp / before;
      view = { x: view.x, y: view.y * k, w: view.w, h: view.h * k };
    } else fit();
    viewMap = current;
    draw();
  }

  function showSince() {
    shown = since === null ? polys : polys.filter((p) => p.day >= since);
    const asp = art ? art.asp : 1;
    walks = shown.filter((p) => !p.dash && p.pts.length > 1).map((p) => p.pts.map(([x, y]) => [x * 100, (y / asp) * 100]));
    const last = playDays.length - 1;
    historyRange.disabled = last < 1 || replayOn;
    historyRange.max = String(last);
    historyRange.value = String(since === null ? last : last - playDays.indexOf(since));
    historyOut.value = since === null ? "Full history" : `Since ${shortDay(keyMs(since))}`;
    historyRange.setAttribute("aria-valuetext", historyOut.value);
  }

  historyRange.oninput = () => {
    const back = Number(historyRange.value), last = playDays.length - 1;
    since = back >= last ? null : playDays[last - back];
    showSince();
    schedule(true);
  };

  function fit() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    const shown = replay?.bounds();
    if (shown) [x0, y0, x1, y1] = shown;
    else
      for (const p of polys)
        for (const [x, y] of p.pts) {
          x0 = Math.min(x0, x); y0 = Math.min(y0, y);
          x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
    if (layersOn.best)
      for (const p of best?.pins ?? []) {
        const y = p.y * (art ? art.asp : 1);
        x0 = Math.min(x0, p.x); y0 = Math.min(y0, y);
        x1 = Math.max(x1, p.x); y1 = Math.max(y1, y);
      }
    if (!isFinite(x0)) { view = { x: 0, y: 0, w: 100, h: 100 * (art ? art.asp : 1) }; return; }
    const pad = Math.max((x1 - x0), (y1 - y0)) * 0.06 + 0.5 + (layersOn.best ? 4 : 0);
    x0 -= pad; y0 -= pad; x1 += pad; y1 += pad;
    // Square aspect: y axis of WoW maps is south -> down.
    const w = Math.max(x1 - x0, (y1 - y0) * (canvas.clientWidth / canvas.clientHeight || 1));
    const h = Math.max(y1 - y0, (x1 - x0) * (canvas.clientHeight / canvas.clientWidth || 1));
    view = { x: (x0 + x1 - w) / 2, y: (y0 + y1 - h) / 2, w, h };
  }

  // Redraws wait for the next frame, so a burst of wheel or mouse events draws once.
  // While zooming or dragging the paths draw without the blur glow (the costly part);
  // the full glow comes back once input stops for 150 ms.
  let frame = 0, moving = false, settle = 0;
  let nearby = [];
  function schedule(interacting) {
    if (interacting) {
      moving = true;
      clearTimeout(settle);
      settle = setTimeout(() => { moving = false; schedule(false); }, 150);
    }
    if (!frame) frame = requestAnimationFrame(() => { frame = 0; draw(); });
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    const drawn = paint(ctx, canvas.width, canvas.height, !!replay);
    if (drawn) canvas.dataset.live = drawn;
    else delete canvas.dataset.live;
    if (nearby.length) canvas.dataset.neighbours = nearby.join(",");
    else delete canvas.dataset.neighbours;
    if (!moving && status.live && look === "survey") art?.nb?.pump();
    replay?.frame();
  }

  function paint(c, W, H, bare) {
    let drawn = "";
    nearby = [];
    if (!view) return drawn;
    const sx = W / view.w, sy = H / view.h;
    const X = (x) => (x - view.x) * sx;
    const Y = (y) => (y - view.y) * sy;
    if (art) {
      c.imageSmoothingQuality = moving ? "low" : "high";
      if (art.around) {
        const a = aroundRect({ x: 0, y: 0, width: 100, height: 100 * art.asp });
        c.drawImage(art.around, X(a.x), Y(a.y), X(a.x + a.width) - X(a.x), Y(a.y + a.height) - Y(a.y));
      }
      nearby = art.nb && art.live && look === "survey" && status.live ? art.nb.paint(c, X, Y, W, H) : [];
      if (nearby.length) {
        c.save();
        c.beginPath();
        c.rect(Math.ceil(X(0)), Math.ceil(Y(0)), Math.floor(X(100)) - Math.ceil(X(0)), Math.floor(Y(100 * art.asp)) - Math.ceil(Y(0)));
        c.clip();
      }
      c.drawImage(art.img, X(0), Y(0), X(100) - X(0), Y(100 * art.asp) - Y(0));
      if (nearby.length) c.restore();
      if (art.live && look === "survey" && status.live) {
        try {
          if (paintLive(c, art.live, X(0), Y(0), X(100), Y(100 * art.asp))) {
            drawn = "live";
            if (art.nb) nearby = [...new Set([...nearby, ...art.nb.paintBand(c, X, Y)])];
          }
        } catch {
          if (!liveGone(art.live)) {
            closeLive(art.live);
            art.live = null;
          }
        }
        if (!drawn && art.live && liveGone(art.live)) {
          art.live = undefined;
          art.lost = (art.lost ?? 0) + 1;
          if (art.lost > 3) art.live = null;
          else showLive(art);
        }
      }
    }
    if (look === "survey" && art) {
      // Marks and lettering are in CSS pixels, so they keep their size at every zoom; the
      // recorded unit is map coordinates times 10000.
      const k = devicePixelRatio, cw = W / k, ch = H / k;
      const rx = (v) => X(v / 100) / k, ry = (v) => Y(((v / 100) * art.asp)) / k;
      c.save();
      c.scale(k, k);
      const pins = layersOn.best && best ? best.pins.map((p) => ({ rank: p.rank, x: p.x * 100, y: p.y * 100 })) : [];
      drawLayers(c, { ...layers, walks: layersOn.paths && !bare ? walks : [], best: pins, pins: layersOn.pins ? pinsHere().map((p) => [p.x, p.y]) : [] }, rx, ry, moving ? { ...layersOn, met: false } : layersOn, names, { glow: !moving });
      if (layersOn.names) drawLabels(c, names, rx, ry, [0, 0, cw, ch]);
      c.restore();
      return drawn;
    }
    if (bare) return drawn;
    c.lineWidth = 2 * devicePixelRatio;
    c.lineCap = "round";
    for (const p of shown) {
      if (p.pts.length < 2) continue;
      // A teleport is a dashed jump between its two points.
      c.setLineDash(p.dash ? [8 * devicePixelRatio, 6 * devicePixelRatio] : []);
      c.strokeStyle = p.color;
      c.beginPath();
      c.moveTo(X(p.pts[0][0]), Y(p.pts[0][1]));
      for (const [x, y] of p.pts) c.lineTo(X(x), Y(y));
      if (!moving) {
        c.shadowColor = p.color;
        c.shadowBlur = 7 * devicePixelRatio;
        c.stroke();
        c.shadowBlur = 0;
      }
      // Crisp core over the glow.
      c.globalAlpha = moving ? 1 : 0.7;
      c.stroke();
      c.globalAlpha = 1;
    }
    c.setLineDash([]);
  }

  const pinsHere = () => pinList.filter((p) => p.map === current);
  const pop = el("div", "map-pin");
  pop.hidden = true;
  stage.appendChild(pop);
  let popOf = null;

  function pinAt(e) {
    if (!layersOn.pins || look !== "survey" || !art || !view) return null;
    const r = canvas.getBoundingClientRect();
    const mx = e.clientX - r.left, my = e.clientY - r.top;
    let hit = null, near = 12;
    for (const p of pinsHere()) {
      const px = ((p.x / 10000 * 100 - view.x) / view.w) * r.width;
      const py = ((p.y / 10000 * 100 * art.asp - view.y) / view.h) * r.height;
      const d = Math.hypot(px - mx, py - my);
      if (d <= near) { near = d; hit = { p, px, py }; }
    }
    return hit;
  }

  function hidePop() {
    pop.hidden = true;
    popOf = null;
  }

  function hover(e) {
    const hit = pinAt(e);
    canvas.style.cursor = hit?.p.file ? "pointer" : "";
    if (!hit) {
      hidePop();
      return;
    }
    if (popOf !== hit.p) {
      popOf = hit.p;
      pop.replaceChildren(momentCard(hit.p, null));
    }
    pop.hidden = false;
    const left = hit.px + 16 + pop.offsetWidth > stage.clientWidth ? hit.px - 16 - pop.offsetWidth : hit.px + 16;
    pop.style.left = `${Math.max(4, left)}px`;
    pop.style.top = `${Math.max(4, Math.min(hit.py - 12, stage.clientHeight - pop.offsetHeight - 4))}px`;
  }

  function zoomBy(k, fx = 0.5, fy = 0.5) {
    if (!view) return;
    hidePop();
    const mx = view.x + fx * view.w, my = view.y + fy * view.h;
    view = { x: mx - fx * view.w * k, y: my - fy * view.h * k, w: view.w * k, h: view.h * k };
    schedule(true);
  }

  zIn.onclick = () => zoomBy(1 / 1.3);
  zOut.onclick = () => zoomBy(1.3);
  zFit.onclick = () => { hidePop(); fit(); draw(); };

  canvas.onwheel = (e) => {
    e.preventDefault();
    if (!view) return; // a map is still loading
    const r = canvas.getBoundingClientRect();
    zoomBy(e.deltaY > 0 ? 1.15 : 1 / 1.15, (e.clientX - r.left) / r.width, (e.clientY - r.top) / r.height);
  };

  let drag = null;
  let down = null;
  canvas.onmousedown = (e) => {
    hidePop();
    down = [e.clientX, e.clientY];
    drag = [e.clientX, e.clientY];
  };
  canvas.onclick = (e) => {
    if (!down || Math.hypot(e.clientX - down[0], e.clientY - down[1]) > 4) return;
    const hit = pinAt(e);
    if (!hit?.p.file) return;
    const shots = pinsHere().filter((p) => p.file);
    lightbox(shots, shots.indexOf(hit.p));
  };
  canvas.onmousemove = (e) => {
    if (!view) return;
    if (!drag) hover(e);
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    const mx = view.x + ((e.clientX - r.left) / r.width) * view.w;
    const asp = art ? art.asp : 1;
    const my = (view.y + ((e.clientY - r.top) / r.height) * view.h) / asp;
    if (mx >= 0 && mx <= 100 && my >= 0 && my <= 100) {
      readout.textContent = `${mx.toFixed(1)}, ${my.toFixed(1)}`;
      readout.hidden = false;
    } else {
      readout.hidden = true;
    }
  };
  canvas.onmouseleave = () => { readout.hidden = true; hidePop(); };

  const ac = new AbortController();
  window.addEventListener("mousemove", (e) => {
    if (!drag || !view) return;
    const dx = ((e.clientX - drag[0]) / canvas.clientWidth) * view.w;
    const dy = ((e.clientY - drag[1]) / canvas.clientHeight) * view.h;
    view.x -= dx; view.y -= dy;
    drag = [e.clientX, e.clientY];
    schedule(true);
  }, { signal: ac.signal });
  window.addEventListener("mouseup", () => (drag = null), { signal: ac.signal });
  canvas.ondblclick = () => { fit(); draw(); };

  function startReplay() {
    return createReplay({
      host: replayHost,
      stage,
      canvas,
      panes,
      map: () => current,
      asp: () => (art ? art.asp : 1),
      view: () => view,
      paint: (c, W, H) => paint(c, W, H, true),
      refit: () => { fit(); draw(); },
    });
  }
  if (replayOn) replay = startReplay();
  replayBtn.onclick = async () => {
    replayOn = !replayOn;
    replayMap = current;
    replayBtn.setAttribute("aria-pressed", String(replayOn));
    replayHost.hidden = !replayOn;
    historyRange.disabled = playDays.length < 2 || replayOn;
    if (replayOn) {
      replay = startReplay();
      (await replay.prepare())?.();
    } else {
      replay.stop();
      replay = null;
    }
    fit();
    draw();
  };

  const ro = new ResizeObserver(resize);
  ro.observe(canvas);
  dispose = () => {
    ac.abort();
    ro.disconnect();
    cancelAnimationFrame(frame);
    clearTimeout(settle);
    replay?.stop();
  };
  resize();
  load();
}
