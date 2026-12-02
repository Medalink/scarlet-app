// The rules that draft an instance's rows for tools/terrain/instances.mjs. A draft is a start for a person's look,
// never what the map tools draw at draw time (tools/terrain/instance-plan.mjs draws only what the table says).
//
//  1. Units. Each building the map places is one unit; the map's own model is one unit whole.
//  2. Wings. A unit that holds a point of the game's tables (db/AreaTrigger.csv, db/GameObjects.csv) is an anchor. A
//     unit with no point is a stand-in, and left out, when it is big (BIG_SHELL yd2 of floor) or when its middle lies
//     inside the box of an anchor at least INSIDE times larger. The rest are linked into wings across gaps of GAP yards.
//     Wings with a point are kept; with no point anywhere, wings with KEEP of the largest wing's floor are kept.
//  3. Levels. The up-facing area of a wing is binned by height (1 yard); a peak is a bin (smoothed) holding PEAK of it,
//     peaks SEP yards apart. The lowest bin between two peaks ends one level and starts the next. Bands that do not lie
//     over each other (OVERLAP) are one level; a band is kept when it holds LEVEL_SHARE of the wing's drawn floor. A wing
//     where fewer than STACKED of the drawn pixels lie under two bands is one level: a cave.
//  4. Frame. One per level: the extent of the floor pieces that hold PIECE of the level's drawn floor, MARGIN each side,
//     widened to 3:2, so a stray speck does not stretch it.
//  5. Names. A level takes the name of the area (WMOAreaTable's own name, else its AreaTable row's) of the groups under
//     its floors when one area holds NAMED of them, and that name is neither the instance's nor another level's of the wing.
//  6. Ground. An instance that stands on outdoor ground gets one more row, `ground: true` (draftGround): the frame fits the
//     buildings and points, MARGIN each side, and the cut lies above the highest height the frame draws.
import { COLLISION_ONLY, GROUP_ANTIPORTAL, mapBuildings, readTable } from "./files.mjs";
import { coverageOf, fitFrame, forgetInstance, planGroups, placedBuildings, planHeight, renderGround } from "./instance-plan.mjs";
import { planOf } from "./plan.mjs";

export const RULES = {
  GAP: 30, POINT_PAD: 5, BIG_SHELL: 100000, INSIDE: 5, KEEP: 0.2, PEAK: 0.035, SEP: 10, SMOOTH: 1, HEAD: 6, TOP_SHARE: 0.03,
  OVERLAP: 0.15, LEVEL_SHARE: 0.08, LEVEL_PIECE: 0.06, STACKED: 0.1, MARGIN: 0.05, PIECE: 0.02, NAMED: 0.6, COARSE: 600,
};
const R = RULES;

const facing = (t, k) => {
  const e = [t[k + 3] - t[k], t[k + 4] - t[k + 1], t[k + 5] - t[k + 2], t[k + 6] - t[k], t[k + 7] - t[k + 1], t[k + 8] - t[k + 2]];
  const nx = e[1] * e[5] - e[2] * e[4], ny = e[2] * e[3] - e[0] * e[5], nz = e[0] * e[4] - e[1] * e[3];
  return { up: nz / (Math.hypot(nx, ny, nz) + 1e-9), area: nz / 2 };
};

function* faces(groups, minUp) {
  for (const g of groups) {
    if (g.flags & GROUP_ANTIPORTAL) continue;
    const t = g.triangles;
    for (let k = 0, f = 0; k < t.length; k += 9, f++) {
      if (g.triMaterials[f] === COLLISION_ONLY) continue;
      const { up, area } = facing(t, k);
      if (up >= minUp) yield { g, area, z: (t[k + 2] + t[k + 5] + t[k + 8]) / 3 };
    }
  }
}

function summary(groups) {
  const bbox = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (const g of groups) {
    if (g.flags & GROUP_ANTIPORTAL) continue;
    const t = g.triangles;
    for (let i = 0; i < t.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        bbox[k * 2] = Math.min(bbox[k * 2], t[i + k]);
        bbox[k * 2 + 1] = Math.max(bbox[k * 2 + 1], t[i + k]);
      }
    }
  }
  let up = 0;
  for (const f of faces(groups, 0.5)) up += f.area;
  return { bbox, up: Math.round(up) };
}

function tablePoints(dir, map) {
  const pos = (r) => ({ x: Number(r["Pos[0]"]), y: Number(r["Pos[1]"]), z: Number(r["Pos[2]"]) });
  return [
    ...readTable(dir, "AreaTrigger").filter((r) => Number(r.ContinentID) === map).map(pos),
    ...readTable(dir, "GameObjects").filter((r) => Number(r.OwnerID) === map).map(pos),
  ];
}

/** The points of the game's tables that lie in `map`: { x, y, z } in world yards. */
export const instancePoints = tablePoints;

const gap = (a, b) => Math.hypot(Math.max(0, a[0] - b[1], b[0] - a[1]), Math.max(0, a[2] - b[3], b[2] - a[3]));

function cluster(units) {
  const parent = units.map((_, i) => i);
  const find = (i) => (parent[i] === i ? i : (parent[i] = find(parent[i])));
  for (let i = 0; i < units.length; i++) for (let j = i + 1; j < units.length; j++) if (gap(units[i].bbox, units[j].bbox) <= R.GAP) parent[find(i)] = find(j);
  const by = new Map();
  units.forEach((u, i) => by.set(find(i), [...(by.get(find(i)) ?? []), u]));
  return [...by.values()].map((list) => ({ units: list, up: list.reduce((s, u) => s + u.up, 0), points: list.reduce((s, u) => s + u.points, 0) }));
}

function wingsOf(units) {
  const anchors = units.filter((u) => u.points);
  const standIn = (u) => {
    if (u.points) return false;
    if (anchors.length && u.up >= R.BIG_SHELL) return true;
    const cx = (u.bbox[0] + u.bbox[1]) / 2, cy = (u.bbox[2] + u.bbox[3]) / 2;
    return anchors.some((a) => a !== u && a.up >= R.INSIDE * u.up && cx >= a.bbox[0] && cx <= a.bbox[1] && cy >= a.bbox[2] && cy <= a.bbox[3]);
  };
  const kept = units.filter((u) => !standIn(u));
  const wings = cluster(kept).sort((a, b) => b.up - a.up);
  const withPoints = wings.filter((w) => w.points);
  return { wings: withPoints.length ? withPoints : wings.filter((w) => w.up >= R.KEEP * wings[0].up), standIns: units.length - kept.length, bySize: !withPoints.length };
}

function bandsOf(groups) {
  const bins = new Map();
  for (const f of faces(groups, 0.9)) bins.set(Math.floor(f.z), (bins.get(Math.floor(f.z)) ?? 0) + f.area);
  const total = [...bins.values()].reduce((s, v) => s + v, 0) || 1;
  const top = Math.max(...[...bins].filter(([, a]) => a >= 200 && a / total >= R.TOP_SHARE).map(([z]) => z));
  const cut = (Number.isFinite(top) ? top : Math.max(...bins.keys())) + 1 + R.HEAD;
  const smooth = new Map();
  for (const [z, a] of bins) for (let d = -R.SMOOTH; d <= R.SMOOTH; d++) smooth.set(z + d, (smooth.get(z + d) ?? 0) + a);
  const peaks = [];
  for (const [z] of [...smooth].filter(([, a]) => a / total >= R.PEAK).sort((a, b) => b[1] - a[1])) {
    if (z <= cut && peaks.every((p) => Math.abs(p - z) >= R.SEP)) peaks.push(z);
  }
  peaks.sort((a, b) => a - b);
  const edges = peaks.slice(0, -1).map((p, i) => {
    let best = p + 1;
    for (let z = p + 1; z < peaks[i + 1]; z++) if ((smooth.get(z) ?? 0) <= (smooth.get(best) ?? 0)) best = z;
    return best;
  });
  const bands = peaks.length ? peaks.map((_, i) => [i ? edges[i - 1] : -Infinity, i < edges.length ? edges[i] : cut]) : [[-Infinity, cut]];
  return { bands, cut };
}

const drawn = (a) => a.reduce((n, v) => n + (Number.isNaN(v) ? 0 : 1), 0);

function pieces(floor, w, h) {
  const seen = new Uint8Array(w * h);
  const list = [];
  for (let s = 0; s < w * h; s++) {
    if (seen[s] || Number.isNaN(floor[s])) continue;
    const c = { n: 0, x0: w, x1: 0, y0: h, y1: 0 };
    const stack = [s];
    seen[s] = 1;
    while (stack.length) {
      const u = stack.pop();
      const x = u % w, y = (u - x) / w;
      c.n++;
      c.x0 = Math.min(c.x0, x); c.x1 = Math.max(c.x1, x); c.y0 = Math.min(c.y0, y); c.y1 = Math.max(c.y1, y);
      for (let dy = -1; dy <= 1; dy++) {
        for (let dx = -1; dx <= 1; dx++) {
          const X = x + dx, Y = y + dy, v = Y * w + X;
          if (X >= 0 && Y >= 0 && X < w && Y < h && !seen[v] && !Number.isNaN(floor[v])) { seen[v] = 1; stack.push(v); }
        }
      }
    }
    list.push(c);
  }
  return list;
}

function levelsOf(groups, frame, w, h) {
  const { bands, cut } = bandsOf(groups);
  const layer = (b) => planOf(groups, frame, w, h, b[1], b[0]).floor;
  let cur = bands.map((b) => ({ band: [...b], floor: layer(b) }));
  let stacked = 0;
  if (cur.length > 1) {
    const union = cur[0].floor.map((_, i) => cur.filter((l) => !Number.isNaN(l.floor[i])).length);
    stacked = union.filter((n) => n >= 2).length / (union.filter((n) => n >= 1).length || 1);
  }
  if (stacked < R.STACKED && cur.length > 1) cur = [{ band: [-Infinity, cut], floor: layer([-Infinity, cut]) }];
  const overlap = (a, b) => {
    let both = 0;
    for (let i = 0; i < a.length; i++) if (!Number.isNaN(a[i]) && !Number.isNaN(b[i])) both++;
    return both / (Math.min(drawn(a), drawn(b)) || 1);
  };
  for (;;) {
    let at = -1, least = R.OVERLAP;
    for (let i = 0; i + 1 < cur.length; i++) {
      const o = overlap(cur[i].floor, cur[i + 1].floor);
      if (o < least) { least = o; at = i; }
    }
    if (at < 0) break;
    const band = [cur[at].band[0], cur[at + 1].band[1]];
    cur.splice(at, 2, { band, floor: layer(band) });
  }
  const total = drawn(cur.reduce((all, l) => all.map((v, i) => (Number.isNaN(v) ? l.floor[i] : v)), new Float32Array(w * h).fill(NaN))) || 1;
  const sized = cur.map((l) => ({ ...l, share: drawn(l.floor) / total, piece: Math.max(0, ...pieces(l.floor, w, h).map((c) => c.n)) / total }));
  const top = sized.reduce((a, l) => (l.share > a.share ? l : a), sized[0]);
  return sized.filter((l) => l === top || (l.share >= R.LEVEL_SHARE && l.piece >= R.LEVEL_PIECE)).reverse().map((l) => ({ ...l, stacked }));
}

function extentOf(floor, frame, w, h) {
  const list = pieces(floor, w, h);
  const total = list.reduce((n, c) => n + c.n, 0);
  const main = list.filter((c) => c.n >= R.PIECE * total);
  if (!main.length) return null;
  const cx = (frame.yWest - frame.yEast) / w, cy = (frame.xNorth - frame.xSouth) / h;
  const x0 = Math.min(...main.map((c) => c.x0)), x1 = Math.max(...main.map((c) => c.x1));
  const y0 = Math.min(...main.map((c) => c.y0)), y1 = Math.max(...main.map((c) => c.y1));
  return { xNorth: frame.xNorth - y0 * cy, xSouth: frame.xNorth - (y1 + 1) * cy, yWest: frame.yWest - x0 * cx, yEast: frame.yWest - (x1 + 1) * cx };
}

function areaNames(dir) {
  const names = new Map(readTable(dir, "AreaTable").map((r) => [Number(r.ID), r.AreaName_lang]));
  const rows = new Map();
  for (const r of readTable(dir, "WMOAreaTable")) {
    const name = r.AreaName_lang || names.get(Number(r.AreaTableID));
    if (name) rows.set(`${r.WMOID}:${r.WMOGroupID}`, name);
  }
  return (g) => rows.get(`${g.wmoId}:${g.groupId}`) ?? rows.get(`${g.wmoId}:-1`) ?? null;
}

function nameOf(groups, band, nameOf) {
  const weight = new Map();
  let all = 0;
  for (const f of faces(groups, 0.9)) {
    if (f.z < band[0] || f.z >= band[1]) continue;
    all += f.area;
    const name = nameOf(f.g);
    if (name) weight.set(name, (weight.get(name) ?? 0) + f.area);
  }
  const [best, share] = [...weight].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return best && share >= R.NAMED * all ? best : null;
}

const round = (v) => (Number.isFinite(v) ? Math.round(v) : null);

/**
 * A draft entry for map `map`: { name, plans, notes }, `plans` shaped as in tools/terrain/instance-plan.mjs, `notes`
 * the numbers behind them (units, stand-ins, points, drawn share, stacked share) for the person who reviews it.
 */
export function draftInstance(dir, map) {
  const mapName = readTable(dir, "Map").find((r) => Number(r.ID) === map)?.MapName_lang ?? `Map ${map}`;
  const all = placedBuildings(dir, map);
  const points = tablePoints(dir, map);
  const units = [];
  for (const [uid] of all) {
    const groups = planGroups(dir, map, { buildings: [uid] });
    if (!groups.length) continue;
    const s = summary(groups);
    if (!(s.up > 0)) continue;
    const held = points.filter((p) => p.x >= s.bbox[0] - R.POINT_PAD && p.x <= s.bbox[1] + R.POINT_PAD && p.y >= s.bbox[2] - R.POINT_PAD && p.y <= s.bbox[3] + R.POINT_PAD && p.z >= s.bbox[4] - 30 && p.z <= s.bbox[5] + 30);
    units.push({ uid, groups, ...s, points: held.length });
  }
  const { wings, standIns, bySize } = wingsOf(units);
  const named = areaNames(dir);
  const W = R.COARSE, H = planHeight(W);
  const plans = [];
  const notes = { units: units.length, standIns, points: points.length, bySize, wings: [] };
  wings.forEach((wing, wi) => {
    const groups = wing.units.flatMap((u) => u.groups);
    const s = summary(groups);
    const wide = fitFrame({ xNorth: s.bbox[1], xSouth: s.bbox[0], yWest: s.bbox[3], yEast: s.bbox[2] }, 0.02);
    const levels = levelsOf(groups, wide, W, H);
    const titles = levels.map((l) => nameOf(groups, l.band, named));
    const clash = (n) => n === mapName || titles.filter((o) => o === n).length > 1;
    const key = (li) => (levels.length === 1 ? `w${wi + 1}` : `w${wi + 1}-l${li + 1}`);
    levels.forEach((l, li) => {
      const frame = fitFrame(extentOf(l.floor, wide, W, H) ?? wide, R.MARGIN);
      const plan = { key: key(li), name: titles[li] && !clash(titles[li]) ? titles[li] : `Level ${li + 1}`, frame, cut: round(l.band[1]), floor: round(l.band[0]) };
      if (wing.units.length < all.size) plan.buildings = wing.units.map((u) => u.uid).sort((a, b) => a - b);
      const share = coverageOf(planOf(groups, frame, W, H, plan.cut, plan.floor ?? -Infinity)).share;
      plans.push(plan);
      notes.wings.push({ key: plan.key, share: +share.toFixed(2), stacked: +l.stacked.toFixed(2), levelShare: +l.share.toFixed(2) });
    });
  });
  forgetInstance(dir, map);
  return { name: mapName, plans, notes };
}

/**
 * A draft ground row for map `map` ({ key, name, frame, cut, floor: null, ground: true } as in
 * tools/terrain/instance-plan.mjs), or null when the map has no building and no point to fit: the frame fits the
 * buildings the map places, stand-in shells left out, and the table points, MARGIN each side; the cut is the highest height the frame draws, rounded up to ten yards, plus ten.
 */
export function draftGround(dir, map) {
  const name = readTable(dir, "Map").find((r) => Number(r.ID) === map)?.MapName_lang ?? `Map ${map}`;
  const rect = { xNorth: -Infinity, xSouth: Infinity, yWest: -Infinity, yEast: Infinity };
  const grow = (x0, x1, y0, y1) => {
    rect.xNorth = Math.max(rect.xNorth, x1);
    rect.xSouth = Math.min(rect.xSouth, x0);
    rect.yWest = Math.max(rect.yWest, y1);
    rect.yEast = Math.min(rect.yEast, y0);
  };
  for (const [uid] of placedBuildings(dir, map)) {
    const groups = planGroups(dir, map, { buildings: [uid] });
    if (!groups.length) continue;
    const s = summary(groups);
    if (s.up > 0 && s.up < R.BIG_SHELL) grow(s.bbox[0], s.bbox[1], s.bbox[2], s.bbox[3]);
  }
  for (const p of tablePoints(dir, map)) grow(p.x, p.x, p.y, p.y);
  if (!Number.isFinite(rect.xNorth)) return null;
  const frame = fitFrame(rect, R.MARGIN);
  const plan = { key: "main", name, frame, cut: 0, floor: null, ground: true };
  plan.cut = Math.ceil(renderGround(dir, map, plan, R.COARSE).hi / 10) * 10 + 10;
  return plan;
}

export { mapBuildings };
