/**
 * Module access goes through the project's own SDK (sdk/src), the same code a
 * vendor ships in their software: `PaidToRun.access` with its cache and its
 * offline rule, and `PaidToRun.canWrite`. The demo doesn't re-implement it.
 *
 * Testnet: the SDK's own chain reader (RPC simulation of `access(module)`).
 * Mock: the SDK with a `reader` that asks the in-page copy of the contract.
 */
import { AgreementError, PaidToRun, type AccessReader, type AccessState as SdkState } from "../../sdk/src/index";
import { ContractError } from "./errors";
import type { AccessInfo, AccessState } from "./types";

const FROM_SDK: Record<SdkState, AccessState> = { active: "Active", grace: "Grace", readonly: "ReadOnly", perpetual: "Perpetual" };
const TO_SDK: Record<AccessState, SdkState> = { Active: "active", Grace: "grace", ReadOnly: "readonly", Perpetual: "perpetual" };

/**
 * Testnet: the SDK reads the chain. The cache is kept short (1 s) so a read
 * right after a transaction is fresh; `canWrite` right after `access` hits it.
 */
export function testnetAccess(contractId: string, rpcUrl: string, passphrase: string): PaidToRun {
  return new PaidToRun({ contractId, network: "testnet", rpcUrl, networkPassphrase: passphrase, cacheTtlMs: 1000, timeoutMs: 15_000 });
}

/** Mock: the SDK with a reader that asks the in-page contract. No cache: the mock clock can jump. */
export function mockAccess(contractId: string, read: (module: string) => AccessInfo): PaidToRun {
  const reader: AccessReader = async (module) => {
    try {
      const a = read(module);
      return { state: TO_SDK[a.state], until: a.until ? a.until * 1000 : null };
    } catch (e) {
      // A contract error is a real answer, not a network problem: never apply the offline rule to it.
      if (e instanceof ContractError) throw new AgreementError(e.message, e.code);
      throw e;
    }
  };
  return new PaidToRun({ contractId, reader, cacheTtlMs: 0 });
}

/** Every module's access, as the SDK answers it (state, deadline, canWrite, source). */
export async function readAccess(ptr: PaidToRun, modules: string[]): Promise<Record<string, AccessInfo>> {
  const out: Record<string, AccessInfo> = {};
  await Promise.all(
    modules.map(async (m) => {
      const a = await ptr.access(m);
      // canWrite right after access is answered from the SDK's cache (or the same offline rule).
      const canWrite = await ptr.canWrite(m);
      out[m] = {
        state: FROM_SDK[a.state],
        until: a.until ? Math.floor(a.until / 1000) : 0,
        canWrite,
        source: a.source,
        checkedAt: a.checkedAt,
      };
    }),
  );
  return out;
}

/** May the software edit this module? (the SDK's `canWrite`; read-only otherwise) */
export function writable(a: AccessInfo | undefined): boolean {
  if (!a) return true;
  return a.canWrite ?? a.state !== "ReadOnly";
}
