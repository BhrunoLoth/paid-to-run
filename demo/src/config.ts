import { Networks } from "@stellar/stellar-sdk";

/** Where the source lives: the demo's way back to the code and the README. */
export const REPO_URL = "https://github.com/BhrunoLoth/paid-to-run";
/** The real case recorded on testnet (deployments/testnet-congress.json): the closing card opens it in this same page. */
export { agreement as CONGRESS_AGREEMENT } from "../../deployments/testnet-congress.json";

/** Stellar testnet only. The demo never touches mainnet. */
export const NETWORK = {
  name: "testnet",
  passphrase: Networks.TESTNET,
  rpcUrl: "https://soroban-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  explorer: "https://stellar.expert/explorer/testnet",
} as const;

/**
 * sha256 of the agreement contract WASM already uploaded to testnet
 * (deployments/*.json → "wasm_sha256"). New demo agreements are instances of it.
 * After a redeploy, copy the new hash here (scripts/deploy-testnet.sh prints it
 * as "wasm sha256 ..." and writes it to deployments/testnet.json).
 */
export const AGREEMENT_WASM_HASH = "189efe7343c5b8d9256ed9c92893a5c68a912a4f5f3a9ea25048c091d52771d5";

/** Demo dollar token, issued by a fresh issuer key on every setup. 7 decimals. */
export const ASSET_CODE = "PTRUSD";
export const DECIMALS = 7;
export const CLIENT_MINT = "1000"; // whole tokens

/** How often both panes re-read the chain. */
export const POLL_MS = 4000;

const MIN = 60;
const DAY = 86_400;
const UNIT = 10n ** BigInt(DECIMALS);

export interface TermsInput {
  module: string;
  amount: bigint; // base units
  due: number; // unix seconds
  grace: number; // seconds
  deliverBy: number; // unix seconds
  review: number; // seconds
}

/**
 * The demo's own clocks for inventory, in seconds. They are real terms written
 * to the chain, only short: the contract sets no minimum for a due date or a
 * grace period (a review window is at least 60 s). The client has to accept
 * before due + grace, or the contract refuses the terms (`TermsExpired`).
 */
export const DEMO_DUE = 90;
export const DEMO_GRACE = MIN;
export const DEMO_REVIEW = 90;

/** The live-demo terms: inventory goes to grace 90 s after setup and read-only a minute later. */
export function demoTerms(nowSecs: number): TermsInput[] {
  return [
    { module: "inventory", amount: 300n * UNIT, due: nowSecs + DEMO_DUE, grace: DEMO_GRACE, deliverBy: nowSecs + 2 * DAY, review: DEMO_REVIEW },
    { module: "reports", amount: 400n * UNIT, due: nowSecs + 7 * DAY, grace: 3 * DAY, deliverBy: nowSecs + 10 * DAY, review: 2 * DAY },
  ];
}

/** Contract constant DISPUTE_PERIOD (lib.rs): a dispute without a deal splits in half after this. */
export const DISPUTE_PERIOD = 30 * DAY;
/** Contract constant MEDIATED_PERIOD (lib.rs): the same, when the terms name a mediator. */
export const MEDIATED_PERIOD = 60 * DAY;

/** How long a dispute may stay open before `release` splits it in half. */
export function disputePeriod(hasMediator: boolean): number {
  return hasMediator ? MEDIATED_PERIOD : DISPUTE_PERIOD;
}
