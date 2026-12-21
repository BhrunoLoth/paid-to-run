//! What the contract does, written down for the demo's mock to be checked against.
//!
//! The web demo can run without a network (`?mock=1`). For that it restates
//! this contract's rules in TypeScript (`demo/src/rules.ts`), and a restated
//! rule can drift. So this test plays scripted and random sequences of calls
//! against the real contract and records, after every call, the result and
//! the whole state. The record is `conformance/agreement-trace.json`;
//! `npm run check:rules` in `demo/` replays the same sequences on the mock
//! and compares every step.
//!
//! The test fails if the committed file is not what the contract does today.
//! To rewrite it after a deliberate change: `UPDATE_TRACE=1 cargo test conformance`.
use super::*;
use std::{fmt::Write as _, format, string::String, vec::Vec as StdVec};

#[derive(Clone, Copy)]
enum Op {
    Accept,
    Deposit(u32),
    Deliver(u32, u8),
    Approve(u32, u8),
    Dispute(u32),
    Settle(u32, i128),
    Mediate(u32, i128),
    Release(u32),
    Refund(u32),
    Extend(u32, u64),
    /// `true`: to the vendor; `false`: to the client.
    Withdraw(bool),
}

struct Scenario {
    name: String,
    mediator: bool,
    /// What the client holds at the start.
    funds: i128,
    steps: StdVec<(u64, Op)>,
}

/// Three milestones, two modules; `inventory` is paid by milestones 0 and 2.
/// 0 `inventory` 300, pay by day 10 (+5), deliver by day 20, review 3 days.
/// 1 `reports`   400, pay by day 20 (+5), deliver by day 30, review 3 days.
/// 2 `inventory` 200, pay by day 40 (+5), deliver by day 50, review 3 days.
const TERMS: [(&str, i128, u64, u64, u64, u64); 3] = [
    ("inventory", 300, 10 * DAY, 5 * DAY, 20 * DAY, 3 * DAY),
    ("reports", 400, 20 * DAY, 5 * DAY, 30 * DAY, 3 * DAY),
    ("inventory", 200, 40 * DAY, 5 * DAY, 50 * DAY, 3 * DAY),
];
const TOTAL: i128 = 900;

/// 0 = went through, n = the contract's error code, -1 = failed outside the
/// contract's own errors (the token refused the transfer).
fn code<T, C>(r: Result<Result<T, C>, Result<Error, soroban_sdk::InvokeError>>) -> i64 {
    match r {
        Ok(_) => 0,
        Err(Ok(e)) => e as i64,
        Err(Err(_)) => -1,
    }
}

fn run(sc: &Scenario) -> String {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let mediator = sc.mediator.then(|| Address::generate(&env));
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &sc.funds);
    let token = TokenClient::new(&env, &sac.address());
    let mut terms = Vec::new(&env);
    for (module, amount, due, grace, deliver_by, review) in TERMS {
        terms.push_back(MilestoneTerms {
            module: Symbol::new(&env, module),
            amount,
            due,
            grace,
            deliver_by,
            review,
        });
    }
    let id = env.register(
        Agreement,
        (
            vendor.clone(),
            client.clone(),
            sac.address(),
            terms,
            mediator.clone(),
        ),
    );
    let a = AgreementClient::new(&env, &id);
    let hash = |b: u8| BytesN::from_array(&env, &[b; 32]);

    let mut out = format!(
        "  {{\"name\": \"{}\", \"mediator\": {}, \"funds\": {}, \"steps\": [\n",
        sc.name, sc.mediator, sc.funds
    );
    for (n, (t, op)) in sc.steps.iter().enumerate() {
        env.ledger().set_timestamp(*t);
        let (name, args, r) = match *op {
            Op::Accept => (
                "accept",
                String::new(),
                code(a.try_accept(&sac.address(), &TOTAL, &mediator)),
            ),
            Op::Deposit(i) => ("deposit", format!("{i}"), code(a.try_deposit(&client, &i))),
            Op::Deliver(i, h) => (
                "deliver",
                format!("{i}, {h}"),
                code(a.try_deliver(&i, &hash(h))),
            ),
            Op::Approve(i, h) => (
                "approve",
                format!("{i}, {h}"),
                code(a.try_approve(&i, &hash(h))),
            ),
            Op::Dispute(i) => ("dispute", format!("{i}"), code(a.try_dispute(&i))),
            Op::Settle(i, v) => ("settle", format!("{i}, {v}"), code(a.try_settle(&i, &v))),
            Op::Mediate(i, v) => ("mediate", format!("{i}, {v}"), code(a.try_mediate(&i, &v))),
            Op::Release(i) => ("release", format!("{i}"), code(a.try_release(&i))),
            Op::Refund(i) => ("refund", format!("{i}"), code(a.try_refund(&i))),
            Op::Extend(i, due) => (
                "extend",
                format!("{i}, {due}"),
                code(a.try_extend(&i, &due)),
            ),
            Op::Withdraw(v) => (
                "withdraw",
                format!("{}", v as u8),
                code(a.try_withdraw(if v { &vendor } else { &client })),
            ),
        };
        let access = |module: &str| {
            let i = a.access(&Symbol::new(&env, module));
            format!("\"{:?}\", {}", i.state, i.until)
        };
        let mut ms = String::new();
        for m in a.milestones().iter() {
            let h = m.deliverable.map_or(0, |d| d.to_array()[0]);
            let _ = write!(
                ms,
                "{}[{}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}]",
                if ms.is_empty() { "" } else { ", " },
                m.terms.due,
                m.deposited_at,
                m.delivered_at,
                h,
                m.on_time as u8,
                m.disputed_at,
                m.released as u8,
                m.refunded as u8,
                m.paid,
                m.split_by_timeout as u8,
                m.mediated as u8
            );
        }
        let _ = writeln!(
            out,
            "    {{\"t\": {t}, \"op\": \"{name}\", \"args\": [{args}], \"r\": {r}, \"accepted\": {}, \"access\": [{}, {}], \"ms\": [{ms}], \"bal\": [{}, {}, {}], \"owed\": [{}, {}]}}{}",
            a.accepted(),
            access("inventory"),
            access("reports"),
            token.balance(&vendor),
            token.balance(&client),
            token.balance(&id),
            a.owed(&vendor),
            a.owed(&client),
            if n + 1 == sc.steps.len() { "" } else { "," }
        );
    }
    out.push_str("  ]}");
    out
}

fn scripted() -> StdVec<Scenario> {
    use Op::*;
    let s = |name: &str, mediator: bool, steps: &[(u64, Op)]| Scenario {
        name: name.into(),
        mediator,
        funds: TOTAL,
        steps: steps.to_vec(),
    };
    std::vec![
        s(
            "paid, delivered, approved: the module becomes the client's for good",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(1)),
                (3 * DAY, Deliver(1, 7)),
                (3 * DAY, Approve(1, 8)), // not the hash that was delivered
                (3 * DAY, Approve(1, 7)),
                (4 * DAY, Deposit(1)),
            ],
        ),
        s(
            "unpaid: active, grace, read-only, and paying brings it back",
            false,
            &[
                (DAY, Accept),
                (10 * DAY, Release(0)),
                (10 * DAY + 1, Release(0)),
                (15 * DAY, Dispute(0)),
                (15 * DAY + 1, Refund(0)),
                (16 * DAY, Deposit(0)),
                (16 * DAY, Deposit(0)),
            ],
        ),
        s(
            "two milestones of one module: paid in full only when both are",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(0)),
                (3 * DAY, Deliver(0, 1)),
                (6 * DAY - 1, Release(0)), // review still open
                (6 * DAY, Release(0)),     // silence pays
                (41 * DAY, Extend(2, 60 * DAY)),
                (61 * DAY, Deposit(2)),
                (62 * DAY, Deliver(2, 2)), // late: after day 50
                (70 * DAY, Release(2)),
            ],
        ),
        s(
            "dispute nobody settles: half each after 30 days, module read-only",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(0)),
                (3 * DAY, Deliver(0, 1)),
                (4 * DAY, Dispute(0)),
                (4 * DAY, Dispute(0)),
                (5 * DAY, Deliver(0, 2)), // a fix doesn't erase the dispute
                (5 * DAY, Mediate(0, 100)), // no mediator named
                (34 * DAY - 1, Release(0)),
                (34 * DAY, Release(0)),
                (35 * DAY, Deposit(0)),
            ],
        ),
        s(
            "dispute with a mediator: a ruling, and 60 days if there is none",
            true,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(0)),
                (2 * DAY, Deposit(1)),
                (3 * DAY, Deliver(0, 1)),
                (3 * DAY, Deliver(1, 2)),
                (4 * DAY, Mediate(0, 100)), // not disputed
                (4 * DAY, Dispute(0)),
                (4 * DAY, Dispute(1)),
                (5 * DAY, Mediate(0, 301)),
                (5 * DAY, Mediate(0, 100)),
                (5 * DAY, Mediate(0, 100)),
                (40 * DAY, Release(1)), // 30 days passed, not 60
                (64 * DAY, Release(1)),
            ],
        ),
        s(
            "dispute settled by both: any split, and the module is not restricted",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(1)),
                (3 * DAY, Deliver(1, 2)),
                (4 * DAY, Dispute(1)),
                (5 * DAY, Settle(1, -1)),
                (5 * DAY, Settle(1, 401)),
                (5 * DAY, Settle(1, 150)),
                (26 * DAY, Withdraw(true)),
            ],
        ),
        s(
            "nothing delivered by the deadline: the client takes the deposit back",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(0)),
                (20 * DAY, Refund(0)),
                (20 * DAY + 1, Refund(0)),
                (21 * DAY, Deliver(0, 1)),
                (21 * DAY, Refund(0)),
            ],
        ),
        s(
            "late work: refusable during its review, then silence pays",
            false,
            &[
                (DAY, Accept),
                (2 * DAY, Deposit(0)),
                (2 * DAY, Deposit(1)),
                (21 * DAY, Deliver(0, 5)), // a day late
                (22 * DAY, Refund(0)),     // refused inside its review window
                (31 * DAY, Deliver(1, 4)), // a day late
                (34 * DAY + 1, Refund(1)), // the review window is over
                (34 * DAY + 1, Release(1)),
            ],
        ),
        s(
            "before the client accepts, and terms that expired unsigned",
            false,
            &[
                (DAY, Deposit(0)),
                (DAY, Deliver(0, 1)),
                (2 * DAY, Extend(0, 11 * DAY)),
                (2 * DAY, Extend(0, 11 * DAY)),
                (2 * DAY, Extend(9, 11 * DAY)),
                (16 * DAY + 1, Accept),
                (16 * DAY + 1, Extend(0, 30 * DAY)),
                (16 * DAY + 1, Accept),
                (16 * DAY + 1, Accept),
            ],
        ),
    ]
}

/// Random sequences from a fixed seed: the same on every machine.
fn random() -> StdVec<Scenario> {
    let mut x: u64 = 0x5EED_1997;
    let mut next = move |n: u64| {
        x = x
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        (x >> 33) % n
    };
    let mut out = StdVec::new();
    for k in 0..30 {
        let mediator = next(2) == 0;
        let funds = if next(5) == 0 { 350 } else { TOTAL };
        let mut t = DAY;
        let mut steps = StdVec::new();
        if next(6) != 0 {
            steps.push((t, Op::Accept));
        }
        for _ in 0..24 {
            t += [0, 0, 3600, DAY, DAY, 2 * DAY, 4 * DAY, 6 * DAY, 31 * DAY][next(9) as usize];
            let i = [0, 0, 0, 1, 1, 2, 2, 3][next(8) as usize];
            let h = 1 + next(2) as u8;
            let v = [0, 100, 150, 300, 400, 401, -1][next(7) as usize];
            let op = match next(20) {
                0 => Op::Accept,
                1..=4 => Op::Deposit(i),
                5..=7 => Op::Deliver(i, h),
                8..=9 => Op::Approve(i, h),
                10..=11 => Op::Dispute(i),
                12 => Op::Settle(i, v),
                13..=14 => Op::Mediate(i, v),
                15..=16 => Op::Release(i),
                17 => Op::Refund(i),
                18 => Op::Extend(i, t + [0, DAY, 10 * DAY][next(3) as usize]),
                _ => Op::Withdraw(next(2) == 0),
            };
            steps.push((t, op));
        }
        out.push(Scenario {
            name: format!("random {k}"),
            mediator,
            funds,
            steps,
        });
    }
    out
}

#[test]
fn conformance_trace_is_what_the_contract_does() {
    let mut scenarios = scripted();
    scenarios.extend(random());
    let mut trace = String::from("{\"terms\": [\n");
    for (n, (module, amount, due, grace, deliver_by, review)) in TERMS.iter().enumerate() {
        let _ = writeln!(
            trace,
            "  {{\"module\": \"{module}\", \"amount\": {amount}, \"due\": {due}, \"grace\": {grace}, \"deliver_by\": {deliver_by}, \"review\": {review}}}{}",
            if n + 1 == TERMS.len() { "" } else { "," }
        );
    }
    trace.push_str("],\n\"ms_fields\": [\"due\", \"deposited_at\", \"delivered_at\", \"deliverable\", \"on_time\", \"disputed_at\", \"released\", \"refunded\", \"paid\", \"split_by_timeout\", \"mediated\"],\n\"scenarios\": [\n");
    let n = scenarios.len();
    for (i, sc) in scenarios.iter().enumerate() {
        trace.push_str(&run(sc));
        trace.push_str(if i + 1 == n { "\n" } else { ",\n" });
    }
    trace.push_str("]}\n");

    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("../../conformance/agreement-trace.json");
    if std::env::var_os("UPDATE_TRACE").is_some() {
        std::fs::write(&path, &trace).unwrap();
    }
    let committed = std::fs::read_to_string(&path).unwrap_or_default();
    assert!(
        committed == trace,
        "conformance/agreement-trace.json is not what the contract does. If the change is deliberate, run UPDATE_TRACE=1 cargo test conformance, then `npm run check:rules` in demo/."
    );
}
