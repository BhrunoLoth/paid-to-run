import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PaidToRun, type AccessState, type AccessStore } from "../src/index.js";
import { fileStore } from "../src/store.js";

const ID = "CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ";
const down = async () => {
  throw new Error("connect ECONNREFUSED");
};
const says = (state: AccessState, until: number | null = null) => async () => ({ state, until });
const tmp = () => join(mkdtempSync(join(tmpdir(), "ptr-store-")), "state.json");

test("store: a restart during an RPC outage keeps a paid module working under the closed rule", async () => {
  const path = tmp();
  const before = new PaidToRun({ contractId: ID, reader: says("perpetual"), offlinePolicy: "closed", store: fileStore(path), now: () => 1000 });
  assert.equal((await before.access("stream")).source, "chain");

  // New process, chain unreachable. Without the store this is `readonly`: a 402 to a client who paid.
  const without = new PaidToRun({ contractId: ID, reader: down, offlinePolicy: "closed", now: () => 2000 });
  assert.equal((await without.access("stream")).state, "readonly");
  const after = new PaidToRun({ contractId: ID, reader: down, offlinePolicy: "closed", store: fileStore(path), now: () => 2000 });
  const a = await after.access("stream");
  assert.deepEqual([a.state, a.source, a.checkedAt], ["perpetual", "offline", 1000]);
});

test("store: a restart with the RPC blocked does not turn an unpaid module back to active under the open rule", async () => {
  const path = tmp();
  await new PaidToRun({ contractId: ID, reader: says("readonly"), store: fileStore(path), now: () => 1000 }).access("support");
  const without = new PaidToRun({ contractId: ID, reader: down, now: () => 2000 });
  assert.equal((await without.access("support")).state, "active");
  const after = new PaidToRun({ contractId: ID, reader: down, store: fileStore(path), now: () => 2000 });
  assert.equal((await after.access("support")).state, "readonly");
});

test("store: the stored answer never replaces asking the chain, and ages like the one in memory", async () => {
  const path = tmp();
  await new PaidToRun({ contractId: ID, reader: says("active", 5000), store: fileStore(path), now: () => 1000 }).access("support");
  // The chain answers again after the restart: its answer wins and is stored.
  const fresh = new PaidToRun({ contractId: ID, reader: says("readonly"), store: fileStore(path), now: () => 1500 });
  const f = await fresh.access("support");
  assert.deepEqual([f.state, f.source], ["readonly", "chain"]);
  assert.match(readFileSync(path, "utf8"), /readonly/);

  // Offline past the due date the chain gave: the open rule warns, the closed one restricts.
  const p2 = tmp();
  await new PaidToRun({ contractId: ID, reader: says("grace", 5000), store: fileStore(p2), now: () => 1000 }).access("support");
  const open = new PaidToRun({ contractId: ID, reader: down, store: fileStore(p2), now: () => 6000 });
  assert.equal((await open.access("support")).state, "grace");
  const closed = new PaidToRun({ contractId: ID, reader: down, offlinePolicy: "closed", store: fileStore(p2), now: () => 6000 });
  assert.equal((await closed.access("support")).state, "readonly");
});

test("store: keyed by network, agreement and module", async () => {
  const path = tmp();
  await new PaidToRun({ contractId: ID, reader: says("perpetual"), store: fileStore(path), now: () => 1000 }).access("stream");
  const other = "CD4ABRC5DCIIZNGTQKJU4K2HHDAMTPJLQKEDTUZUD2X4EYYABI6TZTQG";
  const o = new PaidToRun({ contractId: other, reader: down, offlinePolicy: "closed", store: fileStore(path), now: () => 2000 });
  assert.equal((await o.access("stream")).state, "readonly");
  const m = new PaidToRun({ contractId: ID, reader: down, offlinePolicy: "closed", store: fileStore(path), now: () => 2000 });
  assert.equal((await m.access("support")).state, "readonly");
});

test("store: a damaged file, a wrong shape or a store that throws is ignored, never an error", async () => {
  const path = tmp();
  writeFileSync(path, "{not json");
  const a = new PaidToRun({ contractId: ID, reader: down, store: fileStore(path), now: () => 2000 });
  assert.equal((await a.access("stream")).state, "active");

  const key = `paid-to-run:testnet:${ID}:stream`;
  for (const bad of ['{"state":"owner","until":null,"at":1}', '{"state":"perpetual","until":"x","at":1}', '{"state":"perpetual","until":null}', "[]", "null"]) {
    const store: AccessStore = { getItem: (k) => (k === key ? bad : null), setItem: () => {} };
    const p = new PaidToRun({ contractId: ID, reader: down, offlinePolicy: "closed", store, now: () => 2000 });
    assert.equal((await p.access("stream")).state, "readonly", bad);
  }

  const broken: AccessStore = {
    getItem: () => {
      throw new Error("disk gone");
    },
    setItem: async () => {
      throw new Error("disk full");
    },
  };
  const w = new PaidToRun({ contractId: ID, reader: says("active"), store: broken, now: () => 1000 });
  assert.equal((await w.access("stream")).state, "active");
  const r = new PaidToRun({ contractId: ID, reader: down, store: broken, now: () => 1000 });
  assert.equal((await r.access("stream")).source, "offline");
});

test("store: localStorage's shape works as is, and the store is read once per module", async () => {
  const data = new Map<string, string>();
  let reads = 0;
  const ls: AccessStore = { getItem: (k) => (reads++, data.get(k) ?? null), setItem: (k, v) => void data.set(k, v) };
  await new PaidToRun({ contractId: ID, reader: says("grace", 9000), store: ls, now: () => 1000 }).access("inventory");
  const p = new PaidToRun({ contractId: ID, reader: down, store: ls, now: () => 2000, cacheTtlMs: 0 });
  assert.equal((await p.access("inventory")).state, "grace");
  assert.equal((await p.access("inventory")).state, "grace");
  assert.equal(reads, 1);
});
