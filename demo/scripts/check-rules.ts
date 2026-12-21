/**
 * Is the demo's mock still the contract? Replays every call recorded in
 * conformance/agreement-trace.json (written by the contract's own tests, from
 * the real contract) on src/rules.ts and compares, step by step: the result or
 * error code, both modules' access, every milestone field, the token balances
 * and what is owed.
 *
 *   npm run check:rules            # exit 1 and the first differences if the mock drifted
 */
import { readFileSync } from "node:fs";
import { ContractError, TokenError } from "../src/errors";
import { accessOf, applyAction, fresh, type AgreementState } from "../src/rules";
import type { Action } from "../src/types";

interface Step {
  t: number;
  op: Action["fn"];
  args: number[];
  r: number;
  accepted: boolean;
  access: [string, number, string, number];
  ms: number[][];
  bal: [number, number, number];
  owed: [number, number];
}
interface Trace {
  terms: { module: string; amount: number; due: number; grace: number; deliver_by: number; review: number }[];
  scenarios: { name: string; mediator: boolean; funds: number; steps: Step[] }[];
}

// `npm run` starts in demo/; the trace sits beside it, at the repository root.
const path = process.argv[2] ?? "../conformance/agreement-trace.json";
const trace = JSON.parse(readFileSync(path, "utf8")) as Trace;

const ID = "contract";
const hashOf = (b: number) => b.toString(16).padStart(2, "0").repeat(32);

function action(s: Step): Action {
  const [a, b] = s.args;
  switch (s.op) {
    case "accept":
      return { fn: "accept" };
    case "deposit":
    case "dispute":
    case "release":
    case "refund":
      return { fn: s.op, index: a };
    case "deliver":
    case "approve":
      return { fn: s.op, index: a, hash: hashOf(b) };
    case "settle":
    case "mediate":
      return { fn: s.op, index: a, toVendor: BigInt(b) };
    case "extend":
      return { fn: "extend", index: a, newDue: b };
    case "withdraw":
      return { fn: "withdraw", to: a === 1 ? "vendor" : "client" };
  }
}

let steps = 0;
const diffs: string[] = [];
for (const sc of trace.scenarios) {
  const a: AgreementState = {
    parties: { vendor: "vendor", client: "client", token: "token", mediator: sc.mediator ? "mediator" : null },
    accepted: false,
    owed: new Map(),
    balances: new Map([["client", BigInt(sc.funds)]]),
    milestones: trace.terms.map((t) =>
      fresh({ module: t.module, amount: BigInt(t.amount), due: t.due, grace: t.grace, deliverBy: t.deliver_by, review: t.review }),
    ),
  };
  for (const [n, s] of sc.steps.entries()) {
    steps++;
    // Like a transaction: a call that fails changes nothing.
    const before = structuredClone(a);
    let r = 0;
    try {
      applyAction(a, ID, action(s), s.t);
    } catch (e) {
      // The contract's error code. A refusal by the token (not enough balance) reaches the caller
      // as the token's own code, which is what the trace records too.
      if (e instanceof ContractError || e instanceof TokenError) r = e.code;
      else throw e;
      Object.assign(a, before);
    }
    const inv = accessOf(a, "inventory", s.t);
    const rep = accessOf(a, "reports", s.t);
    const got = {
      r,
      accepted: a.accepted,
      access: [inv.state, inv.until, rep.state, rep.until],
      ms: a.milestones.map((m) => [
        m.terms.due,
        m.depositedAt,
        m.deliveredAt,
        m.deliverable ? parseInt(m.deliverable.slice(0, 2), 16) : 0,
        +m.onTime,
        m.disputedAt,
        +m.released,
        +m.refunded,
        Number(m.paid),
        +m.splitByTimeout,
        +m.mediated,
      ]),
      bal: ["vendor", "client", ID].map((k) => Number(a.balances.get(k) ?? 0n)),
      owed: ["vendor", "client"].map((k) => Number(a.owed.get(k) ?? 0n)),
    };
    const want = { r: s.r, accepted: s.accepted, access: s.access, ms: s.ms, bal: s.bal, owed: s.owed };
    for (const k of Object.keys(want) as (keyof typeof want)[]) {
      if (JSON.stringify(got[k]) !== JSON.stringify(want[k])) {
        diffs.push(`"${sc.name}", step ${n + 1} (${s.op} ${s.args.join(", ")} at t=${s.t}): ${k}\n    contract ${JSON.stringify(want[k])}\n    mock     ${JSON.stringify(got[k])}`);
      }
    }
  }
}

if (diffs.length) {
  console.error(`The mock differs from the contract in ${diffs.length} place(s). First ones:\n`);
  for (const d of diffs.slice(0, 12)) console.error("  " + d);
  process.exit(1);
}
console.log(`ok: demo/src/rules.ts matches the contract on ${steps} recorded calls in ${trace.scenarios.length} sequences`);
