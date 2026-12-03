// The art sources behind the survey look, shared by the Map view, the session page's route card and the share card.

import { invoke } from "../lib.js";
import { P, styleMap } from "./mapstyle.js";

async function fetchArt(cmd, map, extra) {
  const raw = await invoke(cmd, { map, ...extra });
  return raw.byteLength ? raw : null;
}

/**
 * The bytes of the art the survey look draws a map from, and where they came from, or null when no source has the
 * map. The shipped dark sheet comes first, then the `maps` folder. With `around`, a shipped dark sheet also carries
 * `around`, the bytes of the sheet of the land around the map, or null when the map has none.
 */
export async function surveyArt(map, { around = false } = {}) {
  const dark = await fetchArt("map_image_dark", map);
  if (dark) return { raw: dark, source: "dark", around: around ? await fetchArt("map_image_dark", map, { around: true }) : null };
  const raw = await fetchArt("map_image", map);
  if (raw) return { raw, source: "legacy" };
  return null;
}

function darken(c, px, img) {
  const d = px.data;
  for (let i = 0; i < d.length; i += 4) {
    const l = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
    for (let k = 0; k < 3; k++) d[i + k] = (l + (d[i + k] - l) * 0.8) * 0.9;
  }
  c.putImageData(px, 0, 0);
  return img;
}

const dataAddress = (blob) =>
  new Promise((done) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => done(null);
    reader.readAsDataURL(blob);
  });

const pixelWidth = (blob) =>
  createImageBitmap(blob)
    .then((bmp) => {
      const width = bmp.width;
      bmp.close();
      return width;
    })
    .catch(() => null);

const SHEETS_KEPT = 4;
const sheets = new Map();

/**
 * What a route card draws a map from: `{ href, around, dark, width }`, the address of the map's sheet, the address of
 * the sheet of the land around it (null when the map has none), whether the sheet is the shipped dark one and the
 * sheet's width in pixels (null when unknown); or null when no source has the map.
 */
export async function sheetArt(map) {
  const found = await surveyArt(map, { around: true });
  if (!found) return null;
  if (found.source === "dark") {
    const blob = new Blob([found.raw], { type: "image/webp" });
    const [href, around, width] = await Promise.all([
      dataAddress(blob),
      found.around ? dataAddress(new Blob([found.around], { type: "image/webp" })) : null,
      pixelWidth(blob),
    ]);
    return href ? { href, around, dark: true, width } : null;
  }
  const { sheet } = await restyle(found.raw, found.source, map);
  const blob = await new Promise((done) => sheet.toBlob(done, "image/webp", 0.9));
  const href = blob ? await dataAddress(blob) : null;
  return href ? { href, around: null, dark: false, width: sheet.width } : null;
}

/** `sheetArt` of `map`, kept for the last few maps asked for; null when no source has the map. */
export const routeArt = (map) => {
  if (!sheets.has(map)) {
    sheets.set(map, sheetArt(map).catch(() => null));
    while (sheets.size > SHEETS_KEPT) sheets.delete(sheets.keys().next().value);
  }
  return sheets.get(map);
};

/** A dark sheet as a canvas, drawn from the art of a source other than the shipped sheets, and the art's height over its width. */
export async function restyle(raw, source, map) {
  const bmp = await createImageBitmap(new Blob([raw]));
  const img = document.createElement("canvas");
  img.width = bmp.width;
  img.height = bmp.height;
  const c = img.getContext("2d", { willReadFrequently: true });
  c.drawImage(bmp, 0, 0);
  const asp = bmp.height / bmp.width;
  bmp.close();
  const px = c.getImageData(0, 0, img.width, img.height);
  let sheet;
  try {
    const t0 = performance.now();
    sheet = styleMap(px.data, img.width, img.height, P);
    console.debug(`map ${map} styled from ${source} in ${Math.round(performance.now() - t0)} ms`);
  } catch {
    sheet = darken(c, px, img);
  }
  return { sheet, asp };
}
