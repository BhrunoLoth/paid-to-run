/** Contract error codes, as in contracts/agreement/src/lib.rs (enum Error). */
export const ERROR_NAMES: Record<number, string> = {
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
};

const DEFAULT_MESSAGES: Record<string, string> = {
  InvalidTerms: "Those values are outside the agreed terms.",
  MilestoneNotFound: "That milestone isn't part of this agreement.",
  AlreadyPaid: "This milestone is already deposited or closed.",
  ModuleNotFound: "That module isn't part of this agreement.",
  NotAccepted: "The client hasn't accepted the terms yet.",
  AlreadyAccepted: "The terms are already accepted.",
  NotDeposited: "Nothing has been deposited for this milestone yet.",
  NotDelivered: "Nothing has been delivered for this milestone yet.",
  TooEarly: "Too early for that.",
  AlreadyDelivered: "Work was delivered on time, so the deposit can't be refunded.",
  Closed: "This milestone is already closed.",
  Disputed: "This delivery is disputed.",
  WrongDeliverable: "That hash isn't the latest delivery. Approve the hash the vendor delivered last.",
  TermsMismatch: "The token or the total doesn't match the agreement.",
  TooLate: "The review window is over, so it's too late to dispute.",
  NothingOwed: "Nothing is waiting to be withdrawn for this address.",
  UnsupportedToken: "The token must be a Stellar Asset Contract.",
};

/** Messages that depend on which function failed. */
const BY_FN: Record<string, Record<string, string>> = {
  release: {
    TooEarly: "Review window still open. Release works once it ends without a dispute.",
    Disputed: "Disputed: the deposit waits for an approval, a settlement, or the 30-day split.",
    NotDeposited: "Nothing to release: this milestone isn't deposited yet.",
  },
  refund: {
    TooEarly: "The delivery deadline hasn't passed yet, so the deposit stays in the contract.",
    AlreadyDelivered: "A delivery stands (on time, or late and not refused in time), so the deposit can't be refunded.",
  },
  dispute: { Disputed: "This delivery is already disputed." },
  extend: { InvalidTerms: "The new due date must be later than the current one.", AlreadyPaid: "Already deposited: there's nothing to extend." },
  settle: { InvalidTerms: "The vendor's share must be between 0 and the milestone amount." },
  deposit: { AlreadyPaid: "This milestone is already deposited." },
};

export class ContractError extends Error {
  constructor(
    readonly code: number,
    readonly errorName: string,
    message: string,
  ) {
    super(message);
    this.name = "ContractError";
  }
}

export function contractError(code: number, fn?: string): ContractError {
  const name = ERROR_NAMES[code] ?? `Error${code}`;
  const msg = (fn && BY_FN[fn]?.[name]) ?? DEFAULT_MESSAGES[name] ?? `The contract refused (#${code}).`;
  return new ContractError(code, name, msg);
}

/** Finds "Error(Contract, #9)" in a simulation or host error string. */
export function parseContractError(text: string, fn?: string): ContractError | null {
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  return m ? contractError(Number(m[1]), fn) : null;
}

/** A short, human message for anything thrown by the chain layer. */
export function humanError(err: unknown): string {
  if (err instanceof ContractError) return err.message;
  const text = err instanceof Error ? err.message : String(err);
  if (/Failed to fetch|NetworkError|ECONNREFUSED|ERR_NETWORK|Network Error/i.test(text))
    return "Can't reach Stellar testnet. Check the connection and try again.";
  if (/insufficient|underfunded|balance/i.test(text)) return "Not enough balance for that.";
  if (/Account not found|not found/i.test(text) && /account/i.test(text))
    return "That account doesn't exist on testnet yet (not funded).";
  return text.split("\n")[0].slice(0, 240);
}
