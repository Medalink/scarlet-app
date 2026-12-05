// Leveling: the Character page's tab that shows every leveling figure Scarlet has and the tools to tune the estimate.

import { el, invoke, wireTips } from "../lib.js";
import { featsFor } from "./feats.js";
import { createForecast, capStrip } from "./leveling-forecast.js";
import { paceModule } from "./leveling-pace.js";
import { levelsModule, zonesModule } from "./leveling-history.js";
import { sourcesModule, timeModule, restedModule } from "./leveling-sources.js";
import { compareModule, peersModule } from "./leveling-peers.js";
import { nextHourModule, recordsModule, unseenModule, optionsModule } from "./leveling-extras.js";
import { empty } from "./leveling-kit.js";

const FEAT_KEYS = ["summit", "unbroken", "veteran", "companion"];

let drawn = 0;

const sheet = (...mods) => {
  const kept = mods.filter(Boolean);
  if (!kept.length) return null;
  const box = el("div", "sheet lv-sheet");
  box.append(...kept);
  return box;
};

async function loadLocal(name) {
  const [lv, overview, eta, goals, chosen, plan] = await Promise.all([
    invoke("leveling", { ch: name }).catch(() => null),
    invoke("overview", { ch: name }).catch(() => null),
    invoke("leveling_eta", { ch: name, tuning: { window: "all", hoursPerDay: null, spendRested: true, campTent: false, xpFood: false, dropAfk: false } }).catch(() => null),
    invoke("goals", { ch: name }).catch(() => null),
    invoke("leveling_options_get").catch(() => null),
    invoke("plan_view", { ch: name, goal: "xp" }).catch(() => null),
  ]);
  return { name, lv, ov: overview?.ov ?? null, eta, goals, peers: null, chosen, plan, feats: [], view: {} };
}

async function fillFromWebsite(ctx, root, body, still) {
  const [peers, feats] = await Promise.all([
    invoke("leveling_peers", { character: ctx.name }).catch(() => null),
    featsFor(ctx.name, FEAT_KEYS).catch(() => []),
  ]);
  if (!still()) return;
  ctx.peers = peers;
  ctx.feats = feats;
  if ((peers && peers.state !== "off") || feats.length) relayout(ctx, root, body, still);
}

async function relayout(ctx, root, body, still) {
  if (!still() || !root.isConnected) return;
  const focused = document.activeElement;
  if (root.contains(focused) && focused.matches("input, select")) {
    focused.addEventListener("blur", () => setTimeout(() => relayout(ctx, root, body, still), 300), { once: true });
    return;
  }
  const scroller = body.closest("#body") ?? body;
  const top = scroller.scrollTop;
  layout(ctx, root, still);
  await ctx.view.compareDrawn;
  scroller.scrollTop = top;
}

function layout(ctx, root, still) {
  const { lv } = ctx;
  const capped = lv.atCap;
  const parts = [];
  let head;
  if (capped) {
    head = el("section", "week lv-week");
    head.style.setProperty("--n", "3");
    head.innerHTML = capStrip(ctx);
  } else {
    const forecast = createForecast(ctx);
    head = forecast.head;
    parts.push(sheet(forecast.forecast, forecast.tune));
  }
  parts.push(sheet(paceModule(ctx)), sheet(levelsModule(ctx)), sheet(sourcesModule(ctx), timeModule(ctx)));
  parts.push(capped ? sheet(zonesModule(ctx, "w12 first last")) : sheet(restedModule(ctx), zonesModule(ctx, "w8 last")));
  if (!capped) parts.push(sheet(nextHourModule(ctx)));
  const peers = peersModule(ctx, "w5 last");
  parts.push(sheet(compareModule(ctx, peers ? "w7 first" : "w12 first last"), peers));
  parts.push(sheet(recordsModule(ctx), unseenModule(ctx, "w8 last")));
  if (!capped) {
    const reload = async () => {
      const [next, chosen] = await Promise.all([invoke("leveling", { ch: ctx.name }).catch(() => null), invoke("leveling_options_get").catch(() => null)]);
      if (!still()) return;
      if (next) ctx.lv = next;
      ctx.chosen = chosen;
      const live = ctx.view.options;
      if (!live?.isConnected) return;
      const fresh = optionsModule(ctx, "w12 first last", reload);
      live.replaceWith(fresh);
      ctx.view.options = fresh;
    };
    ctx.view.options = optionsModule(ctx, "w12 first last", reload);
    parts.push(sheet(ctx.view.options));
  }
  root.replaceChildren(head, ...parts.filter(Boolean));
}

export async function render(body, name) {
  const mine = ++drawn;
  const root = el("div", "lv");
  const ctx = await loadLocal(name);
  if (mine !== drawn || !body.isConnected) return;
  body.append(root);
  wireTips();
  const { lv, ov } = ctx;
  const seen = ov ? Object.keys(ov.levels || {}).length : 0;
  if (!lv || !ov || (!seen && !lv.levels?.length)) {
    root.append(empty("Scarlet has not recorded any leveling for this character yet."));
    return;
  }
  const still = () => mine === drawn;
  layout(ctx, root, still);
  fillFromWebsite(ctx, root, body, still);
}
