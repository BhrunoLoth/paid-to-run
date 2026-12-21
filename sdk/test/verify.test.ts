import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { AgreementError, PaidToRun, parseMilestones, type MilestoneRecord } from "../src/index.js";

const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const STREAM = sha("congress-stream-26h");
const SUPPORT = sha("congress-speaker-support");

const rec = (o: Partial<MilestoneRecord>): MilestoneRecord => ({
  index: 0, module: "stream", amount: 400n, deliverable: null, deposited: false, released: false, refunded: false, disputed: false, paid: 0n, ...o,
});
const congress = [
  rec({ index: 0, module: "stream", deliverable: STREAM, deposited: true, released: true, paid: 400n }),
  rec({ index: 1, module: "support", amount: 300n, deliverable: SUPPORT }),
];
const ptr = (ms: MilestoneRecord[]) =>
  new PaidToRun({ contractId: "C", reader: async () => ({ state: "active", until: null }), milestonesReader: async () => ms });

test("the delivered build, paid in full: paid", async () => {
  const r = await ptr(congress).verifyBuild("stream", STREAM);
  assert.deepEqual([r.status, r.index], ["paid", 0]);
  assert.match(r.detail, /paid to the vendor in full/);
});

test("the delivered build, never paid: recorded, and says why", async () => {
  const r = await ptr(congress).verifyBuild("support", SUPPORT.toUpperCase());
  assert.deepEqual([r.status, r.index, r.build], ["recorded", 1, SUPPORT]);
  assert.match(r.detail, /never paid for it/);
});

test("any other build: unknown", async () => {
  const r = await ptr(congress).verifyBuild("stream", sha("a patched build"));
  assert.deepEqual([r.status, r.index], ["unknown", null]);
  // A build delivered for another module doesn't count for this one.
  assert.equal((await ptr(congress).verifyBuild("stream", SUPPORT)).status, "unknown");
});

test("disputed, split, refunded: recorded, not paid", async () => {
  const h = sha("x");
  assert.match((await ptr([rec({ deliverable: h, disputed: true })]).verifyBuild("stream", h)).detail, /disputed/);
  assert.match((await ptr([rec({ deliverable: h, released: true, paid: 200n })]).verifyBuild("stream", h)).detail, /only in part/);
  assert.match((await ptr([rec({ deliverable: h, refunded: true })]).verifyBuild("stream", h)).detail, /back to the client/);
  assert.match((await ptr([rec({ deliverable: h, deposited: true })]).verifyBuild("stream", h)).detail, /still reviewing/);
});

test("bad input and unknown modules are errors, not answers", async () => {
  await assert.rejects(ptr(congress).verifyBuild("stream", "abc"), /64 hex/);
  await assert.rejects(ptr(congress).verifyBuild("nope", STREAM), AgreementError);
});

test("parses milestones() as the SDK's scValToNative gives it", () => {
  const ms = parseMilestones([
    {
      terms: { module: "stream", amount: 400n, due: 1n, grace: 1n, deliver_by: 1n, review: 1n },
      deposited_at: 5n, delivered_at: 6n, deliverable: Buffer.from(STREAM, "hex"), on_time: true,
      disputed_at: 0n, released: true, refunded: false, paid: 400n, split_by_timeout: false, mediated: false,
    },
    {
      terms: { module: "support", amount: 300n, due: 1n, grace: 1n, deliver_by: 1n, review: 1n },
      deposited_at: 0n, delivered_at: 0n, deliverable: null, on_time: false,
      disputed_at: 9n, released: false, refunded: false, paid: 0n, split_by_timeout: false, mediated: false,
    },
  ]);
  assert.deepEqual(ms[0], {
    index: 0, module: "stream", amount: 400n, deliverable: STREAM, deposited: true, released: true, refunded: false, disputed: false, paid: 400n,
    due: 1, grace: 1, deliverBy: 1, review: 1, depositedAt: 5, deliveredAt: 6, disputedAt: 0, onTime: true, splitByTimeout: false, mediated: false,
  });
  assert.deepEqual([ms[1].deliverable, ms[1].disputed], [null, true]);
});
