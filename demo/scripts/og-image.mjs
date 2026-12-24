// public/og.png: the picture a chat or a social network shows when the demo's address is pasted
// (Open Graph, 1200×630; index.html names it). Drawn by the demo itself, in mock mode: its fonts,
// its colors and the four state chips exactly as the client's software shows them.
//   npm run build && npx vite preview --port 4173 &
//   node scripts/og-image.mjs [url] [out]        # writes public/og.png; then build again
// Needs Playwright with Chromium (not a dependency of the demo).
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://localhost:4173/";
const out = process.argv[3] ?? "public/og.png";

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 }, deviceScaleFactor: 1 });
const idle = () => page.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
const clock = (s) => page.evaluate((s) => { window.__ptr.chain.advance(s); return window.__ptr.refresh(); }, s);
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
/** The state chip of a module in the client's software, without its countdown or tooltip. */
const chip = async (module, state) => {
  expect((await page.evaluate((m) => window.__ptr.snap()?.access[m]?.state, module)) === state, `${module} should be ${state}`);
  return page.locator(`#mod-${module} .mod-head .chip`).evaluate((el) => {
    const c = el.cloneNode(true);
    c.querySelector(".chip-sub")?.remove();
    c.removeAttribute("title");
    return c.outerHTML.replace(/\s+</g, "<");
  });
};

await page.goto(`${base}?mock=1`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}?mock=1`);
await page.locator('.overlay [data-act="setup"]').click();
await page.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
await page.locator('[data-act="accept"]').click();
await idle();

// Inventory is left unpaid: Active, Grace after the due date (90 s), ReadOnly after the grace period (60 s more).
const unpaid = [await chip("inventory", "Active")];
await clock(100);
unpaid.push(await chip("inventory", "Grace"));
await clock(60);
unpaid.push(await chip("inventory", "ReadOnly"));
// Reports is paid, delivered and approved: the client's for good.
await page.locator('[data-act="deposit"][data-index="1"]').click();
await idle();
await page.locator('[data-act="deliver"][data-index="1"]').click();
await page.locator('dialog [type="submit"]').click();
await idle();
await page.locator('[data-act="approve"][data-index="1"]').click();
await page.locator('dialog [type="submit"]').click();
await idle();
const paid = await chip("reports", "Perpetual");

await page.evaluate(({ unpaid, paid }) => {
  const og = document.createElement("div");
  og.id = "og";
  og.innerHTML = `<style>
      #og { position: fixed; inset: 0; z-index: 99; box-sizing: border-box; padding: 60px 72px 56px; display: flex; flex-direction: column; background: var(--stage); color: var(--v-text); }
      #og .og-top { display: flex; align-items: center; gap: 9px; zoom: 2; }
      #og h1 { margin: auto 0 46px; font-family: var(--serif); font-weight: 420; font-size: 86px; line-height: 1.06; letter-spacing: -0.02em; font-variation-settings: "opsz" 144; }
      #og .og-states { display: flex; align-items: end; gap: 22px; margin: 0 0 auto; width: max-content; }
      #og .og-states > div { display: grid; gap: 5px; }
      #og .og-states > div + div { padding-left: 22px; border-left: 1px solid var(--v-line); }
      #og .og-states b { font-size: 8.5px; font-weight: 600; letter-spacing: .08em; text-transform: uppercase; color: var(--v-muted); }
      #og .og-states p { margin: 0; display: flex; align-items: center; gap: 7px; }
      #og .og-states i { font-style: normal; color: var(--v-muted); font-size: 13px; }
      #og .og-foot { margin: 0; display: flex; justify-content: space-between; align-items: baseline; font-size: 25px; color: var(--v-muted); }
      #og .og-foot span { font-family: var(--mono); font-size: 23px; letter-spacing: -0.01em; color: var(--v-accent); }
    </style>
    <div class="og-top"><span class="wordmark">paid<span>-to-</span>run</span><span class="net">Testnet</span></div>
    <h1>Watch software follow<br>the payment.</h1>
    <div class="og-states">
      <div><b>Left unpaid</b><p>${unpaid.join("<i>→</i>")}</p></div>
      <div><b>Paid in full</b><p>${paid}</p></div>
    </div>
    <p class="og-foot">Live demo on Stellar testnet, nothing to install<span>bhrunoloth.github.io/paid-to-run</span></p>`;
  document.body.append(og);
  // The chips keep the product's own proportions: one zoom, as large as the row allows.
  const row = og.querySelector(".og-states");
  row.style.zoom = String(Math.min(2.4, (1200 - 2 * 72) / row.getBoundingClientRect().width));
}, { unpaid, paid });
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(400);
await page.screenshot({ path: out, clip: { x: 0, y: 0, width: 1200, height: 630 } });
await browser.close();
console.log(`wrote ${out}`);
