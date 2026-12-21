/**
 * `?mock=1`: the agreement contract's rules replayed in memory, with a clock
 * that can run fast. Mirrors contracts/agreement/src/lib.rs closely enough to
 * click through the whole flow without a network. Nothing here is on chain.
 */
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { AGREEMENT_WASM_HASH, ASSET_CODE, demoTerms, disputePeriod } from "./config";
import type { PaidToRun } from "../../sdk/src/index";
import { mockAccess, readAccess } from "./access";
import { contractError, tokenError } from "./errors";
import { randomHex } from "./format";
import { reviewEnds } from "./status";
import type { DemoState } from "./store";
import type { TermsInput } from "./config";
import type { AccessInfo, AccessState, Action, Milestone, SetupResult, SetupStep, Snapshot, TxPhase, TxResult } from "./types";
import { modulesOf, type Chain } from "./chain";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LEDGER_SECS = 5;

interface MockAgreement {
  parties: { vendor: string; client: string; token: string; mediator: string | null };
  milestones: Milestone[];
  accepted: boolean;
  owed: Map<string, bigint>;
  balances: Map<string, bigint>;
}

export class MockChain implements Chain {
  readonly kind = "mock" as const;
  /** Mock keys are never real: the mock signs everything itself. */
  readonly state: DemoState = { keys: {}, addresses: {} };
  private agreements = new Map<string, MockAgreement>();
  private genesis = Math.floor(Date.now() / 1000);
  /** Clock anchor: chain time = anchorChain + (Date.now() - anchorReal) * speed. */
  private anchorReal = Date.now();
  private anchorChain = Date.now() / 1000;
  private speedX = 1;
  /** Latency of a mock transaction, ms per phase. */
  latency = 450;
  /** One SDK client per agreement, reading through the SDK's `reader` option. */
  private sdk = new Map<string, PaidToRun>();

  save(): void {}

  now(): number {
    return this.anchorChain + ((Date.now() - this.anchorReal) / 1000) * this.speedX;
  }

  get speed(): number {
    return this.speedX;
  }

  setSpeed(x: number): void {
    this.anchorChain = this.now();
    this.anchorReal = Date.now();
    this.speedX = x;
  }

  advance(secs: number): void {
    this.anchorChain += secs;
  }

  txUrl(): null {
    return null;
  }

  contractUrl(): null {
    return null;
  }

  private ledger(): number {
    return 1_200_000 + Math.floor((this.now() - this.genesis) / LEDGER_SECS);
  }

  private get(id: string): MockAgreement {
    const a = this.agreements.get(id);
    if (!a) throw new Error(`No agreement ${id.slice(0, 6)}… in the mock chain. Start a new demo agreement.`);
    return a;
  }

  /* ---------- contract rules (lib.rs) */

  private closed(m: Milestone): boolean {
    return m.released || m.refunded;
  }

  access(a: MockAgreement, module: string, now: number): AccessInfo {
    const mine = a.milestones.filter((m) => m.terms.module === module);
    if (!mine.length) throw contractError(4);
    if (!a.accepted) return { state: "Active", until: 0 };
    if (mine.every((m) => m.released && m.paid === m.terms.amount)) return { state: "Perpetual", until: 0 };
    let out: AccessInfo = { state: "Active", until: 0 };
    for (const m of mine) {
      // Same skip rule as lib.rs `access`: paid, closed (unless split by the dispute timeout:
      // a split both signed or the mediator's ruling lifts it), or not delivered on time with
      // the deadline passed.
      const closed = this.closed(m);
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

  private payOut(a: MockAgreement, contractId: string, to: string, amount: bigint): void {
    if (amount <= 0n) return;
    // lib.rs `pay_out`: money that isn't there (an issuer clawback) fails the whole call.
    if ((a.balances.get(contractId) ?? 0n) < amount) throw contractError(18);
    a.balances.set(contractId, (a.balances.get(contractId) ?? 0n) - amount);
    a.balances.set(to, (a.balances.get(to) ?? 0n) + amount);
  }

  /** `snap`: what the caller read, for the arguments `accept` restates (token, total, mediator). */
  private apply(id: string, action: Action, snap?: Snapshot): void {
    const a = this.get(id);
    const now = Math.floor(this.now());
    const ms = a.milestones;
    const fn = action.fn;
    const err = (code: number) => contractError(code, fn);
    const at = (i: number) => {
      const m = ms[i];
      if (!m) throw err(2);
      return m;
    };
    const release = (m: Milestone) => {
      if (this.closed(m)) throw err(11);
      if (m.depositedAt === 0) throw err(7);
      if (m.deliveredAt === 0) throw err(8);
      m.released = true;
      m.paid = m.terms.amount;
      this.payOut(a, id, a.parties.vendor, m.terms.amount);
    };
    const split = (m: Milestone, toVendor: bigint | null, mediated = false) => {
      if (this.closed(m)) throw err(11);
      if (m.depositedAt === 0) throw err(7);
      const amount = m.terms.amount;
      const v = toVendor ?? amount / 2n;
      if (v < 0n || v > amount) throw err(1);
      m.released = true;
      m.paid = v;
      m.splitByTimeout = toVendor === null;
      m.mediated = mediated;
      this.payOut(a, id, a.parties.vendor, v);
      this.payOut(a, id, a.parties.client, amount - v);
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
        if (m.depositedAt !== 0 || this.closed(m)) throw err(3);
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
        if (this.closed(m)) throw err(11);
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
        if (this.closed(m)) throw err(11);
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
        if (this.closed(m)) throw err(11);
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
        if (this.closed(m)) throw err(11);
        if (m.depositedAt === 0) throw err(7);
        if (now <= m.terms.deliverBy) throw err(9);
        const lateStillOpen = m.disputedAt !== 0 || now < reviewEnds(m);
        if (m.onTime || (m.deliveredAt !== 0 && !lateStillOpen)) throw err(10);
        m.refunded = true;
        this.payOut(a, id, a.parties.client, m.terms.amount);
        return;
      }
      case "extend": {
        const m = at(action.index);
        if (this.closed(m)) throw err(11);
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
        this.payOut(a, id, to, owed);
        return;
      }
    }
  }

  /* ---------- Chain */

  async read(contractId: string): Promise<Snapshot> {
    await sleep(120);
    const a = this.get(contractId);
    const now = this.now();
    const milestones = structuredClone(a.milestones);
    const modules = modulesOf(milestones);
    let ptr = this.sdk.get(contractId);
    if (!ptr) this.sdk.set(contractId, (ptr = mockAccess(contractId, (m) => this.access(this.get(contractId), m, this.now()))));
    const access = await readAccess(ptr, modules);
    return {
      contractId,
      ledger: this.ledger(),
      ledgerTime: Math.floor(now),
      readAt: Date.now(),
      accepted: a.accepted,
      code: {
        state: "simulated",
        hash: AGREEMENT_WASM_HASH,
        detail: "Mock mode. On testnet this compares the contract's code hash with the published build before you sign.",
      },
      parties: { ...a.parties },
      milestones,
      modules,
      access,
      owed: { vendor: a.owed.get(a.parties.vendor) ?? 0n, client: a.owed.get(a.parties.client) ?? 0n },
      balances: {
        vendor: a.balances.get(a.parties.vendor) ?? 0n,
        client: a.balances.get(a.parties.client) ?? 0n,
        contract: a.balances.get(contractId) ?? 0n,
      },
    };
  }

  async invoke(contractId: string, action: Action, snap: Snapshot, onPhase: (p: TxPhase) => void): Promise<TxResult> {
    onPhase("simulating");
    await sleep(this.latency);
    // Simulate on a copy first, exactly like an RPC simulation: errors surface before anything is sent.
    const real = this.get(contractId);
    const copy: MockAgreement = {
      ...real,
      milestones: structuredClone(real.milestones),
      owed: new Map(real.owed),
      balances: new Map(real.balances),
    };
    this.agreements.set(contractId, copy);
    try {
      this.apply(contractId, action, snap);
    } finally {
      this.agreements.set(contractId, real);
    }
    onPhase("signing");
    await sleep(this.latency / 3);
    onPhase("sending");
    await sleep(this.latency / 2);
    onPhase("confirming");
    await sleep(this.latency);
    this.apply(contractId, action, snap);
    return { hash: randomHex(32), ledger: this.ledger() };
  }

  async setup(onStep: (steps: SetupStep[]) => void): Promise<SetupResult> {
    const steps: SetupStep[] = [
      { id: "keys", label: "Create vendor, client, issuer and mediator keys in this browser", state: "todo" },
      { id: "fund", label: "Fund the four accounts with friendbot", state: "todo" },
      { id: "issue", label: `Issue ${ASSET_CODE}: trustlines, 1000 to the client`, state: "todo" },
      { id: "sac", label: `Deploy the ${ASSET_CODE} token contract`, state: "todo" },
      { id: "deploy", label: "Vendor proposes the agreement (deploy with terms, naming the mediator)", state: "todo" },
    ];
    const vendor = Keypair.random().publicKey();
    const client = Keypair.random().publicKey();
    const mediator = Keypair.random().publicKey();
    const token = fakeContractId();
    const contractId = fakeContractId();
    for (const s of steps) {
      s.state = "doing";
      onStep(steps.map((x) => ({ ...x })));
      await sleep(this.latency);
      s.state = "done";
      if (s.id !== "keys" && s.id !== "fund") s.txHash = randomHex(32);
      if (s.id === "deploy") s.detail = contractId;
    }
    onStep(steps.map((x) => ({ ...x })));
    const now = Math.floor(this.now());
    this.agreements.set(contractId, {
      parties: { vendor, client, token, mediator },
      accepted: false,
      owed: new Map(),
      balances: new Map([[client, 1000n * 10_000_000n]]),
      milestones: demoTerms(now).map(fresh),
    });
    this.state.addresses = { vendor, client, mediator };
    this.state.contractId = contractId;
    this.state.token = token;
    return { contractId, token };
  }

  /**
   * An agreement this browser has no keys for, shaped like the real congress
   * case on testnet (deployments/testnet-congress.json): `stream` paid in
   * full, `support` delivered on time and never paid, grace over.
   */
  seedCongress(): string {
    const now = Math.floor(this.now());
    const DAY = 86_400;
    const U = 10_000_000n;
    const id = fakeContractId();
    const vendor = Keypair.random().publicKey();
    const client = Keypair.random().publicKey();
    const stream = fresh({ module: "stream", amount: 1200n * U, due: now - 20 * DAY, grace: 3 * DAY, deliverBy: now - 15 * DAY, review: 2 * DAY });
    Object.assign(stream, { depositedAt: now - 21 * DAY, deliveredAt: now - 18 * DAY, deliverable: randomHex(32), onTime: true, released: true, paid: stream.terms.amount });
    const support = fresh({ module: "support", amount: 300n * U, due: now - 6 * DAY, grace: 3 * DAY, deliverBy: now - 2 * DAY, review: 2 * DAY });
    Object.assign(support, { deliveredAt: now - 9 * DAY, deliverable: randomHex(32), onTime: true });
    this.agreements.set(id, {
      // Deployed before mediators existed: none named.
      parties: { vendor, client, token: fakeContractId(), mediator: null },
      accepted: true,
      owed: new Map(),
      balances: new Map([[client, 0n], [vendor, 1200n * U]]),
      milestones: [stream, support],
    });
    return id;
  }
}

function fresh(t: TermsInput): Milestone {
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

/** A well-formed (checksummed) contract ID that exists nowhere. */
function fakeContractId(): string {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return StrKey.encodeContract(a);
}

const RANK: Record<AccessState, number> = { Perpetual: 0, Active: 1, Grace: 2, ReadOnly: 3 };
function worse(a: AccessInfo, b: AccessInfo): AccessInfo {
  if (RANK[a.state] < RANK[b.state]) return b;
  if (RANK[a.state] > RANK[b.state]) return a;
  return a.until === 0 || (b.until !== 0 && b.until < a.until) ? b : a;
}
