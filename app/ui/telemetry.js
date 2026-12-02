// The title bar's CPU / MEM / FPS counter and its hover card. FPS comes from animation frames
// over the last 4 seconds; the rest is the app process's own meters, read every 2 seconds.
import { invoke } from "./bridge.js";

const FPS_WINDOW_MS = 4000;
const FPS_STALE_MS = 1500;
const PUBLISH_MS = 250;
const STATS_MS = 2000;
const MAX_FPS = 240;
const nextFrame = window.requestAnimationFrame.bind(window);

const fields = {};
for (const el of document.querySelectorAll(".telemetry [data-t]")) (fields[el.dataset.t] ??= []).push(el);
const show = (key, text) => {
  for (const el of fields[key] ?? []) if (el.textContent !== text) el.textContent = text;
};

const MB = 1024 * 1024;
const GB = 1024 * MB;
const bytesWhole = (n) => {
  if (n < 1024) return `${n} B`;
  if (n < MB) return `${Math.round(n / 1024)} KB`;
  if (n < GB) return `${Math.round(n / MB)} MB`;
  return `${Math.round(n / GB)} GB`;
};
const memCompact = (n) => (n < GB ? `${Math.round(n / MB)}M` : `${Math.round(n / GB)}G`);
const uptime = (secs) => {
  const d = Math.floor(secs / 86400);
  const h = Math.floor((secs % 86400) / 3600);
  const m = Math.floor((secs % 3600) / 60);
  const s = secs % 60;
  if (d) return `${d}d ${h}h ${m}m`;
  if (h) return `${h}h ${m}m ${s}s`;
  return m ? `${m}m ${s}s` : `${s}s`;
};

let samples = [];
let lastFrame = null;
let lastPublish = 0;
let frameId = null;

function publishFps(now) {
  while (samples.length && samples[0].at < now - FPS_WINDOW_MS) samples.shift();
  if (!samples.length) {
    show("fps", "--");
    show("fpsAvg", "Unavailable");
    show("fpsLow", "Unavailable");
    return;
  }
  const avg = Math.round(samples.reduce((sum, s) => sum + s.fps, 0) / samples.length);
  const low = Math.round(samples.reduce((min, s) => Math.min(min, s.fps), Infinity));
  show("fps", String(avg));
  show("fpsAvg", String(avg));
  show("fpsLow", String(low));
}

function tick(now) {
  if (lastFrame != null && now - lastFrame < FPS_STALE_MS) {
    const frameMs = now - lastFrame;
    if (frameMs > 0) samples.push({ at: now, fps: Math.min(MAX_FPS, 1000 / frameMs) });
  }
  lastFrame = now;
  if (now - lastPublish >= PUBLISH_MS) {
    lastPublish = now;
    publishFps(now);
  }
  frameId = nextFrame(tick);
}

let statsTimer = null;

async function readStats() {
  try {
    const st = await invoke("runtime_stats");
    const cpu = `${Math.round(st.cpu_percent)}%`;
    show("cpu", cpu);
    show("mem", memCompact(st.resident_bytes));
    show("resident", bytesWhole(st.resident_bytes));
    show("virtual", bytesWhole(st.virtual_bytes));
    show("threads", st.threads > 0 ? st.threads.toLocaleString() : "Unavailable");
    show("uptime", uptime(st.uptime_secs));
    show("read", bytesWhole(st.read_bytes));
    show("write", bytesWhole(st.write_bytes));
  } catch {
    show("mem", "--");
  }
}

function start() {
  if (frameId == null) frameId = nextFrame(tick);
  if (statsTimer == null) {
    readStats();
    statsTimer = setInterval(readStats, STATS_MS);
  }
}

function stop() {
  if (frameId != null) cancelAnimationFrame(frameId);
  frameId = null;
  lastFrame = null;
  samples = [];
  clearInterval(statsTimer);
  statsTimer = null;
}

document.addEventListener("visibilitychange", () => (document.hidden ? stop() : start()));
if (!document.hidden) start();
