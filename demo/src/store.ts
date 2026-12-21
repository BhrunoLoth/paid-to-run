/**
 * Browser-only storage. Secret keys live in this visitor's localStorage and
 * are for Stellar TESTNET ONLY: they hold play money from friendbot and a
 * demo token. Nothing here is ever sent anywhere except as signatures.
 */
import type { Role } from "./types";

export interface DemoState {
  /** Testnet secret keys (S...), only for keys this browser created. */
  keys: Partial<Record<Role, string>>;
  /** Public addresses (also known for read-only agreements). */
  addresses: Partial<Record<Role, string>>;
  /** The client signs with an outside wallet: only its name and address are kept, never a secret. */
  wallet?: { name: string; address: string };
  token?: string;
  contractId?: string;
  /** Setup progress, so a failed setup resumes where it stopped. */
  setup?: {
    funded?: boolean;
    issued?: boolean;
    sac?: boolean;
    startedAt?: number;
    /** A transaction sent but not yet confirmed: its hash is saved first, so a retry checks it instead of sending twice. */
    pending?: { step: string; hash: string; validUntil: number };
    /** Deploy salt, kept across retries so at most one agreement is ever deployed. */
    salt?: string;
  };
}

const PREFIX = "paid-to-run-demo";

function keyFor(mode: string): string {
  return `${PREFIX}:${mode}`;
}

export function loadState(mode: string): DemoState {
  try {
    const raw = localStorage.getItem(keyFor(mode));
    if (raw) return { keys: {}, addresses: {}, ...JSON.parse(raw) };
  } catch {
    /* corrupted storage: start over */
  }
  return { keys: {}, addresses: {} };
}

export function saveState(mode: string, s: DemoState): void {
  localStorage.setItem(keyFor(mode), JSON.stringify(s));
}

export function clearState(mode: string): void {
  localStorage.removeItem(keyFor(mode));
  localStorage.removeItem(`${PREFIX}:${mode}:erp`);
}

export function loadJSON<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(`${PREFIX}:${key}`);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function saveJSON(key: string, v: unknown): void {
  localStorage.setItem(`${PREFIX}:${key}`, JSON.stringify(v));
}
