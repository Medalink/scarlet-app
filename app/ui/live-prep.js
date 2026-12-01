// What the live Survey renderer (live.js) needs from a decoded detail file (detail.js) before anything is
// uploaded; live-job.js runs it in the live Worker. Pure arrays in and out, no GL, so it also runs in Node. Positions are in ground cells: column c runs
// east and row r runs south from the ground grid's first node, the way detail.js stores the grids.

const DEPTH_STEP = 1 / 64;
const DEPTH_ZERO = 32768;
const SHORE_REACH = 4;
const FAR_DRY = -12;
const BLUR_BLOCK = 8;
const SMOOTH_YARDS = 40;
const AROUND_YARDS = 60;
const NO_ROOF = -1e9;
const ALIGN = 32;

const encodeDepth = (yards) => Math.max(0, Math.min(65535, Math.round(yards / DEPTH_STEP) + DEPTH_ZERO));

/**
 * The ground and water grids padded at their west and north edges, by repeating the edge cells, so a grid's cells
 * count from a multiple of `ALIGN` cells of the world lattice every map is drawn on. Two maps then halve their cells
 * (`levelsOf`) into the same blocks, and the smoothed heights the contour lines read agree where the maps meet.
 */
export function alignedGrids(ground, water) {
  const lattice = (origin) => ((Math.round(-origin / ground.cell) % ALIGN) + ALIGN) % ALIGN;
  const padRows = lattice(ground.originX);
  const padColumns = lattice(ground.originY);
  if (!padRows && !padColumns) return { ground, water };
  const columns = ground.columns + padColumns;
  const rows = ground.rows + padRows;
  const pad = (grid) => {
    const values = new Uint16Array(columns * rows);
    for (let r = 0; r < rows; r++) {
      const from = Math.max(0, r - padRows) * grid.columns;
      for (let c = 0; c < columns; c++) values[r * columns + c] = grid.values[from + Math.max(0, c - padColumns)];
    }
    return { ...grid, columns, rows, values };
  };
  return {
    ground: { ...pad(ground), originX: ground.originX + padRows * ground.cell, originY: ground.originY + padColumns * ground.cell },
    water: pad(water),
  };
}

/** The halves of a 16-bit grid, level 0 first: each level averages the 2 by 2 cells above it, down to 4 cells or fewer across. */
export function levelsOf(values, columns, rows) {
  const levels = [{ columns, rows, data: values }];
  for (let l = levels[0]; l.columns > 4 || l.rows > 4; l = levels.at(-1)) {
    const w = Math.max(1, l.columns >> 1);
    const h = Math.max(1, l.rows >> 1);
    const out = new Uint16Array(w * h);
    for (let y = 0; y < h; y++) {
      const y0 = y * 2;
      const y1 = Math.min(y0 + 1, l.rows - 1);
      for (let x = 0; x < w; x++) {
        const x0 = x * 2;
        const x1 = Math.min(x0 + 1, l.columns - 1);
        out[y * w + x] = (l.data[y0 * l.columns + x0] + l.data[y0 * l.columns + x1] + l.data[y1 * l.columns + x0] + l.data[y1 * l.columns + x1] + 2) >> 2;
      }
    }
    levels.push({ columns: w, rows: h, data: out });
  }
  return levels;
}

/**
 * One 16-bit grid of signed water depth in 1/64 yards on the ground grid, zero at 32768: above it the water over the
 * cell (surface minus ground), below it the dry land above the nearest water surface, which is carried onto the
 * dry cells beside the water. Its zero crossing is the shore, to well within a cell.
 */
export function signedDepth(ground, water) {
  const { columns: w, rows: h } = ground;
  const n = w * h;
  const out = new Uint16Array(n);
  const dry = encodeDepth(FAR_DRY);
  const gb = ground.base;
  const gs = ground.scale;
  const wb = water.base;
  const ws = water.scale;
  const gv = ground.values;
  const wv = water.values;
  for (let i = 0; i < n; i++) {
    out[i] = wv[i] ? encodeDepth(Math.max(wb + (wv[i] - 1) * ws - (gb + gv[i] * gs), 0.02)) : dry;
  }
  let queue = [];
  const levels = [];
  for (let r = 0; r < h; r++) {
    for (let c = 0; c < w; c++) {
      const i = r * w + c;
      if (!wv[i]) continue;
      if ((c > 0 && !wv[i - 1]) || (c < w - 1 && !wv[i + 1]) || (r > 0 && !wv[i - w]) || (r < h - 1 && !wv[i + w])) {
        queue.push(i);
        levels.push(wb + (wv[i] - 1) * ws);
      }
    }
  }
  const reached = new Uint8Array(n);
  const step = [-1, 1, -w, w];
  for (let reach = 0; reach < SHORE_REACH && queue.length; reach++) {
    const next = [];
    const nextLevels = [];
    for (let q = 0; q < queue.length; q++) {
      const i = queue[q];
      const c = i % w;
      for (let k = 0; k < 4; k++) {
        if ((k === 0 && c === 0) || (k === 1 && c === w - 1)) continue;
        const j = i + step[k];
        if (j < 0 || j >= n || wv[j] || reached[j]) continue;
        reached[j] = 1;
        out[j] = encodeDepth(-Math.max(gb + gv[j] * gs - levels[q], 0.05));
        next.push(j);
        nextLevels.push(levels[q]);
      }
    }
    queue = next;
    levels.length = 0;
    levels.push(...nextLevels);
  }
  return out;
}

/** The land tone range, in yards: the 1st and 99.7th percentile of the heights of the dry cells, a yard apart on flat land. */
export function toneRange(ground, water) {
  const counts = new Uint32Array(65536);
  let total = 0;
  const { values } = ground;
  for (let i = 0; i < values.length; i++) {
    if (!water.values[i]) {
      counts[values[i]]++;
      total++;
    }
  }
  if (!total) return { lo: 0, hi: 1 };
  const at = (p) => {
    const target = ((total - 1) * p) / 100;
    const k = Math.floor(target);
    let seen = 0;
    let v = 0;
    for (; v < 65536; v++) {
      seen += counts[v];
      if (seen > k) break;
    }
    return v;
  };
  const height = (v) => ground.base + v * ground.scale;
  const lo = height(at(1));
  const hi = height(at(99.7));
  return { lo, hi: hi > lo ? hi : lo + 1 };
}

function roofTops(buildings, ground) {
  const { columns: w, rows: h } = ground;
  const top = new Float32Array(w * h).fill(NO_ROOF);
  const m = buildings.vertices;
  const col = new Float32Array(m);
  const row = new Float32Array(m);
  const z = new Float32Array(m);
  vertexCells(buildings, ground, col, row, z);
  const { indices } = buildings;
  for (let t = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    const area = (col[b] - col[a]) * (row[c] - row[a]) - (row[b] - row[a]) * (col[c] - col[a]);
    for (const v of [a, b, c]) {
      const i = Math.round(row[v]) * w + Math.round(col[v]);
      if (Math.round(row[v]) >= 0 && Math.round(row[v]) < h && Math.round(col[v]) >= 0 && Math.round(col[v]) < w && z[v] > top[i]) top[i] = z[v];
    }
    if (area === 0) continue;
    const r0 = Math.max(Math.ceil(Math.min(row[a], row[b], row[c])), 0);
    const r1 = Math.min(Math.floor(Math.max(row[a], row[b], row[c])), h - 1);
    const c0 = Math.max(Math.ceil(Math.min(col[a], col[b], col[c])), 0);
    const c1 = Math.min(Math.floor(Math.max(col[a], col[b], col[c])), w - 1);
    for (let r = r0; r <= r1; r++) {
      for (let q = c0; q <= c1; q++) {
        const wa = ((col[b] - q) * (row[c] - r) - (row[b] - r) * (col[c] - q)) / area;
        const wb = ((col[c] - q) * (row[a] - r) - (row[c] - r) * (col[a] - q)) / area;
        const wc = 1 - wa - wb;
        if (wa < 0 || wb < 0 || wc < 0) continue;
        const height = wa * z[a] + wb * z[b] + wc * z[c];
        if (height > top[r * w + q]) top[r * w + q] = height;
      }
    }
  }
  return top;
}

function vertexCells(buildings, ground, col, row, z) {
  const { coords } = buildings;
  for (let k = 0; k < buildings.vertices; k++) {
    const x = buildings.originX - coords[k * 3] * buildings.cellX;
    const y = buildings.originY - coords[k * 3 + 1] * buildings.cellY;
    row[k] = (ground.originX - x) / ground.cell;
    col[k] = (ground.originY - y) / ground.cell;
    z[k] = buildings.offsetZ + coords[k * 3 + 2] * buildings.scaleZ;
  }
}

function gaussian(src, w, h, sigma) {
  const radius = Math.max(1, Math.ceil(sigma * 3));
  const kernel = new Float32Array(radius * 2 + 1);
  let sum = 0;
  for (let i = -radius; i <= radius; i++) sum += kernel[i + radius] = Math.exp(-0.5 * (i / sigma) ** 2);
  for (let i = 0; i < kernel.length; i++) kernel[i] /= sum;
  const across = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -radius; i <= radius; i++) s += kernel[i + radius] * src[y * w + Math.min(Math.max(x + i, 0), w - 1)];
      across[y * w + x] = s;
    }
  }
  const out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      let s = 0;
      for (let i = -radius; i <= radius; i++) s += kernel[i + radius] * across[Math.min(Math.max(y + i, 0), h - 1) * w + x];
      out[y * w + x] = s;
    }
  }
  return out;
}

/**
 * The two blurred height fields the ridge and roof tones lean on, on a grid of 8 by 8 ground cells: the heights
 * with the roofs merged in, blurred over 40 yards (`smooth`) and 60 yards (`around`). Interleaved, smooth then
 * around, `block` ground cells apart, the first at the middle of the first block.
 */
export function blurFields(ground, buildings) {
  const { columns: w, rows: h } = ground;
  const top = buildings.triangles ? roofTops(buildings, ground) : null;
  const cw = Math.ceil(w / BLUR_BLOCK);
  const ch = Math.ceil(h / BLUR_BLOCK);
  const mean = new Float32Array(cw * ch);
  const { base, scale, values } = ground;
  for (let by = 0; by < ch; by++) {
    const y1 = Math.min((by + 1) * BLUR_BLOCK, h);
    for (let bx = 0; bx < cw; bx++) {
      const x1 = Math.min((bx + 1) * BLUR_BLOCK, w);
      let sum = 0;
      for (let y = by * BLUR_BLOCK; y < y1; y++) {
        for (let x = bx * BLUR_BLOCK; x < x1; x++) {
          const i = y * w + x;
          const g = base + values[i] * scale;
          sum += top && top[i] > g ? top[i] : g;
        }
      }
      mean[by * cw + bx] = sum / ((y1 - by * BLUR_BLOCK) * (x1 - bx * BLUR_BLOCK));
    }
  }
  const block = BLUR_BLOCK * ground.cell;
  const smooth = gaussian(mean, cw, ch, SMOOTH_YARDS / block);
  const around = gaussian(mean, cw, ch, AROUND_YARDS / block);
  const data = new Float32Array(cw * ch * 2);
  for (let i = 0; i < cw * ch; i++) {
    data[i * 2] = smooth[i];
    data[i * 2 + 1] = around[i];
  }
  return { columns: cw, rows: ch, block: BLUR_BLOCK, data };
}

/**
 * The roofs as triangles of 3 corners each, 5 floats a corner: column, row, height in yards, and the roof plane's
 * slope in yards of height per yard east and per yard south. Also the roofs' lowest and highest point.
 */
export function roofMesh(buildings, ground) {
  const m = buildings.vertices;
  const col = new Float32Array(m);
  const row = new Float32Array(m);
  const z = new Float32Array(m);
  vertexCells(buildings, ground, col, row, z);
  const { indices } = buildings;
  const out = new Float32Array(indices.length * 5);
  let low = Infinity;
  let high = -Infinity;
  for (let t = 0, o = 0; t < indices.length; t += 3) {
    const a = indices[t];
    const b = indices[t + 1];
    const c = indices[t + 2];
    const e1 = col[b] - col[a];
    const s1 = row[b] - row[a];
    const e2 = col[c] - col[a];
    const s2 = row[c] - row[a];
    const z1 = z[b] - z[a];
    const z2 = z[c] - z[a];
    const det = e1 * s2 - s1 * e2;
    const gx = det ? (z1 * s2 - z2 * s1) / det / ground.cell : 0;
    const gy = det ? (e1 * z2 - e2 * z1) / det / ground.cell : 0;
    for (const v of [a, b, c]) {
      out[o++] = col[v];
      out[o++] = row[v];
      out[o++] = z[v];
      out[o++] = gx;
      out[o++] = gy;
      if (z[v] < low) low = z[v];
      if (z[v] > high) high = z[v];
    }
  }
  return { data: out, low, high };
}

/**
 * The edges a single roof triangle owns, 6 floats each: the two ends as column, row, height. Where a roof ends
 * and the ground or another roof begins, there is a wall.
 */
export function wallEdges(buildings, ground) {
  const m = buildings.vertices;
  const { indices } = buildings;
  const edges = indices.length;
  let size = 1024;
  while (size < edges * 2) size *= 2;
  const mask = size - 1;
  const keys = new Float64Array(size).fill(-1);
  const counts = new Uint8Array(size);
  const slot = (lo, hi, create) => {
    const key = lo * 2097152 + hi;
    let s = (Math.imul(lo, 73856093) ^ Math.imul(hi, 19349663)) & mask;
    while (keys[s] !== key) {
      if (keys[s] === -1) {
        if (!create) return -1;
        keys[s] = key;
        break;
      }
      s = (s + 1) & mask;
    }
    return s;
  };
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t + k];
      const b = indices[t + ((k + 1) % 3)];
      const s = slot(Math.min(a, b), Math.max(a, b), true);
      if (counts[s] < 255) counts[s]++;
    }
  }
  const col = new Float32Array(m);
  const row = new Float32Array(m);
  const z = new Float32Array(m);
  vertexCells(buildings, ground, col, row, z);
  const out = [];
  for (let t = 0; t < indices.length; t += 3) {
    for (let k = 0; k < 3; k++) {
      const a = indices[t + k];
      const b = indices[t + ((k + 1) % 3)];
      if (counts[slot(Math.min(a, b), Math.max(a, b), false)] === 1) out.push(col[a], row[a], z[a], col[b], row[b], z[b]);
    }
  }
  return Float32Array.from(out);
}
