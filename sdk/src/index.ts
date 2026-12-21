/**
 * paid-to-run SDK: ask an agreement on Stellar what your software may do
 * with a module, with a cache and a documented offline rule.
 *
 *   const ptr = new PaidToRun({ contractId, network: "testnet" });
 *   const a = await ptr.access("inventory");
 *   if (a.state === "readonly") showBanner(a); // keep reads and exports working
 */
import {
  Account,
  BASE_FEE,
  Contract,
  Keypair,
  Networks,
  TransactionBuilder,
  nativeToScVal,
  rpc,
  scValToNative,
  type xdr,
} from "@stellar/stellar-sdk";

export type AccessState = "active" | "grace" | "readonly" | "perpetual";

export interface AccessInfo {
  module: string;
  state: AccessState;
  /** When the state is expected to change (ms since epoch), null if never. */
  until: number | null;
  /** Where the answer came from. */
  source: "chain" | "cache" | "offline";
  /** When the chain last answered for this module (ms since epoch), null if never. */
  checkedAt: number | null;
}

/** One milestone as `verifyBuild` needs it. */
export interface MilestoneRecord {
  index: number;
  module: string;
  amount: bigint;
  /** sha256 of the latest delivery, lowercase hex, null if nothing was delivered. */
  deliverable: string | null;
  deposited: boolean;
  released: boolean;
  refunded: boolean;
  disputed: boolean;
  /** What the vendor was paid for this milestone. */
  paid: bigint;
}

/** Reads `milestones()` from the chain. Injectable for tests. */
export type MilestonesReader = () => Promise<MilestoneRecord[]>;

/** Whether a build (by its sha256) is what was delivered, and accepted, under the agreement. */
export interface BuildCheck {
  module: string;
  /** The hash that was checked, lowercase hex. */
  build: string;
  /**
   * - `paid`: it is the delivery recorded for a milestone of this module, and that milestone was paid to the vendor in full.
   * - `recorded`: it is the recorded delivery, but the milestone is still open (in review or disputed) or was not paid in full.
   * - `unknown`: no milestone of this module records this build as its delivery (never delivered, or replaced by a later fix).
   */
  status: "paid" | "recorded" | "unknown";
  /** The milestone that records it, null if none. */
  index: number | null;
  detail: string;
}

/** Reads `access(module)` from the chain. Injectable for tests. */
export type AccessReader = (module: string) => Promise<{ state: AccessState; until: number | null }>;

export interface PaidToRunOptions {
  contractId: string;
  network?: "testnet" | "mainnet";
  rpcUrl?: string;
  networkPassphrase?: string;
  /** Reuse a chain answer for this long. Default 60 s. */
  cacheTtlMs?: number;
  /**
   * Offline rule. When the chain can't be reached, the last chain answer is
   * kept for this long (default 72 h).
   */
  offlineMaxAgeMs?: number;
  /**
   * What happens after `offlineMaxAgeMs` without the chain (or with no answer
   * ever):
   * - `"open"` (default): the module reports `grace`, or `active` if there was
   *   never an answer. A network problem never locks anyone out. Right for
   *   software running on the client's own machines.
   * - `"closed"`: the module reports `readonly`. Right for software the vendor
   *   hosts (SaaS), where the vendor controls the network path.
   */
  offlinePolicy?: "open" | "closed";
  /**
   * Give up on an RPC call after this long and treat it like a network
   * failure (the offline rule applies). Default 15 s. A hung RPC never
   * freezes the app.
   */
  timeoutMs?: number;
  /** Override the chain reader (tests, custom transports). */
  reader?: AccessReader;
  /** Override how `milestones()` is read for `verifyBuild` (tests, custom transports). */
  milestonesReader?: MilestonesReader;
  /** Clock override (tests). */
  now?: () => number;
}

const DEFAULTS = {
  testnet: { rpcUrl: "https://soroban-testnet.stellar.org", passphrase: Networks.TESTNET },
  mainnet: { rpcUrl: "https://mainnet.sorobanrpc.com", passphrase: Networks.PUBLIC },
} as const;

export class AgreementError extends Error {
  constructor(message: string, readonly code?: number) {
    super(message);
    this.name = "AgreementError";
  }
}

/** Contract error codes, as in contracts/agreement/src/lib.rs. */
export const ERROR_CODES: Record<number, string> = {
  1: "InvalidTerms",
  2: "MilestoneNotFound",
  3: "AlreadyPaid",
  4: "ModuleNotFound",
  5: "NotAccepted",
  6: "AlreadyAccepted",
  7: "NotDeposited",
  8: "NotDelivered",
  9: "TooEarly",
  10: "AlreadyDelivered",
  11: "Closed",
  12: "Disputed",
  13: "WrongDeliverable",
  14: "TermsMismatch",
  15: "TooLate",
  16: "NothingOwed",
  17: "UnsupportedToken",
  18: "Underfunded",
  19: "TermsExpired",
  20: "NoMediator",
  21: "NotDisputed",
};

export class PaidToRun {
  /** The agreement this instance asks. */
  readonly contractId: string;
  readonly network: "testnet" | "mainnet";
  private readonly reader: AccessReader;
  private readonly milestonesReader: MilestonesReader;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly offlineMaxAgeMs: number;
  private readonly offlinePolicy: "open" | "closed";
  private readonly cache = new Map<string, { state: AccessState; until: number | null; at: number }>();
  private readonly inFlight = new Map<string, Promise<AccessInfo>>();

  constructor(opts: PaidToRunOptions) {
    const net = DEFAULTS[opts.network ?? "testnet"];
    if (!net) throw new Error(`unknown network "${opts.network}": use testnet or mainnet`);
    this.contractId = opts.contractId;
    this.network = opts.network ?? "testnet";
    this.now = opts.now ?? Date.now;
    this.cacheTtlMs = opts.cacheTtlMs ?? 60_000;
    this.offlineMaxAgeMs = opts.offlineMaxAgeMs ?? 72 * 3600_000;
    this.offlinePolicy = opts.offlinePolicy ?? "open";
    // Built now unless a reader is injected (tests), so a bad contract ID is a constructor error, not "offline".
    const mkView = () => chainView(opts.contractId, opts.rpcUrl ?? net.rpcUrl, opts.networkPassphrase ?? net.passphrase, opts.timeoutMs ?? 15_000);
    let view: ReturnType<typeof chainView> | undefined = opts.reader ? undefined : mkView();
    const call = (fn: string, args: xdr.ScVal[]) =>
      (view ??= mkView())(fn, args);
    this.reader = opts.reader ?? (async (module) => parseAccess(await call("access", [nativeToScVal(module, { type: "symbol" })])));
    this.milestonesReader = opts.milestonesReader ?? (async () => parseMilestones(await call("milestones", [])));
  }

  /** Concurrent calls for the same module share one chain read. */
  access(module: string): Promise<AccessInfo> {
    const pending = this.inFlight.get(module);
    if (pending) return pending;
    const p = this.read(module).finally(() => this.inFlight.delete(module));
    this.inFlight.set(module, p);
    return p;
  }

  private async read(module: string): Promise<AccessInfo> {
    const now = this.now();
    const hit = this.cache.get(module);
    if (hit && now - hit.at < this.cacheTtlMs) {
      return { module, state: hit.state, until: hit.until, source: "cache", checkedAt: hit.at };
    }
    try {
      const fresh = await this.reader(module);
      this.cache.set(module, { ...fresh, at: now });
      return { module, ...fresh, source: "chain", checkedAt: now };
    } catch (err) {
      // A wrong module or contract is a real error, not a network problem.
      if (err instanceof AgreementError) throw err;
      const closed = this.offlinePolicy === "closed";
      if (!hit) {
        return { module, state: closed ? "readonly" : "active", until: null, source: "offline", checkedAt: null };
      }
      const stale = now - hit.at > this.offlineMaxAgeMs;
      let state = hit.state;
      if (stale && state !== "perpetual") state = worst(state, closed ? "readonly" : "grace");
      return { module, state, until: hit.until, source: "offline", checkedAt: hit.at };
    }
  }

  /**
   * Is this build (its sha256, hex) the delivery the agreement records for
   * this module, and was it paid? Always asks the chain; a network failure
   * throws instead of guessing.
   */
  async verifyBuild(module: string, sha256Hex: string): Promise<BuildCheck> {
    const build = sha256Hex.trim().toLowerCase().replace(/^0x/, "");
    if (!/^[0-9a-f]{64}$/.test(build)) throw new Error("a build hash is 64 hex characters (sha256)");
    const mine = (await this.milestonesReader()).filter((m) => m.module === module);
    if (!mine.length) throw new AgreementError(`ModuleNotFound (#4): the agreement has no module "${module}"`, 4);
    const m = mine.find((x) => x.deliverable === build);
    if (!m) {
      return { module, build, status: "unknown", index: null, detail: `No milestone of "${module}" records this build as its delivery: it was never delivered under this agreement, or a later delivery replaced it.` };
    }
    if (m.released && m.paid === m.amount) {
      return { module, build, status: "paid", index: m.index, detail: `This is the delivery recorded for milestone ${m.index} of "${module}", and it was paid to the vendor in full.` };
    }
    const why = m.refunded ? "the deposit went back to the client" : m.released ? "it was paid only in part" : m.disputed ? "the client disputed it and it is not settled yet" : !m.deposited ? "the client never paid for it" : "the client is still reviewing it";
    return { module, build, status: "recorded", index: m.index, detail: `This is the delivery recorded for milestone ${m.index} of "${module}", but ${why}.` };
  }

  /** True when the app may create and change data in this module. Reads are always allowed. */
  async canWrite(module: string): Promise<boolean> {
    return (await this.access(module)).state !== "readonly";
  }
}

const RANK: Record<AccessState, number> = { perpetual: 0, active: 1, grace: 2, readonly: 3 };
function worst(a: AccessState, b: AccessState): AccessState {
  return RANK[a] >= RANK[b] ? a : b;
}

/** Parses the contract's AccessInfo { state: Access, until: u64 }. */
export function parseAccess(native: unknown): { state: AccessState; until: number | null } {
  const v = native as { state: unknown; until: bigint | number };
  const tag = Array.isArray(v.state) ? v.state[0] : v.state;
  const map: Record<string, AccessState> = {
    Active: "active",
    Grace: "grace",
    ReadOnly: "readonly",
    Perpetual: "perpetual",
  };
  const state = map[String(tag)];
  if (!state) throw new AgreementError(`unexpected access state: ${String(tag)}`);
  const until = Number(v.until);
  return { state, until: until === 0 ? null : until * 1000 };
}

/** Parses `milestones()` (a Vec<Milestone>) into what `verifyBuild` needs. */
export function parseMilestones(native: unknown): MilestoneRecord[] {
  if (!Array.isArray(native)) throw new AgreementError("unexpected milestones() result");
  return native.map((raw, index) => {
    const m = raw as Record<string, unknown>;
    const t = m.terms as Record<string, unknown>;
    const d = m.deliverable as Uint8Array | null | undefined;
    return {
      index,
      module: String(t.module),
      amount: BigInt(t.amount as bigint),
      deliverable: d ? Array.from(d, (b) => b.toString(16).padStart(2, "0")).join("") : null,
      deposited: Number(m.deposited_at ?? 0) !== 0,
      released: Boolean(m.released),
      refunded: Boolean(m.refunded),
      disputed: Number(m.disputed_at ?? 0) !== 0,
      paid: BigInt((m.paid as bigint | undefined) ?? 0n),
    };
  });
}

/** Simulates a read-only call. Network failures throw plain errors; contract answers throw AgreementError. */
function chainView(contractId: string, rpcUrl: string, passphrase: string, timeoutMs: number) {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  const contract = new Contract(contractId);
  // Read-only calls are simulated, never submitted: no key and no fee needed.
  const source = new Account(Keypair.random().publicKey(), "0");
  return async (fn: string, args: xdr.ScVal[]): Promise<unknown> => {
    const tx = new TransactionBuilder(source, { fee: BASE_FEE, networkPassphrase: passphrase })
      .addOperation(contract.call(fn, ...args))
      .setTimeout(30)
      .build();
    // A network failure or a hung RPC throws here and is handled by the offline rule.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const sim = await Promise.race([
      server.simulateTransaction(tx),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`RPC didn't answer in ${timeoutMs} ms`)), timeoutMs);
      }),
    ]).finally(() => clearTimeout(timer));
    if (rpc.Api.isSimulationError(sim)) {
      // The RPC answered, so this is not a network problem: a wrong module,
      // a wrong or missing contract, or a wrong network. Never fall back.
      const m = /Error\(Contract, #(\d+)\)/.exec(sim.error);
      if (m) {
        const code = Number(m[1]);
        throw new AgreementError(`${ERROR_CODES[code] ?? "ContractError"} (#${code})`, code);
      }
      throw new AgreementError(`agreement ${contractId} can't be read on this network: ${sim.error.split("\n")[0]}`);
    }
    if (!sim.result) throw new Error("simulation returned no result");
    return scValToNative(sim.result.retval);
  };
}
