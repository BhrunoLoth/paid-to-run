/**
 * The agreement contract's rules (contracts/agreement/src/lib.rs), restated in TypeScript so the
 * demo can run without a network. Pure functions on plain data: no clock, no storage, no UI.
 *
 * A restated rule can drift from the contract, so this file is checked against it: the contract's
 * own tests record what it does on scripted and random call sequences
 * (conformance/agreement-trace.json), and `npm run check:rules` replays every step here and
 * compares the result, the access states, each milestone and the balances.
 */
import { disputePeriod, type TermsInput } from "./config";
import { contractError, tokenError } from "./errors";
import { reviewEnds } from "./status";
import type { AccessInfo, AccessState, Action, Milestone, Snapshot } from "./types";

/** Everything the contract stores for one agreement, plus the token balances it moves. */
export interface AgreementState {
  parties: { vendor: string; client: string; token: string; mediator: string | null };
  milestones: Milestone[];
  accepted: boolean;
  owed: Map<string, bigint>;
  balances: Map<string, bigint>;
}

/** A milestone as the constructor stores it: terms only, nothing happened yet. */
export function fresh(t: TermsInput): Milestone {
  return {
    terms: { ...t },
    depositedAt: 0,
    deliveredAt: 0,
    deliverable: null,
    onTime: false,
    disputedAt: 0,
    released: false,
    refunded: false,
    paid: 0n,
    splitByTimeout: false,
    mediated: false,
  };
}

function isClosed(m: Milestone): boolean {
return m.released || m.refunded;
}

/** lib.rs `access`: what the software may do with `module` at `now` (seconds). */
export function accessOf(a: AgreementState, module: string, now: number): AccessInfo {
  const mine = a.milestones.filter((m) => m.terms.module === module);
  if (!mine.length) throw contractError(4);
  if (!a.accepted) return { state: "Active", until: 0 };
  if (mine.every((m) => m.released && m.paid === m.terms.amount)) return { state: "Perpetual", until: 0 };
  let out: AccessInfo = { state: "Active", until: 0 };
  for (const m of mine) {
    // Same skip rule as lib.rs `access`: paid, closed (unless split by the dispute timeout:
    // a split both signed or the mediator's ruling lifts it), or not delivered on time with
    // the deadline passed.
    const closed = isClosed(m);
    if ((m.depositedAt !== 0 && !closed) || (closed && !m.splitByTimeout) || (!m.onTime && now > m.terms.deliverBy)) continue;
    const graceEnd = m.terms.due + m.terms.grace;
    const info: AccessInfo =
      now <= m.terms.due
        ? { state: "Active", until: m.terms.due }
        : now <= graceEnd
          ? { state: "Grace", until: graceEnd }
          : { state: "ReadOnly", until: 0 };
    out = worse(out, info);
  }
  return out;
}

function payOut(a: AgreementState, contractId: string, to: string, amount: bigint): void {
  if (amount <= 0n) return;
  // lib.rs `pay_out`: money that isn't there (an issuer clawback) fails the whole call.
  if ((a.balances.get(contractId) ?? 0n) < amount) throw contractError(18);
  a.balances.set(contractId, (a.balances.get(contractId) ?? 0n) - amount);
  a.balances.set(to, (a.balances.get(to) ?? 0n) + amount);
}

/**
 * One contract call on the agreement `a` (whose contract ID is `id`) at `now` seconds. Throws the
 * contract's error, or changes `a`. `snap`: what the caller read, for the arguments `accept`
 * restates (token, total, mediator).
 */
export function applyAction(a: AgreementState, id: string, action: Action, now: number, snap?: Snapshot): void {
  const ms = a.milestones;
  const fn = action.fn;
  const err = (code: number) => contractError(code, fn);
  const at = (i: number) => {
    const m = ms[i];
    if (!m) throw err(2);
    return m;
  };
  const release = (m: Milestone) => {
    if (isClosed(m)) throw err(11);
    if (m.depositedAt === 0) throw err(7);
    if (m.deliveredAt === 0) throw err(8);
    m.released = true;
    m.paid = m.terms.amount;
    payOut(a, id, a.parties.vendor, m.terms.amount);
  };
  const split = (m: Milestone, toVendor: bigint | null, mediated = false) => {
    if (isClosed(m)) throw err(11);
    if (m.depositedAt === 0) throw err(7);
    const amount = m.terms.amount;
    const v = toVendor ?? amount / 2n;
    if (v < 0n || v > amount) throw err(1);
    m.released = true;
    m.paid = v;
    m.splitByTimeout = toVendor === null;
    m.mediated = mediated;
    payOut(a, id, a.parties.vendor, v);
    payOut(a, id, a.parties.client, amount - v);
  };

  switch (action.fn) {
    case "accept":
      if (a.accepted) throw err(6);
      if (snap) {
        // lib.rs `accept(token, total, mediator)`: what the client restates must match the terms.
        const total = snap.milestones.reduce((t, m) => t + m.terms.amount, 0n);
        const agreed = ms.reduce((t, m) => t + m.terms.amount, 0n);
        if (snap.parties.token !== a.parties.token || total !== agreed || snap.parties.mediator !== a.parties.mediator) throw err(14);
      }
      if (ms.some((m) => m.terms.due + m.terms.grace < now)) throw err(19);
      a.accepted = true;
      return;
    case "deposit": {
      if (!a.accepted) throw err(5);
      const m = at(action.index);
      if (m.depositedAt !== 0 || isClosed(m)) throw err(3);
      const bal = a.balances.get(a.parties.client) ?? 0n;
      // The token's own error (the SAC's BalanceError, #10), not the agreement's.
      if (bal < m.terms.amount) throw tokenError(10);
      a.balances.set(a.parties.client, bal - m.terms.amount);
      a.balances.set(id, (a.balances.get(id) ?? 0n) + m.terms.amount);
      m.depositedAt = Math.max(now, 1);
      return;
    }
    case "deliver": {
      if (!a.accepted) throw err(5);
      const m = at(action.index);
      if (isClosed(m)) throw err(11);
      if (now <= m.terms.deliverBy) m.onTime = true;
      m.deliverable = action.hash;
      m.deliveredAt = Math.max(now, 1);
      return;
    }
    case "approve": {
      const m = at(action.index);
      if (m.deliverable !== null && m.deliverable !== action.hash) throw err(13);
      release(m);
      return;
    }
    case "dispute": {
      const m = at(action.index);
      if (isClosed(m)) throw err(11);
      if (m.depositedAt === 0) throw err(7);
      if (m.deliverable === null) throw err(8);
      if (m.disputedAt !== 0) throw err(12);
      if (now >= reviewEnds(m)) throw err(15);
      m.disputedAt = Math.max(now, 1);
      return;
    }
    case "settle":
      split(at(action.index), action.toVendor);
      return;
    case "mediate": {
      // lib.rs `mediate`: only the named mediator, only on an open, disputed milestone.
      if (!a.parties.mediator) throw err(20);
      const m = at(action.index);
      if (isClosed(m)) throw err(11);
      if (m.disputedAt === 0) throw err(21);
      split(m, action.toVendor, true);
      return;
    }
    case "release": {
      const m = at(action.index);
      if (m.deliveredAt === 0) throw err(8);
      if (m.disputedAt !== 0) {
        // 30 days, or 60 when a mediator is named (a mediator who never rules can't freeze it).
        if (now < m.disputedAt + disputePeriod(!!a.parties.mediator)) throw err(12);
        split(m, null);
        return;
      }
      if (now < reviewEnds(m)) throw err(9);
      release(m);
      return;
    }
    case "refund": {
      const m = at(action.index);
      if (isClosed(m)) throw err(11);
      if (m.depositedAt === 0) throw err(7);
      if (now <= m.terms.deliverBy) throw err(9);
      const lateStillOpen = m.disputedAt !== 0 || now < reviewEnds(m);
      if (m.onTime || (m.deliveredAt !== 0 && !lateStillOpen)) throw err(10);
      m.refunded = true;
      payOut(a, id, a.parties.client, m.terms.amount);
      return;
    }
    case "extend": {
      const m = at(action.index);
      if (isClosed(m)) throw err(11);
      if (m.depositedAt !== 0) throw err(3);
      if (action.newDue <= m.terms.due) throw err(1);
      m.terms.due = action.newDue;
      return;
    }
    case "withdraw": {
      const to = action.to === "vendor" ? a.parties.vendor : a.parties.client;
      const owed = a.owed.get(to) ?? 0n;
      if (owed === 0n) throw err(16);
      a.owed.delete(to);
      payOut(a, id, to, owed);
      return;
    }
  }
}

const RANK: Record<AccessState, number> = { Perpetual: 0, Active: 1, Grace: 2, ReadOnly: 3 };
function worse(a: AccessInfo, b: AccessInfo): AccessInfo {
  if (RANK[a.state] < RANK[b.state]) return b;
  if (RANK[a.state] > RANK[b.state]) return a;
  return a.until === 0 || (b.until !== 0 && b.until < a.until) ? b : a;
}
