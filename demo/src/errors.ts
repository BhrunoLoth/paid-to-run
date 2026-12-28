import { assetCode } from "./format";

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
  18: "Underfunded",
  19: "TermsExpired",
  20: "NoMediator",
  21: "NotDisputed",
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
  TermsMismatch: "The token, the total or the mediator doesn't match the agreement.",
  TooLate: "The review window is over, so it's too late to dispute.",
  NothingOwed: "Nothing is waiting to be withdrawn for this address.",
  UnsupportedToken: "The token must be a Stellar Asset Contract.",
  Underfunded: "The contract holds less than it has to pay out (the token's issuer clawed funds back), so nothing was paid.",
  TermsExpired: "A payment deadline in these terms has already passed, grace included. The vendor has to extend it or propose new terms.",
  NoMediator: "This agreement names no mediator, so nobody can rule on a dispute.",
  NotDisputed: "Only a disputed delivery can be ruled on.",
};

/** Messages that depend on which function failed. */
const BY_FN: Record<string, Record<string, string>> = {
  release: {
    TooEarly: "Review window still open. Release works once it ends without a dispute.",
    Disputed: "Disputed: the deposit waits for an approval, a split both sign, the mediator's decision, or the half split after 30 days (60 with a mediator).",
    NotDeposited: "Nothing to release: this milestone isn't deposited yet.",
  },
  refund: {
    TooEarly: "The delivery deadline hasn't passed yet, so the deposit stays in the contract.",
    AlreadyDelivered: "A delivery stands (on time, or late and not refused in time), so the deposit can't be refunded.",
  },
  dispute: { Disputed: "This delivery is already disputed." },
  extend: { InvalidTerms: "The new due date must be later than the current one.", AlreadyPaid: "Already deposited: there's nothing to extend." },
  settle: { InvalidTerms: "The vendor's share must be between 0 and the milestone amount." },
  mediate: { InvalidTerms: "The vendor's share must be between 0 and the milestone amount." },
  deposit: { AlreadyPaid: "This milestone is already deposited." },
  accept: {
    TermsExpired: "These terms expired: a payment deadline and its grace already passed. The vendor can extend the due date, or start a new demo agreement.",
  },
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

/** An error raised by the token (the Stellar Asset Contract the agreement is paid in), not by the agreement. */
export class TokenError extends Error {
  constructor(readonly code: number, message: string) {
    super(message);
    this.name = "TokenError";
  }
}

/** The transaction was sent (or may have been) but its outcome is unknown. */
export class UncertainTxError extends Error {
  constructor(message: string, readonly hash: string) {
    super(message);
    this.name = "UncertainTxError";
  }
}

/** An RPC call that didn't answer in time. */
export class TimeoutError extends Error {
  constructor(what: string, ms: number) {
    super(`Testnet RPC didn't answer ${what} within ${Math.round(ms / 1000)} s.`);
    this.name = "TimeoutError";
  }
}

/** The contract exists (or not) but isn't a paid-to-run agreement. */
/** A problem with the visitor's own wallet that the visitor can fix: said as it is. */
export class WalletError extends Error {}

export class NotAgreementError extends Error {
  constructor() {
    super("This contract isn't a paid-to-run agreement (or it doesn't exist on this network).");
    this.name = "NotAgreementError";
  }
}

export function contractError(code: number, fn?: string): ContractError {
  const name = ERROR_NAMES[code] ?? `Error${code}`;
  const msg = (fn && BY_FN[fn]?.[name]) ?? DEFAULT_MESSAGES[name] ?? `The contract refused (#${code}).`;
  return new ContractError(code, name, msg);
}

/** Stellar Asset Contract error codes (soroban-env-host `ContractError` of the SAC). */
export function tokenError(code: number): TokenError {
  const msg: Record<number, string> = {
    10: `Not enough ${assetCode()} in this account.`,
    11: `This account isn't authorized to hold ${assetCode()}.`,
    13: `This account has no ${assetCode()} trustline.`,
  };
  return new TokenError(code, msg[code] ?? `The ${assetCode()} token refused the transfer (#${code}).`);
}

/**
 * Finds "Error(Contract, #N)" in a simulation or host error string and says
 * whose error it is. The host's event log names the contract that raised
 * each error; an error raised by another contract (the token) is a token
 * error, even when the agreement passes it on with the same code.
 */
export function parseContractError(text: string, fn?: string, agreementId?: string): ContractError | TokenError | null {
  const m = /Error\(Contract, #(\d+)\)/.exec(text);
  if (!m) return null;
  const code = Number(m[1]);
  if (/balance is not sufficient|resulting balance is not within/i.test(text)) return tokenError(10);
  if (agreementId) {
    for (const line of text.split("\n")) {
      const e = /Error\(Contract, #(\d+)\)/.exec(line);
      const c = /contract:\s*(C[A-Z2-7]{55})/.exec(line);
      if (e && c && c[1] !== agreementId) return tokenError(Number(e[1]));
    }
  }
  // Without an event log: the agreement's deposit can never fail with its own #10.
  if (fn === "deposit" && code === 10) return tokenError(10);
  return contractError(code, fn);
}

/** A short, human message for anything thrown by the chain layer. */
export function humanError(err: unknown): string {
  if (err instanceof ContractError || err instanceof TokenError || err instanceof UncertainTxError) return err.message;
  if (err instanceof TimeoutError || err instanceof NotAgreementError || err instanceof WalletError) return err.message;
  const text = err instanceof Error ? err.message : String(err);
  if (/Failed to fetch|NetworkError|ECONNREFUSED|ERR_NETWORK|Network Error|ERR_INTERNET_DISCONNECTED/i.test(text))
    return "Can't reach Stellar testnet. Check the connection and try again.";
  if (/insufficient|underfunded/i.test(text)) return "Not enough balance for that.";
  if (/Account not found|not found/i.test(text) && /account/i.test(text))
    return "That account doesn't exist on testnet yet (not funded).";
  return text.split("\n")[0].slice(0, 240);
}
