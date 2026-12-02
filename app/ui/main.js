// Shell: sidebar nav, character filter, store-changed refresh, hash routing.

import { invoke, listen, el, elText, $, num, esc, displayName, state, dayRange, refreshStamps, stampHtml } from "./lib.js";
import { stopToasts } from "./feat-toast.js";
import { openSetup } from "./setup.js";
import { webState } from "./link.js";
import { wireSpotlight } from "./spotlight.js";

const SCROLLBAR_SHOWN_MS = 900;
const scrollbarTimers = new WeakMap();
document.addEventListener(
  "scroll",
  (event) => {
    const box = event.target instanceof Element ? event.target : document.documentElement;
    box.classList.add("scrolling");
    clearTimeout(scrollbarTimers.get(box));
    scrollbarTimers.set(box, setTimeout(() => box.classList.remove("scrolling"), SCROLLBAR_SHOWN_MS));
  },
  { capture: true, passive: true },
);

const VIEWS = {
  sessions: ["Sessions", () => import("./views/sessions.js")],
  feats: ["Feats", () => import("./views/feats.js")],
  plan: ["Next hour", () => import("./views/planner.js")],
  character: ["Character", () => import("./views/character.js")],
  stats: ["Stats", () => import("./views/stats.js")],
  map: ["Map", () => import("./views/map.js")],
  loot: ["Loot", () => import("./views/loot.js")],
  professions: ["Professions", () => import("./views/professions.js")],
  dungeons: ["Dungeons", () => import("./views/dungeons.js")],
  digest: ["Digest", () => import("./views/digest.js")],
  journey: ["Play journey", () => import("./views/journey.js")],
  legacy: ["Legacy", () => import("./views/legacy.js")],
  impact: ["Impact", () => import("./views/impact.js")],
  characters: ["Characters", () => import("./views/roster.js")],
  items: ["Items", () => import("./views/items.js")],
  treasury: ["Treasury", () => import("./views/treasury.js")],
  race: ["Leveling race", () => import("./views/race.js")],
  activity: ["Activity", () => import("./views/activity.js")],
  log: ["Log", () => import("./views/log.js")],
  ledger: ["Ledger", () => import("./views/ledger.js")],
  storage: ["Storage", () => import("./views/storage.js")],
  settings: ["Settings", () => import("./views/settings.js")],
  system: ["Components", () => import("./views/system.js")],
};

const loaded = new Map();
function viewModule(key) {
  let pending = loaded.get(key);
  if (!pending) {
    pending = VIEWS[key][1]();
    pending.catch(() => loaded.delete(key));
    loaded.set(key, pending);
  }
  return pending;
}

const NAV_GROUPS = [
  [
    "Play",
    [
      {
        key: "sessions",
        label: "Sessions",
        tabs: [
          { route: "sessions", label: "Sessions" },
          { route: "digest", label: "Digest" },
          { route: "activity", label: "Activity" },
          { route: "plan", label: "Next hour" },
        ],
      },
      {
        key: "character",
        label: "Character",
        tabs: [
          { route: "character", label: "Overview" },
          { route: "character/class", label: "Class" },
          { route: "character/talents", label: "Talents" },
          { route: "legacy", label: "Legacy" },
          { route: "impact", label: "Impact" },
          { route: "feats", label: "Feats" },
          { route: "stats", label: "Stats" },
        ],
      },
      {
        key: "world",
        label: "World",
        tabs: [
          { route: "map", label: "Map" },
          { route: "dungeons", label: "Dungeons" },
        ],
      },
    ],
  ],
  [
    "Account",
    [
      {
        key: "roster",
        label: "Roster",
        tabs: [
          { route: "characters", label: "Characters" },
          { route: "race", label: "Leveling race" },
        ],
      },
      {
        key: "economy",
        label: "Economy",
        tabs: [
          { route: "treasury", label: "Treasury" },
          { route: "items", label: "Items" },
          { route: "loot", label: "Loot" },
          { route: "professions", label: "Professions" },
        ],
      },
      {
        key: "history",
        label: "History",
        tabs: [
          { route: "ledger", label: "Ledger" },
          { route: "log", label: "Log" },
        ],
      },
    ],
  ],
  [
    "System",
    [
      {
        key: "settings",
        label: "Settings",
        tabs: [
          { route: "settings", label: "General" },
          { route: "storage", label: "Storage" },
          { route: "settings/map", label: "Map" },
          { route: "settings/addon", label: "Addon" },
          { route: "settings/website", label: "Scarletweb.io" },
          { route: "settings/updates", label: "Updates" },
        ],
      },
    ],
  ],
];

const NAV_ICONS = {
  sessions: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7v5.2l3.4 2"/>',
  character: '<circle cx="12" cy="8" r="3.6"/><path d="M4.8 20c.7-4 3.5-6.1 7.2-6.1s6.5 2.1 7.2 6.1"/>',
  world: '<circle cx="12" cy="12" r="8.6"/><path d="m15.6 8.4-2.1 5.1-5.1 2.1 2.1-5.1z"/>',
  roster: '<circle cx="9" cy="8.4" r="3"/><circle cx="17" cy="9.4" r="2.4"/><path d="M3.4 19c.6-3.4 2.9-5.2 5.6-5.2s5 1.8 5.6 5.2M15.4 14.2c2.6-.2 4.5 1.3 5.2 4.2"/>',
  economy: '<circle cx="12" cy="12" r="8.6"/><path d="M12 7.5v9M14.6 9.6c-.5-.9-1.5-1.3-2.6-1.3-1.5 0-2.6.8-2.6 2s1 1.7 2.6 2 2.6.8 2.6 2-1.1 2-2.6 2c-1.1 0-2.1-.4-2.6-1.3"/>',
  history: '<path d="M5 4.5h14v15H5z"/><path d="M5 9.5h14M10 9.5v10M8 13h.01M8 16h.01"/>',
  settings: '<circle cx="12" cy="12" r="3"/><path d="M12 3.5v2.2m0 12.6v2.2M3.5 12h2.2m12.6 0h2.2m-14-6 1.6 1.6m9.8 9.8 1.6 1.6m0-13-1.6 1.6m-9.8 9.8-1.6 1.6"/>',
};

function sectionFor(route) {
  let best = null;
  for (const [, sections] of NAV_GROUPS) {
    for (const section of sections) {
      for (const tab of section.tabs) {
        const hit = route === tab.route || route.startsWith(tab.route + "/");
        if (hit && (!best || tab.route.length > best.tab.route.length)) best = { section, tab };
      }
    }
  }
  return best;
}

let current = "sessions";
let devBuild = false;
const known = (key) => Object.hasOwn(VIEWS, key) && (key !== "system" || devBuild);
let activeMod = null;

// A route is a view key with an optional page after a slash: "settings/updates".
const routeKey = (route) => route.split("/")[0];

const REDIRECTS = {
  overview: () => (state.ch ? "character" : "characters"),
  classpage: () => "character/class",
  talents: () => "character/talents",
  charts: () => "stats",
  timeline: () => "log",
  heatmap: () => "activity",
  data: () => "storage",
  compress: () => "storage",
  addons: () => "storage",
  world: () => "map",
  roster: () => "characters",
  economy: () => "treasury",
  history: () => "ledger",
};

function resolveRoute(route) {
  if (route === "settings/data") return "storage";
  const [key, ...rest] = route.split("/");
  const to = Object.hasOwn(REDIRECTS, key) ? REDIRECTS[key]() : null;
  return to ? [to, ...rest].join("/") : route;
}

const labelOf = (key) => (typeof VIEWS[key][0] === "function" ? VIEWS[key][0]() : VIEWS[key][0]);

function buildNav() {
  const nav = $("#nav");
  for (const [groupName, sections] of NAV_GROUPS) {
    const heading = el("div", "nav-group");
    heading.textContent = groupName;
    nav.appendChild(heading);
    for (const section of sections) {
      const { key } = section;
      const item = el("button", "item");
      item.type = "button";
      item.dataset.key = key;
      const ico = NAV_ICONS[key] ? `<svg class="nav-ico" viewBox="0 0 24 24" aria-hidden="true">${NAV_ICONS[key]}</svg>` : "";
      item.innerHTML = `${ico}<span class="nav-label">${section.label}</span>`;
      item.onclick = () => {
        location.hash = section.tabs[0].route;
      };
      nav.appendChild(item);
    }
  }
  const foot = el("div", "foot");
  foot.id = "foot";
  foot.onclick = (e) => {
    if (e.target.closest(".weblink, .foot-cta-btn, .foot-connected")) location.hash = "settings/website";
  };
  nav.appendChild(foot);
}

let live = null;
let rebuilt = false;

const footRow = (tone, label, sub, title = "") =>
  `<div class="foot-row"${title ? ` title="${esc(title)}"` : ""}><span class="foot-dot ${tone}" aria-hidden="true"></span><span class="foot-text"><b>${label}</b>${sub ? `<small>${sub}</small>` : ""}</span></div>`;

const readStamp = (l) => (l.last_read_at > 0 ? stampHtml(l.last_read_at * 1000) : "");

function gameRow(l, linked) {
  const when = readStamp(l);
  if (l.game_phase === "reading") return footRow("dn pulse", "Getting game data", when || "Reading now");
  if (l.game_phase === "waiting") {
    const sub = `${l.wow_clients} WoW${when ? ` · ${when}` : ""}`;
    return footRow("dn", "Wait for reload/exit", sub, "Scarlet reads the game's data when WoW reloads or closes.");
  }
  if (l.last_read_at > 0) return footRow("up", "Game data ready", when);
  return footRow("dim", linked ? "No game data yet" : "Waiting for WoW", "");
}

function uploadRow(l) {
  const when = l.last_upload_at > 0 ? stampHtml(l.last_upload_at * 1000) : "";
  if (l.upload_phase === "uploading") return footRow("dn pulse", "Uploading…", when || "Sending now");
  if (l.upload_phase === "error") return footRow("err", "Upload failed", when ? `Last ok ${when}` : "Open to retry", l.upload_error ?? "");
  if (when) return footRow("up", "Uploaded", when);
  return footRow("up", "Connected", "Waiting for data");
}

function updateFoot() {
  const st = state.store;
  if (!st) return;
  const meta = `${num(st.events)} ${st.events === 1 ? "event" : "events"} · ${st.chars.length} ${st.chars.length === 1 ? "character" : "characters"}`;
  let html = "";
  if (!live) {
    $("#foot").innerHTML = `<div class="foot-meta">${meta}</div>`;
    return;
  }
  if (live.upload_phase === "checking") {
    html = `<div class="foot-card foot-connected"><button type="button" class="weblink foot-head" title="Settings, Scarletweb.io"><span class="foot-dot dn pulse" aria-hidden="true"></span><span>Scarletweb.io</span><span class="foot-arrow" aria-hidden="true">›</span></button>${gameRow(live, true)}${footRow("dn pulse", "Checking link…", "")}</div>`;
  } else if (live.enabled && live.linked) {
    html = `<div class="foot-card foot-connected"><button type="button" class="weblink foot-head" title="Settings, Scarletweb.io"><span class="foot-dot up" aria-hidden="true"></span><span>Scarletweb.io</span><span class="foot-arrow" aria-hidden="true">›</span></button>${gameRow(live, true)}${uploadRow(live)}</div>`;
  } else {
    const off = !live.enabled;
    const head = footRow(off ? "dim" : "dn", off ? "Uploading is off" : "Not linked", "");
    const cta = `<div class="foot-card foot-cta">${head}<button type="button" class="btn primary foot-cta-btn">Connect Scarletweb.io</button></div>`;
    html = `${cta}<div class="foot-card foot-live-box">${gameRow(live, false)}</div>`;
  }
  $("#foot").innerHTML = `${html}<div class="foot-meta">${meta}</div>`;
}

let liveJson = "";
let liveSeq = 0;

async function refreshLive() {
  const mine = ++liveSeq;
  const next = await invoke("live_status").catch(() => null);
  if (!next || mine !== liveSeq) return;
  const json = JSON.stringify(next);
  if (json === liveJson) return;
  liveJson = json;
  live = next;
  updateFoot();
}

async function refreshWebLine() {
  await webState();
  await refreshLive();
}

window.addEventListener("scarlet:web", refreshWebLine);

window.__nav = (key) => {
  location.hash = key;
};

function renderViewTabs(match) {
  const tabsEl = $("#viewtabs");
  if (!match || match.section.tabs.length < 2) {
    tabsEl.hidden = true;
    delete tabsEl.dataset.section;
    tabsEl.replaceChildren();
    return;
  }
  tabsEl.hidden = false;
  tabsEl.setAttribute("aria-label", match.section.label);
  if (tabsEl.dataset.section !== match.section.key) {
    tabsEl.dataset.section = match.section.key;
    tabsEl.innerHTML = match.section.tabs
      .map((tab) => `<a href="#${tab.route}" data-tab="${tab.route}">${tab.label}</a>`)
      .join("");
  }
  tabsEl.querySelectorAll("a").forEach((a) => {
    if (a.dataset.tab === match.tab.route) a.setAttribute("aria-current", "page");
    else a.removeAttribute("aria-current");
  });
}

function wireViewTabKeys() {
  $("#viewtabs").addEventListener("keydown", (e) => {
    if (e.altKey || e.ctrlKey || e.metaKey) return;
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    const tabs = [...e.currentTarget.querySelectorAll("a")];
    const at = tabs.indexOf(document.activeElement);
    if (at < 0) return;
    e.preventDefault();
    tabs[(at + step + tabs.length) % tabs.length].focus();
  });
}

// Renders run one at a time, so a view that is still waiting on the app when the user moves on has
// finished drawing before the next one clears the page (else its page lands under the next one's).
// Of the navigations that queue up behind a render, only the last one runs.
let navSeq = 0;
let navTail = Promise.resolve();
function setView() {
  const mine = ++navSeq;
  const run = navTail.then(async () => {
    if (mine !== navSeq) return;
    const asked = (location.hash || "#sessions").slice(1);
    const route = resolveRoute(asked);
    if (route !== asked) history.replaceState(null, "", `#${route}`);
    const [key, ...rest] = route.split("/");
    const sub = rest.length ? rest.join("/") : undefined;
    const next = known(key) ? key : "sessions";
    if (activeMod?.cleanup) activeMod.cleanup();
    current = next;
    activeMod = null;
    if (current !== "feats") stopToasts();
    const match = sectionFor(known(key) ? route : current);
    document.querySelectorAll("#nav .item").forEach((i) => {
      const isActive = i.dataset.key === match?.section.key;
      i.classList.toggle("active", isActive);
      if (isActive) i.setAttribute("aria-current", "page");
      else i.removeAttribute("aria-current");
    });
    $("#pagetitle").textContent = match ? match.section.label : labelOf(current);
    renderViewTabs(match);
    refreshWebLine();
    let body = $("#body");
    if (body.dataset.route !== route) {
      const fresh = body.cloneNode(false);
      fresh.classList.remove("play");
      fresh.dataset.route = route;
      body.replaceWith(fresh);
      body = fresh;
    }
    delete body.dataset.ready;
    try {
      const mod = await viewModule(current);
      activeMod = mod;
      await mod.render(body, known(key) ? sub : undefined);
    } catch (error) {
      const label = labelOf(current);
      console.error(`${label} could not be drawn:`, error);
      const box = el("div", "view-error");
      box.append(elText("p", "view-error-title", `${label} could not be drawn.`), elText("pre", "view-error-text", error?.message ?? String(error)));
      body.replaceChildren(box);
      return;
    }
    body.dataset.ready = "1";
    if (mine === navSeq && current !== "journey") invoke("save_view", { view: known(key) ? route : current });
  });
  navTail = run.catch(() => {});
  return run;
}

async function refreshCharSelector() {
  const sel = $("#char");
  const prev = state.store?.shown_as?.[state.ch] ?? state.ch;
  state.ch = prev;
  sel.innerHTML = `<option value="">All characters</option>`;
  for (const c of state.store?.chars ?? []) {
    sel.insertAdjacentHTML("beforeend", `<option value="${esc(c)}">${esc(displayName(c))}</option>`);
  }
  sel.value = prev ?? "";
}

async function loadState() {
  state.store = await invoke("app_state");
  updateFoot();
}

function headStats() {
  const st = state.store;
  if (!st || !st.events) {
    $("#head-stats").textContent = "";
    return;
  }
  $("#head-stats").textContent = `${num(st.events)} ${st.events === 1 ? "event" : "events"} · ${dayRange(st.first_ms, st.last_ms)}`;
}

function showVersion(info) {
  devBuild = Boolean(info.dev);
  $("#beta").hidden = info.track !== "beta";
  $("#ver").textContent = info.dev ? "dev" : `v${info.version}`;
  const upd = $("#upd");
  rebuilt = info.rebuilt;
  upd.hidden = !info.offered && !rebuilt;
  upd.textContent = rebuilt ? "Restart to update" : info.offered ? `Update ${info.offered.version}` : "";
}

window.addEventListener("scarlet-track", (e) => {
  $("#beta").hidden = e.detail.track !== "beta";
});

async function boot() {
  buildNav();
  wireViewTabKeys();
  const [info, , , s] = await Promise.all([
    invoke("update_info"),
    loadState(),
    refreshLive(),
    invoke("get_settings").then((settings) => {
      const wanted = routeKey(resolveRoute(location.hash ? location.hash.slice(1) : (settings?.last_view ?? "")));
      viewModule(known(wanted) ? wanted : "sessions").catch(() => {});
      return settings;
    }),
  ]);
  showVersion(info);
  const resumed = s?.last_view ? resolveRoute(s.last_view) : "";
  if (!location.hash && known(routeKey(resumed))) history.replaceState(null, "", `#${resumed}`);
  if (s && !s.setup_done) openSetup();
  await refreshCharSelector();
  headStats();
  $("#char").onchange = async (e) => {
    state.ch = e.target.value || null;
    await setView();
  };
  let running = false;
  let again = false;
  const refreshOnce = async () => {
    await loadState();
    headStats();
    await refreshCharSelector();
    if (location.hash.startsWith("#settings") || current === "journey") return;
    if (current === "ledger" && (await activeMod?.refresh?.())) return;
    await setView();
  };
  const refreshAll = async () => {
    if (running) {
      again = true;
      return;
    }
    running = true;
    try {
      do {
        again = false;
        try {
          await refreshOnce();
        } catch (err) {
          console.error(err);
        }
      } while (again);
    } finally {
      running = false;
    }
  };
  await listen("store-changed", refreshAll);

  window.addEventListener("hashchange", setView);
  await setView();
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
      const search = document.querySelector("#body input[placeholder]");
      if (search) {
        e.preventDefault();
        search.focus();
        search.select();
      }
    } else if (e.altKey && e.key === "ArrowLeft") {
      e.preventDefault();
      history.back();
    } else if (e.altKey && e.key === "ArrowRight") {
      e.preventDefault();
      history.forward();
    }
  });

  $("#upd").onclick = () => (rebuilt ? invoke("restart_rebuilt") : (location.hash = "settings/updates"));
  await listen("update-changed", (e) => showVersion(e.payload));
  await wireSpotlight();

  const openRun = async () => {
    const run = await invoke("take_wow_run").catch(() => null);
    if (run) location.hash = `sessions/${run.from}-${run.to}`;
  };
  await listen("wow-run", openRun);
  await openRun();

  await listen("live-status", refreshLive);
  await listen("store-changed", refreshLive);
  refreshWebLine();
  setInterval(refreshLive, 5000);
  setInterval(() => refreshStamps(), 1000);
}

boot().catch((e) => {
  document.getElementById("pagetitle").textContent = "boot: " + (e?.message ?? e);
  document.getElementById("pagetitle").style.color = "#ff2d55";
});
