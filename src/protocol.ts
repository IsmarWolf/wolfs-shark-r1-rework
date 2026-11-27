// Attack Shark R1 HID protocol for the web build: a straight port of src-tauri/src/protocol.rs.
// Keep the two in step; protocol.test.ts checks the same reference bytes as the Rust tests.
// Config goes out as HID feature reports to the usage page 0x000B collection; byte 0 is the report id / command.

export const VID = 0x1d57;
export const PID_WIRED = 0xfa61;
export const PID_DONGLE = 0xfa60;
export const FEATURE_USAGE_PAGE = 0x000b;
export const STATUS_USAGE_PAGE = 0x000a;

const DPI_MIN = 100, DPI_MAX = 18000, MAX_STAGES = 8;

// DAT_0041c4a0 in Mouse.exe: sensor code per DPI step index.
const DPI_TABLE = [
  1, 2, 3, 4, 5, 6, 8, 9, 10, 11, 12, 14, 15, 16, 17, 18, 19, 21, 22, 23, 24, 25, 27, 28, 29,
  30, 31, 32, 34, 35, 36, 37, 38, 39, 41, 42, 43, 44, 45, 47, 48, 49, 50, 51, 52, 54, 55, 56,
  57, 58, 59, 61, 62, 63, 64, 65, 67, 68, 69, 70, 71, 72, 74, 75, 76, 77, 78, 79, 81, 82, 83,
  84, 85, 87, 88, 89, 90, 91, 92, 94, 95, 96, 97, 98, 99, 101, 102, 103, 104, 105, 107, 108,
  109, 110, 111, 112, 114, 115, 116, 117, 118, 119, 121, 122, 123, 124, 125, 127, 128, 129,
  130, 131, 132, 134, 135, 136, 137, 138, 139, 141, 142, 143, 144, 145, 147, 148, 149, 150,
  151, 152, 154, 155, 156, 157, 158, 159, 161, 162, 163, 164, 165, 167, 168, 169, 170, 171,
  172, 174, 175, 176, 177, 178, 179, 181, 182, 183, 184, 185, 187, 188, 189, 190, 191, 192,
  194, 195, 196, 197, 198, 199, 201, 202, 203, 204, 205, 207, 208, 209, 210, 211, 212, 214,
  215, 216, 217, 218, 219, 221, 222, 223, 224, 225, 227, 228, 229, 230, 231, 232, 234, 235,
  118, 119, 121, 122, 123, 124, 125, 127, 128, 129, 130, 131, 132, 134, 135, 136, 137, 138,
  139, 141,
];

const DEFAULT_COLORS = [
  [255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 0],
  [0, 255, 255], [255, 0, 255], [255, 64, 0], [255, 255, 255],
];

// (sensor code, high-range bit, flag) for one stage, mirroring FUN_00413f00.
export function encodeDpi(dpi: number): [number, number, number] {
  const step = Math.floor(dpi / 100);
  const [idx, hi, flag] =
    step <= 100 ? [step * 2 - 1, 0, 0] :
    step <= 120 ? [step + 99, 0, 1] :
    step <= 200 ? [step - 1, 1, 0] :
    [Math.floor((step - 200) / 2) + 199, 1, 1];
  return [DPI_TABLE[idx], hi, flag];
}

function putChecksum(buf: Uint8Array, start: number, end: number) {
  let sum = 0;
  for (let i = start; i < end; i++) sum = (sum + buf[i]) & 0xffff;
  buf[end] = sum >> 8;
  buf[end + 1] = sum & 0xff;
}

export function validateDpi(stages: number[], active: number) {
  if (!stages.length || stages.length > MAX_STAGES) throw new Error(`need 1..${MAX_STAGES} DPI stages`);
  if (stages.some((d) => !Number.isInteger(d) || d < DPI_MIN || d > DPI_MAX || d % 100))
    throw new Error(`DPI must be ${DPI_MIN}..${DPI_MAX} in steps of 100`);
  if (!(active >= 0 && active < stages.length)) throw new Error("active stage out of range");
}

export function dpiPacket(stages: number[], active: number, angleSnap: boolean, ripple: boolean) {
  validateDpi(stages, active);
  const buf = new Uint8Array(0x38);
  buf.set([0x04, 0x38, 0x01]);
  buf[3] = +angleSnap;
  buf[4] = +ripple;
  let hiMask = 0;
  stages.forEach((dpi, i) => {
    const [code, hi, flag] = encodeDpi(dpi);
    buf[5] |= 1 << i;
    hiMask |= hi << i;
    buf[8 + i] = code;
    buf[16 + i] = flag;
  });
  buf[6] = buf[7] = hiMask;
  buf[24] = active + 1;
  DEFAULT_COLORS.forEach((rgb, i) => buf.set(rgb, 25 + i * 3));
  buf[49] = 0x02;
  putChecksum(buf, 3, 50);
  return buf;
}

export function ratePacket(hz: number) {
  const bits = ({ 125: 0x08, 250: 0x04, 500: 0x02, 1000: 0x01 } as Record<number, number>)[hz];
  if (bits === undefined) throw new Error(`unsupported polling rate ${hz}`);
  const buf = new Uint8Array(9);
  buf.set([0x06, 0x09, 0x01, bits, ~bits & 0xff]);
  return buf;
}

const inRange = (v: number, lo: number, hi: number) => Number.isInteger(v) && v >= lo && v <= hi;

// Power packet (FUN_00413bc0, cmd 0x05); LED fields carry the vendor defaults (the R1 has no user lighting).
export function powerPacket(sleep: number, deepSleep: number, debounce: number) {
  if (!inRange(sleep, 1, 60) || !inRange(deepSleep, 1, 60) || !inRange(debounce, 2, 25))
    throw new Error("sleep 1..60 (×30 s), deep sleep 1..60 min, key response 2..25 ms");
  const BREATH = 6;
  const buf = new Uint8Array(0x0f);
  buf.set([0x05, 0x0f, 0x01]);
  buf[3] = 0; // mode 0
  // Deep sleep is split across two nibbles: high nibble here, low nibble in buf[5].
  buf[4] = (deepSleep & 0xf0) | (9 - BREATH);
  buf[5] = ((deepSleep << 4) & 0xff) | 8;
  buf.set([0x00, 0x00, 0xff], 6);
  buf[9] = sleep;
  buf[10] = debounce;
  putChecksum(buf, 3, 11);
  return buf;
}

export const BUTTON_SLOTS = 18;

export function buttonsPacket(slots: number[][]) {
  if (slots.length !== BUTTON_SLOTS) throw new Error(`need ${BUTTON_SLOTS} button slots`);
  const buf = new Uint8Array(0x3b);
  buf.set([0x08, 0x3b, 0x01]);
  slots.forEach((s, i) => buf.set(s.slice(0, 3), 3 + i * 3));
  putChecksum(buf, 3, 0x39);
  return buf;
}

export type MacroEvent = { key: number; down: boolean; delay: number };
const MAX_MACRO_EVENTS = 46, MACRO_BODY = 100;

// Macro packet (FUN_004142f0, cmd 0x09) for button `slot` (1-based); returns three 64-byte reports.
export function macroReports(slot: number, mode: number, repeat: number, events: MacroEvent[]) {
  if (!inRange(slot, 1, BUTTON_SLOTS) || !inRange(mode, 0, 2)) throw new Error("bad macro slot or mode");
  if (!events.length || events.length > MAX_MACRO_EVENTS) throw new Error(`a macro needs 1..${MAX_MACRO_EVENTS} events`);
  const body: number[] = [];
  for (const e of events) {
    const flag = e.down ? 0x01 : 0x81;
    const tenths = (ms: number) => (Math.floor(Math.max(ms, 1) / 10 + 0.5) & 0xff) | flag;
    if (e.delay < 0x4f7) body.push(tenths(e.delay), e.key);
    // Long delays: the remainder rides on the event, whole 200 ms units follow as a type-3 record.
    else body.push(tenths(e.delay % 200), e.key, Math.floor(e.delay / 200) & 0xff, 3);
  }
  if (events.filter((e) => e.delay >= 0x4f7).length > 10 || body.length > MACRO_BODY)
    throw new Error("macro too long for the mouse: fewer events or shorter long delays");
  const buf = new Uint8Array(300);
  buf.set([0x09, 0x83, slot, mode, 0xff, 0xff, 0xff, Math.max(repeat, 1)]);
  buf[28] = body.length / 2;
  buf.set(body, 29);
  putChecksum(buf, 3, 0x81);
  // Wired transfer: header 09 40 <slot> <chunk>, then 60 payload bytes from offset 3.
  return [0, 1, 2].map((i) => {
    const r = new Uint8Array(64);
    r.set([0x09, 0x40, slot, i]);
    r.set(buf.subarray(3 + i * 60, 63 + i * 60), 4);
    return r;
  });
}

export const resetPacket = () => Uint8Array.from([0x0c, 0x0a, 0x01, 0xfe, 0x01, 0xfe, 0, 0, 0, 0]);

export type Status = { battery: number; awake: boolean } | { dpiStage: number } | { ack: true };

// Status input report: 03 <code u16 LE> <value u16 LE>. 0x4010 battery, 0x1010 DPI stage (1-based), 0x5010 ack.
export function parseStatus(r: Uint8Array): Status | null {
  if (r.length < 5 || r[0] !== 3) return null;
  const code = r[1] | (r[2] << 8);
  if (code === 0x4010 && r[4] >= 1 && r[4] <= 10) return { battery: r[4], awake: r[3] !== 0 };
  if (code === 0x1010 && r[3] >= 1 && r[3] <= 8) return { dpiStage: r[3] };
  if (code === 0x5010 && r[3] === 0) return { ack: true };
  return null;
}
