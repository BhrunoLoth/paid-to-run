import { test } from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import {
  PUBLISHED_WASM_SHA256,
  AgreementError,
  PaidToRun,
  formatAmount,
  formatStatement,
  statement,
  type Inspection,
  type MilestoneDetail,
  type RawCode,
  type ViewCall,
} from "../src/index.js";

const V = "GCJ7QURK2XHIWEPUXLRCNI24SOKF4E7J7SV6FN6MJ27DECYIMZ3H6KV7";
const C = "GC6I3W2ENGQEGG2RSTC57SKV5SZSSSGQ3QBFW7VRCN3CK63GS4GCKB4H";
const TOKEN = "CDWU4X2F44AIA6C6OHIR2UECJBZKIH636FFPPNF2TQ2KHT7553GVPNZQ";
const ID = "CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ";
const DAY = 86_400;
const T0 = 1_797_000_000;

const ptr = (code: RawCode, view?: ViewCall) =>
  new PaidToRun({ contractId: ID, reader: async () => ({ state: "active", until: null }), codeReader: async () => code, view });

test("the published hash is the one deployed on testnet and the one the demo checks", async () => {
  const root = new URL("../../../", import.meta.url);
  for (const f of ["deployments/testnet.json", "deployments/testnet-congress.json", "deployments/testnet-congress-usdc.json"]) {
    const d = JSON.parse(await readFile(new URL(f, root), "utf8"));
    assert.equal(d.wasm_sha256, PUBLISHED_WASM_SHA256, f);
  }
  const demo = await readFile(new URL("demo/src/config.ts", root), "utf8");
  assert.match(demo, new RegExp(`AGREEMENT_WASM_HASH = "${PUBLISHED_WASM_SHA256}"`));
});

test("checkCode: the published build from a fixed hash is genuine", async () => {
  const r = await ptr({ kind: "wasm", hash: PUBLISHED_WASM_SHA256 }).checkCode();
  assert.equal(r.genuine, true);
  assert.match(r.detail, /no upgrade function/);
});

test("checkCode: any other build is not", async () => {
  const r = await ptr({ kind: "wasm", hash: "ab".repeat(32) }).checkCode();
  assert.equal(r.genuine, false);
  assert.match(r.detail, /not the published build/);
});

test("checkCode: code that follows someone else's tag is never genuine, even when it runs the published build today", async () => {
  const r = await ptr({ kind: "external", owner: TOKEN, tag: "agreement", hash: PUBLISHED_WASM_SHA256 }).checkCode();
  assert.equal(r.genuine, false);
  assert.match(r.detail, /can swap the code at any time, even though it runs the published build today/);
});

test("checkCode: a token address is not an agreement", async () => {
  assert.equal((await ptr({ kind: "asset" }).checkCode()).genuine, false);
});

const raw = (o: Record<string, unknown>, t: Record<string, unknown> = {}) => ({
  terms: { module: "stream", amount: 4_000_000_000n, due: T0, grace: 7 * DAY, deliver_by: T0 + 30 * DAY, review: 5 * DAY, ...t },
  deposited_at: 0n, delivered_at: 0n, deliverable: undefined, on_time: false, disputed_at: 0n,
  released: false, refunded: false, paid: 0n, split_by_timeout: false, mediated: false, ...o,
});

test("inspect: reads code, parties, mediator, terms and the token symbol", async () => {
  const calls: string[] = [];
  const view: ViewCall = async (id, fn) => {
    calls.push(`${id === TOKEN ? "token" : "agreement"}.${fn}`);
    if (fn === "parties") return { vendor: V, client: C, token: TOKEN };
    if (fn === "mediator") return undefined;
    if (fn === "accepted") return true;
    if (fn === "milestones") return [raw({}), raw({}, { module: "support", amount: 3_000_000_000n })];
    if (fn === "symbol") return "PTRUSD";
    throw new Error(fn);
  };
  const i = await ptr({ kind: "wasm", hash: PUBLISHED_WASM_SHA256 }, view).inspect();
  assert.equal(i.code.genuine, true);
  assert.deepEqual([i.vendor, i.client, i.token, i.symbol, i.mediator, i.accepted], [V, C, TOKEN, "PTRUSD", null, true]);
  assert.equal(i.total, 7_000_000_000n);
  assert.deepEqual([i.milestones[1].module, i.milestones[1].due, i.milestones[1].review], ["support", T0, 5 * DAY]);
  assert.ok(calls.includes("token.symbol"));
});

test("inspect: a contract that doesn't answer like an agreement is an AgreementError", async () => {
  const view: ViewCall = async (_id, fn) => (fn === "parties" ? 7 : []);
  await assert.rejects(ptr({ kind: "wasm", hash: PUBLISHED_WASM_SHA256 }, view).inspect(), AgreementError);
});

const ms = (o: Partial<MilestoneDetail>): MilestoneDetail => ({
  index: 0, module: "stream", amount: 4_000_000_000n, deliverable: null, deposited: false, released: false, refunded: false, disputed: false, paid: 0n,
  due: T0, grace: 7 * DAY, deliverBy: T0 + 30 * DAY, review: 5 * DAY, depositedAt: 0, deliveredAt: 0, disputedAt: 0, onTime: false,
  splitByTimeout: false, mediated: false, ...o,
});
const insp = (milestones: MilestoneDetail[], o: Partial<Inspection> = {}): Inspection => ({
  contractId: ID, network: "testnet",
  code: { code: { kind: "wasm", hash: PUBLISHED_WASM_SHA256 }, expected: PUBLISHED_WASM_SHA256, genuine: true, detail: "" },
  vendor: V, client: C, token: TOKEN, symbol: "PTRUSD", mediator: null, accepted: true,
  total: milestones.reduce((a, m) => a + m.amount, 0n), milestones, ...o,
});
const HASH = "11c9b6ac42fbeaf43b6932be7c7aeb8371e116cc4e2861e25346b5e35749fcef";

test("statement: the congress case is one receipt and one overdue notice", () => {
  const s = statement(
    insp([
      ms({ index: 0, deliverable: HASH, deposited: true, released: true, paid: 4_000_000_000n, depositedAt: T0 - DAY, deliveredAt: T0 - 2 * DAY, onTime: true }),
      ms({ index: 1, module: "support", amount: 3_000_000_000n, deliverable: HASH, deliveredAt: T0 - DAY, onTime: true }),
    ]),
    T0 + 10 * DAY,
  );
  assert.deepEqual(s.lines.map((l) => l.kind), ["paid", "overdue"]);
  assert.equal(s.paidTotal, 4_000_000_000n);
  assert.equal(s.overdueTotal, 3_000_000_000n);
  const en = formatStatement(s, "en");
  assert.match(en, /PAYMENT NOTICE: 300\.00 PTRUSD is past due/);
  assert.match(en, /Milestone 0 · stream · 400\.00 PTRUSD\n  Paid in full to the vendor\./);
  assert.match(en, /read-only since/);
  assert.match(en, /stellar\.expert\/explorer\/testnet\/contract\/CBSH/);
  const pt = formatStatement(s, "pt");
  assert.match(pt, /AVISO DE PAGAMENTO: 300,00 PTRUSD em atraso/);
  assert.match(pt, /somente leitura desde/);
});

test("statement: every milestone paid is a receipt", () => {
  const paid = { deposited: true, released: true, paid: 4_000_000_000n, deliverable: HASH };
  const s = statement(insp([ms(paid), ms({ ...paid, index: 1, module: "support" })]), T0);
  assert.match(formatStatement(s), /^RECEIPT: every milestone was paid to the vendor in full \(800\.00 PTRUSD\)/m);
  assert.match(formatStatement(s, "pt"), /^QUITAÇÃO:/m);
});

test("statement: each open state says what happens next", () => {
  const now = T0 + 2 * DAY;
  const kinds = statement(
    insp([
      ms({ due: now + DAY }), // upcoming
      ms({ deposited: true, depositedAt: T0 }), // awaiting delivery
      ms({ deposited: true, depositedAt: T0 - 40 * DAY, deliverBy: T0 }), // vendor missed the deadline: refundable
      ms({ deposited: true, depositedAt: T0, deliverable: HASH, deliveredAt: T0 + DAY, onTime: true }), // in review until T0+6d
      ms({ deposited: true, depositedAt: T0 - 9 * DAY, deliverable: HASH, deliveredAt: T0 - 8 * DAY, onTime: true }), // review ended
      ms({ deposited: true, depositedAt: T0, deliverable: HASH, deliveredAt: T0, disputed: true, disputedAt: T0 + DAY, onTime: true }),
      ms({ deliverBy: T0 + DAY }), // not deposited, vendor never delivered: nothing owed
      ms({ released: true, deposited: true, paid: 2_000_000_000n, mediated: true }),
      ms({ released: true, deposited: true, paid: 2_000_000_000n, splitByTimeout: true }),
      ms({ refunded: true, deposited: true }),
    ]),
    now,
  ).lines.map((l) => [l.kind, l.by]);
  assert.deepEqual(kinds, [
    ["upcoming", undefined], ["awaiting-delivery", undefined], ["refundable", undefined], ["in-review", undefined],
    ["accepted-by-silence", undefined], ["disputed", undefined], ["vendor-late", undefined],
    ["split", "mediator"], ["split", "timeout"], ["refunded", undefined],
  ]);
});

test("statement: before the client accepts, nothing is owed", () => {
  const s = statement(insp([ms({})], { accepted: false }), T0 + 10 * DAY);
  assert.deepEqual([s.lines[0].kind, s.overdueTotal], ["proposed", 0n]);
  assert.match(formatStatement(s), /PROPOSED TERMS/);
});

test("statement: a contract that isn't the published code says so first", () => {
  const s = statement(insp([ms({})], { code: { code: { kind: "wasm", hash: "00".repeat(32) }, expected: PUBLISHED_WASM_SHA256, genuine: false, detail: "" } }), T0);
  assert.match(formatStatement(s), /WARNING: this contract does not run the published paid-to-run code/);
});

test("formatAmount: 7 decimals, trimmed, grouped by language", () => {
  assert.equal(formatAmount(12_345_678_900_000n, "USDC"), "1,234,567.89 USDC");
  assert.equal(formatAmount(12_345_678_900_000n, "USDC", "pt"), "1.234.567,89 USDC");
  assert.equal(formatAmount(1n, null), "0.0000001 units");
});
