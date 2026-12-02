// The floor plan of a building cut at one height, for the cities that stand inside a single model.
//
// Plan = { width, height, cell, cut, floor, solid, liquid, level }, all grids of width * height seen from above, north
// up, in the pixels of a frame (tools/terrain/frames.mjs):
//   floor   yards: the highest floor under the cut at the pixel; NaN where there is none
//   solid   0 to 1: how much of the pixel is wall or other solid that rises through the cut
//   liquid  LIQUID.none, water, lava or slime: the liquid whose surface is the highest under the cut
//           and lies over a floor no higher than it. A hole in the floor shows the liquid under it when
//           one liquid lies under at least half of the hole (a well); liquid under no floor is otherwise left out
//   level   yards: that liquid's surface; NaN where there is none
// `cut` is the height in yards. Faces that point down (ceilings), faces that lie wholly above the cut, the
// building's antiportal groups and the faces that only block movement are left out. A floor that rises
// through the cut is flattened at it; a wall or ramp that crosses it leaves its line in `solid`, one pixel wide at any
// size. A second cut of a building is another call of planOf with another `cut`.
//
// planOf reads no file: it takes the groups buildingGroups (tools/terrain/files.mjs) returns.
import { COLLISION_ONLY, GROUP_ANTIPORTAL } from "./files.mjs";

export const LIQUID = { none: 0, water: 1, lava: 2, slime: 3 };

const CEILING_BELOW = -0.5;
const THIN_PIXELS = 6;
const KINDS = { water: LIQUID.water, lava: LIQUID.lava, slime: LIQUID.slime };

function fillTriangle(top, kind, label, w, h, [ax, ay, az, bx, by, bz, cx, cy, cz], cut, low) {
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const put = (x, y, z) => {
    const i = Math.floor(x), j = Math.floor(y);
    if (i < 0 || i >= w || j < 0 || j >= h) return;
    const at = j * w + i, v = Math.min(z, cut);
    if (z < low) return;
    if (!(v <= top[at])) { top[at] = v; if (kind) kind[at] = label; }
  };
  if (Math.abs(area) < THIN_PIXELS) {
    const edge = (x0, y0, z0, x1, y1, z1) => {
      const steps = Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0)) * 2) + 1;
      for (let s = 0; s <= steps; s++) put(x0 + ((x1 - x0) * s) / steps, y0 + ((y1 - y0) * s) / steps, z0 + ((z1 - z0) * s) / steps);
    };
    edge(ax, ay, az, bx, by, bz);
    edge(bx, by, bz, cx, cy, cz);
    edge(cx, cy, cz, ax, ay, az);
  }
  if (area === 0) return;
  const j0 = Math.max(Math.ceil(Math.min(ay, by, cy) - 0.5), 0), j1 = Math.min(Math.floor(Math.max(ay, by, cy) - 0.5), h - 1);
  const i0 = Math.max(Math.ceil(Math.min(ax, bx, cx) - 0.5), 0), i1 = Math.min(Math.floor(Math.max(ax, bx, cx) - 0.5), w - 1);
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const x = i + 0.5, y = j + 0.5;
      const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const wc = 1 - wa - wb;
      if (wa < 0 || wb < 0 || wc < 0) continue;
      const raw = wa * az + wb * bz + wc * cz;
      if (raw < low) continue;
      const at = j * w + i, z = Math.min(raw, cut);
      if (!(z <= top[at])) { top[at] = z; if (kind) kind[at] = label; }
    }
  }
}

function cutLine(solid, w, h, p, q) {
  const steps = Math.ceil(Math.hypot(q[0] - p[0], q[1] - p[1]) * 2) + 1;
  for (let s = 0; s <= steps; s++) {
    const x = p[0] + ((q[0] - p[0]) * s) / steps - 0.5, y = p[1] + ((q[1] - p[1]) * s) / steps - 0.5;
    const i = Math.floor(x), j = Math.floor(y), fx = x - i, fy = y - j;
    for (const [di, dj, v] of [[0, 0, (1 - fx) * (1 - fy)], [1, 0, fx * (1 - fy)], [0, 1, (1 - fx) * fy], [1, 1, fx * fy]]) {
      if (i + di < 0 || i + di >= w || j + dj < 0 || j + dj >= h) continue;
      const at = (j + dj) * w + i + di;
      if (v > solid[at]) solid[at] = v;
    }
  }
}

function crossing(c, [a, b, d]) {
  const points = [];
  for (const [p, q] of [[a, b], [b, d], [d, a]]) {
    if ((p[2] - c) * (q[2] - c) < 0) {
      const t = (c - p[2]) / (q[2] - p[2]);
      points.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return points;
}

function clipLiquid(floor, level, liquid, w, h) {
  const n = w * h;
  for (let i = 0; i < n; i++) if (liquid[i] && floor[i] > level[i] + 0.5) liquid[i] = LIQUID.none;
  const seen = new Uint8Array(n), hole = new Int32Array(n);
  for (let first = 0, from = 0; first < n; first++) {
    if (seen[first] || !Number.isNaN(floor[first])) continue;
    let to = from;
    const wet = [0, 0, 0, 0], surface = [NaN, NaN, NaN, NaN];
    const reach = (j) => { if (!seen[j] && Number.isNaN(floor[j])) { seen[j] = 1; hole[to++] = j; } };
    reach(first);
    for (let at = from; at < to; at++) {
      const i = hole[at];
      wet[liquid[i]]++;
      surface[liquid[i]] = level[i];
      if (i % w) reach(i - 1);
      if ((i + 1) % w) reach(i + 1);
      if (i >= w) reach(i - w);
      if (i < n - w) reach(i + w);
    }
    const kind = wet.indexOf(Math.max(...wet.slice(1)), 1);
    const fill = wet[kind] * 2 >= to - from ? kind : LIQUID.none;
    for (let at = from; at < to; at++) { liquid[hole[at]] = fill; level[hole[at]] = fill ? surface[fill] : NaN; }
    from = to;
  }
  for (let i = 0; i < n; i++) if (!liquid[i]) level[i] = NaN;
}

/**
 * The plan of `groups` cut at `cut` yards, seen through `frame` ({ xNorth, xSouth, yWest, yEast }) at width x height
 * pixels. `low` (yards, default none) leaves out every floor and liquid surface under it, so a level that lies over
 * another shows only its own floor.
 */
export function planOf(groups, frame, width, height, cut, low = -Infinity) {
  const n = width * height;
  const cx = (frame.yWest - frame.yEast) / width, cy = (frame.xNorth - frame.xSouth) / height;
  const floor = new Float32Array(n).fill(NaN), solid = new Float32Array(n);
  const level = new Float32Array(n).fill(NaN), liquid = new Uint8Array(n);
  const corner = (t, k, m) => [(frame.yWest - t[k + m * 3 + 1]) / cx, (frame.xNorth - t[k + m * 3]) / cy, t[k + m * 3 + 2]];
  for (const g of groups) {
    if (g.flags & GROUP_ANTIPORTAL) continue;
    const t = g.triangles;
    for (let k = 0, face = 0; k < t.length; k += 9, face++) {
      if (g.triMaterials[face] === COLLISION_ONLY) continue;
      if (Math.min(t[k + 2], t[k + 5], t[k + 8]) >= cut) continue;
      const e = [t[k + 3] - t[k], t[k + 4] - t[k + 1], t[k + 5] - t[k + 2], t[k + 6] - t[k], t[k + 7] - t[k + 1], t[k + 8] - t[k + 2]];
      const nx = e[1] * e[5] - e[2] * e[4], ny = e[2] * e[3] - e[0] * e[5], nz = e[0] * e[4] - e[1] * e[3];
      const up = nz / (Math.hypot(nx, ny, nz) + 1e-9);
      if (up < CEILING_BELOW) continue;
      const p = [corner(t, k, 0), corner(t, k, 1), corner(t, k, 2)];
      if (Math.max(p[0][0], p[1][0], p[2][0]) < 0 || Math.min(p[0][0], p[1][0], p[2][0]) > width) continue;
      if (Math.max(p[0][1], p[1][1], p[2][1]) < 0 || Math.min(p[0][1], p[1][1], p[2][1]) > height) continue;
      fillTriangle(floor, null, 0, width, height, [...p[0], ...p[1], ...p[2]], cut, low);
      if (Math.max(p[0][2], p[1][2], p[2][2]) > cut) {
        const line = crossing(cut, p);
        if (line.length === 2) cutLine(solid, width, height, line[0], line[1]);
      }
    }
    const l = g.liquid;
    if (!l) continue;
    const at = (r, c) => {
      const o = (r * l.columns + c) * 3;
      return [(frame.yWest - l.points[o + 1]) / cx, (frame.xNorth - l.points[o]) / cy, l.points[o + 2]];
    };
    for (let r = 0; r < l.rows - 1; r++) {
      for (let c = 0; c < l.columns - 1; c++) {
        if (!l.open[r * (l.columns - 1) + c]) continue;
        const a = at(r, c), b = at(r, c + 1), d = at(r + 1, c), f = at(r + 1, c + 1);
        if (Math.min(a[2], b[2], d[2], f[2]) >= cut) continue;
        fillTriangle(level, liquid, KINDS[l.kind], width, height, [...a, ...b, ...d], cut, low);
        fillTriangle(level, liquid, KINDS[l.kind], width, height, [...b, ...f, ...d], cut, low);
      }
    }
  }
  clipLiquid(floor, level, liquid, width, height);
  return { width, height, cell: cx, cut, floor, solid, liquid, level };
}
