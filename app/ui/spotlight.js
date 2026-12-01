// Item spotlight: one search box over every item every character holds, opened with Ctrl+K or the global hotkey.

import { invoke, listen, el, elText, highlight, displayName, bankName } from "./lib.js";

const QUALITY = ["poor", "common", "uncommon", "rare", "epic", "legendary"];
const PLACE = { bags: "Bags", bank: "Bank", warband: "Warband bank", guild: "Guild bank", mail: "Mail", auctions: "Auctions" };
const DEBOUNCE_MS = 120;
const SPOTS_SHOWN = 4;

let pendingQuery = "";
let box = null;

/** The text the Items view should start with after a pick; read once. */
export function takePendingQuery() {
  const q = pendingQuery;
  pendingQuery = "";
  return q;
}

const spotText = (s) => {
  const count = s.count.toLocaleString();
  return s.kind === "bank" ? `${bankName(PLACE[s.place], s.scope, s.account_unknown, s.several)} ${count}` : `${displayName(s.name)} · ${PLACE[s.place]} ${count}`;
};

function row(hit, term, index) {
  const li = el("li");
  li.id = `sp-opt-${index}`;
  li.setAttribute("role", "option");
  li.dataset.index = String(index);
  const name = el("span", "sp-name", highlight(hit.name, term));
  if (QUALITY[hit.quality]) name.style.color = `var(--q-${QUALITY[hit.quality]})`;
  const where = el("span", "sp-where");
  for (const spot of hit.places.slice(0, SPOTS_SHOWN)) where.append(elText("span", "sp-spot", spotText(spot)));
  if (hit.places.length > SPOTS_SHOWN) where.append(elText("span", "sp-spot", `+${hit.places.length - SPOTS_SHOWN} more`));
  li.append(name, elText("span", "sp-total", hit.total.toLocaleString()), where);
  return li;
}

function close(root) {
  root.remove();
  box = null;
  root.opener?.focus?.();
}

function pick(hit) {
  pendingQuery = /^Item \d+$/.test(hit.name) ? String(hit.item_id) : hit.name;
  if (location.hash === "#items") window.dispatchEvent(new HashChangeEvent("hashchange"));
  else location.hash = "items";
}

/** Opens the spotlight, or focuses its box when it is already open. */
export function openSpotlight() {
  if (box) {
    box.querySelector("input").focus();
    return;
  }
  const root = el("div", "sp-scrim");
  root.opener = document.activeElement;
  const card = el("div", "sp");
  card.setAttribute("role", "dialog");
  card.setAttribute("aria-modal", "true");
  card.setAttribute("aria-label", "Item search");
  const input = el("input");
  input.type = "text";
  input.placeholder = "Search items by name or ID";
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-expanded", "true");
  input.setAttribute("aria-controls", "sp-list");
  input.setAttribute("aria-autocomplete", "list");
  input.spellcheck = false;
  const list = el("ul");
  list.id = "sp-list";
  list.setAttribute("role", "listbox");
  const note = elText("div", "sp-note", "Type an item name or ID.");
  card.append(input, list, note);
  root.appendChild(card);
  document.body.appendChild(root);
  box = root;
  input.focus();

  let hits = [];
  let active = 0;
  let seq = 0;
  let timer;
  const mark = () => {
    list.querySelectorAll("li").forEach((li, i) => li.setAttribute("aria-selected", String(i === active)));
    const current = list.children[active];
    input.setAttribute("aria-activedescendant", current ? current.id : "");
    current?.scrollIntoView({ block: "nearest" });
  };
  const draw = (term) => {
    list.replaceChildren(...hits.map((h, i) => row(h, term, i)));
    note.textContent = hits.length ? "" : term.trim() ? "No item matches." : "Type an item name or ID.";
    note.hidden = hits.length > 0;
    active = 0;
    mark();
  };
  const search = async () => {
    const mine = ++seq;
    const term = input.value;
    const found = term.trim() ? await invoke("spotlight", { query: term }).catch(() => []) : [];
    if (mine !== seq) return;
    hits = found;
    draw(term);
  };
  const choose = (index) => {
    const hit = hits[index];
    if (!hit) return;
    close(root);
    pick(hit);
  };
  input.addEventListener("input", () => {
    clearTimeout(timer);
    timer = setTimeout(search, DEBOUNCE_MS);
  });
  root.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      close(root);
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (hits.length) {
        active = (active + (e.key === "ArrowDown" ? 1 : hits.length - 1)) % hits.length;
        mark();
      }
    } else if (e.key === "Enter") {
      e.preventDefault();
      clearTimeout(timer);
      choose(active);
    } else if (e.key === "Tab") {
      e.preventDefault();
    }
  });
  root.addEventListener("mousedown", (e) => {
    if (e.target === root) {
      e.preventDefault();
      close(root);
    }
  });
  list.addEventListener("click", (e) => {
    const li = e.target.closest("li");
    if (li) choose(Number(li.dataset.index));
  });
  list.addEventListener("mousemove", (e) => {
    const li = e.target.closest("li");
    if (li && Number(li.dataset.index) !== active) {
      active = Number(li.dataset.index);
      mark();
    }
  });
  invoke("spotlight", { query: "" }).catch(() => {});
}

/** Ctrl+K and the global hotkey open the spotlight, including a hotkey pressed before this page was listening. */
export async function wireSpotlight() {
  window.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === "k") {
      e.preventDefault();
      openSpotlight();
    }
  });
  const openIfPressed = async () => {
    if (await invoke("take_spotlight_open").catch(() => false)) openSpotlight();
  };
  await listen("spotlight-open", openIfPressed);
  await openIfPressed();
}
