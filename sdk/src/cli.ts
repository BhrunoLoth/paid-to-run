#!/usr/bin/env node
// paid-to-run status <contractId> <module...> [--network testnet|mainnet]
// paid-to-run verify <contractId> <module> <file> [--network testnet|mainnet]
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { AgreementError, PaidToRun } from "./index.js";

const args = process.argv.slice(2);
const netIdx = args.indexOf("--network");
const network = (netIdx >= 0 ? args.splice(netIdx, 2)[1] : "testnet") as "testnet" | "mainnet";
const [cmd, contractId, ...modules] = args;

if (network !== "testnet" && network !== "mainnet") {
  console.error(`unknown network "${network}": use testnet or mainnet`);
  process.exit(2);
}
const USAGE = `usage: paid-to-run status <contractId> <module...> [--network testnet|mainnet]
       paid-to-run verify <contractId> <module> <file> [--network testnet|mainnet]`;
if (!contractId || (cmd === "status" && modules.length === 0) || (cmd === "verify" && modules.length !== 2) || (cmd !== "status" && cmd !== "verify")) {
  console.error(USAGE);
  process.exit(2);
}

const ptr = new PaidToRun({ contractId, network });

// verify: is this file the build the agreement records, and was it paid?
// Exit 0 paid in full, 4 recorded but not paid in full, 5 not recorded, 3 chain not reached, 1 error.
if (cmd === "verify") {
  const [module, file] = modules;
  try {
    const build = createHash("sha256").update(await readFile(file)).digest("hex");
    const r = await ptr.verifyBuild(module, build);
    console.log(`${module}: ${r.status} (sha256 ${build})`);
    console.log(r.detail);
    process.exitCode = r.status === "paid" ? 0 : r.status === "recorded" ? 4 : 5;
  } catch (e) {
    const err = e as Error;
    console.error(`${module}: ${err instanceof AgreementError ? "error" : "the agreement could not be read (network or RPC down)"}: ${err.message}`);
    process.exitCode = err instanceof AgreementError || (err as NodeJS.ErrnoException).code ? 1 : 3;
  }
  process.exit();
}
for (const m of modules) {
  try {
    const a = await ptr.access(m);
    const until = a.until ? ` until ${new Date(a.until).toISOString()}` : "";
    console.log(`${m}: ${a.state}${until} (${a.source})`);
    // A status check must not look like an answer when the chain wasn't read.
    if (a.source === "offline") {
      console.error(`${m}: the agreement could not be read (network or RPC down); this is the offline rule, not the chain's answer`);
      process.exitCode = 3;
    }
  } catch (e) {
    console.log(`${m}: error ${(e as Error).message}`);
    process.exitCode = 1;
  }
}
