// The Impact page checks, run against Upgrade-Bench in an app of their own.

import fs from "node:fs";
import path from "node:path";
import { launch } from "./cdp.mjs";
import { BENCH, writeBench } from "./impact-scenario.mjs";

export function impactChecks({ booted, selectCharacter, open, expectEqual, exportSite, site }) {
  async function withBench(ctx, hash, shows, run) {
    const s = (ctx.benchSite ??= site(path.join(ctx.dir, "bench")));
    if (!fs.existsSync(s.home)) {
      fs.mkdirSync(s.home, { recursive: true });
      writeBench(s.wow);
      expectEqual("exporting the bench fixture", exportSite(ctx, s).code, 0);
      fs.writeFileSync(path.join(s.home, "settings.json"), JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload: { enabled: false, server: ctx.website.url } }));
    }
    const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
    try {
      await booted(app);
      await selectCharacter(app, BENCH.name);
      await open(app, "impact", shows, null, hash);
      await run(app);
    } finally {
      if ((await app.close().catch(() => null)) === 3) ctx.breach = true;
    }
  }

  const rows = (app) =>
    app.evaluate(`[...document.querySelectorAll("#body .im-row")].map((row) => ({
      level: row.querySelector("h3").textContent,
      changes: [...row.querySelectorAll(".im-changes li")].map((li) => [li.dataset.kind, li.textContent]),
      heads: [...row.querySelectorAll("thead th small")].map((s) => s.textContent),
      cells: [...row.querySelectorAll("td.im-cell")].map((td) => [td.dataset.metric, td.dataset.side, td.firstChild.textContent, td.querySelector("small").textContent, td.classList.contains("im-dim")]),
      changed: [...row.querySelectorAll("td.im-change")].map((td) => td.textContent),
    }))`);

  const chip = (app, kind) => app.evaluate(`document.querySelector('#body .im-chips .chip[data-kind="${kind}"]').click()`);

  const moment = (app) =>
    app.evaluate(`(() => {
      const pairs = (selector) => [...document.querySelectorAll(selector)].map((n) => [n.querySelector("dt").textContent, n.querySelector("dd").textContent]);
      return {
        level: document.querySelector("#body .im-moment-head h2").textContent,
        dated: /\\d/.test(document.querySelector("#body .im-moment-head .im-when").textContent),
        picked: document.querySelector("#body .im-pick").textContent,
        gear: [...document.querySelectorAll("#body .im-gear tbody tr")].map((tr) => [tr.dataset.slot, ...[...tr.children].map((td) => td.textContent)]),
        snapshot: pairs("#body .im-snap-sec .im-snap > div"),
        stats: pairs("#body .im-stats-sec .im-snap > div"),
        talents: [...document.querySelectorAll("#body .im-talents-sec .im-tab")].map((tab) => [tab.querySelector("h4").firstChild.textContent, [...tab.querySelectorAll("li")].map((li) => li.textContent)]),
        legacy: [...document.querySelectorAll("#body .im-legacy-sec .im-tab")].map((tab) => [tab.querySelector("h4").textContent, [...tab.querySelectorAll("li")].map((li) => li.textContent)]),
        legacyEmpty: document.querySelector("#body .im-legacy-sec .empty")?.textContent ?? null,
      };
    })()`);

  const pick = async (app, level) => {
    await app.evaluate(`(() => { const input = document.querySelector("#im-level"); input.value = "${level}"; input.dispatchEvent(new Event("input", { bubbles: true })); })()`);
    await app.until(`document.querySelector("#body .im-moment-head h2")?.textContent === "Level ${level}"`, `the moment of level ${level} drawn`);
    return moment(app);
  };

  return [
    {
      lane: "app",
      name: "Impact upgrades: the fights around a merged gear and enchant change and a Legacy rank are medians over the nearest 20, with their counts, and too few fights is greyed",
      slow: true,
      async run(ctx) {
        await withBench(ctx, "impact", /Level 30/, async (app) => {
          expectEqual("the tabs", await app.evaluate(`[...document.querySelectorAll("#body .subnav a")].map((a) => [a.textContent, a.getAttribute("aria-selected")])`), [["Upgrades", "true"], ["Timeline", "false"]]);
          expectEqual(
            "the chips and the milestones each holds",
            await app.evaluate(`[...document.querySelectorAll("#body .im-chips .chip")].map((b) => [b.dataset.kind, b.querySelector(".n").textContent])`),
            [["all", "2"], ["gear", "1"], ["enchant", "1"], ["talents", "0"], ["legacy", "1"]],
          );
          const [legacy, gear] = await rows(app);
          expectEqual("the newest milestone first", [legacy.level, gear.level], ["Level 30", "Level 29"]);
          expectEqual(
            "the two gear changes and the enchant 11 s apart merge into one milestone",
            gear.changes,
            [["gear", "Head: Steel Helm"], ["gear", "Shoulder: Steel Pauldrons"], ["enchant", "Head: enchant 2564; gems Bold Ruby"]],
          );
          expectEqual("the windows hold the nearest 20 fights and span their levels", gear.heads, ["20 fights, level 29", "20 fights, levels 29 to 30"]);
          expectEqual("the medians, with how many fights each is over", gear.cells, [
            ["dps", "before", "109.5", "median of 20 fights", false],
            ["dps", "after", "140.0", "median of 19 fights", false],
            ["ttk", "before", "15.0s", "median of 19 fights", false],
            ["ttk", "after", "12.0s", "median of 20 fights", false],
            ["downtime", "before", "20.0s", "median of 18 fights", false],
            ["downtime", "after", "15.0s", "median of 19 fights", false],
          ]);
          expectEqual("the change in each", gear.changed, ["+27.9%", "−20.0%", "−25.0%"]);
          expectEqual("a Legacy rank is one change", legacy.changes, [["legacy", "Hardy Traveller: rank 0 to 1 of 3"]]);
          expectEqual("its windows end where the neighbouring milestone begins", legacy.heads, ["20 fights, levels 29 to 30", "3 fights, level 30"]);
          expectEqual("three fights after it are greyed", legacy.cells, [
            ["dps", "before", "141.0", "median of 19 fights", false],
            ["dps", "after", "170.0", "median of 3 fights", true],
            ["ttk", "before", "12.0s", "median of 20 fights", false],
            ["ttk", "after", "12.0s", "median of 3 fights", true],
            ["downtime", "before", "15.0s", "median of 19 fights", false],
            ["downtime", "after", "15.0s", "median of 3 fights", true],
          ]);
          expectEqual("no percentage from three fights", legacy.changed, ["too few fights", "too few fights", "too few fights"]);

          await chip(app, "legacy");
          expectEqual("the Legacy chip", (await rows(app)).map((r) => r.level), ["Level 30"]);
          await chip(app, "gear");
          expectEqual("the Gear chip", (await rows(app)).map((r) => r.level), ["Level 29"]);
          await chip(app, "enchant");
          expectEqual("the Enchants chip finds the milestone that holds an enchant", (await rows(app)).map((r) => r.level), ["Level 29"]);
          await chip(app, "talents");
          expectEqual("the Talents chip has nothing to show", [(await rows(app)).length, (await app.evaluate(`document.querySelector("#body .im-list .empty").textContent`))], [0, "No talent changes recorded yet."]);
          await chip(app, "all");
          expectEqual("All shows both again", (await rows(app)).map((r) => r.level), ["Level 30", "Level 29"]);
        });
      },
    },
    {
      lane: "app",
      name: "Impact timeline: the range input picks a level and draws the gear, snapshot, stats, talents and Legacy ranks of that moment",
      slow: true,
      async run(ctx) {
        await withBench(ctx, "impact/timeline", /Level 31/, async (app) => {
          expectEqual(
            "the scrubber spans the levels reached, with ticks at the first, the tens and the last",
            await app.evaluate(`(() => { const i = document.querySelector("#im-level"); return [i.type, i.min, i.max, i.value, i.getAttribute("aria-label"), [...document.querySelectorAll("#body .im-tick")].map((t) => t.textContent)]; })()`),
            ["range", "29", "31", "31", "Level", ["29", "30", "31"]],
          );
          const last = await moment(app);
          expectEqual("the newest level", [last.level, last.picked, last.dated], ["Level 31", "Level 31", true]);
          expectEqual("the gear worn at level 31", last.gear, [
            ["1", "Head", "Steel Helm", "enchant 2564, Bold Ruby"],
            ["3", "Shoulder", "Steel Pauldrons", "—"],
            ["5", "Chest", "Worn Chestplate", "enchant 1891"],
          ]);
          expectEqual("the newest stats", last.stats, [["Attack power", "150"], ["Crit chance", "7.75%"]]);
          expectEqual("the Legacy rank bought by then", last.legacy, [["Progression", ["Hardy Traveller1/3"]]]);

          const first = await pick(app, 29);
          expectEqual("the label follows the input", [first.level, first.picked], ["Level 29", "Level 29"]);
          expectEqual("the gear worn at level 29, as the first lines of the session set it", first.gear, [
            ["1", "Head", "Rusty Helm", "—"],
            ["5", "Chest", "Worn Chestplate", "enchant 1891"],
          ]);
          expectEqual("the stats of level 29", first.stats, [["Attack power", "120"], ["Crit chance", "5.25%"]]);
          expectEqual("the snapshot of level 29", first.snapshot, [["Strength", "40"], ["Agility", "31"], ["Stamina", "38"], ["Intellect", "20"], ["Spirit", "22"], ["Armor", "300"], ["Health", "500"], ["Power", "100"], ["Item level", "12"]]);
          expectEqual("the talent build of level 29", first.talents, [["Warfare", ["Bench Strike1/3"]], ["Guardianship", ["None taken"]]]);
          expectEqual("no Legacy rank yet", [first.legacy, first.legacyEmpty], [[], "No Legacy ranks bought by then."]);

          const middle = await pick(app, 30);
          expectEqual("the gear worn at level 30", middle.gear[0], ["1", "Head", "Steel Helm", "enchant 2564, Bold Ruby"]);
          expectEqual("the stats of level 30", middle.stats, [["Attack power", "138"], ["Crit chance", "6.50%"]]);
          expectEqual("the snapshot of level 30", middle.snapshot[0], ["Strength", "44"]);
          expectEqual("no Legacy rank before it was bought", middle.legacyEmpty, "No Legacy ranks bought by then.");
        });
      },
    },
  ];
}
