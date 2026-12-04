// Feats: a character's head, the three feats closest to their next tier, and every feat it can hold by collection.
// With uploading off the counts are the ones the recording can hold; with it on they are the website's.

import { invoke, el, elText, state, num, displayName, tile, tiles, progressRing, collectionRow, linkRow } from "../lib.js";
import { BY_KEY, CATALOG } from "../feats-catalog.js";
import { TIER_NAMES } from "../glyphs.js";
import { crest, tierChip, cardList, cardCrest, countText, amount, withCatalog } from "../featcard.js";
import { playToasts, stopToasts } from "../feat-toast.js";
import { linkPrompt } from "../link.js";

const TIERS = [1, 2, 3, 4, 5];
const COLLECTIONS = [...new Set(CATALOG.feats.map((f) => f.collection))];
const SCORE_MAX = CATALOG.feats.filter((f) => f.scope === "general" && !f.economy).length * TIERS.length;

let expandNext = false;

function localCard(f) {
  const cat = BY_KEY.get(f.key);
  return {
    key: f.key,
    name: cat.name,
    tier: f.tier,
    tier_name: TIER_NAMES[f.tier] || "",
    glyph: cat.glyph,
    family: cat.family,
    collection: cat.collection,
    crest: cat.crest,
    counted: countText(cat, f.value),
    to_next: f.left == null ? TIER_NAMES[TIERS.length] : `${amount(cat, f.left)} to ${TIER_NAMES[f.tier + 1]}`,
    progress: f.progress,
    value: f.value,
  };
}

function fromLocal(e) {
  const feats = e.feats.map(localCard);
  const byKey = new Map(feats.map((f) => [f.key, f]));
  return {
    name: e.name,
    held: e.held,
    total: e.total,
    tiers: e.tiers,
    score: e.score,
    scoreMax: e.score_max,
    elsewhere: e.elsewhere,
    feats,
    closest: e.closest.map((k) => byKey.get(k)),
    local: true,
  };
}

function siteCard(raw) {
  const feat = withCatalog(raw);
  const cat = BY_KEY.get(feat.key);
  return {
    ...feat,
    tier_name: TIER_NAMES[feat.tier] || "",
    counted: feat.counted ?? (cat && feat.value != null ? countText(cat, feat.value) : null),
    to_next: feat.to_next ?? null,
    value: feat.value ?? null,
  };
}

function fromSite(entry) {
  const count = (tier) => entry.tiers.find((t) => String(t.name).toLowerCase() === TIER_NAMES[tier].toLowerCase())?.count ?? 0;
  return {
    name: entry.name,
    held: entry.held,
    total: entry.total,
    tiers: TIERS.map(count),
    score: entry.score ?? null,
    scoreMax: SCORE_MAX,
    elsewhere: 0,
    feats: [...entry.earned, ...entry.unearned].map(siteCard).filter((f) => f.collection),
    closest: (entry.top ?? []).map(siteCard),
    news: entry.new ?? [],
    local: false,
  };
}

function accountFeat(cat, f) {
  const toNext = f.next == null ? (cat.account === "max" ? null : TIER_NAMES[TIERS.length]) : `${amount(cat, Math.max(0, f.next - f.value))} to ${TIER_NAMES[f.tier + 1]}`;
  return {
    key: cat.key,
    name: cat.name,
    tier: f.tier,
    tier_name: TIER_NAMES[f.tier] || "",
    glyph: cat.glyph,
    family: cat.family,
    collection: cat.collection,
    crest: "account",
    thresholds: cat.account_thresholds,
    counted: f.counted ?? countText(cat, f.value) + (cat.account === "sum" ? " on the account" : ""),
    to_next: f.to_next !== undefined ? f.to_next : [toNext, f.holder ? `Held by ${displayName(f.holder)}` : null].filter(Boolean).join(" · ") || null,
    progress: f.progress,
    value: f.value,
    next: f.next,
    prev: f.prev,
  };
}

function fromLocalAccount(a) {
  const feats = a.feats.map((f) => accountFeat(BY_KEY.get(f.key), f));
  return { name: "Account", crest: "account", held: a.held, total: a.total, tiers: a.tiers, score: null, feats, local: true };
}

function fromSiteAccount(a) {
  const feats = a.cards.filter((c) => BY_KEY.get(c.key)).map((c) => accountFeat(BY_KEY.get(c.key), c));
  const byKey = new Map(feats.map((f) => [f.key, f]));
  const news = (a.new ?? []).filter((n) => byKey.has(n.key)).map((n) => accountNews(byKey.get(n.key), n.from ?? 0));
  return { name: "Account", crest: "account", held: a.held, total: a.total, tiers: TIERS.map((t) => a.tiers?.[t] ?? 0), score: null, feats, news, local: false };
}

function accountNews(f, from) {
  return {
    key: f.key,
    name: f.name,
    icon: f.glyph,
    crest: "account",
    account: true,
    from,
    from_name: TIER_NAMES[from] || "",
    tier: f.tier,
    tier_name: f.tier_name,
    counted: f.counted,
    progress: f.progress ?? 0,
  };
}

function localNews(storeKey, feats, account = false) {
  let seen = null;
  try {
    seen = JSON.parse(localStorage.getItem(storeKey));
  } catch {}
  const now = Object.fromEntries(feats.map((f) => [f.key, f.tier]));
  try {
    localStorage.setItem(storeKey, JSON.stringify(now));
  } catch {}
  if (!seen) return [];
  return feats
    .filter((f) => f.tier > (seen[f.key] ?? 0))
    .map((f) => ({
      ...accountNews(f, seen[f.key] ?? 0),
      crest: f.crest,
      account,
      progress: f.progress ?? 0,
    }));
}

function tierCounts(model) {
  const group = el("span", "feat-tiers");
  for (const t of [...TIERS].reverse()) {
    const n = model.tiers[t - 1];
    const cell = el("span", `feat-tier${n ? "" : " none"}`);
    cell.title = `${TIER_NAMES[t]}${n ? `: ${num(n)}` : ""}`;
    cell.append(crest("kills", t, { size: 26, scope: model.crest ?? "character", label: TIER_NAMES[t] }));
    if (n) cell.append(elText("b", "", num(n)));
    group.append(cell);
  }
  return group;
}

function compactHead(model, tag = "div") {
  const row = el(tag, "feat-row");
  const name = elText("h3", "feat-row-name", model.crest === "account" ? "Account" : displayName(model.name));
  const inner = el("b", "", num(model.held));
  const ring = el("span", "feat-row-ring");
  ring.append(progressRing(model.total ? model.held / model.total : 0, { size: 44, inner }), elText("span", "", `of ${num(model.total)}`));
  row.append(name, ring, tierCounts(model));
  if (model.score != null) {
    const score = el("span", "feat-row-score");
    score.append(elText("span", "sc-label", "Feat score"), el("b", "", `${num(model.score)}<small> / ${num(model.scoreMax)}</small>`));
    row.append(score);
  }
  return row;
}

function ladder(feat) {
  const cat = BY_KEY.get(feat.key);
  const list = el("div", "feat-ladder");
  if (!cat) return list;
  const thresholds = feat.thresholds ?? cat.thresholds;
  for (const t of TIERS) {
    const need = thresholds[t - 1];
    const got = feat.tier >= t;
    const next = feat.tier + 1 === t;
    const row = el("div", `rung t${t}${got ? " got" : ""}${next ? " next" : ""}`);
    const fill = got ? 1 : next && feat.value != null ? Math.min(1, feat.value / need) : 0;
    const bar = el("i");
    bar.style.setProperty("--w", `${fill * 100}%`);
    const reads = next && feat.value != null && feat.value > 0 ? `${amount(cat, feat.value)} / ${amount(cat, need)}` : countText(cat, need);
    row.append(crest(feat.glyph ?? feat.icon, t, { size: 30, scope: feat.crest ?? "character", label: TIER_NAMES[t] }), tierChip(t, TIER_NAMES[t]), elText("span", "", reads), bar);
    list.append(row);
  }
  return list;
}

function detail(feat) {
  const box = el("aside", "sc-panel feat-detail");
  if (!feat) {
    box.append(elText("p", "sc-sub", "Pick a feat."));
    return box;
  }
  const top = el("div", "lead-feat");
  top.append(cardCrest(feat, 104));
  const text = el("div");
  const name = el("p", "sc-feat-n");
  name.append(feat.name);
  if (feat.tier) name.append(tierChip(feat.tier, feat.tier_name || TIER_NAMES[feat.tier]));
  text.append(name);
  const counted = feat.counted ?? feat.detail;
  if (counted) text.append(elText("p", "sc-feat-d", counted));
  if (feat.to_next) text.append(elText("p", "sc-feat-to", feat.to_next));
  top.append(text);
  box.append(top, ladder(feat));
  return box;
}

function progressNote(f) {
  const cat = BY_KEY.get(f.key);
  const first = (f.thresholds ?? cat?.thresholds)?.[0];
  if (!cat || f.tier > 0 || !(f.value > 0) || !first) return "";
  return `${amount(cat, f.value)} of ${amount(cat, first)}`;
}

function searchBox(onInput) {
  const search = el("input");
  search.placeholder = "Find a feat";
  search.setAttribute("aria-label", "Find a feat");
  search.oninput = () => onInput(search.value.trim().toLowerCase());
  return search;
}

function chipButton(bar, label, on, pick) {
  const b = elText("button", `sc-chipbtn${on ? " on" : ""}`, label);
  b.type = "button";
  b.onclick = pick;
  bar.append(b);
}

function collectionChips(bar, filter, counts, pick) {
  bar.replaceChildren();
  chipButton(bar, `All ${counts.total}`, filter.collection === "all", () => pick("all"));
  for (const [c, n] of counts.byCollection) chipButton(bar, `${c} ${n}`, filter.collection === c, () => pick(c));
}

function featCounts(feats, collections) {
  return { total: feats.length, byCollection: collections.map((c) => [c, feats.filter((f) => f.collection === c).length]) };
}

function createPageFilter() {
  const page = { text: "", collection: "all", subs: new Set() };
  page.matches = (f) => (page.collection === "all" || f.collection === page.collection) && f.name.toLowerCase().includes(page.text);
  page.notify = () => page.subs.forEach((run) => run());
  return page;
}

function pageControls(page, models) {
  const controls = el("div", "feats-controls");
  const bar = el("div", "chips");
  const shown = [...new Map(models.flatMap((m) => m.feats).map((f) => [f.key, f])).values()];
  const counts = featCounts(shown, COLLECTIONS.filter((c) => shown.some((f) => f.collection === c)));
  const draw = () => collectionChips(bar, page, counts, (c) => ((page.collection = c), draw(), page.notify()));
  controls.append(
    searchBox((text) => ((page.text = text), page.notify())),
    bar,
  );
  draw();
  return controls;
}

function wall(model, page) {
  const section = el("section", "feats-wall");
  section.append(elText("h2", "sc-h", `Every feat ${displayName(model.name).split(" ")[0]} can hold`));
  const controls = el("div", "feats-controls");
  const search = searchBox((text) => ((filter.text = text), draw()));
  const tierBar = el("div", "chips");
  const collBar = el("div", "chips");
  controls.append(search, tierBar, collBar);
  const layout = el("div", "feats-layout");
  const rows = el("div", "feats-rows");
  const side = el("div", "feats-side");
  layout.append(rows, side);
  section.append(controls, layout);

  const have = new Set(model.feats.map((f) => f.collection));
  const collections = COLLECTIONS.filter((c) => have.has(c));
  const filter = { tier: "all", collection: "all", text: "", picked: model.closest[0]?.key ?? null };
  const draw = () => {
    tierBar.replaceChildren();
    const tierChoices = [["all", "All tiers"], ["none", "Not earned"], ...TIERS.map((t) => [t, TIER_NAMES[t]])];
    for (const [value, label] of tierChoices) chipButton(tierBar, label, filter.tier === value, () => ((filter.tier = value), draw()));
    collectionChips(collBar, filter, featCounts(model.feats, collections), (c) => ((filter.collection = c), draw()));
    const wanted = (f) =>
      (filter.tier === "all" || (filter.tier === "none" ? f.tier === 0 : f.tier === filter.tier)) &&
      (filter.collection === "all" || f.collection === filter.collection) &&
      f.name.toLowerCase().includes(filter.text) &&
      page.matches(f);
    rows.replaceChildren();
    for (const c of collections) {
      const feats = model.feats.filter((f) => f.collection === c);
      const shown = feats.filter(wanted);
      if (!shown.length) continue;
      const row = collectionRow(c, shown, {
        draw: { crest: (f) => cardCrest(f, 48), note: progressNote },
        picked: filter.picked,
        onPick: (f) => ((filter.picked = f.key), draw()),
        all: feats,
      });
      rows.append(row);
    }
    if (!rows.firstChild) rows.append(elText("p", "sc-empty", "No feats match."));
    side.replaceChildren(detail(model.feats.find((f) => f.key === filter.picked)));
  };
  page.subs.add(draw);
  draw();
  return section;
}

function accountBlock(model, page) {
  const block = el("section", "feats-block feats-account");
  block.append(compactHead(model));
  const layout = el("div", "feats-layout");
  const rows = el("div", "feats-rows");
  const side = el("div", "feats-side");
  layout.append(rows, side);
  let picked = (model.feats.find((f) => f.tier > 0) ?? model.feats[0])?.key ?? null;
  const draw = () => {
    const onPick = (f) => ((picked = f.key), draw());
    rows.replaceChildren(collectionRow("Feats", model.feats.filter(page.matches), { draw: { crest: (f) => cardCrest(f, 48), note: progressNote }, picked, onPick, all: model.feats }));
    side.replaceChildren(detail(model.feats.find((f) => f.key === picked)));
  };
  page.subs.add(draw);
  draw();
  block.append(layout);
  return block;
}

function characterBlock(model, single, page) {
  const block = el("section", "feats-block");
  const row = compactHead(model, single ? "div" : "button");
  if (!single) {
    row.type = "button";
    row.setAttribute("aria-expanded", "false");
    row.append(el("span", "feat-row-more"));
  }
  block.append(row);
  const body = el("div", "feat-body");
  body.hidden = !single;
  block.append(body);
  const reveal = () => {
    if (!body.firstChild) {
      if (model.closest.length) body.append(elText("h2", "sc-h feats-h", "Closest to the next tier"), cardList(model.closest, true));
      body.append(wall(model, page));
    }
    body.hidden = false;
    row.setAttribute("aria-expanded", "true");
  };
  if (single) reveal();
  else {
    row.onclick = () => {
      if (body.hidden) reveal();
      else {
        body.hidden = true;
        row.setAttribute("aria-expanded", "false");
      }
    };
  }
  return { block, reveal };
}

function drawCharacters(box, models, account) {
  const wanted = state.ch;
  const entries = wanted ? models.filter((c) => c.name === wanted) : models;
  if (!entries.length && !account) {
    box.append(elText("p", "empty", wanted ? "No feats counted for this character yet." : "No feats counted yet."));
    return;
  }
  const single = Boolean(wanted);
  const page = createPageFilter();
  const empty = elText("p", "sc-empty", "No feats match.");
  empty.hidden = true;
  const accountView = account ? accountBlock(account, page) : null;
  const views = entries.map((entry) => characterBlock(entry, single, page));
  const gated = [...(accountView ? [[accountView, account]] : []), ...views.map((v, i) => [v.block, entries[i]])];
  page.subs.add(() => {
    let any = false;
    for (const [block, model] of gated) {
      block.hidden = !model.feats.some(page.matches);
      any ||= !block.hidden;
    }
    empty.hidden = any;
  });
  box.append(pageControls(page, gated.map(([, model]) => model)));
  if (accountView) box.append(accountView);
  for (const { block } of views) box.append(block);
  box.append(empty);
  const elsewhere = entries.filter((m) => m.local).reduce((sum, m) => sum + (m.elsewhere || 0), 0);
  if (elsewhere) {
    const more = `${num(elsewhere)} more ${elsewhere === 1 ? "feat is" : "feats are"} counted on the website`;
    box.append(linkRow(more, "Website settings", () => (location.hash = "settings/website")));
  }
  if (!single && expandNext && views.length) views[0].reveal();
  expandNext = false;

  const at = Math.max(0, entries.findIndex((entry) => entry.news?.length));
  const entry = entries[at];
  const news = [...(entry?.news ?? []), ...(account?.news ?? [])];
  if (!news.length) return;
  playToasts(
    entry?.name ?? account.name,
    news,
    () => {
      if (!entry?.news?.length) return accountView.scrollIntoView({ block: "start" });
      if (single) return views[at].reveal();
      expandNext = true;
      const select = document.querySelector("#char");
      select.value = entry.name;
      select.dispatchEvent(new Event("change"));
    },
    { local: (entry ?? account).local },
  );
}

async function fetchModels(ch) {
  let answer;
  try {
    answer = await invoke("feats_get", { ch });
  } catch (e) {
    answer = { state: "error", message: String(e) };
  }
  if (answer.state === "error") return { error: answer.message };
  const local = answer.state === "local";
  const account = local ? answer.account && fromLocalAccount(answer.account) : answer.account && fromSiteAccount(answer.account);
  return { local, models: answer.characters.map(local ? fromLocal : fromSite), account: account || null };
}

export async function closestFor(name, n = 3) {
  const got = await fetchModels(name);
  return got.models?.find((m) => m.name === name)?.closest.slice(0, n) ?? [];
}

/** The cards of a character's feats named by `keys`, earned or not, in the order of `keys`. */
export async function featsFor(name, keys) {
  const got = await fetchModels(name);
  const feats = got.models?.find((m) => m.name === name)?.feats ?? [];
  return keys.map((key) => feats.find((f) => f.key === key)).filter(Boolean);
}

async function load(box) {
  const got = await fetchModels(state.ch);
  if (!box.isConnected) return;
  box.innerHTML = "";
  if (got.error) {
    box.append(elText("p", "status err", got.error));
    return;
  }
  if (got.local) {
    const wanted = state.ch;
    for (const m of got.models.filter((x) => !wanted || x.name === wanted)) m.news = localNews(`scarlet.featSeen.${m.name}`, m.feats);
    if (got.account) got.account.news = localNews("scarlet.featSeen.account", got.account.feats, true);
  }
  drawCharacters(box, got.models, got.account);
  const row = await linkPrompt("feats");
  if (row && box.isConnected) box.append(row);
}

export async function render(body) {
  stopToasts();
  body.innerHTML = "";
  const box = el("div", "feats-view");
  box.appendChild(el("p", "loading", "Loading feats…"));
  body.append(box);
  load(box).catch((e) => {
    box.innerHTML = "";
    box.append(elText("p", "status err", String(e?.message ?? e)));
  });
}
