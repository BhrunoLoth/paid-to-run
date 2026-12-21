/**
 * The client's own wallet, as an alternative to the demo's test key.
 *
 * The demo signs every role with test keys kept in this browser by default.
 * With a wallet, the client's side (accept, deposit, approve, dispute, refund)
 * is signed outside this page: the page builds the transaction, the wallet
 * shows it and signs, and no secret of the client ever reaches this code.
 * Vendor, token issuer and mediator stay on test keys, since one visitor is
 * playing every part.
 *
 * Supported: the Varial browser extension (the wallet formerly called
 * Freighter), through `@stellar/varial-sdk`. Testnet only, like the rest of
 * the demo.
 */
import { NETWORK } from "./config";
import { WalletError } from "./errors";

export interface ExternalSigner {
  /** Shown in the page, e.g. "Varial". */
  readonly name: string;
  /** The account (G...) the wallet signs with. */
  readonly address: string;
  /** Signs a transaction envelope (base64 XDR) and returns the signed envelope. */
  signTransaction(xdr: string): Promise<string>;
}

export { WalletError };

/**
 * Test hook. An automated run can't click inside a browser extension, so it
 * may provide a signer here before the page asks for one (see
 * `scripts/external-signer.mjs`). Everything after this point (building,
 * sending, the contract's own checks) is the same code path as a real wallet.
 */
interface InjectedSigner {
  name?: string;
  address(): Promise<string>;
  signTransaction(xdr: string, networkPassphrase: string): Promise<string>;
}

declare global {
  interface Window {
    __ptrExternalSigner?: InjectedSigner;
  }
}

const NOT_FOUND =
  "No Varial wallet answered in this browser. Install the Varial extension (formerly Freighter), unlock it, switch it to Testnet and try again. The demo also runs without a wallet, on test keys.";

function reason(e: { message?: string } | undefined, fallback: string): string {
  const m = e?.message?.trim();
  if (!m) return fallback;
  return /reject|declin|denied/i.test(m) ? "The request was declined in the wallet." : m;
}

/** Asks the wallet for an account and checks it is on testnet. Opens the wallet's own window. */
export async function connectWallet(): Promise<ExternalSigner> {
  const injected = window.__ptrExternalSigner;
  if (injected) {
    const address = await injected.address();
    return { name: injected.name ?? "Test signer", address, signTransaction: (xdr) => injected.signTransaction(xdr, NETWORK.passphrase) };
  }

  const varial = await import("@stellar/varial-sdk");
  const found = await varial.isConnected().catch(() => null);
  if (!found?.isConnected) throw new WalletError(NOT_FOUND);

  const access = await varial.requestAccess();
  if (access.error || !access.address) throw new WalletError(reason(access.error, "The wallet didn't share an account."));

  const net = await varial.getNetwork().catch(() => null);
  if (net && !net.error && net.networkPassphrase && net.networkPassphrase !== NETWORK.passphrase) {
    throw new WalletError(`The wallet is on ${net.network || "another network"}. Switch it to Testnet: this demo never touches mainnet.`);
  }

  const address = access.address;
  return {
    name: "Varial",
    address,
    async signTransaction(xdr: string): Promise<string> {
      const r = await varial.signTransaction(xdr, { networkPassphrase: NETWORK.passphrase, address });
      if (r.error || !r.signedTxXdr) throw new WalletError(reason(r.error, "The wallet returned no signature."));
      if (r.signerAddress && r.signerAddress !== address) {
        throw new WalletError("The wallet signed with a different account than the one named as the client. Switch back to that account and try again.");
      }
      return r.signedTxXdr;
    },
  };
}
