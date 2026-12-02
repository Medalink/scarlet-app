// What a top-down view can see of the triangles standing in a frame: the buildings of tools/terrain/files.mjs and,
// with `props`, the built props of tools/terrain/objects.mjs. Used by the map detail files (detail.mjs).
//
// Triangles facing down are turned over, edge-on ones and those wholly outside the frame are dropped, and so are
// those that no 0.1 yd sample sees from above (below the highest surface of the same array there, less 0.05 yd). A
// building's array holds its own triangles and the built doodads of its sets; a terrain prop is an array of its own
// that is judged together with the triangles of the buildings that overlap it, which can roof it over.
import { frameBuildingTriangles } from "./ground.mjs";

const EDGE_ON = 1e-4;
const SAMPLE = 0.1;
const HIDDEN_BY = 0.05;

/** A growable list of numbers. */
export class Floats {
  constructor() { this.data = new Float64Array(1 << 16); this.length = 0; }
  push(...values) {
    if (this.length + values.length > this.data.length) {
      const bigger = new Float64Array(this.data.length * 2);
      bigger.set(this.data);
      this.data = bigger;
    }
    for (const v of values) this.data[this.length++] = v;
  }
}

function eachSample(t, k, left, top, fn) {
  const ax = t[k], ay = t[k + 1], bx = t[k + 3], by = t[k + 4], cx = t[k + 6], cy = t[k + 7];
  const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  const r0 = Math.ceil((top - Math.max(ax, bx, cx)) / SAMPLE - 0.5), r1 = Math.floor((top - Math.min(ax, bx, cx)) / SAMPLE - 0.5);
  const c0 = Math.ceil((left - Math.max(ay, by, cy)) / SAMPLE - 0.5), c1 = Math.floor((left - Math.min(ay, by, cy)) / SAMPLE - 0.5);
  for (let r = r0; r <= r1; r++) {
    const x = top - (r + 0.5) * SAMPLE;
    for (let c = c0; c <= c1; c++) {
      const y = left - (c + 0.5) * SAMPLE;
      const wa = ((bx - x) * (cy - y) - (by - y) * (cx - x)) / area;
      const wb = ((cx - x) * (ay - y) - (cy - y) * (ax - x)) / area;
      const wc = 1 - wa - wb;
      if (wa >= 0 && wb >= 0 && wc >= 0 && fn(r, c, wa * t[k + 2] + wb * t[k + 5] + wc * t[k + 8])) return;
    }
  }
}

function seenFromAbove(t, frame) {
  const keep = [];
  if (!t.length) return keep;
  let top = -Infinity, left = -Infinity, bottom = Infinity, right = Infinity;
  for (let k = 0; k < t.length; k += 3) {
    top = Math.min(Math.max(top, t[k]), frame.xNorth + 1); bottom = Math.max(Math.min(bottom, t[k]), frame.xSouth - 1);
    left = Math.min(Math.max(left, t[k + 1]), frame.yWest + 1); right = Math.max(Math.min(right, t[k + 1]), frame.yEast - 1);
  }
  const rows = Math.ceil((top - bottom) / SAMPLE) + 1, columns = Math.ceil((left - right) / SAMPLE) + 1;
  const ceiling = new Float32Array(rows * columns).fill(-Infinity);
  for (let k = 0; k < t.length; k += 9) {
    eachSample(t, k, left, top, (r, c, z) => {
      if (r >= 0 && c >= 0 && r < rows && c < columns && z > ceiling[r * columns + c]) ceiling[r * columns + c] = z;
      return false;
    });
  }
  for (let k = 0; k < t.length; k += 9) {
    let shows = false, samples = 0;
    eachSample(t, k, left, top, (r, c, z) => {
      samples++;
      shows = r < 0 || c < 0 || r >= rows || c >= columns || z >= ceiling[r * columns + c] - HIDDEN_BY;
      return shows;
    });
    if (shows || !samples) keep.push(k);
  }
  return keep;
}

const newCounts = () => ({ source: 0, down: 0, edgeOn: 0, outside: 0, hidden: 0, kept: 0 });

function faceUp(t, from, frame, up, counts) {
  for (let k = from; k < t.length; k += 9) {
    counts.source++;
    const area = (t[k + 3] - t[k]) * (t[k + 7] - t[k + 1]) - (t[k + 4] - t[k + 1]) * (t[k + 6] - t[k]);
    if (area > -EDGE_ON && area < EDGE_ON) { counts.edgeOn++; continue; }
    const flip = area < 0;
    if (flip) counts.down++;
    const xs = [t[k], t[k + 3], t[k + 6]], ys = [t[k + 1], t[k + 4], t[k + 7]];
    if (Math.min(...xs) > frame.xNorth || Math.max(...xs) < frame.xSouth || Math.min(...ys) > frame.yWest || Math.max(...ys) < frame.yEast) {
      counts.outside++;
      continue;
    }
    if (flip) up.push(t[k], t[k + 1], t[k + 2], t[k + 6], t[k + 7], t[k + 8], t[k + 3], t[k + 4], t[k + 5]);
    else up.push(...t.subarray(k, k + 9));
  }
}

/**
 * The triangles a top-down view can see in a frame, and what became of the source: { tris, counts } with `counts`
 * { source, down, edgeOn, outside, hidden, kept, buildings, props } for the buildings' own triangles, and `props`
 * the same counts plus `placed` (the number of terrain props) for the built props, doodads of buildings included.
 * `opts.props` adds the built props, `opts.floor` is their size floor in yards.
 */
export function keptTriangles(dir, frame, opts = {}) {
  const kept = new Floats();
  const counts = { ...newCounts(), buildings: 0, props: { ...newCounts(), placed: 0 } };
  for (const item of frameBuildingTriangles(dir, frame, opts)) {
    const t = item.triangles;
    const standalone = item.propFrom === 0;
    const up = new Floats();
    let ownLength = 0;
    if (standalone) {
      counts.props.placed++;
      faceUp(t, 0, frame, up, counts.props);
    } else {
      counts.buildings++;
      faceUp(t.subarray(0, item.propFrom), 0, frame, up, counts);
      ownLength = up.length;
      faceUp(t, item.propFrom, frame, up, counts.props);
    }
    const propStart = standalone ? 0 : ownLength;
    const body = up.data.subarray(0, up.length);
    let roof = body;
    if (item.cover) {
      const under = new Floats();
      faceUp(item.cover, 0, frame, under, newCounts());
      roof = new Float64Array(up.length + under.length);
      roof.set(body);
      roof.set(under.data.subarray(0, under.length), up.length);
    }
    const shown = seenFromAbove(roof, frame).filter((k) => k < up.length);
    const shownProps = shown.filter((k) => k >= propStart).length, shownOwn = shown.length - shownProps;
    const ownTotal = propStart / 9;
    const propTotal = (up.length - propStart) / 9;
    if (standalone) {
      counts.props.hidden += propTotal - shownProps;
      counts.props.kept += shownProps;
    } else {
      counts.hidden += ownTotal - shownOwn;
      counts.kept += shownOwn;
      counts.props.hidden += propTotal - shownProps;
      counts.props.kept += shownProps;
    }
    for (const k of shown) kept.push(...up.data.subarray(k, k + 9));
  }
  return { tris: kept.data.subarray(0, kept.length), counts };
}
