#!/usr/bin/env node
// paid-to-run status <contractId> <module...> [--network testnet|mainnet]
import { PaidToRun } from "./index.js";

const args = process.argv.slice(2);
const netIdx = args.indexOf("--network");
const network = (netIdx >= 0 ? args.splice(netIdx, 2)[1] : "testnet") as "testnet" | "mainnet";
const [cmd, contractId, ...modules] = args;

if (network !== "testnet" && network !== "mainnet") {
  console.error(`unknown network "${network}": use testnet or mainnet`);
  process.exit(2);
}
if (cmd !== "status" || !contractId || modules.length === 0) {
  console.error("usage: paid-to-run status <contractId> <module...> [--network testnet|mainnet]");
  process.exit(2);
}

const ptr = new PaidToRun({ contractId, network });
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
