// The client signs outside the page: the whole tour on Stellar TESTNET with the
// client's side signed by an external signer instead of a test key in the browser.
//
// A script can't click inside a wallet extension, so a signer in this Node
// process stands in for it (a fresh testnet key that never enters the page,
// reached through `window.__ptrExternalSigner`, see src/wallet.ts). The page
// builds each transaction, hands over the envelope and gets it back signed:
// the same path a Varial wallet takes. What this can't show is the extension's
// own window; that part is checked by hand.
//
//   npm run build && npx vite preview --port 4173 &
//   npm i --no-save playwright@1.63.0                 # or NODE_PATH=$(npm root -g) with a global Playwright
//   node scripts/external-signer.mjs [baseUrl]        # PW_CHANNEL=msedge to use an installed Edge
//
// Needs network access to Stellar testnet. About 4 minutes. Exit 0 when every check passes.
import { createRequire } from "node:module";
import { Keypair, TransactionBuilder } from "@stellar/stellar-sdk";
import fs from "node:fs";
// Playwright isn't a dependency of the demo: a local --no-save install or a global one (NODE_PATH) both work.
const { chromium } = createRequire(import.meta.url)("playwright");

const base = process.argv[2] ?? "http://localhost:4173/";
const out = process.env.SHOTS ?? "/tmp/ptr-external-signer";
fs.mkdirSync(out, { recursive: true });

const wallet = Keypair.random(); // testnet only; lives in this process, never in the page
const signed = []; // what the "wallet" was asked to sign, in order
let failed = 0;
const expect = (ok, msg) => {
  console.log(`${ok ? "ok" : "FAIL"}: ${msg}`);
  if (!ok) failed++;
};
const t0 = Date.now();
const secs = () => ((Date.now() - t0) / 1000).toFixed(0).padStart(3, " ");

const browser = await chromium.launch(process.env.PW_CHANNEL ? { channel: process.env.PW_CHANNEL } : {});
const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));

await page.exposeFunction("__ptrWalletAddress", () => wallet.publicKey());
await page.exposeFunction("__ptrWalletSign", (xdr, passphrase) => {
  const tx = TransactionBuilder.fromXDR(xdr, passphrase);
  const ops = tx.operations.map((o) => {
    if (o.type !== "invokeHostFunction") return o.type;
    // After fromXDR the call is a plain object: the name is a property.
    const name = o.func?.invokeContract?.functionName;
    return name ? String(name) : o.type; // no name: a deploy, not a contract call
  });
  signed.push({ source: tx.source, ops });
  console.log(`[${secs()} s] wallet signs: ${ops.join(", ")} (source ${tx.source.slice(0, 4)}…${tx.source.slice(-4)})`);
  tx.sign(wallet);
  return tx.toXDR();
});
await page.addInitScript(() => {
  window.__ptrExternalSigner = {
    name: "Test signer",
    address: () => window.__ptrWalletAddress(),
    signTransaction: (xdr, passphrase) => window.__ptrWalletSign(xdr, passphrase),
  };
});

const state = () => page.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet") ?? "{}"));
const guide = () =>
  page.evaluate(() => {
    const el = document.querySelector(".guide-target");
    return {
      title: document.querySelector("#guide:not([hidden]) h3")?.textContent ?? null,
      target: el ? (el.dataset.act ? `${el.dataset.act}:${el.dataset.index ?? ""}` : `#${el.id}`) : null,
    };
  });
const idle = () => page.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 120_000 });
const click = (sel) => page.locator(sel).first().click();
const dialogSubmit = async () => {
  await page.waitForSelector("dialog[open]");
  await click('dialog [type="submit"]');
};

await page.goto(base);
await page.evaluate(() => localStorage.clear());
await page.goto(base);
expect(!/[?&]mock=1/.test(page.url()), "running on testnet, not the mock");

await click('.overlay [data-act="setup-wallet"]');
await page
  .waitForFunction(() => !!document.querySelector(".setup-err") || (!!document.querySelector("#guide:not([hidden]) h3") && !document.querySelector("#overlay:not([hidden])")), null, { timeout: 180_000 })
  .catch(() => {});
const setupErr = await page.locator(".setup-err").count() ? await page.locator(".setup-err").innerText() : null;
expect(!setupErr, `setup finished${setupErr ? `: ${setupErr}` : ""}`);
if (setupErr) {
  await page.screenshot({ path: `${out}/setup-failed.png` });
  await browser.close();
  process.exit(1);
}
console.log(`[${secs()} s] setup done`);
const st = await state();
expect(st.wallet?.address === wallet.publicKey() && st.addresses?.client === wallet.publicKey(), "the client of the new agreement is the wallet's account");
expect(!st.keys?.client && !JSON.stringify(st).includes(wallet.secret()), "the page stores no client secret");
expect(signed.length === 1 && signed[0].ops.join() === "changeTrust" && signed[0].source === wallet.publicKey(), "setup asked the wallet for one signature: its own trustline");
expect(/Your Test signer wallet/.test(await page.locator("#client").innerText()), "the client pane says the key is the visitor's wallet");
await page.screenshot({ path: `${out}/01-accept.png` });

// Follow the tour: do what each card says until it ends.
const todo = {
  "The client accepts the terms": () => click('#client [data-act="accept"]'),
  "The client pays for Reports": () => click('#client [data-act="deposit"][data-index="1"]'),
  "The vendor delivers Reports": async () => { await click('#vendor [data-act="deliver"][data-index="1"]'); await dialogSubmit(); },
  "The client approves the delivery": async () => { await click('#client [data-act="approve"][data-index="1"]'); await dialogSubmit(); },
  "Read-only: nothing is deleted. Now pay it": () => click('#client [data-act="deposit"][data-index="0"]'),
  "Paid: editing is back. Now a disagreement": async () => { await click('#vendor [data-act="deliver"][data-index="0"]'); await dialogSubmit(); },
  "The client disputes the delivery": async () => { await click('#client [data-act="dispute"][data-index="0"]'); await dialogSubmit(); },
  "The mediator decides": async () => {
    await click('[data-act="mediate"][data-index="0"]');
    await page.waitForSelector("dialog[open]");
    await page.locator('dialog input[name="v"]').fill("200");
    await click('dialog [type="submit"]');
  },
};
const seen = [];
let last = null;
const deadline = Date.now() + 12 * 60_000;
for (;;) {
  if (Date.now() > deadline) { expect(false, `the tour didn't finish in 12 minutes (stuck at "${last}")`); break; }
  const g = await guide();
  if (g.title !== last) {
    last = g.title;
    seen.push(g.title);
    console.log(`[${secs()} s] tour: ${g.title} → ${g.target}`);
  }
  if (g.title === "That's the whole deal") break;
  if (g.title === "These terms ran out before the client accepted") { expect(false, "the terms expired before the script accepted"); break; }
  const act = todo[g.title];
  if (act) {
    await act();
    await idle();
    const toastBad = (await page.locator(".toast.t-bad").count()) ? await page.locator(".toast.t-bad").first().innerText() : null;
    if (toastBad) { expect(false, `"${g.title}" failed: ${toastBad}`); await page.screenshot({ path: `${out}/failed.png` }); break; }
    // The tour moves on when the chain confirms.
    await page.waitForFunction((t) => document.querySelector("#guide:not([hidden]) h3")?.textContent !== t, g.title, { timeout: 60_000 }).catch(() => {});
  } else {
    await page.waitForTimeout(2000); // a waiting step: grace, then read-only
  }
}
console.log(`[${secs()} s] tour over`);
await page.screenshot({ path: `${out}/02-done.png` });

const fns = signed.map((s) => s.ops.join("+"));
expect(seen.includes("Grace: it still works, with a warning") || seen.includes("Read-only: nothing is deleted. Now pay it"), "the unpaid module restricted itself while the wallet was the client");
expect(fns.join(",") === "changeTrust,accept,deposit,approve,deposit,dispute", `the wallet signed exactly the client's actions (${fns.join(", ")})`);
expect(signed.every((s) => s.source === wallet.publicKey()), "every transaction the wallet signed was sent from its own account");
expect(/Yours for good/.test(await page.locator("#client").innerText()), "Reports ended as the client's for good");
expect(errors.length === 0, `no page errors ${errors.join(" | ")}`);

await browser.close();
console.log(failed ? `${failed} check(s) FAILED` : `all checks passed in ${secs().trim()} s; screenshots in ${out}`);
process.exit(failed ? 1 : 0);
