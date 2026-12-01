// Ledger: a question about your own history built from a subject, filters, a grouping and a sort, and pinned as a goal.

import { invoke, el, elText, state, num, moneyHtml, dur, esc, displayName } from "../lib.js";
import { dayTime } from "../dates.js";
import { tile, tiles, goal } from "../components.js";

const QUERY_DELAY_MS = 150;
const COPPER_PER_GOLD = 10000;
const QUALITY_TEXT = /^(.*) \((poor|common|uncommon|rare|epic|legendary)\)$/;

const GROUP_NAMES = { item: "Item", creature: "Creature", zone: "Zone", day: "Day", run: "Run", member: "Member", killer: "Killer" };
const VALUE_NAMES = { copper: "Money", xp: "Experience", damage: "Damage", seconds: "Duration", count: "Count" };
const SORT_NAMES = { time: "Time", count: "Count", per_second: "Per second" };
const rateText = (v) => (v >= 100 ? num(Math.round(v)) : v.toFixed(1));
const VALUE_HTML = { copper: (v) => moneyHtml(v), xp: (v) => `${num(v)} XP`, damage: num, seconds: dur, count: num };
const TARGET_UNITS = {
  count: { label: "Target", mult: 1 },
  copper: { label: "Gold", mult: COPPER_PER_GOLD },
  xp: { label: "XP", mult: 1 },
  damage: { label: "Damage", mult: 1 },
  seconds: { label: "Minutes", mult: 60 },
};

const PRESETS = [
  { label: "Every epic looted", subject: "loot", filters: [{ type: "min_quality", quality: 4, exact: true }] },
  { label: "Every fall-damage death", subject: "deaths", filters: [{ type: "environmental", kind: "Falling" }] },
  { label: "Top 20 fights by DPS", subject: "fights", filters: [{ type: "meter", meter: "d" }], sort: { by: "per_second", desc: true }, limit: 20 },
  { label: "Runs grouped by member", subject: "runs", group: "member", sort: { by: "count", desc: true } },
  { label: "Creatures killed 250+ times", subject: "kills", group: "creature", minCount: 250, sort: { by: "count", desc: true } },
];

const freshModel = (subject) => ({ subject, filters: [], group: null, minCount: null, sort: { by: "time", desc: true }, limit: null });

const model = freshModel("loot");
let form = null;
let schema = null;
let ticket = 0;
const optionsFor = new Map();

const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
const specOf = () => schema.subjects.find((s) => s.key === model.subject);
const meterNoun = () => schema.meters.find((m) => m[0] === (model.filters.find((f) => f.type === "meter")?.meter ?? "d"))?.[2];
const valueName = (spec, result) => result?.value_name ?? (spec.key === "fights" ? meterNoun() : null) ?? VALUE_NAMES[spec.value];
const sortName = (by, spec) => (by === "value" ? valueName(spec) : SORT_NAMES[by]);
const dayStart = (text) => new Date(`${text}T00:00:00`).getTime();
const dayEnd = (text) => new Date(`${text}T23:59:59.999`).getTime();
const dayText = (ms) => {
  const d = new Date(ms);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

function pickControl(f, key, choices, onChange, { numeric = false, blank = "", label = "" } = {}) {
  const select = el("select");
  if (label) select.setAttribute("aria-label", label);
  const have = new Set();
  const add = (value, label) => {
    const o = el("option");
    o.value = String(value);
    o.textContent = label;
    select.append(o);
    have.add(String(value).toLowerCase());
  };
  if (blank) add("", blank);
  for (const [value, label] of choices) add(value, label);
  const current = f[key];
  if (current !== "" && current != null && !have.has(String(current).toLowerCase())) add(current, String(current));
  select.value = current == null ? "" : String(current);
  select.onchange = () => {
    f[key] = numeric ? Number(select.value) : select.value;
    onChange();
  };
  return select;
}

function textControl(f, key, placeholder, onChange, listed = []) {
  const input = el("input");
  input.value = f[key] ?? "";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  input.oninput = () => {
    f[key] = input.value;
    onChange();
  };
  if (!listed.length) return input;
  const list = el("datalist");
  list.id = `ld-list-${key}-${listed.length}`;
  for (const value of listed) list.append(Object.assign(el("option"), { value }));
  input.setAttribute("list", list.id);
  const host = el("span");
  host.append(input, list);
  return host;
}

function numberControl(f, key, placeholder, onChange) {
  const input = el("input");
  input.type = "number";
  input.min = "0";
  input.style.width = "110px";
  input.placeholder = placeholder;
  input.setAttribute("aria-label", placeholder);
  input.value = f[key] ?? "";
  input.oninput = () => {
    f[key] = input.value === "" ? null : Number(input.value);
    onChange();
  };
  return input;
}

function labeled(text, input) {
  const box = el("label", "ld-num");
  box.append(elText("span", "", text), input);
  return box;
}

function dateControl(f, key, end, label, onChange) {
  const input = el("input");
  input.type = "date";
  input.setAttribute("aria-label", label);
  input.value = f[key] == null ? "" : dayText(f[key]);
  input.onchange = () => {
    f[key] = input.value ? (end ? dayEnd(input.value) : dayStart(input.value)) : null;
    onChange();
  };
  return input;
}

const FILTER_UI = {
  item: { label: "Item", blank: { text: "" }, draw: (f, c) => [textControl(f, "text", "Item name or ID", c.changed)] },
  min_quality: {
    label: "Quality",
    blank: { quality: 2, exact: false },
    draw: (f, c) => [
      pickControl(f, "exact", [["false", "At least"], ["true", "Exactly"]], () => ((f.exact = f.exact === "true" || f.exact === true), c.changed()), { label: "Quality match" }),
      pickControl(f, "quality", c.schema.qualities.map((q, i) => [i, cap(q)]), c.changed, { numeric: true, label: "Quality" }),
    ],
  },
  creature: { label: "Creature", blank: { text: "" }, draw: (f, c) => [textControl(f, "text", "Creature name", c.changed, c.opts.creatures.concat(c.opts.killers))] },
  zone: { label: "Zone", blank: { zone: "" }, draw: (f, c) => [pickControl(f, "zone", c.opts.zones.map((z) => [z, z]), c.changed, { blank: "Choose a zone", label: "Zone" })] },
  member: { label: "Group member", blank: { member: "" }, draw: (f, c) => [textControl(f, "member", "Player name", c.changed, c.opts.members)] },
  environmental: {
    label: "Cause",
    blank: { kind: "" },
    draw: (f, c) => [pickControl(f, "kind", c.opts.environmental.map((k) => [k, k]), c.changed, { blank: "Choose a cause", label: "Cause" })],
  },
  meter: { label: "Meter", blank: { meter: "d" }, draw: (f, c) => [pickControl(f, "meter", c.schema.meters, c.redraw, { label: "Meter" })] },
  level: { label: "Level", blank: { min: null, max: null }, draw: (f, c) => [numberControl(f, "min", "From", c.changed), numberControl(f, "max", "To", c.changed)] },
  dates: {
    label: "Dates",
    blank: { from: null, to: null },
    draw: (f, c) => [dateControl(f, "from", false, "From date", c.changed), dateControl(f, "to", true, "To date", c.changed)],
  },
};

const TEXT_KEY = { item: "text", creature: "text", zone: "zone", member: "member", environmental: "kind" };
const isBlank = (f) => f.type in TEXT_KEY && !String(f[TEXT_KEY[f.type]] ?? "").trim();

function queryOf() {
  const filters = model.filters.filter((f) => !isBlank(f)).map((f) => ({ ...f }));
  if (model.group && model.minCount > 0) filters.push({ type: "min_count", count: model.minCount });
  return { ch: state.ch ?? null, subject: model.subject, filters, group: model.group, sort: model.sort, limit: model.limit };
}

function pinnedQuery() {
  const q = queryOf();
  return { ...q, filters: q.filters.filter((f) => f.type !== "min_count"), group: null, sort: { by: "time", desc: true }, limit: null };
}

function applyPreset(preset) {
  const next = structuredClone(preset);
  delete next.label;
  Object.assign(model, freshModel(preset.subject), next);
}

function setSubject(subject) {
  const spec = schema.subjects.find((s) => s.key === subject);
  model.subject = subject;
  model.filters = model.filters.filter((f) => f.type in FILTER_UI && spec.filters.includes(f.type));
  if (!spec.groups.includes(model.group)) model.group = model.minCount = null;
  if (!spec.sorts.includes(model.sort.by)) model.sort = { by: "time", desc: true };
  if (subject === "fights" && !model.filters.some((f) => f.type === "meter")) model.filters.push({ type: "meter", meter: "d" });
}

const GOAL_KINDS = {
  count: { label: "Count", unit: () => TARGET_UNITS.count, build: (f) => ({ type: "count", query: pinnedQuery(), target: Math.round(f.target) }) },
  sum: {
    label: "Sum",
    unit: () => ({ ...TARGET_UNITS[specOf().value], label: specOf().key === "fights" ? meterNoun() : TARGET_UNITS[specOf().value].label }),
    build: (f, unit) => ({ type: "sum", query: pinnedQuery(), target: Math.round(f.target * unit.mult) }),
  },
  net_worth: { label: "Net worth", unit: () => TARGET_UNITS.copper, build: (f, unit) => ({ type: "net_worth", target_copper: Math.round(f.target * unit.mult) }) },
  dungeon_clear: {
    label: "Dungeon clear",
    unit: () => TARGET_UNITS.seconds,
    build: (f, unit) => ({ type: "dungeon_clear", instance: Number(f.instance), under_secs: Math.round(f.target * unit.mult) }),
  },
};

const goalValueKind = (g) => (g.kind.type === "sum" ? (schema.subjects.find((s) => s.key === g.kind.query.subject)?.value ?? "count") : "count");

function dungeonGoal(p) {
  const share = p.done ? 1 : p.current > 0 ? Math.min(1, p.target / p.current) : 0;
  const box = el("div", `sc-goal${p.done ? " done" : ""}`);
  const head = el("div", "sg-h");
  const figure = el("span", "sg-n");
  figure.append(elText("b", "", p.current > 0 ? dur(p.current) : "No clear"), elText("em", "", ` / under ${dur(p.target)}`));
  head.append(elText("span", "sg-l", p.title), figure);
  const track = el("div", "sg-t");
  const fill = el("i");
  fill.style.setProperty("--w", `${share * 100}%`);
  track.append(fill);
  const foot = el("div", "sg-f");
  foot.append(elText("span", "", p.done ? "Done" : `${Math.floor(share * 100)}%`), elText("span", "", p.done_at ? `Reached ${dayTime(p.done_at)}` : ""));
  box.append(head, track, foot);
  return box;
}

const WITHHELD = {
  newer: "Made by a newer Scarlet",
  no_catalog: "Cannot be judged without OpenMap's dungeon list",
  no_character: "Character not found",
};

function withheldGoal(p) {
  const box = el("div", "sc-goal");
  const head = el("div", "sg-h");
  head.append(elText("span", "sg-l", p.title || "Goal"), elText("span", "sg-n", WITHHELD[p.state]));
  box.append(head);
  return box;
}

function goalRow(p, onRemove) {
  const row = el("div", "ld-goal");
  const whose = p.goal?.ch && !state.ch ? displayName(p.goal.ch) : "";
  if (p.state in WITHHELD) row.append(withheldGoal(p));
  else if (p.goal.kind.type === "dungeon_clear") row.append(dungeonGoal(p));
  else {
    const format = p.goal.kind.type === "net_worth" ? (v) => moneyHtml(v) : VALUE_HTML[goalValueKind(p.goal)];
    row.append(goal(p.current, p.target, { label: p.title, format, count: false, doneText: "Done", note: [whose, p.done_at ? `Reached ${dayTime(p.done_at)}` : ""].filter(Boolean).join(" · ") }));
  }
  const remove = el("button", "btn danger", "Remove");
  remove.type = "button";
  remove.setAttribute("aria-label", `Remove ${p.title}`);
  remove.onclick = () => onRemove(p.id);
  row.append(remove);
  return row;
}

function quality(text) {
  const m = QUALITY_TEXT.exec(text);
  return m ? `${esc(m[1])} <span class="tl-q" style="--c:var(--q-${m[2]}, var(--muted))">${m[2]}</span>` : esc(text);
}

function resultTable(result) {
  const grouped = result.rows[0]?.kind === "group";
  const kind = result.value_kind;
  const valueLabel = valueName(specOf(), result);
  const showValue = kind !== "count";
  const showRate = result.rows.some((r) => r.rate > 0);
  const showCount = grouped || result.rows.some((r) => r.count !== 1);
  const showWho = !grouped && !state.ch;
  const value = VALUE_HTML[kind];
  const head = grouped
    ? [[GROUP_NAMES[model.group], ""], ["Count", "num"], ...(showValue ? [[valueLabel, "num"]] : []), ...(showRate ? [["Per second", "num"]] : []), ["First", "gap"], ["Last", ""]]
    : [["Time", ""], ...(showWho ? [["Character", ""]] : []), ["Entry", ""], ["Zone", ""], ...(showCount ? [["Count", "num"]] : []), ...(showValue ? [[valueLabel, "num"]] : []), ...(showRate ? [["Per second", "num"]] : [])];
  const cells = (r) =>
    grouped
      ? [[esc(r.label), ""], [num(r.count), "num"], ...(showValue ? [[value(r.value), "num"]] : []), ...(showRate ? [[r.rate > 0 ? rateText(r.rate) : "", "num"]] : []), [dayTime(r.first), "gap dim"], [dayTime(r.last), "dim"]]
      : [
          [dayTime(r.ms), "dim"],
          ...(showWho ? [[esc(displayName(r.who)), "dim"]] : []),
          [quality(r.text), ""],
          [esc(r.zone), "dim"],
          ...(showCount ? [[num(r.count), "num"]] : []),
          ...(showValue ? [[value(r.value), "num"]] : []),
          ...(showRate ? [[r.rate > 0 ? rateText(r.rate) : "", "num"]] : []),
        ];
  const table = el("table");
  table.innerHTML = `<thead><tr>${head.map(([h, c]) => `<th class="${c}">${h}</th>`).join("")}</tr></thead><tbody>${result.rows
    .map((r) => `<tr>${cells(r).map(([h, c]) => `<td class="${c}">${h}</td>`).join("")}</tr>`)
    .join("")}</tbody>`;
  const wrap = el("div", "scroll-x");
  wrap.append(table);
  return wrap;
}

export async function render(body) {
  schema ??= await invoke("ledger_schema");
  const dungeonChoices = { list: null };
  const view = el("div", "ld-wrap");
  const goalsPanel = el("div", "panel");
  const builder = el("div", "panel");
  const results = el("div", "panel");
  view.append(goalsPanel, builder, results);
  body.innerHTML = "";
  body.append(view);

  const optionKey = () => `${state.ch ?? ""}|${model.subject}`;
  const optionsNow = () => optionsFor.get(optionKey()) ?? { zones: [], members: [], creatures: [], killers: [], environmental: [] };
  const loadOptions = async () => {
    const key = optionKey();
    if (optionsFor.has(key)) return;
    optionsFor.set(key, await invoke("ledger_options", { ch: state.ch ?? null, subject: model.subject }));
  };

  async function drawGoals() {
    const list = await invoke("ledger_goals", { ch: state.ch ?? null });
    goalsPanel.innerHTML = "";
    const head = el("div", "ld-head");
    const add = el("button", "btn", "New goal");
    add.type = "button";
    add.onclick = () => openForm("net_worth");
    head.append(elText("h3", "", "Goals"), add);
    goalsPanel.append(head);
    if (form) goalsPanel.append(formNode());
    if (!list.length && !form) goalsPanel.append(elText("div", "empty", "No goals yet."));
    const rows = el("div", "ld-goals");
    for (const p of list) {
      rows.append(
        goalRow(p, async (id) => {
          await invoke("ledger_goal_remove", { id });
          await drawGoals();
        }),
      );
    }
    goalsPanel.append(rows);
  }

  function openForm(kind) {
    form = { kind, title: kind === "net_worth" ? "Net worth" : specOf().label, target: "", instance: "", error: "" };
    drawGoals();
  }

  function formNode() {
    const box = el("div", "ld-form");
    const kinds = Object.entries(GOAL_KINDS).filter(([key]) => key !== "sum" || specOf().value !== "count");
    const kindSelect = el("select");
    kindSelect.setAttribute("aria-label", "Goal type");
    for (const [key, k] of kinds) kindSelect.append(Object.assign(el("option"), { value: key, textContent: k.label }));
    kindSelect.value = form.kind;
    kindSelect.onchange = () => {
      form.kind = kindSelect.value;
      form.target = "";
      drawGoals();
    };
    const title = el("input");
    title.value = form.title;
    title.placeholder = "Goal title";
    title.setAttribute("aria-label", "Goal title");
    title.oninput = () => (form.title = title.value);
    const unit = GOAL_KINDS[form.kind].unit();
    const target = el("input");
    target.type = "number";
    target.min = "1";
    target.style.width = "130px";
    target.value = form.target;
    target.placeholder = unit.label;
    target.setAttribute("aria-label", `Goal target, ${unit.label}`);
    target.oninput = () => (form.target = target.value);
    const row = el("div", "row");
    row.append(kindSelect, title, target);
    if (form.kind === "dungeon_clear") row.insertBefore(dungeonSelect(), target);
    const save = el("button", "btn primary", "Save goal");
    save.type = "button";
    save.onclick = async () => {
      const amount = Number(form.target);
      if (!(amount > 0)) form.error = `Enter a target in ${unit.label.toLowerCase()}.`;
      else if (form.kind === "dungeon_clear" && !form.instance) form.error = "Choose a dungeon.";
      else {
        try {
          const kind = GOAL_KINDS[form.kind].build({ target: amount, instance: form.instance }, unit);
          await invoke("ledger_goal_save", { goal: { id: "", title: form.title, ch: state.ch ?? null, kind } });
          form = null;
        } catch (e) {
          form.error = String(e?.message ?? e);
        }
      }
      await drawGoals();
    };
    const cancel = el("button", "btn", "Cancel");
    cancel.type = "button";
    cancel.onclick = () => {
      form = null;
      drawGoals();
    };
    row.append(save, cancel);
    box.append(row);
    if (form.error) box.append(elText("div", "note-line", form.error));
    return box;
  }

  function dungeonSelect() {
    const select = el("select");
    select.setAttribute("aria-label", "Dungeon");
    const fill = (list) => {
      select.innerHTML = "";
      select.append(Object.assign(el("option"), { value: "", textContent: list.length ? "Choose a dungeon" : "No dungeon runs recorded yet" }));
      for (const d of list) select.append(Object.assign(el("option"), { value: String(d.instance), textContent: d.name }));
      select.value = form?.instance ?? "";
    };
    fill(dungeonChoices.list ?? []);
    if (!dungeonChoices.list) invoke("ledger_dungeons", { ch: state.ch ?? null }).then((list) => fill((dungeonChoices.list = list)));
    select.onchange = () => (form.instance = select.value);
    return select;
  }

  async function drawBuilder() {
    await loadOptions();
    const spec = specOf();
    const ctx = {
      schema,
      opts: optionsNow(),
      changed: schedule,
      redraw: async () => {
        await drawBuilder();
        run();
      },
    };
    builder.innerHTML = "";
    builder.append(elText("h3", "", "Query"));

    const presets = el("div", "row ld-row");
    for (const p of PRESETS) {
      const b = el("button", "btn", esc(p.label));
      b.type = "button";
      b.onclick = async () => {
        applyPreset(p);
        await drawBuilder();
        run();
      };
      presets.append(b);
    }

    const subjects = el("div", "ld-row");
    for (const s of schema.subjects) {
      const chip = el("button", `chip${s.key === model.subject ? " active" : ""}`, esc(s.label));
      chip.type = "button";
      chip.setAttribute("aria-pressed", String(s.key === model.subject));
      chip.onclick = async () => {
        setSubject(s.key);
        await drawBuilder();
        run();
      };
      subjects.append(chip);
    }

    const filters = el("div", "ld-filters");
    for (const f of model.filters) {
      const ui = FILTER_UI[f.type];
      const row = el("div", "row ld-filter");
      const kind = el("select");
      kind.setAttribute("aria-label", "Filter");
      for (const key of spec.filters) kind.append(Object.assign(el("option"), { value: key, textContent: FILTER_UI[key].label }));
      kind.value = f.type;
      kind.onchange = async () => {
        model.filters[model.filters.indexOf(f)] = { type: kind.value, ...structuredClone(FILTER_UI[kind.value].blank) };
        await drawBuilder();
        run();
      };
      const remove = el("button", "btn", "Remove filter");
      remove.type = "button";
      remove.onclick = async () => {
        model.filters.splice(model.filters.indexOf(f), 1);
        await drawBuilder();
        run();
      };
      row.append(kind, ...ui.draw(f, ctx), remove);
      filters.append(row);
    }
    const addFilter = el("select");
    addFilter.setAttribute("aria-label", "Add filter");
    addFilter.append(Object.assign(el("option"), { value: "", textContent: "Add filter" }));
    for (const key of spec.filters) addFilter.append(Object.assign(el("option"), { value: key, textContent: FILTER_UI[key].label }));
    addFilter.onchange = async () => {
      model.filters.push({ type: addFilter.value, ...structuredClone(FILTER_UI[addFilter.value].blank) });
      await drawBuilder();
      run();
    };

    const shape = el("div", "row ld-row");
    const group = el("select");
    group.setAttribute("aria-label", "Group by");
    group.append(Object.assign(el("option"), { value: "", textContent: "No grouping" }));
    for (const g of spec.groups) group.append(Object.assign(el("option"), { value: g, textContent: `Group by ${GROUP_NAMES[g].toLowerCase()}` }));
    group.value = model.group ?? "";
    group.onchange = async () => {
      model.group = group.value || null;
      if (!model.group) model.minCount = null;
      await drawBuilder();
      run();
    };
    shape.append(group);
    if (model.group) shape.append(labeled("At least", Object.assign(numberControl(model, "minCount", "At least this many", schedule), { placeholder: "1" })));
    const sort = el("select");
    sort.setAttribute("aria-label", "Sort by");
    for (const by of spec.sorts) sort.append(Object.assign(el("option"), { value: by, textContent: `Sort by ${sortName(by, spec).toLowerCase()}` }));
    sort.value = model.sort.by;
    sort.onchange = () => {
      model.sort = { ...model.sort, by: sort.value };
      schedule();
    };
    const order = el("div", "seg");
    for (const [desc, label] of [[true, "Highest first"], [false, "Lowest first"]]) {
      const b = el("button", "", label);
      b.type = "button";
      b.setAttribute("aria-pressed", String(model.sort.desc === desc));
      b.onclick = () => {
        model.sort = { ...model.sort, desc };
        order.querySelectorAll("button").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
        schedule();
      };
      order.append(b);
    }
    shape.append(sort, order, labeled("Show first", Object.assign(numberControl(model, "limit", "Show first", schedule), { placeholder: "500" })));
    builder.append(presets, subjects, filters, addFilter, shape);
  }

  async function run() {
    const mine = ++ticket;
    const result = await invoke("ledger_query", { q: queryOf() });
    if (mine !== ticket) return;
    drawResults(result);
  }

  let timer = 0;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(run, QUERY_DELAY_MS);
  }

  function drawResults(result) {
    const spec = specOf();
    results.innerHTML = "";
    const head = el("div", "ld-head");
    const pin = el("button", "btn primary", "Pin as goal");
    pin.type = "button";
    pin.onclick = () => {
      openForm("count");
      goalsPanel.scrollIntoView?.({ block: "start" });
    };
    head.append(elText("h3", "", "Results"), pin);
    results.append(head);
    if (!result.rows.length) {
      results.append(elText("div", "empty", "Nothing matches this query."));
      return;
    }
    const list = [tile("Rows", num(result.rows_total)), tile(model.group ? "Total count" : "Total", num(result.total_count))];
    if (spec.value !== "count") list.push(tile(`Total ${valueName(spec, result).toLowerCase()}`, VALUE_HTML[spec.value](result.total_value)));
    results.append(tiles(list, list.length), resultTable(result));
    if (result.rows_total > result.rows.length) results.append(elText("div", "note-line", `Showing the first ${num(result.rows.length)} of ${num(result.rows_total)} rows.`));
  }

  await drawGoals();
  await drawBuilder();
  await run();
}
