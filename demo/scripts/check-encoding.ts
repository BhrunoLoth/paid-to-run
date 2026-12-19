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
const mediator = Keypair.random().publicKey();
const token = "CDWU4X2F44AIA6C6OHIR2UECJBZKIH636FFPPNF2TQ2KHT7553GVPNZQ";
const now = 1_800_000_000;
const terms = demoTerms(now);

// Constructor: (vendor, client, token, terms: Vec<MilestoneTerms>, mediator: Option<Address>),
// built exactly as chain.ts's setup builds it, with a mediator and without one.
const ctorArgs = (med: string | null) => [
  new Address(vendor).toScVal(),
  new Address(client).toScVal(),
  new Address(token).toScVal(),
  xdr.ScVal.scvVec(terms.map(_internal.termsScVal)),
  _internal.optAddr(med),
];
const specTerms = terms.map((t) => ({ module: t.module, amount: t.amount, due: BigInt(t.due), grace: BigInt(t.grace), deliver_by: BigInt(t.deliverBy), review: BigInt(t.review) }));
const mine = ctorArgs(mediator);
check(same(mine, spec.funcArgsToScVals("__constructor", { vendor, client, token, terms: specTerms, mediator })), "constructor args (with a mediator) match the contract spec");
check(
  same(ctorArgs(null), spec.funcArgsToScVals("__constructor", { vendor, client, token, terms: specTerms, mediator: undefined })),
  "constructor args (no mediator) match the contract spec",
);
check(spec.getFunc("__constructor").inputs.length === 5, "the contract's constructor takes 5 args (vendor, client, token, terms, mediator)");

// Every action
const snap = {
  parties: { vendor, client, token, mediator },
  milestones: terms.map((t) => ({ terms: t })),
} as unknown as Snapshot;
const snapNoMed = { ...snap, parties: { ...snap.parties, mediator: null } } as Snapshot;
const hash = "ab".repeat(32);
const cases: [Action, string, object][] = [
  [{ fn: "accept" }, "accept", { token, total: 7_000_000_000n, mediator }],
  [{ fn: "deposit", index: 0 }, "deposit", { from: client, index: 0 }],
  [{ fn: "deliver", index: 1, hash }, "deliver", { index: 1, hash: Buffer.from(hash, "hex") }],
  [{ fn: "approve", index: 1, hash }, "approve", { index: 1, deliverable: Buffer.from(hash, "hex") }],
  [{ fn: "dispute", index: 0 }, "dispute", { index: 0 }],
  [{ fn: "refund", index: 0 }, "refund", { index: 0 }],
  [{ fn: "release", index: 0 }, "release", { index: 0 }],
  [{ fn: "extend", index: 0, newDue: now + 600 }, "extend", { index: 0, new_due: BigInt(now + 600) }],
  [{ fn: "settle", index: 0, toVendor: 1_500_000_000n }, "settle", { index: 0, to_vendor: 1_500_000_000n }],
  [{ fn: "mediate", index: 0, toVendor: 2_100_000_000n }, "mediate", { index: 0, to_vendor: 2_100_000_000n }],
  [{ fn: "withdraw", to: "vendor" }, "withdraw", { to: vendor }],
];
for (const [action, fn, args] of cases) {
  const c = _internal.callArgs(action, snap);
  check(c.fn === fn && same(c.args, spec.funcArgsToScVals(fn, args)), `${fn} args match the contract spec`);
}
{
  // An agreement without a mediator: accept restates None.
  const c = _internal.callArgs({ fn: "accept" }, snapNoMed);
  check(same(c.args, spec.funcArgsToScVals("accept", { token, total: 7_000_000_000n, mediator: undefined })), "accept args (no mediator) match the contract spec");
}
// Every function the contract exports that takes arguments is covered (so a new one isn't missed).
{
  const covered = new Set(["__constructor", ...cases.map(([, fn]) => fn)]);
  const views = new Set(["access", "owed", "balance"]);
  const missing = spec.funcs().map((f) => String(f.name)).filter((n) => !covered.has(n) && !views.has(n) && spec.getFunc(n).inputs.length > 0);
  check(missing.length === 0, `every contract function with arguments is encoded by the demo${missing.length ? ` (missing: ${missing.join(", ")})` : ""}`);
}

// mediator(): Option<Address> decodes to the address, or null (chain.ts reads `r.value ? String(r.value) : null`)
{
  const medType = spec.getFunc("mediator").outputs[0];
  const some = scValToNative(spec.nativeToScVal(mediator, medType));
  const none = scValToNative(spec.nativeToScVal(undefined, medType));
  check((some ? String(some) : null) === mediator && (none ? String(none) : null) === null, "mediator() decodes Some(address) and None");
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
    mediated: false,
  },
  {
    terms: { module: "reports", amount: 4_000_000_000n, due: BigInt(now), grace: 180n, deliver_by: BigInt(now + 1000), review: 120n },
    deposited_at: BigInt(now + 5),
    delivered_at: BigInt(now + 9),
    deliverable: Buffer.from(hash, "hex"),
    on_time: true,
    disputed_at: BigInt(now + 20),
    released: true,
    refunded: false,
    paid: 2_100_000_000n,
    split_by_timeout: false,
    mediated: true,
  },
];
const encoded = spec.nativeToScVal(sample, msType);
const parsed = (scValToNative(encoded) as Record<string, unknown>[]).map(parseMilestone);
check(
  parsed[0].terms.module === "inventory" && parsed[0].terms.amount === 3_000_000_000n && parsed[0].terms.deliverBy === now + 1000 && parsed[0].deliverable === hash && parsed[0].onTime && parsed[0].depositedAt === now + 5 && parsed[0].splitByTimeout,
  "milestones() decodes",
);
check(parsed[1].mediated && !parsed[1].splitByTimeout && parsed[1].paid === 2_100_000_000n && parsed[1].disputedAt === now + 20 && !parsed[0].mediated, "milestones() decodes mediated");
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
