// The Map view's side of the live Survey look: opens a map's detail file on the GPU and paints the map's own
// rectangle over the baked sheet. The decoding and preparing run in one module Worker (live-worker.js); this thread
// only receives the parts and uploads them to the GPU a few milliseconds at a time. Every failure leaves the baked
// sheet as the picture.

import { invoke } from "../lib.js";
import { createLive } from "../live.js";

const UPLOAD_MS = 3;

let renderer;
let worker;
let nextJob = 0;
const jobs = new Map();

function shared() {
  if (renderer?.lost()) renderer = undefined;
  if (renderer === undefined) {
    try {
      const made = createLive();
      made?.ready.catch(() => {
        if (renderer === made && made.broken()) renderer = null;
      });
      renderer = made;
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

function failJobs(message) {
  for (const job of jobs.values()) {
    job.queue.push({ type: "error", message });
    job.wake?.();
  }
}

function workerOf() {
  if (worker === undefined) {
    try {
      const made = new Worker(new URL("../live-worker.js", import.meta.url), { type: "module" });
      made.onmessage = ({ data }) => {
        const job = jobs.get(data.id);
        if (!job) return;
        job.queue.push(data);
        job.wake?.();
      };
      made.onerror = made.onmessageerror = (e) => {
        e.preventDefault?.();
        if (worker === made) worker = undefined;
        made.terminate();
        failJobs("the live map worker failed");
      };
      worker = made;
    } catch {
      worker = null;
    }
  }
  return worker;
}

const nextTask = () =>
  new Promise((resolve) => {
    const channel = new MessageChannel();
    channel.port1.onmessage = () => {
      channel.port1.close();
      resolve();
    };
    channel.port2.postMessage(null);
  });

async function receive(job, live, signal) {
  let map = null;
  const unwanted = () => {
    if (signal?.aborted) throw new DOMException("the map is no longer wanted", "AbortError");
  };
  let slice = performance.now();
  try {
    for (;;) {
      unwanted();
      while (!job.queue.length) {
        await new Promise((resolve) => (job.wake = resolve));
        unwanted();
        slice = performance.now();
      }
      const part = job.queue.shift();
      if (part.type === "error") throw new Error(part.message);
      if (part.type === "done") {
        if (!map) throw new Error("the worker finished without a map");
        await live.settled(signal);
        unwanted();
        return live.finish(map);
      }
      if (part.type === "head") {
        await live.ready;
        await live.settled(signal);
        unwanted();
        map = live.begin(part);
        slice = performance.now();
        continue;
      }
      if (!map) throw new Error("a part came before the head");
      for (const _ of live.upload(map, part)) {
        if (performance.now() - slice < UPLOAD_MS) continue;
        await nextTask();
        unwanted();
        slice = performance.now();
      }
    }
  } catch (e) {
    if (map) live.close(map);
    throw e;
  }
}

async function prepare(live, raw, signal) {
  const w = workerOf();
  if (!w) throw new Error("no worker");
  const id = ++nextJob;
  const job = { queue: [], wake: null };
  jobs.set(id, job);
  const stop = () => {
    w.postMessage({ id, cancel: true });
    job.wake?.();
  };
  signal?.addEventListener("abort", stop, { once: true });
  try {
    w.postMessage({ id, bytes: raw }, [raw.buffer ?? raw]);
    return await receive(job, live, signal);
  } catch (e) {
    if (!signal?.aborted) w.postMessage({ id, cancel: true });
    throw e;
  } finally {
    signal?.removeEventListener("abort", stop);
    jobs.delete(id);
  }
}

/**
 * The map's GPU handle, or null when the map has no detail file, it does not decode, there is no WebGL2 or Worker,
 * or `signal` aborted (the map is no longer wanted; whatever was uploaded is freed). A handle belongs to the
 * renderer that made it; one that loses its context during the open is tried once more on a new renderer.
 */
export async function openLive(map, signal) {
  for (let attempt = 0; attempt < 2; attempt++) {
    const live = shared();
    if (!live || signal?.aborted) return null;
    try {
      const raw = await invoke("map_detail", { map });
      if (!raw.byteLength || signal?.aborted) return null;
      const made = await prepare(live, raw, signal);
      return made && { live, map: made };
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
