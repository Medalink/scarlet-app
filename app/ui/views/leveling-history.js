// Leveling: "Every level" with a row to open for each, and "Zones while leveling".

import { el, elText, esc, num, money, shortDay } from "../lib.js";
import { hoursText, isLeveling, kv, section, seg, tag, tipAttr, plainLine } from "./leveling-kit.js";
import { levelRate, levelXp, peerRows } from "./leveling-forecast.js";

export const SOURCES = [
  ["Kills", "xk", "--s-kill"],
  ["Dungeons", "xd", "--s-dungeon"],
  ["Quests", "xq", "--s-quest"],
  ["Exploring", "xe", "--s-explore"],
  ["Other", "xo", "--s-other"],
];

const ZONE_SORTS = [
  ["pace", "Best pace"],
  ["time", "Most time"],
  ["deaths", "Deadliest"],
];

export const factsByLevel = (lv) => new Map((lv.levels || []).map((f) => [f.level, f]));

/**
 * An estimate of the played seconds a Camp Tent top-up at every cooldown would have saved on a level: one top-up an
 * hour of active play, less the top-ups taken, each worth `tentTopUp` rested XP, which only doubles kill XP that no
 * rested bonus doubled already. The level's XP with that bonus added takes its played time, so the bonus is priced at
 * the faster pace.
 */
export function tentLostSecs(l, f, cooldown) {
  const xp = levelXp(l);
  if (!f?.tentTopUp || !(l?.p > 0) || !(l.xk > 0) || xp <= 0 || !(cooldown > 0)) return 0;
  const active = Math.max(0, l.p - (f.afk || 0));
  const missedTopUps = Math.max(0, active / cooldown - (f.tentBoosts || 0));
  const undoubled = Math.max(0, l.xk - 2 * (f.restedXp || 0));
  const missed = Math.min(undoubled, missedTopUps * f.tentTopUp);
  return missed > 0 ? (l.p * missed) / (xp + missed) : 0;
}

export function lostText(secs) {
  return secs >= 60 ? `about ${hoursText(secs)}` : "None";
}

function levelTime(ov, n, mode, facts) {
  const l = ov.levels[n];
  if (mode === "active") return Math.max(0, (l.p || 0) - (facts?.afk || 0));
  const next = ov.levels[n + 1];
  if (l.pd > 0 && next?.pd > 0) return next.pd - l.pd;
  return l.p || 0;
}

function miniStack(l) {
  const total = levelXp(l);
  if (!total) return "–";
  const parts = SOURCES.filter(([, key]) => l[key] > 0).map(([label, key, c]) => `<i style="flex:${l[key]};background:var(${c})"${tipAttr(label, `${num(l[key])} XP · ${Math.round((l[key] / total) * 100)}%`)}></i>`);
  return `<span class="lv-mini">${parts.join("")}</span>`;
}

function detailHtml(ctx, n) {
  const { ov, lv } = ctx;
  const l = ov.levels[n];
  const f = factsByLevel(lv).get(n);
  const foot = f ? Math.max(0, (l.p || 0) - f.fight - f.mount - f.flight - f.afk - f.corpse) : null;
  const columns = [
    [
      ["/played at the ding", l.pd > 0 ? hoursText(l.pd) : "not read"],
      ["AFK", f ? hoursText(f.afk) : ""],
      ["Rested bonus", f && f.restedXp ? `${num(f.restedXp)} XP` : ""],
      ["Lost without hourly tent top-ups", f?.tentTopUp && isLeveling(ctx, n) ? lostText(tentLostSecs(l, f, lv.tentCooldown)) : ""],
      ["Item level", f?.ilvl ? num(f.ilvl) : ""],
      ["Health", f?.health ? num(f.health) : ""],
    ],
    [
      ["Fighting", f ? hoursText(f.fight) : ""],
      ["On foot", foot == null ? "" : hoursText(foot)],
      ["Mounted", f ? hoursText(f.mount) : ""],
      ["Flights", f ? hoursText(f.flight) : ""],
    ],
    [
      ["Gold earned", l.g ? money(l.g) : ""],
      ["Gold spent", l.s ? money(l.s) : ""],
      ["Dungeon runs", l.r ? num(l.r) : ""],
      ["Hearthstone uses", f?.hearths ? num(f.hearths) : ""],
    ],
    [["Main zone", l.zone ? esc(l.zone) : ""]],
  ];
  return `<div class="lv-detail">${columns.map((c) => kv(c).outerHTML).join("")}</div>`;
}

/** "Every level": one row a level seen, newest first; a row opens to its fuller figures. */
export function levelsModule(ctx) {
  const { ov, lv } = ctx;
  const state = (ctx.view.levels ??= { mode: "played", all: false, open: new Set() });
  const holder = el("div", "scroll-x");
  const peerData = peerRows(ctx.peers);
  const facts = factsByLevel(lv);
  const seen = Object.keys(ov.levels || {}).map(Number).sort((a, b) => b - a);
  const paint = () => {
    const rows = state.all ? seen : seen.slice(0, 10);
    const head = `<tr><th>Level</th><th>Reached</th><th class="num">Time</th><th class="num">XP an hour</th><th>Sources</th><th class="num">Kills</th><th class="num">Quests</th><th class="num">Deaths</th><th>Main zone</th>${peerData ? '<th class="num">Against the median</th>' : ""}</tr>`;
    const body = rows
      .map((n) => {
        const l = ov.levels[n];
        const now = n === lv.level;
        const partial = !now && !l.complete;
        const secs = levelTime(ov, n, state.mode, facts.get(n));
        const rate = levelRate(l);
        const med = peerData?.spent?.find((r) => r.level === n)?.median;
        let against = "";
        if (peerData) {
          if (med && l.complete && secs > 0) {
            const diff = Math.round(((secs - med) / med) * 100);
            against = `<td class="num ${diff <= 0 ? "lv-up" : "lv-dn"}">${diff === 0 ? "On the median" : `${Math.abs(diff)}% ${diff < 0 ? "faster" : "slower"}`}</td>`;
          } else against = "<td class=\"num\">–</td>";
        }
        const tags = `${now ? tag("now") : ""}${partial ? tag("partial") : ""}`;
        const open = state.open.has(n);
        return `<tr class="click" data-level="${n}" aria-expanded="${open}"><td>${n} ${tags}</td><td>${l.at ? esc(shortDay(l.at * 1000)) : "–"}</td><td class="num">${secs ? hoursText(secs) : "–"}</td><td class="num">${rate == null ? "–" : num(rate)}</td><td>${miniStack(l)}</td><td class="num">${num(l.k || 0)}</td><td class="num">${num(l.q || 0)}</td><td class="num">${num(l.dd || 0)}</td><td>${esc(l.zone || "–")}</td>${against}</tr>${open ? `<tr class="detail"><td colspan="${peerData ? 10 : 9}">${detailHtml(ctx, n)}</td></tr>` : ""}`;
      })
      .join("");
    holder.innerHTML = `<table class="lv-table lv-levels">${head}${body}</table>`;
    for (const tr of holder.querySelectorAll("tr.click")) {
      tr.onclick = () => {
        const n = Number(tr.dataset.level);
        if (!state.open.delete(n)) state.open.add(n);
        paint();
      };
    }
  };
  const controls = el("div", "lv-controls");
  controls.append(
    seg([["played", "Played"], ["active", "Active"]], state.mode, (k) => {
      state.mode = k;
      paint();
    }),
  );
  const box = section("w12 first last", "Every level", controls, holder);
  if (seen.length > 10) {
    const more = elText("button", "linkbtn", state.all ? "Show the last 10" : `Show all ${seen.length} levels`);
    more.type = "button";
    more.onclick = () => {
      state.all = !state.all;
      more.textContent = state.all ? "Show the last 10" : `Show all ${seen.length} levels`;
      paint();
    };
    box.append(more);
  }
  paint();
  return box;
}

function zoneRows(ctx) {
  const by = new Map();
  for (const z of ctx.lv.zones || []) {
    if (!isLeveling(ctx, z.level)) continue;
    const row = by.get(z.zone) || { zone: z.zone, lo: z.level, hi: z.level, p: 0, x: 0, dd: 0 };
    row.lo = Math.min(row.lo, z.level);
    row.hi = Math.max(row.hi, z.level);
    row.p += z.p || 0;
    row.x += z.x || 0;
    row.dd += z.dd || 0;
    by.set(z.zone, row);
  }
  return [...by.values()].filter((r) => r.p >= 60);
}

/** "Zones while leveling": the time, the pace and the deaths in each zone, with the peers' median XP an hour where they have one. */
export function zonesModule(ctx, cls = "w8 last") {
  const rows = zoneRows(ctx);
  const peerData = peerRows(ctx.peers);
  const holder = el("div", "scroll-x");
  const paint = (sort) => {
    ctx.view.zones = sort;
    const list = [...rows].sort((a, b) => (sort === "time" ? b.p - a.p : sort === "deaths" ? b.dd / (b.p || 1) - a.dd / (a.p || 1) : b.x / b.p - a.x / a.p));
    const body = list
      .map((r) => {
        const peer = peerData?.zones?.find((z) => z.zone === r.zone && (!z.bracket || (z.bracket[0] <= r.hi && z.bracket[1] >= r.lo)));
        return `<tr><td>${esc(r.zone)}</td><td>${r.lo === r.hi ? r.lo : `${r.lo} to ${r.hi}`}</td><td class="num">${hoursText(r.p)}</td><td class="num">${num((r.x / r.p) * 3600)}</td><td class="num">${((r.dd / r.p) * 3600).toFixed(1)}</td>${peerData ? `<td class="num">${peer ? num(peer.median) : "–"}</td>` : ""}</tr>`;
      })
      .join("");
    holder.innerHTML = `<table class="lv-table"><tr><th>Zone</th><th>Levels</th><th class="num">Time</th><th class="num">XP an hour</th><th class="num">Deaths an hour</th>${peerData ? '<th class="num">Peers\' XP an hour</th>' : ""}</tr>${body}</table>`;
  };
  if (!rows.length) return section(cls, "Zones while leveling", null, plainLine("No zone has a full hour of recorded leveling yet."));
  const sort = ctx.view.zones ?? "pace";
  paint(sort);
  return section(cls, "Zones while leveling", seg(ZONE_SORTS, sort, paint), holder);
}
