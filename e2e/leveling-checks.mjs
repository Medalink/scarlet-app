// The Leveling tab's command checks, run against Level-Lane in an app of their own.

import fs from "node:fs";
import path from "node:path";
import { isDeepStrictEqual } from "node:util";
import { launch } from "./cdp.mjs";
import { GEAR, writeGear } from "./gear-scenario.mjs";
import { CAMP_SECONDS, FOOD_POINTS, LEVELER, NEED, TRIVIAL_RANGE, amountOf, levelerSessions, writeLeveler } from "./leveling-scenario.mjs";

export function levelingChecks({ booted, open, selectCharacter, expectEqual, mismatch, exportSite, site, listenUploads, forgetIdentity }) {
  async function withLeveler(ctx, run, { folder = "leveler", server = null, credential = null } = {}) {
    const s = (ctx[`${folder}Site`] ??= site(path.join(ctx.dir, folder)));
    if (!fs.existsSync(s.home)) {
      fs.mkdirSync(s.home, { recursive: true });
      writeLeveler(s.wow);
      expectEqual("exporting the leveling fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: server !== null, server: server ?? ctx.website.url } }));
    }
    const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: credential ? { SCARLET_UPLOAD_CRED: credential } : {} });
    try {
      await booted(app);
      const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${JSON.stringify(command)}, ${JSON.stringify(args)}))()`);
      await run(app, invoke, s);
      expectEqual("exceptions, console errors and failed requests", app.problems, []);
    } finally {
      if ((await app.close().catch(() => null)) === 3) ctx.breach = true;
    }
  }

  const dayText = (epoch) => {
    const d = new Date(epoch * 1000);
    const text = `${d.toLocaleDateString("en-US", { weekday: "short" })} ${d.toLocaleDateString("en-US", { month: "short" })} ${d.getDate()}`;
    return d.getFullYear() === new Date().getFullYear() ? text : `${text} ${d.getFullYear()}`;
  };

  const tuning = (rest = {}) => ({ window: "all", hoursPerDay: null, spendRested: false, campTent: false, xpFood: false, dropAfk: false, ...rest });
  const levelXp = (l) => (l.xk || 0) + (l.xd || 0) + (l.xq || 0) + (l.xe || 0) + (l.xo || 0);

  const grouped = (n) => Math.round(n).toLocaleString("en-US");
  const hoursText = (secs) => {
    const s = Math.max(0, Math.round(secs));
    if (s >= 86400) {
      const d = Math.floor(s / 86400);
      const h = Math.floor(s / 3600) % 24;
      return h ? `${d}d ${h}h` : `${d}d`;
    }
    const m = Math.round(s / 60);
    if (m < 60) return `${m}m`;
    return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`;
  };

  const shotDir = process.env.LEVELING_SHOTS ?? "";
  const shoot = async (app, name) => {
    if (!shotDir) return;
    fs.mkdirSync(shotDir, { recursive: true });
    const top = await app.evaluate(`document.querySelector("#body").scrollTop`);
    const stops = await app.evaluate(`(() => { const b = document.querySelector("#body"); const max = b.scrollHeight - b.clientHeight; const step = Math.max(1, b.clientHeight - 120); const out = []; for (let y = 0; y < max; y += step) out.push(y); out.push(max); return out; })()`);
    for (const [i, y] of stops.entries()) {
      await app.evaluate(`document.querySelector("#body").scrollTo(0, ${y})`);
      await app.screenshot(path.join(shotDir, `${name}-${i === 0 ? "top" : i === stops.length - 1 ? "bottom" : `part${i}`}.png`));
    }
    await app.evaluate(`document.querySelector("#body").scrollTo(0, ${top})`);
  };

  const levelingBody = (app) =>
    app.evaluate(`(() => {
      const root = document.querySelector("#body .lv");
      const cells = (row) => [...row.children].map((c) => c.textContent.trim());
      return {
        titles: [...root.querySelectorAll(".mod > h2, .mod > .mod-head > h2")].map((h) => h.textContent.trim()),
        head: root.querySelector(".week > div")?.textContent.trim() ?? "",
        strip: [...root.querySelectorAll(".week > dl")].map((d) => [d.querySelector("dt").textContent.trim(), d.querySelector("dd").textContent.trim()]),
        everyLevel: [...root.querySelectorAll(".lv-levels tr.click")].map(cells),
        forecast: [...root.querySelectorAll(".lv-forecast tr")].filter((r) => r.querySelector("td")).map(cells),
        text: root.textContent,
      };
    })()`);

  return [
    {
      lane: "app",
      name: "leveling_eta under the default tuning gives the Overview estimate, and each tuning moves it the way it says",
      slow: true,
      async run(ctx) {
        await withLeveler(ctx, async (app, invoke) => {
          const overview = await invoke("overview", { ch: LEVELER.name });
          const levelFacts = (n) => lv.levels.find((l) => l.level === n);
          const lv = await invoke("leveling", { ch: LEVELER.name });
          const base = await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning() });
          expectEqual("every level from the next to the cap", base.targets.map((t) => t.level), Array.from({ length: 42 }, (_, i) => 19 + i));
          const shown = overview.eta.targets.map((t) => base.targets.find((b) => b.level === t.level));
          expectEqual("the Overview's targets: the next level, the next tens and the cap", overview.eta.targets.map((t) => t.level), [19, 20, 60]);
          expectEqual("seconds, to the minute the Overview shows", shown.map((t) => Math.max(1, Math.floor(t.secs / 60 + 0.5))), overview.eta.targets.map((t) => t.minutes));
          expectEqual("the dates, as epoch seconds the Overview words as days", shown.map((t) => (t.date ? `about ${dayText(t.date)}` : "")), overview.eta.targets.map((t) => t.date));
          expectEqual("seconds rise level by level", base.targets.every((t, i) => i === 0 || t.secs > base.targets[i - 1].secs), true);
          expectEqual("complete levels used", base.levelsUsed, 7);
          expectEqual("XP an hour, as the Overview words it", overview.eta.basis.includes(`${Math.round(base.xpH).toLocaleString("en-US")} XP an hour`), true);
          if (!(base.growth > 0 && base.growth <= 0.0501)) throw mismatch("growth is a fraction up to 5%", "0 < growth <= 0.05", base.growth);
          if (!(base.ownHoursPerDay > 0)) throw mismatch("the character's own hours a day", "> 0", base.ownHoursPerDay);
          if (Math.abs(base.hoursPerDay - base.ownHoursPerDay) > 1e-9) throw mismatch("hours a day without an override are the character's own", base.ownHoursPerDay, base.hoursPerDay);

          const eta = (rest) => invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning(rest) });
          const last5 = await eta({ window: "last5" });
          expectEqual("last5 fits five levels", last5.levelsUsed, 5);
          expectEqual("best fits the best quarter of the seven levels, at least three", (await eta({ window: "best" })).levelsUsed, 3);
          expectEqual("days14 fits the seven levels reached in the last 14 days", (await eta({ window: "days14" })).levelsUsed, 7);

          const hours = await eta({ hoursPerDay: 4 });
          expectEqual("hours a day is what the dates use", hours.hoursPerDay, 4);
          expectEqual("hours a day leaves the seconds alone", hours.targets.map((t) => t.secs), base.targets.map((t) => t.secs));
          if (Math.abs(hours.ownHoursPerDay - base.ownHoursPerDay) > 1e-3) throw mismatch("hours a day leaves the character's own alone", base.ownHoursPerDay, hours.ownHoursPerDay);
          const last = hours.targets[hours.targets.length - 1];
          const baseLast = base.targets[base.targets.length - 1];
          if (!(last.date > 0 && last.date !== baseLast.date)) throw mismatch("a different date for level 60 at 4 hours a day", `not ${baseLast.date}`, last.date);
          const want4 = Math.floor(Date.now() / 1000 + (last.secs / (4 * 3600)) * 86400);
          if (Math.abs(last.date - want4) > 120) throw mismatch("level 60's date is the seconds of play spread over 4 hours a day", want4, last.date);

          const fitted = [11, 12, 13, 14, 15, 16, 17].map((n) => overview.ov.levels[n]);
          const fittedXp = fitted.reduce((s, l) => s + levelXp(l), 0);
          const fittedKills = fitted.reduce((s, l) => s + (l.xk || 0), 0);
          const fittedPlayed = fitted.reduce((s, l) => s + l.p, 0);
          const rested = await eta({ spendRested: true });
          const restedShare = 93 / fittedXp;
          if (Math.abs(rested.restedShare - restedShare) > 1e-9) throw mismatch("the rested share echoed: the bonus recorded on the fitted levels over their XP", restedShare, rested.restedShare);
          const wantRested = base.targets.map((t) => Math.round((t.secs - (800 * 3600) / base.xpH) / (1 - restedShare)));
          expectEqual(
            "spending 800 rested XP saves the time those XP take at the pace, and the pace is netted of the rested bonus it already holds, on every target",
            rested.targets.map((t, i) => Math.abs(t.secs - wantRested[i]) <= 2),
            rested.targets.map(() => true),
          );
          expectEqual("the rested share echoed is the history's whatever the switches", base.restedShare, rested.restedShare);
          expectEqual("the rested switch shortens the next level", rested.targets[0].secs < base.targets[0].secs, true);

          const faster = (what, a, b) => expectEqual(what, a.targets.map((t, i) => t.secs < b.targets[i].secs), a.targets.map(() => true));
          const tent = await eta({ campTent: true });
          faster("a camp tent top-up every hour is faster on every target", tent, base);
          expectEqual("the tent echoes: 5% of a level, the kill share", [tent.tentPercent, Math.abs(tent.killShare - fittedKills / fittedXp) <= 1e-9], [5, true]);
          faster("a tent on top of spent rested XP is faster than spent rested XP alone", await eta({ spendRested: true, campTent: true }), rested);

          const food = await eta({ xpFood: true });
          faster("keeping the XP food up is faster on every target", food, base);
          const foodSecs = [16, 17].reduce((s, n) => s + levelFacts(n).foodSecs, 0);
          expectEqual(
            "the food echoes: its recorded boost, its uptime over the fitted levels",
            [food.foodPoints, Math.abs(food.foodUptime - foodSecs / fittedPlayed) <= 1e-9],
            [FOOD_POINTS, true],
          );
          const wantFoodRate = base.xpH * (1 + (FOOD_POINTS / 100) * food.killShare * (1 - food.foodUptime));
          if (Math.abs(food.xpH - wantFoodRate) > 0.01) throw mismatch("XP an hour with the food kept up: the pace times the kill share of the boost over the time it was off", wantFoodRate, food.xpH);

          const afk = await eta({ dropAfk: true });
          if (!(afk.xpH > base.xpH)) throw mismatch("a faster pace once the AFK minutes are not counted as played time", `> ${base.xpH}`, afk.xpH);

          expectEqual("an unknown character", await invoke("leveling_eta", { ch: "Nobody-Here", tuning: tuning() }), null);
        });
      },
    },
    {
      lane: "app",
      name: "leveling gives each level's mob colours, fight, mount, flight, AFK, corpse, rested, group, quest and zone facts, and its played seconds are the Overview's",
      slow: true,
      async run(ctx) {
        await withLeveler(ctx, async (app, invoke) => {
          const sessions = levelerSessions();
          const lv = await invoke("leveling", { ch: LEVELER.name });
          expectEqual("the character, its level, cap and preset", [lv.name, lv.level, lv.cap, lv.atCap, lv.preset, lv.hardcore, lv.hearth], [LEVELER.name, 18, 60, false, "normal", true, "Stormwind City"]);
          expectEqual("the levels seen", lv.levels.map((l) => l.level), [10, 11, 12, 13, 14, 15, 16, 17, 18]);
          const at = (n) => lv.levels.find((l) => l.level === n);
          const overview = await invoke("overview", { ch: LEVELER.name });

          const COUNTS = [3, 6, 12, 6, 3];
          const FIGHT = [17, 29, 72, 36, 18];
          const mobs = (n, counts, fight) => counts.map((kills, b) => ({ kills, xp: kills * amountOf(n), fight: fight[b] }));
          for (let n = 10; n <= 17; n++) {
            expectEqual(`level ${n}: kills, XP and combat seconds by colour`, at(n).mobs, mobs(n, COUNTS, FIGHT));
            expectEqual(`level ${n}: combat seconds`, at(n).fight, 172);
            expectEqual(`level ${n}: the trivial range its ST line recorded`, at(n).trivialRange, TRIVIAL_RANGE);
          }
          expectEqual("level 18 has no recorded trivial range", at(18).trivialRange, null);
          expectEqual("level 18: ten kills, nine green or gray and one yellow", at(18).mobs, mobs(18, [0, 9, 1, 0, 0], [0, 46, 6, 0, 0]));
          expectEqual("level 18: combat seconds", at(18).fight, 52);

          const played = { 10: 1201, 11: 1200, 12: 1210, 13: 1200, 14: 1200, 15: 1210, 16: 1200, 17: 1200, 18: 409 };
          for (const [n, secs] of Object.entries(played)) {
            const f = at(Number(n));
            expectEqual(`level ${n}: solo and group seconds add up to the recorded seconds`, f.solo + f.group, secs);
            expectEqual(`level ${n}: the Overview's played seconds`, overview.ov.levels[n].p, f.solo + f.group);
            expectEqual(`level ${n}: gained XP is solo XP plus group XP`, f.soloXp + f.groupXp, (n === "18" ? 10 : 30) * amountOf(Number(n)));
          }
          expectEqual("level 14: 400 seconds and ten kills' XP in a group of three", [at(14).solo, at(14).group, at(14).groupXp], [800, 400, 10 * amountOf(14)]);
          expectEqual("no group time on the other levels", lv.levels.filter((l) => l.level !== 14).map((l) => l.group), Array(8).fill(0));

          const only = (key, wanted) => lv.levels.map((l) => (wanted[l.level] ?? 0) - l[key]).filter((d) => d !== 0);
          expectEqual("AFK seconds: 240 on levels 13, 14 and 16", only("afk", { 13: 240, 14: 240, 16: 240 }), []);
          expectEqual("mount seconds: 90 on level 16", only("mount", { 16: 90 }), []);
          expectEqual("flight seconds: 90 on level 17", only("flight", { 17: 90 }), []);
          expectEqual("corpse seconds: 30 on level 13", only("corpse", { 13: 30 }), []);
          expectEqual("rested XP: 60 on level 11, 33 on level 17", only("restedXp", { 11: 60, 17: 33 }), []);
          expectEqual("hearthstone uses: two on level 11 (the spell cast is not one), one on level 16", only("hearths", { 11: 2, 16: 1 }), []);
          expectEqual("XP food seconds: from the first kill of level 16 to the first of level 17, split at the ding", only("foodSecs", { 16: 1160, 17: 40 }), []);
          expectEqual("camp tent top-ups: one on level 13, one on level 17, and not the Boosted Rest already on at log-in on level 18", only("tentBoosts", { 13: 1, 17: 1 }), []);
          expectEqual(
            "a tent top-up raises rested to 5% of each level's XP, and the tent's cooldown is an hour",
            [lv.levels.filter((l) => NEED[l.level]).every((l) => l.tentTopUp === Math.round(NEED[l.level] * 0.05)), lv.tentCooldown],
            [true, 3600],
          );
          expectEqual("camp visits: one on level 14, and not the one continued from an earlier log-in on level 16", only("campVisits", { 14: 1 }), []);
          expectEqual("seconds at camp: those of the visit on level 14", only("campSecs", { 14: CAMP_SECONDS }), []);
          expectEqual("Well Rested is on after the last session's lines", lv.wellRested, true);
          expectEqual("item level and health at the ding into each level", lv.levels.map((l) => [l.ilvl, l.health]), lv.levels.map((l) => [l.level + 6, 400 + 15 * l.level]));
          expectEqual("quests on level 11: two above, one below, one for a group, one abandoned", [at(11).questsAbove, at(11).questsBelow, at(11).questsGroup, at(11).questsAbandoned], [2, 1, 1, 1]);
          expectEqual("a quest seen again on level 12 is not counted again", [at(12).questsAbove, at(12).questsBelow, at(12).questsGroup, at(12).questsAbandoned], [0, 0, 0, 0]);
          expectEqual("quests on level 16: one above, one abandoned", [at(16).questsAbove, at(16).questsBelow, at(16).questsGroup, at(16).questsAbandoned], [1, 0, 0, 1]);

          const zoneP = { 10: 1200, 11: 1200, 12: 1209, 13: 1200, 14: 1200, 15: 1209, 16: 1200, 17: 1200, 18: 409 };
          const zoneName = (n) => (n >= 15 ? "Redridge Mountains" : n >= 13 ? "Westfall" : "Elwynn Forest");
          expectEqual(
            "zones: seconds, XP and deaths on each level",
            lv.zones,
            Object.entries(zoneP).map(([n, p]) => ({ zone: zoneName(Number(n)), level: Number(n), p, x: (n === "18" ? 10 : 30) * amountOf(Number(n)), dd: n === "13" ? 1 : 0 })),
          );

          const marks = [];
          let offset = 0;
          for (const s of sessions) {
            for (const [t, code, amount] of s.lines) if (code === "X") marks.push([offset + t, amount]);
            offset += s.lines.find((l) => l[1] === "ES")[0];
          }
          const within = (minutes) => marks.filter(([t]) => offset - t <= minutes * 60).reduce((sum, [, a]) => sum + a, 0);
          expectEqual("XP in the last 15 and 60 minutes played", lv.recent, { xp15: within(15), xp60: within(60) });
          if (!(lv.recent.xp15 > 0 && lv.recent.xp60 > lv.recent.xp15)) throw mismatch("the hour holds more than the quarter hour", "xp60 > xp15 > 0", lv.recent);

          const ready = lv.questsReady;
          expectEqual("quests ready to turn in", [ready.count, ready.xp], [3, 4200]);
          if (Math.abs(ready.t - (Date.now() / 1000 - 86400 + 3)) > 3600) throw mismatch("when the quest count was written", "a day before the run, plus 3 seconds", ready.t);
          expectEqual("the addon's options as the last login wrote them", lv.options, { bar: true, pace: "hour", ticks: 10, summary: true, danger: false, tooltips: true, remind_food: false, remind_camp: true, camp_when: "near", applied: 100 });
          expectEqual("no options chosen in the app, so none pending", lv.optionsPending, false);
          expectEqual("an unknown character", await invoke("leveling", { ch: "Nobody-Here" }), null);
        });
      },
    },
    {
      lane: "app",
      name: "a level goal reads the XP earned since level 1 and reaches Goals.lua with unit xp, a bad one is refused, options set in the app mark the addon's last report pending, and peers are off with uploading off",
      slow: true,
      async run(ctx) {
        await withLeveler(ctx, async (app, invoke, s) => {
          const lua = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Goals.lua");
          const refused = (command, args) =>
            app.evaluate(`(async () => { try { await (await import("/bridge.js")).invoke(${JSON.stringify(command)}, ${JSON.stringify(args)}); return "accepted"; } catch (e) { return String(e); } })()`);
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          const by = Math.floor(Date.now() / 1000) + 30 * 86400;
          const goal = (title, level, ch = LEVELER.name, until = by) => ({ goal: { id: "", title, ch, kind: { type: "level_by", level, by: until } } });
          const text = (file) => fs.readFileSync(file, "utf8");

          const reached = await invoke("ledger_goal_save", goal("Reach 17", 17));
          const eighteen = await invoke("ledger_goal_save", goal("Reach 18", 18));
          const nineteen = await invoke("ledger_goal_save", goal("Reach 19", 19));
          const progress = await invoke("ledger_goals", { ch: null });
          const of = (id) => progress.find((g) => g.id === id);
          const p17 = of(reached);
          const p18 = of(eighteen);
          const p19 = of(nineteen);
          expectEqual("the goals are ready", [p17.state, p18.state, p19.state], ["ready", "ready", "ready"]);
          expectEqual("level 19 needs the XP of level 18 more than level 18", p19.target - p18.target, NEED[18]);
          expectEqual("level 18 is reached: current is its target", [p18.current, p18.done], [p18.target, true]);
          expectEqual("level 17 is reached and was one level earlier", [p17.current, p17.done, p18.target - p17.target], [p17.target, true, NEED[17]]);
          expectEqual("level 19 is not reached: the XP of the ten kills so far on level 18 over the target of 18", [p19.current, p19.done], [p18.target + 10 * amountOf(18), false]);
          expectEqual("a goal not yet reached has no date it was", p19.done_at, null);
          const wantAt = (Date.now() / 1000 - 86400 + 1801) * 1000;
          if (!(p17.done_at > 0 && Math.abs(p17.done_at - wantAt) < 3600 * 1000)) throw mismatch("when level 17 was reached, epoch milliseconds", `about ${wantAt}`, p17.done_at);

          for (let i = 0; i < 100 && !(fs.existsSync(lua) && text(lua).includes("Reach 19")); i++) await sleep(100);
          const sent = text(lua);
          for (const [title, p] of [["Reach 17", p17], ["Reach 18", p18], ["Reach 19", p19]]) {
            const line = `title = "${title}", ch = "${LEVELER.name}", unit = "xp", current = ${p.current}, target = ${p.target}, done = ${p.done}`;
            expectEqual(`Goals.lua holds ${title} with unit xp`, sent.includes(line), true);
          }
          const written = JSON.parse(text(path.join(s.out, "goals.json")));
          expectEqual("goals.json: the unit of each level goal", written.goals.map((g) => g.unit), ["xp", "xp", "xp"]);

          const wrong = [
            ["no character", goal("No one", 20, null), /needs a character/],
            ["level 1", goal("Low", 1), /from 2 to 60/],
            ["level 61", goal("High", 61), /from 2 to 60/],
            ["no date", goal("Never", 20, LEVELER.name, 0), /needs a date/],
          ];
          for (const [what, args, wanted] of wrong) expectEqual(`a level goal with ${what} is refused`, wanted.test(await refused("ledger_goal_save", args)), true);
          await invoke("ledger_goal_save", goal("Nobody", 20, "Nobody-Here"));
          const lost = (await invoke("ledger_goals", { ch: null })).find((g) => g.title === "Nobody");
          expectEqual("a goal for a character the history lacks has none of its progress", [lost.state, lost.current, lost.done], ["no_character", 0, false]);

          const goals = await invoke("ledger_goals", { ch: null });
          for (const g of goals) await invoke("ledger_goal_remove", { id: g.id });
          expectEqual("the goals are removed", await invoke("ledger_goals", { ch: null }), []);

          expectEqual("no options chosen yet", await invoke("leveling_options_get", {}), null);
          const asReported = { bar: true, pace: "hour", ticks: 10, summary: true, danger: false, tooltips: true, remind_food: false, remind_camp: true, camp_when: "near" };
          await invoke("leveling_options_set", { opts: asReported });
          const after = await invoke("leveling", { ch: LEVELER.name });
          expectEqual("options chosen in the app are newer than the last the addon applied", after.optionsPending, true);
          expectEqual("the addon's last report is as it was", after.options.applied, 100);
          const options = path.join(s.wow, "_forever_", "Interface", "AddOns", "ScarletData", "Options.lua");
          const optionsText = async (test, what) => {
            for (let i = 0; i < 100 && !(fs.existsSync(options) && test(fs.readFileSync(options, "utf8"))); i++) await new Promise((r) => setTimeout(r, 100));
            const text = fs.existsSync(options) ? fs.readFileSync(options, "utf8") : "missing";
            if (!test(text)) throw new Error(`${what}: ${text}`);
            return text;
          };
          await optionsText((t) => /^ScarletOptions = \{ v = 1, made = [1-9]\d* \}\s*$/.test(t), "options equal to the addon's last report carry no setting");
          await invoke("leveling_options_set", { opts: { ...asReported, danger: true } });
          await optionsText((t) => /^ScarletOptions = \{ v = 1, made = [1-9]\d*, danger = true \}\s*$/.test(t), "only the setting that differs from the addon's last report is carried");
          await invoke("leveling_options_set", { opts: { ...asReported, danger: true, remind_food: true } });
          await optionsText((t) => /^ScarletOptions = \{ v = 1, made = [1-9]\d*, danger = true, remindFood = true \}\s*$/.test(t), "the food reminder is carried when it differs from the addon's last report");
          await invoke("leveling_options_set", { opts: { ...asReported, danger: true, remind_food: true, remind_camp: false } });
          await optionsText((t) => /^ScarletOptions = \{ v = 1, made = [1-9]\d*, danger = true, remindFood = true, remindCamp = false \}\s*$/.test(t), "the camp reminder is carried as false when the player turned it off");
          await invoke("leveling_options_set", { opts: { ...asReported, danger: true, remind_food: true, camp_when: "tent" } });
          await optionsText((t) => /^ScarletOptions = \{ v = 1, made = [1-9]\d*, danger = true, remindFood = true, campWhen = "tent" \}\s*$/.test(t), "when to remind is carried last, and the camp reminder is back to what the addon reported");
          expectEqual(
            "a camp reminder choice outside anywhere, near a campfire and a tent is refused",
            /camp reminder/.test(await refused("leveling_options_set", { opts: { ...asReported, camp_when: "always" } })),
            true,
          );

          expectEqual("peers with uploading off", await invoke("leveling_peers", { character: LEVELER.name }), { state: "off" });
        });
      },
    },
    {
      lane: "app",
      name: "the Leveling tab draws every section from leveling, overview and leveling_eta, tunes the estimate, and leaves the website's figures out with uploading off",
      slow: true,
      async run(ctx) {
        await withLeveler(ctx, async (app, invoke) => {
          await selectCharacter(app, LEVELER.name);
          await open(app, "character", /When you reach each level/, null, "character/leveling");
          const lv = await invoke("leveling", { ch: LEVELER.name });
          const { ov } = await invoke("overview", { ch: LEVELER.name });
          const eta = await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ spendRested: true }) });
          const page = await levelingBody(app);

          expectEqual(
            "the sections, in order, with no website section",
            page.titles,
            ["When you reach each level", "Tune the estimate", "Pace by level", "Every level", "Where your experience comes from", "Where your time goes", "Rested", "Zones while leveling", "Your next hour", "Compared with others", "Records and feats", "What Scarlet did not see", "In game"],
          );
          expectEqual("the head: level, XP of the level", page.head.startsWith(`Level ${lv.level}${grouped(ov.xp)} of ${grouped(ov.xpMax)} XP`), true);
          expectEqual("the strip's labels", page.strip.map(([label]) => label), ["XP an hour", `On level ${lv.level}`, "Next level in", `Level ${lv.cap} in`, "Deaths at 10+"]);
          const cell = (label) => page.strip.find(([l]) => l === label)[1];
          expectEqual("played on this level, as the Overview's seconds", cell(`On level ${lv.level}`), hoursText(ov.levels[lv.level].p));
          expectEqual("the next level's time, as leveling_eta's", cell("Next level in"), hoursText(eta.targets[0].secs));
          expectEqual("the cap's time, as leveling_eta's", cell(`Level ${lv.cap} in`), hoursText(eta.targets[eta.targets.length - 1].secs));
          const deaths = Object.entries(ov.levels).filter(([n]) => Number(n) >= 10).reduce((s, [, l]) => s + (l.dd || 0), 0);
          expectEqual("deaths at 10+, from the Overview's levels", cell("Deaths at 10+"), String(deaths));

          expectEqual("the forecast's first rows: the levels from the next, with leveling_eta's played time", page.forecast.slice(0, 3).map((r) => [r[0], r[2]]), eta.targets.slice(0, 3).map((t) => [String(t.level), hoursText(t.secs)]));
          expectEqual("no peer median column without peers", page.text.includes("median"), false);
          expectEqual("level 18 has no recorded trivial range, so its green and gray kills are one row", [page.text.includes("Green or gray"), /\bGray\b/.test(page.text)], [true, false]);

          const seen = Object.keys(ov.levels).map(Number).sort((a, b) => b - a);
          expectEqual("Every level: one row a level seen, newest first", page.everyLevel.map((r) => Number(r[0].split(" ")[0])), seen);
          for (const row of page.everyLevel) {
            const n = Number(row[0].split(" ")[0]);
            const l = ov.levels[n];
            if (n !== lv.level && l.complete) expectEqual(`level ${n}: time, kills and deaths as the Overview's`, [row[2], row[5], row[7]], [hoursText(l.p), grouped(l.k || 0), grouped(l.dd || 0)]);
          }
          expectEqual("the level being played is tagged now", page.everyLevel[0][0].includes("now"), true);
          expectEqual("the first level seen is tagged partial", page.everyLevel[page.everyLevel.length - 1][0].includes("partial"), !ov.levels[ov.firstLevel].complete);
          expectEqual("the zones come from leveling", ["Elwynn Forest", "Westfall", "Redridge Mountains"].every((z) => page.text.includes(z)), true);
          expectEqual("the quests ready to turn in", page.text.includes(`${lv.questsReady.count}`) && page.text.includes(grouped(lv.questsReady.xp)), true);
          const inApp = await invoke("leveling_options_get");
          const shown = lv.optionsPending && inApp ? inApp : lv.options;
          expectEqual("the switches show the options set in the app while the game has not applied them, else the ones the last login wrote", await app.evaluate(`[...document.querySelectorAll("#body .lv-opt .switch")].map((s) => s.getAttribute("aria-checked"))`), [shown.bar, shown.summary, shown.danger, shown.tooltips, shown.remind_food, shown.remind_camp].map(String));
          expectEqual(
            "the in-game section's labels, with the camp reminder's choice shown while that reminder is on",
            await app.evaluate(`(() => { const rows = [...document.querySelectorAll("#body .lv-opt")]; return rows.slice(-3).map((r) => [(r.querySelector(".lab") ?? r.querySelector(":scope > span")).textContent.trim(), r.hidden]); })()`),
            [["Remind me when I have no XP food buff", false], ["Remind me when the camp tent's rested top-up is ready", false], ["Remind me", !shown.remind_camp]],
          );
          expectEqual(
            "the tuner's switches: rested on, tent off, food off, with the food's recorded boost in its label",
            await app.evaluate(`[...document.querySelectorAll("#body .lv-tune .switch")].map((s) => [s.querySelector(".lab > span:first-child").textContent.trim(), s.getAttribute("aria-checked"), s.hidden])`),
            [["Spend rested XP first", "true", false], ["Top up at a camp tent every hour", "false", false], [`Keep XP food up (+${FOOD_POINTS}% kills)`, "false", false]],
          );
          const goalSelect = `document.querySelector("#body .lv-goal select")`;
          const pickGoal = (value) => app.evaluate(`(() => { const s = ${goalSelect}; s.value = ${value}; s.dispatchEvent(new Event("change")); })()`);
          const goalBefore = await app.evaluate(`${goalSelect}.value`);
          await pickGoal(`s.options[s.options.length - 1].value`);
          const goalLevel = Number(await app.evaluate(`${goalSelect}.value`));
          const secsTo = (answer) => answer.targets.find((t) => t.level === goalLevel).secs;
          const savingWanted = async (key) => {
            const at = async (on) => secsTo(await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ spendRested: true, [key]: on, netRested: true }) }));
            const saved = (await at(false)) - (await at(true));
            const to = ` to level ${goalLevel}`;
            if (Math.abs(saved) < 60) return `No change${to}`;
            return saved > 0 ? `Saves ${hoursText(saved)}${to}` : `Adds ${hoursText(-saved)}${to}`;
          };
          const savingsWanted = [await savingWanted("spendRested"), await savingWanted("campTent"), await savingWanted("xpFood")];
          await app.until(`[...document.querySelectorAll("#body .lv-tune .switch .lv-save")].map((s) => s.textContent.trim()).join("|") === ${JSON.stringify(savingsWanted.join("|"))}`, "each buff switch says what it saves on the way to the goal's level");
          expectEqual("each switch saves time at one pace on the way to the cap: the rested on hand, the tent and the food", savingsWanted.map((t) => t.startsWith("Saves ")), [true, true, true]);
          await pickGoal(JSON.stringify(goalBefore));
          await app.until(`[...document.querySelectorAll("#body .lv-tune .switch .lv-save")].every((s) => s.textContent.endsWith(${JSON.stringify(` to level ${goalBefore}`)}))`, "the savings follow the goal's level back");
          const restedText = await app.evaluate(`(() => { const m = [...document.querySelectorAll("#body .lv .mod")].find((x) => x.querySelector("h2")?.textContent.trim() === "Rested"); return [...m.querySelectorAll("dl.lv-kv > dt")].map((dt) => [dt.textContent.trim(), dt.nextElementSibling.textContent.trim()]); })()`);
          const restedFact = (label) => restedText.find(([l]) => l === label)?.[1];
          const foodFor = lv.levels.reduce((s, l) => s + l.foodSecs, 0);
          const playedFor = lv.levels.reduce((s, l) => s + (ov.levels[l.level]?.p || 0), 0);
          expectEqual(
            "the Rested section: Well Rested, the food's share of play, the tent top-ups, the camp visits and the time at camp",
            [restedFact("Well Rested now"), restedFact("XP food on while levelling"), restedFact("Camp tent top-ups"), restedFact("Camp visits"), restedFact("Time at camp")],
            ["Yes", `${Math.round((100 * foodFor) / playedFor)}% of play · ${hoursText(foodFor)}`, "2", "1", hoursText(CAMP_SECONDS)],
          );
          const lostOn = (n) => {
            const l = ov.levels[n];
            const f = lv.levels.find((x) => x.level === n);
            const active = Math.max(0, l.p - f.afk);
            const missedTopUps = Math.max(0, active / lv.tentCooldown - f.tentBoosts);
            const missed = Math.min(Math.max(0, l.xk - 2 * f.restedXp), missedTopUps * f.tentTopUp);
            return missed > 0 ? (l.p * missed) / (levelXp(l) + missed) : 0;
          };
          const lostLevels = lv.levels.filter((f) => f.tentTopUp && ov.levels[f.level]?.p > 0 && ov.levels[f.level].xk > 0).map((f) => f.level);
          const lostTotal = lostLevels.reduce((sum, n) => sum + lostOn(n), 0);
          expectEqual(
            "the Rested section prices the hourly tent top-ups the levels missed: one an hour of active play less those taken, up to the kill XP no rested bonus doubled, at the faster pace",
            [lostTotal > 0, restedFact("Lost without hourly tent top-ups")],
            [true, `about ${hoursText(lostTotal)}`],
          );
          expectEqual("nothing to tell about gaps: the first levels were before Scarlet", page.text.includes(`Levels 1 to ${ov.firstLevel - 1}`), true);
          await shoot(app, "default");

          await app.evaluate(`[...document.querySelectorAll("#body .lv-tune .seg button")].find((b) => /Last 5/i.test(b.textContent)).click()`);
          const last5 = await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ window: "last5", spendRested: true }) });
          await app.until(`[...document.querySelectorAll("#body .lv-forecast tbody tr")].some((r) => r.cells[2]?.textContent.trim() === ${JSON.stringify(hoursText(last5.targets[0].secs))} && r.cells[0].textContent.trim() === "19")`, "the forecast follows the last-5 pace window");

          const forecastRows = `[...document.querySelectorAll("#body .lv-forecast tr")].filter((r) => r.querySelector("td")).slice(0, 3).map((r) => r.cells[2].textContent.trim())`;
          const basisNode = `[...document.querySelectorAll("#body .lv .mod")].find((m) => m.querySelector("h2")?.textContent.trim() === "When you reach each level").querySelector(".lv-note")`;
          const basis = () => app.evaluate(`${basisNode}.textContent`);
          const tunerSwitch = (i) => `document.querySelectorAll("#body .lv-tune .switch")[${i}]`;
          const follows = async (what, rest) => {
            const want = (await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ window: "last5", spendRested: true, ...rest }) })).targets.slice(0, 3).map((t) => hoursText(t.secs));
            await app.until(`JSON.stringify(${forecastRows}) === ${JSON.stringify(JSON.stringify(want))}`, `the forecast follows ${what}`);
            return want;
          };
          await follows("the last-5 pace window with rested spent", {});
          expectEqual("the basis names the rested switch only", [(await basis()).includes("rested XP spent first"), (await basis()).includes("camp tent"), (await basis()).includes("XP food")], [true, false, false]);

          const lastTarget = async (rest) => {
            const targets = (await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ window: "last5", spendRested: true, ...rest }) })).targets;
            return targets[targets.length - 1].secs;
          };
          const basisHas = (text) => app.until(`${basisNode}.textContent.includes(${JSON.stringify(text)})`, `the basis says: ${text}`);
          await app.evaluate(`${tunerSwitch(1)}.click()`);
          await basisHas("a camp tent top-up every hour of play");
          await follows("a camp tent top-up every hour", { campTent: true });
          expectEqual("a tent top-up shortens the time to the cap", (await lastTarget({ campTent: true })) < (await lastTarget({})), true);
          const tentBasis = await basis();
          const shownEta = await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ window: "last5", spendRested: true, campTent: true }) });
          expectEqual(
            "the basis says how the tent was counted: every hour of play, its share of a level, the kill share",
            tentBasis.includes(`a camp tent top-up every hour of play (${shownEta.tentPercent}% of a level, kills ${Math.round(shownEta.killShare * 100)}% of your XP)`),
            true,
          );
          await shoot(app, "tent");

          await app.evaluate(`${tunerSwitch(2)}.click()`);
          await basisHas("XP food kept up");
          await follows("a camp tent and the XP food kept up", { campTent: true, xpFood: true });
          expectEqual("the food shortens the time to the cap", (await lastTarget({ campTent: true, xpFood: true })) < (await lastTarget({ campTent: true })), true);
          const foodEta = await invoke("leveling_eta", { ch: LEVELER.name, tuning: tuning({ window: "last5", spendRested: true, campTent: true, xpFood: true }) });
          expectEqual(
            "the basis says how the food was counted: its boost and how long it was on",
            (await basis()).includes(`XP food kept up (+${foodEta.foodPoints}% on kills, on for ${Math.round(foodEta.foodUptime * 100)}% of your play so far)`),
            true,
          );
          expectEqual("the three switches read on", await app.evaluate(`[...document.querySelectorAll("#body .lv-tune .switch")].map((s) => s.getAttribute("aria-checked"))`), ["true", "true", "true"]);
          await shoot(app, "buffs");

          await app.evaluate(`location.reload()`);
          await app.until(`document.querySelector("#char")?.options.length > 0`, "the app is back after a reload");
          await selectCharacter(app, LEVELER.name);
          await open(app, "character", /When you reach each level/, null, "character/leveling");
          expectEqual("the buff switches stay on after the app reloads", await app.evaluate(`[...document.querySelectorAll("#body .lv-tune .switch")].map((s) => s.getAttribute("aria-checked"))`), ["true", "true", "true"]);
          await basisHas("a camp tent top-up every hour of play");
          await basisHas("XP food kept up");
          await app.evaluate(`[...document.querySelectorAll("#body .lv-tune .seg button")].find((b) => /Last 5/i.test(b.textContent)).click()`);
          await follows("the reloaded switches on the last-5 pace window", { campTent: true, xpFood: true });

          await app.evaluate(`${tunerSwitch(1)}.click()`);
          await app.evaluate(`${tunerSwitch(2)}.click()`);
          await app.until(`!${basisNode}.textContent.includes("camp tent") && !${basisNode}.textContent.includes("XP food")`, "the basis drops the tent and the food");
          await follows("the buff switches turned off again", {});
          expectEqual("the basis is back to the rested switch only", [(await basis()).includes("camp tent"), (await basis()).includes("XP food")], [false, false]);

          const hoursField = `document.querySelector("#body .lv-hours-field")`;
          const hoursSlider = `document.querySelector("#body .lv-slider input[type=range]")`;
          expectEqual("the hours slider runs from 1 to 24", await app.evaluate(`[${hoursSlider}.min, ${hoursSlider}.max]`), ["1", "24"]);
          await app.evaluate(`(() => { const f = ${hoursField}; f.focus(); f.value = "13.5"; f.dispatchEvent(new Event("input", { bubbles: true })); })()`);
          await basisHas("13.5 h a day");
          expectEqual("typing 13.5 hours moves the slider", await app.evaluate(`${hoursSlider}.value`), "13.5");
          await shoot(app, "hours");
          await app.evaluate(`(() => { const f = ${hoursField}; f.value = "40"; f.dispatchEvent(new Event("input", { bubbles: true })); f.dispatchEvent(new Event("change", { bubbles: true })); f.blur(); })()`);
          await basisHas("24.0 h a day");
          expectEqual("hours past 24 settle at 24 in the field and the slider", await app.evaluate(`[${hoursField}.value, ${hoursSlider}.value]`), ["24", "24"]);
          await app.evaluate(`[...document.querySelectorAll("#body .lv-own .linkbtn")].find((b) => b.textContent.trim() === "use it").click()`);
          await app.until(`!${basisNode}.textContent.includes("24.0 h a day")`, "use it returns to the character's own hours");

          await app.evaluate(`document.querySelector("#body .lv .lv-hit").dispatchEvent(new MouseEvent("mouseover", { bubbles: true, clientX: 300, clientY: 300 }))`);
          expectEqual("hovering a level in the Pace chart shows its tooltip", await app.evaluate(`(() => { const t = document.querySelector(".sc-tip"); return !!t && t.classList.contains("on") && t.textContent.includes("Level"); })()`), true);

          const before = shown;
          const flipped = !before.danger;
          await app.evaluate(`document.querySelectorAll("#body .lv-opt .switch")[2].click()`);
          const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
          let chosen = null;
          for (let i = 0; i < 100; i++) {
            chosen = await invoke("leveling_options_get", {});
            if (chosen?.danger === flipped) break;
            await sleep(100);
          }
          const rest = { remind_food: before.remind_food, remind_camp: before.remind_camp, camp_when: before.camp_when };
          expectEqual("the full set of options is written with the one switch flipped and no report of the addon's", chosen, { bar: before.bar, pace: before.pace, ticks: before.ticks, summary: before.summary, danger: flipped, tooltips: before.tooltips, ...rest });
          await app.until(`document.querySelectorAll("#body .lv-opt .switch")[2]?.getAttribute("aria-checked") === ${JSON.stringify(String(flipped))} && document.querySelector("#body .lv").textContent.includes("Waiting for your next login")`, "the options read again and wait for the next login");

          const chosenWith = async (key, value) => {
            for (let i = 0; i < 100; i++) {
              const now = await invoke("leveling_options_get", {});
              if (now?.[key] === value) return now;
              await sleep(100);
            }
            return invoke("leveling_options_get", {});
          };
          const campRow = `[...document.querySelectorAll("#body .lv-opt")].find((r) => r.querySelector(":scope > span")?.textContent.trim() === "Remind me")`;
          await app.evaluate(`document.querySelectorAll("#body .lv-opt .switch")[4].click()`);
          expectEqual("the food reminder switch writes remind_food and keeps the rest", await chosenWith("remind_food", !before.remind_food), { bar: before.bar, pace: before.pace, ticks: before.ticks, summary: before.summary, danger: flipped, tooltips: before.tooltips, ...rest, remind_food: !before.remind_food });
          await app.until(`document.querySelectorAll("#body .lv-opt .switch")[4]?.getAttribute("aria-checked") === ${JSON.stringify(String(!before.remind_food))}`, "the food reminder switch reads as chosen");
          expectEqual("the choice of when to remind is shown while the camp reminder is on", await app.evaluate(`${campRow}.hidden`), false);
          await app.evaluate(`[...${campRow}.querySelectorAll("button")].find((b) => b.textContent.trim() === "Near a campfire").click()`);
          expectEqual("choosing near a campfire writes camp_when", (await chosenWith("camp_when", "near")).camp_when, "near");
          await app.until(`${campRow}?.querySelector("button[aria-pressed=true]")?.textContent.trim() === "Near a campfire"`, "the choice reads as chosen");
          await app.evaluate(`[...${campRow}.querySelectorAll("button")].find((b) => b.textContent.trim() === "When I carry a tent").click()`);
          expectEqual("choosing when I carry a tent writes camp_when", (await chosenWith("camp_when", "tent")).camp_when, "tent");
          await app.until(`${campRow}?.querySelector("button[aria-pressed=true]")?.textContent.trim() === "When I carry a tent"`, "the tent choice reads as chosen");
          await shoot(app, "in-game");
          await app.evaluate(`document.querySelectorAll("#body .lv-opt .switch")[5].click()`);
          expectEqual("the camp reminder switch writes remind_camp off", (await chosenWith("remind_camp", false)).remind_camp, false);
          await app.until(`${campRow}?.hidden === true`, "the choice of when to remind hides with the camp reminder off");
        });
      },
    },
    {
      lane: "app",
      name: "the Leveling tab of a character at the cap leaves out the forecast, the tuner, the next hour and the options, and keeps what it recorded",
      slow: true,
      async run(ctx) {
        const s = (ctx.levelerCapSite ??= site(path.join(ctx.dir, "levelerCap")));
        if (!fs.existsSync(s.home)) {
          fs.mkdirSync(s.home, { recursive: true });
          writeGear(s.wow);
          expectEqual("exporting the cap fixture", exportSite(ctx, s).code, 0);
          fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
        }
        const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
        try {
          await booted(app);
          const invoke = (command, args) => app.evaluate(`(async () => (await import("/bridge.js")).invoke(${JSON.stringify(command)}, ${JSON.stringify(args)}))()`);
          await selectCharacter(app, GEAR.name);
          await open(app, "character", /Every level/, null, "character/leveling");
          const lv = await invoke("leveling", { ch: GEAR.name });
          expectEqual("the fixture character is at the cap, and the cap is a number", [lv.level, lv.cap, lv.atCap], [60, 60, true]);
          const page = await levelingBody(app);
          for (const gone of ["When you reach each level", "Tune the estimate", "Your next hour", "In game", "Rested"]) expectEqual(`${gone} is left out at the cap`, page.titles.includes(gone), false);
          expectEqual("the history stays", page.titles.includes("Every level"), true);
          expectEqual("the strip never says null", /null|undefined|NaN/.test(page.text), false);
          const module = (title) => `[...document.querySelectorAll("#body .lv .mod")].find((m) => m.querySelector("h2")?.textContent.trim() === ${JSON.stringify(title)})`;
          const zoneLevels = await app.evaluate(`[...(${module("Zones while leveling")}?.querySelectorAll("tr > td:nth-child(2)") ?? [])].map((c) => c.textContent.trim())`);
          expectEqual("no zone row reaches the cap level", zoneLevels.filter((t) => (t.match(/\d+/g) ?? []).some((n) => Number(n) >= lv.cap)), []);
          const timeText = await app.evaluate(`${module("Where your time goes")}?.textContent ?? ""`);
          expectEqual("the deadliest level is not the cap level", /Deadliest level\s*60\b/.test(timeText), false);
          expectEqual(
            "Where your experience comes from opens on all levels, with no this-level scope",
            await app.evaluate(`[...${module("Where your experience comes from")}.querySelectorAll(".seg button")].map((b) => [b.textContent.trim(), b.getAttribute("aria-pressed")])`),
            [["Last 5 levels", "false"], ["All levels", "true"]],
          );
          for (const mode of ["XP an hour", "Hours a level"]) {
            await app.evaluate(`[...document.querySelectorAll("#body .lv-pace")].map((p) => p.parentElement.querySelector(".seg")).flatMap((s) => [...s.querySelectorAll("button")]).find((b) => b.textContent.trim() === ${JSON.stringify(mode)}).click()`);
            expectEqual(`the Pace chart's ${mode} leaves the cap level out`, await app.evaluate(`[...document.querySelectorAll("#body .lv-pace .lv-hit")].map((r) => r.dataset.tip).filter((t) => t.startsWith("Level ${lv.cap}|"))`), []);
          }
          await shoot(app, "cap");
          expectEqual("exceptions, console errors and failed requests", app.problems, []);
        } finally {
          if ((await app.close().catch(() => null)) === 3) ctx.breach = true;
        }
      },
    },
    {
      lane: "app",
      needs: "the Windows credential store",
      name: "leveling_peers is off before the install registers, then passes the website's answer through, says none for a character it holds nothing of, and errors when the website refuses; the Leveling tab follows each state",
      slow: true,
      async run(ctx) {
        const credential = `Scarlet e2e leveling ${process.pid}`;
        const answer = {
          character: LEVELER.name,
          ruleset: { name: "Normal", hardcore: false },
          class: LEVELER.class,
          level: 18,
          bracket: [10, 19],
          reach: Array.from({ length: 30 }, (_, i) => ({ level: 10 + i, characters: 40, q1: 1000 * (i + 1), median: 1500 * (i + 1), q3: 2100 * (i + 1) })),
          spent: Array.from({ length: 30 }, (_, i) => ({ level: 10 + i, characters: 40, q1: 900 + 40 * i, median: 1300 + 60 * i, q3: 1800 + 90 * i })),
          rates: [
            { key: "xp_h", you: 21400, p10: 9000, p25: 13000, p50: 17000, p75: 21000, p90: 25000, n: 140 },
            { key: "kills_h", you: 190, p10: 80, p25: 120, p50: 150, p75: 180, p90: 220, n: 140 },
            { key: "deaths_h", you: 0.4, p10: 0.1, p25: 0.3, p50: 0.6, p75: 1, p90: 1.6, n: 140 },
            { key: "quests_h", you: 12, p10: 4, p25: 7, p50: 9, p75: 11, p90: 14, n: 140 },
          ],
          peers: [
            { key: "level_h", value: 6.1, percent: 58, n: 140 },
            { key: "deaths_h", value: 0.4, percent: 71, n: 140 },
          ],
          zones: [
            { zoneId: 1429, zone: "Elwynn Forest", bracket: [10, 19], characters: 31, q1: 15000, median: 19000, q3: 23000 },
            { zoneId: 1436, zone: "Westfall", bracket: [10, 19], characters: 28, q1: 14000, median: 18000, q3: 22000 },
            { zoneId: 1433, zone: "Redridge Mountains", bracket: [10, 19], characters: 22, q1: 16000, median: 20000, q3: 24000 },
          ],
          boards: [{ level: 40, place: 12, total: 480, seconds: 90000 }],
        };
        const levelling = { calls: [], answers: new Map([[LEVELER.name, answer]]) };
        const uploads = await listenUploads({ levelling });
        let site = null;
        try {
          await withLeveler(
            ctx,
            async (app, invoke, s) => {
              site = s;
              const peers = (character) => invoke("leveling_peers", { character });
              expectEqual("before the install registers", await peers(LEVELER.name), { state: "off" });
              expectEqual("no request before the install registers", levelling.calls, []);
              await selectCharacter(app, LEVELER.name);
              await open(app, "character", /When you reach each level/, null, "character/leveling");
              const before = await levelingBody(app);
              expectEqual("the website's figures are left out before the install registers", [before.titles.includes("Against the same class"), /median/.test(before.text)], [false, false]);
              expectEqual("the link prompt is the app's own, shown as it is for the other views", await app.evaluate(`document.querySelector("#body").textContent.includes("Link this app to your account")`), true);
              await shoot(app, "unregistered");
              await invoke("upload_now", {});
              await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.last_sync > 0))()`, "the install is registered", 30000);
              const given = await peers(LEVELER.name);
              expectEqual("the website's answer, as it gave it", [given.state, isDeepStrictEqual(given.peers, answer)], ["peers", true]);
              expectEqual("a character the website holds nothing of", await peers("Other-Person"), { state: "none" });
              expectEqual("both requests were signed", levelling.calls, [{ character: LEVELER.name, signed: true }, { character: "Other-Person", signed: true }]);

              const reopen = async (answered = null) => {
                await open(app, "character", /Level Lane/, null, "character");
                await open(app, "character", /When you reach each level/, null, "character/leveling");
                if (answered) await app.until(`${answered}.test(document.querySelector("#body .lv").textContent)`, `the website's answer reaches the tab: ${answered}`, 30000);
                return levelingBody(app);
              };
              const withPeers = await reopen("/Against the median/");
              expectEqual("the class's section and a class column are there with the website's answer", [withPeers.titles.includes("Against the same class"), withPeers.text.includes("Warrior median"), withPeers.text.includes("Against the median")], [true, true, true]);
              const beats = (key) => given.peers.peers.find((p) => p.key === key).percent;
              expectEqual("the share of the class it beats, from the answer", [withPeers.text.includes(`Beats ${beats("level_h")}%`), withPeers.text.includes(`Beats ${beats("deaths_h")}%`)], [true, true]);
              const rate = (key) => given.peers.rates.find((r) => r.key === key);
              expectEqual("each rate against its median", withPeers.text.includes(`${grouped(rate("xp_h").you)} · median ${grouped(rate("xp_h").p50)}`), true);
              expectEqual("the board place", withPeers.text.includes(`Place ${given.peers.boards[0].place} of ${given.peers.boards[0].total}`), true);
              expectEqual("the zones' medians are XP an hour on the zones", [withPeers.text.includes("Peers' XP an hour"), ["19,000", "18,000", "20,000"].every((n) => withPeers.text.includes(n))], [true, true]);
              await shoot(app, "peers");

              levelling.answers.delete(LEVELER.name);
              const none = await reopen("/no figures for this character yet/");
              expectEqual("no figures yet reads plainly", none.text.includes("The website has no figures for this character yet"), true);
              levelling.answers.set(LEVELER.name, { ...answer, ruleset: null, bracket: null, reach: [], spent: [], rates: [], peers: [], zones: [], boards: [] });
              const uncounted = await reopen("/no figures for this character yet/");
              expectEqual(
                "a character with no counted session reads as no figures yet, with no class columns and nothing undefined",
                [uncounted.text.includes("The website has no figures for this character yet"), uncounted.text.includes("Against the median"), uncounted.text.includes("Peers' XP an hour"), /undefined|NaN/.test(uncounted.text)],
                [true, false, false, false],
              );
              levelling.answers.set(LEVELER.name, answer);
              levelling.refuse = 422;
              const down = await peers(LEVELER.name);
              expectEqual("a refused request is an error", down.state, "error");
              expectEqual("the error says what the website said", /Down for now/.test(down.message), true);
              const refused = await reopen("/could not give the figures/");
              expectEqual("the tab says so, and still draws the rest", [refused.text.includes("The website could not give the figures"), refused.titles.includes("Every level")], [true, true]);

              levelling.refuse = 0;
              levelling.delay = 4000;
              const slow = await reopen();
              expectEqual("the tab draws from the local figures before the website answers", [slow.titles.includes("Every level"), slow.titles.includes("When you reach each level"), slow.titles.includes("Against the same class")], [true, true, false]);
              await app.until(`[...document.querySelectorAll("#body .lv .mod > h2")].some((h) => h.textContent.trim() === "Against the same class")`, "the class's section fills in once the website answers", 30000);
              expectEqual("the class column fills in too", (await levelingBody(app)).text.includes("Warrior median"), true);
              levelling.delay = 0;
            },
            { folder: "levelerPeers", server: uploads.url, credential },
          );
        } finally {
          if (site) await forgetIdentity(ctx, site, credential);
          uploads.server.close();
        }
      },
    },
  ];
}
