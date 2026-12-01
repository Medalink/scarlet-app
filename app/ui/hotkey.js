// Settings row for the item search hotkey: a switch and a field that records the key combination.

import { invoke, el, makeSwitch, setSwitch } from "./lib.js";

const DEFAULT_COMBINATION = "Ctrl+Shift+Space";
const MODIFIER_CODES = /^(Control|Shift|Alt|Meta|OS)(Left|Right)$/;
const NAMED = new Set([
  "Space", "Enter", "Tab", "Insert", "Delete", "Home", "End", "PageUp", "PageDown", "Left", "Up", "Right", "Down",
  "Semicolon", "Equal", "Comma", "Minus", "Period", "Slash", "Backquote", "BracketLeft", "Backslash", "BracketRight", "Quote",
]);
const PLAIN_KEY = /^(Key[A-Z]|Digit\d|F([1-9]|1\d|2[0-4]))$/;

function keyName(code) {
  const name = code.replace(/^(Key|Digit|Arrow)/, "");
  return PLAIN_KEY.test(code) || NAMED.has(name) ? name : "";
}

function combination(e) {
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Win"].filter(Boolean);
  return { mods, key: keyName(e.code) };
}

/** The Settings row; `s` is the settings payload. */
export function hotkeyRow(s) {
  const row = el("div", "hk");
  const sw = makeSwitch("Item search hotkey", !!s.spotlight_hotkey);
  const field = el("input", "hk-key");
  field.readOnly = true;
  field.value = s.spotlight_hotkey ?? DEFAULT_COMBINATION;
  field.setAttribute("aria-label", "Item search key combination");
  const status = el("div", "status");
  let chosen = field.value;

  const say = (text, bad = false) => {
    status.className = bad ? "status err" : "status";
    status.textContent = text;
  };
  const isOn = () => sw.classList.contains("on");
  const apply = async (key) => {
    try {
      const saved = await invoke("set_spotlight_hotkey", { key });
      setSwitch(sw, saved !== null && saved !== undefined);
      if (saved) chosen = saved;
      field.value = chosen;
      say("");
    } catch (e) {
      field.value = chosen;
      say(String(e), true);
    }
  };

  sw.onclick = () => apply(isOn() ? null : chosen);
  field.onfocus = () => {
    field.dataset.recording = "1";
    field.value = "Press the keys…";
  };
  field.onblur = () => {
    delete field.dataset.recording;
    field.value = chosen;
  };
  field.onkeydown = (e) => {
    if (MODIFIER_CODES.test(e.code)) return;
    const { mods, key } = combination(e);
    if (e.code === "Tab" && !mods.length) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape" && !mods.length) {
      field.blur();
      return;
    }
    if (!key) return say("That key cannot be used.", true);
    if (!mods.length) return say("Hold at least one of Ctrl, Alt, Shift or Win.", true);
    const text = [...mods, key].join("+");
    field.blur();
    if (isOn()) apply(text);
    else {
      chosen = text;
      field.value = text;
      say("");
    }
  };

  const line = el("div", "hk-line");
  line.append(sw, field);
  row.append(line, status);
  if (s.spotlight_hotkey) {
    invoke("hotkey_error")
      .then((why) => why && say(why, true))
      .catch(() => {});
  }
  return row;
}
