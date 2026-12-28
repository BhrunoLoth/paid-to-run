export type AccessState = "Active" | "Grace" | "ReadOnly" | "Perpetual";
/** `mediator`: the neutral party the terms may name to rule on disputes (optional). */
export type Role = "vendor" | "client" | "issuer" | "mediator";

export interface AccessInfo {
  state: AccessState;
  /** Unix seconds when the state is expected to change, 0 if never. */
  until: number;
  /** From the SDK (`PaidToRun.canWrite`): may the software create and change data? */
  canWrite?: boolean;
  /** From the SDK: a fresh chain answer, its cache, or the offline rule. */
  source?: "chain" | "cache" | "offline";
  /** When the chain last answered for this module (ms), null if never. */
  checkedAt?: number | null;
}

export interface Terms {
  module: string;
  amount: bigint;
  due: number;
  grace: number;
  deliverBy: number;
  review: number;
}

export interface Milestone {
  terms: Terms;
  depositedAt: number;
  deliveredAt: number;
  /** Hex sha256 of the latest delivery, null if none. */
  deliverable: string | null;
  onTime: boolean;
  disputedAt: number;
  released: boolean;
  refunded: boolean;
  paid: bigint;
  /** Closed by the half-and-half split after an unresolved dispute: for work delivered on time, half paid leaves the module restricted. */
  splitByTimeout: boolean;
  /** Closed by the mediator's ruling (`mediate`): like a split both sign, it lifts the restriction. */
  mediated: boolean;
}

export interface Parties {
  vendor: string;
  client: string;
  token: string;
  /** The mediator named in the terms, null if none (or an agreement deployed before mediators existed). */
  mediator: string | null;
}

/**
 * Is the agreement the published paid-to-run code? `genuine`: a fixed WASM hash
 * equal to the published build. `other`: different code, or code another
 * contract can swap (CAP-85). `simulated`: the in-page mock has no code to
 * check. `unchecked`: the check couldn't reach the chain this time.
 */
export interface CodeSeal {
  state: "genuine" | "other" | "simulated" | "unchecked";
  /** The WASM hash it runs, hex, when known. */
  hash: string | null;
  detail: string;
}

/** Everything both panes show, read from one ledger. */
export interface Snapshot {
  contractId: string;
  ledger: number;
  /** Chain time of that ledger (unix seconds), when known. */
  ledgerTime: number | null;
  /** When this snapshot was read (ms, local clock). */
  readAt: number;
  accepted: boolean;
  /** The code check shown before the client signs. */
  code: CodeSeal;
  parties: Parties;
  /** The agreement's token as it names itself: `code` is the unit shown beside every amount, `name` is "CODE:ISSUER" when known. */
  asset: { code: string; name: string | null };
  milestones: Milestone[];
  modules: string[];
  access: Record<string, AccessInfo>;
  owed: { vendor: bigint; client: bigint };
  balances: { vendor: bigint | null; client: bigint | null; contract: bigint | null };
}

export type Action =
  | { fn: "accept" }
  | { fn: "deposit"; index: number }
  | { fn: "deliver"; index: number; hash: string }
  | { fn: "approve"; index: number; hash: string }
  | { fn: "dispute"; index: number }
  | { fn: "refund"; index: number }
  | { fn: "release"; index: number }
  | { fn: "extend"; index: number; newDue: number }
  | { fn: "settle"; index: number; toVendor: bigint }
  | { fn: "mediate"; index: number; toVendor: bigint }
  | { fn: "withdraw"; to: "vendor" | "client" };

/** `wallet`: waiting for the visitor to approve the transaction in their own wallet. */
export type TxPhase = "simulating" | "signing" | "wallet" | "sending" | "confirming";

export interface TxResult {
  hash: string;
  ledger: number;
}

export interface SetupStep {
  id: string;
  label: string;
  state: "todo" | "doing" | "done" | "failed";
  detail?: string;
  txHash?: string;
}

export interface SetupResult {
  contractId: string;
  token: string;
}
