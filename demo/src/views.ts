/** HTML for each part of the page. Pure functions of the current view state. */
import { ASSET_CODE } from "./config";
import type { Chain } from "./chain";
import { summarize, usd, type ErpData } from "./erp";
import { esc, fmtAmount, fmtDuration, fmtWhen, short } from "./format";
import { milestoneStatus, reviewEnds, type Phase } from "./status";
import type { AccessInfo, AccessState, Milestone, Role, SetupStep, Snapshot } from "./types";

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
}

/* ------------------------------------------------------------- helpers */

export const icon = {
  lock: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M4.5 7V5a3.5 3.5 0 0 1 7 0v2" fill="none" stroke="currentColor" stroke-width="1.5"/><rect x="3" y="7" width="10" height="7" rx="1.5" fill="currentColor"/></svg>`,
  warn: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 1.5 15 14H1L8 1.5Z" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linejoin="round"/><path d="M8 6v4" stroke="currentColor" stroke-width="1.6"/><circle cx="8" cy="12" r=".9" fill="currentColor"/></svg>`,
  check: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="m3 8.5 3 3 7-7" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  out: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M9 3h4v4M13 3 7 9M11 10v3H3V5h3" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
  infinity: `<svg viewBox="0 0 20 12" aria-hidden="true"><path d="M5 2.5C2.5 2.5 1.5 4.5 1.5 6s1 3.5 3.5 3.5C8 9.5 12 2.5 15 2.5c2.5 0 3.5 2 3.5 3.5s-1 3.5-3.5 3.5C12 9.5 8 2.5 5 2.5Z" fill="none" stroke="currentColor" stroke-width="1.5"/></svg>`,
  download: `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="M8 2v8m-3.5-3L8 10.5 11.5 7M3 13.5h10" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`,
};

const cd = (until: number) => `<span class="cd" data-until="${until}"></span>`;
const tok = (v: bigint) => `${fmtAmount(v)} <span class="unit">${ASSET_CODE}</span>`;

function link(chain: Chain, kind: "tx" | "contract", id: string, text: string): string {
  const url = kind === "tx" ? chain.txUrl(id) : chain.contractUrl(id);
  return url
    ? `<a href="${url}" target="_blank" rel="noopener" class="ext">${esc(text)}${icon.out}</a>`
    : `<span class="ext mock" title="Mock chain: not on stellar.expert">${esc(text)}</span>`;
}

function btn(v: ViewState, act: string, label: string, opts: { index?: number; role?: Role | "any"; kind?: string; title?: string } = {}): string {
  const key = opts.index === undefined ? act : `${act}:${opts.index}`;
  const role = opts.role;
  const signable = role === "any" ? (["vendor", "client", "issuer"] as Role[]).some(v.canSign) : role ? v.canSign(role) : true;
  const isBusy = v.busy === key;
  const disabled = !!v.busy || !signable;
  const title = !signable ? "This browser doesn't hold the key that signs this" : opts.title ?? "";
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

export function accessChip(a: AccessInfo | undefined, withUntil = true): string {
  if (!a) return "";
  const s = a.state;
  const until = withUntil && a.until && s === "Grace" ? ` <span class="chip-sub">${cd(a.until)} left</span>` : "";
  const ico = s === "ReadOnly" ? icon.lock : s === "Perpetual" ? icon.infinity : s === "Grace" ? icon.warn : `<i class="dot"></i>`;
  return `<span class="chip st-${s}">${ico}${STATE_WORD[s]}${until}</span>`;
}

/* -------------------------------------------------------------- top bar */

export function topbarInfo(v: ViewState): string {
  const s = v.snap;
  if (!s) return `<span class="muted">No agreement open</span>`;
  const err = v.readError ? `<span class="read-err" title="${esc(v.readError)}">Read failed, retrying</span>` : "";
  return `
    <span class="tb-item">Agreement ${link(v.chain, "contract", s.contractId, short(s.contractId, 4, 4))}</span>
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
  const st = milestoneStatus(m, v.now);
  const t = m.terms;
  const graceEnd = t.due + t.grace;
  const deposited = m.depositedAt !== 0;
  const delivered = m.deliveredAt !== 0;
  const reviewEnd = deposited && delivered ? reviewEnds(m) : 0;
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
        ? v.now < reviewEnd && !m.released && !m.refunded
          ? `${cd(reviewEnd)} left`
          : v.now < reviewEnd
            ? "Closed early"
            : `Ended ${when(reviewEnd)}`
        : `${fmtDuration(t.review)}, not started`,
    ),
    field("Dispute", m.disputedAt ? `<span class="bad">Opened ${when(m.disputedAt)}</span>` : `<span class="muted">None</span>`),
    field("Paid", paid),
  ].join("");

  const open = !st.closed;
  const actions = open
    ? [
        s.accepted ? btn(v, "deliver", delivered ? "Deliver a fix" : "Deliver", { index: i, role: "vendor", kind: "primary" }) : "",
        !deposited ? btn(v, "extend", "Extend due", { index: i, role: "vendor" }) : "",
        deposited ? btn(v, "settle", "Settle", { index: i, role: "vendor", title: "Needs both signatures" }) : "",
        delivered ? btn(v, "release", "Release", { index: i, role: "any", title: "Anyone can send this once the review window ends" }) : "",
      ].join("")
    : "";

  return `
  <article class="ms tone-${st.tone}" data-ms="${i}">
    <header class="ms-head">
      <div class="ms-title">
        <h3>${esc(t.module)}</h3>
        <span class="amount">${tok(t.amount)}</span>
      </div>
      <div class="ms-access"><span class="muted">Module access</span>${accessChip(access)}</div>
    </header>
    <div class="ms-status">
      <span class="status-label">${st.label}</span>
      ${st.until ? `<span class="muted">${st.untilLabel} ${cd(st.until)}</span>` : ""}
    </div>
    ${stepper(m, st.phase, st.closed)}
    <dl class="fields">${fields}</dl>
    ${actions ? `<div class="actions">${actions}</div>` : ""}
  </article>`;
}

export function vendorPane(v: ViewState): string {
  const s = v.snap;
  const who = s ? keyLine(v, "vendor", s.parties.vendor) : "";
  const head = `
    <header class="pane-head">
      <div class="brand-v"><span class="mark-v" aria-hidden="true"></span><div><h2>Northwind Studio</h2><p>Vendor console</p></div></div>
      ${who}
    </header>`;
  if (!s) return head + `<div class="pane-empty">The vendor's view of the agreement appears here.</div>`;
  const total = s.milestones.reduce((a, m) => a + m.terms.amount, 0n);
  const received = s.milestones.reduce((a, m) => a + (m.released ? m.paid : 0n), 0n);
  const owed = s.owed.vendor;
  const summary = `
    <section class="deal">
      <div class="deal-row">
        <div><span class="k">Client</span><code class="addr">${short(s.parties.client, 6, 6)}</code></div>
        <div><span class="k">Agreement total</span><span class="num">${tok(total)}</span></div>
        <div><span class="k">Released to you</span><span class="num">${tok(received)}</span></div>
        <div><span class="k">Held in contract</span><span class="num">${s.balances.contract === null ? "n/a" : tok(s.balances.contract)}</span></div>
      </div>
      <p class="deal-state ${s.accepted ? "ok" : "warn"}">${
        s.accepted
          ? `${icon.check}Client accepted these terms. They can't change now.`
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
    <span>${local ? (mock ? "Mock key" : "Testnet key in this browser") : "View only: key not in this browser"}</span>
  </div>`;
}

/* --------------------------------------------------------- client pane */

function banner(module: string, a: AccessInfo | undefined, accepted: boolean): string {
  if (!a) return "";
  const name = module[0].toUpperCase() + module.slice(1);
  switch (a.state) {
    case "Grace":
      return `<div class="banner b-grace" role="status">${icon.warn}<p><b>Payment overdue.</b> ${name} keeps working for ${cd(a.until)}, then it becomes read-only. Your data stays.</p></div>`;
    case "ReadOnly":
      return `<div class="banner b-ro" role="status">${icon.lock}<p><b>Read-only.</b> This module's milestone is unpaid. Viewing and export still work and nothing is deleted. Editing returns as soon as it's paid.</p></div>`;
    case "Perpetual":
      return "";
    case "Active":
      if (!accepted) return `<div class="banner b-info"><p>Agreement not accepted yet, so nothing can be restricted.</p></div>`;
      return a.until ? `<div class="note-due">Payment due in ${cd(a.until)}</div>` : "";
  }
}

function moduleHead(title: string, module: string, a: AccessInfo | undefined): string {
  return `<header class="mod-head">
    <h3>${title}</h3>
    <span class="mod-key">module <code>${module}</code></span>
    ${a?.state === "Perpetual" ? `<span class="chip st-Perpetual" title="Paid in full: this module can never be restricted">${icon.infinity}Yours for good</span>` : accessChip(a)}
  </header>`;
}

function inventoryModule(v: ViewState, a: AccessInfo | undefined, accepted: boolean): string {
  const ro = a?.state === "ReadOnly";
  const rows = v.erp.items
    .map(
      (it, i) => `<tr>
      <td><code>${esc(it.sku)}</code></td>
      <td>${esc(it.name)}</td>
      <td class="muted">${esc(it.metal)}</td>
      <td class="r num ${it.stock <= 2 ? "low" : ""}">${it.stock}</td>
      <td class="r num">${usd(it.price)}</td>
      <td class="r">${ro ? `<span class="lock-cell" title="Read-only">${icon.lock}</span>` : `<button class="link-btn" data-erp="edit-item" data-index="${i}">Edit</button>`}</td>
    </tr>`,
    )
    .join("");
  return `<section class="mod st-${a?.state ?? "Active"} ${ro ? "is-ro" : ""}" data-module="inventory" id="mod-inventory">
    ${moduleHead("Inventory", "inventory", a)}
    ${banner("inventory", a, accepted)}
    <div class="mod-tools">
      <button class="btn small" data-erp="add-item" ${ro ? "disabled" : ""}>Add item</button>
      <button class="btn small ghost" data-erp="export-inventory">${icon.download}Export CSV</button>
    </div>
    <div class="table-wrap"><table class="grid">
      <thead><tr><th>SKU</th><th>Item</th><th>Metal</th><th class="r">Stock</th><th class="r">Price</th><th></th></tr></thead>
      <tbody>${rows}</tbody>
    </table></div>
  </section>`;
}

function reportsModule(v: ViewState, a: AccessInfo | undefined, accepted: boolean): string {
  const ro = a?.state === "ReadOnly";
  const s = summarize(v.erp);
  const max = Math.max(1, ...s.byCategory.map((c) => c.total));
  return `<section class="mod st-${a?.state ?? "Active"} ${ro ? "is-ro" : ""}" data-module="reports" id="mod-reports">
    ${moduleHead("Sales report", "reports", a)}
    ${banner("reports", a, accepted)}
    <div class="mod-tools">
      <button class="btn small" data-erp="record-sale" ${ro ? "disabled" : ""}>Record sale</button>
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

function billing(v: ViewState): string {
  const s = v.snap!;
  const total = s.milestones.reduce((a, m) => a + m.terms.amount, 0n);
  const rows = s.milestones
    .map((m, i) => {
      const st = milestoneStatus(m, v.now);
      const deposited = m.depositedAt !== 0;
      const delivered = m.deliverable !== null;
      const open = !st.closed;
      const acts = !s.accepted
        ? ""
        : [
            open && !deposited ? btn(v, "deposit", `Deposit ${fmtAmount(m.terms.amount)}`, { index: i, role: "client", kind: "primary" }) : "",
            open && delivered && deposited ? btn(v, "approve", "Approve delivery", { index: i, role: "client", kind: "primary" }) : "",
            open && delivered && deposited && !m.disputedAt ? btn(v, "dispute", "Dispute", { index: i, role: "client" }) : "",
            open && deposited && refundable(m, v.now)
              ? btn(v, "refund", "Refund", { index: i, role: "client", kind: "ghost" })
              : "",
          ].join("");
      return `<div class="bill-row tone-${st.tone}">
        <div class="bill-mod"><b>${esc(m.terms.module)}</b><span class="num">${tok(m.terms.amount)}</span></div>
        <div class="bill-st">${st.label}${st.until ? ` <span class="muted">${st.untilLabel} ${cd(st.until)}</span>` : ""}${
          m.deliverable && open ? `<code class="hash" title="${m.deliverable}">${short(m.deliverable, 6, 4)}</code>` : ""
        }</div>
        <div class="bill-acts">${acts}</div>
      </div>`;
    })
    .join("");
  const owed = s.owed.client;
  return `<section class="billing">
    <header class="bill-head">
      <div><h3>Agreement with Northwind Studio</h3>
      <p class="muted">Your money waits in the contract until you approve the work.</p></div>
      <div class="bill-bal"><span class="muted">Your balance</span><b class="num">${s.balances.client === null ? "n/a" : tok(s.balances.client)}</b></div>
    </header>
    ${
      s.accepted
        ? ""
        : `<div class="accept"><p>Northwind Studio proposed these terms. Accepting restates the token and the total (${tok(total)}), so a different deal can't be signed by mistake.</p>${btn(v, "accept", "Accept terms", { role: "client", kind: "primary" })}</div>`
    }
    ${owed > 0n ? `<div class="owed">${tok(owed)} is waiting for you. ${btn(v, "withdraw-client", "Withdraw", { role: "any" })}</div>` : ""}
    <div class="bill-rows">${rows}</div>
  </section>`;
}

export function clientPane(v: ViewState): string {
  const s = v.snap;
  const head = `
    <header class="erp-head">
      <div class="erp-brand"><span class="erp-mark" aria-hidden="true">A</span><div><h2>Aurora Joias</h2><p>Back office</p></div></div>
      <nav class="erp-nav" aria-label="Modules">
        ${(s?.modules ?? ["inventory", "reports"]).map((m) => `<a class="nav-i st-${s?.access[m]?.state ?? "Active"}" href="#mod-${m}"><i></i>${m === "reports" ? "Reports" : "Inventory"}</a>`).join("")}
      </nav>
      ${s ? keyLine(v, "client", s.parties.client) : ""}
    </header>`;
  if (!s) return head + `<div class="pane-empty">The client's software appears here.</div>`;
  return `${head}
    <div class="erp-body">
      ${inventoryModule(v, s.access.inventory, s.accepted)}
      ${reportsModule(v, s.access.reports, s.accepted)}
      ${billing(v)}
    </div>
    <footer class="erp-foot">Software by Northwind Studio. Module access is read from the agreement on Stellar ${v.chain.kind === "mock" ? "(mock chain)" : "testnet"}.</footer>`;
}

/* ---------------------------------------------------------------- setup */

export function setupView(v: ViewState, steps: SetupStep[] | null, error: string | null): string {
  const mock = v.chain.kind === "mock";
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
      ${steps && !error ? "" : `<button class="btn primary big" data-act="setup">${error ? "Retry setup" : "New demo agreement"}</button>`}
      <button class="btn big ghost" data-act="open">Open existing agreement</button>
    </div>
    ${list}
    ${error ? `<p class="setup-err">${esc(error)}</p>` : ""}
    <p class="fine">${
      mock
        ? "Mock chain: the contract's rules run in this page, with a clock you can speed up. Nothing touches the network."
        : `Creates three keys in this browser's localStorage (vendor, client, token issuer). Stellar testnet only: they hold play money from friendbot and a demo ${ASSET_CODE} token. Terms: inventory 300 ${ASSET_CODE} due in 3 min with 3 min of grace; reports 400 ${ASSET_CODE} due in 7 days.`
    }</p>
  </div>`;
}

/* ------------------------------------------------------------------ log */

export interface LogEntry {
  id: number;
  at: number;
  actor: string;
  label: string;
  status: "pending" | "confirmed" | "failed";
  phase?: string;
  hash?: string;
  error?: string;
}

export function logView(v: ViewState, entries: LogEntry[]): string {
  if (!entries.length) return `<p class="log-empty">Transactions sent from this browser appear here, with links to stellar.expert.</p>`;
  return `<ol>${entries
    .map(
      (e) => `<li class="lg-${e.status}">
        <time>${new Date(e.at).toLocaleTimeString("en-US", { hour12: false })}</time>
        <span class="lg-actor">${esc(e.actor)}</span>
        <span class="lg-label">${esc(e.label)}</span>
        <span class="lg-status">${e.status === "pending" ? `<span class="spin"></span>${esc(e.phase ?? "pending")}` : e.status === "confirmed" ? `${icon.check}Confirmed` : "Failed"}</span>
        <span class="lg-detail">${e.hash ? link(v.chain, "tx", e.hash, short(e.hash, 8, 6)) : e.error ? `<span class="bad">${esc(e.error)}</span>` : ""}</span>
      </li>`,
    )
    .join("")}</ol>`;
}

/** Mirrors the contract's refund rule, so the button only shows when it can work. */
function refundable(m: Milestone, now: number): boolean {
  if (now <= m.terms.deliverBy || m.onTime) return false;
  return m.deliveredAt === 0 || m.disputedAt !== 0 || now < reviewEnds(m);
}
