// What the live renderer's Worker (live-worker.js) does for one map: decodes the detail file (detail.js), prepares
// everything the renderer uploads (live-prep.js) and hands it over in the order the GPU needs it, each array as
// its own message so the UI thread can upload one piece at a time. Pure JavaScript, no GL, no DOM.
//
// What `emit(message, transferList)` gets, in this order:
//   { type: "head", frame, ground: { columns, rows, cell, originX, originY, base, scale }, tone: { lo, hi }, anyWater, roofs, triangles,
//     heights: [{ columns, rows }], depths: [{ columns, rows }], blur: { columns, rows, block } }
//     the sizes of what follows; heights lists the levels from the second on, depths all of them (one 1 by 1 level
//     for a map without water); roofs says whether "roofs" and "walls" follow
//   { type: "level", target: "heights" | "depths", index, columns, rows, data: Uint16Array }   one per listed level, index
//     counting in that list
//   { type: "blur", columns, rows, block, data: Float32Array }
//   { type: "roofs", data: Float32Array, low, high }   and   { type: "walls", data: Float32Array }   for a map with buildings
// The caller sends "done" after prepareMap resolves true. It resolves false when `cancelled()` turned true between
// two steps, and rejects when the file is not a whole detail file or the map cannot be drawn.

import { openDetail } from "./detail.js";
import { alignedGrids, blurFields, levelsOf, roofMesh, signedDepth, toneRange, wallEdges } from "./live-prep.js";

const pause = () => new Promise((resolve) => setTimeout(resolve));

/** Prepares the map in `bytes` and emits its parts; resolves whether it ran to the end. */
export async function prepareMap(bytes, emit, cancelled) {
  const detail = await openDetail(bytes);
  if (detail.ground.columns * detail.ground.rows !== detail.ground.values.length || detail.water.columns !== detail.ground.columns || detail.water.rows !== detail.ground.rows) throw new Error("the grids do not match");
  const tone = toneRange(detail.ground, detail.water);
  const { ground: g, water } = alignedGrids(detail.ground, detail.water);
  await pause();
  if (cancelled()) return false;
  const heights = levelsOf(g.values, g.columns, g.rows);
  if (heights.length < 3) throw new Error("the map is too small to draw");
  const anyWater = water.values.some((v) => v !== 0);
  const dims = (levels) => levels.map((l) => ({ columns: l.columns, rows: l.rows }));
  const block = Math.ceil(g.columns / 8);
  emit({
    type: "head",
    frame: detail.frame,
    ground: { columns: g.columns, rows: g.rows, cell: g.cell, originX: g.originX, originY: g.originY, base: g.base, scale: g.scale },
    tone,
    anyWater,
    roofs: detail.buildings.triangles > 0,
    triangles: detail.buildings.triangles,
    heights: dims(heights.slice(1)),
    depths: anyWater ? dims(heights) : [{ columns: 1, rows: 1 }],
    blur: { columns: block, rows: Math.ceil(g.rows / 8), block: 8 },
  });
  const level = (target, l, index) => emit({ type: "level", target, index, columns: l.columns, rows: l.rows, data: l.data }, [l.data.buffer]);
  heights.forEach((l, i) => i > 0 && level("heights", l, i - 1));
  await pause();
  if (cancelled()) return false;
  if (anyWater) {
    levelsOf(signedDepth(g, water), g.columns, g.rows).forEach((l, i) => level("depths", l, i));
  } else level("depths", { columns: 1, rows: 1, data: new Uint16Array(1) }, 0);
  await pause();
  if (cancelled()) return false;
  const blur = blurFields(g, detail.buildings);
  emit({ type: "blur", columns: blur.columns, rows: blur.rows, block: blur.block, data: blur.data }, [blur.data.buffer]);
  if (detail.buildings.triangles) {
    await pause();
    if (cancelled()) return false;
    const roofs = roofMesh(detail.buildings, g);
    emit({ type: "roofs", data: roofs.data, low: roofs.low, high: roofs.high }, [roofs.data.buffer]);
    await pause();
    if (cancelled()) return false;
    const walls = wallEdges(detail.buildings, g);
    emit({ type: "walls", data: walls }, [walls.buffer]);
  }
  return true;
}
