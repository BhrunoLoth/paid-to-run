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
  StrKey,
  TransactionBuilder,
  authorizeEntry,
  hash as sha256,
  nativeToScVal,
  rpc,
  scValToNative,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import type { PaidToRun } from "../../sdk/src/index";
import { readAccess, testnetAccess } from "./access";
import { AGREEMENT_WASM_HASH, ASSET_CODE, CLIENT_MINT, NETWORK, demoTerms, type TermsInput } from "./config";
import {
  ContractError,
  NotAgreementError,
  TimeoutError,
  TokenError,
  UncertainTxError,
  contractError,
  humanError,
  parseContractError,
  tokenError,
} from "./errors";
import { unitOf } from "./format";
import { loadState, saveState, type DemoState } from "./store";
import { WalletError, connectWallet, type ExternalSigner } from "./wallet";
import type {
  Action,
  CodeSeal,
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
  /** Keys, addresses and the visitor's own agreement for this mode. */
  readonly state: DemoState;
  save(): void;
  read(contractId: string): Promise<Snapshot>;
  invoke(contractId: string, action: Action, snap: Snapshot, onPhase: (p: TxPhase) => void): Promise<TxResult>;
  setup(onStep: (steps: SetupStep[]) => void): Promise<SetupResult>;
  txUrl(hash: string): string | null;
  contractUrl(id: string): string | null;
  /** Testnet only: the client signs with an outside wallet instead of a test key (`null` goes back to test keys). */
  useWallet?(signer: ExternalSigner | null): void;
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
    case "mediate":
      return ["mediator"];
    case "release":
    case "withdraw":
      return [];
  }
}

/** The key that pays the fee and signs the envelope, or null if none is local. */
export function sourceRole(action: Action, canSign: (r: Role) => boolean): Role | null {
  const req = requiredSigners(action);
  if (req.length) return req.every(canSign) ? req[0] : null;
  const prefer: Role[] = action.fn === "withdraw" ? [action.to, "vendor", "client", "issuer", "mediator"] : ["vendor", "client", "issuer", "mediator"];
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
    // Agreements deployed before these fields existed decode them as absent (false).
    splitByTimeout: Boolean(n.split_by_timeout),
    mediated: Boolean(n.mediated),
  };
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
/** Option<Address>: the address itself, or void for None. */
const optAddr = (a: string | null | undefined) => (a ? addr(a) : xdr.ScVal.scvVoid());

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
      // The client restates the token, the total and the mediator they read.
      return { fn: "accept", args: [addr(snap.parties.token), i128(total), optAddr(snap.parties.mediator)] };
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
    case "mediate":
      return { fn: action.fn, args: [u32(action.index), i128(action.toVendor)] };
    case "withdraw":
      return { fn: "withdraw", args: [addr(action.to === "vendor" ? snap.parties.vendor : snap.parties.client)] };
  }
}

/* --------------------------------------------------------------- testnet */

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Every RPC call gives up after this long: a hung RPC never freezes the page. */
export const RPC_TIMEOUT_MS = 15_000;
/** How long a sent transaction is polled for before its outcome is called unknown. */
const CONFIRM_MS = 60_000;
/** Validity of a transaction, counted on the ledger's clock. */
const TX_VALID_SECS = 120;
/** A transaction a person has to read and approve in a wallet gets longer. */
const WALLET_VALID_SECS = 300;

/** Whoever pays the fee and signs the envelope: a test key in this browser, or the client's wallet. */
interface Source {
  publicKey: string;
  wallet: boolean;
  sign(tx: Transaction): Promise<Transaction>;
}

export function withTimeout<T>(p: Promise<T>, what: string, ms = RPC_TIMEOUT_MS): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new TimeoutError(what, ms)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/**
 * Two tabs with the same keys would build transactions on the same sequence
 * number and one would be lost. All submits from this browser take turns.
 */
function withTxLock<T>(f: () => Promise<T>): Promise<T> {
  const locks = typeof navigator !== "undefined" ? navigator.locks : undefined;
  return locks?.request ? (locks.request("ptr-tx", f) as Promise<T>) : f();
}

const toHex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, "0")).join("");

const SAME_ACCOUNT = "Another tab may have used the same account; reload to see the real state.";

/** A simulation the RPC answered with an error that isn't a contract error. */
class SimError extends Error {}

/** The agreement's address, derived like the host does from deployer + salt. */
export function deployedContractId(deployer: string, salt: Uint8Array, passphrase: string): string {
  const preimage = xdr.HashIdPreimage.envelopeTypeContractId(
    new xdr.HashIdPreimageContractId({
      networkId: sha256(new TextEncoder().encode(passphrase)),
      contractIdPreimage: xdr.ContractIdPreimage.contractIdPreimageFromAddress(
        new xdr.ContractIdPreimageFromAddress({ address: new Address(deployer).toScAddress(), salt }),
      ),
    }),
  );
  return StrKey.encodeContract(sha256(preimage.toXdr()));
}

export class TestnetChain implements Chain {
  readonly kind = "testnet" as const;
  readonly state: DemoState;
  private readonly server = new rpc.Server(NETWORK.rpcUrl);
  /** Read-only calls are simulated from a random, unfunded account. */
  private readonly viewer = Keypair.random().publicKey();
  private partiesCache = new Map<string, { parties: Parties; modules: string[]; asset: Snapshot["asset"] }>();
  private codeCache = new Map<string, CodeSeal>();
  /** One SDK client per agreement: module access is read through `PaidToRun`. */
  private sdk = new Map<string, PaidToRun>();
  /** Local clock minus chain clock, in seconds, when they disagree by > 10 s. */
  private skew = 0;
  private clockSynced = false;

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

  /* ---------- the client's wallet (optional) */

  /** The connected wallet. Not stored: after a reload it is asked for again, on the first signature. */
  private signer: ExternalSigner | null = null;

  /**
   * From the next setup on, the client is `signer`'s account and signs outside
   * this page; `null` goes back to a test key. Only the address is remembered.
   */
  useWallet(signer: ExternalSigner | null): void {
    this.signer = signer;
    if (signer) {
      this.state.wallet = { name: signer.name, address: signer.address };
      delete this.state.keys.client;
      this.state.addresses.client = signer.address;
    } else {
      delete this.state.wallet;
    }
  }

  /** Can this browser sign as `role`: with a test key, or through the client's wallet. */
  private holds(role: Role): boolean {
    return !!this.state.keys[role] || (role === "client" && !!this.state.wallet);
  }

  private pub(role: Role): string {
    return role === "client" && this.state.wallet ? this.state.wallet.address : this.keypair(role)!.publicKey();
  }

  private local(kp: Keypair): Source {
    return {
      publicKey: kp.publicKey(),
      wallet: false,
      sign: async (tx) => {
        tx.sign(kp);
        return tx;
      },
    };
  }

  /** The wallet signs exactly the envelope this page built, or nothing is sent. */
  private walletSource(): Source {
    const w = this.state.wallet!;
    return {
      publicKey: w.address,
      wallet: true,
      sign: async (tx) => {
        this.signer ??= await connectWallet();
        if (this.signer.address !== w.address) {
          this.signer = null;
          throw new WalletError(`The wallet is on a different account than this agreement's client (${w.address.slice(0, 4)}…${w.address.slice(-4)}). Switch back to it and try again.`);
        }
        const signed = TransactionBuilder.fromXDR(await this.signer.signTransaction(tx.toXDR()), NETWORK.passphrase) as Transaction;
        if (toHex(signed.hash()) !== toHex(tx.hash())) throw new WalletError("The wallet returned a different transaction than the one it was asked to sign, so nothing was sent.");
        return signed;
      },
    };
  }

  private source(role: Role): Source {
    return role === "client" && this.state.wallet ? this.walletSource() : this.local(this.keypair(role)!);
  }

  /* ---------- reads */

  /** Timebounds on the ledger's clock (skew-corrected), not the visitor's. */
  private validUntil(validSecs = TX_VALID_SECS): number {
    return Math.floor(this.now()) + validSecs;
  }

  private builder(source: Account, fee: string, validSecs = TX_VALID_SECS): TransactionBuilder {
    return new TransactionBuilder(source, { fee, networkPassphrase: NETWORK.passphrase }).setTimebounds(0, this.validUntil(validSecs));
  }

  private noteLedgerTime(closeTime: number): void {
    if (!Number.isFinite(closeTime) || closeTime <= 0) return;
    const skew = Date.now() / 1000 - closeTime;
    this.skew = Math.abs(skew) > 10 ? skew : 0;
    this.clockSynced = true;
  }

  /** Before the first transaction, learn the ledger's clock (best effort). */
  private async syncClock(): Promise<void> {
    if (this.clockSynced) return;
    try {
      const l = await withTimeout(this.server.getLatestLedger(), "the latest ledger");
      this.noteLedgerTime(Number(l.closeTime));
    } catch {
      /* keep the local clock */
    }
  }

  private async view(contractId: string, fn: string, args: xdr.ScVal[] = []): Promise<{ value: unknown; ledger: number }> {
    const tx = this.builder(new Account(this.viewer, "0"), BASE_FEE)
      .addOperation(new Contract(contractId).call(fn, ...args))
      .build();
    const sim = await withTimeout(this.server.simulateTransaction(tx), `a read of ${fn}`);
    if (rpc.Api.isSimulationError(sim)) {
      throw parseContractError(sim.error, fn, contractId) ?? new SimError(`${fn}: ${sim.error.split("\n")[0]}`);
    }
    if (!sim.result) throw new SimError(`${fn}: the simulation returned no result`);
    return { value: scValToNative(sim.result.retval), ledger: sim.latestLedger };
  }

  private access(contractId: string): PaidToRun {
    let p = this.sdk.get(contractId);
    if (!p) this.sdk.set(contractId, (p = testnetAccess(contractId, NETWORK.rpcUrl, NETWORK.passphrase)));
    return p;
  }

  async read(contractId: string): Promise<Snapshot> {
    let fixed = this.partiesCache.get(contractId);
    const ledgerP = withTimeout(this.server.getLatestLedger(), "the latest ledger").catch(() => null);
    // A contract that answers, but not like an agreement, is named as such (not a raw host error).
    const notAgreement = (e: unknown): never => {
      if (e instanceof SimError || e instanceof ContractError || e instanceof TokenError) throw new NotAgreementError();
      throw e;
    };
    const [msR, accR, partiesR, mediatorR] = await Promise.all([
      this.view(contractId, "milestones").catch(notAgreement),
      this.view(contractId, "accepted").catch(notAgreement),
      fixed ? Promise.resolve(null) : this.view(contractId, "parties").catch(notAgreement),
      fixed ? Promise.resolve(null) : this.mediatorOf(contractId),
    ]);
    let milestones: Milestone[];
    try {
      milestones = (msR.value as Record<string, unknown>[]).map(parseMilestone);
      if (!milestones.length) throw new Error("no milestones");
      if (!fixed) {
        const p = partiesR!.value as Record<string, string>;
        if (!p?.vendor || !p.client || !p.token) throw new Error("no parties");
        fixed = {
          parties: { vendor: String(p.vendor), client: String(p.client), token: String(p.token), mediator: mediatorR },
          modules: modulesOf(milestones),
          asset: { code: "token", name: null },
        };
      }
    } catch {
      throw new NotAgreementError();
    }
    if (!this.partiesCache.has(contractId)) {
      // The unit shown beside every amount is what the agreement's own token calls itself, not the demo's token code:
      // an agreement opened by ID may be paid in USDC or any other Stellar asset. A token that doesn't answer is "token".
      const said = (fn: string) =>
        this.view(fixed!.parties.token, fn)
          .then((r) => (typeof r.value === "string" ? r.value : null))
          .catch((e: unknown) => {
            // The token refused or doesn't have the function: no name. A network failure fails this read, and the next poll asks again.
            if (e instanceof SimError || e instanceof ContractError || e instanceof TokenError) return null;
            throw e;
          });
      const [symbol, name] = await Promise.all([said("symbol"), said("name")]);
      fixed.asset = { code: unitOf(symbol), name };
    }
    this.partiesCache.set(contractId, fixed);
    const { parties, modules, asset } = fixed;
    const balance = (who: string) =>
      this.view(parties.token, "balance", [addr(who)])
        .then((r) => big(r.value))
        .catch(() => null);
    const [code, access, owedV, owedC, balV, balC, balK, latest] = await Promise.all([
      this.codeSeal(contractId),
      readAccess(this.access(contractId), modules),
      this.view(contractId, "owed", [addr(parties.vendor)]),
      this.view(contractId, "owed", [addr(parties.client)]),
      balance(parties.vendor),
      balance(parties.client),
      balance(contractId),
      ledgerP,
    ]);
    const ledger = Math.max(msR.ledger, accR.ledger, latest?.sequence ?? 0);
    const closeTime = latest ? Number(latest.closeTime) : NaN;
    const ledgerTime = Number.isFinite(closeTime) && closeTime > 0 ? closeTime : null;
    if (ledgerTime) this.noteLedgerTime(ledgerTime);
    return {
      contractId,
      ledger,
      ledgerTime,
      readAt: Date.now(),
      accepted: Boolean(accR.value),
      code,
      parties,
      asset,
      milestones,
      modules,
      access,
      owed: { vendor: big(owedV.value), client: big(owedC.value) },
      balances: { vendor: balV, client: balC, contract: balK },
    };
  }

  /**
   * Compares the contract's code hash with the published build (the SDK's
   * `checkCode`). A fixed WASM hash can't change under this code, so a
   * definite answer is kept; a failed check is retried on the next read.
   */
  private async codeSeal(contractId: string): Promise<CodeSeal> {
    const known = this.codeCache.get(contractId);
    if (known) return known;
    try {
      const c = await this.access(contractId).checkCode(AGREEMENT_WASM_HASH);
      const hash = c.code.kind === "wasm" ? c.code.hash : c.code.kind === "external" ? c.code.hash : null;
      const seal: CodeSeal = { state: c.genuine ? "genuine" : "other", hash, detail: c.detail };
      if (c.code.kind === "wasm") this.codeCache.set(contractId, seal);
      return seal;
    } catch {
      return { state: "unchecked", hash: null, detail: "Couldn't read the contract's code from testnet just now; it is checked again on the next refresh." };
    }
  }

  /**
   * The mediator named in the terms, or null. An agreement deployed before
   * mediators existed has no `mediator()` function: that reads as none too.
   */
  private async mediatorOf(contractId: string): Promise<string | null> {
    try {
      const r = await this.view(contractId, "mediator");
      return r.value ? String(r.value) : null;
    } catch (e) {
      if (e instanceof TimeoutError) throw e;
      return null;
    }
  }

  /* ---------- writes */

  async invoke(contractId: string, action: Action, snap: Snapshot, onPhase: (p: TxPhase) => void): Promise<TxResult> {
    let src = sourceRole(action, (r) => this.holds(r));
    if (!src) throw new Error("This browser doesn't hold the key that has to sign this.");
    // A wallet signs envelopes: whenever the client has to sign and is a wallet, the client
    // sends the transaction and the test keys co-sign (`settle` needs the vendor too).
    if (this.state.wallet && requiredSigners(action).includes("client")) src = "client";
    const cosigners = requiredSigners(action)
      .filter((r) => r !== src)
      .map((r) => this.keypair(r)!);
    const { fn, args } = callArgs(action, snap);
    const op = Operation.invokeContractFunction({ contract: contractId, function: fn, args });
    return this.submitSoroban(op, this.source(src), cosigners, fn, onPhase, contractId);
  }

  /**
   * Simulate, sign the auth entries of any co-signer, re-simulate with the
   * signatures in place, then sign the envelope, send and wait.
   */
  private async submitSoroban(
    op: xdr.Operation,
    source: Source,
    cosigners: Keypair[],
    fn: string,
    onPhase: (p: TxPhase) => void = () => {},
    agreementId?: string,
    onHash?: (hash: string, validUntil: number) => void,
  ): Promise<TxResult & { returnValue?: xdr.ScVal }> {
    onPhase("simulating");
    await this.syncClock();
    // Inside the lock: the sequence number is read fresh, after any other tab's transaction.
    return withTxLock(async () => {
    const acct = await withTimeout(this.server.getAccount(source.publicKey), "the account lookup");
    const seq = acct.sequenceNumber();
    const build = (o: xdr.Operation) =>
      this.builder(new Account(source.publicKey, seq), "10000", source.wallet ? WALLET_VALID_SECS : TX_VALID_SECS).addOperation(o).build();
    const simulate = (t: Transaction) => withTimeout(this.server.simulateTransaction(t), "the simulation");

    let tx = build(op);
    let sim = await simulate(tx);
    this.throwIfSimError(sim, fn, agreementId);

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
      sim = await simulate(tx);
      this.throwIfSimError(sim, fn, agreementId);
    }

    onPhase(source.wallet ? "wallet" : "signing");
    const prepared = await source.sign(rpc.assembleTransaction(tx, sim).build());
    return this.sendAndWait(prepared, onPhase, fn, agreementId, onHash);
    });
  }

  private throwIfSimError(sim: rpc.Api.SimulateTransactionResponse, fn: string, agreementId?: string): void {
    if (rpc.Api.isSimulationError(sim)) {
      throw parseContractError(sim.error, fn, agreementId) ?? new Error(`Simulation failed: ${sim.error.split("\n")[0]}`);
    }
    if (rpc.Api.isSimulationRestore(sim)) {
      throw new Error("The agreement's ledger entries are archived and must be restored first (stellar contract restore).");
    }
  }

  /**
   * Sends and polls until the ledger says yes or no. The hash is known (and
   * handed to `onHash`) before anything is sent, so an interrupted page can
   * look the transaction up later instead of sending it twice. Network errors
   * inside the loop don't end it: it keeps polling until the deadline.
   */
  private async sendAndWait(
    tx: Transaction,
    onPhase: (p: TxPhase) => void,
    fnName?: string,
    agreementId?: string,
    onHash?: (hash: string, validUntil: number) => void,
  ): Promise<TxResult & { returnValue?: xdr.ScVal }> {
    const hash = toHex(tx.hash());
    const maxTime = Number(tx.timeBounds?.maxTime ?? this.validUntil());
    onHash?.(hash, maxTime);
    onPhase("sending");
    try {
      const sent = await withTimeout(this.server.sendTransaction(tx), "the submission");
      if (sent.status === "ERROR") {
        const code = String(sent.errorResult?.result.type ?? "unknown");
        if (/BadSeq/i.test(code)) throw new Error(`The network refused the transaction (bad sequence number). ${SAME_ACCOUNT}`);
        throw new Error(`The network rejected the transaction (${code}).`);
      }
      if (sent.status === "TRY_AGAIN_LATER") throw new Error("Testnet is busy. Try again in a few seconds.");
    } catch (e) {
      // No answer to the submission: it may still have gone through, so look for it below.
      if (!(e instanceof TimeoutError)) throw e;
    }
    onPhase("confirming");
    const r = await this.waitFor(hash, Date.now() + CONFIRM_MS);
    if (r === "failed") throw new Error(`Transaction ${hash.slice(0, 8)}… failed on chain.`);
    if (r === "unknown") throw new UncertainTxError(`No confirmation after ${CONFIRM_MS / 1000} s, so it may have landed. ${SAME_ACCOUNT}`, hash);
    if (r.status === rpc.Api.GetTransactionStatus.FAILED) {
      const err = errorIn(r.diagnosticEventsXdr ?? [], fnName, agreementId);
      throw err ?? new Error(`Transaction ${hash.slice(0, 8)}… failed on chain.`);
    }
    return { hash, ledger: r.ledger, returnValue: r.returnValue };
  }

  /** Polls a transaction until it succeeds, fails, or `deadline` (ms) passes ("unknown"). */
  private async waitFor(
    hash: string,
    deadline: number,
  ): Promise<rpc.Api.GetSuccessfulTransactionResponse | rpc.Api.GetFailedTransactionResponse | "failed" | "unknown"> {
    for (;;) {
      try {
        const r = await withTimeout(this.server.getTransaction(hash), "the confirmation");
        if (r.status === rpc.Api.GetTransactionStatus.SUCCESS || r.status === rpc.Api.GetTransactionStatus.FAILED) return r;
      } catch {
        /* a network error or a timeout: keep polling until the deadline */
      }
      if (Date.now() > deadline) return "unknown";
      await sleep(1000);
    }
  }

  /**
   * A transaction saved before an interrupted setup: did it land? Waits while
   * it still could (until its timebounds pass on the ledger's clock).
   */
  private async settleSaved(p: { hash: string; validUntil: number }): Promise<rpc.Api.GetSuccessfulTransactionResponse | null> {
    const deadline = Date.now() + Math.max(0, p.validUntil - this.now() + 15) * 1000;
    const r = await this.waitFor(p.hash, Math.min(deadline, Date.now() + (TX_VALID_SECS + 30) * 1000));
    if (r === "failed" || r === "unknown") return null;
    return r.status === rpc.Api.GetTransactionStatus.SUCCESS ? r : null;
  }

  /* ---------- setup */

  async setup(onStep: (steps: SetupStep[]) => void): Promise<SetupResult> {
    const s = this.state;
    s.setup ??= { startedAt: Date.now() };
    // With a wallet, the client has no key here: its account is the wallet's and it signs its own trustline.
    const viaWallet = !!s.wallet;
    const steps: SetupStep[] = [
      { id: "keys", label: viaWallet ? "Create vendor, issuer and mediator keys in this browser (the client is your wallet)" : "Create vendor, client, issuer and mediator keys in this browser", state: "todo" },
      { id: "fund", label: "Fund the four accounts with friendbot", state: "todo" },
      {
        id: "issue",
        label: viaWallet ? `Issue ${ASSET_CODE}: approve the client's trustline in your wallet, then ${CLIENT_MINT} to the client` : `Issue ${ASSET_CODE}: trustlines, ${CLIENT_MINT} to the client`,
        state: "todo",
      },
      { id: "sac", label: `Deploy the ${ASSET_CODE} token contract`, state: "todo" },
      { id: "deploy", label: "Vendor proposes the agreement (deploy with terms, naming the mediator)", state: "todo" },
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

    const ROLES: Role[] = viaWallet ? ["vendor", "issuer", "mediator"] : ["vendor", "client", "issuer", "mediator"];
    await run("keys", ROLES.every((r) => !!s.keys[r]), async () => {
      // A setup that stopped part-way before mediators existed keeps its keys and only adds the
      // mediator's (which then still has to be funded); a fresh one creates all four.
      const resuming = !!(s.keys.vendor && (viaWallet || s.keys.client) && s.keys.issuer);
      for (const r of ROLES) {
        if (resuming && s.keys[r]) continue;
        const kp = Keypair.random();
        s.keys[r] = kp.secret();
        s.addresses[r] = kp.publicKey();
      }
      if (resuming) {
        s.setup!.funded = false;
        return;
      }
      s.setup = { startedAt: Date.now() };
      delete s.contractId;
      delete s.token;
    });
    const kp = (r: Role) => Keypair.fromSecret(s.keys[r]!);
    const clientAddress = this.pub("client");
    s.addresses.client = clientAddress;

    // The mediator is funded too: it pays the fee of its own ruling. A wallet account
    // friendbot already funded is left as it is.
    await run("fund", !!s.setup.funded, async () => {
      await Promise.all([...ROLES.map((r) => kp(r).publicKey()), ...(viaWallet ? [clientAddress] : [])].map((a) => this.friendbot(a)));
      s.setup!.funded = true;
    });

    const asset = new Asset(ASSET_CODE, kp("issuer").publicKey());
    // Saves a transaction's hash before it is sent, so a retry never sends it twice.
    const remember = (step: string) => (hash: string, validUntil: number) => {
      s.setup!.pending = { step, hash, validUntil };
      this.save();
    };
    const pendingFor = (step: string) => (s.setup?.pending?.step === step ? s.setup.pending : undefined);
    await run("issue", !!s.setup.issued, async () => {
      // A retry after an interrupted mint: did the first one land? (trustline + payment are one transaction)
      const saved = pendingFor("issue");
      if (saved && (await this.settleSaved(saved))) {
        set("issue", { txHash: saved.hash });
      } else if (viaWallet) {
        await this.syncClock();
        // The client's trustline is the client's own transaction, signed in the wallet.
        if (!(await this.hasTrustline(clientAddress, asset))) {
          const client = this.walletSource();
          await withTxLock(async () => {
            const account = await withTimeout(this.server.getAccount(client.publicKey), "the account lookup");
            const tx = this.builder(account, "1000", WALLET_VALID_SECS).addOperation(Operation.changeTrust({ asset })).build();
            return this.sendAndWait(await client.sign(tx), () => {});
          });
        }
        // The vendor's trustline and the payment to the client are one transaction: if the
        // vendor already has its trustline, the mint landed and is never sent twice.
        if (!(await this.hasTrustline(kp("vendor").publicKey(), asset))) {
          const r = await withTxLock(async () => {
            const issuer = await withTimeout(this.server.getAccount(kp("issuer").publicKey()), "the account lookup");
            const tx = this.builder(issuer, "1000")
              .addOperation(Operation.changeTrust({ asset, source: kp("vendor").publicKey() }))
              .addOperation(Operation.payment({ destination: clientAddress, asset, amount: CLIENT_MINT }))
              .build();
            tx.sign(kp("issuer"), kp("vendor"));
            return this.sendAndWait(tx, () => {}, undefined, undefined, remember("issue"));
          });
          set("issue", { txHash: r.hash });
        }
      } else if (await this.hasTrustline(kp("client").publicKey(), asset)) {
        // Already minted (its confirmation was lost before it could be saved): never mint twice.
      } else {
        await this.syncClock();
        const r = await withTxLock(async () => {
          const issuer = await withTimeout(this.server.getAccount(kp("issuer").publicKey()), "the account lookup");
          const tx = this.builder(issuer, "1000")
            .addOperation(Operation.changeTrust({ asset, source: kp("vendor").publicKey() }))
            .addOperation(Operation.changeTrust({ asset, source: kp("client").publicKey() }))
            .addOperation(Operation.payment({ destination: kp("client").publicKey(), asset, amount: CLIENT_MINT }))
            .build();
          tx.sign(kp("issuer"), kp("vendor"), kp("client"));
          return this.sendAndWait(tx, () => {}, undefined, undefined, remember("issue"));
        });
        set("issue", { txHash: r.hash });
      }
      s.setup!.issued = true;
      delete s.setup!.pending;
    });

    s.token = asset.contractId(NETWORK.passphrase);
    await run("sac", !!s.setup.sac, async () => {
      try {
        const r = await this.submitSoroban(Operation.createStellarAssetContract({ asset }), this.local(kp("issuer")), [], "createStellarAssetContract");
        set("sac", { txHash: r.hash });
      } catch (e) {
        // A retry after a lost confirmation: the token contract is already there.
        if (!/ExistingValue|already exists/i.test(String(e))) throw e;
      }
      s.setup!.sac = true;
    });

    await run("deploy", !!s.contractId, async () => {
      // The salt is kept across retries: the same salt can only ever deploy one agreement,
      // so a retry after a lost confirmation can't leave an orphan behind.
      if (!s.setup!.salt) {
        const fresh = new Uint8Array(32);
        crypto.getRandomValues(fresh);
        s.setup!.salt = toHex(fresh);
        this.save();
      }
      const salt = hexToBytes(s.setup!.salt);
      const expectedId = deployedContractId(kp("vendor").publicKey(), salt, NETWORK.passphrase);
      const saved = pendingFor("deploy");
      const landed = saved ? await this.settleSaved(saved) : null;
      const existing = landed?.returnValue ? String(scValToNative(landed.returnValue)) : (await this.exists(expectedId)) ? expectedId : "";
      if (/^C[A-Z2-7]{55}$/.test(existing)) {
        s.contractId = existing;
        delete s.setup!.pending;
        set("deploy", { txHash: saved?.hash, detail: existing });
        return;
      }
      await this.syncClock();
      const now = Math.floor(this.now());
      const op = Operation.createCustomContract({
        address: new Address(kp("vendor").publicKey()),
        wasmHash: hexToBytes(AGREEMENT_WASM_HASH),
        salt,
        constructorArgs: [
          addr(kp("vendor").publicKey()),
          addr(clientAddress),
          addr(s.token!),
          xdr.ScVal.scvVec(demoTerms(now).map(termsScVal)),
          // The neutral party who may rule on a dispute (Option<Address>).
          optAddr(kp("mediator").publicKey()),
        ],
      });
      let r;
      try {
        r = await this.submitSoroban(op, this.local(kp("vendor")), [], "__constructor", () => {}, undefined, remember("deploy"));
      } catch (e) {
        if (/ExistingValue|already exists/i.test(String(e)) && (await this.exists(expectedId))) {
          s.contractId = expectedId;
          delete s.setup!.pending;
          set("deploy", { detail: expectedId });
          return;
        }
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
      delete s.setup!.pending;
      set("deploy", { txHash: r.hash, detail: id });
    });

    this.save();
    return { contractId: s.contractId!, token: s.token! };
  }

  /** Does `account` already hold a trustline to `asset`? */
  private async hasTrustline(account: string, asset: Asset): Promise<boolean> {
    try {
      await withTimeout(this.server.getTrustline(account, asset), "the trustline lookup");
      return true;
    } catch (e) {
      if (e instanceof TimeoutError) throw e;
      if (/not found|no trustline|404/i.test(String(e))) return false;
      throw e;
    }
  }

  /** Is there an agreement at `contractId`? */
  private async exists(contractId: string): Promise<boolean> {
    try {
      await this.view(contractId, "accepted");
      return true;
    } catch (e) {
      if (e instanceof TimeoutError) throw e;
      return false;
    }
  }

  private async friendbot(address: string): Promise<void> {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), RPC_TIMEOUT_MS);
    let res: Response;
    try {
      res = await fetch(`${NETWORK.friendbotUrl}?addr=${encodeURIComponent(address)}`, { signal: ctl.signal });
    } catch (e) {
      if (ctl.signal.aborted) throw new Error("Friendbot didn't answer within 15 s. Try again in a minute.");
      throw e;
    } finally {
      clearTimeout(t);
    }
    if (res.ok) return;
    // Friendbot refuses an account it already funded: that's fine.
    try {
      await withTimeout(this.server.getAccount(address), "the account lookup");
      return;
    } catch {
      throw new Error(`Friendbot couldn't fund ${address.slice(0, 6)}… (HTTP ${res.status}). Try again in a minute.`);
    }
  }
}

/**
 * The contract error of a failed transaction, from its diagnostic events. An
 * error raised by another contract than the agreement (the token) is a token
 * error, even when the agreement passes it on with the same code.
 */
function errorIn(events: xdr.DiagnosticEvent[], fn?: string, agreementId?: string): ContractError | TokenError | null {
  let mine: number | null = null;
  for (const d of events) {
    try {
      const body = d.event.body;
      if (body.type !== "v0") continue;
      const from = d.event.contractId ? StrKey.encodeContract(d.event.contractId.value) : null;
      for (const v of [...body.v0.topics, body.v0.data]) {
        if (v.type === "scvError" && v.error.type === "sceContract") {
          const code = v.error.contractCode;
          if (agreementId && from && from !== agreementId) return tokenError(code);
          mine ??= code;
        }
      }
    } catch {
      /* not a v0 event */
    }
  }
  if (mine === null) return null;
  return fn === "deposit" && mine === 10 ? tokenError(10) : contractError(mine, fn);
}

/** Builds the agreement's constructor terms (exported for the offline self-test). */
export const _internal = { termsScVal, callArgs, hexToBytes, optAddr };
