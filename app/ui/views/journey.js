// Play Journey: a character's whole trail drawn in order on the dark map, pausing on the moments that matter.

import { invoke, el, elText, shownCharacter } from "../lib.js";
import { dayTime } from "../dates.js";
import { MOMENT_NAMES } from "../shots.js";
import { surveyArt, restyle } from "./mapart.js";

const STOP_MS = 2500;
const BARE_MS = 1200;
const BEAT_MS = 400;
const MERGE_MS = 5000;
const START_MS = 700;
const STEP_MS = 400;
const TRAIL_SECS = 45;
const MIN_RATE = 40;
const MIN_SPAN = 40;
const PAD = 1.4;
const SPEEDS = [1, 2, 4];
const FRAME_CAP_MS = 100;
const GHOST_GAP_MS = 800;
const BACK = "character";

const BG = "#0b0b0d";
const EDGE = "rgba(255, 255, 255, 0.13)";
const TRAIL = "#ff2d55";
const GLOW = "rgba(255, 45, 85, 0.22)";
const MARKS = { lv: "#ffd166", de: "#9a9aa5", bk: "#ff2d55", ep: "#9a7df2", pn: "#2f9ec4" };

const ICONS = {
  play: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.5v13l10-6.5z"/></svg>',
  pause: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7.5 5.5h3.2v13H7.5zM13.3 5.5h3.2v13h-3.2z"/></svg>',
  replay: '<svg viewBox="0 0 24 24" class="line" aria-hidden="true"><path d="M5 12a7 7 0 1 0 2.2-5.1M5 4.5v4h4"/></svg>',
  prev: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6.5 5.5h2v13h-2zM18 5.5 9.5 12 18 18.5z"/></svg>',
  next: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M15.5 5.5h2v13h-2zM6 5.5 14.5 12 6 18.5z"/></svg>',
  exit: '<svg viewBox="0 0 24 24" class="line" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

let dispose = null;

export function cleanup() {
  dispose?.();
  dispose = null;
}

const iconButton = (cls, label, icon) => {
  const b = el("button", cls, icon);
  b.type = "button";
  b.setAttribute("aria-label", label);
  b.title = label;
  return b;
};

let returning = false;

/** Opens the journey from the Overview, so leaving it can step back instead of adding another entry. */
export function openFromOverview() {
  location.hash = "journey";
  history.replaceState({ from: BACK }, "");
}

/** True once after the journey was left for the Overview: the Overview then focuses its Play journey button. */
export function takeReturn() {
  const was = returning;
  returning = false;
  return was;
}

const leave = () => {
  returning = true;
  if (history.state?.from === BACK) history.back();
  else location.hash = BACK;
};

export async function render(body) {
  cleanup();
  returning = false;
  body.innerHTML = "";
  const root = el("div", "jy");
  root.setAttribute("role", "region");
  root.setAttribute("aria-label", "Play journey");
  root.tabIndex = -1;
  const header = document.querySelector("header");
  root.style.top = `${header ? header.offsetHeight : 0}px`;
  body.append(root);
  const name = await shownCharacter();
  if (!root.isConnected) return;
  const data = name ? await invoke("journey", { character: name }).catch(() => null) : null;
  if (!root.isConnected) return;
  if (!data?.segments.length) {
    const exit = iconButton("jy-exit", "Exit (Esc)", ICONS.exit);
    exit.onclick = leave;
    root.append(exit, elText("div", "jy-empty", "No path recorded for this character."));
    document.addEventListener("keydown", escapeOnly);
    dispose = () => document.removeEventListener("keydown", escapeOnly);
    exit.focus();
    return;
  }
  dispose = play(root, data);
  root.focus({ preventScroll: true });
}

const typing = (e) => Boolean(e.target?.closest?.("select, input, textarea"));
const plain = (e) => !(e.ctrlKey || e.metaKey || e.altKey || typing(e));

function escapeOnly(e) {
  if (e.key === "Escape" && plain(e)) leave();
}

function flatten(data) {
  let n = 0;
  for (const s of data.segments) n += s.t.length;
  const D = { n, t: new Float64Array(n), x: new Float32Array(n), y: new Float32Array(n), seg: new Uint32Array(n), lift: new Uint8Array(n), starts: [], ends: [] };
  let k = 0;
  data.segments.forEach((s, si) => {
    D.starts.push(k);
    const cut = new Set(s.breaks);
    for (let i = 0; i < s.t.length; i++, k++) {
      D.t[k] = s.t[i];
      D.x[k] = s.x[i] / 100;
      D.y[k] = s.y[i] / 100;
      D.seg[k] = si;
      D.lift[k] = i === 0 || cut.has(i) ? 1 : 0;
    }
    D.ends.push(k);
  });
  return D;
}

function indexAt(D, ms) {
  let lo = 0;
  let hi = D.n - 1;
  if (D.t[0] > ms) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (D.t[mid] <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

async function loadArt(map, openmap) {
  try {
    const found = await surveyArt(map, openmap);
    if (!found) return null;
    if (found.source === "dark") {
      const img = await createImageBitmap(new Blob([found.raw]));
      return { img, asp: img.height / img.width };
    }
    const { sheet, asp } = await restyle(found.raw, found.source, map);
    return { img: await createImageBitmap(sheet), asp };
  } catch {
    return null;
  }
}

function play(root, data) {
  const D = flatten(data);
  const stops = data.stops.map((s) => ({ ...s, at: indexAt(D, s.ms) }));
  const full = (s) => Boolean(s.file) || s.moment === "lv";
  const lead = [];
  const tail = [];
  stops.forEach((s, i) => {
    const joins = i > 0 && !full(s) && !full(stops[i - 1]) && s.ms - stops[i - 1].ms <= MERGE_MS;
    lead.push(joins ? lead[i - 1] : i);
    tail[lead[i]] = i;
  });
  const cards = new Set(lead).size;
  const levels = data.levels;
  const rate = Math.max(MIN_RATE, D.n / TRAIL_SECS);
  const mq = matchMedia("(prefers-reduced-motion: reduce)");
  const mapOf = (si) => data.segments[si].map;

  let dead = false;
  let raf = 0;
  let last = 0;
  let pos = 0;
  let next = 0;
  let shown = -1;
  let seen = [];
  let pictured = [];
  let mode = "load";
  let playing = true;
  let speed = 0;
  let hold = 0;
  let idle = START_MS;
  let pendingShot = false;
  let shotToken = 0;
  let waiting = false;
  let seq = 0;
  let seg = -1;
  let switchedAt = 0;
  let view = null;
  let openmap = false;
  let W = 0;
  let H = 0;
  let dpr = 1;
  let ghostEl = null;
  const arts = new Map();
  const artLoads = new Map();
  const urls = new Map();
  const written = {};

  const stage = el("div", "jy-stage");
  const canvas = el("canvas", "jy-map");
  canvas.setAttribute("aria-hidden", "true");
  const ctx = canvas.getContext("2d");
  stage.append(canvas);

  const hud = el("div", "jy-hud");
  const levelEl = elText("div", "jy-level", "");
  const zoneEl = elText("div", "jy-zone", "");
  const whenEl = elText("div", "jy-when", "");
  hud.append(levelEl, zoneEl, whenEl);

  const exit = iconButton("jy-exit", "Exit (Esc)", ICONS.exit);
  exit.onclick = leave;

  const stopEl = el("div", "jy-stop");
  stopEl.setAttribute("aria-hidden", "true");
  const fig = el("figure", "jy-fig");
  const img = el("img", "jy-shot");
  img.alt = "";
  const cap = el("figcaption", "jy-cap");
  const capLabel = el("strong", "jy-cap-label");
  const capMeta = el("span", "jy-cap-meta");
  cap.append(capLabel, capMeta);
  fig.append(img, cap);
  stopEl.append(fig);

  const live = el("div", "jy-live");
  live.setAttribute("aria-live", "polite");

  const bar = el("div", "jy-bar");
  const track = el("div", "jy-track");
  const fill = el("i", "jy-fill");
  track.append(fill);
  for (const s of stops) {
    const tick = el("i", "jy-tick");
    tick.style.left = `${D.n > 1 ? (s.at / (D.n - 1)) * 100 : 0}%`;
    tick.style.background = MARKS[s.moment] ?? TRAIL;
    track.append(tick);
  }
  const controls = el("div", "jy-controls");
  const prevBtn = iconButton("jy-btn", "Previous stop (Left arrow)", ICONS.prev);
  const playBtn = iconButton("jy-btn jy-play", "Pause (Space)", ICONS.pause);
  const nextBtn = iconButton("jy-btn", "Next stop (Right arrow)", ICONS.next);
  const speedBox = el("div", "seg jy-speed");
  speedBox.setAttribute("role", "group");
  speedBox.setAttribute("aria-label", "Speed");
  const speedBtns = SPEEDS.map((v, i) => {
    const b = elText("button", "", `${v}x`);
    b.type = "button";
    b.dataset.speed = String(v);
    b.onclick = () => setSpeed(i);
    speedBox.append(b);
    return b;
  });
  controls.append(prevBtn, playBtn, nextBtn, speedBox);
  bar.append(track, controls);
  root.append(stage, hud, exit, stopEl, live, bar);

  function put(key, value) {
    if (written[key] === value) return;
    written[key] = value;
    root.dataset[key] = value;
  }

  function putMarks() {
    put("seen", seen.join(" "));
    put("pictured", pictured.join(" "));
  }

  function measure() {
    W = stage.clientWidth;
    H = stage.clientHeight;
    dpr = window.devicePixelRatio || 1;
    canvas.width = Math.max(1, Math.round(W * dpr));
    canvas.height = Math.max(1, Math.round(H * dpr));
    if (seg >= 0) fitView();
  }

  function fitView() {
    const art = arts.get(mapOf(seg));
    const asp = art?.asp ?? 1;
    let x0 = Infinity;
    let x1 = -Infinity;
    let y0 = Infinity;
    let y1 = -Infinity;
    for (let k = D.starts[seg]; k < D.ends[seg]; k++) {
      x0 = Math.min(x0, D.x[k]);
      x1 = Math.max(x1, D.x[k]);
      y0 = Math.min(y0, D.y[k] * asp);
      y1 = Math.max(y1, D.y[k] * asp);
    }
    let w = Math.max((x1 - x0) * PAD, MIN_SPAN);
    let h = Math.max((y1 - y0) * PAD, MIN_SPAN * asp);
    const ratio = W / Math.max(1, H);
    if (w / h < ratio) w = h * ratio;
    else h = w / ratio;
    const cx = (x0 + x1) / 2;
    const cy = (y0 + y1) / 2;
    const room = 100 * asp;
    view = {
      w,
      h,
      x: w <= 100 ? Math.min(Math.max(cx - w / 2, 0), 100 - w) : (100 - w) / 2,
      y: h <= room ? Math.min(Math.max(cy - h / 2, 0), room - h) : (room - h) / 2,
    };
  }

  function artFor(map) {
    if (!artLoads.has(map)) {
      const load = loadArt(map, openmap).then((art) => {
        if (dead || artLoads.get(map) !== load) {
          art?.img.close?.();
          return null;
        }
        arts.set(map, art);
        return art;
      });
      artLoads.set(map, load);
    }
    return artLoads.get(map);
  }

  function keepArt(...maps) {
    for (const [map, art] of [...arts]) {
      if (maps.includes(map)) continue;
      arts.delete(map);
      art?.img.close?.();
    }
    for (const map of [...artLoads.keys()]) if (!maps.includes(map)) artLoads.delete(map);
  }

  function ghost() {
    ghostEl?.remove();
    const g = el("canvas", "jy-ghost");
    g.width = canvas.width;
    g.height = canvas.height;
    g.getContext("2d").drawImage(canvas, 0, 0);
    g.addEventListener("animationend", () => g.remove(), { once: true });
    stage.append(g);
    ghostEl = g;
  }

  function changeSeg(si) {
    const now = performance.now();
    if (seg >= 0 && !mq.matches && now - switchedAt >= GHOST_GAP_MS) ghost();
    switchedAt = now;
    seg = si;
    const upNext = si + 1 < data.segments.length ? mapOf(si + 1) : mapOf(si);
    keepArt(mapOf(si), upNext);
    fitView();
    artFor(upNext);
  }

  function move(p, si) {
    pos = p;
    if (si !== seg) changeSeg(si);
  }

  function seek(p, after) {
    const mine = ++seq;
    const si = D.seg[Math.min(D.n - 1, Math.floor(p))];
    const map = mapOf(si);
    if (!arts.has(map)) {
      waiting = true;
      artFor(map).then(() => {
        if (!dead && mine === seq) seek(p, after);
      });
      return;
    }
    waiting = false;
    move(p, si);
    after?.();
  }

  function shotFor(file) {
    if (!urls.has(file)) {
      urls.set(
        file,
        invoke("screenshot_image", { file, size: "full" })
          .then((raw) => (raw.byteLength ? URL.createObjectURL(new Blob([raw])) : null))
          .catch(() => null)
          .then((url) => {
            if (dead && url) {
              URL.revokeObjectURL(url);
              return null;
            }
            return url;
          }),
      );
    }
    return urls.get(file);
  }

  function release(keep) {
    for (const [file, got] of [...urls]) {
      if (keep.includes(file)) continue;
      urls.delete(file);
      got.then((url) => url && URL.revokeObjectURL(url));
    }
  }

  function enterStop(i) {
    const s = stops[i];
    mode = "stop";
    shown = i;
    next = tail[i] + 1;
    for (let k = i; k < next; k++) seen.push(k);
    putMarks();
    hold = s.file ? STOP_MS : s.moment === "lv" ? BARE_MS : BEAT_MS;
    const token = ++shotToken;
    const label = next - i > 1 ? `${s.label} and ${next - i - 1} more` : s.label;
    capLabel.textContent = label;
    capMeta.textContent = `${MOMENT_NAMES[s.moment] ?? "Moment"}, ${dayTime(s.ms)}`;
    live.textContent = `${MOMENT_NAMES[s.moment] ?? "Moment"}: ${label}`;
    stopEl.classList.remove("has-shot");
    stopEl.classList.toggle("beat", !full(s));
    stopEl.classList.add("on");
    const ahead = stops.slice(i + 1).find((o) => o.file)?.file;
    release([s.file, ahead].filter(Boolean));
    if (ahead) shotFor(ahead);
    pendingShot = Boolean(s.file);
    if (!s.file) {
      img.removeAttribute("src");
      return;
    }
    shotFor(s.file).then(async (url) => {
      if (dead || token !== shotToken) return;
      if (url) {
        img.src = url;
        await img.decode().catch(() => {});
        if (dead || token !== shotToken) return;
      }
      if (url && img.naturalWidth > 0) {
        stopEl.classList.add("has-shot");
        pictured.push(i);
        putMarks();
      } else {
        hold = BARE_MS;
      }
      pendingShot = false;
    });
  }

  function leaveStop() {
    stopEl.classList.remove("on");
    mode = "play";
    idle = STEP_MS;
    pendingShot = false;
  }

  function finish() {
    next = stops.length;
    stopEl.classList.remove("on");
    pendingShot = false;
    mode = "done";
  }

  function restart() {
    seq++;
    shotToken++;
    seen = [];
    pictured = [];
    putMarks();
    shown = -1;
    next = 0;
    mode = "play";
    playing = true;
    idle = START_MS;
    stopEl.classList.remove("on");
    pendingShot = false;
    seek(0);
  }

  function jump(i) {
    if (mode === "load") return;
    seq++;
    shotToken++;
    if (i < 0) return restart();
    if (i >= 0 && i < stops.length) i = lead[i];
    if (i >= stops.length) {
      stopEl.classList.remove("on");
      pendingShot = false;
      seek(D.n - 1, finish);
      return;
    }
    stopEl.classList.remove("on");
    seek(stops[i].at, () => enterStop(i));
  }

  function toggle() {
    if (mode === "load") return;
    if (mode === "done") restart();
    else playing = !playing;
  }

  function setSpeed(i) {
    speed = i;
    root.style.setProperty("--jy-speed", String(SPEEDS[i]));
    sync();
  }

  function advance(dt) {
    if (!playing || waiting || mode === "load" || mode === "done") return;
    const step = dt * SPEEDS[speed];
    if (mode === "stop") {
      if (pendingShot) return;
      hold -= step;
      if (hold <= 0) leaveStop();
      return;
    }
    const s = stops[next];
    if (mq.matches) {
      idle -= step;
      if (idle > 0) return;
      if (s) seek(s.at, () => enterStop(next));
      else seek(D.n - 1, finish);
      return;
    }
    let p = pos + (rate * step) / 1000;
    const hit = Boolean(s) && p >= s.at;
    if (hit) p = Math.max(pos, s.at);
    const end = !hit && p >= D.n - 1;
    if (end) p = D.n - 1;
    seek(p, () => {
      if (hit) enterStop(next);
      else if (end) finish();
    });
  }

  function headAt(p) {
    const i = Math.min(D.n - 1, Math.floor(p));
    const f = p - i;
    if (i + 1 < D.n && f > 0 && !D.lift[i + 1]) {
      return { x: D.x[i] + f * (D.x[i + 1] - D.x[i]), y: D.y[i] + f * (D.y[i + 1] - D.y[i]), ms: D.t[i] + f * (D.t[i + 1] - D.t[i]) };
    }
    return { x: D.x[i], y: D.y[i], ms: D.t[i] };
  }

  function paint(now) {
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = BG;
    ctx.fillRect(0, 0, W, H);
    if (!view || seg < 0) return;
    const X = (v) => ((v - view.x) / view.w) * W;
    const Y = (v) => ((v - view.y) / view.h) * H;
    const art = arts.get(mapOf(seg)) ?? null;
    const asp = art?.asp ?? 1;
    if (art) {
      ctx.drawImage(art.img, X(0), Y(0), X(100) - X(0), Y(100 * asp) - Y(0));
    } else {
      ctx.strokeStyle = EDGE;
      ctx.lineWidth = 1;
      ctx.strokeRect(X(0), Y(0), X(100) - X(0), Y(100 * asp) - Y(0));
    }
    const head = headAt(pos);
    const hx = X(head.x);
    const hy = Y(head.y * asp);
    const upto = Math.min(D.n - 1, Math.floor(pos));
    ctx.lineJoin = "round";
    ctx.lineCap = "round";
    ctx.beginPath();
    for (let k = D.starts[seg]; k <= upto; k++) {
      const px = X(D.x[k]);
      const py = Y(D.y[k] * asp);
      if (D.lift[k]) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.lineTo(hx, hy);
    ctx.strokeStyle = GLOW;
    ctx.lineWidth = 9;
    ctx.stroke();
    ctx.strokeStyle = TRAIL;
    ctx.lineWidth = 3;
    ctx.stroke();
    stops.forEach((s, i) => {
      if (i >= next || s.map !== mapOf(seg) || s.x === null) return;
      const px = X(s.x / 100);
      const py = Y((s.y / 100) * asp);
      ctx.beginPath();
      ctx.arc(px, py, 4.5, 0, Math.PI * 2);
      ctx.fillStyle = MARKS[s.moment] ?? TRAIL;
      ctx.fill();
      ctx.strokeStyle = BG;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      if (mode === "stop" && shown === i) {
        ctx.beginPath();
        ctx.arc(px, py, mq.matches ? 10 : 10 + 3 * Math.sin(now / 260), 0, Math.PI * 2);
        ctx.strokeStyle = MARKS[s.moment] ?? TRAIL;
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    });
    const halo = ctx.createRadialGradient(hx, hy, 0, hx, hy, 24);
    halo.addColorStop(0, "rgba(255, 107, 142, 0.95)");
    halo.addColorStop(0.25, "rgba(255, 45, 85, 0.5)");
    halo.addColorStop(1, "rgba(255, 45, 85, 0)");
    ctx.fillStyle = halo;
    ctx.beginPath();
    ctx.arc(hx, hy, 24, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = "#fff";
    ctx.beginPath();
    ctx.arc(hx, hy, 2.6, 0, Math.PI * 2);
    ctx.fill();
    hudAt(head.ms, shown >= 0 ? Math.max(head.ms, stops[shown].ms) : head.ms);
  }

  function hudAt(ms, levelMs) {
    let lv = levels[0]?.[1] ?? 1;
    for (const [t, l] of levels) {
      if (t <= levelMs) lv = l;
      else break;
    }
    const level = `Level ${lv}`;
    if (levelEl.textContent !== level) levelEl.textContent = level;
    const zone = (mode === "stop" ? stops[shown]?.zone : null) ?? data.segments[seg].zone;
    if (zoneEl.textContent !== zone) zoneEl.textContent = zone;
    put("zone", zone);
    const when = dayTime(ms);
    if (whenEl.textContent !== when) whenEl.textContent = when;
    put("level", String(lv));
  }

  function sync() {
    put("state", mode === "load" ? "loading" : mode === "done" ? "done" : !playing ? "pause" : mode === "stop" ? "stop" : "play");
    put("stop", mode === "stop" ? String(shown) : "");
    put("speed", String(SPEEDS[speed]));
    put("shot", stopEl.classList.contains("has-shot") && stopEl.classList.contains("on") ? "1" : "0");
    put("stops", String(stops.length));
    put("cards", String(cards));
    const done = mode === "done";
    const label = done ? "Replay (Space)" : playing ? "Pause (Space)" : "Play (Space)";
    if (playBtn.title !== label) {
      playBtn.title = label;
      playBtn.setAttribute("aria-label", label);
      playBtn.innerHTML = done ? ICONS.replay : playing ? ICONS.pause : ICONS.play;
    }
    stopEl.setAttribute("aria-hidden", String(!stopEl.classList.contains("on")));
    speedBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(i === speed)));
    fill.style.transform = `scaleX(${D.n > 1 ? pos / (D.n - 1) : 1})`;
  }

  function frame(now) {
    if (dead) return;
    raf = requestAnimationFrame(frame);
    const dt = last ? Math.min(FRAME_CAP_MS, now - last) : 0;
    last = now;
    advance(dt);
    paint(now);
    sync();
  }

  function onKey(e) {
    if (!plain(e)) return;
    if (e.key === "Escape") {
      leave();
    } else if (e.key === " ") {
      if (e.target?.closest?.("button")) return;
      e.preventDefault();
      if (!e.repeat) toggle();
    } else if (e.key === "ArrowRight") {
      e.preventDefault();
      if (mode !== "done") jump(next);
    } else if (e.key === "ArrowLeft") {
      e.preventDefault();
      jump(mode === "stop" ? shown - 1 : shown);
    }
  }

  prevBtn.onclick = () => jump(mode === "stop" ? shown - 1 : shown);
  nextBtn.onclick = () => {
    if (mode !== "done") jump(next);
  };
  playBtn.onclick = toggle;
  document.addEventListener("keydown", onKey);
  const nav = document.getElementById("nav");
  nav?.setAttribute("inert", "");
  const ro = new ResizeObserver(measure);
  ro.observe(stage);
  measure();
  setSpeed(0);
  putMarks();

  (async () => {
    const status = await invoke("map_art_status").catch(() => null);
    openmap = status?.art === "openmap" && Boolean(status?.installed);
    await artFor(mapOf(D.seg[0]));
    if (dead) return;
    seek(0, () => {
      mode = "play";
      idle = START_MS;
    });
    raf = requestAnimationFrame(frame);
  })();

  return () => {
    dead = true;
    cancelAnimationFrame(raf);
    document.removeEventListener("keydown", onKey);
    ro.disconnect();
    nav?.removeAttribute("inert");
    img.removeAttribute("src");
    for (const got of urls.values()) got.then((url) => url && URL.revokeObjectURL(url));
    urls.clear();
    for (const art of arts.values()) art?.img.close?.();
    arts.clear();
    root.replaceChildren();
  };
}
