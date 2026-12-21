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
  Address,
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

/** A milestone with its terms and dates, as `inspect` and `statement` need it. */
export interface MilestoneDetail extends MilestoneRecord {
  /** Unix seconds by which the client must deposit. */
  due: number;
  /** Seconds after `due` before the module falls to read-only. */
  grace: number;
  /** Unix seconds by which the vendor must deliver. */
  deliverBy: number;
  /** Seconds the client has to review a delivery. */
  review: number;
  /** Unix seconds, 0 if never. */
  depositedAt: number;
  deliveredAt: number;
  disputedAt: number;
  onTime: boolean;
  /** Closed by the half-and-half split after an unresolved dispute. */
  splitByTimeout: boolean;
  /** Closed by the mediator's ruling. */
  mediated: boolean;
}

/**
 * The build this repository's source compiles to (stellar-cli 30.1.0, rustc
 * 1.100.1), the one the reviews in AUDIT.md cover (AI-assisted reviews, not a professional audit). See AGENTS.md to rebuild it.
 */
export const PUBLISHED_WASM_SHA256 = "189efe7343c5b8d9256ed9c92893a5c68a912a4f5f3a9ea25048c091d52771d5";

/** What code a contract address runs, as its ledger entry says. */
export type RawCode =
  /** A fixed WASM hash. Only the contract itself could change it, and the published source never does. */
  | { kind: "wasm"; hash: string }
  /** CAP-85: the code follows a tag another contract controls; whoever controls it can swap the code. */
  | { kind: "external"; owner: string; tag: string; hash: string | null }
  /** A Stellar Asset Contract (a token), not an agreement. */
  | { kind: "asset" };

export interface CodeCheck {
  code: RawCode;
  /** The hash it was compared with. */
  expected: string;
  /** Runs exactly the expected build, from a fixed hash. */
  genuine: boolean;
  detail: string;
}

/** Everything an agreement's terms say, read from the chain, in one object. */
export interface Inspection {
  contractId: string;
  network: "testnet" | "mainnet";
  code: CodeCheck;
  vendor: string;
  client: string;
  token: string;
  /** The token's symbol (e.g. USDC), null if it couldn't be read. */
  symbol: string | null;
  /** The token's full name, `CODE:ISSUER` for a Stellar asset: two assets may share a symbol, never a name. */
  tokenName?: string | null;
  mediator: string | null;
  accepted: boolean;
  total: bigint;
  milestones: MilestoneDetail[];
}

/** Reads what code the contract runs. Injectable for tests. */
export type CodeReader = () => Promise<RawCode>;

/** Simulates a read-only call on any contract. Injectable for tests. */
export type ViewCall = (contractId: string, fn: string, args: xdr.ScVal[]) => Promise<unknown>;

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

/**
 * Where the last chain answer is kept so it survives a restart. The shape of
 * `localStorage`, so a browser passes that; on a server, `fileStore(path)`
 * from `paid-to-run-sdk/store`. Calls may be async (Redis, a database).
 */
export interface AccessStore {
  getItem(key: string): string | null | undefined | Promise<string | null | undefined>;
  setItem(key: string, value: string): void | Promise<void>;
}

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
   * Keep the last chain answer here too, not only in memory. Without it the
   * offline rule starts from nothing after a restart: `"closed"` would turn a
   * paid module read-only during an RPC outage, and `"open"` would report
   * `active` for an unpaid one. A stored answer is used only when the chain
   * can't be reached, never instead of asking, and a store that fails is
   * ignored. It is as trustworthy as the machine it sits on.
   */
  store?: AccessStore;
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
  /** Override how the contract's code is read for `checkCode` and `inspect` (tests). */
  codeReader?: CodeReader;
  /** Override read-only calls for `inspect` (tests, custom transports). */
  view?: ViewCall;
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
  private readonly codeReader: CodeReader;
  private readonly view: ViewCall;
  private readonly now: () => number;
  private readonly cacheTtlMs: number;
  private readonly offlineMaxAgeMs: number;
  private readonly offlinePolicy: "open" | "closed";
  private readonly cache = new Map<string, { state: AccessState; until: number | null; at: number }>();
  private readonly inFlight = new Map<string, Promise<AccessInfo>>();
  private readonly store?: AccessStore;
  /** Modules whose stored answer was already looked up, so the store is read once each. */
  private readonly restored = new Set<string>();

  constructor(opts: PaidToRunOptions) {
    const net = DEFAULTS[opts.network ?? "testnet"];
    if (!net) throw new Error(`unknown network "${opts.network}": use testnet or mainnet`);
    this.contractId = opts.contractId;
    this.network = opts.network ?? "testnet";
    this.now = opts.now ?? Date.now;
    this.cacheTtlMs = opts.cacheTtlMs ?? 60_000;
    this.offlineMaxAgeMs = opts.offlineMaxAgeMs ?? 72 * 3600_000;
    this.offlinePolicy = opts.offlinePolicy ?? "open";
    this.store = opts.store;
    // Built now unless a reader is injected (tests), so a bad contract ID is a constructor error, not "offline".
    const rpcUrl = opts.rpcUrl ?? net.rpcUrl;
    const passphrase = opts.networkPassphrase ?? net.passphrase;
    const timeoutMs = opts.timeoutMs ?? 15_000;
    const views = new Map<string, ReturnType<typeof chainView>>();
    const viewOf = (id: string) => {
      let v = views.get(id);
      if (!v) views.set(id, (v = chainView(id, rpcUrl, passphrase, timeoutMs)));
      return v;
    };
    if (!opts.reader) viewOf(opts.contractId);
    this.view = opts.view ?? ((id, fn, args) => viewOf(id)(fn, args));
    const call = (fn: string, args: xdr.ScVal[]) => this.view(this.contractId, fn, args);
    this.reader = opts.reader ?? (async (module) => parseAccess(await call("access", [nativeToScVal(module, { type: "symbol" })])));
    this.milestonesReader = opts.milestonesReader ?? (async () => parseMilestones(await call("milestones", [])));
    this.codeReader = opts.codeReader ?? (() => readCode(opts.contractId, rpcUrl, timeoutMs));
  }

  /**
   * Does this address run the published agreement code, from a fixed hash?
   * Always asks the chain; a network failure throws instead of guessing.
   */
  async checkCode(expected: string = PUBLISHED_WASM_SHA256): Promise<CodeCheck> {
    const want = expected.trim().toLowerCase();
    const code = await this.codeReader();
    if (code.kind === "asset") {
      return { code, expected: want, genuine: false, detail: "This address is a token (a Stellar Asset Contract), not an agreement." };
    }
    if (code.kind === "external") {
      return {
        code,
        expected: want,
        genuine: false,
        detail: `This contract's code follows the tag "${code.tag}" of ${code.owner}, so whoever controls that contract can swap the code at any time${code.hash === want ? ", even though it runs the published build today" : ""}.`,
      };
    }
    if (code.hash !== want) {
      return { code, expected: want, genuine: false, detail: `This contract runs build ${code.hash.slice(0, 8)}…, not the published build ${want.slice(0, 8)}…. Don't sign it until you know what that code does.` };
    }
    return {
      code,
      expected: want,
      genuine: true,
      detail: `Runs build ${want.slice(0, 8)}…, the one the public paid-to-run source rebuilds to byte for byte. That code has no upgrade function, so no one, the vendor included, can change it after deployment; the only term the vendor can change alone is to give the client more time to pay (extend).`,
    };
  }

  /** The agreement's code check, parties and terms, read from the chain. */
  async inspect(expected: string = PUBLISHED_WASM_SHA256): Promise<Inspection> {
    const id = this.contractId;
    const [code, parties, mediator, accepted, raw] = await Promise.all([
      this.checkCode(expected),
      this.view(id, "parties", []),
      this.view(id, "mediator", []),
      this.view(id, "accepted", []),
      this.view(id, "milestones", []),
    ]);
    const p = parties as { vendor?: unknown; client?: unknown; token?: unknown };
    if (!p?.vendor || !p.client || !p.token) throw new AgreementError(`${id} doesn't answer like a paid-to-run agreement`);
    const token = String(p.token);
    const [symbol, tokenName] = await Promise.all(
      ["symbol", "name"].map((fn) => Promise.resolve().then(() => this.view(token, fn, [])).then((s) => String(s), () => null)),
    );
    const milestones = parseMilestones(raw);
    return {
      contractId: id,
      network: this.network,
      code,
      vendor: String(p.vendor),
      client: String(p.client),
      token,
      symbol,
      tokenName,
      mediator: mediator == null ? null : String(mediator),
      accepted: Boolean(accepted),
      total: milestones.reduce((a, m) => a + m.amount, 0n),
      milestones,
    };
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
    if (hit && now >= hit.at && now - hit.at < this.cacheTtlMs) {
      return { module, state: hit.state, until: hit.until, source: "cache", checkedAt: hit.at };
    }
    try {
      const fresh = await this.reader(module);
      this.cache.set(module, { ...fresh, at: now });
      await this.remember(module, { ...fresh, at: now });
      return { module, ...fresh, source: "chain", checkedAt: now };
    } catch (err) {
      // A wrong module or contract is a real error, not a network problem.
      if (err instanceof AgreementError) throw err;
      const closed = this.offlinePolicy === "closed";
      // Nothing in memory (a restart): the stored answer, if any, is the last thing the chain said.
      const last = hit ?? (await this.recall(module));
      if (!last) {
        return { module, state: closed ? "readonly" : "active", until: null, source: "offline", checkedAt: null };
      }
      const stale = now - last.at > this.offlineMaxAgeMs;
      let state = last.state;
      if (stale && state !== "perpetual") state = worst(state, closed ? "readonly" : "grace");
      // The chain said when the state changes next; that deadline passes offline too.
      // Open rule: a due date passing only warns (grace). Closed rule: grace ends in read-only.
      if (last.until !== null && now > last.until && state !== "perpetual") state = worst(state, state === "active" ? "grace" : closed ? "readonly" : state);
      return { module, state, until: last.until, source: "offline", checkedAt: last.at };
    }
  }

  private storeKey(module: string): string {
    return `paid-to-run:${this.network}:${this.contractId}:${module}`;
  }

  /** Writes the chain's answer to the store. A store that fails never breaks `access()`. */
  private async remember(module: string, answer: { state: AccessState; until: number | null; at: number }): Promise<void> {
    if (!this.store) return;
    try {
      await this.store.setItem(this.storeKey(module), JSON.stringify(answer));
    } catch {
      /* a full disk or a blocked localStorage is not the caller's problem */
    }
  }

  /** The stored answer for a module, read once and only if it has the right shape. */
  private async recall(module: string): Promise<{ state: AccessState; until: number | null; at: number } | undefined> {
    if (!this.store || this.restored.has(module)) return undefined;
    this.restored.add(module);
    try {
      const raw = await this.store.getItem(this.storeKey(module));
      if (!raw) return undefined;
      const v = JSON.parse(raw) as { state?: unknown; until?: unknown; at?: unknown };
      const okState = typeof v.state === "string" && v.state in RANK;
      const okUntil = v.until === null || (typeof v.until === "number" && Number.isFinite(v.until));
      if (!okState || !okUntil || typeof v.at !== "number" || !Number.isFinite(v.at)) return undefined;
      const hit = { state: v.state as AccessState, until: v.until as number | null, at: v.at };
      this.cache.set(module, hit);
      return hit;
    } catch {
      return undefined;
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
    const same = mine.filter((x) => x.deliverable === build);
    const m = same.find((x) => x.released && x.paid === x.amount) ?? same[0];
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

/** Parses `milestones()` (a Vec<Milestone>). */
export function parseMilestones(native: unknown): MilestoneDetail[] {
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
      due: Number(t.due ?? 0),
      grace: Number(t.grace ?? 0),
      deliverBy: Number(t.deliver_by ?? 0),
      review: Number(t.review ?? 0),
      depositedAt: Number(m.deposited_at ?? 0),
      deliveredAt: Number(m.delivered_at ?? 0),
      disputedAt: Number(m.disputed_at ?? 0),
      onTime: Boolean(m.on_time),
      splitByTimeout: Boolean(m.split_by_timeout),
      mediated: Boolean(m.mediated),
    };
  });
}

const hex = (b: Uint8Array) => Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");

function timeout<T>(p: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`RPC didn't answer ${what} in ${ms} ms`)), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

/** Reads the contract instance's executable from its ledger entry. */
async function readCode(contractId: string, rpcUrl: string, timeoutMs: number): Promise<RawCode> {
  const server = new rpc.Server(rpcUrl, { allowHttp: rpcUrl.startsWith("http://") });
  let inst: Awaited<ReturnType<rpc.Server["getContractInstance"]>>;
  try {
    inst = await timeout(server.getContractInstance(contractId), timeoutMs, "the contract lookup");
  } catch (e) {
    // The RPC answered "no such contract": a configuration error, not a network problem.
    if ((e as { code?: number })?.code === 404) throw new AgreementError(`there is no contract ${contractId} on this network`);
    throw e instanceof Error ? e : new Error(String((e as { message?: unknown })?.message ?? e));
  }
  const ex = inst.executable;
  if (ex.type === "contractExecutableWasm") return { kind: "wasm", hash: hex(ex.wasmHash.toBytes()) };
  if (ex.type === "contractExecutableStellarAsset") return { kind: "asset" };
  const ref = ex.externalRef;
  const hash = await timeout(server.getExternalRefWasmHash(ref), timeoutMs, "the external code lookup").then(hex, () => null);
  return { kind: "external", owner: Address.fromScAddress(ref.executableOwner).toString(), tag: ref.tag.toString(), hash };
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

export { statement, formatStatement, formatAmount, formatDate, type Statement, type StatementLine, type LineKind } from "./statement.js";
