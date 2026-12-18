/**
 * All chain access lives here. The UI talks to a `Chain`; `TestnetChain` talks
 * to Stellar testnet through Soroban RPC, and `MockChain` (mock.ts) replays the
 * contract rules in memory for `?mock=1`.
 *
 * Reads are RPC simulations of the contract's view functions (no key, no fee),
 * the same way the SDK reads `access(module)`. Writes are simulated first, so a
 * contract error is shown before anything is signed or sent.
 */
import {
  Account,
  Address,
  Asset,
  BASE_FEE,
  Contract,
  Keypair,
  Operation,
  TransactionBuilder,
  authorizeEntry,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { AGREEMENT_WASM_HASH, ASSET_CODE, CLIENT_MINT, NETWORK, demoTerms, type TermsInput } from "./config";
import { ContractError, contractError, humanError, parseContractError } from "./errors";
import { loadState, saveState, type DemoState } from "./store";
import type {
  AccessInfo,
  AccessState,
  Action,
  Milestone,
  Parties,
  Role,
  SetupResult,
  SetupStep,
  Snapshot,
  TxPhase,
  TxResult,
} from "./types";

export interface Chain {
  readonly kind: "testnet" | "mock";
  /** Chain clock in unix seconds (the mock's runs fast on demand). */
  now(): number;
  /** Keys, addresses and the current agreement for this mode. */
  readonly state: DemoState;
  save(): void;
  read(contractId: string): Promise<Snapshot>;
  invoke(contractId: string, action: Action, snap: Snapshot, onPhase: (p: TxPhase) => void): Promise<TxResult>;
  setup(onStep: (steps: SetupStep[]) => void): Promise<SetupResult>;
  txUrl(hash: string): string | null;
  contractUrl(id: string): string | null;
}

/* ------------------------------------------------------------------ roles */

/** Who has to sign an action. `release` and `withdraw` may be sent by anyone. */
export function requiredSigners(action: Action): Role[] {
  switch (action.fn) {
    case "accept":
    case "deposit":
    case "approve":
    case "dispute":
    case "refund":
      return ["client"];
    case "deliver":
    case "extend":
      return ["vendor"];
    case "settle":
      return ["vendor", "client"];
    case "release":
    case "withdraw":
      return [];
  }
}

/** The key that pays the fee and signs the envelope, or null if none is local. */
export function sourceRole(action: Action, canSign: (r: Role) => boolean): Role | null {
  const req = requiredSigners(action);
  if (req.length) return req.every(canSign) ? req[0] : null;
  const prefer: Role[] = action.fn === "withdraw" ? [action.to, "vendor", "client", "issuer"] : ["vendor", "client", "issuer"];
  return prefer.find(canSign) ?? null;
}

/* --------------------------------------------------------------- parsing */

function num(v: unknown): number {
  return typeof v === "bigint" ? Number(v) : Number(v ?? 0);
}

function big(v: unknown): bigint {
  return typeof v === "bigint" ? v : BigInt((v as number | string | undefined) ?? 0);
}

function hex(v: unknown): string | null {
  if (v == null) return null;
  const bytes = v instanceof Uint8Array ? v : new Uint8Array(v as ArrayLike<number>);
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function hexToBytes(h: string): Uint8Array {
  const clean = h.replace(/^0x/, "");
  if (!/^[0-9a-fA-F]{64}$/.test(clean)) throw new Error("A delivery hash is 64 hex characters (sha256).");
  return Uint8Array.from(clean.match(/../g)!.map((b) => parseInt(b, 16)));
}

export function parseMilestone(n: Record<string, unknown>): Milestone {
  const t = n.terms as Record<string, unknown>;
  return {
    terms: {
      module: String(t.module),
      amount: big(t.amount),
      due: num(t.due),
      grace: num(t.grace),
      deliverBy: num(t.deliver_by),
      review: num(t.review),
    },
    depositedAt: num(n.deposited_at),
    deliveredAt: num(n.delivered_at),
    deliverable: hex(n.deliverable),
    onTime: Boolean(n.on_time),
    disputedAt: num(n.disputed_at),
    released: Boolean(n.released),
    refunded: Boolean(n.refunded),
    paid: big(n.paid),
  };
}

export function parseAccessInfo(n: unknown): AccessInfo {
  const v = n as { state: unknown; until: unknown };
  const tag = Array.isArray(v.state) ? v.state[0] : v.state;
  const states: AccessState[] = ["Active", "Grace", "ReadOnly", "Perpetual"];
  const state = states.find((s) => s === String(tag));
  if (!state) throw new Error(`unexpected access state: ${String(tag)}`);
  return { state, until: num(v.until) };
}

export function modulesOf(ms: Milestone[]): string[] {
  return [...new Set(ms.map((m) => m.terms.module))];
}

/* --------------------------------------------------------------- scvals */

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const u32 = (n: number) => nativeToScVal(n, { type: "u32" });
const u64 = (n: number | bigint) => nativeToScVal(BigInt(n), { type: "u64" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const addr = (a: string) => new Address(a).toScVal();
const bytes32 = (h: string) => xdr.ScVal.scvBytes(hexToBytes(h));

/** MilestoneTerms as a Soroban struct: a map with keys in sorted order. */
function termsScVal(t: TermsInput): xdr.ScVal {
  const fields: [string, xdr.ScVal][] = [
    ["amount", i128(t.amount)],
    ["deliver_by", u64(t.deliverBy)],
    ["due", u64(t.due)],
    ["grace", u64(t.grace)],
    ["module", sym(t.module)],
    ["review", u64(t.review)],
  ];
  fields.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return xdr.ScVal.scvMap(fields.map(([k, v]) => new xdr.ScMapEntry({ key: sym(k), val: v })));
}

function callArgs(action: Action, snap: Snapshot): { fn: string; args: xdr.ScVal[] } {
  switch (action.fn) {
    case "accept": {
      const total = snap.milestones.reduce((s, m) => s + m.terms.amount, 0n);
      return { fn: "accept", args: [addr(snap.parties.token), i128(total)] };
    }
    case "deposit":
      return { fn: "deposit", args: [addr(snap.parties.client), u32(action.index)] };
    case "deliver":
      return { fn: "deliver", args: [u32(action.index), bytes32(action.hash)] };
    case "approve":
      return { fn: "approve", args: [u32(action.index), bytes32(action.hash)] };
    case "dispute":
    case "refund":
    case "release":
      return { fn: action.fn, args: [u32(action.index)] };
    case "extend":
      return { fn: "extend", args: [u32(action.index), u64(action.newDue)] };
    case "settle":
      return { fn: "settle", args: [u32(action.index), i128(action.toVendor)] };
    case "withdraw":
      return { fn: "withdraw", args: [addr(action.to === "vendor" ? snap.parties.vendor : snap.parties.client)] };
  }
}

/* --------------------------------------------------------------- testnet */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class TestnetChain implements Chain {
  readonly kind = "testnet" as const;
  readonly state: DemoState;
  private readonly server = new rpc.Server(NETWORK.rpcUrl);
  /** Read-only calls are simulated from a random, unfunded account. */
  private readonly viewer = Keypair.random().publicKey();
  private partiesCache = new Map<string, { parties: Parties; modules: string[] }>();
  /** Local clock minus chain clock, in seconds, when they disagree by > 10 s. */
  private skew = 0;

  constructor() {
    this.state = loadState("testnet");
  }

  save(): void {
    saveState("testnet", this.state);
  }

  now(): number {
    return Date.now() / 1000 - this.skew;
  }

  txUrl(hash: string): string {
    return `${NETWORK.explorer}/tx/${hash}`;
  }

  contractUrl(id: string): string {
    return `${NETWORK.explorer}/contract/${id}`;
  }

  keypair(role: Role): Keypair | null {
    const s = this.state.keys[role];
    return s ? Keypair.fromSecret(s) : null;
  }

  /* ---------- reads */

  private async view(contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<{ value: unknown; ledger: number }> {
    const tx = new TransactionBuilder(new Account(this.viewer, "0"), {
      fee: BASE_FEE,
      networkPassphrase: NETWORK.passphrase,
    })
      .addOperation(new Contract(contractId).call(fn, ...args))
      .setTimeout(30)
      .build();
    const sim = await this.server.simulateTransaction(tx);
    if (rpc.Api.isSimulationError(sim)) {
      throw parseContractError(sim.error, fn) ?? new Error(`${fn}: ${sim.error.split("\n")[0]}`);
    }
    if (!sim.result) throw new Error(`${fn}: the simulation returned no result`);
    return { value: scValToNative(sim.result.retval), ledger: sim.latestLedger };
  }

  async read(contractId: string): Promise<Snapshot> {
    let fixed = this.partiesCache.get(contractId);
    const ledgerP = this.server.getLatestLedger().catch(() => null);
    const [msR, accR, partiesR] = await Promise.all([
      this.view(contractId, "milestones"),
      this.view(contractId, "accepted"),
      fixed ? Promise.resolve(null) : this.view(contractId, "parties"),
    ]);
    const milestones = (msR.value as Record<string, unknown>[]).map(parseMilestone);
    if (!fixed) {
      const p = partiesR!.value as Record<string, string>;
      fixed = { parties: { vendor: p.vendor, client: p.client, token: p.token }, modules: modulesOf(milestones) };
      this.partiesCache.set(contractId, fixed);
    }
    const { parties, modules } = fixed;
    const balance = (who: string) =>
      this.view(parties.token, "balance", [addr(who)])
        .then((r) => big(r.value))
        .catch(() => null);
    const [accessR, owedV, owedC, balV, balC, balK, latest] = await Promise.all([
      Promise.all(modules.map((m) => this.view(contractId, "access", [sym(m)]))),
      this.view(contractId, "owed", [addr(parties.vendor)]),
      this.view(contractId, "owed", [addr(parties.client)]),
      balance(parties.vendor),
      balance(parties.client),
      balance(contractId),
      ledgerP,
    ]);
    const access: Record<string, AccessInfo> = {};
    modules.forEach((m, i) => (access[m] = parseAccessInfo(accessR[i].value)));
    const ledger = Math.max(msR.ledger, accR.ledger, ...accessR.map((r) => r.ledger), latest?.sequence ?? 0);
    const closeTime = latest ? Number((latest as { closeTime?: string }).closeTime) : NaN;
    const ledgerTime = Number.isFinite(closeTime) && closeTime > 0 ? closeTime : null;
    if (ledgerTime) {
      const skew = Date.now() / 1000 - ledgerTime;
      this.skew = Math.abs(skew) > 10 ? skew : 0;
    }
    return {
      contractId,
      ledger,
      ledgerTime,
      readAt: Date.now(),
      accepted: Boolean(accR.value),
      parties,
      milestones,
      modules,
      access,
      owed: { vendor: big(owedV.value), client: big(owedC.value) },
      balances: { vendor: balV, client: balC, contract: balK },
    };
  }

  /* ---------- writes */

  async invoke(contractId: string, action: Action, snap: Snapshot, onPhase: (p: TxPhase) => void): Promise<TxResult> {
    const src = sourceRole(action, (r) => !!this.state.keys[r]);
    if (!src) throw new Error("This browser doesn't hold the key that has to sign this.");
    const cosigners = requiredSigners(action)
      .filter((r) => r !== src)
      .map((r) => this.keypair(r)!);
    const { fn, args } = callArgs(action, snap);
    const op = Operation.invokeContractFunction({ contract: contractId, function: fn, args });
    return this.submitSoroban(op, this.keypair(src)!, cosigners, fn, onPhase);
  }

  /**
   * Simulate, sign the auth entries of any co-signer, re-simulate with the
   * signatures in place, then sign the envelope, send and wait.
   */
  private async submitSoroban(
    op: xdr.Operation,
    source: Keypair,
    cosigners: Keypair[],
    fn: string,
    onPhase: (p: TxPhase) => void = () => {},
  ): Promise<TxResult & { returnValue?: xdr.ScVal }> {
    onPhase("simulating");
    const acct = await this.server.getAccount(source.publicKey());
    const seq = acct.sequenceNumber();
    const build = (o: xdr.Operation) =>
      new TransactionBuilder(new Account(source.publicKey(), seq), {
        fee: "10000",
        networkPassphrase: NETWORK.passphrase,
      })
        .addOperation(o)
        .setTimeout(120)
        .build();

    let tx = build(op);
    let sim = await this.server.simulateTransaction(tx);
    this.throwIfSimError(sim, fn);

    if (cosigners.length) {
      onPhase("signing");
      const ok = sim as rpc.Api.SimulateTransactionSuccessResponse;
      const validUntil = sim.latestLedger + 200;
      const auth = await Promise.all(
        (ok.result?.auth ?? []).map((entry) => {
          const creds = entry.credentials;
          // Testnet RPC returns address credentials as V2 (`addressV2`); accept both.
          const addr =
            creds.type === "sorobanCredentialsAddress"
              ? creds.address
              : creds.type === "sorobanCredentialsAddressV2"
                ? creds.addressV2
                : null;
          if (!addr) return entry;
          const who = Address.fromScAddress(addr.address).toString();
          const kp = cosigners.find((k) => k.publicKey() === who);
          return kp ? authorizeEntry(entry, kp, validUntil, NETWORK.passphrase) : entry;
        }),
      );
      const body = (tx.operations[0] as unknown as { func: xdr.HostFunction }).func;
      tx = build(Operation.invokeHostFunction({ func: body, auth }));
      sim = await this.server.simulateTransaction(tx);
      this.throwIfSimError(sim, fn);
    }

    onPhase("signing");
    const prepared = rpc.assembleTransaction(tx, sim).build();
    prepared.sign(source);
    return this.sendAndWait(prepared, onPhase, fn);
  }

  private throwIfSimError(sim: rpc.Api.SimulateTransactionResponse, fn: string): void {
    if (rpc.Api.isSimulationError(sim)) {
      throw parseContractError(sim.error, fn) ?? new Error(`Simulation failed: ${sim.error.split("\n")[0]}`);
    }
    if (rpc.Api.isSimulationRestore(sim)) {
      throw new Error("The agreement's ledger entries are archived and must be restored first (stellar contract restore).");
    }
  }

  private async sendAndWait(
    tx: Transaction,
    onPhase: (p: TxPhase) => void,
    fnName?: string,
  ): Promise<TxResult & { returnValue?: xdr.ScVal }> {
    onPhase("sending");
    const sent = await this.server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      const code = sent.errorResult?.result.type ?? "unknown";
      throw new Error(`The network rejected the transaction (${code}).`);
    }
    if (sent.status === "TRY_AGAIN_LATER") throw new Error("Testnet is busy. Try again in a few seconds.");
    onPhase("confirming");
    for (let i = 0; i < 60; i++) {
      const r = await this.server.getTransaction(sent.hash);
      if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        return { hash: sent.hash, ledger: r.ledger, returnValue: r.returnValue };
      }
      if (r.status === rpc.Api.GetTransactionStatus.FAILED) {
        const code = contractCodeIn(r.diagnosticEventsXdr ?? []);
        throw code ? contractError(code, fnName) : new Error(`Transaction ${sent.hash.slice(0, 8)}… failed on chain.`);
      }
      await sleep(1000);
    }
    throw new Error(`No confirmation after 60 s for ${sent.hash.slice(0, 8)}…; check it on stellar.expert.`);
  }

  /* ---------- setup */

  async setup(onStep: (steps: SetupStep[]) => void): Promise<SetupResult> {
    const s = this.state;
    s.setup ??= { startedAt: Date.now() };
    const steps: SetupStep[] = [
      { id: "keys", label: "Create vendor, client and issuer keys in this browser", state: "todo" },
      { id: "fund", label: "Fund the three accounts with friendbot", state: "todo" },
      { id: "issue", label: `Issue ${ASSET_CODE}: trustlines, ${CLIENT_MINT} to the client`, state: "todo" },
      { id: "sac", label: `Deploy the ${ASSET_CODE} token contract`, state: "todo" },
      { id: "deploy", label: "Vendor proposes the agreement (deploy with terms)", state: "todo" },
    ];
    const set = (id: string, patch: Partial<SetupStep>) => {
      Object.assign(steps.find((x) => x.id === id)!, patch);
      onStep(steps.map((x) => ({ ...x })));
    };
    const run = async <T>(id: string, done: boolean, f: () => Promise<T>): Promise<T | undefined> => {
      if (done) {
        set(id, { state: "done", detail: "already done" });
        return undefined;
      }
      set(id, { state: "doing" });
      try {
        const out = await f();
        set(id, { state: "done" });
        this.save();
        return out;
      } catch (e) {
        set(id, { state: "failed", detail: humanError(e) });
        throw e;
      }
    };

    await run("keys", !!(s.keys.vendor && s.keys.client && s.keys.issuer), async () => {
      for (const r of ["vendor", "client", "issuer"] as Role[]) {
        const kp = Keypair.random();
        s.keys[r] = kp.secret();
        s.addresses[r] = kp.publicKey();
      }
      s.setup = { startedAt: Date.now() };
      delete s.contractId;
      delete s.token;
    });
    const kp = (r: Role) => Keypair.fromSecret(s.keys[r]!);

    await run("fund", !!s.setup.funded, async () => {
      await Promise.all((["vendor", "client", "issuer"] as Role[]).map((r) => this.friendbot(kp(r).publicKey())));
      s.setup!.funded = true;
    });

    const asset = new Asset(ASSET_CODE, kp("issuer").publicKey());
    await run("issue", !!s.setup.issued, async () => {
      const issuer = await this.server.getAccount(kp("issuer").publicKey());
      const tx = new TransactionBuilder(issuer, { fee: "1000", networkPassphrase: NETWORK.passphrase })
        .addOperation(Operation.changeTrust({ asset, source: kp("vendor").publicKey() }))
        .addOperation(Operation.changeTrust({ asset, source: kp("client").publicKey() }))
        .addOperation(Operation.payment({ destination: kp("client").publicKey(), asset, amount: CLIENT_MINT }))
        .setTimeout(120)
        .build();
      tx.sign(kp("issuer"), kp("vendor"), kp("client"));
      const r = await this.sendAndWait(tx, () => {});
      set("issue", { txHash: r.hash });
      s.setup!.issued = true;
    });

    s.token = asset.contractId(NETWORK.passphrase);
    await run("sac", !!s.setup.sac, async () => {
      try {
        const r = await this.submitSoroban(Operation.createStellarAssetContract({ asset }), kp("issuer"), [], "createStellarAssetContract");
        set("sac", { txHash: r.hash });
      } catch (e) {
        // A retry after a lost confirmation: the token contract is already there.
        if (!/ExistingValue|already exists/i.test(String(e))) throw e;
      }
      s.setup!.sac = true;
    });

    await run("deploy", !!s.contractId, async () => {
      const salt = new Uint8Array(32);
      crypto.getRandomValues(salt);
      const now = Math.floor(this.now());
      const op = Operation.createCustomContract({
        address: new Address(kp("vendor").publicKey()),
        wasmHash: hexToBytes(AGREEMENT_WASM_HASH),
        salt,
        constructorArgs: [
          addr(kp("vendor").publicKey()),
          addr(kp("client").publicKey()),
          addr(s.token!),
          xdr.ScVal.scvVec(demoTerms(now).map(termsScVal)),
        ],
      });
      let r;
      try {
        r = await this.submitSoroban(op, kp("vendor"), [], "__constructor");
      } catch (e) {
        if (/MissingValue|wasm|code.*not.*found/i.test(String(e)) && !(e instanceof ContractError)) {
          throw new Error(
            `The agreement WASM (${AGREEMENT_WASM_HASH.slice(0, 8)}…) isn't on testnet. Upload it with "stellar contract upload" and update demo/src/config.ts.`,
          );
        }
        throw e;
      }
      const id = r.returnValue ? String(scValToNative(r.returnValue)) : "";
      if (!/^C[A-Z2-7]{55}$/.test(id)) throw new Error("The deploy succeeded but returned no contract ID.");
      s.contractId = id;
      set("deploy", { txHash: r.hash, detail: id });
    });

    this.save();
    return { contractId: s.contractId!, token: s.token! };
  }

  private async friendbot(address: string): Promise<void> {
    const res = await fetch(`${NETWORK.friendbotUrl}?addr=${encodeURIComponent(address)}`);
    if (res.ok) return;
    // Friendbot refuses an account it already funded: that's fine.
    try {
      await this.server.getAccount(address);
      return;
    } catch {
      throw new Error(`Friendbot couldn't fund ${address.slice(0, 6)}… (HTTP ${res.status}). Try again in a minute.`);
    }
  }
}

/** Finds a contract error code in the diagnostic events of a failed transaction. */
function contractCodeIn(events: xdr.DiagnosticEvent[]): number | null {
  for (const d of events) {
    try {
      const body = d.event.body;
      if (body.type !== "v0") continue;
      for (const v of [...body.v0.topics, body.v0.data]) {
        if (v.type === "scvError" && v.error.type === "sceContract") return v.error.contractCode;
      }
    } catch {
      /* not a v0 event */
    }
  }
  return null;
}

/** Builds the agreement's constructor terms (exported for the offline self-test). */
export const _internal = { termsScVal, callArgs, hexToBytes };
