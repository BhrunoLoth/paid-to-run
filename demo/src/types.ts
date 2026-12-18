export type AccessState = "Active" | "Grace" | "ReadOnly" | "Perpetual";
export type Role = "vendor" | "client" | "issuer";

export interface AccessInfo {
  state: AccessState;
  /** Unix seconds when the state is expected to change, 0 if never. */
  until: number;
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
}

export interface Parties {
  vendor: string;
  client: string;
  token: string;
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
  parties: Parties;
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
  | { fn: "withdraw"; to: "vendor" | "client" };

export type TxPhase = "simulating" | "signing" | "sending" | "confirming";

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
