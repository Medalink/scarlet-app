// Sessions: one card for each session of the chosen kind, newest first. A card opens the recap of its time range.

import { invoke, el, elText, state, sessionBand, wireTips, dayHeading, clockTime, dayTime } from "../lib.js";
import { renderRecaps } from "./recap.js";
import { sheetArt } from "./mapart.js";
import { linkPrompt } from "../link.js";

const PAGE = 40;

const MODES = [
  ["auto", "WoW runs"],
  ["day", "Days"],
  ["manual", "Manual"],
];

const button = (cls, text, onClick) => {
  const b = elText("button", cls, text);
  b.type = "button";
  b.onclick = onClick;
  return b;
};

function liveCard(c, onOpen) {
  const card = el("a", "sc-session");
  card.href = "#";
  card.onclick = (e) => {
    e.preventDefault();
    onOpen();
  };
  card.append(elText("p", "sc-session-d", `${dayHeading(c.from)} · ${clockTime(c.from)} to now`), elText("h3", "sc-session-t", "In progress"), elText("p", "sc-session-n", "Nothing recorded yet."));
  return card;
}

let drawn = 0;
let changes = Promise.resolve();

const change = (command, args) => {
  const run = changes.then(() => invoke(command, args));
  changes = run.catch(() => {});
  return run;
};

function controls(prefs, redraw) {
  const bar = el("div", "sc-modes");
  const seg = el("div", "sc-seg");
  for (const [mode, name] of MODES) {
    seg.append(
      button(mode === prefs.mode ? "on" : "", name, async () => {
        if (mode === prefs.mode) return;
        await change("set_session_mode", { mode });
        redraw();
      }),
    );
  }
  bar.append(seg);
  if (prefs.mode !== "manual") return bar;
  const open = prefs.marks.find((m) => m.to == null);
  if (open) {
    bar.append(
      button("sc-btn", "Stop session", async () => {
        await change("session_stop");
        redraw();
      }),
      elText("span", "sc-sub", `Started ${dayTime(open.from)}`),
    );
  } else {
    bar.append(
      button("sc-btn", "Start session", async () => {
        await change("session_start");
        redraw();
      }),
    );
  }
  return bar;
}

const spanKey = (from, to) => `${from}-${to}`;

async function extrasOf(page) {
  const spans = page.filter((c) => c.recap).map((c) => [c.from, c.to]);
  if (!spans.length) return new Map();
  const found = await invoke("session_extras", { ch: state.ch, spans }).catch(() => []);
  return new Map(found.map((x) => [spanKey(x.from, x.to), x]));
}

function mapArt() {
  const sheets = new Map();
  return (map) => {
    if (!sheets.has(map)) sheets.set(map, sheetArt(map).catch(() => null));
    return sheets.get(map);
  };
}

async function draw(body, hash) {
  const mine = ++drawn;
  const { prefs, cards } = await invoke("session_cards", { ch: state.ch });
  if (mine !== drawn || hash !== location.hash || !body.isConnected) return;
  const art = mapArt();
  const first = await extrasOf(cards.slice(0, PAGE));
  if (mine !== drawn || hash !== location.hash || !body.isConnected) return;
  body.innerHTML = "";
  body.append(controls(prefs, () => draw(body, hash)));
  if (!cards.length) {
    body.appendChild(el("div", "empty", prefs.mode === "manual" ? "Press Start session, play, then press Stop session." : "No sessions yet."));
    return;
  }
  const list = el("div", "sc-sessions");
  const more = elText("button", "sc-btn quiet small", "");
  more.type = "button";
  let count = 0;
  const add = (extras) => {
    for (const [i, c] of cards.slice(count, count + PAGE).entries()) {
      const onOpen = () => window.__nav(`sessions/${c.from}-${c.to}`);
      list.append(c.recap ? sessionBand(c, extras.get(spanKey(c.from, c.to)) ?? null, { hero: count + i === 0, who: !state.ch, art, around: true, onOpen }) : liveCard(c, onOpen));
    }
    count = Math.min(cards.length, count + PAGE);
    more.textContent = `Show more (${cards.length - count} left)`;
    if (count >= cards.length) more.remove();
  };
  more.onclick = async () => {
    more.disabled = true;
    const extras = await extrasOf(cards.slice(count, count + PAGE));
    if (mine !== drawn || !body.isConnected) return;
    more.disabled = false;
    add(extras);
  };
  add(first);
  body.append(list);
  if (count < cards.length) body.append(more);
}

export async function render(body, sub) {
  if (/^\d+-\d+(-days)?$/.test(sub ?? "")) return renderRun(body, sub);
  wireTips();
  await draw(body, location.hash);
}

const overlap = (c, from, to) => Math.min(c.to, to) - Math.max(c.from, from);

async function renderRun(body, sub) {
  const [from, to] = sub.split("-").map(Number);
  const span = sub.endsWith("-days");
  const { prefs, sessions: cards } = await invoke("session_list", { ch: state.ch });
  const exact = span ? null : cards.find((c) => c.from === from && (c.to === to || c.live));
  const current = exact ?? cards.filter((c) => overlap(c, from, to) > 0).sort((a, b) => overlap(b, from, to) - overlap(a, from, to))[0] ?? null;
  const run = exact ? await invoke("run_summary", { from: exact.from, to: exact.to, ch: state.ch, clip: true }) : await invoke("run_summary", { from, to, ch: state.ch, ...(span ? { span: true } : { wowRun: true }) });
  if (!run.recaps.length) {
    body.innerHTML = "";
    body.appendChild(el("div", "empty", exact?.live ? "Nothing recorded yet." : "Nothing was recorded while WoW ran."));
    return;
  }
  await renderRecaps(body, run, { cards: current ? cards : [], current, mode: prefs.mode, exact: Boolean(exact) });
  const row = await linkPrompt("recap");
  if (row && body.isConnected) body.append(row);
}
