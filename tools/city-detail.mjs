// node tools/city-detail.mjs [--site <origin>] [--out <folder>] [--update-pins]
//
// Makes <out>/<uiMapID>.detail (default out: app/detail) for the four outdoor cities the installer carries
// (1453, 1454, 1456, 1457), the map detail files the live Map view draws from. app/detail-pins.json names, per
// city, the website's file, its length and its SHA-256. A file already in <out> whose length and SHA-256 match
// its pin is kept; any other is replaced by the file downloaded from <site>/map-tiles/detail/<file> (default
// site https://scarletweb.io), written under a .part name and renamed once its length and SHA-256 match.
// Any other .detail file in <out> is removed, so the installer carries only the pins; nothing else there is touched.
//
// --update-pins takes the pins from <site>/map-tiles/detail/manifest.json instead and rewrites app/detail-pins.json
// once every city's file has downloaded and matched: run it after the website publishes new city files, then
// commit the pins.
//
// Exit 0 when every city has its file. Exit 1, with one line per city naming what differed, when a request
// fails, a pin is missing or a download is not the pinned file; no wrong file is left behind. Exit 2 for usage.
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

const CITIES = [1453, 1454, 1456, 1457];
const ROOT = path.resolve(import.meta.dirname, "..");
const PINS = path.join(ROOT, "app", "detail-pins.json");
const CAP = 64 * 1024 * 1024;
const HEX = /^[0-9a-f]{64}$/;

const sha256 = (bytes) => crypto.createHash("sha256").update(bytes).digest("hex");

function usage(message) {
  console.error(`${message}\nusage: node tools/city-detail.mjs [--site <origin>] [--out <folder>] [--update-pins]`);
  process.exit(2);
}

let given;
try {
  given = parseArgs({ args: process.argv.slice(2), options: { site: { type: "string" }, out: { type: "string" }, "update-pins": { type: "boolean" } }, strict: true }).values;
} catch (error) {
  usage(error.message);
}
const site = (given.site ?? "https://scarletweb.io").replace(/\/+$/, "");
if (!/^https?:\/\/[^/\s]+$/.test(site)) usage(`--site must be an origin like https://scarletweb.io, not ${site}`);
const out = path.resolve(given.out ?? path.join(ROOT, "app", "detail"));

async function get(url, limit) {
  const res = await fetch(url, { signal: AbortSignal.timeout(120_000) }).catch((error) => {
    throw new Error(`${url} could not be read: ${error.cause?.code ?? error.message}`);
  });
  if (!res.ok) throw new Error(`${url} answered ${res.status}`);
  const chunks = [];
  let total = 0;
  for await (const chunk of res.body) {
    total += chunk.length;
    if (total > limit) throw new Error(`${url} sent more than the ${limit} bytes expected`);
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function readPins() {
  const failures = [];
  let json = {};
  try {
    json = JSON.parse(fs.readFileSync(PINS, "utf8"));
  } catch (error) {
    failures.push(`app/detail-pins.json is not readable: ${error.message}`);
  }
  const pins = new Map();
  for (const id of CITIES) {
    const pin = json.maps?.[id];
    if (!pin) {
      failures.push(`map ${id}: no pin in app/detail-pins.json`);
    } else if (!Number.isInteger(pin.bytes) || pin.bytes < 1 || pin.bytes > CAP || !HEX.test(pin.sha256 ?? "") || pin.file !== `${id}.${pin.sha256.slice(0, 16)}.bin`) {
      failures.push(`map ${id}: its pin in app/detail-pins.json is not { file: "${id}.<first 16 hex of sha256>.bin", bytes, sha256 }`);
    } else {
      pins.set(id, pin);
    }
  }
  return { pins, failures };
}

async function sitePins() {
  const manifest = JSON.parse((await get(`${site}/map-tiles/detail/manifest.json`, 1024 * 1024)).toString("utf8"));
  if (manifest.format !== 1) throw new Error(`the manifest is format ${manifest.format}, not 1`);
  const pins = new Map();
  for (const id of CITIES) {
    const e = manifest.maps?.[id];
    if (!e) throw new Error(`map ${id}: the website's manifest does not list it`);
    if (!Number.isInteger(e.bytes) || e.bytes < 1 || e.bytes > CAP || !HEX.test(e.sha256 ?? "") || e.file !== `${id}.${e.sha256.slice(0, 16)}.bin`) {
      throw new Error(`map ${id}: the website's manifest entry is malformed: ${JSON.stringify(e)}`);
    }
    pins.set(id, { file: e.file, bytes: e.bytes, sha256: e.sha256 });
  }
  return pins;
}

function matches(file, pin) {
  try {
    const bytes = fs.readFileSync(file);
    return bytes.length === pin.bytes && sha256(bytes) === pin.sha256;
  } catch {
    return false;
  }
}

async function fetchCity(id, pin) {
  const target = path.join(out, `${id}.detail`);
  if (matches(target, pin)) return `map ${id}: kept ${pin.bytes} bytes`;
  fs.rmSync(target, { force: true });
  const bytes = await get(`${site}/map-tiles/detail/${pin.file}`, pin.bytes);
  if (bytes.length !== pin.bytes) throw new Error(`the download is ${bytes.length} bytes, its pin says ${pin.bytes}`);
  const got = sha256(bytes);
  if (got !== pin.sha256) throw new Error(`the download's SHA-256 is ${got}, its pin says ${pin.sha256}`);
  const part = `${target}.part`;
  try {
    fs.writeFileSync(part, bytes);
    fs.renameSync(part, target);
  } finally {
    fs.rmSync(part, { force: true });
  }
  return `map ${id}: downloaded ${bytes.length} bytes`;
}

async function main() {
  let pins;
  if (given["update-pins"]) {
    try {
      pins = await sitePins();
    } catch (error) {
      return [`--update-pins: ${error.message}`];
    }
  } else {
    const read = readPins();
    if (read.failures.length) return read.failures;
    pins = read.pins;
  }
  const failures = [];
  fs.mkdirSync(out, { recursive: true });
  const wanted = new Set([...pins.keys()].map((id) => `${id}.detail`));
  for (const entry of fs.readdirSync(out, { withFileTypes: true })) {
    if (entry.isFile() && /\.detail(\.part)?$/.test(entry.name) && !wanted.has(entry.name)) fs.rmSync(path.join(out, entry.name), { force: true });
  }
  for (const [id, pin] of pins) {
    try {
      console.log(await fetchCity(id, pin));
    } catch (error) {
      failures.push(`map ${id}: ${error.message}`);
    }
  }
  if (given["update-pins"] && !failures.length) {
    fs.writeFileSync(PINS, `${JSON.stringify({ format: 1, maps: Object.fromEntries(pins) }, null, 2)}\n`);
    console.log(`rewrote app/detail-pins.json from ${site}/map-tiles/detail/manifest.json`);
  }
  return failures;
}

const failures = await main();
for (const line of failures) console.error(line);
process.exit(failures.length ? 1 : 0);
