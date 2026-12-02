// Dungeons: a list of every dungeon and raid, and for the one picked its runs, bosses, creatures, loot and a
// floor map. An instance the app carries floor plans for (app/maps-dark/instances) is drawn on those plans, with
// kill places on the plan and level that hold them and boss pins from recorded kills, or from the game's encounter
// journal (bosses.json there) for a boss with no recorded kill, with or without OpenMap.
// Any other instance takes its catalog, boss order, floor pictures and boss pins from the player's OpenMap
// install; the runs, kills and kill places come from the recorded lines, so every page also reads without OpenMap.

import { invoke, el, elText, state, esc, num, dur, tile, tiles, fillRow, spark, tip, wireTips, openmapMissing, niceTicks, dayTime, shortDay } from "../lib.js";
import { counted, play } from "../motion.js";
import { C } from "./mapstyle.js";
import { momentsOf, thumbnail, lightbox, momentName } from "../shots.js";
import { shareButton } from "../sharecard.js";
import { dungeonSpec } from "../sharespecs.js";

const TABS = [
  ["overview", "Overview"],
  ["bosses", "Bosses"],
  ["creatures", "Creatures"],
  ["loot", "Loot"],
  ["map", "Map"],
];
const QUALITY = ["poor", "common", "uncommon", "rare", "epic", "legendary"];
const RUN_LIST_LIMIT = 50;
const SPARK_RUNS = 30;
const CREATURE_LIMIT = 40;
const COUNTED_ROWS = 12;
const LOOT_CREATURES = 24;
const BOSS_LOOT_ROWS = 8;
const FLOOR_W = 1002;
const FLOOR_H = 668;
const SCALE = 2;
const WORLD_ORIGIN = 17066.67;
const TENTH = 10;
const NO_CREATURE = "";
const MAX_ZOOM = 6;
const WHEEL_STEP = 1.15;
const BUTTON_STEP = 1.3;
const DRAG_SLOP = 3;
const SURVEY_CREDIT = "Terrain © Blizzard Entertainment. Drawn by Scarlet.";

const CLASSIFICATION = { elite: "Elite", rare: "Rare", rareelite: "Rare elite", worldboss: "World boss", boss: "Boss" };

const norm = (s) => String(s ?? "").trim().toLowerCase();
const pct = (v) => `${v >= 10 || v === 0 ? Math.round(v) : v.toFixed(1)}%`;
const levelRange = (d) => (d.max_level > 0 ? (d.min_level === d.max_level || d.min_level <= 0 ? `Level ${d.max_level}` : `Level ${d.min_level} to ${d.max_level}`) : "");
const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;
const qualityVar = (q) => (QUALITY[q] ? `var(--q-${QUALITY[q]})` : "var(--text)");

function panel(title) {
  const p = el("div", "panel");
  if (title) p.append(elText("h3", "", title));
  return p;
}

const line = (text) => el("div", "empty", esc(text));

export function cleanup() {
  tip();
}

function entries(data) {
  const recorded = new Map(data.book.dungeons.map((d) => [d.instance, d]));
  const list = [];
  for (const rec of data.book.dungeons) {
    const cat = data.dungeons.find((c) => c.instance === rec.instance) ?? null;
    list.push({ instance: rec.instance, name: cat?.name || rec.name || `Instance ${rec.instance}`, cat, rec });
  }
  const rest = data.dungeons.filter((c) => !recorded.has(c.instance)).sort((a, b) => a.min_level - b.min_level || a.name.localeCompare(b.name));
  for (const cat of rest) list.push({ instance: cat.instance, name: cat.name, cat, rec: null });
  return list;
}

function listItem(e, tab) {
  const a = el("a", `dg-item${e.rec ? "" : " dg-dim"}`);
  a.href = `#dungeons/${e.instance}/${tab}`;
  a.dataset.instance = String(e.instance);
  a.append(elText("div", "dg-name", e.name));
  const bits = [];
  const range = e.cat ? levelRange(e.cat) : "";
  if (range) bits.push(range);
  if (e.rec) {
    bits.push(plural(e.rec.runs.length, "run", "runs"));
    const last = e.rec.runs[e.rec.runs.length - 1];
    if (last) bits.push(shortDay(last.start * 1000));
  }
  if (bits.length) a.append(elText("div", "dg-sub", bits.join(" · ")));
  return a;
}

function median(values) {
  if (!values.length) return null;
  const s = [...values].sort((a, b) => a - b);
  const mid = Math.floor(s.length / 2);
  return s.length % 2 ? s[mid] : Math.round((s[mid - 1] + s[mid]) / 2);
}

const SHOT_LEAD_MS = 1000;
const SHOT_TRAIL_MS = 5000;

function shotsByRun(runs, shots) {
  const by = new Map(runs.map((r) => [r, []]));
  for (const m of shots) {
    let pick = null;
    let best = Infinity;
    for (const r of runs) {
      const start = r.start * 1000;
      const end = r.end * 1000;
      const away = m.ms < start ? start - m.ms : m.ms > end ? m.ms - end : 0;
      const reach = m.ms < start ? SHOT_LEAD_MS : SHOT_TRAIL_MS;
      if (away <= reach && away < best) {
        pick = r;
        best = away;
      }
    }
    if (pick) by.get(pick).push(m);
  }
  return by;
}

function runShots(row, shots, all) {
  if (!shots.length) return;
  const box = el("div", "dg-shots");
  for (const m of shots) {
    const open = el("button", "shot shot-row");
    open.type = "button";
    open.dataset.file = m.file;
    open.setAttribute("aria-label", `${momentName(m)} screenshot`);
    open.append(thumbnail(m.file, momentName(m)));
    open.onclick = () => lightbox(all, all.indexOf(m));
    box.append(open);
  }
  row.append(box);
}

function overview(e, bossShots) {
  const rec = e.rec;
  if (!rec || !rec.runs.length) return [line("No runs recorded yet")];
  const runs = rec.runs;
  const secs = runs.reduce((n, r) => n + r.secs, 0);
  const done = runs.filter((r) => r.complete && r.secs > 0).map((r) => r.secs);
  const kills = runs.reduce((n, r) => n + r.kills, 0);
  const bossKills = rec.bosses.reduce((n, b) => n + b.kills, 0);
  const perHour = secs >= 60 ? Math.round(kills / (secs / 3600)) : null;
  const list = [
    tile("Runs", num(runs.length), `${num(runs.filter((r) => r.complete).length)} complete`, { count: [runs.length, num] }),
    tile("Time inside", dur(secs), `Average ${dur(secs / runs.length)}`, { count: [Math.floor(secs), dur] }),
    tile("Fastest run", done.length ? dur(Math.min(...done)) : "None", done.length ? `Of ${plural(done.length, "complete run", "complete runs")}` : "No complete run yet", done.length ? { count: [Math.floor(Math.min(...done)), dur] } : {}),
    tile("Median run", done.length ? dur(median(done)) : "None", done.length ? `Of ${plural(done.length, "complete run", "complete runs")}` : "No complete run yet", done.length ? { count: [Math.floor(median(done)), dur] } : {}),
    tile("Bosses killed", num(bossKills), e.cat?.bosses.length ? `${num(e.cat.bosses.length)} in the dungeon` : "", { count: [bossKills, num] }),
    tile("Deaths", num(rec.deaths), runs.length ? `${(rec.deaths / runs.length).toFixed(1)} a run` : "", { count: [rec.deaths, num] }),
    tile("Kills an hour", perHour == null ? "None" : num(perHour), `${num(kills)} kills`, perHour == null ? {} : { count: [perHour, num] }),
  ];
  const grid = tiles(fillRow(list, 4), 4);
  const out = [grid];
  const times = runs.map((r) => r.secs).slice(-SPARK_RUNS);
  const trend = panel("Run times");
  if (times.length > 1) {
    const box = el("div", "dg-spark");
    box.append(spark(times, { w: 480, h: 56, form: "cols" }), elText("span", "sc-sub", `Last ${num(times.length)} runs, oldest left`));
    trend.append(box);
  } else {
    trend.append(line("One run so far"));
  }
  out.push(trend);
  const log = panel("Runs");
  const fastest = runs.filter((r) => r.complete && r.secs > 0).reduce((best, r) => (!best || r.secs < best.secs ? r : best), null);
  if (fastest && state.ch) {
    const line = el("div", "share-line");
    line.append(shareButton(() => dungeonSpec(state.ch, e.name, fastest, (bossShots ?? []).find((m) => m.ms >= fastest.start * 1000 - SHOT_LEAD_MS && m.ms <= fastest.end * 1000 + SHOT_TRAIL_MS)), { label: "Share fastest run" }));
    log.append(line);
  }
  const head = el("div", "dg-run dg-heads");
  for (const t of ["Started", "Time", "Bosses", "Kills", "Deaths", "Group"]) head.append(elText("span", "sc-label", t));
  log.append(head);
  const shown = [...runs].reverse().slice(0, RUN_LIST_LIMIT);
  const byRun = shotsByRun(runs, bossShots);
  const inShown = shown.flatMap((r) => byRun.get(r));
  for (const r of shown) {
    const row = el("div", `dg-run${r.complete ? " dg-complete" : ""}`);
    row.append(
      elText("span", "dg-when", dayTime(r.start * 1000)),
      elText("b", "", dur(r.secs)),
      elText("span", "", num(r.bosses)),
      elText("span", "", num(r.kills)),
      elText("span", "", num(r.deaths)),
      elText("span", "dg-dim-text", r.group_size > 0 ? plural(r.group_size, "player", "players") : ""),
    );
    if (r.complete) row.dataset.tip = "Complete|Every boss was killed";
    runShots(row, byRun.get(r), inShown);
    log.append(row);
  }
  if (runs.length > RUN_LIST_LIMIT) log.append(elText("p", "dim", `Showing the newest ${RUN_LIST_LIMIT} of ${num(runs.length)}.`));
  out.push(log);
  return out;
}

function dropBars(rows, limit) {
  const wrap = el("div", "sc-bars");
  rows.slice(0, limit).forEach((d, n) => {
    const row = el("div", "row");
    const v = (d.rate ?? 0) * 100;
    const name = elText("span", "", d.item_name || `Item ${d.item}`);
    name.style.color = qualityVar(d.quality);
    const value = el("b", "", d.looted > 0 ? `${pct(v)} <small>${num(d.drops)}/${num(d.looted)}</small>` : num(d.drops));
    const bar = el("i");
    bar.style.setProperty("--w", `${Math.min(100, v).toFixed(1)}%`);
    bar.style.setProperty("--n", String(n));
    bar.style.setProperty("--c", qualityVar(d.quality));
    row.append(name, value, bar);
    wrap.append(row);
  });
  return wrap;
}

const byRate = (a, b) => b.drops - a.drops || (a.item_name || "").localeCompare(b.item_name || "");

function bossRows(e) {
  const recorded = e.rec?.bosses ?? [];
  const byName = new Map(recorded.map((b) => [norm(b.name), b]));
  const used = new Set();
  const rows = [];
  for (const name of e.cat?.bosses ?? []) {
    const hit = byName.get(norm(name)) ?? null;
    if (hit) used.add(hit);
    rows.push({ name, stat: hit });
  }
  for (const b of recorded) if (!used.has(b)) rows.push({ name: b.name || `Encounter ${b.encounter}`, stat: b });
  return rows;
}

function bosses(e) {
  const rows = bossRows(e);
  if (!rows.length) return [line("No bosses recorded yet")];
  const out = [];
  rows.forEach(({ name, stat }, i) => {
    const sec = el("section", `lt-creature dg-boss${stat ? "" : " dg-dim"}`);
    const head = el("div", "lt-head");
    head.append(elText("h4", "", `${i + 1}. ${name}`));
    const bits = [];
    if (stat) {
      bits.push(plural(stat.kills, "kill", "kills"));
      if (stat.wipes) bits.push(plural(stat.wipes, "wipe", "wipes"));
      if (stat.best_secs != null) bits.push(`Best ${dur(stat.best_secs)}`);
    } else {
      bits.push("Not killed");
    }
    head.append(elText("span", "", bits.join(" · ")));
    sec.append(head);
    if (stat?.loot.length) {
      sec.append(dropBars([...stat.loot].sort(byRate), BOSS_LOOT_ROWS));
      const more = stat.loot.length - BOSS_LOOT_ROWS;
      if (more > 0) sec.append(elText("p", "dim", `${plural(more, "more item", "more items")}`));
    } else if (stat) {
      sec.append(elText("p", "dim", "No loot recorded"));
    }
    out.push(sec);
  });
  const grid = el("div", "lt-grid");
  grid.append(...out);
  return [grid];
}

function creatures(e) {
  const list = e.rec?.creatures ?? [];
  if (!list.length) return [line("No kills recorded yet")];
  const total = list.reduce((n, c) => n + c.kills, 0) || 1;
  const head = el("div", "dg-creature dg-heads");
  for (const t of ["Creature", "Kills", "Share", "Level", "Kind"]) head.append(elText("span", "sc-label", t));
  const out = [head];
  for (const [n, c] of list.slice(0, CREATURE_LIMIT).entries()) {
    const row = el("div", "dg-creature");
    const share = (c.kills / total) * 100;
    const kind = [CLASSIFICATION[norm(c.classification).replace(/\s+/g, "")] ?? "", c.creature_type].filter(Boolean).join(" · ");
    const bar = el("span", "dg-share");
    const fill = el("i");
    fill.style.width = `${share.toFixed(1)}%`;
    fill.style.setProperty("--n", String(n));
    bar.append(fill, elText("em", "", pct(share)));
    const kills = elText("b", "", num(c.kills));
    if (n < COUNTED_ROWS) counted(kills, c.kills, num);
    row.append(elText("span", "dg-cname", c.name || `Creature ${c.npc}`), kills, bar, elText("span", "", c.level != null ? String(c.level) : ""), elText("span", "dg-dim-text", kind));
    out.push(row);
  }
  if (list.length > CREATURE_LIMIT) out.push(elText("p", "dim", `Showing ${CREATURE_LIMIT} of ${num(list.length)}.`));
  return out;
}

function lootTab(e) {
  const rows = e.rec?.loot ?? [];
  if (!rows.length) return [line("No loot recorded yet")];
  const byNpc = new Map();
  for (const d of rows) {
    let c = byNpc.get(d.npc);
    if (!c) {
      c = { name: d.npc_name || `Creature ${d.npc}`, looted: 0, items: [] };
      byNpc.set(d.npc, c);
    }
    c.looted = Math.max(c.looted, d.looted);
    c.items.push(d);
  }
  const all = [...byNpc.values()].sort((a, b) => b.looted - a.looted || a.name.localeCompare(b.name));
  const q = el("input");
  q.placeholder = "Filter creature or item…";
  q.style.width = "260px";
  const grid = el("div", "lt-grid");
  const note = el("div", "dim");
  const draw = () => {
    const f = q.value.trim().toLowerCase();
    const hit = f ? all.filter((c) => `${c.name} ${c.items.map((i) => i.item_name).join(" ")}`.toLowerCase().includes(f)) : all;
    const shown = hit.slice(0, LOOT_CREATURES);
    grid.replaceChildren(
      ...shown.map((c) => {
        const sec = el("section", "lt-creature");
        const head = el("div", "lt-head");
        head.append(elText("h4", "", c.name), elText("span", "", plural(c.looted, "corpse", "corpses")));
        sec.append(head, dropBars([...c.items].sort(byRate), BOSS_LOOT_ROWS));
        return sec;
      }),
    );
    note.textContent = shown.length < hit.length ? `Showing ${LOOT_CREATURES} of ${num(hit.length)}.` : "";
  };
  let deb;
  q.oninput = () => {
    clearTimeout(deb);
    deb = setTimeout(draw, 120);
  };
  draw();
  return [q, grid, note];
}

const creatureLabel = (k) => k.name || `Creature ${k.npc}`;
const CREATURE_COLORS = ["#2f9ec4", "#9a7df2", "#e0a33a", "#4fbf8a", "#d46fb0", "#7fb2ff", "#c7d65a", "#e8845a", "#8fd6d0", "#b69bff"];
const colorOf = (order, npc) => CREATURE_COLORS[Math.max(0, order.indexOf(npc)) % CREATURE_COLORS.length];

function prepare(canvas) {
  if (canvas.width !== FLOOR_W * SCALE) canvas.width = FLOOR_W * SCALE;
  if (canvas.height !== FLOOR_H * SCALE) canvas.height = FLOOR_H * SCALE;
  const ctx = canvas.getContext("2d");
  ctx.fillStyle = `rgb(${C.bg.join(",")})`;
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  return ctx;
}

function wireHits(canvas) {
  const find = (ev) => {
    const r = canvas.getBoundingClientRect();
    const x = ((ev.clientX - r.left) / r.width) * canvas.width;
    const y = ((ev.clientY - r.top) / r.height) * canvas.height;
    let best = null;
    let dist = Infinity;
    for (const h of canvas._hits ?? []) {
      const d = Math.hypot(h.x - x, h.y - y);
      if (d <= h.r + 8 * SCALE && d < dist) {
        best = h;
        dist = d;
      }
    }
    return best;
  };
  canvas.onmousemove = (ev) => tip(ev, canvas._panning ? "" : (find(ev)?.text ?? ""));
  canvas.onmouseleave = () => tip();
}

function drawPin(ctx, x, y, label) {
  const r = 13 * SCALE * 0.9;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fillStyle = C.accent;
  ctx.fill();
  ctx.lineWidth = 2 * SCALE;
  ctx.strokeStyle = "rgba(14,14,16,0.9)";
  ctx.stroke();
  ctx.fillStyle = "#fff";
  ctx.font = `700 ${12 * SCALE}px system-ui, sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(String(label), x, y + 0.5);
  return r;
}

function drawDot(ctx, x, y, n, color) {
  const r = (7 + Math.min(8, Math.sqrt(n) * 2)) * SCALE;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.globalAlpha = 0.82;
  ctx.fillStyle = color;
  ctx.fill();
  ctx.globalAlpha = 1;
  ctx.lineWidth = SCALE * 0.5;
  ctx.strokeStyle = "rgba(14,14,16,0.85)";
  ctx.stroke();
  return r;
}

function placeOnFloor(floor, k) {
  const [east, south, across] = floor.yards;
  const wx = k.x / TENTH;
  const wy = k.y / TENTH;
  const px = (WORLD_ORIGIN - wy - east) / across;
  const py = (WORLD_ORIGIN - wx - south) / ((across * FLOOR_H) / FLOOR_W);
  return px >= 0 && px <= 1 && py >= 0 && py <= 1 ? [px, py] : null;
}

const PLAN_PICTURE = [2004, 1336];

function floorMask(raw) {
  if (!raw) return { has: () => true };
  const bytes = Uint8Array.from(atob(raw.bits), (c) => c.charCodeAt(0));
  const at = (share, size, count) => Math.min(count - 1, Math.max(0, Math.floor((share * size) / raw.cell)));
  return {
    has(px, py) {
      const n = at(py, PLAN_PICTURE[1], raw.height) * raw.width + at(px, PLAN_PICTURE[0], raw.width);
      return ((bytes[n >> 3] >> (n & 7)) & 1) === 1;
    },
  };
}

function placing(floors, k) {
  const framed = floors.map((f) => ({ f, at: placeOnFloor(f, k) })).filter((h) => h.at);
  const floored = framed.filter((h) => h.f.mask.has(h.at[0], h.at[1]));
  const held = (floored.length ? floored : framed).map((h) => h.f);
  if (k.z == null) return held;
  const byCut = held.sort((a, b) => a.cut - b.cut);
  const level = byCut.find((f) => f.cut >= k.z / TENTH) ?? byCut.at(-1);
  return level ? [level] : [];
}

const words = (s) => norm(s).replace(/’/g, "'").replace(/[^a-z0-9' ]+/g, " ").split(/\s+/).filter(Boolean);
const wordsIn = (whole, part) => part.length > 0 && whole.some((_, i) => part.every((w, k) => whole[i + k] === w));

function journalSpot(journal, name) {
  const want = words(name);
  const same = journal.find((j) => words(j.name).join(" ") === want.join(" "));
  return same ?? journal.find((j) => wordsIn(want, words(j.name))) ?? null;
}

function planFloors(plans, e, journal) {
  const places = e.rec?.kill_places ?? [];
  const floors = plans.map((p) => ({
    plan: p.key,
    name: p.name,
    credit: SURVEY_CREDIT,
    cut: p.cut,
    yards: [WORLD_ORIGIN - p.frame.yWest, WORLD_ORIGIN - p.frame.xNorth, p.frame.yWest - p.frame.yEast],
    mask: floorMask(p.mask),
    mine: new Set(),
    pins: [],
  }));
  const on = new Map(places.map((k) => [k, placing(floors, k)]));
  for (const [k, held] of on) for (const f of held) f.mine.add(k);
  bossRows(e).forEach(({ name, stat }, i) => {
    let best = null;
    for (const k of places) if (k.name && norm(k.name) === norm(name) && (!best || k.n > best.n) && on.get(k).length) best = k;
    if (!best) {
      const spot = journalSpot(journal, name);
      const floor = spot && floors.find((f) => f.plan === spot.plan);
      if (floor) floor.pins.push({ n: i + 1, name, x: spot.x / 1000, y: spot.y / 1000, stat });
      return;
    }
    const floor = on.get(best)[0];
    const [x, y] = placeOnFloor(floor, best);
    floor.pins.push({ n: i + 1, name, x, y, stat });
  });
  return floors;
}

function bossPins(e, floor) {
  if (floor.plan) return floor.pins;
  const names = (e.cat?.bosses ?? []).map(norm);
  const killed = new Map((e.rec?.bosses ?? []).map((b) => [norm(b.name), b]));
  return floor.bosses.map((p, i) => {
    const at = names.indexOf(norm(p.name));
    return { n: at >= 0 ? at + 1 : names.length + i + 1, name: p.name, x: p.x, y: p.y, stat: killed.get(norm(p.name)) ?? null };
  });
}

function drawFloor(canvas, bitmap, e, floor, filter, order, zoom) {
  const ctx = prepare(canvas);
  const sx = canvas.width * zoom.k;
  const sy = canvas.height * zoom.k;
  if (bitmap) ctx.drawImage(bitmap, zoom.x, zoom.y, sx, sy);
  const hits = [];
  let placed = 0;
  const places = e.rec?.kill_places ?? [];
  if (floor.yards) {
    for (const k of places) {
      if (filter !== NO_CREATURE && k.npc !== filter) continue;
      if (floor.mine && !floor.mine.has(k)) continue;
      const at = placeOnFloor(floor, k);
      if (!at) continue;
      placed += 1;
      const x = at[0] * sx + zoom.x;
      const y = at[1] * sy + zoom.y;
      const r = drawDot(ctx, x, y, k.n, colorOf(order, k.npc));
      hits.push({ x, y, r, text: `${creatureLabel(k)}|${plural(k.n, "kill", "kills")} here` });
    }
  }
  for (const p of bossPins(e, floor)) {
    const x = p.x * sx + zoom.x;
    const y = p.y * sy + zoom.y;
    const r = drawPin(ctx, x, y, p.n);
    hits.push({ x, y, r, text: `${p.name}|${p.stat ? plural(p.stat.kills, "kill", "kills") : "Not killed"}` });
  }
  canvas._hits = hits;
  return placed;
}

function drawPlot(canvas, places, filter, order) {
  const ctx = prepare(canvas);
  const shown = places.filter((k) => filter === NO_CREATURE || k.npc === filter);
  const hits = [];
  if (!shown.length) {
    canvas._hits = hits;
    return;
  }
  const xs = shown.map((k) => -k.y / TENTH);
  const ys = shown.map((k) => -k.x / TENTH);
  const lo = [Math.min(...xs), Math.min(...ys)];
  const hi = [Math.max(...xs), Math.max(...ys)];
  const span = Math.max(hi[0] - lo[0], hi[1] - lo[1], 20);
  const pad = 60 * SCALE;
  const w = canvas.width - pad * 2;
  const h = canvas.height - pad * 2;
  const k = Math.min(w, h) / span;
  const ox = canvas.width / 2 - ((lo[0] + hi[0]) / 2) * k;
  const oy = canvas.height / 2 - ((lo[1] + hi[1]) / 2) * k;
  const grid = niceTicks(span, 6)[1] ?? 10;
  ctx.lineWidth = SCALE * 0.5;
  ctx.strokeStyle = `rgb(${C.hi.join(",")})`;
  ctx.fillStyle = "rgba(240,241,243,0.45)";
  ctx.font = `${16 * SCALE}px ui-monospace, monospace`;
  ctx.textAlign = "left";
  ctx.textBaseline = "top";
  const gx0 = Math.floor((-ox / k) / grid) * grid;
  for (let g = gx0; g * k + ox < canvas.width; g += grid) {
    const x = g * k + ox;
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, canvas.height);
    ctx.stroke();
  }
  const gy0 = Math.floor((-oy / k) / grid) * grid;
  for (let g = gy0; g * k + oy < canvas.height; g += grid) {
    const y = g * k + oy;
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(canvas.width, y);
    ctx.stroke();
  }
  const bar = grid * k;
  ctx.fillStyle = "rgba(240,241,243,0.7)";
  ctx.fillRect(16 * SCALE, canvas.height - 22 * SCALE, bar, 2 * SCALE);
  ctx.fillText(`${num(grid)} yd`, 16 * SCALE, canvas.height - 40 * SCALE);
  for (const p of shown) {
    const x = (-p.y / TENTH) * k + ox;
    const y = (-p.x / TENTH) * k + oy;
    const r = drawDot(ctx, x, y, p.n, colorOf(order, p.npc));
    hits.push({ x, y, r, text: `${creatureLabel(p)}|${plural(p.n, "kill", "kills")} here` });
  }
  canvas._hits = hits;
}

async function loadBitmap(instance, floor, at) {
  try {
    const raw = floor.plan ? await invoke("dungeon_plan_image", { instance, key: floor.plan }) : await invoke("dungeon_floor_image", { instance, floor: at });
    if (!raw?.byteLength) return null;
    return await createImageBitmap(new Blob([raw]));
  } catch {
    return null;
  }
}

function mapTab(e, data, token) {
  const out = [];
  const plans = data.plans?.[e.instance] ?? [];
  const floors = plans.length ? planFloors(plans, e, data.bosses?.[e.instance] ?? []) : data.catalog ? (e.cat?.floors ?? []) : [];
  const places = e.rec?.kill_places ?? [];
  const names = new Map(places.filter((k) => k.name).map((k) => [k.npc, k.name]));
  const order = [...new Set(places.map((k) => k.npc))];
  const counts = new Map();
  for (const k of places) counts.set(k.npc, (counts.get(k.npc) ?? 0) + k.n);
  let floorIndex = 0;
  let filter = NO_CREATURE;

  const stage = el("div", "dg-stage");
  const side = el("div", "dg-side");
  const wrap = el("div", "dg-map");
  const view = el("div", "dg-view");
  const picker = el("div", "seg dg-floors");
  picker.setAttribute("role", "group");
  picker.setAttribute("aria-label", "Floor");
  const canvas = el("canvas", "dg-canvas");
  wireHits(canvas);
  const frame = el("div", "dg-frame");
  const zoomCtl = el("div", "map-zoom");
  zoomCtl.setAttribute("role", "group");
  zoomCtl.setAttribute("aria-label", "Map zoom");
  const zoomButton = (text, label) => {
    const b = el("button", "", text);
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    return b;
  };
  const zIn = zoomButton("+", "Zoom in");
  const zOut = zoomButton("−", "Zoom out");
  const zFit = zoomButton("Fit", "Reset zoom");
  zoomCtl.append(zIn, zOut, zFit);
  frame.append(canvas, zoomCtl);
  const credit = el("div", "dg-credit");
  const status = el("p", "dim");

  const plotPanel = panel("Kill places");
  const plot = el("canvas", "dg-canvas dg-plot");
  wireHits(plot);

  const select = el("select");
  select.setAttribute("aria-label", "Creature");
  select.append(new Option("All creatures", NO_CREATURE));
  for (const npc of [...order].sort((a, b) => (counts.get(b) ?? 0) - (counts.get(a) ?? 0))) {
    select.append(new Option(`${names.get(npc) || `Creature ${npc}`} (${num(counts.get(npc) ?? 0)})`, npc));
  }

  const legend = el("div", "dg-legend");
  const drawLegend = () => {
    legend.replaceChildren();
    for (const npc of order) {
      if (filter !== NO_CREATURE && filter !== npc) continue;
      const item = el("button", "dg-chip");
      item.type = "button";
      item.style.setProperty("--c", colorOf(order, npc));
      item.append(`${names.get(npc) || `Creature ${npc}`} `, elText("b", "", num(counts.get(npc) ?? 0)));
      item.onclick = () => {
        select.value = filter === npc ? NO_CREATURE : npc;
        select.onchange();
      };
      legend.append(item);
    }
  };

  const bitmaps = new Map();
  let zoom = { k: 1, x: 0, y: 0 };
  let pending = 0;
  const redraw = () => {
    if (pending) return;
    pending = requestAnimationFrame(() => {
      pending = 0;
      const floor = floors[floorIndex];
      if (!token.stale && floor && bitmaps.has(floorIndex)) drawFloor(canvas, bitmaps.get(floorIndex), e, floor, filter, order, zoom);
    });
  };
  const showView = () => {
    const w = FLOOR_W * SCALE;
    const h = FLOOR_H * SCALE;
    zoom.k = Math.min(MAX_ZOOM, Math.max(1, zoom.k));
    zoom.x = Math.min(0, Math.max(w - w * zoom.k, zoom.x));
    zoom.y = Math.min(0, Math.max(h - h * zoom.k, zoom.y));
    zIn.disabled = zoom.k >= MAX_ZOOM;
    zOut.disabled = zFit.disabled = zoom.k <= 1;
    canvas.style.cursor = canvas._panning ? "grabbing" : zoom.k > 1 ? "grab" : "";
    redraw();
  };
  const zoomBy = (step, fx = 0.5, fy = 0.5) => {
    const px = fx * FLOOR_W * SCALE;
    const py = fy * FLOOR_H * SCALE;
    const k = Math.min(MAX_ZOOM, Math.max(1, zoom.k * step));
    zoom = { k, x: px - ((px - zoom.x) / zoom.k) * k, y: py - ((py - zoom.y) / zoom.k) * k };
    showView();
  };
  const resetView = () => {
    zoom = { k: 1, x: 0, y: 0 };
    showView();
  };
  zIn.onclick = () => zoomBy(BUTTON_STEP);
  zOut.onclick = () => zoomBy(1 / BUTTON_STEP);
  zFit.onclick = resetView;
  canvas.ondblclick = resetView;
  canvas.onwheel = (ev) => {
    ev.preventDefault();
    const r = canvas.getBoundingClientRect();
    if (!r.width || !r.height) return;
    zoomBy(ev.deltaY < 0 ? WHEEL_STEP : 1 / WHEEL_STEP, (ev.clientX - r.left) / r.width, (ev.clientY - r.top) / r.height);
  };
  let grab = null;
  canvas.onpointerdown = (ev) => {
    if (ev.button !== 0 || zoom.k <= 1) return;
    grab = { id: ev.pointerId, x: ev.clientX, y: ev.clientY, from: { ...zoom } };
  };
  canvas.onpointermove = (ev) => {
    if (!grab || ev.pointerId !== grab.id) return;
    const dx = ev.clientX - grab.x;
    const dy = ev.clientY - grab.y;
    if (!canvas._panning) {
      if (Math.hypot(dx, dy) < DRAG_SLOP) return;
      canvas._panning = true;
      canvas.setPointerCapture(ev.pointerId);
      tip();
    }
    const r = canvas.getBoundingClientRect();
    zoom = { k: grab.from.k, x: grab.from.x + (dx / r.width) * canvas.width, y: grab.from.y + (dy / r.height) * canvas.height };
    showView();
  };
  canvas.onpointerup = canvas.onpointercancel = () => {
    grab = null;
    canvas._panning = false;
    showView();
  };

  const drawAll = async () => {
    const at = floorIndex;
    const floor = floors[at] ?? null;
    if (floor) {
      if (!bitmaps.has(at)) bitmaps.set(at, await loadBitmap(e.instance, floor, at));
      if (token.stale || at !== floorIndex) return;
      const bit = bitmaps.get(at);
      const placed = drawFloor(canvas, bit, e, floor, filter, order, zoom);
      const total = places.filter((k) => filter === NO_CREATURE || k.npc === filter).length;
      credit.textContent = bit && floor.credit ? floor.credit : "";
      credit.hidden = !credit.textContent;
      if (!bit) status.textContent = floor.plan ? "This floor has no picture." : "This floor has no picture in OpenMap.";
      else if (!places.length) status.textContent = "No kill places recorded yet.";
      else if (!floor.yards) status.textContent = "This floor has no coordinates, so kill places are in the plot below.";
      else status.textContent = `${num(placed)} of ${plural(total, "kill place", "kill places")} on this floor.`;
      plotPanel.hidden = Boolean(floor.yards) || !places.length;
    }
    if (!plotPanel.hidden) drawPlot(plot, places, filter, order);
    drawLegend();
  };

  select.onchange = () => {
    filter = select.value;
    drawAll();
  };

  if (floors.length) {
    floors.forEach((f, i) => {
      const b = el("button", "", esc(f.name));
      b.type = "button";
      b.setAttribute("aria-pressed", String(i === floorIndex));
      b.onclick = () => {
        floorIndex = i;
        resetView();
        picker.querySelectorAll("button").forEach((x, j) => x.setAttribute("aria-pressed", String(j === i)));
        renderPins();
        drawAll();
      };
      picker.append(b);
    });
  }

  const pinList = el("ol", "dg-pins");
  const renderPins = () => {
    pinList.replaceChildren();
    const floor = floors[floorIndex];
    if (floor?.plan) {
      bossRows(e).forEach(({ name, stat }, i) => {
        const here = floor.pins.find((p) => p.n === i + 1);
        const other = here ? null : floors.find((f) => f.pins.some((p) => p.n === i + 1));
        const li = el("li", here ? "" : "dg-dim");
        const label = elText("span", "dg-pinname", name);
        if (other) label.title = other.name;
        li.append(elText("span", here || other ? "dg-pin" : "", here || other ? String(i + 1) : ""), label, elText("b", "", stat ? plural(stat.kills, "kill", "kills") : "Not killed"));
        pinList.append(li);
      });
      if (!pinList.children.length) pinList.append(elText("li", "dim", "No bosses recorded yet"));
      return;
    }
    const pins = floor ? bossPins(e, floor).sort((a, b) => a.n - b.n) : [];
    for (const p of pins) {
      const li = el("li", p.stat ? "" : "dg-dim");
      li.append(elText("span", "dg-pin", String(p.n)), elText("span", "dg-pinname", p.name), elText("b", "", p.stat ? plural(p.stat.kills, "kill", "kills") : ""));
      pinList.append(li);
    }
    if (floor && !pins.length) pinList.append(elText("li", "dim", "No bosses on this floor"));
  };

  if (floors.length) {
    view.append(frame, credit);
    showView();
    const bar = el("div", "dg-bar");
    if (floors.length > 1) bar.append(picker);
    if (order.length) bar.append(select);
    side.append(elText("p", "sc-label", "Bosses"), pinList);
    wrap.append(view, side);
    stage.append(bar, wrap, status, legend);
    out.push(stage);
    renderPins();
  } else if (!data.catalog) {
    const why = el("div", "empty");
    if (data.reason === "no-dungeons") why.append("OpenMap has no dungeon maps.");
    else openmapMissing(why, { reason: data.reason });
    out.push(why);
  } else {
    out.push(line("OpenMap has no floor maps for this dungeon"));
  }

  if (!places.length) {
    if (!floors.length) out.push(line("No kill places recorded yet"));
  } else {
    if (!floors.length) {
      const bar = el("div", "dg-bar");
      if (order.length) bar.append(select);
      plotPanel.append(bar);
    }
    plotPanel.append(plot);
    if (!floors.length) plotPanel.append(legend);
    out.push(plotPanel);
  }
  drawAll();
  return out;
}

const PAGES = { overview, bosses, creatures, loot: lootTab };

function parseRoute(sub, list) {
  const [first, second] = String(sub ?? "").split("/");
  const asked = Number(first);
  const hit = Number.isFinite(asked) && first !== "" ? list.find((x) => x.instance === asked) : null;
  const tab = TABS.some(([k]) => k === second) ? second : "overview";
  return { entry: hit ?? list[0] ?? null, tab };
}

let token = { stale: false };
let kept = null;

export async function render(body, sub) {
  token.stale = true;
  token = { stale: false };
  const mine = token;
  const data = await invoke("dungeons", { ch: state.ch });
  const list = entries(data);
  const route = list.length ? parseRoute(sub, list) : null;
  const runs = route?.entry.rec?.runs ?? [];
  const bossShots = route?.tab === "overview" && state.ch && runs.length ? (await momentsOf(state.ch, Math.min(...runs.map((r) => r.start)) * 1000 - SHOT_LEAD_MS, Math.max(...runs.map((r) => r.end)) * 1000 + SHOT_TRAIL_MS)).filter((m) => m.file && m.moment === "bk") : [];
  if (mine.stale) return;
  body.innerHTML = "";
  wireTips();
  if (!route) {
    body.append(el("div", "empty", "No dungeon runs recorded yet"));
    return;
  }
  const { entry, tab } = route;

  const page = el("div", "dg");
  const side = el("nav", "dg-list");
  side.setAttribute("aria-label", "Dungeons");
  for (const item of list) {
    const a = listItem(item, tab);
    if (item === entry) {
      a.classList.add("active");
      a.setAttribute("aria-current", "true");
    }
    side.append(a);
  }
  const main = el("div", "dg-main");
  main.append(elText("h2", "dg-title", entry.name));
  const meta = [entry.cat ? levelRange(entry.cat) : "", entry.cat?.raid || entry.rec?.kind === "raid" ? "Raid" : "Dungeon"].filter(Boolean);
  main.append(elText("p", "dg-meta", meta.join(" · ")));
  const tabs = el("div", "subnav");
  tabs.setAttribute("role", "tablist");
  for (const [k, name] of TABS) {
    const a = el("a", "", name);
    a.href = `#dungeons/${entry.instance}/${k}`;
    a.setAttribute("role", "tab");
    a.setAttribute("aria-selected", String(k === tab));
    tabs.append(a);
  }
  main.append(tabs);
  const content = el("div", "dg-body");
  const parts = tab === "map" ? mapTab(entry, data, mine) : PAGES[tab](entry, bossShots);
  content.append(...parts);
  main.append(content);
  page.append(side, main);
  body.append(page);
  if (kept?.href === location.hash) {
    side.scrollTop = kept.list;
    body.scrollTop = Math.max(0, page.offsetTop - kept.offset);
  }
  kept = null;
  page.addEventListener("click", (e) => {
    const link = e.target.closest('a[href^="#dungeons/"]');
    const href = link?.getAttribute("href");
    if (href && href !== location.hash) kept = { href, list: side.scrollTop, offset: side.getBoundingClientRect().top - body.getBoundingClientRect().top };
  });
  play(page);
}
