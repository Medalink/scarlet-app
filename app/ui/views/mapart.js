// The art sources behind the survey look, shared by the Map view and the session page's route card.

import { invoke } from "../lib.js";
import { P, styleMap } from "./mapstyle.js";

const OPENMAP_STYLE = { ...P, ink: "off" };

async function fetchArt(cmd, map, extra) {
  const raw = await invoke(cmd, { map, ...extra });
  return raw.byteLength ? raw : null;
}

/**
 * The bytes of the art the survey look draws a map from, and where they came from, or null when no source has the
 * map. The shipped dark sheet comes first, then OpenMap (when it is the chosen art and installed) and the `maps`
 * folder in that order, or the `maps` folder and then OpenMap. With `around`, a shipped dark sheet also carries
 * `around`, the bytes of the sheet of the land around the map, or null when the map has none.
 */
export async function surveyArt(map, openmap, { around = false } = {}) {
  const dark = await fetchArt("map_image_dark", map);
  if (dark) return { raw: dark, source: "dark", around: around ? await fetchArt("map_image_dark", map, { around: true }) : null };
  for (const source of openmap ? ["openmap", "legacy"] : ["legacy", "openmap"]) {
    const raw = source === "openmap" ? await fetchArt("map_image_openmap", map, { land: true }) : await fetchArt("map_image", map);
    if (raw) return { raw, source };
  }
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
    sheet = styleMap(px.data, img.width, img.height, source === "openmap" ? OPENMAP_STYLE : P);
    console.debug(`map ${map} styled from ${source} in ${Math.round(performance.now() - t0)} ms`);
  } catch {
    sheet = darken(c, px, img);
  }
  return { sheet, asp };
}
