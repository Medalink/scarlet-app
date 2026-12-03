// Storage: what Scarlet keeps on disk by kind with the clears that are safe, then export and the watcher switch, backups, data health, the lines other addons wrote and the diagnostic file.

import { invoke, el, elText, num, bytes, state, esc, displayName, exactStamp, dayTime, shortDay, stampHtml, makeSwitch, setSwitch } from "../lib.js";
import { renderHealth, renderBackups, renderDiagnostic } from "./datacare.js";

const RECENT_PAGE = 25;
const DATA_GROUPS = ["recorded", "rebuilt", "cache"];

let lastStatus = "";
let lastStatusClass = "status";

const recordings = (n) => `${num(n)} ${n === 1 ? "recording" : "recordings"}`;
const fileCount = (n) => `${num(n)} ${n === 1 ? "file" : "files"}`;

function drawStoreNotes(box, notes) {
  box.innerHTML = "";
  const several = notes.files > 1;
  for (const r of notes.restarts) {
    const which = r.addons ? "addon store" : "store";
    const account = several ? ` (account ${r.account})` : "";
    const line = elText("div", "status", `The game's Scarlet ${which} started over on ${shortDay(r.at * 1000)}; ${recordings(r.read_since)} read since${account}.`);
    line.title = exactStamp(r.at * 1000);
    line.dataset.note = "restart";
    box.appendChild(line);
  }
  if (notes.unreadable > 0) {
    const line = elText("div", "status err", `${recordings(notes.unreadable)} in SavedVariables could not be read.`);
    line.dataset.note = "unreadable";
    box.appendChild(line);
  }
}

function folderBar(title, folder, rows, open) {
  const box = el("div", "st-folder");
  const head = el("div", "st-head");
  head.append(elText("span", "sc-label", title), elText("strong", "st-total", bytes(folder.bytes)), elText("span", "data-path", folder.path));
  if (open) head.append(open);
  const track = el("div", "st-bar");
  for (const r of rows.filter((x) => x.bytes > 0)) {
    const seg = el("i", "st-seg");
    seg.dataset.group = r.group;
    seg.dataset.key = r.key;
    seg.style.flexGrow = String(r.bytes);
    seg.title = `${r.label}: ${bytes(r.bytes)}`;
    track.append(seg);
  }
  box.append(head, track);
  return box;
}

function legend(groups) {
  const key = el("div", "legend");
  for (const g of groups) {
    const item = el("span", "");
    const swatch = el("i", "");
    swatch.dataset.group = g.group;
    item.append(swatch, g.label);
    key.append(item);
  }
  return key;
}

function confirmBar(text, goLabel, noLabel, done, cancel) {
  const bar = el("div", "web-confirm st-confirm");
  const go = elText("button", "btn danger", goLabel);
  go.type = "button";
  go.onclick = done;
  const no = elText("button", "linkbtn", noLabel);
  no.type = "button";
  no.onclick = cancel;
  bar.append(elText("span", "", text.trim()), go, no);
  return bar;
}

function storageRow(row, total, clearIt, redraw, fresh) {
  const box = el("div", "st-item");
  box.dataset.key = row.key;
  const line = el("div", "st-row");
  const share = el("span", "dg-share st-share");
  const fill = el("i", "");
  fill.dataset.group = row.group;
  fill.style.width = `${total > 0 ? Math.max(0, Math.min(100, (row.bytes / total) * 100)) : 0}%`;
  share.append(fill);
  line.append(elText("span", "st-name", row.label), elText("span", "st-size", bytes(row.bytes)), elText("span", "st-files dim", fileCount(row.files)), share);
  const act = el("span", "st-act");
  if (row.clear) {
    const button = elText("button", "btn", row.clear.label);
    button.type = "button";
    button.onclick = async () => {
      button.disabled = true;
      const now = await fresh(row.key);
      if (!now?.clear) return;
      box.append(
        confirmBar(
          `${now.clear.label}? Frees ${bytes(now.clear.frees_bytes)}. ${now.clear.note}`,
          now.clear.label,
          "Cancel",
          () => clearIt(row),
          () => redraw(),
        ),
      );
    };
    act.append(button);
  }
  line.append(act);
  box.append(line);
  return box;
}

async function renderStored(body) {
  body.innerHTML = "";

  const section = el("div", "st-section");
  body.appendChild(section);

  const actions = el("div", "row");
  const exp = el("button", "btn primary", "Export now");
  exp.type = "button";
  const sw = makeSwitch("Export when WoW saves", false);
  const csv = makeSwitch("Write events.csv and scarlet.txt", false);
  actions.append(exp, sw, csv);
  body.appendChild(actions);

  const ask = el("div");
  body.appendChild(ask);

  const status = el("div", lastStatusClass, lastStatus);
  body.appendChild(status);

  const notes = el("div", "store-notes");
  body.appendChild(notes);

  const say = (text, cls) => {
    lastStatus = text;
    lastStatusClass = cls;
    const shown = status.isConnected ? status : document.querySelector("#body .status");
    if (shown) {
      shown.className = cls;
      shown.textContent = text;
    }
  };

  function openData() {
    const open = el("button", "btn", "Open folder");
    open.type = "button";
    open.onclick = () => invoke("open_folder", { which: "data" }).catch((e) => say(String(e), "status err"));
    return open;
  }

  function draw(view) {
    setSwitch(sw, view.watch);
    setSwitch(csv, view.text_exports.on);
    ask.innerHTML = "";
    drawStoreNotes(notes, view.notes);
    section.innerHTML = "";
    const dataRows = view.rows.filter((r) => DATA_GROUPS.includes(r.group));
    const gameRows = view.rows.filter((r) => r.group === "game");
    const bars = el("div", "st-folders");
    bars.append(folderBar("Scarlet data folder", view.data_folder, dataRows, openData()), folderBar("Game folder", view.game_folder, gameRows, null));
    section.append(bars, legend(view.groups));
    const fresh = async (key) => {
      let next;
      try {
        next = await invoke("storage");
      } catch (e) {
        say(String(e), "status err");
        draw(view);
        return null;
      }
      const row = next.rows.find((r) => r.key === key);
      if (row?.clear) return row;
      if (section.isConnected) draw(next);
      say("Nothing to free.", "status ok");
      return null;
    };
    const clearIt = async (row) => {
      say("Deleting…", "status");
      try {
        const next = await invoke("storage_clear", { key: row.key });
        if (section.isConnected) draw(next);
        say(next.freed > 0 ? `Freed ${bytes(next.freed)}.` : "Nothing to free.", "status ok");
      } catch (e) {
        say(String(e), "status err");
        refresh();
      }
    };
    for (const g of view.groups) {
      const rows = view.rows.filter((r) => r.group === g.group);
      const total = DATA_GROUPS.includes(g.group) ? view.data_folder.bytes : view.game_folder.bytes;
      const heading = el("h3", "section-title st-group");
      heading.dataset.group = g.group;
      heading.append(elText("span", "", g.label), elText("span", "", bytes(g.bytes)));
      const list = el("div", "st-list");
      for (const r of rows) list.append(storageRow(r, total, clearIt, () => draw(view), fresh));
      section.append(heading, list);
    }
  }

  async function refresh() {
    draw(await invoke("storage"));
  }

  async function setText(on, remove) {
    ask.innerHTML = "";
    if (remove) say("Deleting…", "status");
    try {
      const next = await invoke("set_text_exports", { on, delete: remove });
      if (section.isConnected) draw(next);
      if (remove) say(next.freed > 0 ? `Freed ${bytes(next.freed)}.` : "Nothing to free.", "status ok");
    } catch (e) {
      say(String(e), "status err");
      refresh();
    }
  }

  exp.onclick = async () => {
    say("Exporting…", "status");
    const [text, cls] = await invoke("compress_export").then(
      (done) => [done, "status ok"],
      (e) => [String(e), "status err"],
    );
    try {
      await refresh();
    } finally {
      say(text, cls);
    }
  };
  csv.onclick = async () => {
    if (!csv.classList.contains("on")) return setText(true, false);
    ask.innerHTML = "";
    let held = 0;
    try {
      held = (await invoke("storage")).text_exports.bytes;
    } catch (e) {
      say(String(e), "status err");
      return;
    }
    if (held === 0) return setText(false, false);
    ask.append(
      confirmBar(
        `Delete events.csv and scarlet.txt? Frees ${bytes(held)}.`,
        "Delete",
        "Keep",
        () => setText(false, true),
        () => setText(false, false),
      ),
    );
  };
  sw.onclick = async () => {
    try {
      const on = await invoke("toggle_watch", { on: !sw.classList.contains("on") });
      setSwitch(sw, on);
      refresh();
    } catch (e) {
      say(String(e), "status err");
    }
  };

  await refresh();
}

function panel(title) {
  const p = el("div", "panel");
  p.innerHTML = `<h3>${title}</h3>`;
  return p;
}

function summary(view) {
  const p = el("div", "panel");
  const rows = view.keys
    .map(
      (k) => `<tr><td>${esc(k.label)}</td><td class="num">${num(k.lines)}</td>
        <td class="dim gap">${stampHtml(k.first_ms)}</td><td class="dim">${stampHtml(k.last_ms)}</td></tr>`,
    )
    .join("");
  const wrap = el("div", "scroll-x");
  const t = el("table");
  t.innerHTML = `<thead><tr><th>Addon</th><th class="num">Lines</th><th class="gap">First seen</th><th>Last seen</th></tr></thead>
    <tbody>${rows}</tbody>`;
  wrap.appendChild(t);
  p.appendChild(wrap);
  return p;
}

function recent(view) {
  const p = panel("Recent lines");
  const pick = el("select");
  pick.setAttribute("aria-label", "Filter by addon");
  pick.innerHTML = `<option value="">All addons</option>${view.keys
    .map((k) => `<option value="${esc(k.key)}">${esc(k.label)}</option>`)
    .join("")}`;
  const wrap = el("div", "scroll-x");
  const t = el("table");
  t.innerHTML = `<thead><tr><th>Time</th><th>Addon</th><th>Character</th><th>Line</th></tr></thead><tbody></tbody>`;
  const tb = t.querySelector("tbody");
  const note = el("div", "dim");
  const newer = el("button", "btn", "Newer");
  newer.type = "button";
  const older = el("button", "btn", "Older");
  older.type = "button";
  const range = el("span", "dim");
  const pager = el("div", "row recent-pager");
  pager.append(newer, range, older);
  let page = 0;
  const draw = () => {
    const hit = view.lines.filter((l) => !pick.value || l.key === pick.value);
    const pages = Math.max(1, Math.ceil(hit.length / RECENT_PAGE));
    page = Math.min(page, pages - 1);
    const start = page * RECENT_PAGE;
    const shown = hit.slice(start, start + RECENT_PAGE);
    tb.innerHTML = shown
      .map(
        (l) => `<tr><td class="dim" title="${exactStamp(l.ms)}">${dayTime(l.ms)}</td><td>${esc(l.label)}</td>
          <td class="dim">${esc(displayName(l.character))}</td><td>${esc(l.text)}</td></tr>`,
      )
      .join("");
    pager.hidden = pages === 1;
    range.textContent = `${num(start + 1)}–${num(start + shown.length)} of ${num(hit.length)}`;
    newer.disabled = page === 0;
    older.disabled = page === pages - 1;
    note.textContent =
      view.total > view.lines.length ? `Showing the newest ${num(view.lines.length)} of ${num(view.total)}.` : "";
  };
  pick.onchange = () => {
    page = 0;
    draw();
  };
  newer.onclick = () => {
    page -= 1;
    draw();
  };
  older.onclick = () => {
    page += 1;
    draw();
  };
  draw();
  wrap.appendChild(t);
  p.append(pick, wrap, pager, note);
  return p;
}

async function renderOther(body) {
  const view = await invoke("addons", { ch: state.ch });
  body.innerHTML = "";
  if (!view.total) return false;
  body.append(el("h3", "section-title", "Lines from other addons"), summary(view), recent(view));
  return true;
}

export async function render(body) {
  body.innerHTML = "";
  const stored = el("div");
  const backups = el("div", "dh-section");
  const health = el("div", "dh-section");
  const other = el("div");
  const diagnostic = el("div", "dh-section");
  body.append(stored, backups, health, other, diagnostic);
  renderDiagnostic(diagnostic);
  await Promise.all([renderStored(stored), renderBackups(backups), renderHealth(health), renderOther(other)]);
}
