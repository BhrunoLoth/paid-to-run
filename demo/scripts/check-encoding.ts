/**
 * Offline check that the demo encodes and decodes exactly what the contract
 * expects, using the contract's own spec embedded in the built WASM.
 *
 *   stellar contract build            # from the repository root
 *   cd demo && npm run check:encoding [path/to/agreement.wasm]
 *
 * No network needed. Exits non-zero on any mismatch.
 */
import { readFileSync } from "node:fs";
import { Keypair, Networks, Operation, TransactionBuilder, Account, Address, contract, scValToNative, xdr, authorizeEntry } from "@stellar/stellar-sdk";
import { parseAccess } from "../../sdk/src/index";
import { _internal, deployedContractId, parseMilestone } from "../src/chain";
import { AGREEMENT_WASM_HASH, demoTerms } from "../src/config";
import type { Action, Snapshot } from "../src/types";

const wasmPath = process.argv[2] ?? "../target/wasm32v1-none/release/agreement.wasm";
const spec = contract.Spec.fromWasm(readFileSync(wasmPath));
let failures = 0;
const check = (ok: boolean, msg: string) => {
  console.log(`${ok ? "ok  " : "FAIL"} ${msg}`);
  if (!ok) failures++;
};
const same = (a: xdr.ScVal[], b: xdr.ScVal[]) => a.length === b.length && a.every((x, i) => x.toXDR("base64") === b[i].toXDR("base64"));

const vendor = Keypair.random().publicKey();
const client = Keypair.random().publicKey();
const token = "CDWU4X2F44AIA6C6OHIR2UECJBZKIH636FFPPNF2TQ2KHT7553GVPNZQ";
const now = 1_800_000_000;
const terms = demoTerms(now);

// Constructor: (vendor, client, token, terms: Vec<MilestoneTerms>)
const mine = [
  new Address(vendor).toScVal(),
  new Address(client).toScVal(),
  new Address(token).toScVal(),
  xdr.ScVal.scvVec(terms.map(_internal.termsScVal)),
];
const theirs = spec.funcArgsToScVals("__constructor", {
  vendor,
  client,
  token,
  terms: terms.map((t) => ({ module: t.module, amount: t.amount, due: BigInt(t.due), grace: BigInt(t.grace), deliver_by: BigInt(t.deliverBy), review: BigInt(t.review) })),
});
check(same(mine, theirs), "constructor args match the contract spec");

// Every action
const snap = {
  parties: { vendor, client, token },
  milestones: terms.map((t) => ({ terms: t })),
} as unknown as Snapshot;
const hash = "ab".repeat(32);
const cases: [Action, string, object][] = [
  [{ fn: "accept" }, "accept", { token, total: 7_000_000_000n }],
  [{ fn: "deposit", index: 0 }, "deposit", { from: client, index: 0 }],
  [{ fn: "deliver", index: 1, hash }, "deliver", { index: 1, hash: Buffer.from(hash, "hex") }],
  [{ fn: "approve", index: 1, hash }, "approve", { index: 1, deliverable: Buffer.from(hash, "hex") }],
  [{ fn: "dispute", index: 0 }, "dispute", { index: 0 }],
  [{ fn: "refund", index: 0 }, "refund", { index: 0 }],
  [{ fn: "release", index: 0 }, "release", { index: 0 }],
  [{ fn: "extend", index: 0, newDue: now + 600 }, "extend", { index: 0, new_due: BigInt(now + 600) }],
  [{ fn: "settle", index: 0, toVendor: 1_500_000_000n }, "settle", { index: 0, to_vendor: 1_500_000_000n }],
  [{ fn: "withdraw", to: "vendor" }, "withdraw", { to: vendor }],
];
for (const [action, fn, args] of cases) {
  const c = _internal.callArgs(action, snap);
  check(c.fn === fn && same(c.args, spec.funcArgsToScVals(fn, args)), `${fn} args match the contract spec`);
}

// Decoding what the contract returns
const msType = spec.getFunc("milestones").outputs[0];
const sample = [
  {
    terms: { module: "inventory", amount: 3_000_000_000n, due: BigInt(now), grace: 180n, deliver_by: BigInt(now + 1000), review: 120n },
    deposited_at: BigInt(now + 5),
    delivered_at: 0n,
    deliverable: Buffer.from(hash, "hex"),
    on_time: true,
    disputed_at: 0n,
    released: false,
    refunded: false,
    paid: 0n,
    split_by_timeout: true,
  },
];
const encoded = spec.nativeToScVal(sample, msType);
const parsed = (scValToNative(encoded) as Record<string, unknown>[]).map(parseMilestone);
check(
  parsed[0].terms.module === "inventory" && parsed[0].terms.amount === 3_000_000_000n && parsed[0].terms.deliverBy === now + 1000 && parsed[0].deliverable === hash && parsed[0].onTime && parsed[0].depositedAt === now + 5 && parsed[0].splitByTimeout,
  "milestones() decodes",
);
const accType = spec.getFunc("access").outputs[0];
for (const st of ["Active", "Grace", "ReadOnly", "Perpetual"]) {
  // The spec's Result<AccessInfo, Error> output: encode the Ok value.
  const okType = accType.type === "scSpecTypeResult" ? accType.result.okType : accType;
  const v = spec.nativeToScVal({ state: { tag: st, values: undefined }, until: 42n }, okType);
  // The demo reads access through the SDK: check the SDK's parser against the contract's spec.
  const a = parseAccess(scValToNative(v));
  check(a.state === st.toLowerCase() && a.until === 42_000, `access() decodes ${st} (SDK parseAccess)`);
}

// createCustomContract with constructor args builds and serializes
const src = Keypair.random();
const op = Operation.createCustomContract({
  address: new Address(src.publicKey()),
  wasmHash: _internal.hexToBytes(AGREEMENT_WASM_HASH),
  salt: new Uint8Array(32).fill(7),
  constructorArgs: mine,
});
const tx = new TransactionBuilder(new Account(src.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET }).addOperation(op).setTimeout(60).build();
tx.sign(src);
check(TransactionBuilder.fromXDR(tx.toXDR(), Networks.TESTNET).toXDR() === tx.toXDR(), "deploy transaction round-trips");

// A co-signer's auth entry can be signed (settle needs vendor + client)
const clientKp = Keypair.random();
const entry = new xdr.SorobanAuthorizationEntry({
  credentials: xdr.SorobanCredentials.sorobanCredentialsAddress(
    new xdr.SorobanAddressCredentials({ address: new Address(clientKp.publicKey()).toScAddress(), nonce: 1n, signatureExpirationLedger: 0, signature: xdr.ScVal.scvVoid() }),
  ),
  rootInvocation: new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(token).toScAddress(), functionName: "settle", args: [] }),
    ),
    subInvocations: [],
  }),
});
const signed = await authorizeEntry(entry, clientKp, 1000, Networks.TESTNET);
check(signed.credentials.type === "sorobanCredentialsAddress" && signed.credentials.address.signatureExpirationLedger === 1000, "co-signer auth entry is signed");

// The agreement address a retried setup derives from deployer + salt. Expected value from
// soroban-sdk 30 (`env.deployer().with_address(vendor, [9; 32]).deployed_address()` with the
// testnet network ID), so the demo finds an agreement whose deploy confirmation was lost.
check(
  deployedContractId("GCJ7QURK2XHIWEPUXLRCNI24SOKF4E7J7SV6FN6MJ27DECYIMZ3H6KV7", new Uint8Array(32).fill(9), Networks.TESTNET) ===
    "CCFULJQHSGBPQXRBDEVIPD6726OWFZWZLPRAFJFSBNR4G3L3X4MVMCHQ",
  "deployed contract ID matches the host's derivation",
);

if (failures) {
  console.error(`${failures} check(s) failed`);
  process.exit(1);
}
console.log("all encoding checks passed");
