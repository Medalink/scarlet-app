// The Map view's live neighbours: the maps that lie around the map on screen, drawn from their own detail files in
// the map's tone range, so the picture goes on past the map's edge at the same detail. They open one at a time while
// the view is still, most visible first, and are freed when the map is left. Every failure leaves the around sheet.

import { invoke } from "../lib.js";
import { aroundRect } from "../around.js";
import { openLive, closeLive, edgeReach, liveGone, paintLive } from "./maplive.js";

const BUDGET_BYTES = 128 * 2 ** 20;
const RETRY_MS = 2000;

function estimateBytes(head) {
  const texels = (levels) => levels.reduce((n, l) => n + l.columns * l.rows, 0);
  const grids = 2 * (texels(head.heights) + texels(head.depths));
  const blur = 8 * head.blur.columns * head.blur.rows;
  const buildings = head.roofs ? head.triangles * 132 : 0;
  return grids + blur + buildings;
}

const meet = (a, b) => [Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3])];
const whole = (b) => b[2] - b[0] >= 1 && b[3] - b[1] >= 1;
const area = (boxes) => boxes.reduce((sum, b) => sum + (b[2] - b[0]) * (b[3] - b[1]), 0);

function overlaps(a, b) {
  return a.x0 < b.x1 && a.x1 > b.x0 && a.y0 < b.y1 && a.y1 > b.y0;
}

const pixels = ([left, top, right, bottom]) => [Math.ceil(left), Math.ceil(top), Math.floor(right), Math.floor(bottom)];

function outside(box, hole) {
  const [left, top, right, bottom] = pixels(box);
  const [hl, ht, hr, hb] = pixels(hole);
  const out = [];
  const add = (l, t, r, b) => r - l >= 1 && b - t >= 1 && out.push([l, t, r, b]);
  const midTop = Math.max(top, ht), midBottom = Math.min(bottom, hb);
  add(left, top, right, Math.min(bottom, ht));
  add(left, Math.max(top, hb), right, bottom);
  add(left, midTop, Math.min(right, hl), midBottom);
  add(Math.max(left, hr), midTop, right, midBottom);
  return out;
}

function cut(box, hole) {
  const common = meet(box, hole);
  return whole(common) ? outside(box, common) : [box];
}

function coreOf(handle, full) {
  const { frame, ground } = handle.map;
  const cellsPerPixel = (frame.yWest - frame.yEast) / ground.cell / (full[2] - full[0]);
  const reach = edgeReach(handle, cellsPerPixel) / cellsPerPixel;
  const core = [full[0] + reach, full[1] + reach, full[2] - reach, full[3] - reach];
  return core[2] > core[0] && core[3] > core[1] ? core : null;
}

/**
 * The neighbours of `found`, a map's art entry whose `live` handle and `asp` this reads. `map` is its uiMapID and
 * `redraw` asks the view to paint again. It returns four functions. `paint(c, X, Y, W, H)` lays out what each neighbour
 * shows, paints the open ones outside the map's rectangle and returns their ids. `paintBand(c, X, Y)` paints, once the
 * map is drawn, each open neighbour's interior along the map's edge and returns their ids. `pump()` opens the most
 * visible neighbour that is not open yet, when none is opening and the map itself is live. `dispose()` stops what is
 * opening and frees every neighbour's textures.
 *
 * The map's own contour lines bend within a few smoothing cells of its edge, where the smoothed heights have nothing
 * on the far side to read. So where a neighbour has its own interior over that band along the map's edge, `paintBand`
 * paints it over the map.
 */
export function createNeighbours(found, map, redraw) {
  const stop = new AbortController();
  let list = [];
  let opening = false;

  async function start() {
    let table;
    try {
      table = await invoke("map_neighbours", { map });
    } catch {
      return;
    }
    const mine = found.live?.map.frame;
    if (stop.signal.aborted || !mine || !Array.isArray(table)) return;
    const w = mine.yWest - mine.yEast;
    const h = mine.xNorth - mine.xSouth;
    const rows = 100 * found.asp;
    const own = { x0: 0, y0: 0, x1: 100, y1: rows };
    const a = aroundRect({ x: 0, y: 0, width: 100, height: rows });
    const reach = { x0: a.x, y0: a.y, x1: a.x + a.width, y1: a.y + a.height };
    list = table
      .map(({ id, frame: f }) => ({
        id,
        rect: { x0: ((mine.yWest - f.yWest) / w) * 100, x1: ((mine.yWest - f.yEast) / w) * 100, y0: ((mine.xNorth - f.xNorth) / h) * rows, y1: ((mine.xNorth - f.xSouth) / h) * rows },
        handle: null,
        bytes: 0,
        need: 0,
        seen: 0,
        lastSeen: 0,
        strips: [],
        band: [],
        dead: false,
        retryAt: 0,
      }))
      .filter((n) => n.rect.x1 > n.rect.x0 && n.rect.y1 > n.rect.y0 && overlaps(n.rect, reach) && !(n.rect.x0 >= own.x0 - 1e-6 && n.rect.x1 <= own.x1 + 1e-6 && n.rect.y0 >= own.y0 - 1e-6 && n.rect.y1 <= own.y1 + 1e-6))
      .sort((p, q) => (q.rect.x1 - q.rect.x0) * (q.rect.y1 - q.rect.y0) - (p.rect.x1 - p.rect.x0) * (p.rect.y1 - p.rect.y0));
    redraw();
  }
  start();

  function free(n) {
    if (n.handle) closeLive(n.handle);
    n.handle = null;
    n.bytes = 0;
  }

  function used() {
    return list.reduce((sum, n) => sum + (n.handle ? n.bytes : 0), 0);
  }

  function fits(bytes) {
    const evictable = list.reduce((sum, n) => sum + (n.handle && n.seen === 0 ? n.bytes : 0), 0);
    return used() - evictable + bytes <= BUDGET_BYTES;
  }

  function makeRoom(bytes) {
    while (used() + bytes > BUDGET_BYTES) {
      let oldest = null;
      for (const n of list) if (n.handle && n.seen === 0 && (!oldest || n.lastSeen < oldest.lastSeen)) oldest = n;
      if (!oldest) return false;
      free(oldest);
    }
    return true;
  }

  function open(n) {
    let refusal = "";
    const admit = (head) => {
      const bytes = estimateBytes(head);
      n.need = bytes;
      if (bytes > BUDGET_BYTES) refusal = "too big";
      else if (!fits(bytes) || !makeRoom(bytes)) refusal = "no room";
      else n.bytes = bytes;
      return !refusal;
    };
    opening = true;
    openLive(n.id, stop.signal, admit)
      .then((handle) => {
        opening = false;
        if (stop.signal.aborted) {
          if (handle) closeLive(handle);
          return;
        }
        if (handle) {
          n.handle = handle;
          n.lastSeen = performance.now();
        } else if (refusal !== "no room") n.dead = true;
        redraw();
      })
      .catch(() => {
        opening = false;
        n.dead = true;
        if (!stop.signal.aborted) redraw();
      });
  }

  return {
    paint(c, X, Y, W, H) {
      const ids = [];
      const live = found.live;
      if (!live || liveGone(live)) return ids;
      const tone = live.map.tone;
      const own = [X(0), Y(0), X(100), Y(100 * found.asp)];
      const hole = [own[0] + 1, own[1] + 1, own[2] - 1, own[3] - 1];
      const cellsPerPixel = ((live.map.frame.yWest - live.map.frame.yEast) / live.map.ground.cell) / (own[2] - own[0]);
      const reach = edgeReach(live, cellsPerPixel) / cellsPerPixel;
      const inner = [own[0] + reach, own[1] + reach, own[2] - reach, own[3] - reach];
      const now = performance.now();
      const settled = [];
      for (const n of list) {
        const full = [X(n.rect.x0), Y(n.rect.y0), X(n.rect.x1), Y(n.rect.y1)];
        const box = meet(full, [0, 0, W, H]);
        n.strips = whole(box) ? outside(box, hole) : [];
        const deep = meet(meet([full[0] + reach, full[1] + reach, full[2] - reach, full[3] - reach], own), [0, 0, W, H]);
        n.band = whole(deep) && inner[2] > inner[0] && inner[3] > inner[1] ? outside(deep, inner) : [];
        n.seen = area(n.strips) + area(n.band);
        if (n.seen > 0) n.lastSeen = now;
        if (!n.handle || !n.strips.length) continue;
        if (liveGone(n.handle)) {
          free(n);
          n.retryAt = now + RETRY_MS;
          continue;
        }
        const core = coreOf(n.handle, full);
        let strips = n.strips;
        if (core) {
          for (const below of settled) for (const edge of outside(full, core)) {
            const covered = meet(edge, below);
            if (whole(covered)) strips = strips.flatMap((strip) => cut(strip, covered));
          }
          settled.push(core);
        }
        try {
          let all = true;
          for (const strip of strips) all = paintLive(c, n.handle, full[0], full[1], full[2], full[3], { tone, clip: strip }) && all;
          if (strips.length && all) ids.push(n.id);
        } catch {
          free(n);
          n.dead = true;
        }
      }
      return ids;
    },
    paintBand(c, X, Y) {
      const ids = [];
      const live = found.live;
      if (!live || liveGone(live)) return ids;
      const tone = live.map.tone;
      for (const n of list) {
        if (!n.handle || !n.band.length || liveGone(n.handle)) continue;
        try {
          let all = true;
          for (const strip of n.band) all = paintLive(c, n.handle, X(n.rect.x0), Y(n.rect.y0), X(n.rect.x1), Y(n.rect.y1), { tone, clip: strip }) && all;
          if (all) ids.push(n.id);
        } catch {
          free(n);
          n.dead = true;
        }
      }
      return ids;
    },
    pump() {
      const live = found.live;
      if (opening || stop.signal.aborted || !live || liveGone(live)) return;
      const now = performance.now();
      let best = null;
      for (const n of list) if (!n.handle && !n.dead && n.seen > 0 && n.retryAt <= now && fits(n.need) && (!best || n.seen > best.seen)) best = n;
      if (best) open(best);
    },
    dispose() {
      stop.abort();
      for (const n of list) free(n);
      list = [];
    },
  };
}
