import { test } from "node:test";
import assert from "node:assert/strict";
import { AgreementError, PaidToRun, parseAccess, type AccessState } from "../src/index.js";

function fake(states: Array<{ state: AccessState; until: number | null } | "down">) {
  let calls = 0;
  const reader = async () => {
    const s = states[Math.min(calls++, states.length - 1)];
    if (s === "down") throw new Error("connect ECONNREFUSED");
    return s;
  };
  return { reader, calls: () => calls };
}

test("parses the contract's AccessInfo", () => {
  assert.deepEqual(parseAccess({ state: ["ReadOnly"], until: 0n }), { state: "readonly", until: null });
  assert.deepEqual(parseAccess({ state: ["Grace"], until: 1_700_000_000n }), {
    state: "grace",
    until: 1_700_000_000_000,
  });
  assert.throws(() => parseAccess({ state: ["Weird"], until: 0n }), AgreementError);
});

test("caches chain answers for cacheTtlMs", async () => {
  let t = 0;
  const f = fake([{ state: "active", until: null }, { state: "readonly", until: null }]);
  const ptr = new PaidToRun({ contractId: "C", reader: f.reader, now: () => t, cacheTtlMs: 1000 });
  assert.equal((await ptr.access("inventory")).source, "chain");
  t = 500;
  const cached = await ptr.access("inventory");
  assert.equal(cached.source, "cache");
  assert.equal(cached.state, "active");
  t = 1500;
  assert.equal((await ptr.access("inventory")).state, "readonly");
  assert.equal(f.calls(), 2);
});

test("offline: keeps the last answer, then warns, never locks", async () => {
  let t = 0;
  const f = fake([{ state: "active", until: null }, "down"]);
  const ptr = new PaidToRun({ contractId: "C", reader: f.reader, now: () => t, cacheTtlMs: 10, offlineMaxAgeMs: 1000 });
  await ptr.access("inventory");
  t = 500;
  const recent = await ptr.access("inventory");
  assert.deepEqual([recent.state, recent.source], ["active", "offline"]);
  t = 5000;
  const old = await ptr.access("inventory");
  assert.deepEqual([old.state, old.source], ["grace", "offline"]);
  assert.equal(await ptr.canWrite("inventory"), true);
});

test("offline with no answer ever: active", async () => {
  const f = fake(["down"]);
  const ptr = new PaidToRun({ contractId: "C", reader: f.reader });
  const a = await ptr.access("inventory");
  assert.deepEqual([a.state, a.source, a.checkedAt], ["active", "offline", null]);
});

test("offline keeps readonly and perpetual as they were", async () => {
  let t = 0;
  const f = fake([{ state: "readonly", until: null }, { state: "perpetual", until: null }, "down"]);
  const ptr = new PaidToRun({ contractId: "C", reader: f.reader, now: () => t, cacheTtlMs: 0, offlineMaxAgeMs: 10 });
  await ptr.access("a");
  await ptr.access("b");
  t = 1000;
  assert.equal((await ptr.access("a")).state, "readonly");
  assert.equal((await ptr.access("b")).state, "perpetual");
  assert.equal(await ptr.canWrite("a"), false);
});

test("contract errors are not swallowed by the offline rule", async () => {
  const ptr = new PaidToRun({
    contractId: "C",
    reader: async () => {
      throw new AgreementError("ModuleNotFound (#4)", 4);
    },
  });
  await assert.rejects(ptr.access("nope"), /ModuleNotFound/);
});

test("offlinePolicy closed: read-only after the offline window or with no answer", async () => {
  let t = 0;
  const f = fake([{ state: "active", until: null }, "down"]);
  const ptr = new PaidToRun({
    contractId: "C", reader: f.reader, now: () => t, cacheTtlMs: 0, offlineMaxAgeMs: 1000, offlinePolicy: "closed",
  });
  await ptr.access("inventory");
  t = 500;
  assert.equal((await ptr.access("inventory")).state, "active");
  t = 5000;
  assert.equal((await ptr.access("inventory")).state, "readonly");

  const never = new PaidToRun({ contractId: "C", reader: fake(["down"]).reader, offlinePolicy: "closed" });
  assert.equal((await never.access("inventory")).state, "readonly");
});

test("concurrent calls for one module share a single chain read", async () => {
  const f = fake([{ state: "active", until: null }]);
  const ptr = new PaidToRun({ contractId: "C", reader: f.reader });
  const all = await Promise.all([ptr.access("inventory"), ptr.access("inventory"), ptr.canWrite("inventory")]);
  assert.equal(f.calls(), 1);
  assert.equal(all[2], true);
});

test("an unknown network is a configuration error", () => {
  assert.throws(() => new PaidToRun({ contractId: "C", network: "futurenet" as "testnet" }), /unknown network/);
});
