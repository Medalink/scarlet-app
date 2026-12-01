// The share card spec of each view that offers one: the view's own data as the `{ kind, title, figures, route, ... }`
// that `shareCard` draws. Each builder runs when the button is pressed, never while the view draws.

import { invoke, num, dur } from "./lib.js";
import { shortDay } from "./dates.js";
import { BY_KEY } from "./feats-catalog.js";
import { TIER_NAMES } from "./glyphs.js";
import { momentsOf, claimShots } from "./shots.js";

const SHOT_WINDOW_MS = 16000;
const DEATH_LEAD_SECS = 180;
const DEATH_TRAIL_SECS = 5;
const WEEK_DAYS = 7;
const FIGURES = 4;
const MS = 1000;

const classes = new Map();

/** The class key of character `ch`, from its overview; null when it has none. */
function classOf(ch) {
  if (!classes.has(ch)) {
    classes.set(
      ch,
      invoke("overview", { ch })
        .then((o) => o?.ov?.class ?? null)
        .catch(() => null),
    );
  }
  return classes.get(ch);
}

const routeOf = async (ch, from, to) => {
  const route = await invoke("share_route", { ch, from, to }).catch(() => null);
  return route?.points?.length >= 4 ? route : null;
};

async function shotAt(ch, code, ms) {
  const list = await momentsOf(ch, ms - SHOT_WINDOW_MS, ms + SHOT_WINDOW_MS);
  return claimShots(list, [{ code, ms }])[0]?.file ?? null;
}

/** The first four of `rows` (`[label, value, text]`) whose value is not zero, as card figures. */
const figuresOf = (rows) =>
  rows
    .filter(([, value]) => value)
    .slice(0, FIGURES)
    .map(([label, , text]) => ({ value: text, label }));

const kills = (n) => ["Kills", n, num(n)];

/** Where the session of `recap` was at `at` seconds into it: the stretch of the zone list that holds it. */
function zoneAt(recap, at) {
  let name = recap.zone;
  for (const z of recap.zones ?? []) if (z.at <= at) name = z.name;
  return name;
}

const levelAt = (recap, at) => (recap.levels ?? []).reduce((lv, l) => (l.at <= at ? l.level : lv), recap.level[0]);

function featCrests(recap) {
  const out = [];
  for (const f of recap.feats?.earned ?? []) {
    const cat = BY_KEY.get(f.key);
    if (cat && f.tier) out.push({ glyph: cat.glyph, tier: f.tier, scope: cat.crest, label: `${cat.name}, ${TIER_NAMES[f.tier]}` });
  }
  return out;
}

/** The card of a session recap; `shots` are its `moments`, for a level-up or boss screenshot. */
export async function recapSpec(recap, shots) {
  const c = recap.counters ?? {};
  const span = Math.max(1, recap.end - recap.start);
  const gained = recap.level[1] - recap.level[0];
  const xp = Object.values(recap.xp ?? {}).reduce((a, v) => a + v, 0);
  const wanted = (recap.levels ?? []).map((l) => ({ code: "lv", ms: (recap.start + l.at) * MS }));
  const pick = claimShots(shots.filter((s) => s.file), wanted).find(Boolean) ?? shots.find((s) => s.file && s.moment === "bk");
  return {
    kind: "recap",
    name: recap.character,
    class: recap.class,
    title: recap.title?.text ?? "Session",
    where: recap.zone,
    at: recap.start * MS,
    figures: figuresOf([
      ["Played", recap.played, dur(recap.played)],
      ["Levels gained", gained, `+${gained}`],
      ["Experience", xp, num(xp)],
      kills(c.kills ?? 0),
      ["Quests", c.quests ?? 0, num(c.quests ?? 0)],
      ["Deaths", c.deaths ?? 0, num(c.deaths ?? 0)],
    ]),
    route: recap.route ? { ...recap.route.sheet, levels: (recap.levels ?? []).map((l) => Math.min(1, l.at / span)) } : null,
    crests: featCrests(recap),
    screenshot: pick?.file ?? null,
  };
}

/** The card of a death of `recap`, at `moment.at` seconds in: the last minutes of the route before it. */
export async function deathSpec(recap, moment, nth) {
  const ms = (recap.start + moment.at) * MS;
  const from = Math.max(recap.start, recap.start + moment.at - DEATH_LEAD_SECS) * MS;
  const [route, screenshot] = await Promise.all([routeOf(recap.character, from, ms + DEATH_TRAIL_SECS * MS), shotAt(recap.character, "de", ms)]);
  const deaths = (recap.moments ?? []).filter((m) => m.kind === "death").length;
  return {
    kind: "death",
    name: recap.character,
    class: recap.class,
    title: moment.text,
    where: zoneAt(recap, moment.at),
    at: ms,
    figures: figuresOf([
      ["Level", levelAt(recap, moment.at), String(levelAt(recap, moment.at))],
      ["Into the session", moment.at, dur(moment.at)],
      ["Death this session", nth, `${nth} of ${deaths}`],
    ]),
    route,
    crests: [],
    screenshot,
  };
}

/** The card of a character: its last session's route and what the overview knows of it. `identity` is "Level 23 Gnome Mage". */
export async function overviewSpec(name, ov, identity, played) {
  const last = ov.sessions?.[0];
  const route = last ? await routeOf(name, last.t * MS, (last.t + (last.p || 0)) * MS) : null;
  const levels = Object.values(ov.levels ?? {});
  const total = (key) => levels.reduce((n, l) => n + (l[key] || 0), 0);
  return {
    kind: "overview",
    name,
    class: ov.class,
    title: identity,
    where: ov.zone,
    at: (ov.through || 0) * MS,
    figures: figuresOf([
      ["Level", ov.level, String(ov.level)],
      ["Played", ov.played, played],
      kills(total("k")),
      ["Deaths", total("dd"), num(total("dd"))],
      ["Quests", total("q"), num(total("q"))],
    ]),
    route,
    crests: [],
    screenshot: null,
  };
}

/** The card of reaching level `lv`: the route of the level, from the previous level-up. `l` is its row of the overview. */
export async function levelSpec(name, ov, lv, l, playedText) {
  const at = l.at * MS;
  const next = ov.levels?.[lv + 1]?.at;
  const to = (next ?? l.at + (l.p || 0)) * MS;
  const [route, screenshot] = await Promise.all([at < to ? routeOf(name, at, to) : null, shotAt(name, "lv", at)]);
  return {
    kind: "level",
    name,
    class: ov.class,
    title: `Level ${lv}`,
    where: l.zone,
    at,
    figures: figuresOf([
      ["On this level", l.complete ? l.p : 0, playedText],
      kills(l.k || 0),
      ["Quests", l.q || 0, num(l.q || 0)],
      ["Deaths", l.dd || 0, num(l.dd || 0)],
    ]),
    route,
    crests: [],
    screenshot,
  };
}

/** The card of the fastest complete run `run` of the dungeon called `dungeon`; `shot` is a boss-kill screenshot of it, or null. */
export async function dungeonSpec(name, dungeon, run, shot) {
  const [cls, route] = await Promise.all([classOf(name), routeOf(name, run.start * MS, run.end * MS)]);
  return {
    kind: "dungeon",
    name,
    class: cls,
    title: `Fastest ${dungeon} run`,
    where: dungeon,
    at: run.start * MS,
    figures: figuresOf([
      ["Time", run.secs, dur(run.secs)],
      ["Bosses killed", run.bosses, num(run.bosses)],
      kills(run.kills),
      ["Deaths", run.deaths, num(run.deaths)],
    ]),
    route,
    crests: [],
    screenshot: shot?.file ?? null,
  };
}

/** The card of the week from `from` (ms): `view` is `digest_week`'s answer. */
export async function weekSpec(view, from) {
  const to = new Date(from);
  to.setDate(to.getDate() + WEEK_DAYS);
  const [cls, route] = await Promise.all([classOf(view.name), routeOf(view.name, from, to.getTime())]);
  const n = view.now;
  return {
    kind: "week",
    name: view.name,
    class: cls,
    title: `Week of ${shortDay(from, 0)}`,
    where: "",
    at: 0,
    figures: figuresOf([
      ["Time played", n.secs, dur(n.secs)],
      ["Levels gained", n.levels, `+${n.levels}`],
      kills(n.kills),
      ["Quests", n.quests, num(n.quests)],
      ["Deaths", n.deaths, num(n.deaths)],
    ]),
    route,
    crests: [],
    screenshot: null,
  };
}
