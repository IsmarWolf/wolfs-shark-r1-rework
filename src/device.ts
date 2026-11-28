// Device layer. In the desktop app, commands go to the Rust side through Tauri. In a browser (the GitHub Pages
// build), the same command names run here over WebHID, mirroring src-tauri/src/lib.rs.
import { invoke as tauriInvoke } from "@tauri-apps/api/core";
import * as P from "./protocol";

export const isDesktop = "__TAURI_INTERNALS__" in window;

// ---- Minimal WebHID types (not in TypeScript's DOM lib) ----
type HIDReportInfo = { reportId: number; items?: { reportSize: number; reportCount: number }[] };
type HIDCollection = { usagePage: number; featureReports?: HIDReportInfo[] };
interface HIDDevice extends EventTarget {
  opened: boolean;
  vendorId: number;
  productId: number;
  productName: string;
  collections: HIDCollection[];
  open(): Promise<void>;
  sendFeatureReport(reportId: number, data: BufferSource): Promise<void>;
}
type HIDInputReportEvent = Event & { reportId: number; data: DataView; device: HIDDevice };
interface HID extends EventTarget {
  getDevices(): Promise<HIDDevice[]>;
  requestDevice(o: { filters: { vendorId: number; productId?: number; usagePage?: number }[] }): Promise<HIDDevice[]>;
}
const hid = (navigator as Navigator & { hid?: HID }).hid;
export const webHidSupported = !!hid;

// ---- Live status, fed by the mouse's status input reports ----
const live = { battery: null as number | null, asleep: false, dpiStage: null as number | null, acked: false };
const listening = new WeakSet<HIDDevice>();
let lastSeen = "";

const ours = (d: HIDDevice) => d.vendorId === P.VID && (d.productId === P.PID_WIRED || d.productId === P.PID_DONGLE);
const hasPage = (d: HIDDevice, page: number) => d.collections.some((c) => c.usagePage === page);

function onInput(e: Event) {
  const { reportId, data } = e as HIDInputReportEvent;
  // WebHID strips the report id from data; parseStatus expects it as byte 0.
  const r = new Uint8Array(data.byteLength + 1);
  r[0] = reportId;
  r.set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength), 1);
  const s = P.parseStatus(r);
  if (!s) return;
  if ("battery" in s) {
    live.battery = s.battery;
    live.asleep = !s.awake;
  } else if ("dpiStage" in s) live.dpiStage = s.dpiStage;
  else live.acked = true;
}

// Opens every granted collection of the mouse; returns the config (feature) one.
async function findMouse(): Promise<HIDDevice | null> {
  if (!hid) return null;
  const devs = (await hid.getDevices()).filter(ours);
  const notes: string[] = [];
  for (const d of devs) {
    if (!d.opened) await d.open().catch((e) => notes.push(`open failed: ${e?.message ?? e}`));
    const cols = d.collections.map((c) => {
      const ids = (c.featureReports ?? []).map((f) => f.reportId).join("/");
      return c.usagePage.toString(16) + (ids ? ` f${ids}` : "");
    });
    notes.push(`${d.productId.toString(16)} pages ${cols.join(",") || "none"}${d.opened ? "" : " (closed)"}`);
    // Listen on every opened device: Chrome on Windows can hide the status collection yet still deliver its reports.
    if (d.opened && !listening.has(d)) {
      d.addEventListener("inputreport", onInput);
      listening.add(d);
    }
  }
  // Chrome on Windows drops the 0x0B collection from `collections` for the 2.4G dongle (only 0x0C shows), but the
  // merged HID interface may still route feature reports to it by report id, so fall back to any opened device.
  // shortcut: unproven fallback; if the mouse ignores it, the web build can't configure the dongle on Windows.
  const feature =
    devs.find((d) => d.opened && hasPage(d, P.FEATURE_USAGE_PAGE)) ?? devs.find((d) => d.opened) ?? null;
  if (!feature) Object.assign(live, { battery: null, asleep: false, dpiStage: null });
  // What the browser actually exposed, for the "not found" error.
  lastSeen = devs.length ? notes.join("; ") : "no permitted device";
  return feature;
}

/** Shows the browser's device picker. Must run from a click. */
export async function connectMouse() {
  if (!hid) throw new Error("This browser has no WebHID. Use Chrome or Edge.");
  // No usagePage in the filter: with one, Chrome granted only the Consumer (0x0C) collection of the dongle.
  await hid.requestDevice({ filters: [P.PID_WIRED, P.PID_DONGLE].map((productId) => ({ vendorId: P.VID, productId })) });
  return !!(await findMouse());
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// Pads a report to the size the descriptor declares (Windows rejects short feature reports).
function sendReport(dev: HIDDevice, r: Uint8Array) {
  const info = dev.collections.flatMap((c) => c.featureReports ?? []).find((f) => f.reportId === r[0]);
  const size = info?.items?.reduce((n, i) => n + (i.reportSize * i.reportCount) / 8, 0) ?? 0;
  // When Chrome hides the collection, fall back to its Windows FeatureReportByteLength: 134 incl. the report id
  // (HidP_GetCaps on the dongle's MI_02 Col04).
  const data = new Uint8Array(Math.max(size || 133, r.length - 1));
  data.set(r.subarray(1));
  return dev.sendFeatureReport(r[0], data);
}

// Same pacing and 2.4G retries as send() in lib.rs; see the comments there.
async function send(commands: Uint8Array[][]) {
  const dev = await findMouse();
  if (!dev) throw new Error(`Mouse not found. Press Connect mouse, and close the vendor app. [${lastSeen}]`);
  const wireless = dev.productId === P.PID_DONGLE;
  for (const cmd of commands) {
    const isMacro = cmd[0][0] === 0x09;
    const gap = isMacro ? 200 : 500;
    if (!wireless) {
      for (const r of cmd) {
        await sendReport(dev, r);
        await sleep(gap);
      }
      continue;
    }
    if (isMacro) cmd[2][1] = 0x0c;
    for (let attempt = 0; attempt < 3; attempt++) {
      live.acked = false;
      for (const r of cmd) {
        await sendReport(dev, r);
        await sleep(gap);
      }
      if (isMacro) await sleep(500);
      if (live.acked) break;
    }
  }
}

type Args = Record<string, any>;
const web: Record<string, (a: Args) => Promise<unknown>> = {
  async device_status() {
    const d = await findMouse();
    if (!d) return null;
    return {
      connection: d.productId === P.PID_DONGLE ? "2.4G" : "Wired",
      product: d.productName || "Attack Shark R1",
      battery: live.battery == null ? null : live.battery * 10,
      asleep: live.asleep,
      dpi_stage: live.dpiStage == null ? null : live.dpiStage - 1,
    };
  },
  set_dpi: (a) => send([[P.dpiPacket(a.stages, a.active, a.angleSnap, a.ripple)]]),
  set_polling_rate: (a) => send([[P.ratePacket(a.hz)]]),
  set_power: (a) => send([[P.powerPacket(a.sleep, a.deepSleep, a.debounce)]]),
  // Macros first, then the remap that points buttons at them.
  set_buttons: (a) =>
    send([
      ...a.macros.map((m: Args) => P.macroReports(m.slot, m.mode, m.repeat, m.events)),
      [P.buttonsPacket(a.slots)],
    ]),
  factory_reset: () => send([[P.resetPacket()]]),
};

export function invoke<T = unknown>(cmd: string, args: Args = {}): Promise<T> {
  if (isDesktop) return tauriInvoke<T>(cmd, args);
  const f = web[cmd];
  return f ? (f(args) as Promise<T>) : Promise.reject(new Error(`${cmd} is only in the desktop app`));
}
