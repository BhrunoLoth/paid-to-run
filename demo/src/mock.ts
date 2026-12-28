/**
 * `?mock=1`: the agreement's rules (rules.ts, checked against the contract)
 * replayed in memory, with a clock that can run fast, so the whole flow can
 * be clicked through without a network. Nothing here is on chain.
 */
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { AGREEMENT_WASM_HASH, ASSET_CODE, demoTerms } from "./config";
import type { PaidToRun } from "../../sdk/src/index";
import { mockAccess, readAccess } from "./access";
import { randomHex } from "./format";
import type { DemoState } from "./store";
import type { Action, SetupResult, SetupStep, Snapshot, TxPhase, TxResult } from "./types";
import { modulesOf, type Chain } from "./chain";
import { accessOf, applyAction, fresh, type AgreementState } from "./rules";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const LEDGER_SECS = 5;

type MockAgreement = AgreementState;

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

  /* ---------- Chain */

  async read(contractId: string): Promise<Snapshot> {
    await sleep(120);
    const a = this.get(contractId);
    const now = this.now();
    const milestones = structuredClone(a.milestones);
    const modules = modulesOf(milestones);
    let ptr = this.sdk.get(contractId);
    if (!ptr) this.sdk.set(contractId, (ptr = mockAccess(contractId, (m) => accessOf(this.get(contractId), m, this.now()))));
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
      asset: { code: ASSET_CODE, name: null },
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
      applyAction(this.get(contractId), contractId, action, Math.floor(this.now()), snap);
    } finally {
      this.agreements.set(contractId, real);
    }
    onPhase("signing");
    await sleep(this.latency / 3);
    onPhase("sending");
    await sleep(this.latency / 2);
    onPhase("confirming");
    await sleep(this.latency);
    applyAction(this.get(contractId), contractId, action, Math.floor(this.now()), snap);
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

/** A well-formed (checksummed) contract ID that exists nowhere. */
function fakeContractId(): string {
  const a = new Uint8Array(32);
  crypto.getRandomValues(a);
  return StrKey.encodeContract(a);
}

