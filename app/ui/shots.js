// The player's own screenshots on the moments they were taken for: the `moments` list, thumbnails, and a
// lightbox that steps through a list of them.

import { invoke, el, elText } from "./lib.js";
import { dayTime } from "./dates.js";

export const MOMENT_NAMES = { lv: "Level up", de: "Death", bk: "Boss kill", ep: "Epic item", nc: "New collectible", dw: "Duel won", pk: "PvP kill", pn: "Pin" };

export const momentName = (m) => MOMENT_NAMES[m.moment] ?? "Screenshot";

const SHOT_NEAR_MS = 15000;

/** The character's shots and pins from `from` to `to` (ms), or [] when the command is not there. */
export const momentsOf = (character, from, to) =>
  invoke("moments", { character, fromMs: from, toMs: to }).catch(() => []);

/**
 * The screenshot each of `wants` (`{ code, ms }`) takes, or null: nearest pairs first, within 15 s, one shot to
 * one want and one want to one shot.
 */
export function claimShots(list, wants) {
  const pairs = [];
  wants.forEach((w, i) => {
    if (!w) return;
    list.forEach((m, j) => {
      const gap = Math.abs(m.ms - w.ms);
      if (m.file && m.moment === w.code && gap <= SHOT_NEAR_MS) pairs.push([gap, i, j]);
    });
  });
  pairs.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  const out = wants.map(() => null);
  const taken = new Set();
  for (const [, i, j] of pairs) {
    if (out[i] || taken.has(j)) continue;
    out[i] = list[j];
    taken.add(j);
  }
  return out;
}

const fetchUrl = (file, size) =>
  invoke("screenshot_image", { file, size })
    .then((raw) => (raw.byteLength ? URL.createObjectURL(new Blob([raw])) : null))
    .catch(() => null);

function cached(cache, file, size) {
  if (!cache.has(file)) {
    const got = fetchUrl(file, size);
    cache.set(file, got);
    got.then((url) => {
      if (!url && cache.get(file) === got) cache.delete(file);
    });
  }
  return cache.get(file);
}

const thumbs = new Map();

const starts = new WeakMap();
let sight = null;

function whenSeen(img, start) {
  sight ??= new IntersectionObserver(
    (seen) => {
      for (const { target, isIntersecting } of seen) {
        if (!isIntersecting) continue;
        sight.unobserve(target);
        starts.get(target)?.();
        starts.delete(target);
      }
    },
    { rootMargin: "240px" },
  );
  starts.set(img, start);
  sight.observe(img);
}

/**
 * An <img> that fills in when its thumbnail arrives; the box leaves with it when none does. With `lazy` the
 * thumbnail is asked for once the picture is near the screen, for a long strip that scrolls.
 */
export function thumbnail(file, alt, lazy = false) {
  const img = el("img", "shot-img");
  img.alt = alt;
  img.decoding = "async";
  const load = () =>
    cached(thumbs, file, "thumb").then((url) => {
      if (url) img.src = url;
      else {
        const card = img.closest(".shot");
        if (card?.dataset.kind === "pin") img.remove();
        else card?.remove();
      }
    });
  if (lazy) whenSeen(img, load);
  else load();
  return img;
}

let open = null;

/**
 * The lightbox on `list[at]` (moments with a file); Escape closes, the arrows and buttons step, a route
 * change closes. It keeps the full pictures of the one shown and its neighbours and frees the rest.
 */
export function lightbox(list, at) {
  open?.close();
  let i = at;
  const held = new Map();
  const keep = (files) => {
    for (const [file, got] of held) {
      if (files.includes(file)) continue;
      held.delete(file);
      got.then((url) => url && URL.revokeObjectURL(url));
    }
  };
  const back = el("dialog", "shot-box");
  back.setAttribute("aria-label", "Screenshot");
  const img = el("img", "shot-full");
  const gone = elText("div", "shot-gone", "Not available");
  gone.hidden = true;
  const cap = el("div", "shot-cap");
  const btn = (cls, text, label, on) => {
    const b = elText("button", `shot-btn ${cls}`, text);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.onclick = (e) => {
      e.stopPropagation();
      on();
    };
    return b;
  };
  let token = 0;
  const show = async () => {
    const m = list[i];
    const mine = ++token;
    img.removeAttribute("src");
    img.hidden = true;
    gone.hidden = true;
    cap.replaceChildren(elText("b", "", momentName(m)), dayTime(m.ms), ...(m.note ? [elText("span", "", m.note)] : []));
    prev.hidden = i === 0;
    next.hidden = i === list.length - 1;
    const near = [list[i - 1], m, list[i + 1]].filter(Boolean).map((n) => n.file);
    keep(near);
    const url = await cached(held, m.file, "full");
    if (mine !== token) return;
    if (url) {
      img.src = url;
      img.hidden = false;
    } else gone.hidden = false;
    for (const file of near) if (file !== m.file) cached(held, file, "full");
  };
  const step = (d) => {
    const to = i + d;
    if (to < 0 || to >= list.length) return;
    i = to;
    show();
  };
  const key = (e) => {
    if (e.key === "Escape") close();
    else if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
    else if (e.key === "ArrowLeft") step(-1);
    else if (e.key === "ArrowRight") step(1);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  const from = document.activeElement;
  let closed = false;
  const close = () => {
    if (closed) return;
    closed = true;
    token++;
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("hashchange", close);
    img.removeAttribute("src");
    keep([]);
    back.close();
    back.remove();
    open = null;
    from?.focus?.();
  };
  const prev = btn("prev", "‹", "Previous screenshot", () => step(-1));
  const next = btn("next", "›", "Next screenshot", () => step(1));
  const x = btn("x", "×", "Close", close);
  img.onclick = (e) => e.stopPropagation();
  back.onclick = close;
  back.addEventListener("cancel", (e) => {
    e.preventDefault();
    close();
  });
  back.append(img, gone, cap, prev, next, x);
  document.body.append(back);
  back.showModal();
  document.addEventListener("keydown", key, true);
  window.addEventListener("hashchange", close);
  open = { close };
  x.focus();
  show();
}

/** A button-like card of one moment: the thumbnail when it has a file, its time, name and note. */
export function momentCard(m, onOpen, lazy = false) {
  const opens = Boolean(m.file && onOpen);
  const card = el(opens ? "button" : "div", `shot${m.file ? "" : " pin-only"}`);
  if (opens) card.type = "button";
  card.dataset.moment = m.moment;
  card.dataset.kind = m.kind;
  if (m.file) {
    card.dataset.file = m.file;
    card.append(thumbnail(m.file, `${momentName(m)} at ${dayTime(m.ms)}`, lazy));
  }
  const text = el("span", "shot-text");
  text.append(elText("b", "", momentName(m)), elText("i", "", dayTime(m.ms)));
  if (m.note) text.append(elText("span", "shot-note", m.note));
  card.append(text);
  if (opens) card.onclick = onOpen;
  return card;
}
