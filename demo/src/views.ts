/** HTML for each part of the page. Pure functions of the current view state. */
import { writable } from "./access";
import { ASSET_CODE, DEMO_DUE, DEMO_GRACE, disputePeriod } from "./config";
import type { Chain } from "./chain";
import { summarize, usd, type ErpData } from "./erp";
import { assetCode, assetName, esc, fmtAmount, fmtDuration, fmtWhen, short } from "./format";
import { LATE_SPLIT, disputeDays, lateDepositNote, milestoneStatus, nextStep, reviewEnds, reviewEndsIfPaidAt, termsExpired, type Phase } from "./status";
import type { AccessInfo, AccessState, CodeSeal, Milestone, Role, SetupStep, Snapshot } from "./types";

export interface ViewState {
  chain: Chain;
  snap: Snapshot | null;
  now: number;
  /** Key of the action in flight ("deposit:0"), if any. */
  busy: string | null;
  busyLabel: string;
  canSign: (role: Role) => boolean;
  erp: ErpData;
  readError: string | null;
  /** Module → time (ms) until which the green "paid, editing is back" banner shows. */
  paidBack: Record<string, number>;
  /** The open agreement was opened by ID (kept in memory, not this browser's own). */
  foreign: boolean;
  /** This browser has its own agreement to go back to. */
  hasOwn: boolean;
}

/** The fictional shop's own modules; any other module gets a generic card. */
const SHOP_MODULES = ["inventory", "reports"];
export const isShop = (s: Snapshot) => s.modules.every((m) => SHOP_MODULES.includes(m));
const cap = (m: string) => m[0].toUpperCase() + m.slice(1);

/* ------------------------------------------------------------- helpers */

export const icon = {
  lock: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/></svg>`,
  warn: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1L8 1.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v4" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="12" r=".9" fill="currentColor"/></svg>`,
  check: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.5 3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  out: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7 9M11 10v3H3V5h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  infinity: `<svg viewBox="0 0 20 12" aria-hidden="true"><path d="M5 2.5C2.5 2.5 1.5 4.5 1.5 6s1 3.5 3.5 3.5C8 9.5 12 2.5 15 2.5c2.5 0 3.5 2 3.5 3.5s-1 3.5-3.5 3.5C12 9.5 8 2.5 5 2.5Z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`,
  scale: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v12M5 14h6M3 4.5h10M3 4.5 1.2 9h3.6L3 4.5Zm10 0L11.2 9h3.6L13 4.5Z" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linejoin="round" stroke-linecap="round"/></svg>`,
  shield: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 13.5 3.5v4.2c0 3.2-2.3 5.7-5.5 6.8C4.8 13.4 2.5 10.9 2.5 7.7V3.5L8 1.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="m5.6 8 1.7 1.7L10.6 6.4" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  download: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m-3.5-3L8 10.5 11.5 7M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

/** A live countdown; `zero` replaces it (and a `.cd-pre` sibling) once it hits 0:00 before the chain flips. */
const cd = (until: number, zero?: string) => `<span class="cd" data-until="${until}"${zero ? ` data-zero="${esc(zero)}"` : ""}></span>`;
const tok = (v: bigint) => `${fmtAmount(v)} <span class="unit"${assetName() ? ` title="${esc(assetName()!)}"` : ""}>${esc(assetCode())}</span>`;

function link(chain: Chain, kind: "tx" | "contract", id: string, text: string): string {
  const url = kind === "tx" ? chain.txUrl(id) : chain.contractUrl(id);
  return url
    ? `<a href="${url}" target="_blank" rel="noopener" class="ext">${esc(text)}${icon.out}</a>`
    : `<span class="ext mock" title="Mock chain: not on stellar.expert">${esc(text)}</span>`;
}

function btn(v: ViewState, act: string, label: string, opts: { index?: number; role?: Role | "any" | "both"; kind?: string; title?: string; wait?: string } = {}): string {
  const key = opts.index === undefined ? act : `${act}:${opts.index}`;
  const role = opts.role;
  const signable =
    role === "any"
      ? (["vendor", "client", "issuer", "mediator"] as Role[]).some(v.canSign)
      : role === "both"
        ? v.canSign("vendor") && v.canSign("client")
        : role
          ? v.canSign(role)
          : true;
  const isBusy = v.busy === key;
  // `wait`: the contract would refuse it right now; say why instead of letting it fail.
  const disabled = !!v.busy || !signable || !!opts.wait;
  const title = !signable ? "This browser doesn't hold the key that signs this" : opts.wait ?? opts.title ?? "";
  return `<button class="btn ${opts.kind ?? ""} ${isBusy ? "is-busy" : ""}" data-act="${act}" ${
    opts.index !== undefined ? `data-index="${opts.index}"` : ""
  } ${disabled ? "disabled" : ""} ${title ? `title="${esc(title)}"` : ""}>${isBusy ? `<span class="spin"></span>${esc(v.busyLabel)}` : esc(label)}</button>`;
}

const STATE_WORD: Record<AccessState, string> = {
  Active: "Active",
  Grace: "Grace",
  ReadOnly: "Read-only",
  Perpetual: "Yours for good",
};

/** `side`: the vendor sees a paid-in-full module as the client's for good, the client as its own. */
export function accessChip(a: AccessInfo | undefined, withUntil = true, side: "client" | "vendor" = "client"): string {
  if (!a) return "";
  const s = a.state;
  const until = withUntil && a.until && s === "Grace" ? ` <span class="chip-sub">${cd(a.until)} left</span>` : "";
  const ico = s === "ReadOnly" ? icon.lock : s === "Perpetual" ? icon.infinity : s === "Grace" ? icon.warn : `<i class="dot"></i>`;
  const offline = a.source === "offline";
  const title = offline
    ? `The chain didn't answer: the SDK's offline rule kept the last answer${a.checkedAt ? ` (from ${new Date(a.checkedAt).toLocaleTimeString("en-US", { hour12: false })})` : ""}.`
    : "Read with the paid-to-run SDK: PaidToRun.access()";
  return `<span class="chip st-${s} ${offline ? "is-offline" : ""}" title="${esc(title)}">${ico}${s === "Perpetual" && side === "vendor" ? "Client's for good" : STATE_WORD[s]}${until}${offline ? ` <span class="chip-sub">offline</span>` : ""}</span>`;
}

/* -------------------------------------------------------------- top bar */

export function topbarInfo(v: ViewState): string {
  const s = v.snap;
  if (!s) return `<span class="muted">No agreement open</span>`;
  const err = v.readError ? `<span class="read-err" title="${esc(v.readError)}">Read failed, retrying</span>` : "";
  const foreign = v.foreign
    ? `<span class="tb-item tag-view" title="Opened by ID: kept in this tab only, your own agreement and keys are untouched">Opened by ID</span>${
        v.hasOwn ? `<button class="btn small ghost" data-act="mine">Back to my agreement</button>` : ""
      }`
    : "";
  return `
    <span class="tb-item">Agreement ${link(v.chain, "contract", s.contractId, short(s.contractId, 4, 4))}</span>${foreign}
    <span class="tb-item live ${v.readError ? "is-stale" : ""}"><i class="pulse"></i><span>Last read: ledger <b class="num">#${s.ledger.toLocaleString("en-US")}</b>, <span data-ago="${s.readAt}"></span></span></span>
    ${err}`;
}

/* --------------------------------------------------------- vendor pane */

const PHASES: { id: Phase; label: string }[] = [
  { id: "deposit", label: "Deposit" },
  { id: "delivery", label: "Delivery" },
  { id: "review", label: "Review" },
  { id: "paid", label: "Paid" },
];

function stepper(m: Milestone, phase: Phase, closed: boolean): string {
  const done: Record<Phase, boolean> = {
    deposit: m.depositedAt !== 0,
    delivery: m.deliveredAt !== 0,
    review: m.released,
    paid: closed,
  };
  return `<ol class="stepper">${PHASES.map(
    (p) => `<li class="${done[p.id] ? "done" : ""} ${!closed && p.id === phase ? "now" : ""} ${p.id === "review" && m.disputedAt && !closed ? "bad" : ""}"><i></i>${p.label}</li>`,
  ).join("")}</ol>`;
}

function field(label: string, value: string, cls = ""): string {
  return `<div class="f ${cls}"><dt>${label}</dt><dd>${value}</dd></div>`;
}

function vendorMilestone(v: ViewState, m: Milestone, i: number): string {
  const s = v.snap!;
  const hasMed = !!s.parties.mediator;
  const st = milestoneStatus(m, v.now, hasMed);
  const t = m.terms;
  const graceEnd = t.due + t.grace;
  const deposited = m.depositedAt !== 0;
  const delivered = m.deliveredAt !== 0;
  const reviewEnd = deposited && delivered ? reviewEnds(m) : 0;
  // Delivered, and the deposit still missing after the grace period: the window no longer waits for it.
  const lateEnd = delivered && !deposited && v.now > graceEnd ? reviewEndsIfPaidAt(m, v.now) : 0;
  const access = s.access[t.module];

  const paid = m.released
    ? m.paid === t.amount
      ? tok(m.paid)
      : `${tok(m.paid)} <span class="muted">of ${fmtAmount(t.amount)}</span>`
    : m.refunded
      ? `<span class="muted">Refunded to client</span>`
      : `<span class="muted">Not yet</span>`;

  const when = (x: number) => fmtWhen(x, v.now);
  const fields = [
    field("Due", when(t.due)),
    field("Grace", `${fmtDuration(t.grace)}, to ${when(graceEnd)}`),
    field("Deliver by", when(t.deliverBy)),
    field("Deposit", deposited ? `<span class="ok">${icon.check}${when(m.depositedAt)}</span>` : `<span class="muted">None</span>`),
    field(
      "Delivery",
      m.deliverable ? `<code class="hash" title="${m.deliverable}">${short(m.deliverable, 8, 6)}</code>` : `<span class="muted">Nothing delivered</span>`,
    ),
    field("On time", delivered ? (m.onTime ? `<span class="ok">${icon.check}Yes</span>` : `<span class="warn">Late</span>`) : `<span class="muted">n/a</span>`),
    field(
      "Review window",
      reviewEnd
        ? m.disputedAt
          ? // A dispute stops silence from paying the vendor: the end of the window no longer decides anything.
            "Stopped by the dispute"
          : v.now < reviewEnd && !m.released && !m.refunded
            ? `${cd(reviewEnd)} left`
            : v.now < reviewEnd
              ? "Closed early"
              : `Ended ${when(reviewEnd)}`
        : lateEnd
          ? `<span title="Counted from the delivery or the end of the grace period, whichever came last: a late deposit doesn't restart it">${v.now < lateEnd ? `${cd(lateEnd)} left` : `Ended ${when(lateEnd)}`}</span>`
          : `${fmtDuration(t.review)}, not started`,
    ),
    field(
      "Dispute",
      m.disputedAt
        ? m.mediated
          ? `Decided by the mediator`
          : `<span class="bad">Opened ${when(m.disputedAt)}</span>`
        : `<span class="muted">None</span>`,
    ),
    field("Paid", paid),
  ].join("");

  const open = !st.closed;
  // The button that moves the milestone forward now is the primary one.
  const releaseAt = m.disputedAt ? m.disputedAt + disputePeriod(hasMed) : reviewEnd;
  const releaseReady = deposited && delivered && v.now >= releaseAt;
  const days = disputeDays(hasMed);
  const releaseWait = !deposited
    ? "Waiting for the client's deposit"
    : m.disputedAt
      ? `Disputed: opens ${days} days after the dispute, then splits in half`
      : "Opens when the review window ends";
  // A disputed delivery can't be released in full any more: the same call now splits the deposit in half.
  const releaseLabel = m.disputedAt ? `Split in half (after ${days} days)` : "Release payment (after review)";
  const releaseTitle = m.disputedAt
    ? `Anyone can send this ${days} days after a dispute nobody settled${hasMed ? " or ruled on" : ""}`
    : "Anyone can send this once the review window ends";
  const actions = open
    ? [
        s.accepted ? btn(v, "deliver", delivered ? "Deliver a fix" : "Deliver", { index: i, role: "vendor", kind: releaseReady || (delivered && !m.disputedAt) ? "" : "primary" }) : "",
        !deposited ? btn(v, "extend", "Extend due", { index: i, role: "vendor" }) : "",
        delivered
          ? btn(v, "release", releaseLabel, { index: i, role: "any", kind: releaseReady ? "primary" : "", title: releaseTitle, wait: releaseReady ? undefined : releaseWait }) +
            (!releaseReady && deposited ? `<span class="btn-wait">opens in ${cd(releaseAt, "now")}</span>` : "")
          : "",
        deposited ? btn(v, "settle", "Split by agreement (both sign)", { index: i, role: "both", title: "Vendor and client both sign one split" }) : "",
      ].join("")
    : "";
  const help = open
    ? [
        delivered
          ? m.disputedAt
            ? `<b>Split in half</b>: anyone can send it ${days} days after the dispute if nobody settled${hasMed ? " or ruled" : ""}. Half goes to the vendor and half back to the client.`
            : `<b>Release payment</b>: anyone can send it once the review window ends without a dispute, or ${days} days after one (then it splits in half).`
          : "",
        deposited ? "<b>Split by agreement</b>: vendor and client both sign how the deposit is divided, and the milestone closes." : "",
      ].filter(Boolean)
    : [];
  const next = nextStep(m, s.accepted, v.now, `${fmtAmount(t.amount)} ${assetCode()}`, hasMed, !s.accepted && termsExpired(s.milestones, v.now));

  return `
  <article class="ms tone-${st.tone}" data-ms="${i}">
    <header class="ms-head">
      <div class="ms-title">
        <h3>${esc(t.module)}</h3>
        <span class="amount">${tok(t.amount)}</span>
      </div>
      <div class="ms-access"><span class="muted">Module access</span>${accessChip(access, true, "vendor")}</div>
    </header>
    <div class="ms-status">
      <span class="status-label">${st.label}</span>
      ${st.until ? `<span class="muted">${st.untilLabel} ${cd(st.until)}</span>` : ""}
    </div>
    ${stepper(m, st.phase, st.closed)}
    ${next ? `<p class="next">${esc(next)}</p>` : ""}
    ${open && m.disputedAt && s.parties.mediator ? mediatorBox(v, m, i, s.parties.mediator) : ""}
    <dl class="fields">${fields}</dl>
    ${actions ? `<div class="actions">${actions}<span class="signs-as">signs as Vendor</span></div>` : ""}
    ${help.length ? `<p class="help">${help.join(" ")}</p>` : ""}
  </article>`;
}

/** A disputed, open milestone in an agreement that names a mediator: the mediator's one action. */
function mediatorBox(v: ViewState, m: Milestone, i: number, mediator: string): string {
  const days = disputeDays(true);
  const left = m.disputedAt + disputePeriod(true);
  return `<section class="med" aria-label="Mediator">
    <header class="med-head">${icon.scale}<b>Mediator</b><span class="muted">neutral, named in the terms</span><code title="${mediator}">${short(mediator, 4, 4)}</code></header>
    <p>Looks at what was asked and what was delivered, and decides how the ${fmtAmount(m.terms.amount)} ${assetCode()} deposit is divided. Without a ruling, after ${days} days it splits in half${m.onTime ? " and the module turns read-only" : ""}${
      v.now < left ? ` (in ${cd(left)})` : ""
    }.${m.onTime ? "" : ` ${LATE_SPLIT}`}</p>
    <div class="actions">${btn(v, "mediate", "Mediator decides…", { index: i, role: "mediator" })}<span class="signs-as">signs as Mediator</span></div>
  </section>`;
}

export function vendorPane(v: ViewState): string {
  const s = v.snap;
  const who = s ? keyLine(v, "vendor", s.parties.vendor) : "";
  const head = `
    <header class="pane-head">
      <div class="brand-v"><span class="mark-v" aria-hidden="true"></span><div><h2>${!s || isShop(s) ? "Northwind Studio" : "Vendor"}</h2><p>Vendor console</p></div></div>
      ${who}
    </header>`;
  if (!s) return head + `<div class="pane-empty">The vendor's view of the agreement appears here.</div>`;
  const total = s.milestones.reduce((a, m) => a + m.terms.amount, 0n);
  const received = s.milestones.reduce((a, m) => a + (m.released ? m.paid : 0n), 0n);
  const owed = s.owed.vendor;
  const expired = !s.accepted && termsExpired(s.milestones, v.now);
  const summary = `
    <section class="deal">
      <div class="deal-row">
        <div><span class="k">Client</span><code class="addr">${short(s.parties.client, 6, 6)}</code></div>
        <div><span class="k">Agreement total</span><span class="num">${tok(total)}</span></div>
        <div><span class="k">Released to you</span><span class="num">${tok(received)}</span></div>
        <div><span class="k">Held in contract</span><span class="num">${s.balances.contract === null ? "n/a" : tok(s.balances.contract)}</span></div>
      </div>
      <p class="deal-med">${icon.scale}${
        s.parties.mediator
          ? `Mediator <code title="${s.parties.mediator}">${short(s.parties.mediator, 4, 4)}</code> <span class="muted">rules on disputes</span>`
          : `<span class="muted">No mediator: a dispute without a deal splits in half after ${disputeDays(false)} days.</span>`
      }</p>
      <p class="deal-state ${s.accepted ? "ok" : expired ? "bad" : "warn"}">${
        s.accepted
          ? `${icon.check}Client accepted these terms. They can't change now.`
          : expired
            ? `These terms expired before the client accepted: the contract refuses them now. No module is restricted.`
            : `Proposed. Waiting for the client to accept; until then no module is restricted.`
      }</p>
      ${owed > 0n ? `<div class="owed">A payout of ${tok(owed)} couldn't be sent and waits for you. ${btn(v, "withdraw-vendor", "Withdraw", { role: "any" })}</div>` : ""}
    </section>`;
  return `${head}${summary}<div class="ms-list">${s.milestones.map((m, i) => vendorMilestone(v, m, i)).join("")}</div>`;
}

function keyLine(v: ViewState, role: Role, address: string): string {
  const local = v.canSign(role);
  const mock = v.chain.kind === "mock";
  return `<div class="keyline ${local ? "" : "ro"}" title="${address}">
    <code>${short(address, 4, 4)}</code>
    <span>${
      local
        ? mock
          ? "Mock key"
          : role === "client" && v.chain.state.wallet
            ? `Your ${esc(v.chain.state.wallet.name)} wallet`
            : "Testnet key in this browser"
        : "View only: key not in this browser"
    }</span>
  </div>`;
}

/* --------------------------------------------------------- client pane */

/** The module's milestone that was split by the 30-day timeout, if that's what restricts it. */
function forcedSplit(s: Snapshot, module: string): boolean {
  return s.milestones.some((m) => m.terms.module === module && m.splitByTimeout);
}

function banner(v: ViewState, module: string, a: AccessInfo | undefined): string {
  const s = v.snap!;
  if (!a) return "";
  const name = cap(module);
  if ((v.paidBack[module] ?? 0) > Date.now() && a.state === "Active")
    return `<div class="banner b-paid" role="status">${icon.check}<p><b>Paid:</b> editing is back, nothing was lost.</p></div>`;
  switch (a.state) {
    case "Grace":
      return `<div class="banner b-grace" role="status">${icon.warn}<p><b>Payment overdue.</b> <span class="cd-pre">${name} keeps working for </span>${cd(
        a.until,
        "Grace is over, confirming on-chain…",
      )}<span class="cd-pre">, then it becomes read-only.</span> Your data stays.</p></div>`;
    case "ReadOnly":
      if (forcedSplit(s, module))
        return `<div class="banner b-ro" role="status">${icon.lock}<p><b>Read-only.</b> The payment was split in half after a dispute nobody ${
          s.parties.mediator ? "settled or ruled on" : "settled"
        }, and half paid isn't paid. Viewing and export still work and nothing is deleted.</p></div>`;
      return `<div class="banner b-ro" role="status">${icon.lock}<p><b>Read-only.</b> This module's milestone is unpaid. Viewing and export still work and nothing is deleted. Editing returns as soon as it's paid.</p></div>`;
    case "Perpetual":
      return "";
    case "Active":
      if (!s.accepted) return `<div class="banner b-info"><p>Agreement not accepted yet, so nothing can be restricted.</p></div>`;
      return a.until ? `<div class="note-due"><span class="cd-pre">Payment due in </span>${cd(a.until, "Due now, confirming on-chain…")}</div>` : "";
  }
}

function moduleHead(title: string, module: string, a: AccessInfo | undefined): string {
  return `<header class="mod-head">
    <h3>${esc(title)}</h3>
    <span class="mod-key">module <code>${esc(module)}</code></span>
    ${a?.state === "Perpetual" ? `<span class="chip st-Perpetual" title="Paid in full: this module can never be restricted">${icon.infinity}Yours for good</span>` : accessChip(a)}
  </header>`;
}

/** Title and aria label of an editing control that the agreement turned off. */
function lockedAttrs(v: ViewState, module: string): string {
  const why = forcedSplit(v.snap!, module) ? "Locked: the payment was split in half" : "Locked until paid";
  return `disabled title="${why}" aria-label="${why}"`;
}

function inventoryModule(v: ViewState, a: AccessInfo | undefined): string {
  const ro = !writable(a);
  const rows = v.erp.items
    .map(
      (it, i) => `<tr>
      <td class="c-sku"><code>${esc(it.sku)}</code></td>
      <td class="c-name">${esc(it.name)}</td>
      <td class="muted c-metal">${esc(it.metal)}</td>
      <td class="r num ${it.stock <= 2 ? "low" : ""}">${it.stock}</td>
      <td class="r num">${usd(it.price)}</td>
      <td class="r">${ro ? `<span class="lock-cell" title="Read-only">${icon.lock}</span>` : `<button class="link-btn" data-erp="edit-item" data-index="${i}">Edit</button>`}</td>
    </tr>`,
    )
    .join("");
  return `<section class="mod st-${a?.state ?? "Active"} ${ro ? "is-ro" : ""}" data-module="inventory" id="mod-inventory">
    ${moduleHead("Inventory", "inventory", a)}
    ${banner(v, "inventory", a)}
    <div class="mod-tools">
      <button class="btn small" data-erp="add-item" ${ro ? lockedAttrs(v, "inventory") : ""}>Add item</button>
      <button class="btn small ghost" data-erp="export-inventory">${icon.download}Export CSV</button>
    </div>
    <div class="table-wrap"><table class="grid">
      <thead><tr><th class="c-sku">SKU</th><th>Item</th><th class="c-metal">Metal</th><th class="r">Stock</th><th class="r">Price</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}

function reportsModule(v: ViewState, a: AccessInfo | undefined): string {
  const ro = !writable(a);
  const s = summarize(v.erp);
  const max = Math.max(1, ...s.byCategory.map((c) => c.total));
  return `<section class="mod st-${a?.state ?? "Active"} ${ro ? "is-ro" : ""}" data-module="reports" id="mod-reports">
    ${moduleHead("Sales report", "reports", a)}
    ${banner(v, "reports", a)}
    <div class="mod-tools">
      <button class="btn small" data-erp="record-sale" ${ro ? lockedAttrs(v, "reports") : ""}>Record sale</button>
      <button class="btn small ghost" data-erp="export-sales">${icon.download}Export CSV</button>
    </div>
    <div class="report">
      <dl class="kpis">
        <div><dt>Revenue, Dec</dt><dd class="num">${usd(s.revenue)}</dd></div>
        <div><dt>Orders</dt><dd class="num">${s.orders}</dd></div>
        <div><dt>Average order</dt><dd class="num">${usd(s.avg)}</dd></div>
      </dl>
      <div class="bars">${s.byCategory
        .map(
          (c) => `<div class="bar"><span>${c.category}</span><i style="--w:${((c.total / max) * 100).toFixed(1)}%"></i><b class="num">${usd(c.total)}</b></div>`,
        )
        .join("")}</div>
    </div>
  </section>`;
}

/** Any module the demo shop doesn't know (e.g. the congress case: stream, support). */
function genericModule(v: ViewState, module: string, a: AccessInfo | undefined): string {
  const s = v.snap!;
  const ms = s.milestones.filter((m) => m.terms.module === module);
  const amount = ms.reduce((t, m) => t + m.terms.amount, 0n);
  const can = writable(a);
  return `<section class="mod generic st-${a?.state ?? "Active"} ${can ? "" : "is-ro"}" data-module="${esc(module)}" id="mod-${esc(module)}">
    ${moduleHead(cap(module), module, a)}
    ${banner(v, module, a)}
    <dl class="gen">
      <div><dt>Your software may edit</dt><dd class="${can ? "ok" : "bad"}">${can ? `${icon.check}Yes` : `${icon.lock}No, view and export only`}</dd></div>
      <div><dt>Paid by</dt><dd>${ms.length} milestone${ms.length === 1 ? "" : "s"}, ${tok(amount)}</dd></div>
      <div><dt>Next change</dt><dd>${a?.until ? `in ${cd(a.until)}` : `<span class="muted">none scheduled</span>`}</dd></div>
    </dl>
    <p class="gen-note">The app asks <code>PaidToRun.canWrite("${esc(module)}")</code> before every edit. Reading and exporting are never blocked.</p>
  </section>`;
}

/** Before signing: is this the genuine contract? Read from the chain on testnet; labelled as simulated in the mock. */
function seal(code: CodeSeal): string {
  const h = code.hash ? `<code title="${code.hash}">${code.hash.slice(0, 8)}…</code>` : "";
  const head =
    code.state === "genuine"
      ? `${icon.shield}<b>Genuine paid-to-run contract</b>`
      : code.state === "simulated"
        ? `${icon.shield}<b>Genuine contract check</b><span class="seal-tag">simulated</span>`
        : code.state === "other"
          ? `${icon.warn}<b>Not the published paid-to-run code</b>`
          : `${icon.warn}<b>Code not checked yet</b>`;
  const body =
    code.state === "genuine"
      ? `Runs build ${h}, the one the public source rebuilds to byte for byte. It has no upgrade function: nobody, not even the vendor, can change the code. The vendor can only give you more time to pay.`
      : code.state === "other"
        ? `${esc(code.detail)} Don't accept until you know what this code does.`
        : esc(code.detail);
  return `<div class="seal seal-${code.state}" id="seal"><p class="seal-head">${head}</p><p>${body}</p></div>`;
}

/** The terms in plain words, read from the contract, before the client signs. */
function plainTerms(s: Snapshot): string {
  const items = s.milestones
    .map(
      (m) => `<li><b>${esc(m.terms.module)}</b> <span class="num">${tok(m.terms.amount)}</span><span>Pay in ${cd(m.terms.due)} · ${fmtDuration(m.terms.grace)} grace, then read-only (data stays exportable)</span><span>Delivery in ${cd(m.terms.deliverBy)} or refund · ${fmtDuration(m.terms.review)} review, silence pays</span></li>`,
    )
    .join("");
  return `<ul class="terms-plain">${items}</ul>`;
}

function billing(v: ViewState): string {
  const s = v.snap!;
  const hasMed = !!s.parties.mediator;
  const total = s.milestones.reduce((a, m) => a + m.terms.amount, 0n);
  const vendorName = isShop(s) ? "Northwind Studio" : "the vendor";
  const expired = !s.accepted && termsExpired(s.milestones, v.now);
  const rows = s.milestones
    .map((m, i) => {
      const st = milestoneStatus(m, v.now, hasMed);
      const deposited = m.depositedAt !== 0;
      const delivered = m.deliverable !== null;
      const open = !st.closed;
      // Paying late doesn't reopen a review: the client reads that before the Deposit button, not after.
      const late = open ? lateDepositNote(m, v.now) : null;
      const lateEnd = late ? reviewEndsIfPaidAt(m, v.now) : 0;
      const acts = !s.accepted
        ? ""
        : [
            open && !deposited ? btn(v, "deposit", `Deposit ${fmtAmount(m.terms.amount)}`, { index: i, role: "client", kind: "primary" }) : "",
            open && delivered && deposited ? btn(v, "approve", "Approve delivery", { index: i, role: "client", kind: "primary" }) : "",
            // The contract refuses a dispute from the end of the review window on (TooLate): the button goes with the window.
            open && delivered && deposited && !m.disputedAt && v.now < reviewEnds(m) ? btn(v, "dispute", "Dispute", { index: i, role: "client" }) : "",
            open && deposited && refundable(m, v.now) ? btn(v, "refund", "Refund", { index: i, role: "client", kind: "ghost" }) : "",
          ].join("");
      return `<div class="bill-row tone-${st.tone}">
        <div class="bill-mod"><b>${esc(m.terms.module)}</b><span class="num">${tok(m.terms.amount)}</span></div>
        <div class="bill-st">${st.label}${st.until ? ` <span class="muted">${st.untilLabel} ${cd(st.until)}</span>` : ""}${
          m.deliverable && open ? `<code class="hash" title="${m.deliverable}">${short(m.deliverable, 6, 4)}</code>` : ""
        }${late ? `<span class="bill-late">${late}${v.now < lateEnd ? ` <span class="muted">${cd(lateEnd)} left</span>` : ""}</span>` : ""}</div>
        ${acts ? `<div class="bill-acts">${acts}<span class="signs-as">signs as Client</span></div>` : ""}
      </div>`;
    })
    .join("");
  const owed = s.owed.client;
  return `<section class="billing" id="billing">
    <header class="bill-head">
      <div><h3>Agreement with ${esc(isShop(s) ? "Northwind Studio" : "the vendor")}</h3>
      <p class="muted">Your deposit waits in the contract. The vendor is paid when you approve the delivery, or when the review window ends without a dispute.</p></div>
      <div class="bill-bal"><span class="muted">Your balance</span><b class="num">${s.balances.client === null ? "n/a" : tok(s.balances.client)}</b></div>
    </header>
    ${
      s.accepted
        ? ""
        : `<div class="accept">${seal(s.code)}${plainTerms(s)}<p>${esc(cap(vendorName))} proposed these terms. Accepting restates the token, the total (${tok(total)}) and the mediator (${
            hasMed ? `<code title="${s.parties.mediator}">${short(s.parties.mediator!, 4, 4)}</code>, who decides a dispute` : "none"
          }), so a different deal can't be signed by mistake.</p>${
            expired
              ? `<p class="bad">These terms expired: a due date and its grace already passed, so the contract refuses them. The demo's clocks are short on purpose. The vendor can extend the due date, or propose the same terms again.</p>`
              : ""
          }<div class="bill-acts">${
            expired
              ? // The contract would refuse an accept now (TermsExpired): the button that works comes first, and Accept says why it is off.
                `<button class="btn primary" data-act="repropose">Propose the terms again</button>${btn(v, "accept", "Accept terms", { role: "client", wait: "These terms expired: the contract refuses them" })}`
              : `${btn(v, "accept", "Accept terms", { role: "client", kind: "primary" })}<span class="signs-as">signs as Client</span>`
          }</div></div>`
    }
    ${owed > 0n ? `<div class="owed">${tok(owed)} is waiting for you. ${btn(v, "withdraw-client", "Withdraw", { role: "any" })}</div>` : ""}
    <div class="bill-rows">${rows}</div>
  </section>`;
}

export function clientPane(v: ViewState): string {
  const s = v.snap;
  const shop = !s || isShop(s);
  const modules = s?.modules ?? SHOP_MODULES;
  const head = `
    <header class="erp-head">
      <div class="erp-brand"><span class="erp-mark" aria-hidden="true">${shop ? "A" : "C"}</span><div><h2>${shop ? "Aurora Joias" : "Client's software"}</h2><p>${
        shop ? "Back office" : "Modules this agreement governs"
      }</p></div></div>
      <nav class="erp-nav" aria-label="Modules">
        ${modules
          .map((m) => {
            const st = s?.access[m]?.state ?? "Active";
            return `<a class="nav-i st-${st}" href="#mod-${esc(m)}"><i></i>${m === "reports" ? "Reports" : esc(cap(m))}<span class="nav-st">${STATE_WORD[st]}</span></a>`;
          })
          .join("")}
      </nav>
      ${s ? keyLine(v, "client", s.parties.client) : ""}
    </header>`;
  if (!s) return head + `<div class="pane-empty">The client's software appears here.</div>`;
  const mods = s.modules
    .map((m) => (m === "inventory" ? inventoryModule(v, s.access[m]) : m === "reports" ? reportsModule(v, s.access[m]) : genericModule(v, m, s.access[m])))
    .join("");
  return `${head}
    <div class="erp-body ${shop ? "" : "is-generic"}">
      ${mods}
      ${billing(v)}
    </div>
    <footer class="erp-foot">Software by ${shop ? "Northwind Studio" : "the vendor"}. Module access is read from the agreement on Stellar ${
      v.chain.kind === "mock" ? "(mock chain)" : "testnet"
    } through the paid-to-run SDK (<code>PaidToRun.access</code>, <code>canWrite</code>).</footer>`;
}

/* ---------------------------------------------------------------- setup */

export function setupView(v: ViewState, steps: SetupStep[] | null, error: string | null): string {
  const mock = v.chain.kind === "mock";
  const keys = v.chain.state.keys;
  // Keys without an agreement: a setup that stopped part-way. It resumes, it doesn't start over.
  const resumable = !mock && !v.chain.state.contractId && !!(keys.vendor || keys.client || keys.issuer);
  const list = steps
    ? `<ol class="setup-steps">${steps
        .map(
          (s) => `<li class="ss-${s.state}"><i></i><div><span>${esc(s.label)}</span>${
            s.txHash ? ` ${link(v.chain, "tx", s.txHash, short(s.txHash, 6, 4))}` : ""
          }${s.state === "failed" && s.detail ? `<p class="bad">${esc(s.detail)}</p>` : ""}</div></li>`,
        )
        .join("")}</ol>`
    : "";
  return `<div class="setup">
    <h1>Watch software follow the payment.</h1>
    <p class="lede">Aurora Joias runs a back office built by Northwind Studio. Each module is paid by one milestone of an agreement on Stellar, and the software asks that agreement what it may do. Leave inventory unpaid and watch it go to grace, then read-only, without anyone deleting a thing.</p>
    <div class="setup-actions">
      ${steps && !error ? "" : `<button class="btn primary big" data-act="setup">${error ? "Retry setup" : resumable ? "Resume setup" : "New demo agreement"}</button>`}
      ${mock || steps || error || resumable ? "" : `<button class="btn big ghost" data-act="setup-wallet" title="The client's side is signed in your own wallet; vendor, issuer and mediator stay on test keys">Use my wallet as the client</button>`}
      <button class="btn big ghost" data-act="open">Open existing agreement</button>
      ${error && !mock ? `<a class="btn big ghost" id="try-mock" href="?mock=1">Run it without a network (mock)</a>` : ""}
    </div>
    ${list}
    ${error ? `<p class="setup-err">${esc(error)}${mock ? "" : " The mock runs the same contract rules in this page, labelled as a mock, with nothing sent to the network."}</p>` : ""}
    <p class="fine">${
      mock
        ? "Mock chain: the contract's rules run in this page, with a clock you can speed up. Nothing touches the network."
        : `Creates four keys in this browser's localStorage (vendor, client, token issuer, and a neutral mediator named in the terms). Stellar testnet only: they hold play money from friendbot and a demo ${ASSET_CODE} token. Terms: inventory 300 ${ASSET_CODE} due in ${fmtDuration(DEMO_DUE)} with ${fmtDuration(DEMO_GRACE)} of grace, short on purpose so you can watch it; reports 400 ${ASSET_CODE} due in 7 days. With <b>Use my wallet as the client</b>, the client's side is signed in your Varial wallet (formerly Freighter) set to Testnet instead of a test key: it adds a trustline for the demo token to that account and asks you to approve each client action.`
    }</p>
  </div>`;
}

/* ------------------------------------------------------------------ log */

export interface LogEntry {
  id: number;
  at: number;
  actor: string;
  label: string;
  /** "unknown": sent, but no confirmation in time; it may have landed. */
  status: "pending" | "confirmed" | "failed" | "unknown";
  phase?: string;
  hash?: string;
  error?: string;
}

export function logView(v: ViewState, entries: LogEntry[]): string {
  if (!entries.length) return `<p class="log-empty">Transactions sent from this browser appear here${v.chain.kind === "mock" ? " (simulated in mock mode)" : ", with links to stellar.expert"}.</p>`;
  return `<ol>${entries
    .map(
      (e) => `<li class="lg-${e.status}">
        <time>${new Date(e.at).toLocaleTimeString("en-US", { hour12: false })}</time>
        <span class="lg-actor">${esc(e.actor)}</span>
        <span class="lg-label">${esc(e.label)}</span>
        <span class="lg-status">${
          e.status === "pending"
            ? `<span class="spin"></span>${esc(e.phase ?? "pending")}`
            : e.status === "confirmed"
              ? `${icon.check}Confirmed`
              : e.status === "unknown"
                ? "May have landed"
                : "Failed"
        }</span>
        <span class="lg-detail">${e.hash ? link(v.chain, "tx", e.hash, short(e.hash, 8, 6)) : ""}${e.error ? `<span class="${e.status === "unknown" ? "warn" : "bad"}" title="${esc(e.error)}">${e.hash ? " " : ""}${esc(e.error)}</span>` : ""}</span>
      </li>`,
    )
    .join("")}</ol>`;
}

/** Mirrors the contract's refund rule, so the button only shows when it can work. */
function refundable(m: Milestone, now: number): boolean {
  if (now <= m.terms.deliverBy || m.onTime) return false;
  return m.deliveredAt === 0 || m.disputedAt !== 0 || now < reviewEnds(m);
}
