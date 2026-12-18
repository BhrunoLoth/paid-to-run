import "@fontsource-variable/instrument-sans";
import "@fontsource-variable/fraunces";
import "./style.css";

import { Keypair } from "@stellar/stellar-sdk";
import { ASSET_CODE, POLL_MS } from "./config";
import { TestnetChain, sourceRole, type Chain } from "./chain";
import { MockChain } from "./mock";
import { download, inventoryCsv, loadErp, nextSku, resetErp, salesCsv, saveErp, usd, type ErpData, type Item } from "./erp";
import { humanError } from "./errors";
import { esc, fmtAmount, fmtDate, fmtLeft, parseAmount, sha256Hex, short } from "./format";
import { clearState } from "./store";
import type { AccessState, Action, Role, SetupStep, Snapshot, TxPhase } from "./types";
import { clientPane, logView, setupView, topbarInfo, vendorPane, type LogEntry, type ViewState } from "./views";

/* ---------------------------------------------------------------- state */

const params = new URLSearchParams(location.search);
const MOCK = params.get("mock") === "1";
const chain: Chain = MOCK ? new MockChain() : new TestnetChain();
const mock = MOCK ? (chain as MockChain) : null;

if (!MOCK && params.get("id")) {
  chain.state.contractId = params.get("id")!;
  chain.save();
}

let snap: Snapshot | null = null;
let readError: string | null = null;
let busy: string | null = null;
let busyLabel = "";
let erp: ErpData = loadErp();
let setupSteps: SetupStep[] | null = null;
let setupError: string | null = null;
let settingUp = false;
const LOG_KEY = `paid-to-run-demo:log:${MOCK ? "mock" : "testnet"}`;
/** Activity survives a reload (per browser); pending entries are dropped. */
const log: LogEntry[] = (() => {
  try {
    return (JSON.parse(localStorage.getItem(LOG_KEY) ?? "[]") as LogEntry[]).filter((e) => e.status !== "pending");
  } catch {
    return [];
  }
})();
function saveLog(): void {
  try {
    localStorage.setItem(LOG_KEY, JSON.stringify(log.filter((e) => e.status !== "pending")));
  } catch {
    /* storage full or disabled: the log just won't persist */
  }
}
let logId = log.reduce((n, e) => Math.max(n, e.id), 0);
let prevAccess: Record<string, AccessState> = {};

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector(sel) as T;

/** Whether this browser can sign as `role` for the open agreement. */
function canSign(role: Role): boolean {
  if (MOCK) return true;
  const secret = chain.state.keys[role];
  if (!secret) return false;
  if (!snap || role === "issuer") return true;
  return Keypair.fromSecret(secret).publicKey() === snap.parties[role];
}

function viewState(): ViewState {
  return { chain, snap, now: chain.now(), busy, busyLabel, canSign, erp, readError };
}

/* --------------------------------------------------------------- render */

function patch(el: HTMLElement, html: string): boolean {
  if ((el as HTMLElement & { _html?: string })._html === html) return false;
  (el as HTMLElement & { _html?: string })._html = html;
  el.innerHTML = html;
  return true;
}

function render(): void {
  const v = viewState();
  const hasAgreement = !!snap;
  document.body.classList.toggle("no-agreement", !hasAgreement);
  patch($("#tb-info"), topbarInfo(v));
  patch($("#vendor"), vendorPane(v));
  patch($("#client"), clientPane(v));
  patch($("#log-list"), logView(v, log));
  const overlay = $("#overlay");
  const showSetup = !hasAgreement && (!chain.state.contractId || settingUp || setupError !== null);
  overlay.hidden = !showSetup;
  if (showSetup) patch(overlay, setupView(v, setupSteps, setupError));
  else if (!hasAgreement && chain.state.contractId) {
    overlay.hidden = false;
    patch(overlay, `<div class="setup"><p class="lede">Reading agreement ${esc(short(chain.state.contractId, 6, 6))} from ${MOCK ? "the mock chain" : "testnet"}…</p>${
      readError ? `<p class="setup-err">${esc(readError)}</p><div class="setup-actions"><button class="btn primary" data-act="setup">New demo agreement</button><button class="btn ghost" data-act="open">Open another</button></div>` : ""
    }</div>`);
  }
  if (mock) patch($("#tb-clock"), clockView());
  flashChanges();
  tick();
}

/** One short pulse on a module whose access state just changed. */
function flashChanges(): void {
  if (!snap) return;
  for (const m of snap.modules) {
    const now = snap.access[m]?.state;
    if (prevAccess[m] && prevAccess[m] !== now) {
      document.querySelectorAll<HTMLElement>(`[data-module="${m}"]`).forEach((el) => {
        el.classList.remove("just-changed");
        void el.offsetWidth;
        el.classList.add("just-changed");
      });
    }
    prevAccess[m] = now;
  }
}

/** Countdowns and "x s ago", every second, without re-rendering. */
function tick(): void {
  const now = chain.now();
  document.querySelectorAll<HTMLElement>(".cd").forEach((el) => {
    const t = fmtLeft(Number(el.dataset.until) - now);
    if (el.textContent !== t) el.textContent = t;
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
    <button class="seg" data-clock="adv" data-s="2678400" title="Jump 31 days: past the 30-day dispute period">+31d</button>
  </div>`;
}

/* -------------------------------------------------------------- polling */

let pollTimer: number | undefined;

async function refresh(): Promise<void> {
  const id = chain.state.contractId;
  if (!id) {
    snap = null;
    render();
    return;
  }
  try {
    const s = await chain.read(id);
    if (chain.state.contractId !== id) return;
    snap = s;
    readError = null;
  } catch (e) {
    readError = humanError(e);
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
      return { actor: "Client", label: `Deposit ${amt} ${ASSET_CODE} for ${mod}` };
    case "deliver":
      return { actor: "Vendor", label: `Deliver ${mod} (${a.hash.slice(0, 8)}…)` };
    case "approve":
      return { actor: "Client", label: `Approve ${mod} delivery ${a.hash.slice(0, 8)}…` };
    case "dispute":
      return { actor: "Client", label: `Dispute ${mod} delivery` };
    case "refund":
      return { actor: "Client", label: `Refund ${mod} deposit` };
    case "release":
      return { actor: "Anyone", label: `Release ${mod}` };
    case "extend":
      return { actor: "Vendor", label: `Extend ${mod} due to ${fmtDate(a.newDue)}` };
    case "settle":
      return { actor: "Vendor + client", label: `Settle ${mod}: ${fmtAmount(a.toVendor)} to vendor` };
    case "withdraw":
      return { actor: "Anyone", label: `Withdraw what the ${a.to} is owed` };
  }
}

async function send(action: Action): Promise<boolean> {
  if (busy || !snap || !chain.state.contractId) return false;
  const src = MOCK ? "vendor" : sourceRole(action, canSign);
  if (!src) {
    toast("This browser doesn't hold the key that signs this.", "bad");
    return false;
  }
  busy = "index" in action ? `${action.fn}:${action.index}` : action.fn === "withdraw" ? `withdraw-${action.to}` : action.fn;
  busyLabel = PHASE_LABEL.simulating;
  const d = describe(action, snap);
  const entry: LogEntry = { id: ++logId, at: Date.now(), actor: d.actor, label: d.label, status: "pending", phase: PHASE_LABEL.simulating };
  log.unshift(entry);
  log.splice(30);
  render();
  try {
    const r = await chain.invoke(chain.state.contractId, action, snap, (p) => {
      busyLabel = PHASE_LABEL[p];
      entry.phase = PHASE_LABEL[p];
      render();
    });
    entry.status = "confirmed";
    entry.hash = r.hash;
    return true;
  } catch (e) {
    entry.status = "failed";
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
  dialog({
    title: `Dispute the ${m.terms.module} delivery`,
    body: `<p>Silence will no longer pay the vendor. The deposit stays in the contract until you approve a delivery, both sides sign a split, or 30 days pass without a deal and it is split in half.</p>`,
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
      <label class="fld"><span>Or pick a file (hashed in this browser, never uploaded)</span><input type="file" name="file"></label>
      <div class="hash-out"><span class="muted">sha256</span><code id="dlg-hash">…</code></div>`,
    submit: m.deliverable ? "Record the fix" : "Record delivery",
    onInput: async (f) => {
      const file = (f.elements.namedItem("file") as HTMLInputElement).files?.[0];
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
}

function approveDialog(index: number): void {
  const m = snap!.milestones[index];
  dialog({
    title: `Approve ${m.terms.module} delivery`,
    body: `<p class="muted">Approving pays ${fmtAmount(m.terms.amount)} ${ASSET_CODE} to Northwind Studio now. Name the delivery you reviewed by its hash.</p>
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
    title: `Settle ${m.terms.module}`,
    body: `<p class="muted">Both sides sign one split of the ${fmtAmount(m.terms.amount)} ${ASSET_CODE} deposit and the milestone closes. ${
      both ? (MOCK ? "" : "Both demo keys are in this browser, so it signs as both.") : "<b>Needs the client's key too, which isn't in this browser.</b>"
    }</p>
      <label class="fld"><span>To Northwind Studio (${ASSET_CODE})</span><input name="v" type="number" min="0" max="${total}" step="any" value="${total / 2}"></label>
      <input type="range" name="r" min="0" max="${total}" step="1" value="${total / 2}" aria-label="Vendor share">
      <p class="split" id="dlg-split"></p>`,
    submit: "Sign and settle",
    onInput: (f) => {
      const vEl = f.elements.namedItem("v") as HTMLInputElement;
      const rEl = f.elements.namedItem("r") as HTMLInputElement;
      if (document.activeElement === rEl) vEl.value = rEl.value;
      else rEl.value = vEl.value;
      const v = Math.min(total, Math.max(0, Number(vEl.value) || 0));
      document.getElementById("dlg-split")!.innerHTML = `Vendor <b>${v}</b>, client gets back <b>${+(total - v).toFixed(7)}</b>`;
    },
    onSubmit: (f) => {
      if (!both) return "Settle needs both signatures.";
      const toVendor = parseAmount(val(f, "v") || "0");
      void send({ fn: "settle", index, toVendor });
    },
  });
}

function openDialog(): void {
  dialog({
    title: "Open an existing agreement",
    body: `<label class="fld"><span>Agreement contract ID on ${MOCK ? "the mock chain" : "testnet"}</span><input name="id" class="mono" spellcheck="false" placeholder="C…" value="${esc(chain.state.contractId ?? "")}"></label>
      <p class="muted">Without its keys in this browser, the agreement opens view only. Release still works from any local key.</p>`,
    submit: "Open",
    onSubmit: (f) => {
      const id = val(f, "id").trim().toUpperCase();
      if (!/^C[A-Z2-7]{55}$/.test(id)) return "A contract ID starts with C and has 56 characters.";
      chain.state.contractId = id;
      chain.save();
      snap = null;
      prevAccess = {};
      readError = null;
      setupError = null;
      render();
      void refresh();
    },
  });
}

function keysDialog(): void {
  const s = chain.state;
  const roles: Role[] = ["vendor", "client", "issuer"];
  const rows = roles
    .filter((r) => s.addresses[r])
    .map(
      (r) => `<div class="keyrow"><b>${r}</b><code title="${s.addresses[r]}">${s.addresses[r]}</code>${
        s.keys[r] ? `<details><summary>Show secret</summary><code class="secret">${s.keys[r]}</code></details>` : ""
      }</div>`,
    )
    .join("");
  dialog({
    title: "Demo keys (testnet only)",
    body: `<p class="muted">${
      MOCK ? "Mock addresses: nothing exists on any network." : "Stored in this browser's localStorage. Testnet only: never send real funds to them."
    }</p>${rows || "<p>No keys yet.</p>"}${s.token ? `<div class="keyrow"><b>token</b><code>${s.token}</code></div>` : ""}`,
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
  if (!snap) {
    void runSetup();
    return;
  }
  dialog({
    title: "Start a new demo agreement?",
    body: `<p>${
      MOCK
        ? "The current mock agreement is replaced."
        : "This browser creates fresh keys and forgets the keys of the current agreement. The current agreement stays on testnet; save its keys first (Keys) if you still need them."
    }</p>`,
    submit: "New demo agreement",
    onSubmit: () => {
      void runSetup();
    },
  });
}

async function runSetup(): Promise<void> {
  if (settingUp) return;
  const s = chain.state;
  // A finished setup (or an opened agreement) starts over with fresh keys; a failed one resumes.
  if (!MOCK && s.contractId) {
    s.keys = {};
    s.addresses = {};
    s.setup = undefined;
  }
  settingUp = true;
  setupError = null;
  snap = null;
  prevAccess = {};
  setupSteps = [];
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
    case "open":
      openDialog();
      return;
    case "keys":
      keysDialog();
      return;
    case "reset":
      resetDialog();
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
  }
}

function inventoryLocked(): boolean {
  return snap?.access.inventory?.state === "ReadOnly";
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
      if (snap?.access.reports?.state === "ReadOnly") return "Reports became read-only. Nothing was recorded.";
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
if (mock) Object.assign(window, { __ptr: { chain: mock, refresh, send, snap: () => snap } });
