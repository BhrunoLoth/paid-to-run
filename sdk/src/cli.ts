#!/usr/bin/env node
// paid-to-run status <contractId> <module...> [--network testnet|mainnet]
// paid-to-run verify <contractId> <module> <file> [--network testnet|mainnet]
// paid-to-run inspect <contractId> [--network testnet|mainnet]
// paid-to-run statement <contractId> [--lang en|pt] [--network testnet|mainnet]
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { StrKey } from "@stellar/stellar-sdk";
import { AgreementError, PaidToRun, formatAmount, formatDate, formatStatement, statement } from "./index.js";

const args = process.argv.slice(2);
const flag = (name: string, def: string) => {
  const i = args.indexOf(name);
  return i >= 0 ? (args.splice(i, 2)[1] ?? "") : def;
};
const network = flag("--network", "testnet") as "testnet" | "mainnet";
const lang = flag("--lang", "en") as "en" | "pt";
const [cmd, contractId, ...modules] = args;

if (network !== "testnet" && network !== "mainnet") {
  console.error(`unknown network "${network}": use testnet or mainnet`);
  process.exit(2);
}
if (lang !== "en" && lang !== "pt") {
  console.error(`unknown language "${lang}": use en or pt`);
  process.exit(2);
}
const USAGE = `usage: paid-to-run status <contractId> <module...> [--network testnet|mainnet]
       paid-to-run verify <contractId> <module> <file> [--network testnet|mainnet]
       paid-to-run inspect <contractId> [--network testnet|mainnet]
       paid-to-run statement <contractId> [--lang en|pt] [--network testnet|mainnet]`;
const known = ["status", "verify", "inspect", "statement"];
// Asking for help is not an error: usage on stdout, exit 0.
if (process.argv.slice(2).some((a) => a === "--help" || a === "-h") || cmd === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (
  !contractId ||
  !known.includes(cmd) ||
  (cmd === "status" && modules.length === 0) ||
  (cmd === "verify" && modules.length !== 2) ||
  ((cmd === "inspect" || cmd === "statement") && modules.length !== 0)
) {
  console.error(USAGE);
  process.exit(2);
}

if (!StrKey.isValidContract(contractId)) {
  console.error(`${contractId}: not a valid contract ID (a C… address with a valid checksum)`);
  process.exit(1);
}
const ptr = new PaidToRun({ contractId, network });

// A failure to read: exit 1 for a wrong contract or argument, 3 when the chain wasn't reached.
function fail(what: string, e: unknown): void {
  const err = e as Error;
  const agreement = err instanceof AgreementError;
  console.error(`${what}: ${agreement ? "error" : "the agreement could not be read (network or RPC down)"}: ${err.message}`);
  process.exitCode = agreement ? 1 : 3;
}

// inspect: before signing, is this the published code, and what do the terms say?
// Exit 0 genuine, 6 not the published code (or its code can be swapped), 3 chain not reached, 1 error.
if (cmd === "inspect") {
  try {
    // The code first: an address that isn't the published code may not answer like an agreement at all.
    const code = await ptr.checkCode();
    if (!code.genuine) {
      const hash = code.code.kind === "wasm" ? code.code.hash : code.code.kind === "external" ? (code.code.hash ?? "unknown") : "none (token)";
      console.log(`NOT THE PUBLISHED CODE: ${contractId} (Stellar ${network})`);
      console.log(`  code    ${hash}`);
      console.log(`  ${code.detail}`);
      process.exit(6);
    }
    const i = await ptr.inspect();
    const amt = (v: bigint) => formatAmount(v, i.symbol);
    const days = (s: number) => (s % 86_400 === 0 ? `${s / 86_400} day${s === 86_400 ? "" : "s"}` : `${s} seconds`);
    const hash = i.code.code.kind === "wasm" ? i.code.code.hash : i.code.code.kind === "external" ? (i.code.code.hash ?? "unknown") : "none (token)";
    console.log(`${i.code.genuine ? "GENUINE" : "NOT THE PUBLISHED CODE"}: ${i.contractId} (Stellar ${i.network})`);
    console.log(`  code    ${hash}${i.code.code.kind === "external" ? ` (follows "${i.code.code.tag}" of ${i.code.code.owner})` : ""}`);
    console.log(`  ${i.code.detail}`);
    console.log("");
    console.log(`Vendor    ${i.vendor}`);
    console.log(`Client    ${i.client}`);
    console.log(`Token     ${i.tokenName ?? i.symbol ?? "?"} ${i.token}`);
    console.log(`Mediator  ${i.mediator ?? "none: a dispute nobody settles is split in half after 30 days"}`);
    console.log(`Total     ${amt(i.total)} in ${i.milestones.length} milestone${i.milestones.length === 1 ? "" : "s"}`);
    console.log(`Status    ${i.accepted ? "accepted by the client: the terms can't change" : "proposed: waiting for the client to accept"}`);
    for (const m of i.milestones) {
      console.log("");
      console.log(`Milestone ${m.index} · ${m.module} · ${amt(m.amount)}`);
      console.log(`  The client deposits by ${formatDate(m.due)}. If not, ${m.module} keeps working for ${days(m.grace)}, then turns read-only (data can still be read and exported).`);
      console.log(`  The vendor delivers by ${formatDate(m.deliverBy)}. If not, the client may take the deposit back and nothing is restricted.`);
      console.log(`  After delivery the client has ${days(m.review)} to approve or contest; silence pays the vendor.`);
    }
    process.exitCode = i.code.genuine ? 0 : 6;
  } catch (e) {
    fail(contractId, e);
  }
  process.exit();
}

// statement: a receipt for what was paid, a notice for what is overdue.
// Exit 0 nothing overdue, 7 something is overdue, 6 not the published code, 3 chain not reached, 1 error.
if (cmd === "statement") {
  try {
    const s = statement(await ptr.inspect(), Math.floor(Date.now() / 1000));
    console.log(formatStatement(s, lang));
    process.exitCode = !s.genuine ? 6 : s.overdueTotal > 0n ? 7 : 0;
  } catch (e) {
    fail(contractId, e);
  }
  process.exit();
}

// verify: is this file the build the agreement records, and was it paid?
// Exit 0 paid in full, 4 recorded but not paid in full, 5 not recorded, 3 chain not reached, 1 error.
if (cmd === "verify") {
  const [module, file] = modules;
  let build: string;
  try {
    build = createHash("sha256").update(await readFile(file)).digest("hex");
  } catch (e) {
    console.error(`${file}: ${(e as Error).message}`);
    process.exit(1);
  }
  try {
    const r = await ptr.verifyBuild(module, build);
    console.log(`${module}: ${r.status} (sha256 ${build})`);
    console.log(r.detail);
    process.exitCode = r.status === "paid" ? 0 : r.status === "recorded" ? 4 : 5;
  } catch (e) {
    fail(module, e);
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
