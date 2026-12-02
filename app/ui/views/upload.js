// Settings > Scarletweb.io: the master switch, the connection check, the account link, recent uploads,
// one switch per character and per sharing group, and the removals. Off until the player turns it on.
// #settings/website/log is the full searchable upload log.

import { invoke, el, elText, esc, bytes, num, displayName, makeSwitch, stamp, highlight, tile, tiles, wireTips, state } from "../lib.js";
import { exactStamp } from "../dates.js";
import { CLASS_COLOR } from "../tiers.js";

// What each group holds (docs/DESIGN.md, Sharing groups). Labels come from the app.
const HOLDS = {
  core: "Sessions, levels, the zones you enter, the experience preset, war mode, time played. Always sent while uploading is on.",
  xp: "Experience gains and their sources, rested state, AFK, camps.",
  quests: "Accepts, turn-ins, objectives, rewards, gossip choices, scenarios.",
  combat: "Kills, deaths and their recap, fights, bosses, casts, auras, damage totals.",
  combatlog: "Fights parsed from the game's combat log: who fought, damage and healing totals, deaths, interrupts and dispels. Chat is never read.",
  pvp: "Honor, player kills, battlegrounds, duels.",
  movement: "Path points, distance, flights, mounts, teleports, waypoints.",
  world: "Creatures and objects you met and the map cell you stood in, NPC windows, vignettes.",
  loot: "What you looted and from what, the loot rule, rolls, bag changes.",
  economy: "Money, vendors, the auction house, mail, trades, the bank, currencies.",
  professions: "Skills, crafts, recipes, orders.",
  build: "Stats, gear, talents, spells, action bars, pets.",
  social: "Groups, guild, friends, players seen, chat counts.",
  collections: "Legacy Challenges and points, mounts, pets, reputation, statistics.",
  client: "Client checks, addon list, UI errors, screenshots, pins and their notes, loading screens, client performance, display and input setup, and input counts.",
  errors: "Errors in Scarlet itself and its blocked calls: the file and line, the message, how often, the frames above it. Never local values or another addon's errors.",
  addons: "Lines other addons write through Scarlet.",
  imports: "Earlier sales, purchases, returned auctions and gold history imported from other addons.",
  fishing: "Catches, records and tournament data from The Fishing Log.",
  counts: "Session totals The Fishing Log and ForeverFishing counted, the kills and quest experience of levels RXPGuides finished, the runs ForeverDungeonJournal closed and the boss kills NaowhForever keeps, added to your totals on the website without counting twice. Mastercraft's fishing, herb and ore totals are sent as a check and never added.",
};

const LOCK = `<svg class="web-lock" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 8 0v3"/></svg>`;
const OPEN_LOCK = `<svg class="web-lock" viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="11" width="14" height="9" rx="1.5"/><path d="M8 11V8a4 4 0 0 1 7.5-1.9"/></svg>`;

const sw = (label, on, locked) => makeSwitch(label, on, locked);

const button = (cls, text, onClick) => {
  const b = el("button", cls, esc(text));
  b.type = "button";
  if (onClick) b.onclick = onClick;
  return b;
};

const plural = (n, one, many) => `${num(n)} ${n === 1 ? one : many}`;

const kind = (e) => (e.error ? "failed" : e.parts > 0 ? "sent" : "checked");

const summary = (e) => {
  if (e.error) {
    const text = `Failed: ${String(e.error).replace(/\.$/, "")}`;
    return e.sent > 0 ? `${text} (${bytes(e.sent)} sent)` : text;
  }
  if (!e.parts) return "Up to date";
  return `${plural(e.parts, "part", "parts")} · ${plural(e.sessions, "session", "sessions")}`;
};

const names = (e) => e.characters.map(displayName).join(", ");

const tipText = (e) => {
  const lines = [summary(e)];
  if (e.characters.length) lines.push(names(e));
  if (e.sent) lines.push(bytes(e.sent));
  if (e.repeats) lines.push(`checked ${num(e.repeats + 1)} times`);
  return `${exactStamp(e.at * 1000)}|${lines.join(" · ")}`;
};

const fraction = (e, peak) => (peak > 0 ? Math.max(0.04, e.sent / peak) : 0.04);

const friendlyError = (c) => {
  if (c.code === "install_revoked") return "Scarletweb.io no longer accepts this PC. Turn uploading off and on again to register it again.";
  if (c.code === "clock_skew") return "This PC's clock is off by too much for Scarletweb.io. Set the time to update automatically, then check again.";
  return c.message;
};

function openWeb(say) {
  return button("btn", "Open on Scarletweb.io ↗", async () => {
    try {
      await invoke("open_web_upload_history");
    } catch (e) {
      say(String(e));
    }
  });
}

const classColor = (name) => CLASS_COLOR[state.store?.classes?.[name]] ?? "";

function runRow(e, peak, { query = "", exact = false } = {}) {
  const k = kind(e);
  const row = el("div", `web-run ${k}`);
  row.append(el("span", "web-dot"));
  const main = el("div", "web-run-main");
  const who = el("div", "web-run-who");
  for (const c of e.characters) {
    const badge = el("span", "web-badge");
    badge.innerHTML = query ? highlight(displayName(c), query) : esc(displayName(c));
    const color = classColor(c);
    if (color) badge.style.color = color;
    who.append(badge);
  }
  const text = el("span", "web-run-text");
  text.innerHTML = highlight(summary(e), query);
  who.append(text);
  if (e.repeats) who.append(elText("span", "web-pill", `×${num(e.repeats + 1)}`));
  const bar = el("div", "web-fill");
  bar.append(el("span"));
  bar.firstChild.style.width = `${Math.round(fraction(e, peak) * 100)}%`;
  if (k === "checked") bar.classList.add("quiet");
  main.append(who, bar);
  const side = el("div", "web-run-side");
  side.append(elText("span", "web-bytes", e.sent ? bytes(e.sent) : "—"));
  const when = stamp(e.at * 1000);
  side.append(when);
  if (exact) side.append(elText("span", "web-exact", exactStamp(e.at * 1000)));
  row.append(main, side);
  return row;
}

function chart(entries, peak) {
  const box = el("div", "web-chart");
  const runs = entries.slice(0, 20).reverse();
  for (const e of runs) {
    const k = kind(e);
    const bar = el("span", `web-bar ${k}`);
    bar.dataset.tip = tipText(e);
    const h = k === "checked" ? 8 : Math.round(16 + fraction(e, peak) * 84);
    bar.style.height = `${k === "failed" ? Math.max(h, 36) : h}%`;
    box.append(bar);
  }
  return box;
}

function metrics(v) {
  const newest = v.log[0];
  const state = { sent: "Synced", checked: "Up to date", failed: "Failed" }[kind(newest)];
  const last = tile("Last upload", "", [state]);
  last.querySelector(".sc-num").append(stamp(newest.at * 1000));
  const total = v.characters.reduce((n, c) => n + c.total_sent, 0);
  const sessions = v.characters.reduce((n, c) => n + c.sessions, 0);
  const sent = v.log.filter((e) => kind(e) === "sent").length;
  const failed = v.log.filter((e) => kind(e) === "failed").length;
  const grid = tiles(
    [
      last,
      tile("Total uploaded", bytes(total), [`${plural(sessions, "session", "sessions")} synced`]),
      tile("Recent activity", `${num(sent)} sent`, [failed ? `${plural(failed, "failure", "failures")}` : "No failures"]),
    ],
    3
  );
  grid.classList.add("web-metrics");
  return grid;
}

export async function renderUpload(body) {
  const box = el("div", "web");
  body.appendChild(box);
  wireTips();
  let v = await invoke("upload_get");
  let asking = null; // a group just switched off that the player must answer for
  let confirming = false; // "Delete everything" waits for a second click
  let unlinking = false;
  let unlinkingChar = null;
  let linkAt = 0;
  let linked = v.linked;
  let check = null;
  let checkSeq = 0;
  let checking = false;
  let msg = { cls: "status", text: "" };

  const say = (text, err) => (msg = { cls: err ? "status err" : "status ok", text });
  const fail = (e) => say(String(e), true);

  async function vet({ silent = false } = {}) {
    if (silent && checking) return;
    const mine = ++checkSeq;
    checking = true;
    if (!silent) {
      check = null;
      if (box.isConnected) draw();
    }
    let result;
    try {
      result = await invoke("upload_check");
    } catch (e) {
      result = { state: "error", server: v.server, encrypted: v.encrypted, code: null, message: String(e) };
    }
    if (mine !== checkSeq) return;
    checking = false;
    check = result;
    const prevLinked = linked;
    if (check.state === "connected") linked = check.linked;
    if (check.state === "off") linked = false;
    if (!box.isConnected) return;
    if (silent && prevLinked === linked) {
      const strip = box.querySelector(".web-conn");
      if (strip && !strip.contains(document.activeElement)) strip.replaceWith(connection());
      return;
    }
    draw();
  }

  async function act(fn, { recheck = false } = {}) {
    msg = { cls: "status", text: "" };
    try {
      const r = await fn();
      if (typeof r === "string") say(r);
    } catch (e) {
      fail(e);
    }
    v = await invoke("upload_get");
    if (recheck) return vet();
    draw();
  }

  function connection() {
    const strip = el("div", "web-conn");
    const state = check?.state ?? (v.enabled ? "checking" : "off");
    const line = el("div", "web-conn-line");
    const dot = el("span", `web-dot ${state === "connected" ? "ok" : state === "error" || state === "invalid_server" ? "bad" : state === "checking" ? "wait" : ""}`);
    line.append(dot);
    const text = el("span", "web-conn-text");
    if (state === "checking") text.textContent = "Checking connection…";
    else if (state === "off") text.textContent = "Uploading is off";
    else if (state === "invalid_server") text.textContent = check.problem;
    else if (state === "error") text.textContent = friendlyError(check);
    else {
      text.append(elText("strong", "", "Connected"));
      text.append(` · ${num(check.latency_ms)} ms · ${linked ? "Linked to your account" : "Not linked"}`);
    }
    line.append(text);
    if (state === "connected") line.append(button("linkbtn muted", "Check again", () => vet()));
    if (state === "error") line.append(button("linkbtn muted", "Retry check", () => vet()));
    strip.append(line);

    if (!v.problem) {
      const enc = el("div", `web-enc${v.encrypted ? "" : " warn"}`);
      enc.innerHTML = v.encrypted ? LOCK : OPEN_LOCK;
      enc.append(elText("strong", "", v.encrypted ? "Encrypted" : "Unencrypted local address"));
      if (v.encrypted) {
        const dest = v.server === "https://scarletweb.io" ? "Scarletweb.io" : "the website";
        enc.append(elText("span", "", `Uploads are encrypted between this PC and ${dest}.`));
      }
      strip.append(enc);
    }
    return strip;
  }

  function address() {
    if (!v.problem && v.server === "https://scarletweb.io") return null;
    const row = el("div", "web-addr");
    row.append(elText("span", "web-addr-k", "Server"), elText("span", "web-addr-v", v.server));
    if (v.problem) {
      row.append(button("linkbtn muted", "Reset to scarletweb.io", () => act(() => invoke("upload_set_server", { server: "" }), { recheck: true })));
    }
    return row;
  }

  function hero() {
    const h = el("div", "web-hero");
    const top = el("div", "web-top");
    const master = sw("Upload to Scarletweb.io", v.enabled);
    master.onclick = () =>
      act(() => invoke("upload_set_enabled", { on: !v.enabled }), { recheck: true });
    const actions = el("div", "web-actions");
    const now = button("btn primary", v.busy ? "Uploading…" : "Upload now", () => act(() => invoke("upload_now")));
    now.disabled = v.busy || !v.enabled;
    actions.append(now);
    if (linked) {
      actions.append(elText("span", "web-linked", "Linked"));
      const un = button("btn", "Unlink account", () => {
        unlinking = true;
        draw();
      });
      un.disabled = !v.enabled || v.busy;
      actions.append(un);
    } else {
      const link = button("btn", "Link to my account", () =>
        act(async () => {
          const r = await invoke("upload_link");
          linked = r.linked;
          linkAt = Date.now();
          return null;
        })
      );
      link.disabled = !v.enabled;
      actions.append(link);
    }
    top.append(master, actions);
    h.append(top);

    if (unlinking && linked) {
      const bar = el("div", "web-confirm");
      const confirmUnlink = button("btn danger", "Unlink this PC", () => {
        unlinking = false;
        act(async () => {
          const reply = await invoke("upload_unlink_account");
          linked = false;
          return reply;
        }, { recheck: true });
      });
      confirmUnlink.disabled = v.busy;
      bar.append(
        elText("span", "", "Unlink this PC from your Scarletweb.io account and turn uploading off? Data already uploaded stays on your account."),
        confirmUnlink,
        button("linkbtn", "Cancel", () => {
          unlinking = false;
          draw();
        })
      );
      h.append(bar);
    }

    h.append(connection());
    const addr = address();
    if (addr) h.append(addr);

    const linkCode = v.link_code && Date.now() - linkAt < 10 * 60 * 1000 ? v.link_code : "";
    if (linkCode && !linked) {
      const card = el("div", "linkcode");
      const code = elText("div", "code", linkCode);
      const copy = button("btn", "Copy", async () => {
        try {
          await navigator.clipboard.writeText(linkCode);
          copy.textContent = "Copied";
        } catch {
          copy.textContent = "Select and copy";
        }
      });
      const row = el("div", "row");
      row.append(code, copy);
      card.append(el("div", "lab", "Code"), row, el("div", "note", "Type it on the page that opened in your browser."));
      h.append(card);
    }

    const st = el("div", msg.cls, "");
    st.textContent = msg.text || v.error || v.note || "";
    if (!msg.text && v.error) st.className = "status err";
    h.append(st);
    return h;
  }

  function uploads() {
    const sec = el("div", "web-uploads");
    const head = el("div", "web-head");
    head.append(el("h3", "section-title", "Recent uploads"));
    const links = el("div", "web-head-links");
    if (v.log_total > 0) {
      links.append(button("linkbtn", `Full searchable log (${num(v.log_total)}) →`, () => (location.hash = "settings/website/log")));
    }
    if (linked) links.append(openWeb((t) => { say(t, true); draw(); }));
    head.append(links);
    sec.append(head);

    if (!v.log.length) {
      sec.append(el("div", "note", "Nothing uploaded from this PC yet."));
      return sec;
    }
    const peak = Math.max(0, ...v.log.map((e) => e.sent));
    sec.append(metrics(v), chart(v.log, peak));
    const feed = el("div", "web-feed");
    for (const e of v.log.slice(0, 5)) feed.append(runRow(e, peak));
    sec.append(feed);
    if (v.log_total > 5) {
      sec.append(button("linkbtn", `View all ${num(v.log_total)} entries in searchable log →`, () => (location.hash = "settings/website/log")));
    }
    return sec;
  }

  function characters() {
    const sec = el("div", "web-chars-box");
    sec.append(el("h3", "section-title", "Characters"));
    const list = el("div", "web-chars");
    for (const c of v.characters) {
      const row = el("div", "web-char");
      const main = el("div", "web-char-main");
      const s = sw(displayName(c.name), c.on);
      const color = classColor(c.name);
      if (color) s.querySelector(".lab").style.color = color;
      s.onclick = () => act(() => invoke("upload_set_character", { name: c.name, on: !c.on }));
      const line = el("div", "note");
      if (c.last_sync) line.append(stamp(c.last_sync * 1000, "Last upload "), ` · ${plural(c.sessions, "session", "sessions")} · ${bytes(c.total_sent)} total`);
      else line.textContent = "Not uploaded yet";
      main.append(s, line);
      const side = el("div", "web-char-side");
      const state = !c.last_sync && !c.parts ? "Not uploaded" : c.on ? "Synced" : "Paused";
      side.append(elText("span", `web-state ${state === "Synced" ? "ok" : ""}`, state));
      const held = c.last_sync > 0 || c.parts > 0 || c.sessions > 0;
      if (held) {
        const unChar = button("linkbtn muted", "Unlink", () => {
          unlinkingChar = c.name;
          draw();
        });
        unChar.disabled = v.busy || Boolean(v.problem);
        side.append(unChar);
      }
      row.append(main, side);
      if (unlinkingChar === c.name) {
        const bar = el("div", "web-confirm");
        const confirmChar = button("btn danger", "Unlink character", () => {
          unlinkingChar = null;
          act(() => invoke("upload_unlink_character", { name: c.name }));
        });
        confirmChar.disabled = v.busy || Boolean(v.problem);
        bar.append(
          elText("span", "", `Remove ${displayName(c.name)} from Scarletweb.io and turn off uploading for it? Your data in this app stays.`),
          confirmChar,
          button("linkbtn", "Cancel", () => {
            unlinkingChar = null;
            draw();
          })
        );
        row.append(bar);
      }
      list.append(row);
    }
    sec.append(list);
    return sec;
  }

  function groups() {
    const sec = el("div", "web-groups-box");
    sec.append(el("h3", "section-title", "What you share"));
    const grid = el("div", "web-groups");
    for (const g of v.groups) {
      const row = el("div", "web-group");
      const locked = !g.switchable;
      const s = sw(g.label, locked ? true : g.on, locked);
      if (!locked) {
        s.onclick = () => {
          asking = g.on && v.uploaded ? g.key : null;
          act(() => invoke("upload_set_group", { key: g.key, on: !g.on }));
        };
      }
      row.append(s, elText("div", "note", HOLDS[g.key] || ""));
      if (asking === g.key && !g.on) {
        const q = el("div", "note web-ask");
        q.append(`Keep what the website holds for ${g.label}, or remove it? `);
        q.append(
          button("linkbtn", "Keep", () => {
            asking = null;
            draw();
          }),
          button("linkbtn", "Remove", () => {
            const key = g.key;
            asking = null;
            act(() => invoke("upload_remove_group", { key }));
          })
        );
        row.append(q);
      }
      grid.append(row);
    }
    sec.append(grid);
    return sec;
  }

  function danger() {
    const zone = el("div", "web-danger");
    if (confirming) {
      zone.append(
        button("btn danger", "Delete from the website", () => {
          confirming = false;
          act(() => invoke("upload_delete_all"));
        }),
        button("linkbtn", "Cancel", () => {
          confirming = false;
          draw();
        }),
        el("div", "note", "This deletes all uploaded sessions and characters from the website. Your data in this app stays.")
      );
    } else {
      zone.append(
        button("btn danger", "Delete everything I uploaded", () => {
          confirming = true;
          draw();
        })
      );
    }
    return zone;
  }

  function draw() {
    box.innerHTML = "";
    box.append(hero(), uploads());
    if (v.characters.length) box.append(characters());
    box.append(groups(), danger());
  }

  draw();
  vet();
  // While an upload runs, follow it until it ends; while a code is shown, notice when it is confirmed.
  const timer = setInterval(async () => {
    if (!box.isConnected) return clearInterval(timer);
    if (v.link_code && !linked && Date.now() - linkAt < 10 * 60 * 1000) {
      try {
        if (await invoke("upload_linked")) {
          if (!box.isConnected) return clearInterval(timer);
          linked = true;
          say("Linked to your account.");
          draw();
        }
      } catch {
        /* checked again on the next tick */
      }
    }
    if (!v.busy) return;
    v = await invoke("upload_get");
    if (!box.isConnected) return clearInterval(timer);
    draw();
  }, 1500);
  const ping = setInterval(() => {
    if (!box.isConnected) return clearInterval(ping);
    if (!v.enabled || v.problem || document.hidden || check?.state === "error") return;
    vet({ silent: true });
  }, 5000);
}

export async function renderUploadLog(body) {
  const box = el("div", "web web-logview");
  body.appendChild(box);
  wireTips();
  const [all, v] = await Promise.all([invoke("upload_log"), invoke("upload_get")]);
  const linked = v.enabled && v.linked;
  const f = { q: "", status: "all", who: "" };
  const peak = Math.max(0, ...all.map((e) => e.sent));
  const people = [...new Set(all.flatMap((e) => e.characters))].sort();
  const counts = { all: all.length, sent: 0, checked: 0, failed: 0 };
  for (const e of all) counts[kind(e)] += 1;
  const labels = [["all", "All"], ["sent", "Sent"], ["checked", "Up to date"], ["failed", "Failed"]];

  const head = el("div", "web-head");
  const left = el("div", "web-log-title");
  left.append(button("linkbtn", "← Back to Scarletweb.io", () => (location.hash = "settings/website")), el("h3", "section-title", "Upload log"));
  const right = el("div", "web-head-links");
  const status = el("div", "status");
  if (linked) right.append(openWeb((t) => (status.textContent = t)));
  head.append(left, right);

  const bar = el("div", "web-filter");
  const q = el("input");
  q.type = "search";
  q.placeholder = "Search characters, errors, sizes…";
  q.setAttribute("aria-label", "Search the upload log");
  const chips = el("div", "web-chips");
  const pick = el("select");
  pick.setAttribute("aria-label", "Character");
  pick.append(new Option("All characters", ""));
  for (const p of people) pick.append(new Option(displayName(p), p));
  const reset = button("btn", "Reset", () => {
    f.q = "";
    f.status = "all";
    f.who = "";
    q.value = "";
    pick.value = "";
    paint();
  });
  bar.append(q, chips, pick, reset);

  const line = el("div", "note web-summary");
  const list = el("div", "web-feed web-loglist");
  box.append(head, bar, status, line, list);

  const haystack = (e) => [summary(e), names(e), e.characters.join(" "), bytes(e.sent), String(e.sent), exactStamp(e.at * 1000)].join(" ").toLowerCase();

  function paint() {
    chips.replaceChildren(
      ...labels.map(([key, label]) => {
        const c = el("button", `chip${f.status === key ? " active" : ""}`, `${esc(label)}<span class="n">${num(counts[key])}</span>`);
        c.type = "button";
        c.onclick = () => {
          f.status = key;
          paint();
        };
        return c;
      })
    );
    const term = f.q.trim().toLowerCase();
    const rows = all.filter((e) => (f.status === "all" || kind(e) === f.status) && (!f.who || e.characters.includes(f.who)) && (!term || haystack(e).includes(term)));
    const sent = rows.filter((e) => kind(e) === "sent").length;
    line.textContent = `Showing ${num(rows.length)} of ${num(all.length)} runs · ${num(sent)} sent`;
    list.replaceChildren(...(rows.length ? rows.map((e) => runRow(e, peak, { query: f.q, exact: true })) : [el("div", "note", all.length ? "No runs match." : "Nothing uploaded from this PC yet.")]));
  }

  q.oninput = () => {
    f.q = q.value;
    paint();
  };
  pick.onchange = () => {
    f.who = pick.value;
    paint();
  };
  paint();
}
