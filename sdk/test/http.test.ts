import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { AgreementError, PaidToRun, type AccessState } from "../src/index.js";
import { PROBLEM_TYPE, decide, guardFetch, requireModule } from "../src/http.js";

const ID = "CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ";
const states: Record<string, { state: AccessState; until: number | null }> = {
  stream: { state: "perpetual", until: null },
  support: { state: "readonly", until: null },
  inventory: { state: "grace", until: 1_767_225_600_000 },
};
const ptr = (opts: Partial<ConstructorParameters<typeof PaidToRun>[0]> = {}) =>
  new PaidToRun({
    contractId: ID,
    reader: async (m) => {
      if (!states[m]) throw new AgreementError("ModuleNotFound (#4)", 4);
      return states[m];
    },
    ...opts,
  });

test("reads always pass, even on a read-only module", async () => {
  for (const method of ["GET", "HEAD", "OPTIONS", "get"]) {
    const d = await decide(ptr(), "support", method);
    assert.equal(d.allow, true, method);
    assert.equal(d.headers["Paid-To-Run-Access"], "readonly");
  }
});

test("a write to a read-only module gets a 402 problem naming the agreement", async () => {
  const d = await decide(ptr(), "support", "POST");
  assert.equal(d.allow, false);
  assert.equal(d.headers["Content-Type"], "application/problem+json");
  assert.deepEqual(
    { ...d.problem, detail: undefined },
    {
      type: PROBLEM_TYPE,
      title: "Payment Required",
      status: 402,
      detail: undefined,
      module: "support",
      state: "readonly",
      agreement: ID,
      network: "testnet",
      agreementUrl: `https://stellar.expert/explorer/testnet/contract/${ID}`,
      source: "chain",
    },
  );
  assert.match(d.problem!.detail, /unpaid past its grace period/);
});

test("writes pass when the module is paid, perpetual or in grace (with its deadline)", async () => {
  assert.equal((await decide(ptr(), "stream", "POST")).allow, true);
  const g = await decide(ptr(), "inventory", "DELETE");
  assert.equal(g.allow, true);
  assert.equal(g.headers["Paid-To-Run-Access"], "grace");
  assert.equal(g.headers["Paid-To-Run-Until"], "2026-01-01T00:00:00.000Z");
});

test("never reached the agreement: 503, and the body says so rather than that it is unpaid", async () => {
  const p = new PaidToRun({ contractId: ID, offlinePolicy: "closed", reader: async () => { throw new Error("ECONNREFUSED"); } });
  const d = await decide(p, "inventory", "PUT");
  assert.equal(d.allow, false);
  assert.equal(d.problem!.source, "offline");
  assert.equal(d.problem!.status, 503);
  assert.match(d.problem!.detail, /hasn't reached the agreement/);
});

test("options: custom read methods and agreement page", async () => {
  const d = await decide(ptr(), "support", "GET", { readMethods: ["HEAD"], agreementUrl: "https://vendor.example/pay" });
  assert.equal(d.allow, false);
  assert.equal(d.problem!.agreementUrl, "https://vendor.example/pay");
});

async function serve(p: PaidToRun): Promise<{ server: Server; url: string }> {
  const server = createServer((req, res) => {
    const module = (req.url ?? "/").split("/")[1];
    requireModule(p, module)(req, res, (err?: unknown) => {
      res.statusCode = err ? 500 : 200;
      res.end(err ? `error: ${(err as Error).message}` : "ok");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  return { server, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

test("node:http middleware: 402 on writes to a read-only module, 200 otherwise", async () => {
  const { server, url } = await serve(ptr());
  try {
    const w = await fetch(`${url}/support`, { method: "POST" });
    assert.equal(w.status, 402);
    assert.equal(w.headers.get("content-type"), "application/problem+json");
    assert.equal((await w.json()).agreement, ID);
    const r = await fetch(`${url}/support`);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("paid-to-run-access"), "readonly");
    const ok = await fetch(`${url}/stream`, { method: "POST" });
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("paid-to-run-access"), "perpetual");
    const bad = await fetch(`${url}/nope`, { method: "POST" });
    assert.equal(bad.status, 500, "a module the agreement doesn't have is a configuration error");
    assert.match(await bad.text(), /ModuleNotFound/);
  } finally {
    server.close();
  }
});

test("fetch guard: a 402 Response, or null to go on", async () => {
  const guard = guardFetch(ptr(), "support");
  const res = await guard(new Request("https://api.example/support/items", { method: "POST" }));
  assert.equal(res?.status, 402);
  assert.equal((await res!.json()).title, "Payment Required");
  assert.equal(await guard(new Request("https://api.example/support/items")), null);
  assert.equal(await guardFetch(ptr(), "stream")(new Request("https://api.example/stream", { method: "POST" })), null);
});
