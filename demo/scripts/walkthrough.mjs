// Clicks through the whole flow in mock mode and saves screenshots, then checks the
// testnet path's failure modes without a network (hung RPC, ?id, not an agreement).
//   npm run build && npx vite preview --port 4173 &
//   NODE_PATH=$(npm root -g) node scripts/walkthrough.mjs [url] [outdir]
// Needs Playwright with Chromium (not a dependency of the demo).
import { createRequire } from "node:module";
import { mkdirSync, readFileSync } from "node:fs";
const require = createRequire(import.meta.url);
const { chromium } = require("playwright");

const base = process.argv[2] ?? "http://localhost:4173/";
const out = process.argv[3] ?? "shots";
mkdirSync(out, { recursive: true });

/** The repository, and the real case recorded on testnet: the demo links to both. */
const REPO = "https://github.com/BhrunoLoth/paid-to-run";
const CONGRESS = JSON.parse(readFileSync(new URL("../../deployments/testnet-congress.json", import.meta.url), "utf8")).agreement;
/** Where the demo is hosted: the address its link preview (Open Graph) has to name. */
const HOSTED = "https://bhrunoloth.github.io/paid-to-run/";

const expect = (cond, msg) => { if (!cond) { console.error("FAIL:", msg); process.exitCode = 1; } else console.log("ok:", msg); };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 });
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
page.on("console", (m) => m.type() === "error" && errors.push(m.text()));

// Error toasts stay 6.5 s: a toast from an earlier step (a deliberate failure) would sit
// over the next state's screenshot, so state shots clear them; `keepToasts` is for shots of a toast.
const shot = async (name, settle = 1500, { keepToasts = false } = {}) => {
  await page.evaluate(() => document.querySelectorAll(".pane").forEach((p) => (p.scrollTop = 0)));
  await page.waitForTimeout(settle); // let the state-change pulse settle
  if (!keepToasts) await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
  await page.screenshot({ path: `${out}/${name}.png` });
  console.log("shot", name);
};
const idle = () => page.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
const click = async (sel) => {
  await page.locator(sel).first().click();
};
const clock = (s) => page.evaluate((s) => { window.__ptr.chain.advance(s); return window.__ptr.refresh(); }, s);
const accessOf = (m) => page.evaluate((m) => window.__ptr.snap()?.access[m]?.state, m);
const firstLog = () => page.locator("#log-list li").first().innerText();
const msOf = (i) => page.evaluate((i) => { const m = window.__ptr.snap().milestones[i]; return { released: m.released, paid: String(m.paid), forced: m.splitByTimeout, mediated: m.mediated }; }, i);
const balances = () => page.evaluate(() => { const b = window.__ptr.snap().balances; return { vendor: String(b.vendor), client: String(b.client), contract: String(b.contract) }; });
const nextOf = (i) => page.locator(`.ms[data-ms="${i}"] .next`).innerText();
const reviewField = (i) => page.locator(`.ms[data-ms="${i}"] .f`, { hasText: "Review window" }).locator("dd").innerText();
/** The client's own row for milestone `i`, in the billing card. */
const billOf = (i) => page.locator(".bill-row").nth(i).innerText();
/**
 * Window widths, from 340 to 1000 px, at which the More menu would open past the window's edge.
 * Below 1000 px the bar wraps and More can land alone on a row, for a band of widths about as
 * wide as the button itself (62 px): sampling every 12 px doesn't step over one.
 */
const menuCutAt = async (pg) => {
  const cut = [];
  for (let width = 340; width <= 1000; width += 12) {
    await pg.setViewportSize({ width, height: 812 });
    const m = await pg.evaluate(() => new Promise((done) => {
      document.querySelector(".tb-more").open = true;
      requestAnimationFrame(() => {
        const r = document.querySelector(".tb-menu").getBoundingClientRect();
        done({ left: r.left, right: r.right, width: innerWidth });
      });
    }));
    if (m.left < 0 || m.right > m.width) cut.push(width);
  }
  await pg.evaluate(() => { document.querySelector(".tb-more").open = false; });
  return cut;
};
const U = 10_000_000n;
const dlgSubmit = async () => { await page.waitForSelector("dialog[open]"); await click('dialog [type="submit"]'); await idle(); };
const deliver = async (i) => { await click(`[data-act="deliver"][data-index="${i}"]`); await dlgSubmit(); };
const dispute = async (i) => { await click(`[data-act="dispute"][data-index="${i}"]`); await dlgSubmit(); };
/** Opens the mediator's dialog, sets the vendor's share (whole PTRUSD), signs. */
const mediate = async (i, toVendor) => {
  await click(`[data-act="mediate"][data-index="${i}"]`);
  await page.waitForSelector("dialog[open]");
  await page.locator('dialog input[name="v"]').fill(String(toVendor));
  await click('dialog [type="submit"]');
  await idle();
};
/** The tour card's title and the element it points at ("act:index" or "#id"). */
const guide = () => page.evaluate(() => {
  const t = document.querySelector("#guide:not([hidden]) h3")?.textContent ?? null;
  const el = document.querySelector(".guide-target");
  return { title: t, target: el ? (el.dataset.act ? `${el.dataset.act}:${el.dataset.index ?? ""}` : `#${el.id}`) : null };
});
const expectGuide = async (title, target, msg) => {
  const g = await guide();
  expect(g.title === title && g.target === target, `tour: ${msg} (got "${g.title}" → ${g.target})`);
};
const newAgreement = async () => {
  await click('.tb-right [data-act="setup"]');
  if (await page.locator("dialog[open]").count()) await click('dialog [type="submit"]');
  await page.waitForFunction(() => window.__ptr.snap() && !window.__ptr.snap().accepted && !document.querySelector("#overlay:not([hidden])"), null, { timeout: 15000 });
};

await page.goto(`${base}?mock=1`);
await page.evaluate(() => localStorage.clear());
await page.goto(`${base}?mock=1`);
await expectGuide("Create a demo agreement", "setup:", "first step points at New demo agreement");
await shot("01-setup");
// The link preview: what a chat or a social network shows when the demo's address is pasted.
{
  const og = await page.evaluate(async () => {
    const meta = (k) => document.querySelector(`meta[property="${k}"], meta[name="${k}"]`)?.getAttribute("content") ?? "";
    const img = new Image();
    img.src = "og.png"; // the file this build serves next to the page
    await img.decode().catch(() => {});
    return { title: meta("og:title"), description: meta("og:description"), url: meta("og:url"), image: meta("og:image"), card: meta("twitter:card"), served: `${img.naturalWidth}x${img.naturalHeight}` };
  });
  expect(
    og.title.length > 0 && og.description.length > 0 && og.url === HOSTED && og.image === `${HOSTED}og.png` && og.card === "summary_large_image",
    `link preview: the page gives chats and social networks a title, a description, its address and a picture (got ${og.card || "no card"}, ${og.image || "no picture"})`,
  );
  expect(og.served === "1200x630", `link preview: this build serves that picture, 1200×630 (got ${og.served})`);
}

await click('.overlay [data-act="setup"]');
await page.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
await page.waitForSelector('.mod[data-module="inventory"]');
await expectGuide("The client accepts the terms", "accept:", "after setup, the client accepts");
expect(await page.locator("#client .seal.seal-simulated", { hasText: "Genuine contract check" }).isVisible(), "the accept card shows the code seal, labelled simulated in the mock");
{
  const terms = await page.locator("#client .terms-plain").innerText();
  expect(/inventory/.test(terms) && /reports/.test(terms) && /Pay in/.test(terms) && /silence pays/.test(terms), "the accept card lists the terms in plain words");
}
expect(!(await page.locator(".explainer").isVisible()), "the tour takes the explainer's place");
await page.locator('#guide [data-guide="hide"]').click();
expect(!(await page.locator("#guide").isVisible()) && (await page.locator(".explainer").isVisible()), "Hide puts the one-line explainer back");
expect((await page.locator(".explainer").innerText()).includes("Active → Grace → Read-only"), "explainer names the three states");
expect((await page.evaluate(() => document.querySelectorAll(".guide-target").length)) === 0, "a hidden tour highlights nothing");
await page.locator('.tb-right [data-guide="toggle"]').click();
await expectGuide("The client accepts the terms", "accept:", "Guide brings the tour back at the same step");
await shot("02-proposed");

await click('[data-act="accept"]');
await idle();
expect((await page.evaluate(() => window.__ptr.snap().accepted)) === true, "client accepted");
expect(await page.locator("#seal").waitFor({ state: "detached", timeout: 5000 }).then(() => true, () => false), "the seal and the plain terms go away once accepted");
expect(await page.locator(".bill-acts .signs-as", { hasText: "signs as Client" }).first().isVisible(), "client actions say 'signs as Client'");
await expectGuide("The client pays for Reports", "deposit:1", "after accepting, deposit for Reports");
await shot("03-accepted");

// Reports: deposit, deliver, approve → Perpetual
await click('[data-act="deposit"][data-index="1"]');
await idle();
await expectGuide("The vendor delivers Reports", "deliver:1", "after the deposit, the vendor delivers");
expect(await page.locator('.ms[data-ms="1"] .signs-as', { hasText: "signs as Vendor" }).isVisible(), "vendor actions say 'signs as Vendor'");
await click('[data-act="deliver"][data-index="1"]');
await page.waitForSelector("dialog[open]");
expect(await page.locator("#dlg-file-btn", { hasText: "Choose file" }).isVisible(), "file picker is a 'Choose file' button");
expect(((await page.locator('dialog input[type="file"]').boundingBox())?.width ?? 0) <= 1, "native file input is hidden");
await shot("04-deliver-dialog", 300);
await click('dialog [type="submit"]');
await idle();
expect(await page.locator('[data-act="release"][data-index="1"]', { hasText: "Release payment (after review)" }).isVisible(), "release button says 'Release payment (after review)'");
expect(await page.locator('[data-act="settle"][data-index="1"]', { hasText: "Split by agreement (both sign)" }).isVisible(), "settle button says 'Split by agreement (both sign)'");
expect(await page.locator('.ms[data-ms="1"] .help').isVisible(), "helper text is visible, not only a tooltip");
expect(/client approves this delivery/.test(await page.locator('.ms[data-ms="1"] .next').innerText()), "vendor card shows the next step");
// Before the review window ends the contract would refuse (TooEarly): the button says so instead.
expect(await page.locator('[data-act="release"][data-index="1"]').isDisabled(), "release is off while the review window is open");
expect(/opens in/.test(await page.locator('.ms[data-ms="1"] .btn-wait').innerText()), "release shows when it opens");
await expectGuide("The client approves the delivery", "approve:1", "after delivery, the client approves");
await shot("05-too-early", 1500);
await click('[data-act="approve"][data-index="1"]');
await page.waitForSelector("dialog[open]");
await click('dialog [type="submit"]');
await idle();
expect((await accessOf("reports")) === "Perpetual", "reports is Perpetual after approval");
expect((await page.evaluate(() => window.__ptr.snap().access.reports.source)) === "chain", "access is read through the SDK (source: chain)");

// Inventory left unpaid: Active → Grace → ReadOnly on a fast clock
expect((await accessOf("inventory")) === "Active", "inventory Active before due");
await expectGuide("Reports is yours for good. Now don't pay Inventory", "#mod-inventory", "after approval, leave Inventory unpaid");
await shot("06-perpetual");
await clock(100);
expect((await accessOf("inventory")) === "Grace", "inventory Grace after due");
await expectGuide("Grace: it still works, with a warning", "#mod-inventory", "grace explained");
await shot("07-grace");
await clock(100);
expect((await accessOf("inventory")) === "ReadOnly", "inventory ReadOnly after grace");
await expectGuide("Read-only: nothing is deleted. Now pay it", "deposit:0", "read-only: pay inventory");
{
  // The tour scrolls the client pane itself: the button it rings must be on screen at 1440x900.
  await page.waitForTimeout(1200);
  const r = await page.evaluate(() => {
    const b = document.querySelector(".guide-target")?.getBoundingClientRect();
    const p = document.querySelector(".guide-target")?.closest(".pane")?.getBoundingClientRect();
    const m = document.querySelector("#mod-inventory")?.getBoundingClientRect();
    return b && p && m ? { bt: b.top, bb: b.bottom, pt: p.top, pb: p.bottom, mt: m.top } : null;
  });
  expect(!!r && r.bt >= r.pt && r.bb <= r.pb, `the ringed Deposit button is inside the visible pane at 1440x900 (${JSON.stringify(r)})`);
}
const add = page.locator('[data-erp="add-item"]');
expect(await add.isDisabled(), "add item disabled when read-only");
expect((await add.getAttribute("title")) === "Locked until paid" && (await add.getAttribute("aria-label")) === "Locked until paid", "disabled Add item says 'Locked until paid'");
expect(!(await page.locator('[data-erp="export-inventory"]').isDisabled()), "export still enabled when read-only");
await shot("08-readonly");

// Pay: deposit restores access with a green banner for 6 s
await click('[data-act="deposit"][data-index="0"]');
await idle();
expect((await accessOf("inventory")) === "Active", "deposit restores inventory to Active");
await expectGuide("Paid: editing is back. Now a disagreement", "deliver:0", "after paying, the vendor delivers inventory");
await page.waitForSelector("#mod-inventory .b-paid", { timeout: 3000 });
expect((await page.locator("#mod-inventory .b-paid").innerText()).includes("Paid: editing is back, nothing was lost."), "green 'Paid: editing is back' banner");
await shot("09-paid-back", 600);
await page.waitForTimeout(6200);
expect((await page.locator("#mod-inventory .b-paid").count()) === 0, "the green banner goes away after 6 s");

// The demo agreement names a mediator.
expect(/Mediator\s+G\S+\s+rules on disputes/.test(await page.locator(".deal-med").innerText()), "vendor summary names the mediator");
expect((await page.evaluate(() => !!window.__ptr.snap().parties.mediator)) === true, "the agreement names a mediator");

// Deliver, dispute, nobody settles and the mediator never rules: after 60 days the half split leaves the module read-only
await deliver(0);
expect((await page.locator(".med").count()) === 0, "no mediator panel before a dispute");
await expectGuide("The client disputes the delivery", "dispute:0", "after delivery, the client disputes");
await click('[data-act="dispute"][data-index="0"]');
await page.waitForSelector("dialog[open]");
const dTxt = await page.locator("dialog").innerText();
expect(/mediator named in the terms decides/.test(dTxt) && /after 60 days it is split in half and the module turns read-only/.test(dTxt), "dispute dialog: the mediator can decide, else half split after 60 days (the module turns read-only)");
await click('dialog [type="submit"]');
await idle();
const medBox = page.locator('.ms[data-ms="0"] .med');
expect(await medBox.isVisible(), "a disputed milestone shows the Mediator panel");
expect((await medBox.locator(".signs-as").innerText()) === "signs as Mediator", "mediator action says 'signs as Mediator'");
expect(/after 60 days it splits in half and the module turns read-only/.test(await medBox.innerText()), "mediator panel: without a ruling, half split after 60 days");
// The deposit is in, so the module is Active while the dispute is open: no text may say it "stays" read-only.
expect((await accessOf("inventory")) === "Active" && !/stays? read-only/.test(await page.locator("body").innerText()), "an open dispute leaves the module Active, and no text says it 'stays' read-only");
expect(await page.locator('[data-act="release"][data-index="0"]', { hasText: "Split in half (after 60 days)" }).isVisible(), "on a disputed milestone the release button says what it does: 'Split in half (after 60 days)'");
expect(/Disputed: the mediator can decide/.test(await page.locator(".bill-row").first().innerText()), "client billing says the mediator can decide");
// A dispute stops the review window (silence can't pay the vendor any more): the vendor's card stops counting it down.
const rvDisputed = await reviewField(0);
await expectGuide("The mediator decides", "mediate:0", "a dispute goes to the mediator");
await shot("10-disputed");
await click('[data-act="settle"][data-index="0"]');
await page.waitForSelector("dialog[open]");
await shot("11-split-dialog", 300);
await page.keyboard.press("Escape");
await clock(31 * 86400);
expect(await page.locator('[data-act="release"][data-index="0"]').isDisabled() && !(await msOf(0)).released, "with a mediator, 31 days aren't enough: release stays off");
expect(/60 days/.test(await page.locator('[data-act="release"][data-index="0"]').getAttribute("title")), "the disabled release says it opens 60 days after the dispute");
await clock(30 * 86400);
expect(!(await page.locator('[data-act="release"][data-index="0"]').isDisabled()) && /Anyone can split the deposit in half now/.test(await nextOf(0)), "60 days after the dispute the split is on, and the vendor card says anyone can send it");
await expectGuide("No ruling in 60 days: the deposit splits in half", "release:0", "after the dispute period the tour points at the half split, not at the mediator");
{
  // The dispute period is over: a countdown stopped at 0:00 says nothing, so both sides read what can happen now.
  const row = (await billOf(0)).replace(/\s+/g, " ");
  const vs = (await page.locator('.ms[data-ms="0"] .ms-status').innerText()).replace(/\s+/g, " ");
  const said = /No ruling in 60 days: anyone can split the deposit in half/;
  expect(said.test(row) && said.test(vs) && !/split in \d/.test(row + vs), `after the dispute period, the client's row and the vendor's status say anyone can split the deposit, with no countdown left at zero (client's row: "${row}")`);
}
await click('[data-act="release"][data-index="0"]');
await idle();
expect(/Anyone\s+Split inventory in half\s/.test(await firstLog()), "the log calls it a half split, not a release of the payment");
const ms0 = await msOf(0);
expect(ms0.released && ms0.paid === "1500000000" && ms0.forced && !ms0.mediated, "with a mediator, the dispute splits half-and-half after 60 days (split_by_timeout)");
expect((await accessOf("inventory")) === "ReadOnly", "forced split leaves inventory read-only (half paid isn't paid)");
expect((await page.locator('.ms[data-ms="0"] .status-label').innerText()) === "Split in half after 60 days (module read-only)", "vendor sees 'Split in half after 60 days (module read-only)'");
expect(/split in half after a dispute nobody settled or ruled on/.test(await page.locator("#mod-inventory .b-ro").innerText()), "client banner explains the forced split");
expect((await add.getAttribute("title")) === "Locked: the payment was split in half", "Add item explains the forced-split lock");
expect((await medBox.count()) === 0, "the mediator panel goes away once the milestone is closed");
{
  const rvClosed = await reviewField(0);
  expect(rvDisputed === "Stopped by the dispute" && rvClosed === "Stopped by the dispute", `a disputed milestone's Review window says the dispute stopped it, open or closed, instead of a time left (it said "${rvDisputed}", then "${rvClosed}")`);
}
await expectGuide("That's the whole deal", null, "every milestone closed: the closing card");
expect(/split in half and the module turned read-only/.test(await page.locator("#guide").innerText()), "the closing card says the module turned read-only with the forced split");
{
  // The tour ends with somewhere to go: the source, and the real case in this same page.
  const links = await page.evaluate(() => [...document.querySelectorAll("#guide .guide-links a")].map((a) => ({ href: a.getAttribute("href"), target: a.target, rel: a.rel })));
  expect(links.some((l) => l.href === REPO) && links.some((l) => l.href === `?id=${CONGRESS}`) && links.every((l) => l.target === "_blank" && /noopener/.test(l.rel)), `the closing card links to the repository and to the real case on testnet (${links.map((l) => l.href).join(", ")})`);
}
await shot("12-forced-split-readonly");

// Narrow screen: billing right under the module chips, SKU and Metal hidden
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(300);
const yBill = (await page.locator("#billing").boundingBox()).y;
const yInv = (await page.locator("#mod-inventory").boundingBox()).y;
expect(yBill < yInv, "mobile: the billing card comes before the modules");
expect(!(await page.locator("#mod-inventory th.c-sku").isVisible()) && !(await page.locator("#mod-inventory th.c-metal").isVisible()), "mobile: SKU and Metal columns hidden");
await page.screenshot({ path: `${out}/13-mobile.png`, fullPage: true });
console.log("shot 13-mobile");
{
  const cut = await menuCutAt(page);
  expect(cut.length === 0, `narrow windows: the More menu opens inside the window from 340 to 1000 px wide, sampled every 12 px${cut.length ? ` (cut at ${cut.join(", ")})` : ""}`);
}
await page.setViewportSize({ width: 1440, height: 900 });

// The mediator rules: any split, signed by the mediator alone; the restriction lifts
await newAgreement();
{
  // accept restates the mediator: a client who read "no mediator" can't accept terms that name one
  const err = await page.evaluate(async () => {
    const s = window.__ptr.snap();
    try { await window.__ptr.chain.invoke(s.contractId, { fn: "accept" }, { ...s, parties: { ...s.parties, mediator: null } }, () => {}); return "accepted"; } catch (e) { return e.errorName; }
  });
  expect(err === "TermsMismatch", "accept restating a different mediator fails with TermsMismatch");
}
expect(/the mediator \(G.+, who decides a dispute\)/.test(await page.locator(".accept").innerText()), "accept text says the client restates the mediator");
await click('[data-act="accept"]');
await idle();
await page.evaluate(() => window.__ptr.send({ fn: "mediate", index: 0, toVendor: 0n }));
expect(/Only a disputed delivery can be ruled on/.test(await firstLog()), "a ruling on a milestone that isn't disputed fails (NotDisputed)");
await click('[data-act="deposit"][data-index="0"]');
await idle();
await deliver(0);
await dispute(0);
await click('[data-act="mediate"][data-index="0"]');
await page.waitForSelector("dialog[open]");
expect((await page.locator('dialog input[name="v"]').inputValue()) === "150", "mediator dialog defaults to half (150 to the vendor)");
expect((await page.locator("#dlg-split").innerText()) === "Mediator decides: 150 to vendor, 150 back to client", "mediator dialog says 'Mediator decides: 150 to vendor, 150 back to client'");
await page.locator('dialog input[name="v"]').fill("200");
expect((await page.locator("#dlg-split").innerText()) === "Mediator decides: 200 to vendor, 100 back to client", "mediator dialog follows the amount");
await shot("19-mediator-dialog", 300);
await click('dialog [type="submit"]');
await idle();
const r0 = await msOf(0);
expect(r0.released && r0.mediated && !r0.forced && r0.paid === String(200n * U), "the ruling closes the milestone: 200 to the vendor, mediated");
const b0 = await balances();
expect(b0.vendor === String(200n * U) && b0.client === String(800n * U) && b0.contract === "0", "balances after the ruling: vendor 200, client 800 (100 back), contract 0");
const ruled = "Decided by the mediator: 200 PTRUSD to vendor, 100 back to client";
expect((await page.locator('.ms[data-ms="0"] .status-label').innerText()) === ruled, `vendor sees '${ruled}'`);
expect((await page.locator(".bill-row").first().innerText()).includes(ruled), "the client's billing shows the ruling too");
expect(/^[\s\S]*Mediator[\s\S]*Decide inventory dispute: 200 to vendor/.test(await firstLog()), "the log names the Mediator as the signer");
expect((await accessOf("inventory")) === "Active", "after a partial ruling inventory is Active, not Perpetual");
await clock(400); // past inventory's due date and grace: the ruling closed it, nothing is owed
expect((await accessOf("inventory")) === "Active", "the ruling lifts the restriction (still Active past due + grace)");
await shot("20-mediator-ruled");
// A full ruling for the vendor: the module is paid in full, so Perpetual
await click('[data-act="deposit"][data-index="1"]');
await idle();
await deliver(1);
await dispute(1);
// Mobile: the mediator panel fits a narrow screen
await page.setViewportSize({ width: 375, height: 812 });
await page.waitForTimeout(300);
const medM = page.locator('.ms[data-ms="1"] .med');
await medM.scrollIntoViewIfNeeded();
const mb = await medM.boundingBox();
const bb = await page.locator('.ms[data-ms="1"] [data-act="mediate"]').boundingBox();
expect(mb && bb && mb.x >= 0 && mb.x + mb.width <= 375 && bb.x + bb.width <= 375, "mobile: the mediator panel and its button fit the screen");
await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
await page.screenshot({ path: `${out}/21-mediator-mobile.png` });
console.log("shot 21-mediator-mobile");
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(300);
await mediate(1, 400);
const r1 = await msOf(1);
expect(r1.mediated && r1.paid === String(400n * U), "full ruling: 400 to the vendor");
expect((await accessOf("reports")) === "Perpetual", "a ruling that pays the vendor in full makes reports Perpetual");
expect((await page.locator('.ms[data-ms="1"] .status-label').innerText()) === "Decided by the mediator: 400 PTRUSD to vendor, 0 back to client", "full ruling label");
await shot("22-mediator-full-perpetual");

// No mediator in the terms: the 30-day half split, and nobody can rule
await newAgreement();
await page.evaluate(() => { const s = window.__ptr.snap(); window.__ptr.chain.agreements.get(s.contractId).parties.mediator = null; return window.__ptr.refresh(); });
expect(/No mediator/.test(await page.locator(".deal-med").innerText()), "an agreement without a mediator says 'No mediator'");
expect(/and the mediator \(none\)/.test(await page.locator(".accept").innerText()), "accept text: the mediator restated is none");
await click('[data-act="accept"]');
await idle();
expect((await page.evaluate(() => window.__ptr.snap().accepted)) === true, "accept restating no mediator works");
await click('[data-act="deposit"][data-index="0"]');
await idle();
await deliver(0);
await click('[data-act="dispute"][data-index="0"]');
await page.waitForSelector("dialog[open]");
expect(/30 days pass without a deal and it is split in half \(the module turns read-only\)/.test(await page.locator("dialog").innerText()), "dispute dialog without a mediator: 30 days");
await click('dialog [type="submit"]');
await idle();
expect((await page.locator(".med").count()) === 0, "no mediator: no Mediator panel on a dispute");
expect(await page.locator('[data-act="release"][data-index="0"]', { hasText: "Split in half (after 30 days)" }).isVisible(), "no mediator: the release button says 'Split in half (after 30 days)'");
await page.evaluate(() => window.__ptr.send({ fn: "mediate", index: 0, toVendor: 0n }));
expect(/names no mediator/.test(await firstLog()), "a ruling without a mediator fails (NoMediator)");
await clock(31 * 86400);
expect(/No deal in 30 days: anyone can split the deposit in half/.test(await billOf(0)), "no mediator: after 30 days the client's row says there was no deal, and that anyone can split the deposit");
await click('[data-act="release"][data-index="0"]');
await idle();
const n0 = await msOf(0);
expect(n0.released && n0.paid === "1500000000" && n0.forced && !n0.mediated, "dispute splits half-and-half after 30 days (split_by_timeout)");
expect((await accessOf("inventory")) === "ReadOnly", "no mediator: forced split leaves inventory read-only");
expect((await page.locator('.ms[data-ms="0"] .status-label').innerText()) === "Split in half after 30 days (module read-only)", "vendor sees 'Split in half after 30 days (module read-only)'");
await shot("23-no-mediator-30d");

// Errors from the token and from the new contract rules
await newAgreement();
await clock(400); // past the inventory due date and its grace, before accepting
expect(await page.locator(".accept .bad", { hasText: "These terms expired" }).isVisible(), "expired terms are flagged before accepting");
await expectGuide("These terms ran out before the client accepted", "repropose:", "expired terms: the tour points at Propose the terms again");
{
  // The contract would refuse it (TermsExpired): the button says so instead of letting the click fail.
  const acc = page.locator('#client [data-act="accept"]');
  expect((await acc.isDisabled()) && /expired/.test((await acc.getAttribute("title")) ?? ""), "expired terms: Accept terms is off and says why");
}
await page.evaluate(() => window.__ptr.send({ fn: "accept" }));
expect(/These terms expired/.test(await firstLog()), "accept after due + grace fails with TermsExpired");
{
  // The vendor's side says it too ("the client accepts the terms" can't happen while the contract refuses them), and what it advises works.
  const overdue = await nextOf(0);
  const other = await nextOf(1);
  const deal = await page.locator(".deal-state").innerText();
  await click('[data-act="extend"][data-index="0"]');
  await dlgSubmit();
  const again = !(await page.locator('#client [data-act="accept"]').isDisabled()) && (await page.locator(".accept .bad").count()) === 0 && /client accepts the terms/.test(await nextOf(0));
  expect(
    /^Terms expired: this due date and its grace passed/.test(overdue) && /Extend the due date/.test(overdue) && /^Terms expired: another milestone's due date and grace passed/.test(other) && /expired before the client accepted/.test(deal) && again,
    `expired terms: the vendor's console says the terms expired and what to do, on the overdue milestone and on the other one, and a later due date makes them acceptable again (it said "${overdue}")`,
  );
  await clock(700); // past the new due date (10 minutes later) and its grace: expired again, for Propose the terms again
}
// Propose again: a fresh agreement, with no question asked.
const expiredId = await page.evaluate(() => window.__ptr.snap().contractId);
await click('[data-act="repropose"]');
await page.waitForFunction((old) => window.__ptr.snap() && window.__ptr.snap().contractId !== old && !window.__ptr.snap().accepted && !document.querySelector("#overlay:not([hidden])"), expiredId, { timeout: 15000 });
await expectGuide("The client accepts the terms", "accept:", "after proposing again, the tour is back at Accept terms");
// Silence pays: delivered, deposited, nobody disputes inside the 90 s review window.
await click('[data-act="accept"]');
await idle();
await click('[data-act="deposit"][data-index="1"]');
await idle();
await deliver(1);
await click('[data-act="approve"][data-index="1"]');
await dlgSubmit();
await clock(160);
await click('[data-act="deposit"][data-index="0"]');
await idle();
await deliver(0);
await expectGuide("The client disputes the delivery", "dispute:0", "inside the review window the tour asks for the dispute");
const disputeBtn = page.locator('#billing [data-act="dispute"][data-index="0"]');
const disputeInWindow = await disputeBtn.isVisible();
await clock(100);
await expectGuide("The review window ended in silence", "release:0", "after the review window the tour points at Release payment");
// The contract answers TooLate from the end of the review window on: a button that can't work isn't offered.
expect(disputeInWindow && (await disputeBtn.count()) === 0 && (await page.locator('#billing [data-act="approve"][data-index="0"]').isVisible()), "the client's row offers Dispute inside the review window and drops it once the window is over; Approve delivery stays");
await click('[data-act="release"][data-index="0"]');
await idle();
await expectGuide("That's the whole deal", null, "a silent release ends the tour");

// Work delivered after its deadline never restricts the module (lib.rs, access): a half split forced over it restricts nothing, and no text may say it does.
await newAgreement();
await click('[data-act="accept"]');
await idle();
await click('[data-act="deposit"][data-index="1"]');
await idle();
await deliver(1);
await click('[data-act="approve"][data-index="1"]');
await dlgSubmit();
await click('[data-act="deposit"][data-index="0"]');
await idle();
await clock(2 * 86400 + 60); // past inventory's delivery deadline (2 days)
await deliver(0);
{
  const unrestricted = /late, so the module stay(s|ed) unrestricted/;
  const isLate = /Late/.test(await page.locator('.ms[data-ms="0"] .f', { hasText: "On time" }).locator("dd").innerText());
  await click('[data-act="dispute"][data-index="0"]');
  await page.waitForSelector("dialog[open]");
  const dlg = await page.locator("dialog").innerText();
  await click('dialog [type="submit"]');
  await idle();
  const open = [dlg, await nextOf(0), await page.locator('.ms[data-ms="0"] .med').innerText(), await page.locator("#guide").innerText()];
  expect(isLate && open.every((t) => unrestricted.test(t) && !/read-only/.test(t)), `a dispute over a late delivery: the dialog, the vendor's next step, the mediator's panel and the tour say the module stays unrestricted, and none says read-only (next step: "${open[1]}")`);
  await clock(61 * 86400);
  const over = [await nextOf(0), await page.locator("#guide").innerText()];
  await click('[data-act="release"][data-index="0"]');
  await idle();
  const ms = await msOf(0);
  const label = await page.locator('.ms[data-ms="0"] .status-label').innerText();
  const end = await page.locator("#guide").innerText();
  expect(
    ms.forced && (await accessOf("inventory")) === "Active" && label === "Split in half after 60 days (delivered late: module not restricted)" && (await billOf(0)).includes(label) &&
      over.every((t) => unrestricted.test(t) && !/read-only/.test(t)) && unrestricted.test(end) && !/turned read-only/.test(end),
    `a half split forced over a late delivery leaves the module Active, and the label, the next step and the tour say so instead of read-only (label: "${label}")`,
  );
}

// Paying late doesn't reopen a review (lib.rs, review_ends): the vendor card says what a deposit made now gets.
await newAgreement();
await click('[data-act="accept"]');
await idle();
await deliver(0);
const inGrace = /The review starts then/.test(await nextOf(0)) && /not started/.test(await reviewField(0));
await clock(160); // past inventory's due date (90 s) and grace (60 s): the window counts from the end of grace
expect(inGrace && /review window is already running: paying late doesn't restart it/.test(await nextOf(0)) && /left/.test(await reviewField(0)), "a delivery waiting for its deposit: inside the grace period the review starts with the deposit; after it, the window is already running");
expect(/review window is already running: paying late doesn't restart it\.\s*\d+:\d\d left/.test(await billOf(0)), "the client's row says it too, next to the Deposit button: the review window is already running, with the time left");
await clock(100); // past due + grace + review (90 s)
const overText = /review window of this delivery is over: a deposit made now goes to the vendor without a new review/.test(await nextOf(0)) && /^Ended/.test(await reviewField(0));
expect(/review window of this delivery is over: a deposit made now goes to the vendor without a new review/.test(await billOf(0)), "once that window is over, the client's row says a deposit made now gets no new review");
await click('[data-act="deposit"][data-index="0"]');
await idle();
const releaseOn = !(await page.locator('[data-act="release"][data-index="0"]').isDisabled());
expect((await page.locator('#billing [data-act="dispute"]').count()) === 0 && (await page.locator('#billing [data-act="approve"][data-index="0"]').isVisible()), "a deposit made after the review window: the client's row offers Approve delivery, not a Dispute the contract would refuse");
await page.evaluate(() => window.__ptr.send({ fn: "dispute", index: 0 }));
expect(overText && releaseOn && /too late to dispute/.test(await firstLog()), "after due + grace + review the vendor card says a deposit gets no new review, and the rules agree: release is on at once and a dispute is too late");
await newAgreement();
await click('[data-act="accept"]');
await idle();
await page.evaluate(() => {
  const s = window.__ptr.snap();
  window.__ptr.chain.agreements.get(s.contractId).balances.set(s.parties.client, 0n);
});
await click('[data-act="deposit"][data-index="0"]');
await idle();
expect(/Not enough PTRUSD in this account/.test(await firstLog()), "deposit without balance: 'Not enough PTRUSD in this account'");

// A congress-like agreement (stream, support) opened by ID: generic module cards, view only
await page.evaluate(() => window.__ptr.open(window.__ptr.seedCongress()));
await page.waitForFunction(() => window.__ptr.snap()?.modules.includes("stream"), null, { timeout: 5000 });
expect((await page.locator(".mod.generic").count()) === 2 && (await page.locator("#mod-inventory").count()) === 0, "unknown modules get generic cards, no shop tables");
expect((await accessOf("stream")) === "Perpetual" && (await accessOf("support")) === "ReadOnly", "congress case: stream Perpetual, support ReadOnly");
expect(/No mediator/.test(await page.locator(".deal-med").innerText()), "congress case (no mediator) renders with 'No mediator'");
expect(await page.locator('[data-act="mine"]').isVisible(), "an agreement opened by ID offers 'Back to my agreement'");
expect(/a deposit made now goes to the vendor without a new review/.test(await nextOf(1)) && /^Ended/.test(await reviewField(1)), "congress case: support was delivered and never paid, so a deposit now gets no new review");
expect(/a deposit made now goes to the vendor without a new review/.test(await billOf(1)), "congress case: the client's row for support says the same");
expect(await page.locator('[data-act="approve"], [data-act="deposit"]').first().isDisabled({ timeout: 2000 }).catch(() => true), "opened by ID: client actions are view only");
await page.evaluate(() => document.querySelectorAll(".toast").forEach((t) => t.remove()));
await shot("14-congress-by-id", 300);
await click('[data-act="mine"]');
await page.waitForFunction(() => window.__ptr.snap()?.modules.includes("inventory"), null, { timeout: 5000 });
expect(true, "back to my own agreement");

// The activity log merges what another tab wrote
await page.evaluate(() => {
  const k = "paid-to-run-demo:log:mock";
  const other = JSON.parse(localStorage.getItem(k) ?? "[]");
  other.unshift({ id: 1, at: Date.now() + 1000, actor: "Client", label: "From another tab", status: "confirmed", hash: "ab".repeat(32) });
  localStorage.setItem(k, JSON.stringify(other));
});
await click('[data-act="deposit"][data-index="1"]'); // fails (no balance) but saves the log
await idle();
const stored = await page.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:log:mock")).map((e) => e.label));
expect(stored.includes("From another tab") && stored.some((l) => /Deposit 400/.test(l)), "saving the log keeps another tab's entries");

// The same case straight from a URL: ?mock=1&preset=congress
await page.goto(`${base}?mock=1&preset=congress`);
await page.waitForFunction(() => window.__ptr.snap()?.modules.includes("support"), null, { timeout: 5000 });
expect((await accessOf("support")) === "ReadOnly" && (await page.locator(".mod.generic").count()) === 2, "?mock=1&preset=congress opens the congress-like agreement");
await shot("18-congress-preset");
// The same page on a small phone: a title, its amount and the access chip don't fit one row, and the page must not grow sideways for them.
{
  const wide = [];
  for (const width of [375, 360]) {
    await page.setViewportSize({ width, height: 812 });
    await page.waitForTimeout(200);
    const w = await page.evaluate(() => document.documentElement.scrollWidth);
    if (w > width) wide.push(`${w} px at ${width}`);
  }
  expect(wide.length === 0, `congress case on a small phone: the page doesn't scroll sideways at 360 and 375 px${wide.length ? ` (it is ${wide.join(", ")})` : ""}`);
  await page.screenshot({ path: `${out}/18b-congress-360.png`, fullPage: true });
  console.log("shot 18b-congress-360");
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.waitForTimeout(200);
}

// A laptop window (1366x768): the client pane is shorter than the accept card.
{
  const lp = await browser.newPage({ viewport: { width: 1366, height: 768 }, deviceScaleFactor: 1 });
  lp.on("pageerror", (e) => errors.push(String(e)));
  lp.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const lpIdle = () => lp.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
  const lpAct = async (sel, dlg = false) => {
    await lp.locator(sel).first().click();
    if (dlg) { await lp.waitForSelector("dialog[open]"); await lp.locator('dialog [type="submit"]').click(); }
    await lpIdle();
  };
  /** Where `sel` is inside the client pane, and whether anything is painted over its middle. */
  const inPane = (sel) => lp.evaluate((sel) => {
    const el = document.querySelector(sel);
    const r = el.getBoundingClientRect();
    const p = document.querySelector("#client").getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), paneTop: Math.round(p.top), paneBottom: Math.round(p.bottom), inside: r.top >= p.top && r.bottom <= p.bottom, clear: !!top && (top === el || el.contains(top)) };
  }, sel);
  await lp.goto(`${base}?mock=1`);
  await lp.locator('.overlay [data-act="setup"]').click();
  await lp.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
  {
    // The "deployed" toast shows right when the Accept button is the next click: it must not sit on the panes.
    const t = await lp.evaluate(() => {
      const r = document.querySelector(".toast")?.getBoundingClientRect();
      const p = document.querySelector("#client").getBoundingClientRect();
      return r ? { toastTop: Math.round(r.top), paneBottom: Math.round(p.bottom) } : null;
    });
    expect(!!t && t.toastTop >= t.paneBottom, `laptop window: a toast sits over the activity strip, below the panes (${JSON.stringify(t)})`);
  }
  await lp.waitForTimeout(1200); // the tour's smooth scroll
  {
    const b = await inPane('#client [data-act="accept"]');
    const s = await inPane("#seal");
    expect(b.inside && b.clear && s.inside, `laptop window: at the accept step the seal and the ringed Accept terms button are both in view (button ${JSON.stringify(b)})`);
  }
  await lpAct('[data-act="accept"]');
  await lpAct('[data-act="deposit"][data-index="1"]');
  await lpAct('[data-act="deliver"][data-index="1"]', true);
  await lpAct('[data-act="approve"][data-index="1"]', true);
  await lp.waitForSelector("#mod-inventory.guide-target");
  await lp.waitForTimeout(1200);
  {
    // The tour rings the whole Inventory card: scrolled up, the card passes under the pane's sticky header, not over it.
    const over = await lp.evaluate(() => {
      const pane = document.querySelector("#client");
      pane.scrollTop += 120;
      const h = document.querySelector(".erp-head").getBoundingClientRect();
      const m = document.querySelector("#mod-inventory").getBoundingClientRect();
      const el = document.elementFromPoint(m.left + 40, h.top + h.height / 2);
      return { covered: m.top < h.bottom && m.bottom > h.top, header: !!el?.closest(".erp-head") };
    });
    expect(over.covered && over.header, `laptop window: the pane's sticky header stays above the ringed module (${JSON.stringify(over)})`);
  }
  // Expired terms: the one button that works is in view too.
  await lp.locator('.tb-right [data-act="setup"]').click();
  await lp.locator('dialog [type="submit"]').click();
  await lp.waitForFunction(() => window.__ptr.snap() && !window.__ptr.snap().accepted && !document.querySelector("#overlay:not([hidden])"), null, { timeout: 15000 });
  await lp.evaluate(() => { window.__ptr.chain.advance(400); return window.__ptr.refresh(); });
  await lp.waitForSelector('[data-act="repropose"].guide-target');
  await lp.waitForTimeout(1200);
  {
    // Scrolled back to the seal, as someone reading the card from its top would have it.
    await lp.evaluate(() => document.querySelector("#client .accept").scrollIntoView({ block: "start" }));
    const r = await inPane('#client [data-act="repropose"]');
    expect(r.inside && r.clear, `laptop window: with expired terms, reading the card from its top keeps Propose the terms again in view (${JSON.stringify(r)})`);
  }
  // More: the way from the demo to the source.
  await lp.locator(".tb-more > summary").click();
  const gh = lp.locator(`.tb-menu a[href="${REPO}"]`);
  expect((await gh.count()) === 1 && (await gh.isVisible()) && (await gh.getAttribute("target")) === "_blank" && /noopener/.test((await gh.getAttribute("rel")) ?? ""), "More links to the source on GitHub, in a new tab");
  await lp.close();
}

// A phone (375x667): the page is one long column, so the tour card and the button it rings can't share the screen.
{
  const ph = await browser.newPage({ viewport: { width: 375, height: 667 }, deviceScaleFactor: 1 });
  ph.on("pageerror", (e) => errors.push(String(e)));
  ph.on("console", (m) => m.type() === "error" && errors.push(m.text()));
  const phIdle = () => ph.waitForFunction(() => !document.querySelector(".btn.is-busy"), null, { timeout: 15000 });
  const phAct = async (sel, dlg = false) => {
    await ph.locator(sel).first().click();
    if (dlg) { await ph.waitForSelector("dialog[open]"); await ph.locator('dialog [type="submit"]').click(); }
    await phIdle();
    await ph.waitForTimeout(1200); // the tour's smooth scroll
  };
  /** Where the tour card is in the window. */
  const cardAt = () => ph.evaluate(() => {
    const r = document.querySelector("#guide:not([hidden]) .guide-card")?.getBoundingClientRect();
    return r ? { title: document.querySelector("#guide h3")?.textContent, top: Math.round(r.top), bottom: Math.round(r.bottom), window: innerHeight } : null;
  });
  const cardSeen = (c) => !!c && c.top >= 0 && c.top < c.window / 2;
  /** Where `sel` is in the window, and whether anything is painted over its middle (the pane's header sticks to the top). */
  const seen = (sel) => ph.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) return { inside: false, clear: false };
    const r = el.getBoundingClientRect();
    const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { top: Math.round(r.top), bottom: Math.round(r.bottom), inside: r.top >= 0 && r.bottom <= innerHeight, clear: !!top && (top === el || el.contains(top)) };
  }, sel);
  /** The card's own way to the button it rings. */
  const showMe = async () => {
    const go = ph.locator('#guide [data-guide="go"]');
    const there = (await go.count()) === 1 && (await go.isVisible());
    if (there) await go.click();
    await ph.waitForTimeout(1200);
    return there;
  };
  await ph.goto(`${base}?mock=1`);
  await ph.locator('.overlay [data-act="setup"]').click();
  await ph.waitForSelector(".overlay", { state: "hidden", timeout: 15000 });
  await ph.waitForTimeout(1200);
  const atAccept = await cardAt();
  {
    // The smallest phones (320 px), while Inventory is editable: its table is at its widest, with an Edit button in every row.
    await ph.setViewportSize({ width: 320, height: 667 });
    await ph.waitForTimeout(300);
    const narrow = await ph.evaluate(() => new Promise((done) => {
      document.querySelector(".tb-more").open = true;
      requestAnimationFrame(() => {
        const r = document.querySelector(".tb-menu").getBoundingClientRect();
        document.querySelector(".tb-more").open = false;
        done({ page: document.documentElement.scrollWidth, left: Math.round(r.left), right: Math.round(r.right) });
      });
    }));
    expect(narrow.page <= 320 && narrow.left >= 0 && narrow.right <= 320, `small phone (320 px): the demo doesn't scroll sideways and the More menu opens inside the window (the page is ${narrow.page} px wide, the menu goes from ${narrow.left} to ${narrow.right})`);
    await ph.setViewportSize({ width: 375, height: 667 });
    await ph.waitForTimeout(300);
  }
  await phAct('#client [data-act="accept"]');
  const atDeposit = await cardAt();
  await phAct('#client [data-act="deposit"][data-index="1"]');
  const atDeliver = await cardAt();
  const went = await showMe();
  const far = await seen('#vendor [data-act="deliver"][data-index="1"]'); // the vendor's pane comes after the client's: about 2,000 px down
  await phAct('#vendor [data-act="deliver"][data-index="1"]', true);
  await phAct('#client [data-act="approve"][data-index="1"]', true);
  /** What the card's button says it goes to. */
  const goLabel = () => ph.evaluate(() => document.querySelector('#guide [data-guide="go"]')?.textContent ?? null);
  const goWait = await goLabel(); // "Nothing to click" here: the card rings the Inventory module, to be watched
  await ph.evaluate(() => { window.__ptr.chain.advance(200); return window.__ptr.refresh(); });
  await ph.waitForSelector('#client [data-act="deposit"][data-index="0"].guide-target');
  await ph.waitForTimeout(1200);
  const atPay = await cardAt();
  expect(
    cardSeen(atAccept) && cardSeen(atDeposit) && cardSeen(atDeliver) && cardSeen(atPay) && atDeposit.title === "The client pays for Reports" && atPay.title === "Read-only: nothing is deleted. Now pay it",
    `phone: at each new step the tour card comes back to the top of the window (${JSON.stringify([atAccept, atDeposit, atDeliver, atPay].map((c) => c && [c.top, c.bottom]))} in a ${atAccept?.window} px window)`,
  );
  const goPay = await goLabel();
  expect(goWait === "Show the module" && goPay === "Show me", `phone: the card's button names what it goes to: the module when the step has nothing to click, the button otherwise ("${goWait}" while waiting, "${goPay}" at the payment)`);
  await showMe();
  const under = await seen('#client [data-act="deposit"][data-index="0"]'); // above the read-only module: the pane's sticky header used to cover it
  const focused = await ph.evaluate(() => !!document.activeElement?.matches('#client [data-act="deposit"][data-index="0"]'));
  expect(went && far.inside && far.clear && under.inside && under.clear, `phone: Show me brings the ringed button into view, clear of the pane's sticky header, far down in the vendor's pane and above the read-only module (${JSON.stringify(far)}, ${JSON.stringify(under)})`);
  expect(focused, "phone: Show me also moves the keyboard focus to the ringed button, so Enter acts on it instead of on a button left above the window");
  {
    const lg = await ph.evaluate(() => {
      const li = document.querySelector("#log-list li");
      return { name: Math.round(li.querySelector(".lg-label").getBoundingClientRect().width), row: Math.round(li.getBoundingClientRect().width) };
    });
    expect(lg.name >= lg.row * 0.6, `phone: the activity list gives an action's name most of the row, not a 64 px column (${lg.name} of ${lg.row} px)`);
  }
  await ph.close();
}

expect(errors.length === 0, `no page errors ${errors.join(" | ")}`);
await browser.close();

// Testnet mode with no network (as in CI): setup and reads fail with a clear message, nothing hangs.
if (process.env.OFFLINE_CHECK !== "0") {
  const b2 = await chromium.launch();
  const ctx = await b2.newContext({ viewport: { width: 1440, height: 900 } });
  const p2 = await ctx.newPage();
  await p2.route(/stellar\.org|stellar\.expert/, (r) => r.abort("internetdisconnected"));
  await p2.goto(base);
  await p2.evaluate(() => localStorage.clear());
  await p2.goto(base);
  await p2.locator('.overlay [data-act="setup"]').click();
  await p2.waitForSelector(".setup-err", { timeout: 30000 });
  const err = await p2.locator(".setup-err").innerText();
  expect(/Can't reach Stellar testnet/.test(err), `testnet setup offline fails clearly: "${err}"`);
  const keys = await p2.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet") ?? "{}"));
  expect(!!keys.keys?.vendor && !!keys.keys?.client && !!keys.keys?.issuer && !!keys.keys?.mediator, "keys (vendor, client, issuer, mediator) were created and kept for a retry");
  expect((await p2.locator('.overlay [data-act="setup"]').innerText()) === "Retry setup", "failed setup offers 'Retry setup'");
  expect((await p2.locator("#try-mock").getAttribute("href")) === "?mock=1", "a failed testnet setup also offers the mock, for a visitor behind a firewall");
  await p2.screenshot({ path: `${out}/15-testnet-offline-setup.png` });
  console.log("shot 15-testnet-offline-setup");
  // A setup that stopped part-way before mediators existed: Resume keeps its keys, adds the mediator's and funds it.
  const old = {
    keys: { vendor: keys.keys.vendor, client: keys.keys.client, issuer: keys.keys.issuer },
    addresses: { vendor: keys.addresses.vendor, client: keys.addresses.client, issuer: keys.addresses.issuer },
    setup: { startedAt: 1, funded: true },
  };
  await p2.evaluate((s) => localStorage.setItem("paid-to-run-demo:testnet", JSON.stringify(s)), old);
  await p2.goto(base);
  expect((await p2.locator('.overlay [data-act="setup"]').innerText()) === "Resume setup", "an older part-way setup offers 'Resume setup'");
  await p2.locator('.overlay [data-act="setup"]').click();
  await p2.waitForSelector(".setup-err", { timeout: 30000 });
  const resumed = await p2.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet") ?? "{}"));
  expect(
    resumed.keys.vendor === old.keys.vendor && resumed.keys.client === old.keys.client && resumed.keys.issuer === old.keys.issuer && !!resumed.keys.mediator && resumed.setup.funded === false,
    "resume keeps the vendor, client and issuer keys, adds a mediator key and funds again",
  );
  await p2.close();

  // The client's own wallet instead of a test key. No extension here: the page says so and changes nothing.
  const pw = await ctx.newPage();
  await pw.route(/stellar\.org|stellar\.expert/, (r) => r.abort("internetdisconnected"));
  await pw.goto(base);
  await pw.evaluate(() => localStorage.clear());
  await pw.goto(base);
  expect(await pw.locator('.overlay [data-act="setup-wallet"]', { hasText: "Use my wallet as the client" }).isVisible(), "testnet setup offers 'Use my wallet as the client'");
  await pw.locator('.overlay [data-act="setup-wallet"]').click();
  await pw.waitForSelector(".toast", { timeout: 20000 });
  expect(/No Varial wallet answered/.test(await pw.locator(".toast").first().innerText()), "without a wallet extension the page says so");
  expect((await pw.evaluate(() => localStorage.getItem("paid-to-run-demo:testnet"))) === null && (await pw.locator(".setup-steps").count()) === 0, "a wallet that isn't there starts no setup and stores nothing");
  await pw.close();
  // With a signer standing in for the wallet: the client is that account and no client secret is created.
  const WALLET = "GBZXN7PIRZGNMHGA7MUUUF4GWPY5AYPV6LY4UV2GL6VJGIQRXFDNMADI";
  const pw2 = await ctx.newPage();
  await pw2.route(/stellar\.org|stellar\.expert/, (r) => r.abort("internetdisconnected"));
  await pw2.addInitScript((address) => {
    window.__ptrExternalSigner = { name: "Test signer", address: async () => address, signTransaction: async () => { throw new Error("offline"); } };
  }, WALLET);
  await pw2.goto(base);
  await pw2.evaluate(() => localStorage.clear());
  await pw2.goto(base);
  await pw2.locator('.overlay [data-act="setup-wallet"]').click();
  await pw2.waitForSelector(".setup-err", { timeout: 30000 });
  const ws = await pw2.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet") ?? "{}"));
  expect(ws.wallet?.address === WALLET && ws.addresses?.client === WALLET && !ws.keys?.client, "wallet setup: the client is the wallet's account and no client secret is created");
  expect(!!ws.keys?.vendor && !!ws.keys?.issuer && !!ws.keys?.mediator, "wallet setup: vendor, issuer and mediator stay on test keys");
  expect(/the client is your wallet/.test(await pw2.locator(".setup-steps li").first().innerText()), "wallet setup: the first step says the client is the wallet");
  expect((await pw2.locator('.overlay [data-act="setup"]').innerText()) === "Retry setup", "a failed wallet setup offers 'Retry setup'");
  await pw2.close();

  // ?id= never replaces the visitor's own agreement, and a hung RPC ends in a clear error.
  const OWN = "CAAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQC526";
  const OTHER = "CABAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAEAQCAIBAFNSZ";
  const p3 = await ctx.newPage();
  let rpcCalls = 0;
  await p3.route(/stellar\.org|stellar\.expert/, () => { rpcCalls++; }); // never answers: a hung RPC
  await p3.goto(base);
  await p3.evaluate(({ own, keys }) => localStorage.setItem("paid-to-run-demo:testnet", JSON.stringify({ ...keys, contractId: own })), { own: OWN, keys });
  const t0 = Date.now();
  await p3.goto(`${base}?id=${OTHER}`);
  expect((await p3.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet")).contractId)) === OWN, "?id= doesn't overwrite the visitor's own agreement");
  await p3.waitForSelector(".setup-h2", { timeout: 40000 });
  const waited = (Date.now() - t0) / 1000;
  expect((await p3.locator(".setup-h2").innerText()) === "Couldn't read the agreement", `hung RPC: "Couldn't read the agreement" after ${waited.toFixed(0)} s`);
  expect(/didn't answer/.test(await p3.locator(".setup-err").innerText()), "hung RPC: the error says the RPC didn't answer");
  const callsAtError = rpcCalls;
  await p3.waitForTimeout(6000);
  expect(rpcCalls > callsAtError, "polling keeps trying after a hung read");
  await p3.screenshot({ path: `${out}/16-testnet-hung-rpc.png` });
  console.log("shot 16-testnet-hung-rpc");
  await p3.locator('.overlay [data-act="setup"]').click();
  await p3.waitForSelector("dialog[open]", { timeout: 3000 });
  expect(/forgets the keys of your current agreement/.test(await p3.locator("dialog").innerText()), "New demo agreement on the error overlay asks before forgetting keys");
  await p3.locator("dialog [data-close]").click();
  expect((await p3.evaluate(() => JSON.parse(localStorage.getItem("paid-to-run-demo:testnet")).keys.vendor)) === keys.keys.vendor, "cancel keeps the keys");
  await p3.locator(".tb-more > summary").click();
  await p3.locator('.tb-menu [data-act="keys"]').click();
  expect((await p3.locator("dialog").innerText()).includes(OWN), "the Keys dialog shows the full ID of the visitor's own agreement");
  expect(/mediator\s+G[A-Z2-7]{55}/i.test(await p3.locator("dialog").innerText()), "the Keys dialog lists the mediator key");
  {
    // The bar has no mock clock here, so More wraps at other widths (most phones).
    const cut = await menuCutAt(p3);
    expect(cut.length === 0, `narrow windows, testnet mode: the More menu opens inside the window from 340 to 1000 px wide, sampled every 12 px${cut.length ? ` (cut at ${cut.join(", ")})` : ""}`);
  }
  await p3.close();

  // A contract that answers, but isn't an agreement: a plain message, not a raw HostError.
  const p4 = await ctx.newPage();
  await p4.route(/soroban-testnet\.stellar\.org/, async (r) => {
    const body = JSON.parse(r.request().postData() ?? "{}");
    const result = body.method === "simulateTransaction"
      ? { error: "HostError: Error(WasmVm, MissingValue)\n\nEvent log (newest first):\n   0: [Diagnostic Event] topics:[error, Error(WasmVm, MissingValue)], data:\"trying to invoke non-existent contract function\"", latestLedger: 100 }
      : { id: "x", sequence: 100, protocolVersion: "23", closeTime: String(Math.floor(Date.now() / 1000)) };
    await r.fulfill({ contentType: "application/json", body: JSON.stringify({ jsonrpc: "2.0", id: body.id, result }) });
  });
  await p4.route(/stellar\.expert|friendbot/, (r) => r.abort("internetdisconnected"));
  await p4.goto(`${base}?id=${OTHER}`);
  await p4.waitForSelector(".setup-err", { timeout: 20000 });
  expect(/isn't a paid-to-run agreement/.test(await p4.locator(".setup-err").innerText()), "a contract that isn't an agreement says so");
  await p4.screenshot({ path: `${out}/17-not-an-agreement.png` });
  console.log("shot 17-not-an-agreement");
  await b2.close();
}
