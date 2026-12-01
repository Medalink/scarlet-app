// The session recap of recap-app.html, drawn from `run_summary(...).recaps`: head, route and tiles, strip, feats and
// comparison, time and experience, counts, moments, quests and loot.

import { invoke, el, elText, state, num, dur, money, moneyHtml, displayName, distanceHtml, distanceText, tile, tiles, stack, bars, compare, strip, routeCard, wireTips, clockTime, dayHeading, dayTime } from "../lib.js";
import { levelsOf, paceName, paceTiles } from "./paces.js";
import { BY_KEY } from "../feats-catalog.js";
import { GLYPHS, TIER_NAMES, svg } from "../glyphs.js";
import { crest, tierChip, countText, amount } from "../featcard.js";
import { webState } from "../link.js";
import { surveyArt, restyle } from "./mapart.js";
import { counted, play } from "../motion.js";
import { momentsOf, claimShots, momentCard, thumbnail, momentName, lightbox } from "../shots.js";
import { shareButton } from "../sharecard.js";
import { recapSpec, deathSpec } from "../sharespecs.js";

const YARDS_PER_MILE = 1760;
const clockOf = (sec) => clockTime(sec * 1000);
const dayOf = (sec) => dayHeading(sec * 1000);

const panel = (...kids) => {
  const p = el("section", "sc-panel");
  p.append(...kids.filter(Boolean));
  return p;
};
const heading = (text) => elText("h2", "sc-h", text);
const label = (text) => elText("p", "sc-label", text);

function legend(items) {
  const key = el("div", "sc-key");
  for (const [text, color] of items) {
    const s = el("span");
    s.style.setProperty("--c", color);
    s.append(text);
    key.append(s);
  }
  return key;
}

const RUN_GAP_SECS = 300;

function runsIn(sessions, character) {
  const mine = sessions.filter((x) => x.char_name === character).sort((a, b) => a.start - b.start);
  let runs = 0;
  let end = -Infinity;
  for (const x of mine) {
    if (x.start > end + RUN_GAP_SECS * 1000) runs += 1;
    end = Math.max(end, x.end);
  }
  return runs;
}

function subline(recap, run, nav) {
  const line = el("p", "recap-sub");
  line.append(elText("b", "", displayName(recap.character)));
  const played = counted(elText("span", "", dur(recap.played)), recap.played, dur);
  if (nav.exact && nav.mode === "day") {
    const n = runsIn(run.sessions, recap.character);
    line.append(` · ${n} ${n === 1 ? "session" : "sessions"} · `, played, " played");
  } else {
    line.append(` · ${dayOf(recap.start)} · ${clockOf(recap.start)} to ${nav.exact && nav.current?.live ? "now" : clockOf(recap.end)} · `, played, " played");
  }
  return line;
}

function pickerLabel(c, mode) {
  const names = c.chars.map(displayName).join(", ");
  const when = mode === "day" ? dayOf(c.from / 1000) : dayTime(c.from);
  return [when, c.live ? "in progress" : dur(c.played), names].join(" · ");
}

function picker(nav, from) {
  const select = el("select");
  select.setAttribute("aria-label", "Session");
  for (const c of nav.cards) select.append(new Option(pickerLabel(c, nav.mode), String(c.from)));
  select.value = String(nav.current.from);
  select.onchange = () => {
    const c = nav.cards.find((x) => String(x.from) === select.value);
    if (c) window.__nav(`sessions/${c.from}-${c.to}`);
  };
  return select;
}

function head(recap, paces, run, nav, onAll, onWeb, shots) {
  const box = el("div", "recap-head recap-top");
  const text = el("div");
  text.append(elText("h1", "sc-title", nav.exact && nav.mode === "day" ? dayOf(recap.start) : recap.title.text), subline(recap, run, nav));
  const records = paces.filter((p) => p.newBest && p.isBest);
  if (records.length) {
    const marks = el("p", "recap-new");
    for (const p of records) marks.append(elText("span", "best new", `New best: ${paceName(p.key).toLowerCase()} an hour${levelsOf(p.band)}`));
    text.append(marks);
  }
  const actions = el("div", "recap-actions");
  const from = nav.current?.from ?? run.from;
  const older = nav.cards.find((c) => c.from < from);
  const newer = [...nav.cards].reverse().find((c) => c.from > from);
  const go = (c, text, label) => {
    const b = elText("button", "sc-btn quiet small", text);
    b.type = "button";
    b.setAttribute("aria-label", label);
    b.onclick = () => window.__nav(`sessions/${c.from}-${c.to}`);
    return b;
  };
  if (older) actions.append(go(older, `← ${dayTime(older.from)}`, "Older session"));
  if (nav.cards.length) actions.append(picker(nav, from));
  if (newer) actions.append(go(newer, `${dayTime(newer.from)} →`, "Newer session"));
  const log = elText("button", "sc-btn quiet small", "Log");
  log.type = "button";
  log.onclick = () => {
    window.__tlSession = { index: null, from: recap.start * 1000 - 1000, to: recap.end * 1000 + 1000 };
    window.__nav("log");
  };
  actions.append(log, shareButton(() => recapSpec(recap, shots)));
  const all =elText("button", "sc-btn quiet small", "All sessions");
  all.type = "button";
  all.onclick = onAll;
  actions.append(all);
  if (onWeb) {
    const web = elText("button", "sc-btn quiet small", "Open on the website ");
    web.type = "button";
    web.append(svg("svg", { viewBox: "0 0 24 24", width: 14, height: 14, fill: "none", stroke: "currentColor", "stroke-width": 1.9, "stroke-linecap": "round", "stroke-linejoin": "round" }));
    web.lastChild.innerHTML = GLYPHS.arrow;
    web.dataset.href = onWeb;
    web.onclick = () => invoke("open_session_on_web", { character: recap.character, start: recap.start, end: recap.end }).catch(() => {});
    actions.append(web);
  }
  box.append(text, actions);
  return box;
}

const dataAddress = (blob) =>
  new Promise((done) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result);
    reader.onerror = () => done(null);
    reader.readAsDataURL(blob);
  });

const SHEETS_KEPT = 4;
const sheets = new Map();

/**
 * What a route card draws a map from: `{ href, around, dark }`, the address of the map's sheet, the address of the sheet
 * of the land around it (null when the map has none) and whether the sheet is the shipped dark one; or null when no
 * source has the map.
 */
export async function sheetArt(map) {
  const status = await invoke("map_art_status").catch(() => ({ art: "dark", installed: false }));
  const found = await surveyArt(map, status.art === "openmap" && status.installed, { around: true });
  if (!found) return null;
  if (found.source === "dark") {
    const [href, around] = await Promise.all([
      dataAddress(new Blob([found.raw], { type: "image/webp" })),
      found.around ? dataAddress(new Blob([found.around], { type: "image/webp" })) : null,
    ]);
    return href ? { href, around, dark: true } : null;
  }
  const { sheet } = await restyle(found.raw, found.source, map);
  const blob = await new Promise((done) => sheet.toBlob(done, "image/webp", 0.9));
  const href = blob ? await dataAddress(blob) : null;
  return href ? { href, around: null, dark: false } : null;
}

const routeArt = (map) => {
  if (!sheets.has(map)) {
    sheets.set(map, sheetArt(map).catch(() => null));
    while (sheets.size > SHEETS_KEPT) sheets.delete(sheets.keys().next().value);
  }
  return sheets.get(map);
};

function routePanel(recap) {
  if (!recap.route) return null;
  const box = el("div", "sc-panel recap-route");
  box.style.height = "356px";
  const span = Math.max(1, recap.end - recap.start);
  const levels = recap.levels.map((l) => ({ frac: Math.min(1, l.at / span) }));
  box.append(routeCard(recap.route, { levels, reveal: true, art: routeArt, around: true }));
  const flown = recap.route.sheet.air?.includes(true);
  box.append(legend([["Walked, newest brightest", "var(--s-1)"], ...(flown ? [["Teleported", "var(--m-flight)"]] : [])]));
  return box;
}

const soldLater = (recap) => (recap.sold_later?.auction ?? 0) + (recap.sold_later?.vendor ?? 0);

function goldNote(recap) {
  const c = recap.counters;
  const later = soldLater(recap);
  return `Earned ${money(c.earned ?? 0)} · spent ${money(c.spent ?? 0)}${later ? ` · sold later ${money(later)}` : ""}`;
}

const totalXp = (recap) => Object.values(recap.xp).reduce((a, v) => a + v, 0);

function tileGrid(recap, paces) {
  const c = recap.counters;
  const xp = totalXp(recap);
  const list = [];
  const paced = (key) => paces.some((p) => p.key === key);
  if (xp && !paced("xp_h")) list.push(tile("Experience", num(xp), "", { size: "xl", count: [xp, num] }));
  if (c.kills && !paced("kills_h")) list.push(tile("Kills", num(c.kills), "", { size: "xl", count: [c.kills, num] }));
  const net = (c.earned ?? 0) - (c.spent ?? 0);
  if ((c.earned || c.spent || soldLater(recap)) && !paced("gold_h")) {
    list.push(tile("Gold", moneyHtml(net, true), goldNote(recap), { size: "xl", count: [Math.abs(net), (v) => moneyHtml(Math.sign(net) * v, true)] }));
  }
  const distance = distanceTile(recap);
  if (distance && recap.route) list.push(distance);
  if (list.length % 2) list[list.length - 1].style.gridColumn = "span 2";
  return list.length ? tiles(list, 2) : null;
}

function distanceTile(recap) {
  const c = recap.counters;
  const yards = (c.foot ?? 0) + (c.walk ?? 0) + (c.mount ?? 0) + (c.swim ?? 0) + (c.fly ?? 0);
  if (!yards) return null;
  const modes = [["Swimming", c.swim ?? 0, "--m-swim", "swum"], ["On foot", (c.foot ?? 0) + (c.walk ?? 0), "--m-foot", "on foot"], ["Mounted", (c.mount ?? 0) + (c.fly ?? 0), "--m-mount", "mounted"]].filter((m) => m[1] > 0);
  const noteOrder = ["on foot", "mounted", "swum"];
  const note = modes.map(([, yd, , word]) => [word, yd]).sort((a, b) => noteOrder.indexOf(a[0]) - noteOrder.indexOf(b[0])).map(([word, yd]) => `${distanceText(yd)} ${word}`).join(" · ");
  return tile("Distance", distanceHtml(yards), note, { size: "xl", count: [yards, distanceHtml], extra: stack(modes.map(([n, v, k]) => [n, v, k, distanceText(v)]), { key: false, h: 8 }) });
}

function stripPanel(recap) {
  const mins = Math.round(recap.buckets.secs / 60);
  const top = el("div", "recap-head");
  top.append(
    heading(`Experience every ${mins === 1 ? "minute" : `${mins} minutes`}`),
    legend([["XP", "var(--s-1)"], ["In combat", "var(--deep)"], ["Level reached", "var(--fg)"], ["Feat earned", "var(--tier-3)"]]),
  );
  top.lastChild.style.marginLeft = "auto";
  return panel(top, strip(recap));
}

function featRow(cat, f, { earned }) {
  const row = el("div", "lead-feat");
  const from = f.tier ? cat.thresholds[f.tier - 1] : 0;
  row.append(crest(cat.glyph, f.tier, { size: 56, progress: earned ? 0 : (f.value - from) / (f.next - from), scope: cat.crest, label: earned ? `${cat.name}, ${TIER_NAMES[f.tier]}` : cat.name }));
  const text = el("div");
  const name = el("p", "sc-feat-n");
  name.append(cat.name);
  if (f.tier) name.append(tierChip(f.tier, TIER_NAMES[f.tier]));
  const line = earned ? countText(cat, f.value) : `${countText(cat, f.value)} · ${amount(cat, f.left)} to ${TIER_NAMES[f.tier + 1]}`;
  text.append(name, elText("p", "sc-feat-d", line));
  return [row, text];
}

function featsPanel(recap) {
  const { earned, near } = recap.feats;
  const known = (list) => list.filter((f) => BY_KEY.get(f.key));
  const won = known(earned);
  const closest = known(near);
  if (!won.length && !closest.length) return null;
  const title = won.length ? "Feats this session" : "Closest feats";
  const box = panel(heading(title));
  const grid = (list, isEarned) => {
    const ul = el("div", "near-feats");
    for (const f of list) {
      const [row, text] = featRow(BY_KEY.get(f.key), f, { earned: isEarned });
      if (isEarned) text.append(elText("p", "sc-feat-to", `Earned at ${clockOf(recap.start + f.at)}${f.from ? `, up from ${TIER_NAMES[f.from]}` : ""}`));
      row.append(text);
      ul.append(row);
    }
    return ul;
  };
  if (won.length) box.append(grid(won, true));
  if (won.length && closest.length) box.append(label("Closest when the session ended"));
  if (closest.length) box.append(grid(closest, false));
  return box;
}

const METRICS = [
  ["quests_h", "Quests an hour", (v) => v.toFixed(1)],
  ["miles_h", "Miles an hour", (v) => v.toFixed(1)],
  ["deaths", "Deaths", (v) => num(v)],
  ["played", "Played", (v) => dur(v)],
];

function comparePanel(recap) {
  if (!recap.own) return null;
  const grid = el("div", "compare-grid");
  for (const [key, name, show] of METRICS) {
    const s = recap.own.metrics[key];
    if (!s || Object.values(s).every((v) => !v)) continue;
    const round = (v) => Math.round(v * 10) / 10;
    const spread = Object.fromEntries(Object.entries(s).map(([k, v]) => [k, round(v)]));
    grid.append(elText("span", "sc-sub", name), compare(spread, { name, text: show(s.you) }), elText("b", "", show(s.you)));
  }
  if (!grid.children.length) return null;
  const top = el("div", "recap-head");
  top.append(heading(`Against the last ${recap.own.n} sessions`), legend([["This session", "var(--s-1)"], ["Middle half", "var(--muted)"]]));
  top.lastChild.style.marginLeft = "auto";
  return panel(top, grid);
}

function timeEntries(recap) {
  const c = recap.counters;
  const moving = [
    ["Swimming", c.swimTime ?? 0, "--m-swim"],
    ["On foot", (c.footTime ?? 0) + (c.walkTime ?? 0), "--m-foot"],
    ["Mounted", c.mountTime ?? 0, "--m-mount"],
    ["Flight paths", (c.taxiTime ?? 0) + (c.flyTime ?? 0), "--m-flight"],
  ];
  const used = moving.reduce((a, m) => a + m[1], 0);
  moving.push(["Standing still", Math.max(0, recap.played - used), "--m-still"]);
  return moving.filter((m) => m[1] > 0).map(([n, v, k]) => [n, v, k, dur(v)]);
}

function timePanel(recap) {
  const c = recap.counters;
  const box = panel(heading("Where the time went"));
  const moving = timeEntries(recap);
  if (moving.length) box.append(label("Moving and standing"), stack(moving));
  const two = (name, value, other) => {
    const rest = Math.max(0, recap.played - value);
    return [[name, value, "--s-1", dur(value)], [other, rest, "--m-still", dur(rest)]].filter((r) => r[1] > 0);
  };
  if (c.combat) box.append(label("In combat"), stack(two("In combat", c.combat, "Out of combat")));
  if (c.restedTime) box.append(label("Rested"), stack(two("Rested", c.restedTime, "Not rested")));
  if (c.groupTime) box.append(label("In a group"), stack(two("In a group", c.groupTime, "Solo")));
  return moving.length ? box : null;
}

function levelRows(recap) {
  if (!recap.levels.length) return [];
  const rows = [];
  let level = recap.level[0];
  let from = 0;
  for (const l of recap.levels) {
    rows.push([`Level ${level}`, l.at - from, dur(l.at - from)]);
    level = l.level;
    from = l.at;
  }
  const left = Math.max(0, recap.end - recap.start - from);
  rows.push([`Level ${level}`, left, `${dur(left)} so far`]);
  return rows;
}

function experiencePanel(recap) {
  const x = recap.xp;
  const rows = [["Kills", x.kills, "--s-kill"], ["Exploring", x.explore, "--s-explore"], ["Quests", x.quests, "--s-quest"], ["Dungeons", x.dungeons, "--s-dungeon"], ["Other", x.other, "--s-other"]].filter((r) => r[1] > 0);
  if (!rows.length) return null;
  const box = panel(heading("Experience by source"), stack(rows));
  const levels = levelRows(recap);
  if (levels.length) box.append(label("Time on each level"), bars(levels));
  return box;
}

function killedPanel(recap) {
  const k = recap.top?.killed ?? [];
  return k.length ? panel(heading("Killed most"), bars(k.map((r) => [r.name, r.n]))) : null;
}

function counts(recap) {
  const c = recap.counters;
  const lead = recap.route ? null : distanceTile(recap);
  const combatMin = (c.combat ?? 0) / 60;
  const walked = (c.foot ?? 0) + (c.walk ?? 0) + (c.mount ?? 0) + (c.swim ?? 0);
  const steps = Math.round((c.foot ?? 0) / 2.5 + (c.walk ?? 0) / 1.4);
  const list = [
    ["Jumps", c.jumps, walked >= YARDS_PER_MILE / 10 ? `${num(c.jumps / (walked / YARDS_PER_MILE))} a mile` : ""],
    ["Casts", c.casts, combatMin >= 1 ? `${num(c.casts / combatMin)} a minute in combat` : ""],
    ["Damage done", c.damage, combatMin >= 1 ? `${num(c.damage / combatMin)} a minute in combat` : ""],
    ["Damage taken", c.damageTaken, c.damage ? `${Math.round((c.damageTaken / c.damage) * 100)}% of the damage done` : ""],
    ["Healing done", c.healing, ""],
    ["Steps", steps, ""],
    ["Quests turned in", c.quests, c.abandoned ? `${num(c.abandoned)} abandoned` : ""],
    ["Items looted", c.loot, ""],
    ["Places discovered", c.discoveries, ""],
    ["NPCs talked to", c.npcTalks, ""],
    ["Time AFK", c.afkTime, ""],
  ].filter((r) => r[1]);
  if (!list.length && !lead) return null;
  const cells = list.map(([name, v, note]) => tile(name, name === "Time AFK" ? dur(v) : num(v), note, { size: "md", count: [v, name === "Time AFK" ? dur : num] }));
  if (lead) cells.unshift(lead);
  return tiles(cells, cells.length <= 6 ? cells.length : Math.min(6, Math.ceil(cells.length / 2)));
}

function momentIcon(m) {
  const host = el("span");
  if (m.kind === "feat") {
    const cat = BY_KEY.get(m.feat);
    host.append(crest(cat?.glyph ?? "kills", m.tier ?? 1, { size: 18, scope: cat?.crest }));
    return host;
  }
  const root = svg("svg", { viewBox: "0 0 24 24", width: 16, height: 16, fill: "none", stroke: "#f0f1f3", "stroke-width": 1.9, "stroke-linecap": "round", "stroke-linejoin": "round" });
  root.innerHTML = GLYPHS[{ death: "deaths", level: "level", boss: "dungeons", discovery: "zones" }[m.kind]] ?? "";
  host.append(root);
  return host;
}

function featMomentText(m) {
  const cat = BY_KEY.get(m.feat);
  if (!cat || !m.tier || !cat.thresholds[m.tier - 1]) return m.text;
  return `${cat.name}, ${TIER_NAMES[m.tier]}: ${countText(cat, cat.thresholds[m.tier - 1])}`;
}

function momentRows(recap) {
  const rows = recap.moments.map((m) => ({ at: m.at, kind: m.kind, text: m.kind === "feat" ? featMomentText(m) : m.text, feat: m.feat, tier: m.tier }));
  let level = recap.level[0];
  let from = null;
  for (const l of recap.levels) {
    const after = from === null ? "" : ` after ${dur(l.at - from)} on level ${level}`;
    rows.push({ at: l.at, kind: "level", text: `Level ${l.level}${after}` });
    level = l.level;
    from = l.at;
  }
  return rows.sort((a, b) => a.at - b.at);
}

const SHOT_OF = { level: "lv", boss: "bk" };

function momentsPanel(recap, shots) {
  const rows = momentRows(recap);
  if (!rows.length) return null;
  const box = panel(heading("Levels, deaths and feats"));
  const seen = shots.filter((s) => s.file);
  const taken = claimShots(seen, rows.map((m) => (SHOT_OF[m.kind] ? { code: SHOT_OF[m.kind], ms: (recap.start + m.at) * 1000 } : null)));
  let deaths = 0;
  for (const [i, m] of rows.entries()) {
    const row = el("div", "moment");
    row.append(elText("span", "sc-mono", clockOf(recap.start + m.at)), momentIcon(m), elText("span", "", m.text));
    if (m.kind === "death") {
      const nth = ++deaths;
      row.classList.add("has-share");
      row.append(shareButton(() => deathSpec(recap, m, nth)));
    }
    const hit = taken[i];
    if (hit) {
      const open = el("button", "shot shot-row");
      open.type = "button";
      open.dataset.file = hit.file;
      open.setAttribute("aria-label", `${momentName(hit)} screenshot`);
      open.append(thumbnail(hit.file, `${momentName(hit)}`));
      open.onclick = () => lightbox(seen, seen.indexOf(hit));
      row.classList.add("has-shot");
      row.append(open);
    }
    box.append(row);
  }
  return box;
}

function shotsPanel(shots) {
  const list = shots.filter((s) => s.file || s.kind === "pin");
  const seen = list.filter((s) => s.file);
  if (!seen.length) return null;
  const strip = el("div", "shot-strip");
  for (const m of list) strip.append(momentCard(m, () => lightbox(seen, seen.indexOf(m)), true));
  const box = panel(heading("Moments"), strip);
  box.classList.add("recap-shots");
  return box;
}

function lootPanel(recap) {
  const top = recap.top;
  if (!top) return null;
  const box = panel(heading("Quests and loot"));
  if (top.quests_by_zone.length) box.append(label("Quests turned in, by zone"), bars(top.quests_by_zone.map((z) => [z.zone, z.n])));
  if (top.looted.length) box.append(label("Looted most"), bars(top.looted.map((i) => [i.name, i.n])));
  return top.quests_by_zone.length || top.looted.length ? box : null;
}

function row(kind, ...panels) {
  const kept = panels.filter(Boolean);
  if (!kept.length) return null;
  const grid = el("div", `recap-grid ${kind}`);
  grid.style.gridTemplateColumns = `repeat(${kept.length}, minmax(0, 1fr))`;
  grid.append(...kept);
  return grid;
}

async function onTheWebsite(recap) {
  if ((await webState()).state !== "linked") return null;
  return invoke("session_on_web", { character: recap.character, start: recap.start, end: recap.end }).catch(() => null);
}

function draw(into, recap, paces, run, nav, onAll, onWeb, shots) {
  into.replaceChildren(head(recap, paces, run, nav, onAll, onWeb, shots));
  const c = recap.counters;
  const totals = {};
  if (c.earned || c.spent || soldLater(recap)) totals.gold_h = `${money((c.earned ?? 0) - (c.spent ?? 0))} in ${dur(recap.played)} · earned ${money(c.earned ?? 0)} · spent ${money(c.spent ?? 0)}${soldLater(recap) ? ` · sold later ${money(soldLater(recap))}` : ""}`;
  const selectRecordCharacter = () => {
    if (state.ch) return;
    const select = document.querySelector("#char");
    if (select) select.value = recap.character;
    state.ch = recap.character;
  };
  const rates = paceTiles(paces, recap.played, { totals, onOpen: selectRecordCharacter });
  if (rates) {
    rates.style.marginTop = "18px";
    into.append(rates);
  }
  const lead = el("div", "recap-lead");
  const grid = tileGrid(recap, paces);
  const route = routePanel(recap);
  if (route) lead.append(route);
  if (grid) lead.append(grid);
  if (!route || !grid) lead.classList.add("solo");
  if (!route) lead.prepend(elText("p", "sc-empty", "No path was recorded."));
  into.append(lead);
  if (totalXp(recap) || recap.levels.length) {
    const bar = stripPanel(recap);
    bar.style.marginTop = "16px";
    into.append(bar);
  }
  const rows = [
    row("one", shotsPanel(shots)),
    row("one", featsPanel(recap)),
    row("two", comparePanel(recap), momentsPanel(recap, shots)),
    row("three", timePanel(recap), experiencePanel(recap), killedPanel(recap)),
    row("one", counts(recap)),
    row("one", lootPanel(recap)),
  ];
  for (const r of rows) if (r) into.append(r);
}

export async function renderRecaps(body, run, nav) {
  wireTips();
  body.innerHTML = "";
  const page = el("div", "recap");
  const content = el("div");
  const onAll = () => window.__nav("sessions");
  let latest = 0;
  const show = async (i) => {
    const recap = run.recaps[i];
    const mine = ++latest;
    const [onWeb, shots] = await Promise.all([onTheWebsite(recap), momentsOf(recap.character, recap.start * 1000 - 1000, recap.end * 1000 + 1000)]);
    if (mine !== latest) return;
    draw(content, recap, run.paces[i] ?? [], run, nav, onAll, onWeb, shots);
    play(page, `${location.hash}:${recap.character}`);
  };
  if (run.recaps.length > 1) {
    const seg = el("div", "sc-seg");
    run.recaps.forEach((recap, i) => {
      const b = elText("button", i === 0 ? "on" : "", displayName(recap.character));
      b.type = "button";
      b.onclick = () => {
        for (const o of seg.children) o.classList.toggle("on", o === b);
        show(i);
      };
      seg.append(b);
    });
    page.append(seg);
  }
  page.append(content);
  body.append(page);
  await show(0);
}
