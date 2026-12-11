// The Gear section checks, run against Gear-Bench and Bare-Bench in apps of their own.

import fs from "node:fs";
import path from "node:path";
import { js, launch } from "./cdp.mjs";
import { BARE, GEAR, GEAR_ITEMS, writeGear } from "./gear-scenario.mjs";

const PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=", "base64");

export function gearChecks({ booted, selectCharacter, open, expectEqual, exportSite, site, listenUploads, sleep }) {
  const settingsOf = (s, upload) => JSON.stringify({ wow: s.wow, data: s.out, watch: false, last_view: "overview", keep_addon: false, open_with_wow: false, upload });

  function prepare(ctx) {
    const s = (ctx.gearSite ??= site(path.join(ctx.dir, "gear")));
    if (!fs.existsSync(s.home)) {
      fs.mkdirSync(s.home, { recursive: true });
      writeGear(s.wow);
      expectEqual("exporting the gear fixture", exportSite(ctx, s).code, 0);
    }
    return s;
  }

  async function withGear(ctx, character, run) {
    const s = prepare(ctx);
    fs.writeFileSync(path.join(s.home, "settings.json"), settingsOf(s, { enabled: false, server: ctx.website.url }));
    const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true });
    try {
      await booted(app);
      await selectCharacter(app, character);
      await open(app, "character", /Gear/, null, "character");
      await app.until(`document.querySelector("#body .gear .gr, #body .gear .empty")`, "the Gear section drawn");
      await run(app);
    } finally {
      if ((await app.close().catch(() => null)) === 3) ctx.breach = true;
    }
  }

  const tiles = (app) =>
    app.evaluate(`[...document.querySelectorAll("#body .gear .gr-slot")].map((t) => ({
      slot: t.dataset.slot,
      column: t.parentElement.classList.contains("gr-left") ? "left" : t.parentElement.classList.contains("gr-right") ? "right" : "weapons",
      empty: t.classList.contains("empty"),
      quality: [...t.classList].find((c) => c.startsWith("gq-")) ?? null,
      name: t.querySelector(".gr-name").textContent,
      color: t.querySelector(".gr-name").style.color,
      sub: t.querySelector(".gr-sub")?.textContent ?? null,
      focusable: t.tabIndex === 0,
      icon: t.querySelector(".gr-ic").classList.contains("loaded"),
    }))`);

  const hover = (app, slot) =>
    app.evaluate(`(() => {
      const t = document.querySelector('#body .gear .gr-slot[data-slot="${slot}"]');
      t.dispatchEvent(new MouseEvent("mouseenter"));
      const tip = document.querySelector("#gr-tip");
      const out = { on: tip.classList.contains("on"), lines: [...tip.querySelectorAll(".gr-tl")].map((l) => l.textContent), first: tip.querySelector(".gr-tl")?.style.color ?? null, describes: t.getAttribute("aria-describedby") };
      t.dispatchEvent(new MouseEvent("mouseleave"));
      out.off = !tip.classList.contains("on");
      return out;
    })()`);

  const focused = (app, slot) =>
    app.evaluate(`(() => {
      const t = document.querySelector('#body .gear .gr-slot[data-slot="${slot}"]');
      t.dispatchEvent(new FocusEvent("focus"));
      const tip = document.querySelector("#gr-tip");
      const out = { on: tip.classList.contains("on"), lines: [...tip.querySelectorAll(".gr-tl")].map((l) => l.textContent) };
      t.dispatchEvent(new FocusEvent("blur"));
      out.off = !tip.classList.contains("on");
      return out;
    })()`);

  const stats = (app) =>
    app.evaluate(`[...document.querySelectorAll("#body .gear .gr-group")].map((g) => [g.dataset.group, [...g.querySelectorAll(".gr-stat")].map((r) => [r.dataset.key, r.querySelector("dt").textContent, r.querySelector("dd").textContent])])`);

  const geometry = (app) =>
    app.evaluate(`(() => {
      const box = (selector) => { const r = document.querySelector(selector).getBoundingClientRect(); return [r.left, r.top, r.right, r.bottom].map(Math.round); };
      const body = document.querySelector("#body");
      const gear = document.querySelector("#body .gear");
      const over = [...gear.querySelectorAll(".gr-slot")].filter((t) => t.getBoundingClientRect().right > gear.getBoundingClientRect().right + 1).length;
      return { left: box(".gr-left"), stats: box(".gr-stats"), right: box(".gr-right"), weapons: box(".gr-weapons"), scrolls: body.scrollWidth > body.clientWidth, over, height: Math.round(gear.getBoundingClientRect().height) };
    })()`);

  const SHOT = (name) => path.join(process.env.GEAR_SHOTS ?? "", name);
  const shoot = async (app, name) => {
    if (!process.env.GEAR_SHOTS) return;
    await app.evaluate(`document.querySelector("#body .gear-sheet").scrollIntoView({ block: "start" })`);
    await app.screenshot(SHOT(name));
    console.log(`gear shot ${name}:`, JSON.stringify(await geometry(app)), await app.evaluate(`[innerWidth, innerHeight, document.documentElement.clientWidth].join("x")`));
  };

  return [
    {
      lane: "app",
      name: "the Gear section draws the slots of the last reading in the game's columns, with quality colours, the enchant and gem line, tooltips and stats, and asks the website for nothing while uploading is off",
      slow: true,
      async run(ctx) {
        await withGear(ctx, GEAR.name, async (app) => {
          const first = await app.evaluate(`document.querySelector("#body .ch-head").nextElementSibling.className`);
          expectEqual("the Gear sheet is the first under the head", first, "sheet gear-sheet");
          const all = await tiles(app);
          const bySlot = Object.fromEntries(all.map((t) => [t.slot, t]));
          expectEqual(
            "the slots of each column in the game's order",
            ["left", "right", "weapons"].map((c) => all.filter((t) => t.column === c).map((t) => Number(t.slot))),
            [[1, 2, 3, 15, 5, 4, 19, 9], [10, 6, 7, 8, 11, 12, 13, 14], [16, 17, 18]],
          );
          expectEqual("empty slots are dim tiles with the slot's name", all.filter((t) => t.empty).map((t) => [t.slot, t.name]), [["3", "Shoulders"], ["4", "Shirt"], ["19", "Tabard"], ["9", "Wrists"], ["10", "Hands"], ["6", "Waist"], ["7", "Legs"], ["8", "Feet"], ["12", "Finger"], ["14", "Trinket"], ["17", "Off hand"], ["18", "Ranged"]]);
          expectEqual("a worn slot: the item named by its tooltip, its quality, its enchant and gem", [bySlot[1].name, bySlot[1].quality, bySlot[1].color, bySlot[1].sub], ["Gladiator Helm of the Wolf", "gq-epic", "var(--q-epic)", "Arcanum of Focus · Bold Ruby"]);
          expectEqual("an item changed in the session shows the new one", bySlot[1].name === "Dented Helm", false);
          expectEqual("a rare pendant with nothing on it", [bySlot[2].name, bySlot[2].quality, bySlot[2].sub], ["Pendant of Stone", "gq-rare", ""]);
          expectEqual("an old short G, then an EN", [bySlot[15].name, bySlot[15].quality, bySlot[15].sub], ["Plain Cloak", "gq-common", "Enchant 849"]);
          expectEqual("a slot a later G emptied", [bySlot[4].empty, bySlot[4].name], [true, "Shirt"]);
          expectEqual("the enchant of a long G and the gem it holds", [bySlot[5].name, bySlot[5].quality, bySlot[5].sub], ["Bonebreaker Chest of the Bear", "gq-uncommon", "Enchant 1891 · Bold Ruby"]);
          expectEqual("an item with no quality line has none", [bySlot[16].quality, bySlot[16].color], ["gq-none", "var(--text)"]);
          expectEqual("a gem a later session's G adds to the ring worn", [bySlot[11].name, bySlot[11].quality, bySlot[11].sub], ["Ring of Wit", "gq-poor", "Bold Ruby"]);
          expectEqual("the second finger and a legendary trinket", [bySlot[12].empty, bySlot[13].quality, bySlot[13].name], [true, "gq-legendary", "Cog Trinket"]);
          expectEqual("worn tiles take the keyboard, empty ones do not", [bySlot[1].focusable, bySlot[5].focusable, bySlot[3].focusable], [true, true, false]);
          expectEqual("no tile has an icon: the install is not registered", all.filter((t) => t.icon).length, 0);

          expectEqual("the tooltip the client gave, in order, the first line in the quality colour", await hover(app, 1), {
            on: true,
            lines: ["Gladiator Helm of the Wolf", "Binds when equipped", "Head", "Plate", "120 Armor", "+14 Stamina", "Enchanted: Arcanum of Focus", "Requires Level 50"],
            first: "var(--q-epic)",
            describes: "gr-tip",
            off: true,
          });
          expectEqual("the tooltip of an item the client gave only the text of", (await hover(app, 13)).lines, ["Use: Spins a cog", "Cooldown 2 min"]);
          expectEqual("a tooltip built from what is known: level, bind, slot, requirement, sell price", (await hover(app, 2)).lines, ["Pendant of Stone", "Item Level 52", "Binds when equipped", "Neck", "Requires level 40", "Sell price: 1g 23s"]);
          expectEqual("with slot, type and an enchant", (await hover(app, 16)).lines, ["Iron Mace", "Item Level 30", "Binds when picked up", "Main hand · Mace", "Requires level 25", "Sell price: 9s"]);
          expectEqual("with only a name and an enchant", (await hover(app, 15)).lines, ["Plain Cloak", "Enchanted: Enchant 849"]);
          expectEqual("keyboard focus opens the same tooltip", await focused(app, 13), { on: true, lines: ["Use: Spins a cog", "Cooldown 2 min"], off: true });

          expectEqual("the stats the game groups, only the keys that have a value, the latest of each", await stats(app), [
            ["base", [["str", "Strength", "120"], ["agi", "Agility", "80"], ["sta", "Stamina", "150"], ["int", "Intellect", "40"], ["spi", "Spirit", "45"], ["armor", "Armor", "2,345"], ["hp", "Health", "4,200"], ["mp", "Power", "100"], ["ilvl", "Item level", "45"]]],
            ["melee", [["ap", "Attack power", "410"], ["crit", "Crit chance", "5.25%"], ["hit", "Hit chance", "3.00%"], ["haste", "Haste", "0.00%"], ["exp", "Expertise", "2"], ["swing", "Swing time", "2.60"]]],
            ["spell", [["sp", "Spell power", "88"], ["scrit", "Crit chance", "1.50%"], ["shit", "Hit chance", "0.00%"], ["shaste", "Haste", "0.00%"], ["regen", "Mana regeneration", "0"]]],
            ["defenses", [["dodge", "Dodge chance", "4.50%"], ["parry", "Parry chance", "5.00%"]]],
            ["resistances", [["rholy", "Holy", "0"], ["rfire", "Fire", "10"], ["rnature", "Nature", "0"], ["rfrost", "Frost", "5"], ["rshadow", "Shadow", "25"], ["rarcane", "Arcane", "0"]]],
          ]);

          const wide = await geometry(app);
          expectEqual("the stats sit between the columns and the weapons under them", [wide.left[2] <= wide.stats[0], wide.stats[2] <= wide.right[0], wide.weapons[1] >= wide.stats[3], wide.weapons[0] >= wide.stats[0] - 1 && wide.weapons[2] <= wide.stats[2] + 1], [true, true, true, true]);
          expectEqual("nothing past the section, no sideways scroll", [wide.over, wide.scrolls], [0, false]);
          await shoot(app, "gear-wide.png");

          await app.viewport(960, 620);
          await sleep(100);
          const narrow = await geometry(app);
          expectEqual("at 960 px the tiles stay inside the section and the page does not scroll sideways", [narrow.over, narrow.scrolls], [0, false]);
          expectEqual("at 960 px the two slot columns sit side by side, the weapons under them and the stats under the weapons", [narrow.left[2] <= narrow.right[0], narrow.weapons[1] >= narrow.left[3], narrow.stats[1] >= narrow.weapons[3]], [true, true, true]);
          await shoot(app, "gear-960.png");

          expectEqual("a request for an item icon: none", ctx.website.seen.filter((r) => r.includes("/item-icons/")), []);
          await sleep(300);
          expectEqual("still none after the tiles had time to ask", ctx.website.seen.filter((r) => r.includes("/item-icons/")), []);
        });
      },
    },
    {
      lane: "app",
      name: "the Gear section of a character with no gear line says so",
      slow: true,
      async run(ctx) {
        await withGear(ctx, BARE.name, async (app) => {
          expectEqual("the empty state", await app.evaluate(`document.querySelector("#body .gear .empty")?.textContent`), "No gear recorded yet.");
          expectEqual("no tile is drawn", await app.evaluate(`document.querySelectorAll("#body .gear .gr-slot").length`), 0);
        });
      },
    },
    {
      lane: "app",
      name: "a registered install fetches each worn item's icon once, draws it, and leaves a tile without one when the website has none",
      slow: true,
      async run(ctx) {
        const s = prepare(ctx);
        const credential = `Scarlet e2e gear ${process.pid}`;
        const uploads = await listenUploads({ itemIcons: new Map([[GEAR_ITEMS.helm, PNG], [GEAR_ITEMS.pendant, PNG]]) });
        fs.writeFileSync(path.join(s.home, "settings.json"), settingsOf(s, { enabled: true, server: uploads.url }));
        const app = await launch({ exe: ctx.exe, home: s.home, reducedMotion: true, env: { SCARLET_UPLOAD_CRED: credential } }).catch((error) => {
          uploads.server.close();
          throw error;
        });
        try {
          await booted(app);
          await selectCharacter(app, GEAR.name);
          await app.evaluate(`(async () => (await import("/bridge.js")).invoke("upload_now"))()`);
          await app.until(`(async () => (await (await import("/bridge.js")).invoke("upload_get")).characters.some((c) => c.name === ${js(GEAR.name)} && c.last_sync > 0))()`, "the character is uploaded and the install registered", 30000);
          await open(app, "character", /Gear/, null, "character");
          await app.until(`document.querySelectorAll("#body .gear .gr-ic.loaded").length === 2`, "the two icons the website has are drawn", 15000);
          const drawn = (await tiles(app)).filter((t) => t.icon).map((t) => t.slot);
          expectEqual("the tiles with an icon", drawn, ["1", "2"]);
          expectEqual("a stored picture on the icon", await app.evaluate(`document.querySelector('#body .gear .gr-slot[data-slot="1"] .gr-ic').style.backgroundImage.startsWith('url("data:image/png;base64,')`), true);
          await open(app, "log", /Event types/, null, "log");
          await open(app, "character", /Gear/, null, "character");
          await sleep(500);
          const worn = [GEAR_ITEMS.helm, GEAR_ITEMS.pendant, GEAR_ITEMS.cloak, GEAR_ITEMS.chest, GEAR_ITEMS.mace, GEAR_ITEMS.ring, GEAR_ITEMS.trinket];
          expectEqual(
            "each worn item's icon asked for once, though the page was drawn twice, and a 404 not asked again",
            uploads.iconCalls.slice().sort(),
            worn.map((id) => `/item-icons/item/${id}.png`).sort(),
          );
        } finally {
          if ((await app.close().catch(() => null)) === 3) ctx.breach = true;
          uploads.server.close();
        }
      },
    },
  ];
}
