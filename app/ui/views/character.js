// Character: the overview of one character, with Class and Talents as sections of the same page.

import { invoke, el, elText, state, sessionCard, shownCharacter } from "../lib.js";
import { cardList } from "../featcard.js";
import * as overview from "./overview.js";
import * as gear from "./gear.js";
import { openFromOverview, takeReturn } from "./journey.js";
import * as classSection from "./class-section.js";
import * as talentsSection from "./talents-section.js";
import * as levelingSection from "./leveling-section.js";
import { closestFor } from "./feats.js";
import { linkPrompt } from "../link.js";
import { recordSheet } from "./armory-record.js";

const SECTIONS = new Set(["overview", "leveling", "class", "talents"]);

async function extras(name) {
  const [near, { cards }] = await Promise.all([closestFor(name), invoke("session_cards", { ch: name, limit: 1 })]);
  const latest = cards.find((c) => c.recap);
  if (!near.length && !latest) return null;
  const box = el("div", "char-extra");
  if (near.length) box.append(elText("h2", "sc-h", "Feats within reach"), cardList(near, true));
  if (latest) {
    box.append(
      elText("h2", "sc-h", "Latest session"),
      sessionCard(latest.recap, { who: false, onOpen: () => window.__nav(`sessions/${latest.from}-${latest.to}`) }),
    );
  }
  return box;
}

async function drawOverview(page) {
  gear.forget();
  let record = null;
  await overview.render(page, state.ch, (body, name) => {
    gear.place(body, name);
    if (record) body.append(record);
  });
  const name = overview.shownName();
  if (!name || !page.isConnected) return;
  record = recordSheet(await invoke("armory_record", { ch: name }).catch(() => null));
  if (record && page.isConnected) page.append(record);
  if (overview.hasJourney()) {
    const open = elText("button", "btn jy-open", "Play journey");
    open.type = "button";
    open.onclick = openFromOverview;
    const side = page.querySelector(".ch-head > div:last-child");
    if (side) side.append(open);
    else page.prepend(open);
    if (takeReturn()) open.focus({ preventScroll: true });
  }
  const box = await extras(name);
  if (!box || !page.isConnected) return;
  const week = page.querySelector(".week");
  if (week) week.after(box);
  else page.prepend(box);
}

export async function render(body, sub) {
  const key = SECTIONS.has(sub) ? sub : "overview";
  body.innerHTML = "";
  const page = el("div");
  body.append(page);
  if (key === "overview") return drawOverview(page);
  const name = await shownCharacter();
  const identity = await overview.identityHtml(name);
  if (!page.isConnected) return;
  page.insertAdjacentHTML("beforeend", identity);
  const section = el("div");
  page.append(section);
  if (key === "class") {
    await classSection.render(section, name);
    const row = await linkPrompt("class");
    if (row && page.isConnected) page.append(row);
    return;
  }
  if (key === "leveling") {
    await levelingSection.render(section, name);
    const row = await linkPrompt("leveling");
    if (row && page.isConnected) page.append(row);
    return;
  }
  return talentsSection.render(section, name);
}
