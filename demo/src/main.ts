import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/fraunces";
import "./style.css";

import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { POLL_MS, disputePeriod } from "./config";
import { writable } from "./access";
import { RPC_TIMEOUT_MS, TestnetChain, sourceRole, withTimeout, type Chain } from "./chain";
import { MockChain } from "./mock";
import { download, inventoryCsv, loadErp, nextSku, resetErp, salesCsv, saveErp, usd, type ErpData, type Item } from "./erp";
import { NotAgreementError, UncertainTxError, humanError } from "./errors";
import { assetCode, esc, fmtAmount, fmtDate, fmtLeft, parseAmount, setAsset, sha256Hex, short } from "./format";
import { LATE_SPLIT } from "./status";
import { clearState } from "./store";
import { connectWallet, type ExternalSigner } from "./wallet";
import type { AccessState, Action, Role, SetupStep, Snapshot, TxPhase } from "./types";
import { clientPane, logView, setupView, topbarInfo, vendorPane, type LogEntry, type ViewState } from "./views";
import { guideCard, guideStep } from "./guide";

/* ---------------------------------------------------------------- state */

const params = new URLSearchParams(location.search);
const MOCK = params.get("mock") === "1";
const chain: Chain = MOCK ? new MockChain() : new TestnetChain();
/** The wallet's own window is open, waiting for the visitor to share an account. */
let connecting = false;
const mock = MOCK ? (chain as MockChain) : null;
// The mock signs everything itself: there is nothing for a wallet to sign.
if (MOCK) document.querySelector("#tb-wallet")?.remove();

/**
 * An agreement opened by ID (`?id=` or "Open existing") lives in memory only:
 * it never replaces this visitor's own agreement or keys in localStorage.
 */
let openedId: string | null = null;
const urlId = params.get("id")?.trim().toUpperCase();
if (urlId && urlId !== chain.state.contractId) openedId = urlId;
const BAD_ID = "That isn't a valid contract ID: it starts with C and has 56 characters, with a checksum.";
if (mock && params.get("preset") === "congress") openedId = mock.seedCongress();

/** The agreement both panes show. */
const currentId = (): string | undefined => openedId ?? chain.state.contractId;

let snap: Snapshot | null = null;
let readError: string | null = null;
let busy: string | null = null;
let busyLabel = "";
let erp: ErpData = loadErp();
let setupSteps: SetupStep[] | null = null;
let setupError: string | null = null;
let settingUp = false;
const LOG_KEY = `paid-to-run-demo:log:${MOCK ? "mock" : "testnet"}`;
const LOG_MAX = 30;
function storedLog(): LogEntry[] {
  try {
    return (JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]") as LogEntry[]).filter((e) => e.status !== "pending");
  } catch {
    return [];
  }
}
/** Activity survives a reload (per browser); pending entries are dropped. */
let log: LogEntry[] = storedLog();
/** This tab's entries win over stored copies of the same id; the rest is merged in by time. */
function mergeLog(mine: LogEntry[], stored: LogEntry[]): LogEntry[] {
  const byId = new Map<number, LogEntry>(stored.map((e) => [e.id, e]));
  for (const e of mine) byId.set(e.id, e);
  return [...byId.values()].sort((a, b) => b.at - a.at).slice(0, LOG_MAX);
}
/** Other tabs write the same log: re-read and merge by id before saving, so none is lost. */
function saveLog(): void {
  log = mergeLog(log, storedLog());
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log.filter((e) => e.status !== "pending")));
  } catch {
    /* storage full or disabled: the log just won't persist */
  }
}
window.addEventListener("storage", (ev) => {
  if (ev.key !== LOG_KEY) return;
  log = mergeLog(log, storedLog());
  render();
});
/** Ids unique across tabs: time plus a random tail. */
const newLogId = () => Date.now() * 1000 + Math.floor(Math.random() * 1000);
let prevAccess: Record<string, AccessState> = {};
/** Module → when (ms) the green "Paid: editing is back" banner goes away. */
let paidBack: Record<string, number> = {};
const PAID_BACK_MS = 6000;

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** Whether this browser can sign as `role` for the open agreement. */
function canSign(role: Role): boolean {
  // The mock signs for its own agreement; one opened by ID has no keys here (Release works from any key).
  if (MOCK) return !openedId || role === "issuer";
  // The client may be the visitor's own wallet: it signs for the agreement that names its account.
  const wallet = chain.state.wallet;
  if (role === "client" && wallet) return !snap || snap.parties.client === wallet.address;
  const secret = chain.state.keys[role];
  if (!secret) return false;
  if (!snap || role === "issuer") return true;
  // The mediator signs only for the agreement that names its key.
  return Keypair.fromSecret(secret).publicKey() === snap.parties[role];
}

function viewState(): ViewState {
  return {
    chain,
    snap,
    now: chain.now(),
    busy,
    busyLabel,
    canSign,
    erp,
    readError,
    paidBack,
    foreign: !!openedId,
    hasOwn: !!chain.state.contractId && chain.state.contractId !== openedId,
  };
}

/* --------------------------------------------------------------- render */

function patch(el: HTMLElement, html: string): boolean {
  if ((el as HTMLElement & { _html?: string })._html === html) return false;
  (el as HTMLElement & { _html?: string })._html = html;
  el.innerHTML = html;
  return true;
}

function render(): void {
  // Every amount on screen carries the open agreement's own token code (the demo token's when nothing is open).
  setAsset(snap?.asset ?? null);
  const v = viewState();
  const hasAgreement = !!snap;
  document.body.classList.toggle("no-agreement", !hasAgreement);
  patch($("#tb-info"), topbarInfo(v));
  patch($("#vendor"), vendorPane(v));
  patch($("#client"), clientPane(v));
  patch($("#log-list"), logView(v, log));
  const overlay = $("#overlay");
  const id = currentId();
  const showSetup = !hasAgreement && (!id || settingUp || setupError !== null);
  overlay.hidden = !showSetup;
  if (showSetup) patch(overlay, setupView(v, setupSteps, setupError));
  else if (!hasAgreement && id) {
    overlay.hidden = false;
    const where = MOCK ? "the mock chain" : "testnet";
    patch(
      overlay,
      readError
        ? `<div class="setup"><h2 class="setup-h2">Couldn't read the agreement</h2><p class="lede">Agreement <code>${esc(short(id, 6, 6))}</code> on ${where}.</p><p class="setup-err">${esc(readError)}</p>${
            readError.includes("isn't a paid-to-run agreement") || readError === BAD_ID ? "" : `<p class="fine">Retrying every few seconds.</p>`
          }<div class="setup-actions">${
            openedId && chain.state.contractId ? `<button class="btn primary" data-act="mine">Back to my agreement</button>` : ""
          }<button class="btn ${openedId && chain.state.contractId ? "ghost" : "primary"}" data-act="setup">New demo agreement</button><button class="btn ghost" data-act="open">Open another</button></div></div>`
        : `<div class="setup"><p class="lede">Reading agreement ${esc(short(id, 6, 6))} from ${where}…</p></div>`,
    );
  }
  if (mock) patch($("#tb-clock"), clockView());
  renderGuide();
  flashChanges();
  tick();
}

/* ---------------------------------------------------------------- guide */

const GUIDE_KEY = "paid-to-run-demo:guide";
let guideHidden = localStorage.getItem(GUIDE_KEY) === "hidden";
let guideAt: string | null = null;
/**
 * Below 1000 px (style.css) the page is one long column that scrolls as a whole: the tour card is
 * at its top and the button it rings can be two screens down, so they can't both be in view.
 */
const ONE_COLUMN = window.matchMedia("(max-width: 1000px)");

/** The tour card, and a ring around the button it points at. */
function renderGuide(): void {
  const step = guideStep({ snap, now: chain.now(), mock: MOCK, foreign: !!openedId, settingUp });
  const box = $("#guide");
  document.querySelector(".tb-guide")?.classList.toggle("on", !guideHidden && !!step);
  document.querySelectorAll(".guide-target").forEach((el) => el.classList.remove("guide-target"));
  document.body.classList.toggle("guide-on", !!step && !guideHidden);
  if (!step || guideHidden) {
    box.hidden = true;
    guideAt = null;
    return;
  }
  box.hidden = false;
  patch(box, guideCard(step, busy ? busyLabel : null));
  const target = step.target ? document.querySelector<HTMLElement>(step.target) : null;
  if (target) target.classList.add("guide-target");
  // Bring the next button into view once per step, not on every poll.
  if (step.id !== guideAt) {
    guideAt = step.id;
    // One column: the step is read first, and the card's Show me button goes to what it rings (the
    // setup screen covers the window there, so its own button is already in view).
    if (ONE_COLUMN.matches && !target?.closest("#overlay")) {
      box.scrollIntoView({ block: "start", behavior: "smooth" });
      return;
    }
    // Accepting: show the whole card, seal first, rather than centering the button below it.
    const card = step.id === "accept" ? target?.closest<HTMLElement>(".accept") : null;
    // Waiting for grace, read-only and the payment: show the module changing, not just the next button.
    const mod = ["wait", "grace", "pay-inventory"].includes(step.id) ? document.querySelector<HTMLElement>("#mod-inventory") : null;
    if (card) card.scrollIntoView({ block: "start", behavior: "smooth" });
    else if (mod) showBoth(mod, target);
    // The first screen reads from its title down: in a short window, centering its button
    // would push the title out of sight, so scroll only as far as the button needs.
    else target?.scrollIntoView({ block: target.closest("#overlay") ? "nearest" : "center", behavior: "smooth" });
  }
}

/**
 * One column: scroll the page to what the tour rings. Each pane's header sticks to the top of the
 * window there, so the target goes in the middle of what is left below it, or right under it when
 * it is taller than that.
 */
function showRinged(): void {
  const target = document.querySelector<HTMLElement>(".guide-target");
  if (!target) return;
  const head = target.closest(".pane")?.querySelector<HTMLElement>(".pane-head, .erp-head");
  const taken = (head?.offsetHeight ?? 0) + 12;
  const r = target.getBoundingClientRect();
  const spare = Math.max(0, (window.innerHeight - taken - r.height) / 2);
  window.scrollTo({ top: Math.max(0, window.scrollY + r.top - taken - spare), behavior: "smooth" });
  // The keyboard goes along: the next Enter is for the ringed button, not for this one, now above the window.
  if (target.matches("button")) target.focus({ preventScroll: true });
}

/**
 * Scroll the pane so `top` starts near its top edge, unless that would leave
 * `button` below the visible area (a tall read-only card on a 900 px screen):
 * then the button wins and sits just above the bottom edge.
 */
function showBoth(top: HTMLElement, button: HTMLElement | null): void {
  const pane = top.closest<HTMLElement>(".pane");
  if (!pane || pane.scrollHeight <= pane.clientHeight) {
    top.scrollIntoView({ block: "start", behavior: "smooth" });
    if (button) setTimeout(() => button.scrollIntoView({ block: "nearest", behavior: "smooth" }), 450);
    return;
  }
  const box = pane.getBoundingClientRect();
  const margin = 12;
  // .mod keeps a scroll-margin for the pane's sticky header; honour it here too.
  const headroom = parseFloat(getComputedStyle(top).scrollMarginTop) || margin;
  let want = pane.scrollTop + top.getBoundingClientRect().top - box.top - headroom;
  if (button && pane.contains(button)) {
    const b = button.getBoundingClientRect();
    const bottom = pane.scrollTop + b.bottom - box.top + margin;
    if (bottom - want > pane.clientHeight) want = bottom - pane.clientHeight;
  }
  pane.scrollTo({ top: Math.max(0, want), behavior: "smooth" });
}

function setGuideHidden(hidden: boolean): void {
  guideHidden = hidden;
  try {
    if (hidden) localStorage.setItem(GUIDE_KEY, "hidden");
    else localStorage.removeItem(GUIDE_KEY);
  } catch {
    /* storage disabled: the choice lasts until reload */
  }
  guideAt = null;
  render();
}

/** One short pulse on a module whose access state just changed. */
let pulse: string[] = [];
function flashChanges(): void {
  for (const m of pulse) {
    document.querySelectorAll<HTMLElement>(`[data-module="${m}"]`).forEach((el) => {
      el.classList.remove("just-changed");
      void el.offsetWidth;
      el.classList.add("just-changed");
    });
  }
  pulse = [];
}

/** Compares a new snapshot with the last one: pulses, and the green banner when a module is paid back. */
function noteChanges(s: Snapshot): void {
  const prev = snap && snap.contractId === s.contractId ? snap : null;
  for (const m of s.modules) {
    const now = s.access[m]?.state;
    const before = prevAccess[m];
    if (before && before !== now) {
      pulse.push(m);
      // Only a deposit counts as "paid" (an extended due date or a missed delivery deadline also lifts the restriction).
      const paidNow = s.milestones.some((x, i) => x.terms.module === m && x.depositedAt !== 0 && prev?.milestones[i]?.depositedAt === 0);
      if ((before === "ReadOnly" || before === "Grace") && now === "Active" && paidNow) {
        paidBack[m] = Date.now() + PAID_BACK_MS;
        setTimeout(render, PAID_BACK_MS + 50);
      }
    }
    if (now !== "Active") delete paidBack[m];
    prevAccess[m] = now;
  }
}

/** Countdowns and "x s ago", every second, without re-rendering. */
function tick(): void {
  const now = chain.now();
  document.querySelectorAll<HTMLElement>(".cd").forEach((el) => {
    const left = Number(el.dataset.until) - now;
    // At 0:00 the chain hasn't flipped yet (the next read will): say so instead of a frozen 0:00.
    const zero = left <= 0 && el.dataset.zero;
    const t = zero ? el.dataset.zero! : fmtLeft(left);
    if (el.textContent !== t) el.textContent = t;
    el.parentElement?.classList.toggle("is-zero", !!zero);
  });
  document.querySelectorAll<HTMLElement>("[data-ago]").forEach((el) => {
    const s = Math.max(0, Math.round((Date.now() - Number(el.dataset.ago)) / 1000));
    el.textContent = s < 2 ? "just now" : `${s} s ago`;
  });
  if (mock) {
    const t = $("#mock-time");
    if (t) t.textContent = new Date(now * 1000).toLocaleTimeString("en-US", { hour12: false });
  }
}

function clockView(): string {
  const sp = mock!.speed;
  return `<div class="clock" role="group" aria-label="Mock clock">
    <span class="clock-t" title="Mock chain time (date: ${fmtDate(Math.floor(chain.now()))})"><i class="dot"></i><span id="mock-time"></span></span>
    ${[1, 10, 60].map((x) => `<button class="seg ${sp === x ? "on" : ""}" data-clock="speed" data-x="${x}" title="Clock speed">×${x}</button>`).join("")}
    <button class="seg" data-clock="adv" data-s="60" title="Jump the clock 1 minute forward">+1m</button>
    <button class="seg" data-clock="adv" data-s="86400" title="Jump the clock 1 day forward">+1d</button>
    <button class="seg" data-clock="adv" data-s="2678400" title="Jump 31 days: a dispute splits in half after 30 days (60 with a mediator)">+31d</button>
  </div>`;
}

/* -------------------------------------------------------------- polling */

let pollTimer: number | undefined;
/** Reads may overlap (a poll and a read after a transaction): only the newest one started is applied. */
let readSeq = 0;
let appliedSeq = 0;

async function refresh(): Promise<void> {
  const id = currentId();
  if (!id) {
    snap = null;
    render();
    return;
  }
  const seq = ++readSeq;
  if (!StrKey.isValidContract(id)) {
    readError = BAD_ID;
    render();
    return;
  }
  try {
    // A hung RPC can't freeze the page: the whole read gives up after 15 s and the poll goes on.
    const s = await withTimeout(chain.read(id), "the agreement read", RPC_TIMEOUT_MS);
    if (currentId() !== id || seq < appliedSeq) return;
    appliedSeq = seq;
    setAsset(s.asset);
    noteChanges(s);
    snap = s;
    readError = null;
  } catch (e) {
    if (currentId() !== id || seq < appliedSeq) return;
    readError = humanError(e);
    // Not an agreement: show the message instead of a stale view of something else.
    if (e instanceof NotAgreementError) snap = null;
  }
  render();
}

function schedulePoll(): void {
  clearTimeout(pollTimer);
  pollTimer = window.setTimeout(async () => {
    await refresh();
    schedulePoll();
  }, MOCK ? 1000 : POLL_MS);
}

/* --------------------------------------------------------------- toasts */

function toast(text: string, tone: "good" | "bad" | "info" = "info"): void {
  const el = document.createElement("div");
  el.className = `toast t-${tone}`;
  el.setAttribute("role", tone === "bad" ? "alert" : "status");
  el.textContent = text;
  $("#toasts").append(el);
  setTimeout(() => el.classList.add("out"), tone === "bad" ? 6500 : 4000);
  setTimeout(() => el.remove(), tone === "bad" ? 7000 : 4500);
}

/* -------------------------------------------------------------- actions */

const PHASE_LABEL: Record<TxPhase, string> = {
  simulating: "Simulating…",
  signing: "Signing…",
  wallet: "Approve it in your wallet…",
  sending: "Sending…",
  confirming: "Confirming…",
};

function describe(a: Action, s: Snapshot): { actor: string; label: string } {
  const mod = "index" in a ? s.milestones[a.index]?.terms.module ?? `#${a.index}` : "";
  const amt = "index" in a ? fmtAmount(s.milestones[a.index]?.terms.amount ?? 0n) : "";
  switch (a.fn) {
    case "accept":
      return { actor: "Client", label: "Accept terms" };
    case "deposit":
      return { actor: "Client", label: `Deposit ${amt} ${assetCode()} for ${mod}` };
    case "deliver":
      return { actor: "Vendor", label: `Deliver ${mod} (${a.hash.slice(0, 8)}…)` };
    case "approve":
      return { actor: "Client", label: `Approve ${mod} delivery ${a.hash.slice(0, 8)}…` };
    case "dispute":
      return { actor: "Client", label: `Dispute ${mod} delivery` };
    case "refund":
      return { actor: "Client", label: `Refund ${mod} deposit` };
    case "release":
      // On a disputed delivery the same call is the half split, not a payment in full.
      return { actor: "Anyone", label: s.milestones[a.index]?.disputedAt ? `Split ${mod} in half` : `Release ${mod} payment` };
    case "extend":
      return { actor: "Vendor", label: `Extend ${mod} due to ${fmtDate(a.newDue)}` };
    case "settle":
      return { actor: "Vendor + client", label: `Split ${mod} by agreement: ${fmtAmount(a.toVendor)} to vendor` };
    case "mediate":
      return { actor: "Mediator", label: `Decide ${mod} dispute: ${fmtAmount(a.toVendor)} to vendor` };
    case "withdraw":
      return { actor: "Anyone", label: `Withdraw what the ${a.to} is owed` };
  }
}

async function send(action: Action): Promise<boolean> {
  const id = currentId();
  if (busy || !snap || !id) return false;
  const src = sourceRole(action, canSign);
  if (!src) {
    toast("This browser doesn't hold the key that signs this.", "bad");
    return false;
  }
  busy = "index" in action ? `${action.fn}:${action.index}` : action.fn === "withdraw" ? `withdraw-${action.to}` : action.fn;
  busyLabel = PHASE_LABEL.simulating;
  const d = describe(action, snap);
  const entry: LogEntry = { id: newLogId(), at: Date.now(), actor: d.actor, label: d.label, status: "pending", phase: PHASE_LABEL.simulating };
  log.unshift(entry);
  log.splice(LOG_MAX);
  render();
  try {
    const r = await chain.invoke(id, action, snap, (p) => {
      busyLabel = PHASE_LABEL[p];
      entry.phase = PHASE_LABEL[p];
      render();
    });
    entry.status = "confirmed";
    entry.hash = r.hash;
    return true;
  } catch (e) {
    entry.status = e instanceof UncertainTxError ? "unknown" : "failed";
    if (e instanceof UncertainTxError) entry.hash = e.hash;
    entry.error = humanError(e);
    toast(entry.error, "bad");
    return false;
  } finally {
    busy = null;
    busyLabel = "";
    saveLog();
    await refresh();
  }
}

/* -------------------------------------------------------------- dialogs */

interface DialogOpts {
  title: string;
  body: string;
  submit: string;
  danger?: boolean;
  onInput?: (form: HTMLFormElement) => void;
  onSubmit: (form: HTMLFormElement) => Promise<string | void> | string | void;
}

function dialog(o: DialogOpts): void {
  const dlg = $<HTMLDialogElement>("#dlg");
  dlg.innerHTML = `<form method="dialog" class="dlg">
    <h2>${esc(o.title)}</h2>
    <div class="dlg-body">${o.body}</div>
    <p class="dlg-err" role="alert" hidden></p>
    <div class="dlg-actions">
      <button type="button" class="btn ghost" value="cancel" data-close>Cancel</button>
      <button type="submit" class="btn ${o.danger ? "danger" : "primary"}" value="ok">${esc(o.submit)}</button>
    </div>
  </form>`;
  const form = dlg.querySelector("form")!;
  const err = dlg.querySelector<HTMLElement>(".dlg-err")!;
  dlg.querySelector("[data-close]")!.addEventListener("click", () => dlg.close());
  if (o.onInput) {
    form.addEventListener("input", () => o.onInput!(form));
    form.addEventListener("change", () => o.onInput!(form));
    o.onInput(form);
  }
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    try {
      const problem = await o.onSubmit(form);
      if (problem) {
        err.textContent = problem;
        err.hidden = false;
        return;
      }
      dlg.close();
    } catch (e) {
      err.textContent = humanError(e);
      err.hidden = false;
    }
  });
  dlg.showModal();
  dlg.querySelector<HTMLElement>("input,textarea,select")?.focus();
}

const val = (f: HTMLFormElement, name: string) => (f.elements.namedItem(name) as HTMLInputElement | null)?.value ?? "";

function disputeDialog(index: number): void {
  const m = snap!.milestones[index];
  const med = !!snap!.parties.mediator;
  const days = disputePeriod(med) / 86_400;
  // Half paid leaves the module read-only only for work delivered on time (lib.rs, `access`).
  const late = m.onTime ? "" : ` ${LATE_SPLIT}`;
  dialog({
    title: `Dispute the ${m.terms.module} delivery`,
    body: med
      ? `<p>Silence will no longer pay the vendor. The deposit stays in the contract until you approve a delivery, both sides sign a split, or the mediator named in the terms decides how to divide it. Without a ruling, after ${days} days it is split in half${
          m.onTime ? " and the module turns read-only" : ""
        }.${late}</p>`
      : `<p>Silence will no longer pay the vendor. The deposit stays in the contract until you approve a delivery, both sides sign a split, or ${days} days pass without a deal and it is split in half${
          m.onTime ? " (the module turns read-only)" : ""
        }.${late}</p>`,
    submit: "Sign and dispute",
    danger: true,
    onSubmit: () => {
      void send({ fn: "dispute", index });
    },
  });
}

function deliverDialog(index: number): void {
  const m = snap!.milestones[index];
  const defaultNote = `${m.terms.module} module v1.${m.deliverable ? "1" : "0"}\n${
    m.terms.module === "inventory" ? "Stock table, item editor, CSV export." : "Monthly sales summary, category breakdown, CSV export."
  }`;
  let fileHash: string | null = null;
  dialog({
    title: `Deliver ${m.terms.module}`,
    body: `<p class="muted">The contract records only the sha256 of what you deliver. The client approves that exact hash.</p>
      <label class="fld"><span>Release note</span><textarea name="note" rows="4">${esc(defaultNote)}</textarea></label>
      <div class="fld"><span>Or pick a file (hashed in this browser, never uploaded)</span>
        <div class="file-pick"><input type="file" name="file" id="dlg-file" class="visually-hidden" tabindex="-1">
        <button type="button" class="btn small" id="dlg-file-btn">Choose file</button><span class="muted" id="dlg-file-name">No file chosen</span></div></div>
      <div class="hash-out"><span class="muted">sha256</span><code id="dlg-hash">…</code></div>`,
    submit: m.deliverable ? "Record the fix" : "Record delivery",
    onInput: async (f) => {
      const file = (f.elements.namedItem("file") as HTMLInputElement).files?.[0];
      const nameEl = document.getElementById("dlg-file-name");
      if (nameEl) nameEl.textContent = file ? file.name : "No file chosen";
      fileHash = file ? await sha256Hex(await file.arrayBuffer()) : null;
      const h = fileHash ?? (await sha256Hex(val(f, "note")));
      const out = document.getElementById("dlg-hash");
      if (out) out.textContent = h;
    },
    onSubmit: async (f) => {
      const hash = fileHash ?? (await sha256Hex(val(f, "note")));
      void send({ fn: "deliver", index, hash });
    },
  });
  // A real button instead of the native file input, whose label follows the browser's language.
  $("#dlg-file-btn").addEventListener("click", () => $<HTMLInputElement>("#dlg-file").click());
}

function approveDialog(index: number): void {
  const m = snap!.milestones[index];
  dialog({
    title: `Approve ${m.terms.module} delivery`,
    body: `<p class="muted">Approving pays ${fmtAmount(m.terms.amount)} ${assetCode()} to the vendor now. Name the delivery you reviewed by its hash.</p>
      <label class="fld"><span>Delivery hash</span><input name="hash" class="mono" spellcheck="false" value="${m.deliverable ?? ""}"></label>
      <p class="match" id="dlg-match"></p>`,
    submit: "Approve and pay",
    onInput: (f) => {
      const h = val(f, "hash").trim().toLowerCase();
      const el = document.getElementById("dlg-match")!;
      const ok = h === m.deliverable;
      el.className = `match ${ok ? "ok" : "warn"}`;
      el.textContent = ok ? "Matches the latest delivery." : "Doesn't match the latest delivery: the contract will refuse it.";
    },
    onSubmit: (f) => {
      const h = val(f, "hash").trim().toLowerCase();
      if (!/^[0-9a-f]{64}$/.test(h)) return "A delivery hash is 64 hex characters.";
      void send({ fn: "approve", index, hash: h });
    },
  });
}

function extendDialog(index: number): void {
  const m = snap!.milestones[index];
  dialog({
    title: `Give the client more time for ${m.terms.module}`,
    body: `<p class="muted">Due now: ${fmtDate(m.terms.due)}. The vendor can only move the date later, never earlier.</p>
      <fieldset class="opts">
        ${[
          [600, "+10 min"],
          [3600, "+1 hour"],
          [86400, "+1 day"],
          [7 * 86400, "+7 days"],
        ]
          .map(([s, l], i) => `<label><input type="radio" name="add" value="${s}" ${i === 0 ? "checked" : ""}>${l}</label>`)
          .join("")}
      </fieldset>
      <p class="muted" id="dlg-newdue"></p>`,
    submit: "Extend due date",
    onInput: (f) => {
      const base = Math.max(m.terms.due, Math.floor(chain.now()));
      document.getElementById("dlg-newdue")!.textContent = `New due date: ${fmtDate(base + Number(val(f, "add")))}`;
    },
    onSubmit: (f) => {
      const base = Math.max(m.terms.due, Math.floor(chain.now()));
      void send({ fn: "extend", index, newDue: base + Number(val(f, "add")) });
    },
  });
}

function settleDialog(index: number): void {
  const m = snap!.milestones[index];
  const both = canSign("vendor") && canSign("client");
  const total = Number(fmtAmount(m.terms.amount).replace(/,/g, ""));
  dialog({
    title: `Split ${m.terms.module} by agreement`,
    body: `<p class="muted">Both sides sign one split of the ${fmtAmount(m.terms.amount)} ${assetCode()} deposit and the milestone closes. ${
      both
        ? MOCK
          ? ""
          : chain.state.wallet
            ? "The vendor's test key is in this browser and your wallet signs as the client."
            : "Both demo keys are in this browser, so it signs as both."
        : "<b>Needs the client's key too, which isn't in this browser.</b>"
    }</p>
      <label class="fld"><span>To the vendor (${assetCode()})</span><input name="v" type="number" min="0" max="${total}" step="any" value="${total / 2}"></label>
      <input type="range" name="r" min="0" max="${total}" step="1" value="${total / 2}" aria-label="Vendor share">
      <p class="split" id="dlg-split"></p>`,
    submit: "Both sign and split",
    onInput: (f) => {
      const vEl = f.elements.namedItem("v") as HTMLInputElement;
      const rEl = f.elements.namedItem("r") as HTMLInputElement;
      if (document.activeElement === rEl) vEl.value = rEl.value;
      else rEl.value = vEl.value;
      const v = Math.min(total, Math.max(0, Number(vEl.value) || 0));
      document.getElementById("dlg-split")!.innerHTML = `Vendor <b>${v}</b>, client gets back <b>${+(total - v).toFixed(7)}</b>`;
    },
    onSubmit: (f) => {
      if (!both) return "A split by agreement needs both signatures.";
      const toVendor = parseAmount(val(f, "v") || "0");
      void send({ fn: "settle", index, toVendor });
    },
  });
}

/** The mediator's ruling: any split of the deposit, signed by the mediator alone. */
function mediateDialog(index: number): void {
  const m = snap!.milestones[index];
  const total = Number(fmtAmount(m.terms.amount).replace(/,/g, ""));
  dialog({
    title: `Mediator decides the ${m.terms.module} dispute`,
    body: `<p class="muted">As the neutral party named in the terms, you divide the ${fmtAmount(m.terms.amount)} ${assetCode()} deposit and the milestone closes. Like a split both sides sign, the ruling lifts the restriction; the module is "Yours for good" only if the vendor gets it all. ${
      canSign("mediator") ? "" : "<b>Needs the mediator's key, which isn't in this browser.</b>"
    }</p>
      <label class="fld"><span>To the vendor (${assetCode()})</span><input name="v" type="number" min="0" max="${total}" step="any" value="${total / 2}"></label>
      <input type="range" name="r" min="0" max="${total}" step="1" value="${total / 2}" aria-label="Vendor share">
      <p class="split" id="dlg-split"></p>`,
    submit: "Sign as mediator and decide",
    onInput: (f) => {
      const vEl = f.elements.namedItem("v") as HTMLInputElement;
      const rEl = f.elements.namedItem("r") as HTMLInputElement;
      if (document.activeElement === rEl) vEl.value = rEl.value;
      else rEl.value = vEl.value;
      const v = Math.min(total, Math.max(0, Number(vEl.value) || 0));
      document.getElementById("dlg-split")!.innerHTML = `Mediator decides: <b>${v}</b> to vendor, <b>${+(total - v).toFixed(7)}</b> back to client`;
    },
    onSubmit: (f) => {
      if (!canSign("mediator")) return "A ruling needs the mediator's signature.";
      const toVendor = parseAmount(val(f, "v") || "0");
      if (toVendor > m.terms.amount) return `The vendor's share can be at most ${fmtAmount(m.terms.amount)}.`;
      void send({ fn: "mediate", index, toVendor });
    },
  });
}

function openDialog(): void {
  dialog({
    title: "Open an existing agreement",
    body: `<label class="fld"><span>Agreement contract ID on ${MOCK ? "the mock chain" : "testnet"}</span><input name="id" class="mono" spellcheck="false" placeholder="C…" value="${esc(openedId ?? "")}"></label>
      <p class="muted">Without its keys in this browser, the agreement opens view only. Release still works from any local key. Your own agreement and keys stay as they are.</p>`,
    submit: "Open",
    onSubmit: (f) => {
      const id = val(f, "id").trim().toUpperCase();
      if (/^G[A-Z2-7]{55}$/.test(id)) return "That's an account (G…). An agreement's contract ID starts with C.";
      if (!StrKey.isValidContract(id)) return BAD_ID;
      openAgreement(id);
    },
  });
}

/** Shows another agreement, in memory only; `null` goes back to this browser's own. */
function openAgreement(id: string | null): void {
  openedId = id && id !== chain.state.contractId ? id : null;
  const url = new URL(location.href);
  if (openedId) url.searchParams.set("id", openedId);
  else url.searchParams.delete("id");
  url.searchParams.delete("preset");
  history.replaceState(null, "", url);
  snap = null;
  prevAccess = {};
  paidBack = {};
  readError = null;
  setupError = null;
  render();
  void refresh();
}

function keysDialog(): void {
  const s = chain.state;
  const roles: Role[] = ["vendor", "client", "issuer", "mediator"];
  const rows = roles
    .filter((r) => s.addresses[r])
    .map(
      (r) => `<div class="keyrow"><b>${r}</b><code title="${s.addresses[r]}">${s.addresses[r]}</code>${
        s.keys[r]
          ? `<details><summary>Show secret</summary><code class="secret">${s.keys[r]}</code></details>`
          : r === "client" && s.wallet
            ? `<span class="muted">Your ${esc(s.wallet.name)} wallet: its key never reaches this page.</span>`
            : ""
      }</div>`,
    )
    .join("");
  dialog({
    title: "Demo keys (testnet only)",
    body: `<p class="muted">${
      MOCK ? "Mock addresses: nothing exists on any network." : "Stored in this browser's localStorage. Testnet only: never send real funds to them."
    }</p>${rows || "<p>No keys yet.</p>"}${s.token ? `<div class="keyrow"><b>token</b><code>${s.token}</code></div>` : ""}${
      s.contractId ? `<div class="keyrow"><b>agreement</b><code>${s.contractId}</code></div>` : ""
    }${openedId ? `<p class="muted">Showing ${esc(short(openedId, 6, 6))}, opened by ID: these keys belong to your own agreement above.</p>` : ""}`,
    submit: "Done",
    onSubmit: () => {},
  });
}

function resetDialog(): void {
  dialog({
    title: "Reset the demo",
    body: `<p>Removes the demo keys, the open agreement and the shop's data from this browser. The agreement itself stays on ${MOCK ? "the mock chain until you reload" : "testnet"}.</p>`,
    submit: "Reset demo",
    danger: true,
    onSubmit: () => {
      clearState(MOCK ? "mock" : "testnet");
      localStorage.removeItem(LOG_KEY);
      resetErp();
      location.href = location.pathname + (MOCK ? "?mock=1" : "");
    },
  });
}

function confirmNewAgreement(): void {
  const s = chain.state;
  const hasKeys = !MOCK && !!(s.keys.vendor || s.keys.client || s.keys.issuer || s.keys.mediator);
  // A setup that stopped part-way resumes with the same keys: nothing is lost, no need to ask.
  const resume = hasKeys && !s.contractId;
  if (resume || (!hasKeys && !s.contractId && !openedId)) {
    void runSetup();
    return;
  }
  const opened = openedId ? `The agreement you opened by ID stays on ${MOCK ? "the mock chain" : "testnet"}; this tab stops showing it. ` : "";
  dialog({
    title: "Start a new demo agreement?",
    body: `<p>${opened}${
      MOCK
        ? s.contractId
          ? "Your current mock agreement is replaced."
          : ""
        : hasKeys
          ? `This browser creates fresh keys and forgets the keys of your current agreement${
              s.contractId ? ` (${esc(short(s.contractId, 6, 6))})` : ""
            }. That agreement stays on testnet; save its keys first (Keys) if you still need them.`
          : "This browser creates fresh testnet keys for a new agreement."
    }</p>`,
    submit: "New demo agreement",
    onSubmit: () => {
      void runSetup();
    },
  });
}

/** A new agreement whose client is the visitor's own wallet: connect first, so a refusal changes nothing. */
async function setupWithWallet(): Promise<void> {
  if (MOCK || settingUp || connecting) return;
  connecting = true;
  let signer: ExternalSigner;
  try {
    signer = await connectWallet();
  } catch (e) {
    toast(humanError(e), "bad");
    return;
  } finally {
    connecting = false;
  }
  await runSetup(signer);
}

/** `signer`: the client is that wallet. Without it, a fresh agreement goes back to test keys; a resumed one keeps what it had. */
async function runSetup(signer?: ExternalSigner): Promise<void> {
  if (settingUp) return;
  const s = chain.state;
  // A finished setup (or an opened agreement) starts over with fresh keys; a failed one resumes.
  // A wallet-signed setup can't be resumed as another account's, so a different wallet starts over too.
  if (!MOCK && (s.contractId || (signer && (s.wallet?.address !== signer.address || s.keys.client)))) {
    s.keys = {};
    s.addresses = {};
    s.setup = undefined;
    s.contractId = undefined;
    chain.useWallet?.(null);
  }
  if (signer) chain.useWallet?.(signer);
  openedId = null;
  if (new URL(location.href).searchParams.has("id")) {
    const url = new URL(location.href);
    url.searchParams.delete("id");
    history.replaceState(null, "", url);
  }
  settingUp = true;
  setupError = null;
  snap = null;
  prevAccess = {};
  setupSteps = [];
  paidBack = {};
  s.contractId = undefined;
  erp = resetErp();
  render();
  try {
    await chain.setup((steps) => {
      setupSteps = steps;
      render();
    });
    chain.save();
    toast("Demo agreement deployed. The client hasn't accepted yet.", "good");
    settingUp = false;
    setupSteps = null;
    await refresh();
  } catch (e) {
    setupError = humanError(e);
    settingUp = false;
    render();
  }
}

/* --------------------------------------------------------------- events */

function onAct(act: string, index: number): void {
  const m = snap?.milestones[index];
  switch (act) {
    case "setup":
      confirmNewAgreement();
      return;
    case "repropose":
      // The terms ran out before the client accepted: that agreement can't be used, so no question to ask.
      // Same client as before: the wallet again, if that agreement was signed with one.
      void (chain.state.wallet ? setupWithWallet() : runSetup());
      return;
    case "setup-wallet":
      // Replacing an agreement forgets its test keys: ask first, like New demo agreement does.
      if (chain.state.contractId) {
        dialog({
          title: "New agreement with your wallet as the client?",
          body: `<p>The client's side is signed in your Varial wallet (formerly Freighter), set to Testnet; vendor, issuer and mediator get fresh test keys. This browser forgets the keys of your current agreement (${esc(
            short(chain.state.contractId, 6, 6),
          )}), which stays on testnet.</p>`,
          submit: "Connect wallet",
          onSubmit: () => {
            void setupWithWallet();
          },
        });
        return;
      }
      void setupWithWallet();
      return;
    case "open":
      openDialog();
      return;
    case "keys":
      keysDialog();
      return;
    case "reset":
      resetDialog();
      return;
    case "mine":
      openAgreement(null);
      return;
  }
  if (!snap) return;
  switch (act) {
    case "accept":
      void send({ fn: "accept" });
      break;
    case "deposit":
      void send({ fn: "deposit", index });
      break;
    case "dispute":
      if (m) disputeDialog(index);
      break;
    case "refund":
      void send({ fn: "refund", index });
      break;
    case "release":
      void send({ fn: "release", index });
      break;
    case "withdraw-vendor":
      void send({ fn: "withdraw", to: "vendor" });
      break;
    case "withdraw-client":
      void send({ fn: "withdraw", to: "client" });
      break;
    case "deliver":
      if (m) deliverDialog(index);
      break;
    case "approve":
      if (m) approveDialog(index);
      break;
    case "extend":
      if (m) extendDialog(index);
      break;
    case "settle":
      if (m) settleDialog(index);
      break;
    case "mediate":
      if (m) mediateDialog(index);
      break;
  }
}

/** The SDK's `canWrite` answer, re-checked before every edit. */
function inventoryLocked(): boolean {
  return !!snap && !writable(snap.access.inventory);
}

function itemDialog(index: number | null): void {
  const it: Item =
    index === null
      ? { sku: nextSku(erp), name: "", metal: "18k gold", category: "Rings", stock: 1, price: 0 }
      : { ...erp.items[index] };
  dialog({
    title: index === null ? "Add item" : `Edit ${it.sku}`,
    body: `<div class="fld-grid">
      <label class="fld wide"><span>Item</span><input name="name" required value="${esc(it.name)}" placeholder="e.g. Sapphire ring"></label>
      <label class="fld"><span>Metal</span><input name="metal" value="${esc(it.metal)}"></label>
      <label class="fld"><span>Category</span><select name="category">${["Rings", "Earrings", "Necklaces", "Bracelets"]
        .map((c) => `<option ${c === it.category ? "selected" : ""}>${c}</option>`)
        .join("")}</select></label>
      <label class="fld"><span>Stock</span><input name="stock" type="number" min="0" step="1" value="${it.stock}"></label>
      <label class="fld"><span>Price (USD)</span><input name="price" type="number" min="0" step="1" value="${it.price}"></label>
    </div>`,
    submit: index === null ? "Add item" : "Save changes",
    onSubmit: (f) => {
      if (inventoryLocked()) return "Inventory became read-only. Nothing was changed.";
      if (!val(f, "name").trim()) return "Give the item a name.";
      const next: Item = {
        sku: it.sku,
        name: val(f, "name").trim(),
        metal: val(f, "metal").trim(),
        category: val(f, "category") as Item["category"],
        stock: Math.max(0, Math.floor(Number(val(f, "stock")) || 0)),
        price: Math.max(0, Number(val(f, "price")) || 0),
      };
      if (index === null) erp.items.push(next);
      else erp.items[index] = next;
      saveErp(erp);
      render();
      toast(index === null ? `Added ${next.name}.` : `Saved ${next.sku}.`, "good");
    },
  });
}

function saleDialog(): void {
  dialog({
    title: "Record sale",
    body: `<div class="fld-grid">
      <label class="fld wide"><span>Item</span><select name="sku">${erp.items
        .map((i) => `<option value="${esc(i.sku)}">${esc(i.name)} (${usd(i.price)})</option>`)
        .join("")}</select></label>
      <label class="fld"><span>Quantity</span><input name="qty" type="number" min="1" step="1" value="1"></label>
    </div>`,
    submit: "Record sale",
    onSubmit: (f) => {
      if (snap && !writable(snap.access.reports)) return "Reports became read-only. Nothing was recorded.";
      const it = erp.items.find((i) => i.sku === val(f, "sku"))!;
      const qty = Math.max(1, Math.floor(Number(val(f, "qty")) || 1));
      erp.sales.push({ date: new Date().toISOString().slice(0, 10), sku: it.sku, qty, total: qty * it.price });
      saveErp(erp);
      render();
      toast(`Recorded ${qty} × ${it.name}.`, "good");
    },
  });
}

function onErp(act: string, index: number): void {
  switch (act) {
    case "edit-item":
      if (!inventoryLocked()) itemDialog(index);
      break;
    case "add-item":
      if (!inventoryLocked()) itemDialog(null);
      break;
    case "record-sale":
      saleDialog();
      break;
    case "export-inventory":
      download("aurora-joias-inventory.csv", inventoryCsv(erp));
      toast("Exported inventory as CSV.", "good");
      break;
    case "export-sales":
      download("aurora-joias-sales.csv", salesCsv(erp));
      toast("Exported sales as CSV.", "good");
      break;
  }
}

document.addEventListener("click", (ev) => {
  const t = ev.target as HTMLElement;
  document.querySelectorAll<HTMLDetailsElement>("details.tb-more[open]").forEach((d) => {
    if (!d.contains(t) || t.closest(".tb-menu")) d.open = false;
  });
  const a = t.closest<HTMLElement>("[data-act]");
  if (a && !(a as HTMLButtonElement).disabled) {
    onAct(a.dataset.act!, Number(a.dataset.index ?? -1));
    return;
  }
  const e = t.closest<HTMLElement>("[data-erp]");
  if (e && !(e as HTMLButtonElement).disabled) {
    onErp(e.dataset.erp!, Number(e.dataset.index ?? -1));
    return;
  }
  const gd = t.closest<HTMLElement>("[data-guide]");
  if (gd) {
    if (gd.dataset.guide === "go") showRinged();
    else setGuideHidden(gd.dataset.guide === "hide" || (gd.dataset.guide === "toggle" && !guideHidden));
    return;
  }
  const c = t.closest<HTMLElement>("[data-clock]");
  if (c && mock) {
    if (c.dataset.clock === "speed") mock.setSpeed(Number(c.dataset.x));
    else mock.advance(Number(c.dataset.s));
    void refresh();
  }
});

/* ----------------------------------------------------------------- boot */

$("#net").textContent = MOCK ? "Mock chain" : "Testnet";
$("#net").classList.toggle("is-mock", MOCK);
document.title = MOCK ? "paid-to-run demo (mock chain)" : "paid-to-run demo (testnet)";
setInterval(tick, 1000);
render();
void refresh().then(schedulePoll);

// For scripted walkthroughs and screenshots (mock mode only).
if (mock)
  Object.assign(window, {
    __ptr: { chain: mock, refresh, send, snap: () => snap, open: openAgreement, seedCongress: () => mock.seedCongress() },
  });
