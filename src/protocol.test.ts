// Same reference bytes as the Rust tests in src-tauri/src/protocol.rs. Run: npm test
import assert from "node:assert/strict";
import { buttonsPacket, dpiPacket, encodeDpi, macroReports, parseStatus, powerPacket, ratePacket, validateDpi } from "./protocol.ts";

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
const sumOk = (p: Uint8Array, s: number, e: number) => {
  let sum = 0;
  for (let i = s; i < e; i++) sum = (sum + p[i]) & 0xffff;
  return p[e] === sum >> 8 && p[e + 1] === (sum & 0xff);
};

assert.equal(
  hex(dpiPacket([2600, 3800, 4700, 4900, 6200, 18000], 3, false, false)),
  "04380100003f20203d596e7391d30000000000000000000004ff000000ff000000ffffff0000ffffff00ffff4000ffffff02109300000000",
);
assert.deepEqual(encodeDpi(100), [2, 0, 0]);
assert.deepEqual(encodeDpi(10000), [235, 0, 0]);
assert.deepEqual(encodeDpi(10100), [118, 0, 1]);
assert.deepEqual(encodeDpi(18000), [211, 1, 0]);

assert.deepEqual([...ratePacket(1000)], [6, 9, 1, 1, 0xfe, 0, 0, 0, 0]);
assert.throws(() => ratePacket(2000));

const s = dpiPacket([800], 0, true, true);
assert.deepEqual([...s.subarray(3, 5)], [1, 1]);
assert.ok(sumOk(s, 3, 50));

const p = powerPacket(1, 10, 4);
assert.deepEqual([...p.subarray(0, 11)], [5, 0x0f, 1, 0, 0x03, 0xa8, 0, 0, 0xff, 1, 4]);
assert.ok(sumOk(p, 3, 11));
assert.deepEqual([...powerPacket(60, 60, 25).subarray(4, 6)], [0x33, 0xc8]);
assert.throws(() => powerPacket(0, 10, 4));
assert.throws(() => powerPacket(1, 10, 26));

const b = buttonsPacket(Array.from({ length: 18 }, () => [2, 0, 0]));
assert.equal(b.length, 0x3b);
assert.deepEqual([...b.subarray(0, 6)], [8, 0x3b, 1, 2, 0, 0]);
assert.ok(sumOk(b, 3, 0x39));
assert.throws(() => buttonsPacket(Array.from({ length: 6 }, () => [2, 0, 0])));

const ev = (key: number, down: boolean, delay: number) => ({ key, down, delay });
const r = macroReports(7, 0, 1, [ev(0x04, true, 50), ev(0x04, false, 2000)]);
assert.equal(r.length, 3);
assert.ok(r.every((c) => c.length === 64));
assert.deepEqual([...r[0].subarray(0, 10)], [9, 0x40, 7, 0, 0, 0xff, 0xff, 0xff, 1, 0]);
assert.deepEqual([...r[0].subarray(29, 36)], [3, 5 | 1, 0x04, 1 | 0x81, 0x04, 10, 3]);
assert.throws(() => macroReports(0, 0, 1, [ev(4, true, 10)]));
assert.throws(() => macroReports(1, 0, 1, []));

assert.deepEqual(parseStatus(Uint8Array.from([3, 0x10, 0x40, 1, 7])), { battery: 7, awake: true });
assert.deepEqual(parseStatus(Uint8Array.from([3, 0x10, 0x10, 2, 0])), { dpiStage: 2 });
assert.equal(parseStatus(Uint8Array.from([2, 0x10, 0x40, 1, 7])), null);
assert.deepEqual(parseStatus(Uint8Array.from([3, 0x10, 0x50, 0, 0])), { ack: true });
assert.equal(parseStatus(Uint8Array.from([3, 0x10, 0x50, 1, 0])), null);

validateDpi([800], 0);
assert.throws(() => validateDpi([850], 0));
assert.throws(() => validateDpi([800], 1));
assert.throws(() => validateDpi([], 0));
console.log("protocol: all checks pass");
