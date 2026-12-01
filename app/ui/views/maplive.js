// The Map view's side of the live Survey look: opens a map's detail file on the GPU and paints the map's own
// rectangle over the baked sheet. Every failure leaves the baked sheet as the picture.

import { invoke } from "../lib.js";
import { openDetail } from "../detail.js";
import { createLive } from "../live.js";

let renderer;

function shared() {
  if (renderer?.lost()) renderer = undefined;
  if (renderer === undefined) {
    try {
      renderer = createLive();
    } catch {
      renderer = null;
    }
  }
  return renderer;
}

/** Creates the shared renderer now, so its context and shaders are ready when the first map's file arrives. */
export function warmLive() {
  shared();
}

/**
 * The map's GPU handle, or null when the map has no detail file, it does not decode, or there is no WebGL2. A
 * handle belongs to the renderer that made it; one that loses its context during the open is tried once more on
 * a new renderer.
 */
export async function openLive(map) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const live = shared();
    if (!live) return null;
    try {
      const raw = await invoke("map_detail", { map });
      if (!raw.byteLength) return null;
      return { live, map: live.open(await openDetail(raw)) };
    } catch {
      if (!live.lost()) return null;
    }
  }
  return null;
}

export function closeLive(handle) {
  try {
    handle.live.close(handle.map);
  } catch {}
}

/** Whether the handle's renderer lost its context or was replaced, so the handle can no longer draw. */
export function liveGone(handle) {
  return handle.live.lost() || handle.live !== renderer;
}

/**
 * Paints the map's rectangle, `left`..`right` by `top`..`bottom` in device pixels of `ctx`'s canvas, and returns
 * whether it did. A handle that fails to draw is for the caller to drop.
 */
export function paintLive(ctx, handle, left, top, right, bottom) {
  if (liveGone(handle)) return false;
  const live = handle.live;
  const W = ctx.canvas.width, H = ctx.canvas.height;
  const x0 = Math.max(0, Math.ceil(left)), x1 = Math.min(W, Math.floor(right));
  const y0 = Math.max(0, Math.ceil(top)), y1 = Math.min(H, Math.floor(bottom));
  if (x1 - x0 < 1 || y1 - y0 < 1) return true;
  const w = right - left, h = bottom - top;
  const at = live.draw(handle.map, { width: x1 - x0, height: y1 - y0, u0: (x0 - left) / w, v0: (y0 - top) / h, u1: (x1 - left) / w, v1: (y1 - top) / h });
  ctx.drawImage(live.canvas, at.x, at.y, at.width, at.height, x0, y0, at.width, at.height);
  return true;
}
