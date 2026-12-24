// Frames for docs/access.gif: one module of the client's software following the payment.
// Mock mode, so it runs without a network; the states are the contract's (see conformance/).
//   npm run build && npx vite preview --port 4173 &
//   node scripts/readme-gif.mjs [url] [outdir]                         # writes 1.png … 5.png
//   python3 scripts/readme-gif-compose.py [outdir] ../docs/access.gif   # captions and timing
// Needs Playwright with Chromium (not a dependency of the demo).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://localhost:4173/";
const out = process.argv[3] ?? "gif-frames";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const idle = () => page.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
const clock = (s) => page.evaluate((s) => { window.__ptr.chain.advance(s); return window.__ptr.refresh(); }, s);
const accessOf = (m) => page.evaluate((m) => window.__ptr.snap()?.access[m]?.state, m);
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };
let n = 0;
const shot = async (settle = 1200) => {
  await page.evaluate(() => document.querySelectorAll(".pane").forEach((p) => (p.scrollTop = 0)));
  await page.waitForTimeout(settle);
  await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
  await page.locator("#client").screenshot({ path: `${out}/${++n}.png` });
};

await page.goto(`${base}?mock=1`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}?mock=1`);
await page.locator('.overlay [data-act="setup"]').click();
await page.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
await page.locator('#guide [data-guide="hide"]').click(); // the tour card isn't part of the picture
await page.locator('[data-act="accept"]').click();
await idle();

expect((await accessOf("inventory")) === "Active", "inventory starts Active");
await shot(); // 1 Active
await clock(100); // past inventory's due date (90 s in the demo), inside its grace period (60 s)
expect((await accessOf("inventory")) === "Grace", "Grace after the due date");
await shot(); // 2 Grace
await clock(60); // past the grace period
expect((await accessOf("inventory")) === "ReadOnly", "ReadOnly after grace");
await shot(); // 3 ReadOnly
await page.locator('[data-act="deposit"][data-index="0"]').click();
await idle();
expect((await accessOf("inventory")) === "Active", "Active again after the deposit");
await shot(600); // 4 Active again, with the "paid" banner
await page.locator('[data-act="deliver"][data-index="0"]').click();
await page.locator('dialog [type="submit"]').click();
await idle();
await page.locator('[data-act="approve"][data-index="0"]').click();
await page.locator('dialog [type="submit"]').click();
await idle();
expect((await accessOf("inventory")) === "Perpetual", "Perpetual once paid in full");
await shot(); // 5 Perpetual
await browser.close();
console.log(`wrote ${n} frames to ${out}/`);
