// Settings > Updates and Settings > Addon: the version, the Release or Beta choice, the offered update
// with its notes and the recent releases; and the state of the Scarlet addon in the WoW folder.

import { invoke, el, listen, bytes, makeSwitch, stamp, shortDay } from "../lib.js";
import { webState } from "../link.js";

const day = (iso) => (iso ? shortDay(Date.parse(iso)) : "");

export const label = (info) => (info.dev ? "dev" : info.version);

// The newest draw function; a push from the app redraws whichever Settings page is open.
let redraw = null;
let progress = null;
let statusEl = null;
let listening = false;

const downloading = () =>
  progress ? `Downloading… ${bytes(progress[0])}${progress[1] ? ` of ${bytes(progress[1])}` : ""}` : "Downloading…";

async function listenOnce() {
  if (listening) return;
  listening = true;
  await listen("update-changed", () => redraw?.());
  await listen("addon-progress", (e) => {
    const busy = installing.get(e.payload.folder);
    if (!busy) return;
    busy.label = progressLabel(e.payload);
    if (busy.button?.isConnected) busy.button.textContent = busy.label;
  });
  await listen("update-progress", (e) => {
    progress = e.payload;
    if (statusEl?.isConnected) statusEl.textContent = downloading();
  });
}

function text(tag, cls, value) {
  const e = el(tag, cls);
  e.textContent = value;
  return e;
}

function line(parent, name, value) {
  const row = el("div", "kv");
  row.append(text("span", "k", name), text("span", "v", value));
  parent.appendChild(row);
}

function status(info) {
  const s = el("div", "status");
  if (info.installing) {
    s.textContent = progress
      ? `Downloading… ${bytes(progress[0])}${progress[1] ? ` of ${bytes(progress[1])}` : ""}`
      : "Downloading…";
  } else if (info.checking) {
    s.textContent = "Checking…";
  } else if (info.error) {
    s.className = "status err";
    s.textContent = info.error;
  } else if (info.offered) {
    s.className = "status ok";
    s.textContent = `Version ${info.offered.version} is available.`;
  } else if (!info.enabled) {
    s.textContent = `This is a development build. It does not update itself.${info.latest ? ` The latest ${info.track} is ${info.latest}.` : ""}`;
  } else if (info.latest && info.ahead_of_track) {
    s.textContent = `This build is newer than the latest ${info.track} (${info.latest}). Updates resume with the next ${info.track}.`;
  } else if (info.latest) {
    s.textContent = "This is the newest version.";
  } else if (info.checked_ms) {
    s.textContent = `No ${info.track} has been published yet.`;
  }
  if (info.checked_ms && !info.checking && !info.installing) {
    const checked = text("span", "when", " ");
    checked.append(stamp(info.checked_ms, "Checked "), ".");
    s.append(checked);
  }
  return s;
}

function notesList(parent, info) {
  const d = el("details", "notes-all");
  d.appendChild(text("summary", "", "Recent releases"));
  const list = el("div");
  d.appendChild(list);
  let loaded = false;
  d.ontoggle = async () => {
    if (!d.open || loaded) return;
    loaded = true;
    list.textContent = "Loading…";
    try {
      const notes = await invoke("release_notes");
      list.textContent = "";
      if (!notes.length) list.textContent = "No releases are published yet.";
      for (const n of notes) {
        const h = el("div", "note-head");
        h.append(text("b", "", n.version), text("span", "when", ` ${n.prerelease ? "beta, " : ""}${day(n.date)}`));
        list.append(h, text("pre", "notes", n.body || "No notes."));
      }
    } catch (e) {
      loaded = false;
      list.textContent = String(e);
    }
  };
  parent.appendChild(d);
}

// Folders with an install running: the label on the button, and the button so progress can change it.
const installing = new Map();
// The last failure of a folder, kept until its next try, so a redraw does not lose it.
const failures = new Map();
// The version a folder was at after the player's last install there.
const installed = new Map();

const kb = (n) => bytes(n);
const progressLabel = (p) =>
  p.stage === "write"
    ? "Installing…"
    : p.done
      ? `Downloading… ${kb(p.done)}${p.total ? ` of ${kb(p.total)}` : ""}`
      : "Downloading…";

function feedNote(info) {
  const note = text("span", "when", "");
  if (info.checking) {
    note.textContent = " · Checking…";
  } else if (info.error && info.checked_ms) {
    note.append(" · Check failed ", stamp(info.checked_ms));
    if (info.ok_ms) note.append(", last good ", stamp(info.ok_ms));
  } else if (info.checked_ms) {
    note.append(" · ", stamp(info.checked_ms, "Checked "));
  }
  return note;
}

function updateLink(version, go) {
  const b = el("button", "linkbtn", `Update to ${version}`);
  b.type = "button";
  b.onclick = go;
  return b;
}

async function errorReporting() {
  if ((await webState()).state !== "linked") return "Link to Scarletweb.io to report errors";
  const view = await invoke("upload_get").catch(() => null);
  return view?.groups.some((g) => g.key === "errors" && !g.on) ? "Turn on error reports" : null;
}

function websiteLink(label) {
  const b = el("button", "linkbtn", label);
  b.type = "button";
  b.onclick = () => (location.hash = "settings/website");
  return b;
}

function checksBlock(row, report, update, reporting) {
  const head = el("div", "checks-head");
  head.append(text("b", "", "Checks"), text("span", "when", ""));
  head.lastChild.appendChild(stamp(report.ran_ms, "Ran "));
  row.appendChild(head);
  for (const c of report.checks) {
    const one = el("div", "check");
    const value = text("span", "", c.text);
    if (c.ms) value.appendChild(stamp(c.ms));
    if (c.update && update) value.appendChild(update(c.update));
    if (c.name === "Lua errors" && reporting) value.appendChild(websiteLink(reporting));
    one.append(el("span", `dot ${c.level}`), text("span", "when", c.name), value);
    for (const item of c.items) one.appendChild(text("div", "check-item", item));
    row.appendChild(one);
  }
}

function folderRow(f, track, onChange, info, report, checking, reporting) {
  const trackName = track === "beta" ? "Beta" : "Release";
  const row = el("div", "addon-row");
  const head = el("div", "addon-head");
  head.appendChild(text("b", "", f.name));
  const actions = el("div", "row");
  head.appendChild(actions);
  row.appendChild(head);
  line(row, "Installed", f.installed ? f.installed : f.manager === "missing" ? "Not installed" : "Unknown");
  line(row, `Latest ${trackName}`, f.latest || "Unknown");
  row.lastChild.lastChild.appendChild(feedNote(info));
  if (f.kept_by) line(row, "Managed by", f.kept_by);
  if (f.modified && !report) line(row, "Files", "Modified since the install");
  if (info.error) row.appendChild(text("div", "status err", info.error));
  const filesBad = report?.checks.some((c) => c.name === "Files" && c.level === "bad");
  const err = el("div", "status err");
  err.textContent = failures.get(f.name) || "";
  row.appendChild(err);
  // Shown while the folder still holds the version the player installed here.
  if (installed.get(f.name) === f.installed && f.manager === "ours") {
    row.appendChild(text("div", "status ok", "Type /reload in WoW or restart the game to load it."));
  }

  const run = async (takeover) => {
    failures.delete(f.name);
    installed.delete(f.name);
    err.textContent = "";
    installing.set(f.name, { label: "Downloading…", button: null });
    drawActions();
    try {
      const done = await invoke("addon_install", { folder: f.name, takeover });
      installed.set(f.name, done.folders.find((x) => x.name === f.name)?.installed);
    } catch (e) {
      failures.set(f.name, String(e));
    }
    installing.delete(f.name);
    onChange();
  };

  const button = (name, primary, onclick) => {
    const b = el("button", primary ? "btn primary" : "btn", name);
    b.type = "button";
    b.onclick = onclick;
    return b;
  };

  const go = () => {
    if (installing.has(f.name)) return;
    if (f.takeover) drawActions(true);
    else run(false);
  };

  const drawActions = (confirming = false) => {
    actions.textContent = "";
    const busy = installing.get(f.name);
    if (busy) {
      const b = button(busy.label, true, null);
      b.disabled = true;
      busy.button = b;
      actions.appendChild(b);
      return;
    }
    if (confirming) {
      actions.append(
        text("span", "when", "Scarlet will manage this copy from now on."),
        button("Continue", true, () => run(true)),
        button("Cancel", false, () => drawActions()),
      );
      return;
    }
    if (f.manager !== "missing") {
      const check = button(checking ? "Checking…" : "Run checks", false, () => onChange(true));
      check.disabled = checking;
      actions.appendChild(check);
    }
    if (f.can_install) actions.appendChild(button("Install", true, go));
    if (f.can_update) actions.appendChild(button(`Update to ${f.latest}`, true, go));
    if (f.can_reinstall) actions.appendChild(button(filesBad && !f.can_update ? "Restore files" : "Reinstall", !f.can_update, go));
  };
  drawActions();
  if (report) {
    const block = document.createDocumentFragment();
    checksBlock(block, report, f.can_update ? (version) => updateLink(version, go) : null, reporting);
    row.insertBefore(block, err);
  }
  return row;
}

function addonBlock(parent, a, onChange, info, reports, checking, reporting) {
  const sw = makeSwitch("Keep the addon up to date", a.keep);
  sw.onclick = async () => {
    await invoke("set_keep_addon", { on: !sw.classList.contains("on") });
    onChange();
  };
  parent.appendChild(sw);
  const list = el("div", "addon-list");
  if (a.problem) {
    list.appendChild(text("div", "status", a.problem));
  } else {
    for (const f of a.folders) {
      const report = reports.find((r) => r.folder === f.name);
      list.appendChild(folderRow(f, a.track, onChange, info, report, checking, reporting));
    }
  }
  parent.appendChild(list);
  if (a.last) {
    const s = text("div", a.last_error ? "status err" : "status ok", a.last);
    parent.appendChild(s);
  }
}

// The red lines at the top of General were read when the page opened; the app may have installed the addon since.
export async function refreshProblems() {
  const missing = document.querySelector("#missing");
  if (!missing) return;
  const s = await invoke("get_settings");
  missing.textContent = "";
  for (const p of s.problems) missing.appendChild(text("div", "", p));
  missing.hidden = s.problems.length === 0;
}

export async function watchProblems() {
  await listenOnce();
  redraw = refreshProblems;
}

export async function renderUpdates(body) {
  const box = el("div");
  body.appendChild(box);
  await listenOnce();

  let seq = 0;
  let shownTrack = null;
  const draw = async () => {
    const n = ++seq;
    const info = await invoke("update_info");
    if (!box.isConnected) {
      if (redraw === draw) redraw = null;
      return;
    }
    if (n !== seq) return;
    shownTrack = info.track;
    refreshProblems();
    box.textContent = "";
    line(box, "Version", label(info));

    const track = el("div", "field");
    track.appendChild(text("label", "", "Updates from"));
    const seg = el("div", "seg");
    seg.setAttribute("role", "group");
    seg.setAttribute("aria-label", "Updates from");
    let tail = Promise.resolve();
    const chooseTrack = (key) => {
      shownTrack = key;
      const run = async () => {
        const next = await invoke("set_track", { track: key });
        window.dispatchEvent(new CustomEvent("scarlet-track", { detail: next }));
        draw();
      };
      tail = tail.then(run, run);
    };
    for (const [key, name] of [["release", "Release"], ["beta", "Beta"]]) {
      const b = el("button", "", name);
      b.type = "button";
      b.setAttribute("aria-pressed", String(info.track === key));
      b.onclick = () => {
        if (shownTrack === key) return;
        chooseTrack(key);
      };
      seg.appendChild(b);
    }
    track.appendChild(seg);
    box.appendChild(track);

    const actions = el("div", "row");
    actions.style.marginTop = "14px";
    const check = el("button", "btn", "Check for updates");
    check.type = "button";
    check.disabled = info.checking || info.installing;
    check.onclick = async () => {
      check.disabled = true;
      await invoke("update_check");
      draw();
    };
    actions.appendChild(check);
    if (info.offered) {
      const install = el("button", "btn primary", "Install and restart");
      install.type = "button";
      install.disabled = info.installing;
      install.onclick = async () => {
        install.disabled = true;
        progress = null;
        try {
          await invoke("update_install");
        } catch (e) {
          await draw();
          if (statusEl) {
            statusEl.className = "status err";
            statusEl.textContent = String(e);
          }
        }
      };
      actions.appendChild(install);
    }
    box.appendChild(actions);
    statusEl = status(info);
    box.appendChild(statusEl);

    if (info.offered) {
      box.appendChild(text("div", "note-head", `Changes in ${info.offered.version}`));
      box.appendChild(text("pre", "notes", info.offered.notes || "No notes."));
    }
    notesList(box, info);
  };
  redraw = draw;
  await draw();
}

export async function renderAddon(body) {
  const box = el("div");
  body.appendChild(box);
  await listenOnce();

  let seq = 0;
  let reports = [];
  let reporting = null;
  const paint = (addon, info, checking) => {
    box.textContent = "";
    addonBlock(box, addon, draw, info, reports, checking, reporting);
  };
  const draw = async (refresh = false) => {
    const n = ++seq;
    const [addon, info] = await Promise.all([invoke("addon_status"), invoke("update_info")]);
    if (!box.isConnected) {
      if (redraw === draw) redraw = null;
      return;
    }
    if (n !== seq) return;
    refreshProblems();
    paint(addon, info, true);
    const [checked, reportingNow] = await Promise.all([invoke("addon_checks", { refresh: refresh === true }), errorReporting().catch(() => null)]);
    if (n !== seq || !box.isConnected) return;
    reports = checked;
    reporting = reportingNow;
    paint(addon, info, false);
  };
  redraw = draw;
  await draw();
}
