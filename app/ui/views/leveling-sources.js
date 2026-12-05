// Leveling: "Where your experience comes from", "Where your time goes" and "Rested".

import { el, esc, num, stack } from "../lib.js";
import { MOB_COLORS, hoursText, kv, levelingLevels, percent, rowBars, section, seg, sub, plain, fillHtml, plainLine } from "./leveling-kit.js";
import { SOURCES, factsByLevel, lostText, tentLostSecs } from "./leveling-history.js";

const SCOPES = [
  ["now", "This level"],
  ["last5", "Last 5 levels"],
  ["all", "All levels"],
];

function inScope(ctx, scope) {
  const seen = levelingLevels(ctx);
  if (scope === "now") return seen.filter((n) => n === ctx.lv.level);
  if (scope === "last5") return seen.slice(-5);
  return seen;
}

const sum = (list, pick) => list.reduce((a, x) => a + (pick(x) || 0), 0);

function mobColours(facts) {
  const split = facts.every((f) => f.trivialRange != null || !f.mobs?.[1]?.kills);
  if (split) return MOB_COLORS.map(([label, c], i) => [label, c, [i]]);
  return [["Green or gray", MOB_COLORS[1][1], [0, 1]], ...MOB_COLORS.slice(2).map(([label, c], i) => [label, c, [i + 2]])];
}

function mobSection(facts) {
  const pick = (f, at, key) => sum(at, (i) => f.mobs?.[i]?.[key]);
  const mobs = mobColours(facts).map(([label, c, at]) => ({ label, c, kills: sum(facts, (f) => pick(f, at, "kills")), xp: sum(facts, (f) => pick(f, at, "xp")), fight: sum(facts, (f) => pick(f, at, "fight")) }));
  const kills = sum(mobs, (m) => m.kills);
  if (!kills) return null;
  const perMin = (m) => (m.fight > 0 ? (m.xp / m.fight) * 60 : 0);
  const top = Math.max(...mobs.map(perMin), 1);
  const box = el("div");
  box.append(
    sub("Share of kills"),
    rowBars(mobs.map((m) => [m.label, m.kills / kills, `var(${m.c})`, `${percent(m.kills, kills)}%`])),
    sub("XP a minute in combat"),
    rowBars(mobs.map((m) => [m.label, perMin(m) / top, `var(${m.c})`, perMin(m) ? num(perMin(m)) : "–"])),
  );
  const at = mobs.length - 4;
  const green = mobs[at];
  const hot = mobs.slice(at + 1, at + 3);
  const hotMin = sum(hot, (m) => m.xp) / Math.max(1, sum(hot, (m) => m.fight)) * 60;
  if (perMin(green) > 0 && hotMin > perMin(green)) box.append(plainLine(`Yellow and orange mobs earn you ${Math.round((hotMin / perMin(green) - 1) * 100)}% more experience a minute than ${green.label.toLowerCase()} ones.`));
  return box;
}

/** "Where your experience comes from": sources, per kill and per quest, what is ready, and the mob colours. */
export function sourcesModule(ctx) {
  const holder = el("div");
  const draw = (scope) => {
    ctx.view.sources = scope;
    holder.innerHTML = "";
    const levels = inScope(ctx, scope);
    const totals = SOURCES.map(([label, key, c]) => [label, sum(levels, (n) => ctx.ov.levels[n][key]), c]).filter((r) => r[1] > 0);
    if (!totals.length) {
      holder.append(plainLine("No experience is recorded for this stretch yet."));
      return;
    }
    holder.append(stack(totals.map(([label, v, c]) => [label, v, c, `${num(v)} XP`])));
    const facts = levels.map((n) => factsByLevel(ctx.lv).get(n)).filter(Boolean);
    const kills = sum(levels, (n) => ctx.ov.levels[n].k);
    const quests = sum(levels, (n) => ctx.ov.levels[n].q);
    const killXp = sum(levels, (n) => ctx.ov.levels[n].xk);
    const questXp = sum(levels, (n) => ctx.ov.levels[n].xq);
    const here = ctx.ov.levels[ctx.lv.level];
    const perKill = here?.k > 0 ? here.xk / here.k : kills > 0 ? killXp / kills : 0;
    const left = Math.max(0, ctx.ov.xpMax - ctx.ov.xp);
    const ready = ctx.lv.questsReady;
    const next = ctx.lv.atCap ? null : ctx.lv.level + 1;
    holder.append(
      kv([
        ["Experience a kill", kills ? num(killXp / kills) : ""],
        ["Experience a quest", quests ? num(questXp / quests) : ""],
        ["Of kill experience, rested bonus", killXp && facts.length ? `${percent(sum(facts, (f) => f.restedXp), killXp)}%` : ""],
        [next ? `Kills to level ${next}` : "", next && perKill > 0 ? num(left / perKill) : ""],
        ["Quests ready to turn in", ready ? `${num(ready.count)} · ${num(ready.xp)} XP` : ""],
        ["Quests above your level", facts.length ? num(sum(facts, (f) => f.questsAbove)) : ""],
        ["Quests below your level", facts.length ? num(sum(facts, (f) => f.questsBelow)) : ""],
        ["Group quests", facts.length ? num(sum(facts, (f) => f.questsGroup)) : ""],
        ["Quests abandoned", facts.length ? num(sum(facts, (f) => f.questsAbandoned)) : ""],
      ]),
    );
    const mobs = mobSection(facts);
    if (mobs) holder.append(mobs);
  };
  const scopes = ctx.lv.atCap ? SCOPES.filter(([key]) => key !== "now") : SCOPES;
  const open = scopes.some(([key]) => key === ctx.view.sources) ? ctx.view.sources : ctx.lv.atCap ? "all" : "now";
  draw(open);
  return section("w6 first", "Where your experience comes from", seg(scopes, open, draw), holder);
}

/** "Where your time goes": fighting, moving and standing, solo against grouped, and what the deaths cost. */
export function timeModule(ctx) {
  const levels = levelingLevels(ctx);
  const facts = levels.map((n) => factsByLevel(ctx.lv).get(n)).filter(Boolean);
  const box = section("w6 last", "Where your time goes");
  if (!facts.length) {
    box.append(plainLine("No time is recorded by level yet."));
    return box;
  }
  const played = sum(levels, (n) => ctx.ov.levels[n].p);
  const fight = sum(facts, (f) => f.fight);
  const mount = sum(facts, (f) => f.mount);
  const flight = sum(facts, (f) => f.flight);
  const afk = sum(facts, (f) => f.afk);
  const corpse = sum(facts, (f) => f.corpse);
  const foot = Math.max(0, played - fight - mount - flight - afk - corpse);
  const rows = [
    ["Fighting", fight, "--accent"],
    ["On foot", foot, "--m-foot"],
    ["Mounted", mount, "--m-mount"],
    ["Flights", flight, "--m-flight"],
    ["Idle and AFK", afk, "--m-still"],
  ].filter((r) => r[1] > 0);
  const total = sum(rows, (r) => r[1]) || 1;
  box.append(
    stack(rows.map(([label, v, c]) => [label, v, c, hoursText(v)]), { key: false }),
    rowBars(rows.map(([label, v, c]) => [label, v / total, `var(${c})`, `${hoursText(v)} · ${percent(v, total)}%`])),
  );
  const solo = sum(facts, (f) => f.solo);
  const group = sum(facts, (f) => f.group);
  const deaths = sum(levels, (n) => ctx.ov.levels[n].dd);
  const worst = levels.map((n) => [n, ctx.ov.levels[n].dd || 0]).sort((a, b) => b[1] - a[1])[0];
  box.append(
    sub("Solo and grouped"),
    kv([
      ["Solo", solo ? `${hoursText(solo)} · ${num(sum(facts, (f) => f.soloXp))} XP` : ""],
      ["Grouped", group ? `${hoursText(group)} · ${num(sum(facts, (f) => f.groupXp))} XP` : ""],
    ]),
    sub("Lost to deaths"),
    kv([
      ["Deaths", num(deaths)],
      ["Time as a ghost", corpse ? hoursText(corpse) : ""],
      ["Deadliest level", worst && worst[1] > 0 ? `${worst[0]} · ${plain(worst[1], "death", "deaths")}` : ""],
    ]),
  );
  return box;
}

/** "Rested": what the character carries now, and what rested bonus has paid so far. */
export function restedModule(ctx) {
  const { ov, lv } = ctx;
  const box = section("w4 first", "Rested");
  const r = ov.rested;
  const facts = (lv.levels || []).filter(Boolean);
  const earned = sum(facts, (f) => f.restedXp);
  const all = sum(Object.values(ov.levels || {}), (l) => levelXpTotal(l));
  const decade = lv.level < 10 ? 1 : Math.floor(lv.level / 10) * 10;
  const hearths = sum(facts.filter((f) => f.level >= decade), (f) => f.hearths);
  const byLevel = factsByLevel(lv);
  const leveled = levelingLevels(ctx).filter((n) => byLevel.get(n)?.tentTopUp);
  const lost = sum(leveled, (n) => tentLostSecs(ov.levels[n], byLevel.get(n), lv.tentCooldown));
  const foodSecs = sum(facts, (f) => f.foodSecs);
  const played = sum(facts, (f) => ov.levels?.[f.level]?.p || 0);
  const tents = sum(facts, (f) => f.tentBoosts);
  const visits = sum(facts, (f) => f.campVisits);
  const campSecs = sum(facts, (f) => f.campSecs);
  if (!r && !earned && !foodSecs && !tents && !visits) {
    box.append(plainLine("No rested experience is recorded yet."));
    return box;
  }
  if (r) {
    const share = r.m > 0 ? r.x / r.m : 0;
    const big = el("p", "lv-big");
    big.textContent = `${num(r.x)} XP`;
    box.append(big);
    box.insertAdjacentHTML("beforeend", fillHtml(Math.min(1, share / 1.5), 0));
    box.append(plainLine(`${Math.round(share * 100)}% of level ${lv.level}. Full at 150%.`));
  }
  box.append(
    kv([
      ["Logged out in an inn", r ? (r.r ? "Yes" : "No") : ""],
      ["Hearthstone bound", lv.hearth ? esc(lv.hearth) : ""],
      [lv.level < 10 ? "Hearthstone uses" : `Hearthstone uses at ${decade}+`, facts.length ? num(hearths) : ""],
      ["Bonus earned", earned ? `${num(earned)} XP` : ""],
      ["Share of all XP", earned && all ? `${percent(earned, all)}%` : ""],
      ["Well Rested now", facts.length ? (lv.wellRested ? "Yes" : "No") : ""],
      ["XP food on while levelling", foodSecs && played ? `${percent(foodSecs, played)}% of play · ${hoursText(foodSecs)}` : ""],
      ["Camp tent top-ups", tents ? num(tents) : ""],
      ["Lost without hourly tent top-ups", leveled.length ? lostText(lost) : ""],
      ["Camp visits", visits ? num(visits) : ""],
      ["Time at camp", campSecs ? hoursText(campSecs) : ""],
    ]),
  );
  return box;
}

const levelXpTotal = (l) => SOURCES.reduce((a, [, key]) => a + (l[key] || 0), 0);
