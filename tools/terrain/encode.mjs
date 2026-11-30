// Turns RGBA pixels into PNG and WebP files.
//
// PNG is written here with node:zlib. WebP goes through the canvas of a headless Edge, the same way
// tools/render-dark.mjs makes its sheets: the page loads each PNG and asks the canvas for a WebP. No
// window opens, and the temporary profile and the browser are removed when the encoder closes. Set EDGE
// to the browser's path if it is not in the usual place.
import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";

const crcTable = Uint32Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, "latin1");
  data.copy(out, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}

/** PNG bytes of width x height RGBA pixels, written as 8-bit RGB: the sheets are opaque. */
export function encodePng(rgba, width, height) {
  const rows = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0; y < height; y++) {
    const o = y * (width * 3 + 1);
    for (let x = 0; x < width; x++) {
      const p = (y * width + x) * 4;
      rows[o + 1 + x * 3] = rgba[p];
      rows[o + 2 + x * 3] = rgba[p + 1];
      rows[o + 3 + x * 3] = rgba[p + 2];
    }
  }
  const head = Buffer.alloc(13);
  head.writeUInt32BE(width, 0);
  head.writeUInt32BE(height, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk("IHDR", head),
    pngChunk("IDAT", zlib.deflateSync(rows, { level: 6 })),
    pngChunk("IEND", Buffer.alloc(0)),
  ]);
}

const page = (quality) => `<!doctype html><meta charset=utf-8><body><script type=module>
const q = ${quality};
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
for (;;) {
  const res = await fetch("/job");
  if (res.status === 204) { await wait(40); continue; }
  const id = res.headers.get("x-job");
  try {
    const bmp = await createImageBitmap(await res.blob());
    const c = document.createElement("canvas");
    c.width = bmp.width; c.height = bmp.height;
    c.getContext("2d").drawImage(bmp, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, "image/webp", q));
    await fetch("/result/" + id, { method: "POST", body: blob });
  } catch (e) {
    await fetch("/fail/" + id, { method: "POST", body: String(e) });
  }
}
</script>`;

/** Thrown by every encode when the headless Edge has exited or never started. */
export class EncoderGone extends Error {}

/** A headless Edge that turns PNG bytes into WebP bytes. Call close() when done. */
export async function openWebp(quality = 0.7) {
  const edge = process.env.EDGE || "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  if (!fs.existsSync(edge)) throw new Error(`WebP needs Edge, not found at ${edge}; set EDGE or use --format png`);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "terrain-webp-"));
  const jobs = [];
  const waiting = new Map();
  let next = 0;
  let gone = null;
  let started;
  const ready = new Promise((resolve) => (started = resolve));
  const srv = http.createServer((req, res) => {
    if (req.url === "/") return res.writeHead(200, { "content-type": "text/html" }).end(page(quality));
    if (req.url === "/job") {
      started();
      const job = jobs.shift();
      if (!job) return res.writeHead(204).end();
      return res.writeHead(200, { "x-job": String(job.id), "content-type": "image/png" }).end(job.png);
    }
    const parts = [];
    req.on("data", (d) => parts.push(d));
    req.on("end", () => {
      const [, kind, id] = /^\/(result|fail)\/(\d+)$/.exec(req.url) || [];
      const job = waiting.get(Number(id));
      waiting.delete(Number(id));
      const body = Buffer.concat(parts);
      if (job) kind === "result" ? job.resolve(body) : job.reject(new Error("WebP encoding failed: " + body));
      res.writeHead(200).end("ok");
    });
  });
  await new Promise((r) => srv.listen(0, "127.0.0.1", r));
  const url = `http://127.0.0.1:${srv.address().port}/`;
  const child = spawn(edge, ["--headless=new", "--disable-gpu", `--user-data-dir=${tmp}`, url], { stdio: "ignore" });
  let closed = false;
  async function close() {
    if (closed) return;
    closed = true;
    if (process.platform === "win32") spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore" });
    else child.kill();
    srv.close();
    await new Promise((r) => setTimeout(r, 500));
    fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
  const lost = (why) => {
    if (gone) return;
    gone = new EncoderGone(`Edge stopped: ${why}; WebP sheets need it running (set EDGE to another browser or use --format png)`);
    started();
    for (const job of waiting.values()) job.reject(gone);
    waiting.clear();
  };
  child.on("error", (e) => lost(e.message));
  child.on("exit", (code, signal) => lost(`exited with ${signal || `code ${code}`}`));
  const giveUp = setTimeout(() => lost("it did not load the encoder page in 30 seconds"), 30000);
  await ready;
  clearTimeout(giveUp);
  if (gone) {
    await close();
    throw gone;
  }
  return {
    encode(png) {
      if (gone) return Promise.reject(gone);
      return new Promise((resolve, reject) => {
        const id = next++;
        const timer = setTimeout(() => waiting.delete(id) && reject(new Error("WebP encoding timed out")), 120000);
        const settle = (fn) => (v) => (clearTimeout(timer), fn(v));
        waiting.set(id, { resolve: settle(resolve), reject: settle(reject) });
        jobs.push({ id, png });
      });
    },
    close,
  };
}
