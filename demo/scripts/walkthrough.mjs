// Clicks through the whole flow in mock mode and saves screenshots.
//   npm run build && npx vite preview --port 4173 &
//   NODE_PATH=$(npm root -g) node scripts/walkthrough.mjs [url] [outdir]
// Needs Playwright with Chromium (not a dependency of the demo).
import { createRequire } from "node:module";
import { mkdirSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://localhost:4173/";
const out = process.argv[3] ?? "shots";
mkdirSync(out, { recursive: true });

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

const shot = async (name) => {
  await page.evaluate(() => document.querySelectorAll(".pane").forEach((p) => (p.scrollTop = 0)));
  await page.waitForTimeout(1500); // let the state-change pulse and toasts settle
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log("shot", name);
};
const idle = () => page.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
const click = async (sel) => {
  await page.locator(sel).first().click();
};
const clock = (s) => page.evaluate((s) => { window.__ptr.chain.advance(s); return window.__ptr.refresh(); }, s);
const accessOf = (m) => page.evaluate((m) => window.__ptr.snap()?.access[m]?.state, m);
const expect = (cond, msg) => { if (!cond) { console.error("FAIL:", msg); process.exitCode = 1; } else console.log("ok:", msg); };

await page.goto(`${base}?mock=1`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}?mock=1`);
await shot("01-setup");

await click('.overlay [data-act="setup"]');
await page.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
await page.waitForSelector('.mod[data-module="inventory"]');
await shot("02-proposed");

await click('[data-act="accept"]');
await idle();
expect((await page.evaluate(() => window.__ptr.snap().accepted)) === true, "client accepted");
await shot("03-accepted");

// Reports: deposit, deliver, approve → Perpetual
await click('[data-act="deposit"][data-index="1"]');
await idle();
await click('[data-act="deliver"][data-index="1"]');
await page.waitForSelector("dialog[open]");
await shot("04-deliver-dialog");
await click('dialog [type="submit"]');
await idle();
// Release before the review window ends: the contract refuses (TooEarly).
await click('[data-act="release"][data-index="1"]');
await idle();
const log = await page.locator("#log-list li").first().innerText();
expect(/Review window still open/.test(log), "release too early shows a human error");
await shot("05-too-early");
await click('[data-act="approve"][data-index="1"]');
await page.waitForSelector("dialog[open]");
await click('dialog [type="submit"]');
await idle();
expect((await accessOf("reports")) === "Perpetual", "reports is Perpetual after approval");

// Inventory left unpaid: Active → Grace → ReadOnly on a fast clock
expect((await accessOf("inventory")) === "Active", "inventory Active before due");
await clock(200);
expect((await accessOf("inventory")) === "Grace", "inventory Grace after due");
await shot("06-grace");
await clock(200);
expect((await accessOf("inventory")) === "ReadOnly", "inventory ReadOnly after grace");
expect(await page.locator('[data-erp="add-item"]').isDisabled(), "add item disabled when read-only");
expect(!(await page.locator('[data-erp="export-inventory"]').isDisabled()), "export still enabled when read-only");
await shot("07-readonly");

// Pay: deposit restores access, deliver, then dispute
await click('[data-act="deposit"][data-index="0"]');
await idle();
expect((await accessOf("inventory")) === "Active", "deposit restores inventory to Active");
await click('[data-act="deliver"][data-index="0"]');
await page.waitForSelector("dialog[open]");
await click('dialog [type="submit"]');
await idle();
await click('[data-act="dispute"][data-index="0"]');
await page.waitForSelector("dialog[open]");
await click('dialog [type="submit"]');
await idle();
await shot("08-disputed");
await click('[data-act="settle"][data-index="0"]');
await page.waitForSelector("dialog[open]");
await shot("09-settle-dialog");
await page.keyboard.press("Escape");
// 30 days without a deal: anyone splits it half-and-half
await clock(31 * 86400);
await click('[data-act="release"][data-index="0"]');
await idle();
const ms0 = await page.evaluate(() => { const m = window.__ptr.snap().milestones[0]; return { released: m.released, paid: String(m.paid) }; });
expect(ms0.released && ms0.paid === "1500000000", "dispute splits half-and-half after 30 days");
expect((await accessOf("inventory")) === "Active", "split inventory is Active, not Perpetual");
await shot("10-final");

// Narrow screen
await page.setViewportSize({ width: 420, height: 900 });
await shot("11-mobile");

expect(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await browser.close();

// Testnet mode with no network (as in CI): setup and reads fail with a clear message, nothing hangs.
if (process.env.OFFLINE_CHECK !== "0") {
  const b2 = await chromium.launch();
  const p2 = await b2.newPage({ viewport: { width: 1440, height: 900 } });
  await p2.route(/stellar\.org|stellar\.expert/, (r) => r.abort("internetdisconnected"));
  await p2.goto(base);
  await p2.evaluate(() => localStorage.clear());
  await p2.goto(base);
  await p2.locator('.overlay [data-act="setup"]').click();
  await p2.waitForSelector(".setup-err", { timeout: 20000 });
  const err = await p2.locator(".setup-err").innerText();
  expect(/Can't reach Stellar testnet/.test(err), `testnet setup offline fails clearly: "${err}"`);
  const keys = await p2.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet") ?? "{}"));
  expect(!!keys.keys?.vendor && !!keys.keys?.client && !!keys.keys?.issuer, "keys were created and kept for a retry");
  await p2.screenshot({ path: `${out}/12-testnet-offline-setup.png` });
  console.log("shot 12-testnet-offline-setup");
  await b2.close();
}
