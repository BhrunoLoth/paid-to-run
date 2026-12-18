import { Networks } from "@stellar/stellar-sdk";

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
 *
 * TODO: replace after the next redeploy (scripts/deploy-testnet.sh prints it as
 * "wasm sha256 ..." and writes it to deployments/testnet.json).
 */
export const AGREEMENT_WASM_HASH = "e5da057d8a622ec74554009a7f35dd626180b3a17d8bf9dcb74579b9242342d7";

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

/** The live-demo terms: inventory goes to grace in 3 min and read-only in 6. */
export function demoTerms(nowSecs: number): TermsInput[] {
  return [
    { module: "inventory", amount: 300n * UNIT, due: nowSecs + 3 * MIN, grace: 3 * MIN, deliverBy: nowSecs + 2 * DAY, review: 2 * MIN },
    { module: "reports", amount: 400n * UNIT, due: nowSecs + 7 * DAY, grace: 3 * DAY, deliverBy: nowSecs + 10 * DAY, review: 2 * DAY },
  ];
}

/** Contract constant DISPUTE_PERIOD (lib.rs). */
export const DISPUTE_PERIOD = 30 * DAY;
