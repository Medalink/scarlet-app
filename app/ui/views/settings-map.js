// Settings > Map: live-detail controls and downloads, local map storage breakdown, and how Scarlet maps work.

import { invoke, listen, el, elText, bytes, makeSwitch, setSwitch, stamp } from "../lib.js";
import { openLive, paintLive, closeLive } from "./maplive.js";

const PREVIEW = 6;
const STORMWIND = 1453;
const ON_DISK = ["bundled", "cached", "placed"];
const STATE_LABEL = {
  bundled: "Bundled",
  cached: "Cached",
  placed: "Placed",
  update_ready: "Update ready",
  not_downloaded: "Not downloaded",
};
const FILTERS = [
  ["all", "All", () => true],
  ["disk", "On disk", (z) => ON_DISK.includes(z.state)],
  ["update", "Update ready", (z) => z.state === "update_ready"],
  ["missing", "Not downloaded", (z) => z.state === "not_downloaded"],
];

let cleanup = [];

const INGAME_PHASE = { checking: "Checking", downloading: "Downloading detail", rendering: "Drawing maps", finishing: "Writing files" };

const sum = (rows, key) => rows.reduce((n, r) => n + r[key], 0);
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

function ingameSummary(ig) {
  if (!ig.wow_targets.some((t) => t.writable)) return "No World of Warcraft folder with an AddOns folder is set. Add one in Settings > General.";
  if (!ig.installed_maps) return "Not installed. Install high-res dark maps with toggleable topology and buildings for the Scarlet addon.";
  const base = `${plural(ig.installed_maps, "map", "maps")} installed (${ig.layered_maps} with contour and building layers) · ${bytes(ig.bytes_on_disk)}`;
  return ig.needs_update ? `${base} · Update ready` : base;
}

function teardown() {
  for (const stop of cleanup.splice(0)) {
    try {
      stop();
    } catch {}
  }
}

function button(cls, text, onclick) {
  const b = el("button", cls, "");
  b.type = "button";
  b.textContent = text;
  b.onclick = onclick;
  return b;
}

function sample(rows, count) {
  const groups = ["update_ready", "bundled", "cached", "placed", "not_downloaded"].map((s) => rows.filter((z) => z.state === s));
  const out = [...groups[0]];
  for (let i = 0; out.length < count && groups.some((g) => i < g.length); i++) {
    for (const g of groups.slice(1)) if (i < g.length && out.length < count) out.push(g[i]);
  }
  return out.slice(0, count);
}

export async function renderMapSettings(body) {
  teardown();
  body.innerHTML = "";
  const root = el("div", "sm");
  const top = el("div", "sm-top");
  const machine = el("div", "sm-machine");
  const showcase = el("div", "sm-show");
  root.append(top, machine, showcase);
  body.append(root);

  const ui = { inv: null, filter: "all", continent: "", all: false, confirming: false, cancelling: false, error: "", busy: null, seq: 0, artKey: null, ig: null, igConfirming: false, igCancelling: false, igRestart: false, igError: "" };

  const live = makeSwitch("Download map detail for sharper maps", true);
  live.id = "live-maps";
  let saving = false;
  live.onclick = async () => {
    if (saving) return;
    saving = true;
    const on = !live.classList.contains("on");
    setSwitch(live, on);
    ui.error = "";
    try {
      await invoke("set_live_maps", { on });
      await refresh(false);
    } catch (e) {
      setSwitch(live, !on);
      ui.error = String(e);
      draw();
    } finally {
      saving = false;
    }
  };

  const run = async (work, { refreshOnError = false } = {}) => {
    const mine = ++ui.seq;
    ui.error = "";
    let failed = false;
    try {
      const next = await work();
      if (!root.isConnected) return;
      if (mine === ui.seq) ui.inv = next;
    } catch (e) {
      if (!root.isConnected) return;
      failed = true;
      ui.error = String(e);
    }
    ui.busy = null;
    ui.confirming = false;
    draw();
    if (failed && refreshOnError) {
      await refresh(false, true);
    } else if (!failed) {
      await syncShowcase();
    }
  };

  async function refresh(force, keepError = false) {
    const mine = ++ui.seq;
    try {
      const next = await invoke("map_data_status", { forceRefresh: force });
      if (mine !== ui.seq || !root.isConnected) return;
      ui.inv = next;
      if (next.download.kind !== "running") ui.cancelling = false;
      if (!keepError) ui.error = "";
    } catch (e) {
      if (mine !== ui.seq || !root.isConnected) return;
      ui.error = String(e);
    }
    draw();
    await refreshIngame();
    await syncShowcase();
  }

  const zones = () => ui.inv?.zones ?? [];
  const running = () => ui.inv?.download.kind === "running";

  function hero() {
    const inv = ui.inv;
    const card = el("div", "web-hero sm-hero");
    const head = el("div", "web-top");
    setSwitch(live, inv.live_maps);
    const actions = el("div", "web-actions");
    const need = zones().filter((z) => z.state === "update_ready" || z.state === "not_downloaded");
    const stale = need.filter((z) => z.state === "update_ready");
    const all = button("btn primary", "", () => start(false));
    all.id = "map-dl-all";
    if (!inv.live_maps) {
      all.textContent = "Downloads paused";
      all.disabled = true;
    } else if (!zones().length) {
      all.textContent = "Unavailable";
      all.disabled = true;
    } else if (!need.length) {
      all.textContent = `All ${plural(zones().length, "zone", "zones")} downloaded`;
      all.disabled = true;
    } else {
      all.textContent = `Download all (${need.length} left · ${bytes(sum(need, "bytes"))})`;
      all.disabled = running();
    }
    actions.append(all);
    if (inv.live_maps && stale.length && stale.length < need.length) {
      const update = button("btn", `Update ${plural(stale.length, "zone", "zones")} (${bytes(sum(stale, "bytes"))})`, () => start(true));
      update.id = "map-update-stale";
      update.disabled = running();
      actions.append(update);
    }
    head.append(live, actions);

    const box = el("div", "sm-dl");
    box.id = "map-dl-box";
    box.hidden = !running();
    const label = elText("div", "sm-dl-line", "");
    const bar = el("div", "sm-bar", "<i></i>");
    const cancel = button("linkbtn", ui.cancelling ? "Cancelling…" : "Cancel", () => {
      ui.cancelling = true;
      cancel.disabled = true;
      cancel.textContent = "Cancelling…";
      invoke("cancel_map_detail_download").catch(() => {});
    });
    cancel.disabled = ui.cancelling;
    box.append(label, bar, cancel);
    const paint = () => {
      const d = ui.inv.download;
      box.hidden = d.kind !== "running";
      if (box.hidden) return;
      const pct = d.bytes_total ? Math.min(100, Math.round((d.bytes_done / d.bytes_total) * 100)) : 0;
      label.textContent = `${d.current_zone || "Starting"} · ${pct}% · ${bytes(d.bytes_done)} of ${bytes(d.bytes_total)} · ${d.done} of ${plural(d.total, "zone", "zones")}`;
      bar.firstChild.style.width = `${pct}%`;
    };
    paint();
    ui.paint = paint;

    card.append(head, box, el("hr", "sm-rule"), strip(stale.length));
    return card;
  }

  function strip(stale) {
    const m = ui.inv.manifest;
    const row = el("div", "sm-fresh");
    const dot = el("i", "sm-dot");
    const text = el("span", "sm-fresh-text");
    const add = (cls, label, ...rest) => {
      dot.classList.add(cls);
      text.append(elText("strong", "", label), ...rest);
    };
    if (m.kind === "fresh") {
      if (stale) add("warn", `${plural(stale, "map update", "map updates")} ready`);
      else add("ok", "Manifest current");
      text.append(" · ", stamp(m.checked_ms, "Checked "));
      if (m.next_check_ms > Date.now()) text.append(" · ", stamp(m.next_check_ms, ["Next check ", "Next check "]));
    } else if (m.kind === "offline_cached") {
      add("wait", "Offline");
      if (m.cached_ms) text.append(" · ", stamp(m.cached_ms, "Using list saved "));
      if (m.error) text.append(` · ${m.error}`);
    } else if (m.kind === "paused") {
      add("wait", "Paused while sharper maps is off");
      if (m.cached_ms) text.append(" · ", stamp(m.cached_ms, "List saved "));
    } else {
      add("warn", m.error || "Could not reach website");
    }
    const check = button("btn", "Check now", () => {
      check.disabled = true;
      check.textContent = "Checking…";
      refresh(true);
    });
    check.id = "map-check";
    const open = button("btn", "Open folder", () =>
      invoke("open_folder", { which: "map_detail" }).catch((e) => {
        ui.error = String(e);
        draw();
      })
    );
    open.id = "map-open";
    row.append(dot, text, check, open);
    return row;
  }

  async function start(onlyStale) {
    ui.error = "";
    ui.cancelling = false;
    try {
      await invoke("download_all_map_detail", { onlyStale });
      await refresh(false);
    } catch (e) {
      ui.error = String(e);
      draw();
    }
  }

  async function refreshIngame() {
    try {
      const next = await invoke("ingame_maps_status");
      if (!root.isConnected) return;
      ui.ig = next;
      if (next.state.kind !== "running") ui.igCancelling = false;
    } catch (e) {
      if (!root.isConnected) return;
      ui.igError = String(e);
    }
    draw();
  }

  async function startIngame(force = false) {
    ui.igError = "";
    ui.igRestart = false;
    ui.igCancelling = false;
    try {
      await invoke("install_ingame_maps", { force });
    } catch (e) {
      ui.igError = String(e);
    }
    await refreshIngame();
  }

  async function removeIngame() {
    ui.igError = "";
    ui.igConfirming = false;
    try {
      ui.ig = await invoke("remove_ingame_maps");
      ui.igRestart = false;
    } catch (e) {
      ui.igError = String(e);
    }
    draw();
  }

  function ingame() {
    const ig = ui.ig;
    const card = el("div", "web-hero sm-hero sm-ingame");
    card.id = "ingame-maps";
    const head = el("div", "web-top");
    const words = el("div", "sm-ig-head");
    const summary = elText("div", "sm-ig-sum", ig ? ingameSummary(ig) : "Reading the WoW folders…");
    summary.id = "ingame-summary";
    words.append(elText("div", "sm-ig-title", "In-game Scarlet maps"), summary);
    head.append(words);
    card.append(head);
    if (!ig) return card;

    const writable = ig.wow_targets.some((t) => t.writable);
    const busy = ig.state.kind === "running";
    const actions = el("div", "web-actions");
    const reinstall = Boolean(ig.installed_maps && !ig.needs_update);
    const label = !ig.installed_maps ? "Download and install in-game maps" : ig.needs_update ? "Update in-game maps" : "Reinstall";
    const install = button("btn primary", label, () => startIngame(reinstall));
    install.id = "ingame-install";
    install.disabled = !writable || busy;
    actions.append(install);
    if (ig.installed_maps) {
      const open = button("btn", "Open folder", () =>
        invoke("open_folder", { which: "ingame_maps" }).catch((e) => {
          ui.igError = String(e);
          draw();
        })
      );
      open.id = "ingame-open";
      actions.append(open);
      if (ui.igConfirming) {
        const yes = button("btn danger", "Remove maps", removeIngame);
        yes.id = "ingame-remove-yes";
        actions.append(yes, button("linkbtn", "Keep", () => ((ui.igConfirming = false), draw())));
      } else {
        const remove = button("btn danger", "Remove", () => ((ui.igConfirming = true), draw()));
        remove.id = "ingame-remove";
        remove.disabled = busy;
        actions.append(remove);
      }
    }
    head.append(actions);

    const box = el("div", "sm-dl");
    box.id = "ingame-box";
    const line = elText("div", "sm-dl-line", "");
    const bar = el("div", "sm-bar", "<i></i>");
    const cancel = button("linkbtn", ui.igCancelling ? "Cancelling…" : "Cancel", () => {
      ui.igCancelling = true;
      cancel.disabled = true;
      cancel.textContent = "Cancelling…";
      invoke("cancel_ingame_maps").catch(() => {});
    });
    cancel.id = "ingame-cancel";
    cancel.disabled = ui.igCancelling;
    box.append(line, bar, cancel);
    ui.igPaint = () => {
      const s = ui.ig.state;
      box.hidden = s.kind !== "running";
      if (box.hidden) return;
      const share = s.phase === "downloading" ? (s.bytes_total ? s.bytes_done / s.bytes_total : 0) : s.total ? s.done / s.total : 0;
      const pct = Math.min(100, Math.round(share * 100));
      const count = s.total ? ` · ${s.done} of ${plural(s.total, "map", "maps")}` : "";
      line.textContent = `${INGAME_PHASE[s.phase]}${s.current_zone ? ` · ${s.current_zone}` : ""} · ${pct}%${count}`;
      bar.firstChild.style.width = `${pct}%`;
    };
    ui.igPaint();
    card.append(box);

    if (ui.igConfirming) card.append(elText("div", "sm-confirm", "Delete the in-game maps and their files from the WoW folder? The map detail on this PC stays."));
    if (ui.igRestart && !busy) {
      const note = elText("div", "sm-ig-note", "Restart World of Warcraft once to load the new map files.");
      note.id = "ingame-restart";
      card.append(note);
    }
    for (const t of ig.wow_targets) {
      if (!t.writable) card.append(elText("div", "sm-ig-skip", `${t.path}: ${t.reason}`));
    }
    if (ui.igError) card.append(elText("div", "status err", ui.igError));
    return card;
  }

  function tiles() {
    const inv = ui.inv;
    const b = inv.bundled;
    const bundledBytes = b.sheets_bytes + b.around_bytes + b.dungeon_bytes + b.city_detail_bytes;
    const localBytes = inv.cached.bytes + inv.cached.placed_bytes;
    const totalBytes = bundledBytes + localBytes + inv.legacy_openmap_bytes;
    const ready = zones().filter((z) => ON_DISK.includes(z.state));
    const grid = el("div", "sc-grid sm-tiles");
    const tile = (label, value, sub) => {
      const t = el("div", "sc-tile");
      t.append(elText("span", "sc-label", label), elText("span", "sc-num sc-num-md", value), elText("span", "sc-sub", sub));
      return t;
    };
    const held = (state) => zones().filter((z) => z.state === state).length;
    const diskSub = inv.legacy_openmap_bytes
      ? `${bytes(bundledBytes)} bundled, ${bytes(localBytes)} cached, ${bytes(inv.legacy_openmap_bytes)} old`
      : `${bytes(bundledBytes)} bundled, ${bytes(localBytes)} cached`;
    grid.append(
      tile("On disk", bytes(totalBytes), diskSub),
      tile("Live detail", `${ready.length} / ${zones().length}`, `${held("bundled")} bundled, ${held("cached") + held("placed")} cached`),
      tile("Survey sheets", String(b.sheets_count), "Zones, cities and continents"),
      tile("Dungeon plans", String(b.dungeon_instances), `${plural(b.dungeon_floors, "floor plan", "floor plans")} bundled`)
    );
    return grid;
  }

  function storage() {
    const inv = ui.inv;
    const b = inv.bundled;
    const rows = [
      { label: "Survey sheets and surrounds", size: b.sheets_bytes + b.around_bytes, note: "Bundled", color: "var(--s-0)" },
      { label: "Dungeon and raid floor plans", size: b.dungeon_bytes, note: "Bundled", color: "var(--s-4)" },
      { label: "City live detail", size: b.city_detail_bytes, note: b.city_detail_count ? "Bundled" : "None bundled in this build", color: "var(--s-2)" },
      { label: "Cached zone live detail", size: inv.cached.bytes, note: plural(inv.cached.zones_count, "file", "files"), color: "var(--s-1)", clear: true },
    ];
    if (inv.cached.placed_bytes > 0) {
      rows.push({ label: "Hand-placed detail files", size: inv.cached.placed_bytes, note: plural(inv.cached.placed_count, "file", "files"), color: "var(--s-3)" });
    }
    if (inv.legacy_openmap_bytes > 0) {
      rows.push({ label: "Old OpenMap cache", size: inv.legacy_openmap_bytes, note: "No longer used", color: "var(--warn)", legacy: true });
    }
    const panel = el("div", "sc-panel sm-storage");
    const total = sum(rows, "size");
    if (total) {
      const stack = el("div", "stack");
      for (const r of rows) {
        if (!r.size) continue;
        const seg = el("div");
        seg.style.flex = String(r.size);
        seg.style.background = r.color;
        seg.title = `${r.label} ${bytes(r.size)}`;
        stack.append(seg);
      }
      panel.append(stack);
    }
    const ledger = el("div", "sm-ledger");
    for (const r of rows) {
      const row = el("div", "sm-row");
      if (r.legacy) row.dataset.row = "legacy";
      const dot = el("i", "sm-key");
      dot.style.background = r.color;
      const tail = el("span", "sm-row-tail");
      if (r.clear) {
        if (ui.confirming) {
          const yes = button("btn danger", "Delete cache", () => run(() => invoke("clear_map_detail_cache"), { refreshOnError: true }));
          yes.id = "map-clear-yes";
          tail.append(yes, button("linkbtn", "Keep", () => ((ui.confirming = false), draw())));
        } else {
          const clear = button("btn danger", "Clear cache", () => ((ui.confirming = true), draw()));
          clear.id = "map-clear";
          clear.disabled = !r.size || running();
          tail.append(clear);
        }
      } else if (r.legacy) {
        const remove = button("btn", "Remove", () => run(() => invoke("remove_legacy_openmap_cache")));
        remove.id = "map-legacy-remove";
        tail.append(remove);
      }
      row.append(dot, elText("span", "sm-row-name", r.label), elText("span", "dim", r.note), elText("span", "sm-row-size", bytes(r.size)), tail);
      ledger.append(row);
    }
    if (ui.confirming) ledger.append(elText("div", "sm-confirm", "Delete the downloaded files? Maps stay available and download again when shown."));
    panel.append(ledger);
    return panel;
  }

  function files() {
    const sec = el("div", "sm-files");
    const all = zones();
    const bar = el("div", "sm-filters");
    for (const [key, label, test] of FILTERS) {
      const chip = el("button", `chip${ui.filter === key ? " active" : ""}`, "");
      chip.type = "button";
      chip.append(label, elText("span", "n", String(all.filter(test).length)));
      chip.onclick = () => ((ui.filter = key), (ui.all = false), draw());
      bar.append(chip);
    }
    const names = [...new Set(all.map((z) => z.continent_name))].sort();
    const pick = el("select");
    pick.id = "map-continent";
    pick.setAttribute("aria-label", "Continent");
    pick.append(new Option("All continents", ""), ...names.map((n) => new Option(n, n)));
    pick.value = names.includes(ui.continent) ? ui.continent : "";
    pick.onchange = () => ((ui.continent = pick.value), (ui.all = false), draw());
    bar.append(pick);
    sec.append(bar);

    const test = FILTERS.find((f) => f[0] === ui.filter)[2];
    const listed = all.filter((z) => test(z) && (!ui.continent || z.continent_name === ui.continent));
    if (!listed.length) {
      sec.append(elText("div", "empty", all.length ? "No zones match." : "No zone list yet. Use Check now to fetch it."));
      return sec;
    }
    const ordered = [...listed].sort((a, b) => a.continent_name.localeCompare(b.continent_name) || a.name.localeCompare(b.name));
    const shown = ui.all ? ordered : sample(ordered, PREVIEW);
    const table = el("table", "sm-table");
    table.innerHTML = `<thead><tr><th>Zone</th><th>Continent</th><th>Status</th><th>SHA-256</th><th class="num">Size</th><th></th></tr></thead>`;
    const tb = el("tbody");
    for (const z of shown) {
      const tr = el("tr");
      tr.dataset.zone = String(z.id);
      const cells = [elText("td", "", z.name), elText("td", "dim", z.continent_name)];
      const pill = el("td");
      pill.append(elText("span", `sm-pill sm-${z.state}`, STATE_LABEL[z.state]));
      cells.push(pill, elText("td", "sm-hash", z.sha256_prefix), elText("td", "num", bytes(z.bytes)));
      const act = el("td", "num");
      if (z.state === "not_downloaded" || z.state === "update_ready") {
        const b = button("btn", ui.busy === z.id ? "Downloading…" : z.state === "update_ready" ? "Update" : "Download", () => {
          ui.busy = z.id;
          run(() => invoke("download_map_detail", { map: z.id }));
          draw();
        });
        b.disabled = !ui.inv.live_maps || ui.busy !== null || running();
        act.append(b);
      } else {
        act.append(elText("span", "dim", z.state === "placed" ? "Placed by hand" : "On disk"));
      }
      cells.push(act);
      tr.append(...cells);
      tb.append(tr);
    }
    table.append(tb);
    sec.append(table);
    if (ordered.length > PREVIEW) {
      const more = button("btn", ui.all ? "Show fewer" : `Show all ${ordered.length} listed`, () => ((ui.all = !ui.all), draw()));
      more.style.marginTop = "12px";
      sec.append(more);
    }
    return sec;
  }

  function draw() {
    if (!root.isConnected) return;
    if (!ui.inv) {
      top.replaceChildren(...(ui.error ? [elText("div", "status err", ui.error)] : []));
      return;
    }
    top.replaceChildren(hero(), ingame());
    if (ui.error) top.append(elText("div", "status err", ui.error));
    const path = elText("div", "sm-path", ui.inv.detail_dir);
    path.title = ui.inv.detail_dir;
    machine.replaceChildren(
      elText("h3", "section-title", "On this machine"),
      path,
      tiles(),
      storage(),
      elText("h3", "section-title", "Zone detail files"),
      files()
    );
  }

  let disposeArt = null;
  let artSeq = 0;
  cleanup.push(() => {
    artSeq++;
    disposeArt?.();
    disposeArt = null;
  });

  async function syncShowcase() {
    const sw = zones().find((z) => z.id === STORMWIND);
    const hasStormwindLive = Boolean(sw && ON_DISK.includes(sw.state) && (ui.inv?.live_maps || sw.state !== "cached"));
    const key = hasStormwindLive ? "live" : "sheet";
    if (ui.artKey === key) return;
    ui.artKey = key;
    const mine = ++artSeq;
    disposeArt?.();
    disposeArt = null;
    try {
      const nextDispose = await showArt(showcase, root, hasStormwindLive);
      if (mine !== artSeq || !root.isConnected) {
        nextDispose?.();
        return;
      }
      disposeArt = nextDispose;
    } catch {
      if (mine === artSeq) ui.artKey = null;
    }
  }

  const watch = async (event, handler) => {
    let stop = null;
    stop = await listen(event, (e) => {
      if (!root.isConnected) {
        teardown();
        return;
      }
      handler(e);
    });
    if (!root.isConnected) {
      stop?.();
      return;
    }
    cleanup.push(stop);
  };
  await watch("map-detail-progress", (e) => {
    if (!ui.inv) return;
    ui.inv.download = e.payload;
    ui.paint?.();
  });
  await watch("map-detail-changed", (e) => {
    const p = e.payload;
    if (p?.error) ui.error = p.error;
    else if (p?.failed > 0) ui.error = `Could not download ${plural(p.failed, "zone", "zones")}.`;
    refresh(false, Boolean(p?.error || p?.failed > 0));
  });
  await watch("ingame-maps-progress", (e) => {
    if (!ui.ig) return;
    ui.ig.state = e.payload;
    ui.igPaint?.();
  });
  await watch("ingame-maps-changed", (e) => {
    const p = e.payload;
    ui.igError = p?.error || (p?.failed > 0 ? `Could not install ${plural(p.failed, "map", "maps")}.` : "");
    ui.igRestart = Boolean(p?.installed > 0);
    refreshIngame();
    refresh(false, Boolean(ui.error));
  });

  await refresh(false);
}

async function rawArt(command, args) {
  const raw = await invoke(command, args);
  return raw.byteLength ? raw : null;
}

async function showArt(into, root, allowLive) {
  const urls = [];
  const ac = new AbortController();
  let liveHandle = null;
  let bitmap = null;
  const dispose = () => {
    ac.abort();
    if (liveHandle) {
      closeLive(liveHandle);
      liveHandle = null;
    }
    if (bitmap) {
      bitmap.close();
      bitmap = null;
    }
    urls.splice(0).forEach((u) => URL.revokeObjectURL(u));
  };

  const toUrl = (raw) => {
    if (!raw) return null;
    const url = URL.createObjectURL(new Blob([raw], { type: "image/webp" }));
    urls.push(url);
    return url;
  };
  const [swRaw, elwynnRaw, ironforgeRaw, coreRaw] = await Promise.all([
    rawArt("map_image_dark", { map: STORMWIND }),
    rawArt("map_image_dark", { map: 1429 }),
    rawArt("map_image_dark", { map: 1455 }),
    rawArt("dungeon_plan_image", { instance: 409, key: "main" }),
  ]);
  if (!root.isConnected) {
    dispose();
    return null;
  }

  const elwynn = toUrl(elwynnRaw);
  const ironforge = toUrl(ironforgeRaw);
  const core = toUrl(coreRaw);

  into.innerHTML = "";
  into.append(elText("h3", "section-title", "How Scarlet maps work"));

  const compareSlot = el("div");
  into.append(compareSlot);

  const specs = el("div", "sm-specs");
  for (const [title, text] of [
    ["Computed from terrain geometry", "Each sheet is drawn from the game's terrain heights with Scarlet's own marks. No screenshots, no stock art."],
    ["3D roofs, walls and props", "Zoom in and the live detail adds buildings, walls and props from the website's detail files, drawn on your GPU."],
    ["Seamless across zone borders", "Neighbouring zones load together, so land and roads continue across a border."],
    ["Verified before caching", "A downloaded file is checked against its SHA-256 and kept only when it matches."],
  ]) {
    const card = el("div", "sm-spec");
    card.append(elText("h4", "", title), elText("p", "", text));
    specs.append(card);
  }
  into.append(specs);

  const formats = el("div", "sm-formats");
  for (const [title, text, url] of [
    ["Outdoor zones", "A terrain sheet, with live detail on top.", elwynn],
    ["Indoor cities", "A floor plan drawn from the city's building model.", ironforge],
    ["Dungeons and raids", "One plan for each floor, drawn the same way.", core],
  ]) {
    const card = el("figure", "sm-format");
    const frame = el("div", "sm-frame");
    if (url) {
      const img = el("img");
      img.src = url;
      img.alt = title;
      img.loading = "lazy";
      frame.append(img);
    }
    const cap = el("figcaption");
    cap.append(elText("strong", "", title), elText("span", "dim", text));
    card.append(frame, cap);
    formats.append(card);
  }
  into.append(formats);

  if (allowLive && swRaw) {
    const [bmp, handle] = await Promise.all([
      createImageBitmap(new Blob([swRaw], { type: "image/webp" })).catch(() => null),
      openLive(STORMWIND, ac.signal).catch(() => null),
    ]);
    if (!root.isConnected || ac.signal.aborted) {
      bmp?.close();
      if (handle) closeLive(handle);
      return dispose;
    }
    if (bmp && handle) {
      bitmap = bmp;
      liveHandle = handle;
      compareSlot.replaceChildren(realCompare(bmp, handle));
    } else {
      bmp?.close();
      if (handle) closeLive(handle);
    }
  }
  return dispose;
}

function realCompare(bmp, handle) {
  const box = el("div", "sm-compare");
  const view = el("div", "sm-view");
  const canvas = el("canvas", "sm-canvas");
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const w = Math.round(760 * dpr);
  const h = Math.round(428 * dpr);
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext("2d");

  const range = el("input");
  range.type = "range";
  range.min = "5";
  range.max = "95";
  range.value = "50";
  range.id = "map-compare";
  range.setAttribute("aria-label", "Compare the baked sheet with live detail");

  const drawSplit = () => {
    const cut = Number(range.value) / 100;
    const splitX = Math.round(w * cut);
    const zoom = 4.2;
    const fullW = w * zoom;
    const fullH = fullW * (bmp.height / bmp.width);
    const left = w * 0.5 - fullW * 0.54;
    const top = h * 0.5 - fullH * 0.52;
    ctx.clearRect(0, 0, w, h);
    ctx.imageSmoothingEnabled = true;
    ctx.drawImage(bmp, left, top, fullW, fullH);
    paintLive(ctx, handle, left, top, left + fullW, top + fullH, { clip: [splitX, 0, w, h] });
    ctx.fillStyle = "#ff2d55";
    ctx.fillRect(splitX - Math.round(dpr), 0, Math.max(2, Math.round(2 * dpr)), h);
  };

  drawSplit();
  range.oninput = drawSplit;
  view.append(canvas, elText("span", "sm-tag sm-tag-left", "Baked sheet"), elText("span", "sm-tag sm-tag-right", "Live GPU detail"));
  const cap = el("div", "sm-compare-cap");
  cap.append(elText("span", "dim", "Stormwind City zoomed in. Drag to compare the bundled sheet with the live WebGL2 renderer."));
  box.append(view, range, cap);
  return box;
}
