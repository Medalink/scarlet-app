// Data health, backups and the diagnostic file, below the storage section of the Storage view.

import { invoke, listen, el, elText, esc, num, dur, bytes, state, displayName, exactStamp, dayTime, makeSwitch, setSwitch } from "../lib.js";

const EVERY = [1, 2, 7, 14, 30];
const KEEP = [3, 5, 10, 20, 50];
const MIN_MARK_PCT = 0.4;
const BACKING_UP = "Backing up…";

let redrawBackups = null;
let listening = false;

async function listenOnce() {
  if (listening) return;
  listening = true;
  await listen("backup-changed", () => redrawBackups?.());
}

const days = (n) => (n === 1 ? "every day" : `every ${n} days`);

function option(value, label, chosen) {
  const o = elText("option", "", label);
  o.value = String(value);
  o.selected = value === chosen;
  return o;
}

function choices(values, chosen, label) {
  const all = values.includes(chosen) ? values : [...values, chosen].sort((a, b) => a - b);
  return all.map((v) => [v, label(v)]);
}

function select(name, values, chosen, label) {
  const s = el("select");
  s.setAttribute("aria-label", name);
  for (const [v, text] of choices(values, chosen, label)) s.append(option(v, text, chosen));
  return s;
}

function say(status, text, bad = false) {
  status.className = bad ? "status err" : "status ok";
  status.textContent = text;
}

function healthRow(row, from, span) {
  const at = (ms) => ((ms - from) / span) * 100;
  const line = el("div", "dh-row");
  line.dataset.character = row.character;
  const total = `${dur(row.recorded_s)} recorded` + (row.gap_s > 0 ? `, ${dur(row.gap_s)} not recorded` : "");
  const track = el("div", "dh-track");
  for (const [start, end] of row.sessions) {
    const bar = el("i", "dh-rec");
    bar.style.left = `${at(start)}%`;
    bar.style.width = `${Math.max(MIN_MARK_PCT, at(end) - at(start))}%`;
    bar.title = `Recorded ${exactStamp(start)} to ${exactStamp(end)} (${dur((end - start) / 1000)})`;
    track.append(bar);
  }
  for (const g of row.gaps) {
    const mark = el("i", "dh-gap");
    mark.style.left = `${at(g.from_ms)}%`;
    mark.style.width = `${Math.max(MIN_MARK_PCT, at(g.to_ms) - at(g.from_ms))}%`;
    mark.title = `Not recorded ${exactStamp(g.from_ms)} to ${exactStamp(g.to_ms)} (${g.secs > 0 ? dur(g.secs) : "length unknown"})`;
    track.append(mark);
  }
  const name = elText("span", "dh-name", displayName(row.character));
  const note = elText("span", "dh-total", total);
  const gaps = row.gaps.length;
  note.title = gaps ? `${num(gaps)} ${gaps === 1 ? "stretch" : "stretches"} not recorded` : "No unrecorded play found";
  line.append(name, track, note);
  return line;
}

export async function renderHealth(body) {
  const rows = (await invoke("data_health")).filter((r) => !state.ch || r.character === state.ch);
  body.innerHTML = "";
  body.append(el("h3", "section-title", "Data health"));
  if (!rows.length) {
    body.append(elText("div", "empty", "No characters recorded yet."));
    return;
  }
  const starts = rows.map((r) => r.first_ms).filter(Boolean);
  const from = Math.min(...starts);
  const to = Math.max(...rows.map((r) => r.last_ms));
  const span = Math.max(1, to - from);
  const panel = el("div", "panel dh");
  for (const r of rows) panel.append(healthRow(r, from, span));
  const axis = el("div", "dh-axis");
  axis.append(elText("span", "", dayTime(from)), elText("span", "", dayTime(to)));
  const recorded = rows.reduce((a, r) => a + r.recorded_s, 0);
  const missing = rows.reduce((a, r) => a + r.gap_s, 0);
  const gaps = rows.reduce((a, r) => a + r.gaps.length, 0);
  const key = el("div", "legend");
  key.append(el("span", "", `<i class="dh-rec-key"></i>Recorded`), el("span", "", `<i class="dh-gap-key"></i>Not recorded`));
  const totals = elText(
    "div",
    "status dh-sum",
    `${dur(recorded)} recorded across ${num(rows.length)} ${rows.length === 1 ? "character" : "characters"}; ` +
      (gaps ? `${num(gaps)} ${gaps === 1 ? "stretch" : "stretches"} not recorded, ${dur(missing)} in all.` : "no unrecorded play found."),
  );
  panel.append(axis, key, totals);
  body.append(panel);
}

function backupList(items, has) {
  if (!has) return elText("div", "empty", "No backup folder chosen.");
  if (!items.length) return elText("div", "empty", "No backups in this folder yet.");
  const wrap = el("div", "scroll-x");
  const t = el("table");
  t.innerHTML = `<thead><tr><th>Made</th><th>File</th><th class="num">Size</th></tr></thead><tbody>${items
    .map((b) => `<tr data-backup><td title="${exactStamp(b.ms)}">${dayTime(b.ms)}</td><td class="dim">${esc(b.name)}</td><td class="num">${bytes(b.bytes)}</td></tr>`)
    .join("")}</tbody>`;
  wrap.append(t);
  return wrap;
}

export async function renderBackups(body) {
  const status = el("div", "status");
  const failed = el("div", "status");
  const sw = makeSwitch("Back up automatically", false);
  const choose = elText("button", "btn", "Choose folder");
  choose.type = "button";
  const now = elText("button", "btn primary", "Back up now");
  now.type = "button";
  const folder = el("div", "data-folder");
  const where = elText("span", "data-path", "");
  const list = el("div", "dh-list");
  let every = el("select");
  let keep = el("select");

  function draw(view) {
    const b = view.backup;
    where.textContent = b ? b.folder : "Not chosen";
    now.disabled = !b || view.running;
    sw.disabled = !b;
    setSwitch(sw, !!b?.auto);
    const nextEvery = select("How often", EVERY, b?.every_days ?? 1, days);
    const nextKeep = select("How many to keep", KEEP, b?.keep ?? 10, (n) => `keep ${n}`);
    every.replaceWith(nextEvery);
    keep.replaceWith(nextKeep);
    every = nextEvery;
    keep = nextKeep;
    every.disabled = keep.disabled = !b;
    every.onchange = () => change({ everyDays: Number(every.value) });
    keep.onchange = () => change({ keep: Number(keep.value) });
    list.replaceChildren(backupList(view.items, !!b));
    if (view.running) say(status, BACKING_UP);
    else if (!status.textContent || status.textContent === BACKING_UP) say(status, b?.last_ms ? `Last backup ${dayTime(b.last_ms)}.` : "");
    failed.textContent = b?.failure ? `Last automatic backup failed: ${b.failure.message}` : "";
    failed.className = b?.failure ? "status err" : "status";
  }

  async function change(args) {
    try {
      draw(await invoke("backup_set", args));
    } catch (e) {
      say(status, String(e), true);
    }
  }

  choose.onclick = async () => {
    const picked = await invoke("browse_data", { purpose: "backup" });
    if (picked) change({ folder: picked });
  };
  sw.onclick = () => change({ auto: !sw.classList.contains("on") });
  now.onclick = async () => {
    now.disabled = true;
    status.className = "status";
    status.textContent = BACKING_UP;
    try {
      const view = await invoke("backup_now");
      draw(view);
      say(status, `Backed up ${dayTime(view.backup.last_ms)}.`);
    } catch (e) {
      say(status, String(e), true);
      now.disabled = false;
    }
  };

  const actions = el("div", "row");
  actions.append(now, sw, every, keep);
  folder.append(elText("span", "sc-label", "Backup folder"), where, choose);
  body.innerHTML = "";
  body.append(el("h3", "section-title", "Backups"), folder, actions, status, failed, list);
  redrawBackups = async () => {
    if (body.isConnected) draw(await invoke("backup_get"));
  };
  await listenOnce();
  draw(await invoke("backup_get"));
}

export function renderDiagnostic(body) {
  const status = el("div", "status");
  const save = elText("button", "btn", "Save a diagnostic file");
  save.type = "button";
  save.onclick = async () => {
    const picked = await invoke("browse_data", { purpose: "diagnostic" });
    if (!picked) return;
    save.disabled = true;
    status.className = "status";
    status.textContent = "Saving…";
    try {
      say(status, `Saved ${await invoke("diagnostic_save", { folder: picked })}`);
    } catch (e) {
      say(status, String(e), true);
    }
    save.disabled = false;
  };
  const row = el("div", "row");
  row.append(save);
  body.innerHTML = "";
  body.append(el("h3", "section-title", "Diagnostic file"), row, status);
}
