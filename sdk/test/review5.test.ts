// Rodada 3 (Fable): cada teste FALHA em 5f96c96 e prova um achado.
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  PUBLISHED_WASM_SHA256,
  AgreementError,
  PaidToRun,
  formatStatement,
  statement,
  type AccessState,
  type Inspection,
  type MilestoneDetail,
  type MilestoneRecord,
} from "../src/index.js";
import { decide, guardFetch } from "../src/http.js";

const V = "GCJ7QURK2XHIWEPUXLRCNI24SOKF4E7J7SV6FN6MJ27DECYIMZ3H6KV7";
const C = "GC6I3W2ENGQEGG2RSTC57SKV5SZSSSGQ3QBFW7VRCN3CK63GS4GCKB4H";
const TOKEN = "CDWU4X2F44AIA6C6OHIR2UECJBZKIH636FFPPNF2TQ2KHT7553GVPNZQ";
const ID = "CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ";
const DAY = 86_400;
const T0 = 1_797_000_000;
const HASH = "11c9b6ac42fbeaf43b6932be7c7aeb8371e116cc4e2861e25346b5e35749fcef";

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

// F1: o contrato responde Active para divisão forçada de trabalho atrasado
// (teste Rust r3_forced_split_over_late_work_...); o extrato diz "segue somente leitura".
test("R3-F1 statement: a forced split over LATE work must not claim the module stays read-only", () => {
  const s = statement(
    insp([ms({
      deposited: true, depositedAt: T0 - DAY, deliverBy: T0 + 10 * DAY, deliverable: HASH, deliveredAt: T0 + 11 * DAY, onTime: false,
      disputed: true, disputedAt: T0 + 12 * DAY, released: true, paid: 2_000_000_000n, splitByTimeout: true,
    })]),
    T0 + 50 * DAY,
  );
  assert.doesNotMatch(formatStatement(s, "en"), /stays read-only/);
  assert.doesNotMatch(formatStatement(s, "pt"), /segue somente leitura/);
});

// F2: guarda HTTP feita para software hospedado pelo fornecedor, mas com a regra
// offline padrão ("open"): se a chain nunca respondeu (cold start, serverless,
// rpcUrl errado), toda escrita passa num módulo que o contrato restringe.
test("R3-F2 http: with no chain answer ever, a write must not pass by default", async () => {
  const p = new PaidToRun({ contractId: ID, reader: async () => { throw new Error("fetch failed"); } });
  const d = await decide(p, "support", "POST");
  assert.equal(d.access.source, "offline");
  assert.equal(d.allow, false);
});
test("R3-F2 http: guardFetch (serverless) must not return null for a write when the chain never answered", async () => {
  const p = new PaidToRun({ contractId: ID, reader: async () => { throw new Error("429 Too Many Requests"); } });
  const res = await guardFetch(p, "support")(new Request("https://api.example/support", { method: "POST" }));
  assert.notEqual(res, null);
});

// F3: "Reads always pass" (http.ts l.5, README l.176) não vale quando access() falha
// ou quando `until` não cabe numa data (due = u64::MAX via extend, "sem prazo").
test("R3-F3 http: a read passes even when the agreement can't be read", async () => {
  const p = new PaidToRun({ contractId: ID, reader: async () => { throw new AgreementError("agreement can't be read on this network"); } });
  const d = await decide(p, "support", "GET");
  assert.equal(d.allow, true);
});
test("R3-F3 http: a far-away `until` (extend to u64::MAX) doesn't crash the guard", async () => {
  const p = new PaidToRun({ contractId: ID, reader: async () => ({ state: "active" as AccessState, until: Number(18446744073709551615n) * 1000 }) });
  const d = await decide(p, "support", "GET");
  assert.equal(d.allow, true);
});

// F4: mesma build registrada em duas etapas do módulo: a primeira foi devolvida,
// a segunda paga integralmente. verifyBuild responde pela primeira.
test("R3-F4 verifyBuild: a build paid in full under one milestone is `paid`, whatever an earlier milestone says", async () => {
  const rec = (o: Partial<MilestoneRecord>): MilestoneRecord => ({ index: 0, module: "stream", amount: 100n, deliverable: HASH, deposited: true, released: false, refunded: false, disputed: false, paid: 0n, ...o });
  const p = new PaidToRun({
    contractId: ID, reader: async () => ({ state: "active", until: null }),
    milestonesReader: async () => [rec({ index: 0, refunded: true }), rec({ index: 1, released: true, paid: 100n })],
  });
  const r = await p.verifyBuild("stream", HASH);
  assert.equal(r.status, "paid");
});

// F5: um contrato que NÃO é o código publicado ainda gera "QUITAÇÃO" (e o CLI sai com 0).
test("R3-F5 statement: a contract that isn't the published code never gets a RECEIPT heading", () => {
  const paid = { deposited: true, released: true, paid: 4_000_000_000n, deliverable: HASH };
  const s = statement(insp([ms(paid)], { code: { code: { kind: "wasm", hash: "00".repeat(32) }, expected: PUBLISHED_WASM_SHA256, genuine: false, detail: "" } }), T0);
  assert.doesNotMatch(formatStatement(s, "en"), /^RECEIPT/m);
  assert.doesNotMatch(formatStatement(s, "pt"), /^QUITAÇÃO/m);
});

// F6: entregue no prazo, cliente não pagou, já passou vencimento + carência + revisão.
// No contrato review_ends já passou: quem depositar agora não pode contestar e
// qualquer um chama release na hora. O extrato só diz "Pagar libera na hora".
test("R3-F6 statement: an overdue line warns when paying now leaves no review window", () => {
  const now = T0 + 40 * DAY; // due T0, grace 7d, review 5d
  const s = statement(insp([ms({ deliverable: HASH, deliveredAt: T0 - DAY, onTime: true })]), now);
  assert.equal(s.lines[0].kind, "overdue");
  assert.match(formatStatement(s, "en"), /review/i);
});

// F7: cache: se o relógio da máquina volta (ou é voltado), a resposta "active"
// em cache nunca expira e o módulo que o contrato já restringiu segue liberado.
test("R3-F7 cache: a clock set back doesn't keep a cached `active` alive", async () => {
  let now = 1_800_000_000_000;
  let state: AccessState = "active";
  const p = new PaidToRun({ contractId: ID, now: () => now, reader: async () => ({ state, until: null }) });
  assert.equal((await p.access("inventory")).state, "active");
  state = "readonly";
  now -= 30 * DAY * 1000; // relógio 30 dias para trás
  now += 3600_000; // uma hora depois, ainda "antes" da leitura
  const a = await p.access("inventory");
  assert.equal(a.state, "readonly");
});

// F9: dois tokens diferentes com o mesmo símbolo são indistinguíveis no inspect
// e no extrato, salvo pelo endereço C… que ninguém reconhece.
test("R3-F9 inspect: the token's issuer (SAC name CODE:ISSUER) is part of the inspection", async () => {
  const p = new PaidToRun({
    contractId: ID, reader: async () => ({ state: "active", until: null }),
    codeReader: async () => ({ kind: "wasm", hash: PUBLISHED_WASM_SHA256 }),
    view: async (_id, fn) => {
      if (fn === "parties") return { vendor: V, client: C, token: TOKEN };
      if (fn === "mediator") return undefined;
      if (fn === "accepted") return false;
      if (fn === "milestones") return [];
      if (fn === "symbol") return "USDC";
      if (fn === "name") return `USDC:${V}`; // emitido pelo próprio fornecedor
      throw new Error(fn);
    },
  });
  const i = (await p.inspect()) as unknown as Record<string, unknown>;
  assert.equal(i.tokenName, `USDC:${V}`);
});
