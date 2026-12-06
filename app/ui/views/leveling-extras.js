// Leveling: "Your next hour", "Records and feats", "What Scarlet did not see" and "In game".

import { el, elText, esc, invoke, num, makeSwitch, setSwitch, shortDay, dur } from "../lib.js";
import { hoursText, kv, plain, plainLine, section, seg, note } from "./leveling-kit.js";
import { peerRows } from "./leveling-forecast.js";
import { playTime } from "./overview.js";

const KIND = { zone: "Zone", dungeon: "Dungeon", gathering: "Gathering" };
const FALLBACK_OPTIONS = { bar: true, pace: "hour", ticks: 10, summary: true, danger: false, tooltips: true, remind_food: false, remind_camp: false, camp_when: "gone" };
const PACE = [["quarter", "15 min"], ["hour", "Hour"], ["session", "Session"]];
const TICKS = [["0", "None"], ["4", "4"], ["10", "10"]];
const CAMP_WHEN = [["gone", "Anywhere"], ["near", "Near a campfire"], ["tent", "When I carry a tent"]];

/** "Your next hour": the three places the planner would send this character. */
export function nextHourModule(ctx) {
  const options = (ctx.plan?.options || []).filter((o) => o.xp_per_hour > 0).slice(0, 3);
  if (!options.length) return null;
  const grid = el("div", "lv-picks");
  for (const o of options) {
    const card = el("div", "lv-pick");
    card.append(elText("span", "lv-pick-kind", KIND[o.kind] || o.kind), elText("span", "lv-pick-name", o.name), elText("span", "lv-pick-rate", `${num(o.xp_per_hour)} XP an hour · ${plain(o.characters, "character", "characters")}`));
    if (o.best) {
      const secs = (o.best.end_ms - o.best.start_ms) / 1000;
      card.append(elText("span", "lv-pick-best", `Best run: ${dur(secs)} at ${num(o.best.rate)} XP an hour`));
      const link = elText("a", "linkbtn", "Replay the run ›");
      link.href = "#plan/xp";
      card.append(link);
    }
    grid.append(card);
  }
  return section("w12 first last", "Your next hour", null, grid);
}

function longestWithoutDying(ov) {
  const seen = Object.keys(ov.levels || {}).map(Number).sort((a, b) => a - b);
  let best = 0;
  let run = 0;
  let prev = null;
  for (const n of seen) {
    const l = ov.levels[n];
    run = l.complete && !l.dd && prev === n - 1 ? run + 1 : l.complete && !l.dd ? 1 : 0;
    prev = l.complete ? n : null;
    best = Math.max(best, run);
  }
  return best;
}

function fastestHigh(ov) {
  let best = null;
  for (const [n, l] of Object.entries(ov.levels || {})) {
    if (Number(n) < 40 || !l.complete || !l.p) continue;
    if (!best || l.p < best[1]) best = [Number(n), l.p];
  }
  return best;
}

/** "Records and feats": the best hour, the fastest high level, a clean streak, the feats that track leveling and the board place. */
export function recordsModule(ctx) {
  const rec = ctx.goals?.records?.find((r) => r.key === "xp_h");
  const fast = fastestHigh(ctx.ov);
  const clean = longestWithoutDying(ctx.ov);
  const board = peerRows(ctx.peers)?.boards?.find((b) => b.level === 40);
  const rows = [
    ["Best hour of experience", rec ? `${num(rec.value)} · ${shortDay(rec.at)}` : ""],
    ["Fastest level at 40+", fast ? `Level ${fast[0]} in ${hoursText(fast[1])}` : ""],
    ["Levels in a row without dying", clean >= 2 ? num(clean) : ""],
  ];
  for (const f of ctx.feats || []) rows.push([f.name, esc([...new Set([f.tier_name, f.to_next].filter(Boolean))].join(" · ") || f.counted || "")]);
  if (board) rows.push(["Fastest to 40 board", `Place ${num(board.place)} of ${num(board.total)}`]);
  const list = kv(rows);
  return section("w4 first", "Records and feats", null, list.children.length ? list : plainLine("Records appear as you level."));
}

/** "What Scarlet did not see": what the numbers above leave out, from the levels and gaps the recording holds. */
export function unseenModule(ctx, cls) {
  const { ov } = ctx;
  const items = [];
  if (ov.firstLevel > 1) items.push([`Levels 1 to ${ov.firstLevel - 1}`, "Played before Scarlet was recording"]);
  if (ov.gaps) items.push([plain(ov.gaps, "stretch", "stretches") + " of play", `Not recorded${ov.gapSecs ? `, about ${playTime(ov.gapSecs)}` : ""}`]);
  const partial = Object.entries(ov.levels || {})
    .filter(([n, l]) => Number(n) !== ctx.lv.level && !l.complete)
    .map(([n]) => Number(n));
  if (partial.length) items.push([`Level${partial.length === 1 ? "" : "s"} ${partial.join(", ")}`, "Only part of the level was recorded, so its time and pace are marked partial"]);
  const box = section(cls, "What Scarlet did not see");
  if (!items.length) {
    box.append(plainLine(`Every level since ${ov.firstLevel || "the first"} was recorded whole.`));
    return box;
  }
  const ul = el("ul", "lv-gaps");
  for (const [what, why] of items) {
    const li = el("li");
    li.append(elText("span", "", what), elText("b", "", why));
    ul.append(li);
  }
  box.append(ul);
  return box;
}

const pick = (o) => ({ bar: o.bar, pace: o.pace, ticks: o.ticks, summary: o.summary, danger: o.danger, tooltips: o.tooltips, remind_food: o.remind_food ?? false, remind_camp: o.remind_camp ?? false, camp_when: o.camp_when || "gone" });

/** "In game": the addon's experience-bar options, changed here and applied at the next login. */
export function optionsModule(ctx, cls, reload) {
  const reported = ctx.lv.options ? pick(ctx.lv.options) : null;
  const shown = ctx.lv.optionsPending && ctx.chosen ? pick(ctx.chosen) : reported || (ctx.chosen ? pick(ctx.chosen) : FALLBACK_OPTIONS);
  const box = section(cls, "In game");
  box.append(note(ctx.lv.optionsPending ? "Waiting for your next login: the game applies these then." : "Applies at your next /reload or login."));
  const status = el("p", "status err");
  status.hidden = true;
  const current = { ...shown };
  const set = async (key, value, revert) => {
    const was = current[key];
    current[key] = value;
    status.hidden = true;
    try {
      await invoke("leveling_options_set", { opts: { ...current } });
      await reload();
    } catch (e) {
      current[key] = was;
      revert();
      status.textContent = String(e);
      status.hidden = false;
    }
  };
  const flag = (label, key, onchange) => {
    const row = el("div", "lv-opt");
    const sw = makeSwitch(label, shown[key]);
    sw.onclick = () => {
      const was = current[key];
      setSwitch(sw, !was);
      onchange?.(!was);
      set(key, !was, () => {
        setSwitch(sw, was);
        onchange?.(was);
      });
    };
    row.append(sw);
    return row;
  };
  const choice = (label, key, list, value) => {
    const row = el("div", "lv-opt");
    const group = seg(list, String(value), (k) => {
      const was = String(current[key]);
      set(key, key === "ticks" ? Number(k) : k, () => {
        [...group.children].forEach((b, i) => b.setAttribute("aria-pressed", String(list[i][0] === was)));
      });
    });
    row.append(elText("span", "", label), group);
    return row;
  };
  const campWhen = choice("Remind me", "camp_when", CAMP_WHEN, shown.camp_when);
  campWhen.hidden = !shown.remind_camp;
  box.append(
    flag("Experience bar", "bar"),
    choice("Bar pace", "pace", PACE, shown.pace),
    choice("Bar ticks", "ticks", TICKS, shown.ticks),
    flag("Level summary at inns and logout", "summary"),
    flag("Danger warnings for your level", "danger"),
    flag("Kill lines on mob tooltips", "tooltips"),
    flag("Remind me when I have no XP food buff", "remind_food"),
    flag("Remind me when the camp tent's rested top-up is ready", "remind_camp", (on) => {
      campWhen.hidden = !on;
    }),
    campWhen,
    status,
  );
  return box;
}
