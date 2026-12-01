// Route replay on the Map view: the points a character recorded on the open map, drawn up to a playhead the
// slider and Play move. The map under it is the Map view's own drawing; this file only draws the routes and
// marks over it, in one overlay canvas per pane, so a scrub frame never repaints the map art.

import { invoke, el, elText, dur, num, money, state, PALETTE, clockExact, shortDay, dayTime, dayKey, displayName } from "../lib.js";
import { CLASS_COLORS } from "./class-section.js";

const SPEEDS = [1, 10, 60, 600];
const MODES = [["run", "Run"], ["levels", "Levels"], ["dates", "Dates"], ["compare", "Compare"], ["side", "Side by side"]];
const MARK_COLOR = { combat: "#e07a3a", loot: "#d9b25f", death: "#f0f1f3", level: "#43b581" };
const ROUTE = "#ff2d55";
const MAX_DRAW = 8000;
const MAX_COMPARE = 6;
const STEP_MS = 400;
const DAY = 86_400_000;

const S = { map: null, ch: undefined, mode: "run", who: null, run: null, lo: null, hi: null, from: "", to: "", picks: [], ca: null, cb: null, a: null, b: null, speed: 60, frac: 1, playing: false };

const reduced = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

const cache = { store: null, maps: new Map() };

function cacheFor(map) {
  if (cache.store !== state.store) {
    cache.store = state.store;
    cache.maps.clear();
  }
  let m = cache.maps.get(map);
  if (!m) {
    m = { present: null, head: null, tracks: new Map(), asks: new Map() };
    cache.maps.set(map, m);
  }
  return m;
}

function fetchTracks(map, names) {
  const m = cacheFor(map);
  const need = names.filter((n) => !m.tracks.has(n) && !m.asks.has(n));
  if (need.length || !m.head) {
    const p = invoke("map_replay", { map, chars: need })
      .then((got) => {
        m.present = got.present;
        for (const n of need) m.tracks.set(n, null);
        for (const tr of got.tracks) m.tracks.set(tr.character, tr);
      })
      .catch((e) => {
        if (m.head === p) m.head = null;
        throw e;
      })
      .finally(() => {
        for (const n of need) m.asks.delete(n);
      });
    for (const n of need) m.asks.set(n, p);
    m.head ??= p;
  }
  return Promise.all([m.head, ...names.map((n) => m.asks.get(n))]).then(() => m);
}

function lower(a, v) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] < v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
function upper(a, v) {
  let lo = 0, hi = a.length;
  while (lo < hi) {
    const m = (lo + hi) >> 1;
    if (a[m] <= v) lo = m + 1;
    else hi = m;
  }
  return lo;
}
const hasBreak = (br, i) => br[lower(br, i)] === i;

function levelAt(tr, T) {
  const at = upper(tr.levels.map((l) => l[0]), T) - 1;
  const lv = tr.levels[Math.max(0, at)];
  return lv ? lv[1] : null;
}

function runsOf(tr) {
  if (tr.sessions.length) return [...tr.sessions].sort((p, q) => q.from - p.from);
  const from = tr.t[0], to = tr.t[tr.t.length - 1];
  return [{ from, to, seconds: Math.round((to - from) / 1000), xp: 0, copper: 0, kills: 0, items: 0, xp_h: 0, copper_h: 0 }];
}

export function createReplay(bridge) {
  let data = null;
  let shown = null;
  let token = 0;
  let asking = 0;
  let proj = new Map();
  let projAsp = 0;
  let pane2 = null;
  let raf = 0, tick = 0, last = 0;
  const host = bridge.host;

  const over1 = el("canvas", "rp-over");
  bridge.canvas.after(over1);
  const cap1 = el("div", "rp-cap");
  cap1.hidden = true;
  bridge.stage.appendChild(cap1);

  const modeSeg = el("div", "seg rp-modes");
  modeSeg.setAttribute("role", "group");
  modeSeg.setAttribute("aria-label", "Replay mode");
  for (const [key, label] of MODES) {
    const b = el("button", "", label);
    b.type = "button";
    b.dataset.mode = key;
    b.onclick = async () => {
      if (S.mode === key) return;
      S.mode = key;
      if (await want()) layout();
    };
    modeSeg.appendChild(b);
  }
  const pickers = el("div", "rp-row rp-picks");
  const play = el("button", "btn rp-play", "Play");
  play.type = "button";
  const slider = el("input", "rp-slider");
  slider.type = "range";
  slider.min = "0";
  slider.max = "1000";
  slider.step = "1";
  slider.setAttribute("aria-label", "Replay position");
  const speedSeg = el("div", "seg rp-speed");
  speedSeg.setAttribute("role", "group");
  speedSeg.setAttribute("aria-label", "Replay speed");
  for (const s of SPEEDS) {
    const b = el("button", "", `${s}x`);
    b.type = "button";
    b.dataset.speed = String(s);
    b.onclick = () => {
      S.speed = s;
      syncSpeed();
      scrub();
    };
    speedSeg.appendChild(b);
  }
  const readout = el("div", "rp-readout");
  readout.setAttribute("role", "status");
  const key = el("div", "rp-key");
  const stats = el("div", "rp-stats");
  const bar = el("div", "rp-row rp-bar");
  bar.append(play, slider, speedSeg, readout);
  const top = el("div", "rp-row");
  top.appendChild(modeSeg);
  host.replaceChildren(top, pickers, bar, key, stats);
  host.dataset.state = "loading";
  slider.value = String(Math.round(S.frac * 1000));
  syncSpeed();

  play.onclick = () => setPlaying(!S.playing);
  slider.oninput = () => {
    S.frac = Number(slider.value) / 1000;
    setPlaying(false);
    scrub();
  };

  function syncSpeed() {
    speedSeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(Number(b.dataset.speed) === S.speed)));
  }

  function setPlaying(on) {
    S.playing = on;
    cancelAnimationFrame(raf);
    clearInterval(tick);
    play.textContent = on ? "Pause" : "Play";
    play.setAttribute("aria-pressed", String(on));
    if (!on) return;
    if (S.frac >= 1) S.frac = 0;
    if (reduced()) tick = setInterval(() => step((S.speed * STEP_MS) / span()), STEP_MS);
    else {
      last = performance.now();
      raf = requestAnimationFrame(loop);
    }
  }
  function loop(now) {
    const dt = now - last;
    last = now;
    step((dt * S.speed) / span());
    if (S.playing) raf = requestAnimationFrame(loop);
  }
  function step(df) {
    S.frac = Math.min(1, S.frac + df);
    slider.value = String(Math.round(S.frac * 1000));
    scrub();
    if (S.frac >= 1) setPlaying(false);
  }

  function ensureProj() {
    const asp = bridge.asp();
    if (asp !== projAsp) {
      proj = new Map();
      projAsp = asp;
    }
    for (const [name, tr] of data?.tracks ?? []) {
      if (!tr || proj.has(name)) continue;
      const px = new Float32Array(tr.x.length), py = new Float32Array(tr.y.length);
      for (let i = 0; i < px.length; i++) {
        px[i] = tr.x[i] / 100;
        py[i] = (tr.y[i] / 100) * asp;
      }
      const mt = tr.marks.map((m) => m.t);
      const mx = tr.marks.map((m) => m.x / 100);
      const my = tr.marks.map((m) => (m.y / 100) * asp);
      proj.set(name, { tr, px, py, mt, mx, my });
    }
  }

  const present = () => data?.present ?? [];
  const byName = (n) => proj.get(n);
  const single = () => byName(S.who);
  const runOf = (name, from) => {
    const p = byName(name);
    const r = p && runsOf(p.tr).find((x) => x.from === from);
    return r ? { p, r } : null;
  };
  const wanted = () => (S.mode === "compare" ? S.picks : S.mode === "side" ? [S.ca, S.cb] : [S.who]).filter(Boolean);

  function choose(rows = present()) {
    const names = rows.map((q) => q.character);
    const biggest = [...rows].sort((p, q) => q.points - p.points);
    if (!names.includes(S.who)) S.who = names.includes(state.ch) ? state.ch : (biggest[0]?.character ?? null);
    S.picks = S.picks.filter((n) => names.includes(n));
    if (S.picks.length < 2) S.picks = biggest.slice(0, MAX_COMPARE).map((q) => q.character);
    if (!names.includes(S.ca)) S.ca = S.who;
    if (!names.includes(S.cb)) S.cb = biggest.find((q) => q.character !== S.ca)?.character ?? S.ca;
  }

  async function want() {
    const mine = ++asking;
    const here = data;
    if (!here) return false;
    choose();
    await fetchTracks(bridge.map(), wanted()).catch(() => null);
    return mine === asking && here === data;
  }

  function fixState() {
    ensureProj();
    const p = byName(S.who);
    if (p) {
      const runs = runsOf(p.tr);
      if (!runs.some((r) => r.from === S.run)) S.run = runs[0].from;
      const lvls = levelList(p.tr);
      if (!lvls.includes(S.lo) || !lvls.includes(S.hi)) {
        S.lo = lvls[0] ?? null;
        S.hi = lvls[lvls.length - 1] ?? null;
      }
      if (!S.from || !S.to) {
        S.from = dayKey(p.tr.t[0]);
        S.to = dayKey(p.tr.t[p.tr.t.length - 1]);
      }
    }
    const left = byName(S.ca), right = byName(S.cb);
    const lr = left && runsOf(left.tr), rr = right && runsOf(right.tr);
    if (lr && !lr.some((r) => r.from === S.a)) S.a = lr[0].from;
    if (rr && !rr.some((r) => r.from === S.b)) S.b = (S.cb === S.ca ? rr.find((r) => r.from !== S.a) ?? rr[0] : rr[0]).from;
  }
  const levelList = (tr) => [...new Set(tr.levels.map((l) => l[1]))];

  function scene(frac) {
    ensureProj();
    if (!proj.size) return { panes: [], elapsed: 0 };
    const one = (p, lo, hi, extra) => ({ p, lo, hi, T: lo + frac * (hi - lo), ...extra });
    if (S.mode === "compare") {
      const used = new Set();
      const entries = S.picks.map((n) => byName(n)).filter(Boolean).map((p) => {
        let color = CLASS_COLORS[p.tr.class_file.toLowerCase()];
        if (!color || used.has(color)) color = PALETTE.find((c) => !used.has(c)) ?? ROUTE;
        used.add(color);
        return one(p, p.tr.t[0], p.tr.t[p.tr.t.length - 1], { color, head: true });
      });
      return { panes: [{ entries }], elapsed: 0 };
    }
    if (S.mode === "side") {
      const picked = [runOf(S.ca, S.a), runOf(S.cb, S.b)];
      if (!picked[0] || !picked[1]) return { panes: [], elapsed: 0 };
      const longest = Math.max(...picked.map((x) => x.r.to - x.r.from), 1);
      const elapsed = frac * longest;
      const panes = picked.map((x) => ({
        entries: [{ p: x.p, lo: x.r.from, hi: x.r.to, T: x.r.from + Math.min(elapsed, x.r.to - x.r.from), color: ROUTE, arrow: true, marks: true, ghost: true }],
        run: x,
      }));
      return { panes, elapsed };
    }
    const p = single();
    if (!p) return { panes: [], elapsed: 0 };
    const tr = p.tr;
    const first = tr.t[0], end = tr.t[tr.t.length - 1];
    let lo = first, hi = end;
    if (S.mode === "run") {
      const r = runsOf(tr).find((x) => x.from === S.run);
      if (r) [lo, hi] = [r.from, r.to];
    } else if (S.mode === "levels") {
      if (S.lo !== null && S.hi !== null) {
        const a = Math.min(S.lo, S.hi), b = Math.max(S.lo, S.hi);
        lo = tr.levels.find((l) => l[1] === a)?.[0] ?? first;
        hi = tr.levels.find((l) => l[1] > b)?.[0] ?? end + 1;
      }
    } else {
      lo = Date.parse(`${S.from}T00:00`);
      hi = Date.parse(`${S.to}T00:00`) + DAY - 1;
      if (!(hi > lo)) hi = lo + DAY - 1;
    }
    const run = S.mode === "run";
    return { panes: [{ entries: [one(p, lo, hi, { color: ROUTE, arrow: run, marks: run, ghost: run, head: !run })] }], elapsed: 0 };
  }

  function span() {
    const s = scene(1);
    return Math.max(1, ...s.panes.flatMap((pn) => pn.entries.map((e) => e.hi - e.lo)));
  }

  function bounds() {
    const s = scene(1);
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const pn of s.panes)
      for (const e of pn.entries) {
        const a = lower(e.p.tr.t, e.lo), b = upper(e.p.tr.t, e.hi);
        for (let i = a; i < b; i++) {
          const x = e.p.px[i], y = e.p.py[i];
          if (x < x0) x0 = x;
          if (x > x1) x1 = x;
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
        }
      }
    return isFinite(x0) ? [x0, y0, x1, y1] : null;
  }

  function trace(c, p, a, b, X, Y) {
    const n = b - a;
    if (n <= 0) return;
    const stride = Math.max(1, Math.ceil(n / MAX_DRAW));
    const br = p.tr.breaks;
    let bi = lower(br, a + 1);
    let pen = false;
    const put = (i) => {
      let cut = !pen;
      while (bi < br.length && br[bi] <= i) {
        cut = true;
        bi++;
      }
      if (cut) c.moveTo(X(p.px[i]), Y(p.py[i]));
      else c.lineTo(X(p.px[i]), Y(p.py[i]));
      pen = true;
    };
    for (let i = a; i < b; i += stride) put(i);
    if ((b - 1 - a) % stride) put(b - 1);
  }

  function stroke(c, color, k, alpha) {
    c.strokeStyle = color;
    c.lineWidth = 6 * k;
    c.globalAlpha = 0.28 * alpha;
    c.stroke();
    c.lineWidth = 2 * k;
    c.globalAlpha = alpha;
    c.stroke();
    c.globalAlpha = 1;
  }

  function direction(e, i, i0, X, Y, hx, hy) {
    const f = e.p.tr.facing[i];
    if (f >= 0) {
      const counterClockwiseFromNorth = (f * Math.PI) / 8;
      return [-Math.sin(counterClockwiseFromNorth), -Math.cos(counterClockwiseFromNorth)];
    }
    for (let j = i - 1; j >= Math.max(i0, i - 40); j--) {
      if (hasBreak(e.p.tr.breaks, j + 1)) break;
      const dx = hx - X(e.p.px[j]), dy = hy - Y(e.p.py[j]);
      const len = Math.hypot(dx, dy);
      if (len > 1.5) return [dx / len, dy / len];
    }
    return null;
  }

  function drawEntry(c, v, W, H, e) {
    const k = devicePixelRatio;
    const sx = W / v.w, sy = H / v.h;
    const X = (x) => (x - v.x) * sx;
    const Y = (y) => (y - v.y) * sy;
    const { p, lo, hi, T } = e;
    const t = p.tr.t;
    const i0 = lower(t, lo), i1 = upper(t, T);
    const out = { points: 0, marks: 0, arrow: null };
    if (e.ghost) {
      c.beginPath();
      trace(c, p, i0, upper(t, hi), X, Y);
      c.lineWidth = 2 * k;
      c.strokeStyle = e.color;
      c.globalAlpha = 0.16;
      c.stroke();
      c.globalAlpha = 1;
    }
    if (i1 <= i0) return out;
    out.points = i1 - i0;
    let hx = X(p.px[i1 - 1]), hy = Y(p.py[i1 - 1]);
    c.lineJoin = "round";
    c.lineCap = "round";
    c.beginPath();
    trace(c, p, i0, i1, X, Y);
    if (i1 < t.length && !hasBreak(p.tr.breaks, i1) && t[i1] > t[i1 - 1] && t[i1] - t[i1 - 1] <= 30_000) {
      const f = (T - t[i1 - 1]) / (t[i1] - t[i1 - 1]);
      hx += (X(p.px[i1]) - hx) * f;
      hy += (Y(p.py[i1]) - hy) * f;
      c.lineTo(hx, hy);
    }
    stroke(c, e.color, k, 1);
    if (e.marks) out.marks = drawMarks(c, e, X, Y, k);
    if (e.arrow) {
      const d = direction(e, i1 - 1, i0, X, Y, hx, hy);
      if (d) {
        const s = 9 * k;
        const [dx, dy] = d;
        c.beginPath();
        c.moveTo(hx + dx * s * 1.2, hy + dy * s * 1.2);
        c.lineTo(hx - dx * s * 0.8 - dy * s * 0.7, hy - dy * s * 0.8 + dx * s * 0.7);
        c.lineTo(hx - dx * s * 0.8 + dy * s * 0.7, hy - dy * s * 0.8 - dx * s * 0.7);
        c.closePath();
        c.fillStyle = "#f0f1f3";
        c.fill();
        c.lineWidth = 1.5 * k;
        c.strokeStyle = e.color;
        c.stroke();
        out.arrow = Math.round((Math.atan2(dx, -dy) * 180) / Math.PI);
      }
    } else if (e.head) {
      c.beginPath();
      c.arc(hx, hy, 4.5 * k, 0, Math.PI * 2);
      c.fillStyle = e.color;
      c.fill();
      c.lineWidth = 1.5 * k;
      c.strokeStyle = "#f0f1f3";
      c.stroke();
    }
    return out;
  }

  function drawMarks(c, e, X, Y, k) {
    const { p, lo, T } = e;
    const a = lower(p.mt, lo), b = upper(p.mt, T);
    const stride = Math.max(1, Math.ceil((b - a) / 4000));
    const recent = Math.max(1500, 700 * S.speed);
    const still = reduced();
    let drawn = 0;
    for (let i = a; i < b; i++) {
      const fresh = T - p.mt[i] < recent;
      if (!fresh && (i - a) % stride) continue;
      const m = p.tr.marks[i];
      const x = X(p.mx[i]), y = Y(p.my[i]);
      const big = m.kind === "death" || m.kind === "level";
      c.fillStyle = MARK_COLOR[m.kind];
      c.beginPath();
      c.arc(x, y, (fresh ? 4 : big ? 3.5 : 2.5) * k, 0, Math.PI * 2);
      c.globalAlpha = fresh ? 1 : 0.6;
      c.fill();
      c.globalAlpha = 1;
      if (fresh && !still) {
        const f = (T - p.mt[i]) / recent;
        c.beginPath();
        c.arc(x, y, (5 + 16 * f) * k, 0, Math.PI * 2);
        c.strokeStyle = MARK_COLOR[m.kind];
        c.lineWidth = 1.5 * k;
        c.globalAlpha = 1 - f;
        c.stroke();
        c.globalAlpha = 1;
      }
      drawn++;
    }
    return drawn;
  }

  function sizeTo(canvas) {
    const w = Math.round(canvas.clientWidth * devicePixelRatio), h = Math.round(canvas.clientHeight * devicePixelRatio);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
  }

  function paintOver(over, pane) {
    sizeTo(over);
    const c = over.getContext("2d");
    c.clearRect(0, 0, over.width, over.height);
    const v = bridge.view();
    let points = 0, marks = 0, arrow = null;
    if (v && pane)
      for (const e of pane.entries) {
        const got = drawEntry(c, v, over.width, over.height, e);
        points += got.points;
        marks += got.marks;
        if (got.arrow !== null) arrow = got.arrow;
      }
    over.dataset.points = String(points);
    over.dataset.marks = String(marks);
    over.dataset.arrow = arrow === null ? "none" : String(arrow);
  }

  function scrub() {
    if (!data) return;
    const s = scene(S.frac);
    paintOver(over1, s.panes[0]);
    if (pane2) paintOver(pane2.over, s.panes[1]);
    describe(s);
  }

  function frame() {
    if (!data) return;
    if (pane2 && bridge.view()) {
      sizeTo(pane2.canvas);
      const c = pane2.canvas.getContext("2d");
      c.clearRect(0, 0, pane2.canvas.width, pane2.canvas.height);
      bridge.paint(c, pane2.canvas.width, pane2.canvas.height);
    }
    scrub();
  }

  function describe(s) {
    const empty = !s.panes.length || s.panes.every((pn) => pn.entries.every((e) => upper(e.p.tr.t, e.hi) <= lower(e.p.tr.t, e.lo)));
    if (S.mode === "compare") {
      readout.textContent = empty ? "" : `${Math.round(S.frac * 100)}% of each route`;
      const names = s.panes[0]?.entries ?? [];
      key.querySelectorAll(".rp-lv").forEach((n, i) => {
        const lv = names[i] && levelAt(names[i].p.tr, names[i].T);
        n.textContent = lv ? `Level ${lv}` : "";
      });
    } else if (S.mode === "side") {
      readout.textContent = s.panes.length ? `Elapsed ${dur(s.elapsed / 1000)}` : "";
    } else {
      const e = s.panes[0]?.entries[0];
      if (!e || empty) readout.textContent = e ? "No points in this range" : "";
      else {
        const lv = levelAt(e.p.tr, e.T);
        readout.textContent = `${shortDay(e.T)} ${clockExact(e.T)}${lv ? ` · Level ${lv}` : ""}`;
      }
    }
    readout.dataset.frac = S.frac.toFixed(3);
  }

  function captions(s) {
    const set = (cap, pn) => {
      cap.hidden = S.mode !== "side" || !pn;
      if (!cap.hidden) cap.textContent = `${displayName(pn.run.p.tr.character)} · ${dayTime(pn.run.r.from)}`;
    };
    set(cap1, s.panes[0]);
    if (pane2) set(pane2.cap, s.panes[1]);
  }

  function field(label, control) {
    const w = el("label", "rp-field");
    w.append(elText("span", "", label), control);
    return w;
  }
  function select(label, rows, value, on) {
    const sel = el("select");
    sel.setAttribute("aria-label", label);
    for (const [v, text] of rows) {
      const o = el("option");
      o.value = String(v);
      o.textContent = text;
      sel.appendChild(o);
    }
    sel.value = String(value);
    sel.onchange = () => on(sel.value);
    return field(label, sel);
  }

  function changed() {
    fixState();
    bridge.refit();
    refresh();
  }

  function refresh() {
    const s = scene(S.frac);
    captions(s);
    buildStats(s);
    scrub();
  }

  function buildPickers() {
    pickers.replaceChildren();
    key.replaceChildren();
    modeSeg.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.dataset.mode === S.mode)));
    if (!present().length) return;
    const people = present().map((q) => [q.character, displayName(q.character)]);
    const who = () => {
      if (people.length < 2) return;
      pickers.appendChild(select("Character", people, S.who, async (v) => {
        S.who = v;
        S.run = null;
        S.lo = null;
        S.from = "";
        if (!(await want())) return;
        changed();
        buildPickers();
      }));
    };
    const p = single();
    if (!p && S.mode !== "compare" && S.mode !== "side") {
      who();
      return;
    }
    if (S.mode === "run") {
      who();
      pickers.appendChild(select("Run", runsOf(p.tr).map((r) => [r.from, `${dayTime(r.from)} · ${dur(r.seconds)}`]), S.run, (v) => {
        S.run = Number(v);
        changed();
      }));
    } else if (S.mode === "levels") {
      who();
      const rows = levelList(p.tr).map((l) => [l, `Level ${l}`]);
      pickers.appendChild(select("From", rows, S.lo, (v) => {
        S.lo = Number(v);
        changed();
      }));
      pickers.appendChild(select("To", rows, S.hi, (v) => {
        S.hi = Number(v);
        changed();
      }));
    } else if (S.mode === "dates") {
      who();
      for (const [label, prop] of [["From", "from"], ["To", "to"]]) {
        const input = el("input");
        input.type = "date";
        input.value = S[prop];
        input.setAttribute("aria-label", label);
        input.onchange = () => {
          if (!input.value) return;
          S[prop] = input.value;
          changed();
        };
        pickers.appendChild(field(label, input));
      }
    } else if (S.mode === "compare") {
      if (present().length < 2) pickers.appendChild(elText("div", "rp-note", "Compare needs two characters with points on this map."));
      for (const [name] of people) {
        const b = elText("button", "rp-chip", displayName(name));
        b.type = "button";
        b.dataset.character = name;
        b.setAttribute("aria-pressed", String(S.picks.includes(name)));
        b.onclick = async () => {
          const on = S.picks.includes(name);
          if (on ? S.picks.length <= 2 : S.picks.length >= MAX_COMPARE) return;
          S.picks = on ? S.picks.filter((n) => n !== name) : [...S.picks, name];
          b.setAttribute("aria-pressed", String(!on));
          if (!(await want())) return;
          buildKey();
          changed();
        };
        pickers.appendChild(b);
      }
      buildKey();
    } else {
      for (const [side, character, run] of [["Left", "ca", "a"], ["Right", "cb", "b"]]) {
        if (people.length > 1)
          pickers.appendChild(select(`${side} character`, people, S[character], async (v) => {
            S[character] = v;
            S[run] = null;
            if (!(await want())) return;
            changed();
            buildPickers();
          }));
        const q = byName(S[character]);
        if (q) pickers.appendChild(select(`${side} run`, runsOf(q.tr).map((r) => [r.from, `${dayTime(r.from)} · ${dur(r.seconds)}`]), S[run], (v) => {
          S[run] = Number(v);
          changed();
        }));
      }
    }
  }

  function buildKey() {
    key.replaceChildren();
    for (const e of scene(1).panes[0]?.entries ?? []) {
      const item = el("div", "rp-key-item");
      const sw = el("i", "rp-sw");
      sw.style.background = e.color;
      item.append(sw, elText("span", "", displayName(e.p.tr.character)), elText("span", "rp-lv", ""));
      key.appendChild(item);
    }
  }

  const FIGURES = [
    ["Time", (r) => r.seconds, (r) => dur(r.seconds), true],
    ["XP/h", (r) => r.xp_h, (r) => num(r.xp_h), false],
    ["Gold/h", (r) => r.copper_h, (r) => money(r.copper_h), false],
    ["Kills", (r) => r.kills, (r) => num(r.kills), false],
    ["Items", (r) => r.items, (r) => num(r.items), false],
  ];
  function buildStats(s) {
    stats.replaceChildren();
    if (S.mode !== "side" || s.panes.length < 2) return;
    const [A, B] = s.panes.map((pn) => pn.run.r);
    s.panes.forEach((pn, side) => {
      const box = el("div", "rp-stat");
      box.dataset.side = String(side);
      for (const [label, val, fmt, lowerWins] of FIGURES) {
        const mine = val(side ? B : A), theirs = val(side ? A : B);
        const better = mine !== theirs && (lowerWins ? mine < theirs : mine > theirs);
        const cell = el("div", "rp-fig" + (better ? " rp-best" : ""));
        if (better) cell.title = "Better";
        cell.append(elText("span", "", label), elText("b", "", fmt(side ? B : A)));
        box.appendChild(cell);
      }
      stats.appendChild(box);
    });
  }

  function layout() {
    setPlaying(false);
    fixState();
    const wantSide = S.mode === "side" && proj.size;
    bridge.panes.classList.toggle("rp-side", !!wantSide);
    if (wantSide && !pane2) {
      const stage = el("div", "map-stage rp-pane2");
      const canvas = el("canvas", "map-canvas");
      const over = el("canvas", "rp-over");
      const cap = el("div", "rp-cap");
      stage.append(canvas, over, cap);
      bridge.panes.appendChild(stage);
      pane2 = { stage, canvas, over, cap };
    } else if (!wantSide && pane2) {
      pane2.stage.remove();
      pane2 = null;
    }
    buildPickers();
    host.dataset.mode = S.mode;
    refresh();
    const mine = token;
    requestAnimationFrame(() => requestAnimationFrame(() => mine === token && data && changed()));
  }

  async function prepare() {
    const map = bridge.map();
    const mine = ++token;
    if (S.ch !== state.ch) Object.assign(S, { ch: state.ch, who: null, run: null, lo: null, hi: null, from: "", to: "", ca: null, cb: null, a: null, b: null });
    if (S.map !== map) Object.assign(S, { map, run: null, lo: null, hi: null, from: "", to: "", ca: null, cb: null, a: null, b: null });
    if (shown !== map || !data) {
      data = null;
      shown = null;
      host.dataset.state = "loading";
      paintOver(over1, null);
      if (pane2) paintOver(pane2.over, null);
    }
    let m = null;
    try {
      const guess = wanted();
      if (!guess.length && state.ch) guess.push(state.ch);
      m = await fetchTracks(map, guess);
      choose(m.present);
      m = await fetchTracks(map, wanted());
    } catch {
      m = null;
    }
    if (mine !== token) return null;
    return () => {
      if (mine !== token) return;
      const same = shown === map && data !== null;
      if (!same) data = m?.present.length ? m : null;
      shown = map;
      ensureProj();
      if (same) return;
      if (!data) {
        host.dataset.state = "empty";
        pickers.replaceChildren(elText("div", "rp-note", "No points recorded on this map."));
        readout.textContent = "";
        key.replaceChildren();
        stats.replaceChildren();
        bridge.panes.classList.remove("rp-side");
        if (pane2) {
          pane2.stage.remove();
          pane2 = null;
        }
        paintOver(over1, null);
        return;
      }
      host.dataset.state = "ready";
      layout();
    };
  }

  function stop() {
    token++;
    setPlaying(false);
    over1.remove();
    cap1.remove();
    pane2?.stage.remove();
    pane2 = null;
    bridge.panes.classList.remove("rp-side");
    host.replaceChildren();
    delete host.dataset.state;
    delete host.dataset.mode;
  }

  return { prepare, frame, bounds, stop };
}
