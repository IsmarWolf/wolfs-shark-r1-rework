import { invoke, isDesktop, webHidSupported, connectMouse } from "./device";
import { mountMouse, BUTTONS, type ButtonRole } from "./mouse3d";

// ---------- Types & constants ----------
type Device = { connection: string; product: string; battery: number | null; asleep: boolean; dpi_stage: number | null } | null;
type MacroEvent = { key: number; down: boolean; delay: number };
type Macro = { id: string; name: string; events: MacroEvent[] };
type Binding =
  | { kind: "action"; id: string }
  | { kind: "keys"; mods: number; key: number }
  | { kind: "macro"; macro: string; mode: 0 | 1 | 2; repeat: number }
  // Rapid fire while held, sent as a one-click macro. cps is the programmed (nominal) clicks per second.
  | { kind: "rapid"; cps: number };
type Profile = {
  name: string;
  stages: number[];
  active: number;
  rate: number;
  angleSnap: boolean;
  ripple: boolean;
  sleep: number; // half-minutes, 1..60
  deepSleep: number; // minutes, 1..60
  debounce: number; // ms, 2..25
  bindings: Partial<Record<ButtonRole, Binding>>;
};
type Store = { profiles: Profile[]; current: number; macros: Macro[] };
type Section = "dpi" | "rate" | "power" | "buttons";

const DPI_MIN = 100, DPI_MAX = 18000, MAX_STAGES = 8, MAX_MACRO_EVENTS = 46;
const RATES = [125, 250, 500, 1000];
const RATE_HINT: Record<number, string> = { 125: "Power saving", 250: "Office", 500: "Gaming", 1000: "E-sports · most responsive, uses more battery" };
// Same order as the firmware's default stage LED colors.
const STAGE_COLORS = ["#ff3b3b", "#3bff7a", "#3b7bff", "#ffe53b", "#3bf3ff", "#ff3bf0", "#ff7a1a", "#ffffff"];
const STORE_KEY = "r1-store";

// Wire bytes per action, from the vendor app's function table (Mouse.exe 0x41c818).
type Action = { id: string; label: string; group: string; wire: [number, number, number] };
const A = (group: string, list: [string, string, number, number?, number?][]): Action[] =>
  list.map(([id, label, a, b = 0, c = 0]) => ({ id, label, group, wire: [a, b, c] }));
const CTRL = 1, SHIFT = 2, ALT = 4, WIN = 8;
const ACTIONS: Action[] = [
  ...A("Mouse", [
    ["left", "Left click", 0x02], ["right", "Right click", 0x03], ["middle", "Middle click", 0x04],
    ["back", "Back", 0x05], ["forward", "Forward", 0x06], ["double", "Double click", 0x07],
    ["fire", "Rapid fire", 0x08], ["scroll_up", "Scroll up", 0x09], ["scroll_down", "Scroll down", 0x0a],
    ["tilt_left", "Scroll left", 0x0b], ["tilt_right", "Scroll right", 0x0c], ["easy_aim", "Easy aim (sniper DPI)", 0x10, 0, 3],
    ["off", "Disabled", 0x01],
  ]),
  ...A("DPI", [["dpi_cycle", "DPI cycle", 0x0d], ["dpi_up", "DPI up", 0x0e], ["dpi_down", "DPI down", 0x0f]]),
  ...A("Media", [
    ["play_pause", "Play / pause", 0x18], ["next_track", "Next track", 0x17], ["prev_track", "Previous track", 0x16],
    ["media_stop", "Stop", 0x19], ["vol_up", "Volume up", 0x1b], ["vol_down", "Volume down", 0x1c], ["mute", "Mute", 0x1a],
    ["media_player", "Open media player", 0x15],
  ]),
  ...A("Browser & apps", [
    ["br_back", "Browser back", 0x21], ["br_forward", "Browser forward", 0x20], ["br_refresh", "Refresh", 0x24],
    ["br_stop", "Stop loading", 0x22], ["br_home", "Home page", 0x25], ["br_search", "Search", 0x26],
    ["br_favorites", "Bookmarks", 0x11, CTRL | SHIFT, 0x12], ["email", "Email", 0x1e], ["calculator", "Calculator", 0x1d],
    ["my_computer", "This PC", 0x23],
  ]),
  ...A("Shortcuts", [
    ["copy", "Copy", 0x11, CTRL, 0x06], ["paste", "Paste", 0x11, CTRL, 0x19], ["cut", "Cut", 0x11, CTRL, 0x1b],
    ["undo", "Undo", 0x11, CTRL, 0x1d], ["redo", "Redo", 0x11, CTRL, 0x1c], ["select_all", "Select all", 0x11, CTRL, 0x04],
    ["find", "Find", 0x11, CTRL, 0x09], ["save", "Save", 0x11, CTRL, 0x16], ["print", "Print", 0x11, CTRL, 0x13],
    ["new", "New", 0x11, CTRL, 0x11], ["open", "Open", 0x11, CTRL, 0x12], ["zoom_in", "Zoom in", 0x11, CTRL, 0x2e],
    ["zoom_out", "Zoom out", 0x11, CTRL, 0x2d], ["switch_window", "Switch window (Alt+Tab)", 0x11, ALT, 0x2b],
    ["close_window", "Close window (Alt+F4)", 0x11, ALT, 0x3d], ["desktop", "Show desktop", 0x11, WIN, 0x07],
    ["run", "Run dialog", 0x11, WIN, 0x15], ["lock", "Lock PC", 0x11, WIN, 0x0f], ["screenshot", "Screenshot (Snip)", 0x11, WIN | SHIFT, 0x16],
  ]),
];
const ACTION = Object.fromEntries(ACTIONS.map((a) => [a.id, a]));

// Firmware button slots per role (vendor rows 1-6 = slots 0,1,2,6,7,3); the rest keep vendor defaults.
const SLOT: Record<ButtonRole, number> = { left_click: 0, right_click: 1, middle_scroll: 2, dpi: 3, side_forward: 6, side_back: 7 };
const DEFAULT_SLOTS: [number, number, number][] = [
  [2, 0, 0], [3, 0, 0], [4, 0, 0], [0x0d, 0, 0], [0x3c, 0, 0], [0x0f, 0, 0], [6, 0, 0], [5, 0, 0],
  ...Array.from({ length: 8 }, (): [number, number, number] => [1, 0, 0]), [9, 0, 0], [0x0a, 0, 0],
];
const DEFAULT_ACTION: Record<ButtonRole, string> = {
  left_click: "left", right_click: "right", middle_scroll: "middle", dpi: "dpi_cycle", side_forward: "forward", side_back: "back",
};
const MACRO_MODES = ["Play a set number of times", "Repeat until any key is pressed", "Repeat while held"];

// KeyboardEvent.code -> HID usage. Mouse buttons in macros use 0xf1..0xf5 (left, right, middle, forward, back).
const HID: Record<string, number> = {
  Enter: 40, Escape: 41, Backspace: 42, Tab: 43, Space: 44, Minus: 45, Equal: 46, BracketLeft: 47, BracketRight: 48,
  Backslash: 49, Semicolon: 51, Quote: 52, Backquote: 53, Comma: 54, Period: 55, Slash: 56, CapsLock: 57,
  PrintScreen: 70, ScrollLock: 71, Pause: 72, Insert: 73, Home: 74, PageUp: 75, Delete: 76, End: 77, PageDown: 78,
  ArrowRight: 79, ArrowLeft: 80, ArrowDown: 81, ArrowUp: 82, NumLock: 83, NumpadDivide: 84, NumpadMultiply: 85,
  NumpadSubtract: 86, NumpadAdd: 87, NumpadEnter: 88, NumpadDecimal: 99, IntlBackslash: 100, ContextMenu: 101,
  ControlLeft: 0xe0, ShiftLeft: 0xe1, AltLeft: 0xe2, MetaLeft: 0xe3, ControlRight: 0xe4, ShiftRight: 0xe5, AltRight: 0xe6, MetaRight: 0xe7,
};
for (let i = 0; i < 26; i++) HID[`Key${String.fromCharCode(65 + i)}`] = 4 + i;
for (let i = 1; i <= 9; i++) HID[`Digit${i}`] = 29 + i;
HID.Digit0 = 39;
for (let i = 1; i <= 12; i++) HID[`F${i}`] = 57 + i;
for (let i = 13; i <= 24; i++) HID[`F${i}`] = 91 + i;
for (let i = 1; i <= 9; i++) HID[`Numpad${i}`] = 88 + i;
HID.Numpad0 = 98;
const MOUSE_KEYS: Record<number, string> = { 0xf1: "Left click", 0xf2: "Right click", 0xf3: "Middle click", 0xf4: "Forward", 0xf5: "Back" };
const KEY_NAME: Record<number, string> = { ...MOUSE_KEYS };
for (const [code, usage] of Object.entries(HID))
  KEY_NAME[usage] ??= code.replace(/^Key|^Digit/, "").replace(/Left$|Right$/, (s) => (usage >= 0xe0 ? ` ${s}` : s));
const MOD_KEYS: Record<string, number> = { ControlLeft: CTRL, ControlRight: CTRL, ShiftLeft: SHIFT, ShiftRight: SHIFT, AltLeft: ALT, AltRight: ALT, MetaLeft: WIN, MetaRight: WIN };

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const el = <K extends keyof HTMLElementTagNameMap>(tag: K, cls = "", text = "") => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text) e.textContent = text;
  return e;
};
const uid = () => Math.random().toString(36).slice(2, 10);
const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(v) || lo));
const clampDpi = (v: number) => Math.min(DPI_MAX, Math.max(DPI_MIN, Math.round(v / 100) * 100 || DPI_MIN));
const comboText = (mods: number, key: number) =>
  [mods & CTRL && "Ctrl", mods & SHIFT && "Shift", mods & ALT && "Alt", mods & WIN && "Win", KEY_NAME[key] ?? `#${key}`].filter(Boolean).join(" + ");

// ---------- Store ----------
function newProfile(name: string): Profile {
  return { name, stages: [800, 1600, 2400, 3200, 5000, 18000], active: 1, rate: 1000, angleSnap: false, ripple: false, sleep: 1, deepSleep: 10, debounce: 4, bindings: {} };
}

function loadStore(): Store {
  try {
    const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? "");
    if (Array.isArray(s.profiles) && s.profiles.length) return { ...s, current: Math.min(s.current ?? 0, s.profiles.length - 1) };
  } catch {}
  const p = newProfile("Default");
  try {
    // Carry over DPI and polling rate from the previous single-profile version.
    const old = JSON.parse(localStorage.getItem("r1-state") ?? "");
    if (Array.isArray(old.stages) && old.stages.length) Object.assign(p, { stages: old.stages, active: old.active ?? 0, rate: old.rate ?? 1000 });
  } catch {}
  return { profiles: [p], current: 0, macros: [] };
}

let store = loadStore();
const prof = () => store.profiles[store.current];
const persist = () => {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {}
};

const dirty = new Set<Section>();
function touch(...s: Section[]) {
  s.forEach((x) => dirty.add(x));
  persist();
  renderApplyBar();
}

// ---------- UI helpers ----------
let toastTimer = 0;
function toast(msg: string, kind: "ok" | "err" = "ok") {
  const t = $("toast");
  t.textContent = msg;
  t.className = `toast toast-${kind}`;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => (t.hidden = true), 3600);
}

function download(name: string, data: unknown) {
  const a = el("a");
  a.href = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

function pickJson(onLoad: (data: any) => void) {
  const input = $<HTMLInputElement>("file-input");
  input.value = "";
  input.onchange = async () => {
    try {
      onLoad(JSON.parse(await input.files![0].text()));
    } catch (e) {
      toast(`Could not read that file: ${e}`, "err");
    }
  };
  input.click();
}

/** Two-step confirm on a button: first click arms it, second within 3 s runs `fn`. */
function confirmClick(btn: HTMLButtonElement, label: string, fn: () => void) {
  const original = btn.textContent;
  btn.addEventListener("click", () => {
    if (btn.dataset.armed) {
      delete btn.dataset.armed;
      btn.textContent = original;
      fn();
      return;
    }
    btn.dataset.armed = "1";
    btn.textContent = label;
    setTimeout(() => {
      delete btn.dataset.armed;
      btn.textContent = original;
    }, 3000);
  });
}

// ---------- Tabs ----------
function showTab(name: string) {
  document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.classList.toggle("is-on", b.dataset.tab === name));
  document.querySelectorAll<HTMLElement>(".tab").forEach((p) => (p.hidden = p.dataset.panel !== name));
}
document.querySelectorAll<HTMLButtonElement>(".tabs button").forEach((b) => b.addEventListener("click", () => showTab(b.dataset.tab!)));

// ---------- Performance ----------
let liveStage: number | null = null;

function renderReadout() {
  const p = prof();
  $("readout-dpi").textContent = p.stages[p.active].toLocaleString();
  $("readout-dpi").style.setProperty("--stage-color", STAGE_COLORS[p.active]);
  const onMouse = liveStage != null && liveStage !== p.active ? ` · mouse is on stage ${liveStage + 1}` : "";
  $("readout-meta").textContent = `Stage ${p.active + 1} of ${p.stages.length} · ${p.rate} Hz · ${p.name}${onMouse}`;
}

function renderStages() {
  const p = prof();
  const list = $("stages");
  list.replaceChildren();
  p.stages.forEach((dpi, i) => {
    const li = el("li", "stage" + (i === p.active ? " is-active" : ""));
    li.style.setProperty("--stage-color", STAGE_COLORS[i]);
    li.innerHTML = `
      <button class="stage-pick" type="button" aria-label="Make stage ${i + 1} active" title="Make active">
        <span class="stage-dot"></span><span class="stage-num">${i + 1}</span>
      </button>
      <input class="stage-slider" type="range" min="${DPI_MIN}" max="${DPI_MAX}" step="100" aria-label="Stage ${i + 1} DPI" />
      <input class="stage-input" type="number" min="${DPI_MIN}" max="${DPI_MAX}" step="100" aria-label="Stage ${i + 1} DPI value" />
      <button class="stage-del" type="button" aria-label="Remove stage ${i + 1}" ${p.stages.length === 1 ? "disabled" : ""}>×</button>`;
    const slider = li.querySelector<HTMLInputElement>(".stage-slider")!;
    const input = li.querySelector<HTMLInputElement>(".stage-input")!;
    const fill = () => slider.style.setProperty("--fill", `${((p.stages[i] - DPI_MIN) / (DPI_MAX - DPI_MIN)) * 100}%`);
    slider.value = input.value = String(dpi);
    fill();
    const setDpi = (v: number) => {
      p.stages[i] = clampDpi(v);
      slider.value = input.value = String(p.stages[i]);
      fill();
      renderReadout();
      touch("dpi");
    };
    slider.addEventListener("input", () => setDpi(+slider.value));
    input.addEventListener("change", () => setDpi(+input.value));
    li.querySelector(".stage-pick")!.addEventListener("click", () => {
      p.active = i;
      touch("dpi");
      renderPerf();
    });
    li.querySelector(".stage-del")!.addEventListener("click", () => {
      p.stages.splice(i, 1);
      if (p.active >= p.stages.length) p.active = p.stages.length - 1;
      else if (p.active > i) p.active--;
      touch("dpi");
      renderPerf();
    });
    list.append(li);
  });
  $<HTMLButtonElement>("add-stage").disabled = p.stages.length >= MAX_STAGES;
}

function renderRates() {
  const p = prof();
  const box = $("rates");
  box.replaceChildren();
  for (const hz of RATES) {
    const b = el("button", hz === p.rate ? "is-on" : "");
    b.type = "button";
    b.role = "radio";
    b.ariaChecked = String(hz === p.rate);
    b.innerHTML = `${hz}<small>Hz</small>`;
    b.addEventListener("click", () => {
      p.rate = hz;
      touch("rate");
      renderPerf();
    });
    box.append(b);
  }
  $("rate-hint").textContent = RATE_HINT[p.rate] ?? "";
}

function renderPerf() {
  renderStages();
  renderRates();
  renderReadout();
  $<HTMLInputElement>("angle-snap").checked = prof().angleSnap;
  $<HTMLInputElement>("ripple").checked = prof().ripple;
}

$("add-stage").addEventListener("click", () => {
  const p = prof();
  if (p.stages.length >= MAX_STAGES) return;
  p.stages.push(clampDpi(p.stages[p.stages.length - 1] + 400));
  touch("dpi");
  renderPerf();
});
$("angle-snap").addEventListener("change", (e) => {
  prof().angleSnap = (e.target as HTMLInputElement).checked;
  touch("dpi");
});
$("ripple").addEventListener("change", (e) => {
  prof().ripple = (e.target as HTMLInputElement).checked;
  touch("dpi");
});

// ---------- Buttons ----------
let selected: ButtonRole | null = null;
let view: Awaited<ReturnType<typeof mountMouse>> | null = null;
let capturing = false;
let pickerQuery = "";

const bindingOf = (role: ButtonRole): Binding => prof().bindings[role] ?? { kind: "action", id: DEFAULT_ACTION[role] };

// The mouse stores delays as odd multiples of 10 ms (Mouse.exe ORs a flag into bit 0), so one click
// (press + release) can only last 20, 40, 60 … ms. These are the speeds that actually exist.
const RAPID_STEPS = [25, 17, 13, 10, 8, 6, 5, 4, 3, 2, 1].map((k) => ({ k, cps: 50 / k })); // period = 20k ms
const nearestStep = (cps: number) => RAPID_STEPS.reduce((a, b) => (Math.abs(b.cps - cps) < Math.abs(a.cps - cps) ? b : a));
// The mouse adds time per click. Measured on a real R1 (2.4G): programmed 20 ms -> ~32/s, 60 ms -> ~13/s;
// a straight-line fit of those two gives real period ≈ 1.14 × programmed + 8.4 ms.
const realCps = (cps: number) => 1000 / (1.14 * (1000 / cps) + 8.4);
const cpsText = (cps: number) => `≈${Math.round(realCps(cps))}/s`;
const RAPID_DEFAULT: Binding = { kind: "rapid", cps: 50 / 3 };
/** One left click per loop, repeated while the button is held; press/release delays set the speed. */
function rapidMacro(b: { cps: number }) {
  const { k } = nearestStep(b.cps);
  const press = 10 * (k % 2 ? k : k - 1); // both halves odd multiples of 10 ms, summing to 20k
  return {
    mode: 2,
    repeat: 1,
    events: [{ key: 0xf1, down: true, delay: press }, { key: 0xf1, down: false, delay: 20 * k - press }],
  };
}

function describe(b: Binding) {
  if (b.kind === "rapid") return `Rapid fire · ${cpsText(nearestStep(b.cps).cps)}`;
  if (b.kind === "action") return ACTION[b.id]?.label ?? "Unknown";
  if (b.kind === "keys") return comboText(b.mods, b.key);
  const m = store.macros.find((x) => x.id === b.macro);
  return m ? `Macro · ${m.name}` : "Macro (missing)";
}

const COMMON = ["left", "right", "middle", "back", "forward", "dpi_cycle", "fire", "double", "off"];
type EditorMode = "action" | "keys" | "macro";
let editorMode: EditorMode = "action";

function setBinding(role: ButtonRole, b: Binding) {
  if (b.kind === "action" && b.id === DEFAULT_ACTION[role]) delete prof().bindings[role];
  else prof().bindings[role] = b;
  touch("buttons");
  renderButtons();
  renderBinding();
}

function selectButton(role: ButtonRole) {
  selected = role;
  capturing = false;
  pickerQuery = "";
  const k = bindingOf(role).kind;
  editorMode = k === "rapid" ? "action" : k;
  view?.select(role);
  showTab("buttons");
  renderButtons();
  renderBinding();
}

function closeEditor() {
  selected = null;
  capturing = false;
  view?.select(null);
  renderButtons();
  renderBinding();
}

function renderButtons() {
  const list = $("buttons");
  list.replaceChildren();
  for (const role of Object.keys(BUTTONS) as ButtonRole[]) {
    const b = el("button", "row");
    b.type = "button";
    b.append(el("span", "row-title", BUTTONS[role]), el("span", "row-value" + (prof().bindings[role] ? " changed" : ""), describe(bindingOf(role))), el("span", "chev", "›"));
    b.addEventListener("click", () => {
      view?.press(role);
      selectButton(role);
    });
    const li = el("li");
    li.append(b);
    list.append(li);
  }
}

function rapidSettings(role: ButtonRole, cur: Extract<Binding, { kind: "rapid" }>) {
  const box = el("div", "rapid");
  box.append(el("div", "rapid-title", "Rapid fire · clicks while held"));
  const row = el("label", "slider-row");
  const sp = el("input");
  const idx = RAPID_STEPS.indexOf(nearestStep(cur.cps));
  Object.assign(sp, { type: "range", min: "0", max: String(RAPID_STEPS.length - 1), step: "1", value: String(idx) });
  const out = el("output", "", cpsText(RAPID_STEPS[idx].cps));
  sp.addEventListener("input", () => (out.textContent = cpsText(RAPID_STEPS[+sp.value].cps)));
  sp.addEventListener("change", () => setBinding(role, { kind: "rapid", cps: RAPID_STEPS[+sp.value].cps }));
  row.append(el("span", "", "Speed"), sp, out);
  box.append(row, el("p", "note", "Estimated from measurements on this mouse; may vary a little with battery and connection."));
  return box;
}

function renderBinding() {
  const box = $("binding");
  $("buttons-home").hidden = !!selected;
  box.hidden = !selected;
  box.replaceChildren();
  if (!selected) return;
  const role = selected;
  const cur = bindingOf(role);

  // Header: back, name, what it does now
  const back = el("button", "back", "← Buttons");
  back.addEventListener("click", closeEditor);
  const head = el("div", "editor-head");
  const title = el("div");
  title.append(el("h3", "", BUTTONS[role]), el("p", "now", `Now: ${describe(cur)}`));
  head.append(title);
  if (prof().bindings[role]) {
    const reset = el("button", "ghost", "Reset");
    reset.title = `Back to ${ACTION[DEFAULT_ACTION[role]].label}`;
    reset.addEventListener("click", () => {
      editorMode = "action";
      setBinding(role, { kind: "action", id: DEFAULT_ACTION[role] });
    });
    head.append(reset);
  }
  box.append(back, head);

  // One choice at a time
  const seg = el("div", "segmented three");
  for (const [mode, label] of [["action", "Action"], ["keys", "Key combo"], ["macro", "Macro"]] as [EditorMode, string][]) {
    const b = el("button", mode === editorMode ? "is-on" : "", label);
    b.type = "button";
    b.addEventListener("click", () => {
      editorMode = mode;
      capturing = false;
      renderBinding();
    });
    seg.append(b);
  }
  box.append(seg);

  if (editorMode === "keys") {
    const cap = el("button", "capture" + (capturing ? " rec" : ""));
    cap.type = "button";
    cap.append(
      el("b", "", capturing ? "Press the keys now" : cur.kind === "keys" ? comboText(cur.mods, cur.key) : "Click to record"),
      el("small", "", capturing ? "Hold modifiers (Ctrl, Shift, Alt, Win), then press a key · Esc cancels" : "e.g. Ctrl + Shift + T"),
    );
    cap.addEventListener("click", () => {
      capturing = !capturing;
      renderBinding();
    });
    box.append(cap);
    return;
  }

  if (editorMode === "macro") {
    if (!store.macros.length) {
      const empty = el("div", "empty");
      const go = el("button", "secondary", "Create a macro");
      go.addEventListener("click", () => showTab("macros"));
      empty.append(el("p", "", "No macros yet."), go);
      box.append(empty);
      return;
    }
    const field = (label: string, control: HTMLElement) => {
      const l = el("label", "field");
      l.append(el("span", "", label), control);
      box.append(l);
    };
    const sel = el("select");
    sel.append(new Option("Choose…", ""));
    store.macros.forEach((m) => sel.append(new Option(m.name, m.id, false, cur.kind === "macro" && cur.macro === m.id)));
    sel.addEventListener("change", () => sel.value && setBinding(role, { kind: "macro", macro: sel.value, mode: 0, repeat: 1 }));
    field("Macro", sel);
    if (cur.kind === "macro") {
      const mode = el("select");
      MACRO_MODES.forEach((label, i) => mode.append(new Option(label, String(i), false, cur.mode === i)));
      mode.addEventListener("change", () => setBinding(role, { ...cur, mode: +mode.value as 0 | 1 | 2 }));
      field("Plays", mode);
      if (cur.mode === 0) {
        const rep = el("input");
        Object.assign(rep, { type: "number", min: "1", max: "255", value: String(cur.repeat) });
        rep.addEventListener("change", () => setBinding(role, { ...cur, repeat: clamp(+rep.value, 1, 255) }));
        field("Times", rep);
      }
    }
    return;
  }

  // Actions: search, common ones up front, the rest folded into groups.
  const search = el("input", "search");
  Object.assign(search, { type: "search", placeholder: "Search actions", value: pickerQuery });
  const list = el("div", "action-list");
  box.append(search, list);
  const item = (a: Action) => {
    const on = a.id === "fire" ? cur.kind === "rapid" : cur.kind === "action" && cur.id === a.id;
    const b = el("button", "action" + (on ? " is-on" : ""));
    b.type = "button";
    b.append(el("span", "", a.label));
    if (a.id === DEFAULT_ACTION[role]) b.append(el("small", "", "default"));
    if (on) b.append(el("span", "check", "✓"));
    b.addEventListener("click", () => setBinding(role, a.id === "fire" ? (cur.kind === "rapid" ? cur : RAPID_DEFAULT) : { kind: "action", id: a.id }));
    if (a.id !== "fire" || cur.kind !== "rapid") return b;
    // Rapid fire's settings open right under its row.
    const wrap = el("div");
    wrap.append(b, rapidSettings(role, cur));
    return wrap;
  };
  const fill = () => {
    list.replaceChildren();
    const q = pickerQuery.trim().toLowerCase();
    if (q) {
      const hits = ACTIONS.filter((a) => a.label.toLowerCase().includes(q) || a.group.toLowerCase().includes(q));
      list.append(...(hits.length ? hits.map(item) : [el("p", "note", "Nothing matches. Try “Key combo” for any shortcut.")]));
      return;
    }
    list.append(...COMMON.map((id) => item(ACTION[id])));
    for (const group of [...new Set(ACTIONS.map((a) => a.group))]) {
      const items = ACTIONS.filter((a) => a.group === group && !COMMON.includes(a.id));
      if (!items.length) continue;
      const d = el("details", "group");
      d.open = cur.kind === "action" && items.some((a) => a.id === cur.id);
      const sum = el("summary", "", group === "Mouse" ? "More mouse actions" : group);
      sum.append(el("small", "", String(items.length)));
      d.append(sum, ...items.map(item));
      list.append(d);
    }
  };
  search.addEventListener("input", () => {
    pickerQuery = search.value;
    fill();
  });
  fill();
}

addEventListener(
  "keydown",
  (e) => {
    if (!capturing || !selected) return;
    e.preventDefault();
    e.stopPropagation();
    if (e.code === "Escape") {
      capturing = false;
      return renderBinding();
    }
    if (MOD_KEYS[e.code] || HID[e.code] == null) return;
    const mods = (e.ctrlKey ? CTRL : 0) | (e.shiftKey ? SHIFT : 0) | (e.altKey ? ALT : 0) | (e.metaKey ? WIN : 0);
    capturing = false;
    setBinding(selected, { kind: "keys", mods, key: HID[e.code] });
  },
  true,
);

$("reset-buttons").addEventListener("click", () => {
  prof().bindings = {};
  touch("buttons");
  renderButtons();
  renderBinding();
});

/** Slot bytes for all 18 slots plus the macros the bound buttons need. */
function buttonPayload() {
  const slots = DEFAULT_SLOTS.map((s) => [...s] as [number, number, number]);
  const macros: { slot: number; mode: number; repeat: number; events: MacroEvent[] }[] = [];
  for (const role of Object.keys(SLOT) as ButtonRole[]) {
    const b = bindingOf(role), i = SLOT[role];
    if (b.kind === "action") slots[i] = [...ACTION[b.id].wire];
    else if (b.kind === "keys") slots[i] = [0x11, b.mods, b.key];
    else if (b.kind === "rapid") {
      slots[i] = [0x12, 0, i + 1];
      macros.push({ slot: i + 1, ...rapidMacro(b) });
    }
    else {
      const m = store.macros.find((x) => x.id === b.macro);
      if (!m?.events.length) throw new Error(`${BUTTONS[role]}: its macro is missing or empty`);
      slots[i] = [0x12, 0, i + 1];
      macros.push({ slot: i + 1, mode: b.mode, repeat: b.repeat, events: m.events });
    }
  }
  return { slots, macros };
}

// ---------- Macros ----------
let editing: string | null = null;
let recording = false;
let lastEventAt = 0;
let fixedDelay: number | null = null; // null = record real timing

function renderMacroList() {
  const list = $("macro-list");
  list.replaceChildren();
  if (!store.macros.length) list.append(el("li", "note", "No macros yet. Create one, press Record and type."));
  for (const m of store.macros) {
    const b = el("button", m.id === editing ? "is-on" : "", m.name);
    b.type = "button";
    b.append(el("small", "", `${m.events.length}`));
    b.addEventListener("click", () => {
      editing = m.id;
      recording = false;
      renderMacros();
    });
    const li = el("li");
    li.append(b);
    list.append(li);
  }
}

function renderMacroEditor() {
  const box = $("macro-editor");
  box.replaceChildren();
  const m = store.macros.find((x) => x.id === editing);
  if (!m) {
    box.append(el("p", "note", "Select or create a macro to edit it. Assign it to a button from the Buttons tab."));
    return;
  }
  const changed = () => {
    persist();
    // Buttons already pointing at this macro need re-sending.
    if (Object.values(prof().bindings).some((b) => b?.kind === "macro" && b.macro === m.id)) touch("buttons");
  };

  const name = el("input", "title-input");
  Object.assign(name, { value: m.name, maxLength: 24, ariaLabel: "Macro name" });
  name.addEventListener("change", () => {
    m.name = name.value.trim() || "Macro";
    changed();
    renderMacroList();
    renderButtons();
  });
  box.append(name);

  const bar = el("div", "macro-head");
  const rec = el("button", "secondary" + (recording ? " rec" : ""), recording ? "■ Stop" : "● Record");
  rec.addEventListener("click", () => {
    recording = !recording;
    lastEventAt = 0;
    renderMacroEditor();
  });
  const timing = el("select");
  timing.title = "Delay between recorded steps";
  [["Real timing", ""], ["Fixed 10 ms", "10"], ["Fixed 50 ms", "50"], ["Fixed 100 ms", "100"]].forEach(([l, v]) =>
    timing.append(new Option(l, v, false, String(fixedDelay ?? "") === v)),
  );
  timing.addEventListener("change", () => (fixedDelay = timing.value ? +timing.value : null));
  const addMouse = el("select");
  addMouse.append(new Option("+ Mouse click", ""));
  Object.entries(MOUSE_KEYS).forEach(([k, l]) => addMouse.append(new Option(l, k)));
  addMouse.addEventListener("change", () => {
    const key = +addMouse.value;
    if (!key) return;
    pushEvents(m, [{ key, down: true, delay: 30 }, { key, down: false, delay: 30 }]);
    changed();
    renderMacros();
  });
  bar.append(rec, timing, addMouse);
  box.append(bar);

  if (recording) {
    const pad = el("div", "rec-pad", "Recording · type, or click in this box to record mouse buttons");
    pad.tabIndex = 0;
    pad.addEventListener("contextmenu", (e) => e.preventDefault());
    const mouseKey = [0xf1, 0xf3, 0xf2, 0xf5, 0xf4];
    const onMouse = (down: boolean) => (e: MouseEvent) => {
      e.preventDefault();
      recordEvent(m, mouseKey[e.button] ?? 0xf1, down);
    };
    pad.addEventListener("mousedown", onMouse(true));
    pad.addEventListener("mouseup", onMouse(false));
    box.append(pad);
    setTimeout(() => pad.focus());
  }

  const ol = el("ol", "macro");
  if (!m.events.length) ol.append(el("li", "note", "Empty. Press Record, then type or click."));
  m.events.forEach((s, i) => {
    const li = el("li");
    li.append(el("span", "step-dir", s.down ? "▼" : "▲"), el("span", "step-key", KEY_NAME[s.key] ?? `#${s.key}`));
    const delay = el("input");
    Object.assign(delay, { type: "number", min: "0", max: "60000", step: "10", value: String(s.delay), ariaLabel: `Delay after step ${i + 1} (ms)` });
    delay.addEventListener("change", () => {
      s.delay = clamp(+delay.value, 0, 60000);
      delay.value = String(s.delay);
      changed();
    });
    const up = el("button", "icon", "↑");
    up.disabled = i === 0;
    up.addEventListener("click", () => {
      [m.events[i - 1], m.events[i]] = [m.events[i], m.events[i - 1]];
      changed();
      renderMacroEditor();
    });
    const del = el("button", "icon stage-del", "×");
    del.ariaLabel = `Remove step ${i + 1}`;
    del.addEventListener("click", () => {
      m.events.splice(i, 1);
      changed();
      renderMacros();
    });
    li.append(delay, el("small", "", "ms"), up, del);
    ol.append(li);
  });
  box.append(ol, el("p", "note", `${m.events.length} / ${MAX_MACRO_EVENTS} steps · delay is the wait after each step`));

  const actions = el("div", "row-actions");
  const dup = el("button", "secondary", "Duplicate");
  dup.addEventListener("click", () => {
    const copy = { ...structuredClone(m), id: uid(), name: `${m.name} copy`.slice(0, 24) };
    store.macros.push(copy);
    editing = copy.id;
    persist();
    renderMacros();
  });
  const exp = el("button", "secondary", "Export");
  exp.addEventListener("click", () => download(`${m.name}.r1macro.json`, { r1macro: 1, name: m.name, events: m.events }));
  const del = el("button", "secondary danger", "Delete");
  confirmClick(del, "Click again to delete", () => {
    store.macros = store.macros.filter((x) => x.id !== m.id);
    for (const p of store.profiles)
      for (const [r, b] of Object.entries(p.bindings)) if (b?.kind === "macro" && b.macro === m.id) delete p.bindings[r as ButtonRole];
    editing = null;
    touch("buttons");
    renderMacros();
    renderButtons();
  });
  actions.append(dup, exp, del);
  box.append(actions);
}

function pushEvents(m: Macro, events: MacroEvent[]) {
  if (m.events.length + events.length > MAX_MACRO_EVENTS) {
    recording = false;
    toast(`The mouse holds at most ${MAX_MACRO_EVENTS} steps per macro`, "err");
    return false;
  }
  m.events.push(...events);
  return true;
}

function recordEvent(m: Macro, key: number, down: boolean) {
  const now = performance.now();
  // The delay belongs to the previous step: "wait this long before the next one".
  if (m.events.length && lastEventAt) m.events[m.events.length - 1].delay = fixedDelay ?? clamp(now - lastEventAt, 1, 60000);
  lastEventAt = now;
  if (pushEvents(m, [{ key, down, delay: fixedDelay ?? 10 }])) persist();
  renderMacros();
}

function onMacroKey(e: KeyboardEvent) {
  const m = recording && store.macros.find((x) => x.id === editing);
  if (!m || e.repeat) return;
  e.preventDefault();
  e.stopPropagation();
  const key = HID[e.code];
  if (key != null) recordEvent(m, key, e.type === "keydown");
}
addEventListener("keydown", onMacroKey, true);
addEventListener("keyup", onMacroKey, true);

function renderMacros() {
  renderMacroList();
  renderMacroEditor();
}

function importMacro(d: any): Macro | null {
  if (!Array.isArray(d?.events)) return null;
  const events = d.events
    .filter((e: any) => Number.isInteger(e?.key) && e.key >= 0 && e.key <= 255)
    .slice(0, MAX_MACRO_EVENTS)
    .map((e: any) => ({ key: e.key, down: !!e.down, delay: clamp(+e.delay, 0, 60000) }));
  return { id: uid(), name: String(d.name ?? "Imported").slice(0, 24), events };
}

$("macro-new").addEventListener("click", () => {
  const m: Macro = { id: uid(), name: `Macro ${store.macros.length + 1}`, events: [] };
  store.macros.push(m);
  editing = m.id;
  recording = false;
  persist();
  renderMacros();
});
$("macro-import").addEventListener("click", () =>
  pickJson((d) => {
    const m = importMacro(d);
    if (!m) return toast("That file isn't an R1 macro", "err");
    store.macros.push(m);
    editing = m.id;
    persist();
    renderMacros();
    toast(`Imported macro “${m.name}”`);
  }),
);

// ---------- Profiles ----------
function renderProfiles() {
  const sel = $<HTMLSelectElement>("profile-select");
  sel.replaceChildren(...store.profiles.map((p, i) => new Option(p.name, String(i), false, i === store.current)));
  const list = $("profile-list");
  list.replaceChildren();
  store.profiles.forEach((p, i) => {
    const li = el("li", i === store.current ? "is-on" : "");
    const name = el("input");
    Object.assign(name, { value: p.name, maxLength: 24, ariaLabel: "Profile name" });
    name.addEventListener("change", () => {
      p.name = name.value.trim() || `Profile ${i + 1}`;
      persist();
      renderProfiles();
      renderReadout();
    });
    const use = el("button", "secondary", i === store.current ? "Active" : "Use");
    use.disabled = i === store.current;
    use.addEventListener("click", () => switchProfile(i));
    const dup = el("button", "icon", "⧉");
    dup.title = "Duplicate";
    dup.addEventListener("click", () => {
      store.profiles.splice(i + 1, 0, { ...structuredClone(p), name: `${p.name} copy`.slice(0, 24) });
      persist();
      renderProfiles();
    });
    const exp = el("button", "icon", "⇩");
    exp.title = "Export";
    exp.addEventListener("click", () => {
      const used = new Set(Object.values(p.bindings).flatMap((b) => (b?.kind === "macro" ? [b.macro] : [])));
      download(`${p.name}.r1profile.json`, { r1profile: 1, profile: p, macros: store.macros.filter((m) => used.has(m.id)) });
    });
    const del = el("button", "icon stage-del", "×");
    del.title = "Delete";
    del.disabled = store.profiles.length === 1;
    confirmClick(del, "?", () => {
      store.profiles.splice(i, 1);
      if (store.current >= i && store.current > 0) store.current--;
      switchProfile(store.current);
    });
    li.append(name, use, dup, exp, del);
    list.append(li);
  });
}

function switchProfile(i: number) {
  store.current = i;
  selected = null;
  view?.select(null);
  touch("dpi", "rate", "power", "buttons");
  renderAll();
}

$("profile-select").addEventListener("change", (e) => switchProfile(+(e.target as HTMLSelectElement).value));
$("profile-new").addEventListener("click", () => {
  store.profiles.push(newProfile(`Profile ${store.profiles.length + 1}`));
  switchProfile(store.profiles.length - 1);
});
$("profile-import").addEventListener("click", () =>
  pickJson((d) => {
    const p = d?.profile;
    if (!p || !Array.isArray(p.stages)) return toast("That file isn't an R1 profile", "err");
    const base = newProfile(String(p.name ?? "Imported").slice(0, 24));
    const idMap = new Map<string, string>();
    for (const raw of Array.isArray(d.macros) ? d.macros : []) {
      const m = importMacro(raw);
      if (m) {
        idMap.set(raw.id, m.id);
        store.macros.push(m);
      }
    }
    const bindings: Profile["bindings"] = {};
    for (const [role, b] of Object.entries(p.bindings ?? {}) as [ButtonRole, any][]) {
      if (!(role in SLOT)) continue;
      if (b?.kind === "action" && ACTION[b.id]) bindings[role] = { kind: "action", id: b.id };
      else if (b?.kind === "keys" && KEY_NAME[b.key]) bindings[role] = { kind: "keys", mods: b.mods & 15, key: b.key };
      else if (b?.kind === "rapid") bindings[role] = { kind: "rapid", cps: nearestStep(+b.cps || 0).cps };
      else if (b?.kind === "macro" && idMap.has(b.macro))
        bindings[role] = { kind: "macro", macro: idMap.get(b.macro)!, mode: ([0, 1, 2].includes(b.mode) ? b.mode : 0) as 0 | 1 | 2, repeat: clamp(b.repeat, 1, 255) };
    }
    const stages = p.stages.slice(0, MAX_STAGES).map(clampDpi);
    store.profiles.push({
      ...base,
      stages: stages.length ? stages : base.stages,
      active: clamp(p.active, 0, Math.max(0, stages.length - 1)),
      rate: RATES.includes(p.rate) ? p.rate : base.rate,
      angleSnap: !!p.angleSnap,
      ripple: !!p.ripple,
      sleep: clamp(p.sleep ?? base.sleep, 1, 60),
      deepSleep: clamp(p.deepSleep ?? base.deepSleep, 1, 60),
      debounce: clamp(p.debounce ?? base.debounce, 2, 25),
      bindings,
    });
    switchProfile(store.profiles.length - 1);
    toast(`Imported profile “${base.name}”`);
  }),
);

// ---------- Device ----------
const sleepText = (v: number) => (v === 1 ? "30 s" : v % 2 ? `${(v / 2).toFixed(1)} min` : `${v / 2} min`);
const POWER: [string, keyof Profile, (v: number) => string][] = [
  ["sleep", "sleep", sleepText],
  ["deep-sleep", "deepSleep", (v) => `${v} min`],
  ["debounce", "debounce", (v) => `${v} ms`],
];
function renderDevice() {
  for (const [id, key, fmt] of POWER) {
    $<HTMLInputElement>(id).value = String(prof()[key]);
    $(`${id}-out`).textContent = fmt(prof()[key] as number);
  }
}
for (const [id, key, fmt] of POWER)
  $(id).addEventListener("input", (e) => {
    const v = +(e.target as HTMLInputElement).value;
    (prof()[key] as number) = v;
    $(`${id}-out`).textContent = fmt(v);
    touch("power");
  });

// Tray + start with Windows (both opt-in). The tray choice lives here; Rust only needs it at runtime.
const TRAY_KEY = "r1-tray";
const trayBox = $<HTMLInputElement>("tray"), autoBox = $<HTMLInputElement>("autostart");
trayBox.checked = (() => {
  try {
    return localStorage.getItem(TRAY_KEY) === "1";
  } catch {
    return false;
  }
})();
invoke("set_tray", { enabled: trayBox.checked }).catch(() => {});
invoke<boolean>("get_autostart").then((on) => (autoBox.checked = on)).catch(() => {});
trayBox.addEventListener("change", () => {
  try {
    localStorage.setItem(TRAY_KEY, trayBox.checked ? "1" : "0");
  } catch {}
  invoke("set_tray", { enabled: trayBox.checked }).catch((e) => toast(String(e), "err"));
});
autoBox.addEventListener("change", async () => {
  try {
    await invoke("set_autostart", { enabled: autoBox.checked });
    // Starting with Windows means starting in the tray, so turn the tray on with it.
    if (autoBox.checked && !trayBox.checked) {
      trayBox.checked = true;
      trayBox.dispatchEvent(new Event("change"));
    }
    toast(autoBox.checked ? "R1 Control will start with Windows" : "Removed from Windows startup");
  } catch (e) {
    autoBox.checked = !autoBox.checked;
    toast(String(e), "err");
  }
});

$("mouse-settings").addEventListener("click", () => invoke("open_mouse_settings").catch((e) => toast(String(e), "err")));
confirmClick($("factory-reset"), "Click again to reset the mouse", async () => {
  try {
    await invoke("factory_reset");
    toast("Mouse reset to factory settings. Press Apply to restore this profile.");
    touch("dpi", "rate", "power", "buttons");
  } catch (e) {
    toast(String(e), "err");
  }
});

// Web build: tray/autostart/Windows settings don't exist; the mouse needs a one-time WebHID grant.
if (!isDesktop) {
  $("app-card").hidden = true;
  $("mouse-settings").hidden = true;
  if (!webHidSupported) {
    // Full-screen notice; the button unlocks after a short countdown so it gets read, not clicked away.
    const warn = $("browser-warn"), ok = $<HTMLButtonElement>("browser-warn-ok");
    warn.hidden = false;
    let left = 5;
    const tick = () => {
      ok.disabled = left > 0;
      ok.textContent = left > 0 ? `I understand (${left})` : "I understand";
      if (left-- > 0) setTimeout(tick, 1000);
      else ok.focus();
    };
    tick();
    ok.addEventListener("click", () => (warn.hidden = true));
  }
  $("connect").addEventListener("click", () =>
    connectMouse()
      .then((ok) => (ok ? pollDevice() : toast("Pick the Attack Shark R1 in the list", "err")))
      .catch((e) => e?.name !== "NotFoundError" && toast(e instanceof Error ? e.message : String(e), "err")),
  );
}

async function pollDevice() {
  let dev: Device = null;
  try {
    dev = await invoke<Device>("device_status");
  } catch {}
  $("connect").hidden = isDesktop || !webHidSupported || !!dev;
  $("device").className = "pill " + (dev ? "pill-on" : "pill-off");
  $("device-text").textContent = dev ? `${dev.connection}${dev.asleep ? " · Asleep" : " · Connected"}` : "Not connected";
  const batt = $("battery");
  batt.hidden = dev?.battery == null;
  if (dev?.battery != null) {
    $("battery-text").textContent = `${dev.battery}%`;
    batt.ariaLabel = `Battery ${dev.battery}%`;
    $("battery-fill").style.width = `${dev.battery}%`;
    batt.classList.toggle("low", dev.battery <= 20);
  }
  const stage = dev?.dpi_stage ?? null;
  if (stage !== liveStage) {
    liveStage = stage;
    renderReadout();
  }
}

// ---------- Apply ----------
const SECTION_NAMES: Record<Section, string> = { dpi: "DPI & sensor", rate: "polling rate", power: "power", buttons: "buttons" };
function renderApplyBar() {
  const n = dirty.size;
  $<HTMLButtonElement>("apply").disabled = n === 0;
  $("apply-bar").classList.toggle("is-dirty", n > 0);
  $("apply-text").textContent = n ? `Unsaved: ${[...dirty].map((s) => SECTION_NAMES[s]).join(", ")}` : "All changes are on the mouse";
}

$("apply").addEventListener("click", async () => {
  const btn = $<HTMLButtonElement>("apply");
  // Web: no mouse yet means no permission yet, so open the picker straight from this click.
  if (!isDesktop && !(await invoke<Device>("device_status").catch(() => null))) {
    if (!webHidSupported) return toast("This browser can't reach the mouse. Use Chrome or Edge.", "err");
    toast("Connect your mouse first: pick it in the list");
    const ok = await connectMouse().catch(() => false);
    pollDevice();
    if (!ok) return toast("Mouse not connected. Press Connect mouse, then Apply again.", "err");
  }
  btn.setAttribute("aria-busy", "true");
  document.body.classList.add("busy");
  const p = prof();
  try {
    // Buttons first: building the payload can fail on a missing macro before anything is sent.
    if (dirty.has("buttons")) {
      await invoke("set_buttons", buttonPayload());
      dirty.delete("buttons");
    }
    if (dirty.has("dpi")) {
      await invoke("set_dpi", { stages: p.stages, active: p.active, angleSnap: p.angleSnap, ripple: p.ripple });
      dirty.delete("dpi");
    }
    if (dirty.has("rate")) {
      await invoke("set_polling_rate", { hz: p.rate });
      dirty.delete("rate");
    }
    if (dirty.has("power")) {
      await invoke("set_power", { sleep: p.sleep, deepSleep: p.deepSleep, debounce: p.debounce });
      dirty.delete("power");
    }
    toast(`“${p.name}” applied to the mouse`);
  } catch (e) {
    toast(e instanceof Error ? e.message : String(e), "err");
  } finally {
    btn.removeAttribute("aria-busy");
    document.body.classList.remove("busy");
    renderApplyBar();
  }
});
addEventListener("keydown", (e) => {
  if ((e.ctrlKey || e.metaKey) && e.key === "s" && !capturing && !recording) {
    e.preventDefault();
    if (dirty.size) $("apply").click();
  }
});

// ---------- Boot ----------
function renderAll() {
  renderPerf();
  renderButtons();
  renderBinding();
  renderMacros();
  renderProfiles();
  renderDevice();
  renderApplyBar();
}

// Look toggles (light theme, white mouse shell), remembered on this PC.
const pref = (key: string) => {
  try {
    return localStorage.getItem(key) === "1";
  } catch {
    return false;
  }
};
const lookToggle = (id: string, key: string, apply: (on: boolean) => void) => {
  const btn = $(id);
  const set = (on: boolean) => {
    btn.setAttribute("aria-pressed", String(on));
    apply(on);
    try {
      localStorage.setItem(key, on ? "1" : "0");
    } catch {}
  };
  set(pref(key));
  btn.addEventListener("click", () => set(btn.getAttribute("aria-pressed") !== "true"));
};
lookToggle("theme", "r1-light", (on) => {
  if (on) document.documentElement.dataset.theme = "light";
  else delete document.documentElement.dataset.theme;
});
lookToggle("mouse-color", "r1-white-mouse", (on) => view?.setWhite(on));

mountMouse($("mouse-view"), selectButton)
  .then((v) => {
    view = v;
    v.select(selected);
    v.setWhite(pref("r1-white-mouse"));
  })
  .catch((e) => {
    $("mouse-view").firstElementChild!.textContent = "3D model failed to load";
    toast(String(e), "err");
  });

renderAll();
pollDevice();
setInterval(pollDevice, 2000);
