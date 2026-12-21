#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Instance as _, Address as _, IssuerFlags, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, IntoVal, Symbol,
};

mod conformance;

const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    vendor: Address,
    client: Address,
    token: TokenClient<'a>,
    agreement: AgreementClient<'a>,
}

impl Setup<'_> {
    fn at(&self, t: u64) {
        self.env.ledger().set_timestamp(t);
    }
    fn state(&self, module: Symbol) -> Access {
        self.agreement.access(&module).state
    }
    fn hash(&self, b: u8) -> BytesN<32> {
        BytesN::from_array(&self.env, &[b; 32])
    }
    fn contract_balance(&self) -> i128 {
        self.token.balance(&self.agreement.address)
    }
}

fn inv() -> Symbol {
    symbol_short!("inventory")
}
fn rep() -> Symbol {
    symbol_short!("reports")
}

/// Clock starts at day 1. Two milestones:
/// 0 `inventory` 300, pay by day 10 (+5 grace), deliver by day 20, review 3 days.
/// 1 `reports`   400, pay by day 20 (+5 grace), deliver by day 30, review 3 days.
fn terms(env: &Env) -> Vec<MilestoneTerms> {
    vec![
        env,
        MilestoneTerms {
            module: inv(),
            amount: 300,
            due: 10 * DAY,
            grace: 5 * DAY,
            deliver_by: 20 * DAY,
            review: 3 * DAY,
        },
        MilestoneTerms {
            module: rep(),
            amount: 400,
            due: 20 * DAY,
            grace: 5 * DAY,
            deliver_by: 30 * DAY,
            review: 3 * DAY,
        },
    ]
}

fn setup_unaccepted<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);

    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &1_000);

    let t = terms(&env);
    let id = env.register(
        Agreement,
        (
            vendor.clone(),
            client.clone(),
            sac.address(),
            t,
            None::<Address>,
        ),
    );
    Setup {
        token: TokenClient::new(&env, &sac.address()),
        agreement: AgreementClient::new(&env, &id),
        env,
        vendor,
        client,
    }
}

fn setup<'a>() -> Setup<'a> {
    let s = setup_unaccepted();
    s.agreement.accept(&s.token.address, &700, &None);
    s
}

// ---------- access: the software follows the payment ----------

#[test]
fn unpaid_module_goes_active_grace_readonly() {
    let s = setup();
    let a = s.agreement.access(&inv());
    assert_eq!((a.state, a.until), (Access::Active, 10 * DAY));

    s.at(12 * DAY);
    let a = s.agreement.access(&inv());
    assert_eq!((a.state, a.until), (Access::Grace, 15 * DAY));

    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
}

#[test]
fn boundaries_are_inclusive() {
    let s = setup();
    s.at(10 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    s.at(10 * DAY + 1);
    assert_eq!(s.state(inv()), Access::Grace);
    s.at(15 * DAY);
    assert_eq!(s.state(inv()), Access::Grace);
    s.at(15 * DAY + 1);
    assert_eq!(s.state(inv()), Access::ReadOnly);
}

#[test]
fn depositing_late_restores_access() {
    let s = setup();
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
fn modules_are_independent() {
    let s = setup();
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    assert_eq!(s.state(rep()), Access::Active);
}

#[test]
fn unaccepted_agreement_governs_nothing() {
    let s = setup_unaccepted();
    s.at(12 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(
        s.agreement.try_deposit(&s.client, &0),
        Err(Ok(Error::NotAccepted))
    );
    s.agreement.accept(&s.token.address, &700, &None);
    assert_eq!(s.env.auths()[0].0, s.client);
    assert_eq!(s.state(inv()), Access::Grace);
    assert_eq!(
        s.agreement.try_accept(&s.token.address, &700, &None),
        Err(Ok(Error::AlreadyAccepted))
    );
}

#[test]
fn unknown_module_and_milestone() {
    let s = setup();
    assert_eq!(
        s.agreement.try_access(&symbol_short!("nope")),
        Err(Ok(Error::ModuleNotFound))
    );
    assert_eq!(
        s.agreement.try_deposit(&s.client, &9),
        Err(Ok(Error::MilestoneNotFound))
    );
}

// ---------- deposit: the client's money waits in the contract ----------

#[test]
fn deposit_is_held_by_the_contract_not_the_vendor() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.contract_balance(), 300);
    assert_eq!(s.token.balance(&s.vendor), 0);
    assert_eq!(s.token.balance(&s.client), 700);
}

#[test]
fn anyone_can_deposit_for_the_client() {
    let s = setup();
    let finance_team = Address::generate(&s.env);
    StellarAssetClient::new(&s.env, &s.token.address).mint(&finance_team, &300);
    s.agreement.deposit(&finance_team, &0);
    assert_eq!(s.env.auths()[0].0, finance_team);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(s.token.balance(&finance_team), 0);
}

#[test]
fn cannot_deposit_twice() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    assert_eq!(
        s.agreement.try_deposit(&s.client, &0),
        Err(Ok(Error::AlreadyPaid))
    );
}

// ---------- release: the vendor gets paid for what was delivered ----------

#[test]
fn client_approval_releases_to_vendor() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.approve(&0, &s.hash(1));
    assert_eq!(s.env.auths()[0].0, s.client);
    assert_eq!(s.token.balance(&s.vendor), 300);
    assert_eq!(s.contract_balance(), 0);
}

#[test]
fn silence_releases_after_the_review_window() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(5 * DAY);
    s.agreement.deliver(&0, &s.hash(1));
    s.at(8 * DAY - 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.at(8 * DAY);
    s.agreement.release(&0); // anyone may call it
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn nothing_is_released_without_delivery_or_deposit() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(1)),
        Err(Ok(Error::NotDelivered))
    );
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::NotDelivered)));

    s.agreement.deliver(&1, &s.hash(2));
    assert_eq!(
        s.agreement.try_approve(&1, &s.hash(2)),
        Err(Ok(Error::NotDeposited))
    );
}

#[test]
fn work_delivered_before_payment_is_reviewed_from_the_deposit() {
    // The real case: work delivered first, money later. The client still
    // gets the full review window once their money is in (audit A2).
    let s = setup();
    s.agreement.deliver(&0, &s.hash(1));
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.at(19 * DAY);
    s.agreement.release(&0);
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn redelivery_restarts_review_and_closed_milestones_are_final() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.at(3 * DAY);
    s.agreement.deliver(&0, &s.hash(2));
    s.at(4 * DAY + 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.at(6 * DAY);
    s.agreement.release(&0);
    assert_eq!(
        s.agreement.try_deliver(&0, &s.hash(3)),
        Err(Ok(Error::Closed))
    );
    assert_eq!(
        s.agreement.milestones().get(0).unwrap().deliverable,
        Some(s.hash(2))
    );
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(2)),
        Err(Ok(Error::Closed))
    );
}

// ---------- refund: the client is never stuck paying for nothing ----------

#[test]
fn refund_when_nothing_is_delivered_by_the_deadline() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(20 * DAY);
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::TooEarly)));
    s.at(20 * DAY + 1);
    s.agreement.refund(&0);
    assert_eq!(s.env.auths()[0].0, s.client);
    assert_eq!(s.token.balance(&s.client), 1_000);
    assert_eq!(s.contract_balance(), 0);
    // The vendor's failure never counts against the client.
    s.at(100 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(
        s.agreement.try_deposit(&s.client, &0),
        Err(Ok(Error::AlreadyPaid))
    );
}

#[test]
fn on_time_delivery_blocks_refund_late_delivery_can_be_refused() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deposit(&s.client, &1);
    s.agreement.deliver(&0, &s.hash(1)); // on time
    s.at(31 * DAY);
    s.agreement.deliver(&1, &s.hash(2)); // late: deadline was day 30
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::AlreadyDelivered)));
    // Inside the late delivery's review window the client may refuse it.
    s.at(33 * DAY);
    s.agreement.refund(&1);
    assert_eq!(s.token.balance(&s.client), 700);
}

#[test]
fn late_delivery_left_unanswered_is_released() {
    // Audit M1/p5: a late delivery doesn't freeze the deposit forever.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(21 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // one day late
    s.at(24 * DAY - 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.at(24 * DAY);
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::AlreadyDelivered)));
    s.agreement.release(&0);
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn refund_needs_a_deposit() {
    let s = setup();
    s.at(25 * DAY);
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::NotDeposited)));
}

// ---------- settlement ----------

#[test]
fn closing_every_milestone_makes_it_perpetual() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deposit(&s.client, &1);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.deliver(&1, &s.hash(2));
    s.agreement.approve(&0, &s.hash(1));
    // A module is yours as soon as all of its milestones are paid.
    assert_eq!(s.state(inv()), Access::Perpetual);
    assert_eq!(s.state(rep()), Access::Active);
    s.agreement.approve(&1, &s.hash(2));
    s.at(1_000 * DAY);
    for m in [inv(), rep()] {
        let a = s.agreement.access(&m);
        assert_eq!((a.state, a.until), (Access::Perpetual, 0));
    }
    assert_eq!(s.token.balance(&s.vendor), 700);
}

// ---------- extend: the vendor may only be more lenient ----------

#[test]
fn vendor_can_extend_but_never_shorten() {
    let s = setup();
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    s.agreement.extend(&0, &(20 * DAY));
    assert_eq!(s.env.auths()[0].0, s.vendor);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(
        s.agreement.try_extend(&0, &(19 * DAY)),
        Err(Ok(Error::InvalidTerms))
    );
}

// ---------- who signs what ----------

#[test]
fn only_vendor_delivers_and_only_client_approves_or_refunds() {
    let s = setup();
    s.agreement.deliver(&0, &s.hash(1));
    assert_eq!(s.env.auths()[0].0, s.vendor);
    s.agreement.deposit(&s.client, &0);
    s.agreement.approve(&0, &s.hash(1));
    assert_eq!(s.env.auths()[0].0, s.client);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_stranger_cannot_deliver() {
    let s = setup();
    s.env.set_auths(&[]);
    s.agreement.deliver(&0, &s.hash(9));
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_stranger_cannot_refund() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(25 * DAY);
    s.env.set_auths(&[]);
    s.agreement.refund(&0);
}

// ---------- storage and terms ----------

#[test]
fn state_changes_keep_the_agreement_alive() {
    let s = setup();
    let ttl = s.env.as_contract(&s.agreement.address, || {
        s.env.storage().instance().get_ttl()
    });
    assert!(ttl >= 30 * 17_280, "ttl {ttl}");
}

fn try_register(env: &Env, vendor: &Address, client: &Address, t: Vec<MilestoneTerms>) -> bool {
    try_register_with(env, vendor, client, t, None)
}

fn try_register_with(
    env: &Env,
    vendor: &Address,
    client: &Address,
    t: Vec<MilestoneTerms>,
    mediator: Option<Address>,
) -> bool {
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(env))
        .address();
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            Agreement,
            (vendor.clone(), client.clone(), token, t, mediator),
        )
    }))
    .is_ok()
}

#[test]
fn constructor_rejects_bad_terms() {
    let env = Env::default();
    env.mock_all_auths();
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let one = |amount: i128| MilestoneTerms {
        module: symbol_short!("x"),
        amount,
        due: 1,
        grace: 0,
        deliver_by: 1,
        review: 60,
    };
    assert!(try_register(&env, &vendor, &client, vec![&env, one(1)]));
    assert!(!try_register(&env, &vendor, &client, vec![&env, one(0)]));
    assert!(!try_register(&env, &vendor, &client, vec![&env, one(-5)]));
    assert!(!try_register(&env, &vendor, &client, Vec::new(&env)));
    assert!(!try_register(&env, &vendor, &vendor, vec![&env, one(1)]));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        vec![&env, one(i128::MAX), one(1)]
    ));
    let mut many = Vec::new(&env);
    for _ in 0..33 {
        many.push_back(one(1));
    }
    assert!(!try_register(&env, &vendor, &client, many));

    // Degenerate timing (audit B1, p6/p7).
    let with = |f: &dyn Fn(&mut MilestoneTerms)| {
        let mut t = one(1);
        f(&mut t);
        vec![&env, t]
    };
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.review = 0)
    ));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.review = 59)
    ));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.review = u64::MAX)
    ));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.review = 91 * DAY)
    ));
    assert!(try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.review = 90 * DAY)
    ));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.grace = 366 * DAY)
    ));
    assert!(!try_register(&env, &vendor, &client, with(&|t| t.due = 0)));
    assert!(!try_register(
        &env,
        &vendor,
        &client,
        with(&|t| t.deliver_by = 0)
    ));
}

// ---------- audit regressions (commit a0a3c3c review) ----------

#[test]
fn a_fix_sent_after_the_deadline_keeps_the_delivery_on_time() {
    // A1/p1: the on-time flag never goes back to false.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(5 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // on time (deliver_by = day 20)
    s.at(21 * DAY);
    s.agreement.deliver(&0, &s.hash(2)); // the fix the client asked for
    assert!(s.agreement.milestones().get(0).unwrap().on_time);
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::AlreadyDelivered)));
    s.at(24 * DAY);
    s.agreement.release(&0);
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn nothing_is_delivered_before_the_client_accepts() {
    // A2/p2b, second review #4: a delivery can't precede the agreement.
    let s = setup_unaccepted();
    assert_eq!(
        s.agreement.try_deliver(&0, &s.hash(7)),
        Err(Ok(Error::NotAccepted))
    );
    s.agreement.accept(&s.token.address, &700, &None);
    s.agreement.deliver(&0, &s.hash(7));
    s.at(10 * DAY);
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.agreement.dispute(&0); // and the client can still object
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
}

#[test]
fn approval_names_the_exact_delivery() {
    // M2/p3: a delivery swapped in front of the approval isn't approved.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1)); // the client reviews this one
    s.agreement.deliver(&0, &s.hash(2)); // swapped just before the approval
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(1)),
        Err(Ok(Error::WrongDeliverable))
    );
    assert_eq!(s.contract_balance(), 300);
    s.agreement.approve(&0, &s.hash(2));
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn refused_late_work_is_never_perpetual() {
    // p4: a refund leaves the module Active, never Perpetual.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deposit(&s.client, &1);
    s.at(21 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // one day late
    s.agreement.deliver(&1, &s.hash(2)); // on time
    s.at(24 * DAY - 1);
    s.agreement.refund(&0);
    s.at(24 * DAY);
    s.agreement.release(&1);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(s.state(rep()), Access::Perpetual);
    assert_eq!(s.token.balance(&s.client), 600);
}

// ---------- dispute and settle: the client can break the silence ----------

#[test]
fn a_dispute_stops_silence_and_ends_in_a_split_if_nobody_agrees() {
    // A3: a junk hash delivered on time no longer gets paid in full by
    // default. Second review #2: nor can either side hold the deposit
    // hostage forever.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(0));
    s.at(2 * DAY);
    s.agreement.dispute(&0);
    assert_eq!(s.env.auths()[0].0, s.client);
    assert_eq!(s.agreement.try_dispute(&0), Err(Ok(Error::Disputed)));
    s.at(32 * DAY - 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
    // On-time work can't be refunded: the way out is to agree, or wait.
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::AlreadyDelivered)));
    s.at(32 * DAY);
    s.agreement.release(&0); // anyone
    assert_eq!(s.token.balance(&s.vendor), 150);
    assert_eq!(s.token.balance(&s.client), 850);
    assert_eq!(s.contract_balance(), 0);
    // Half paid is not paid: the module stays read-only (export still
    // works). Only a split both sides sign lifts the restriction.
    assert_eq!(s.state(inv()), Access::ReadOnly);
}

#[test]
fn a_dispute_must_come_inside_the_review_window() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.agreement.try_dispute(&0), Err(Ok(Error::NotDelivered)));
    s.agreement.deliver(&0, &s.hash(1));
    s.at(4 * DAY);
    assert_eq!(s.agreement.try_dispute(&0), Err(Ok(Error::TooLate)));
    assert_eq!(s.agreement.try_dispute(&1), Err(Ok(Error::NotDeposited)));
}

#[test]
fn a_redelivery_does_not_erase_the_dispute() {
    // Second review #1: resending (even the same hash) can't wipe out the
    // client's objection. The client accepts a real fix by its hash.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
    s.at(3 * DAY);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.deliver(&0, &s.hash(2)); // the fix
    s.at(10 * DAY);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(1)),
        Err(Ok(Error::WrongDeliverable))
    );
    s.agreement.approve(&0, &s.hash(2));
    assert_eq!(s.token.balance(&s.vendor), 300);
    assert_eq!(s.state(inv()), Access::Perpetual);
}

#[test]
fn the_client_may_still_approve_after_disputing() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
    s.agreement.approve(&0, &s.hash(1));
    assert_eq!(s.token.balance(&s.vendor), 300);
}

#[test]
fn a_disputed_late_delivery_can_still_be_refunded() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.at(21 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // late
    s.agreement.dispute(&0);
    s.at(30 * DAY); // long after its review window
    s.agreement.refund(&0);
    assert_eq!(s.token.balance(&s.client), 1_000);
}

#[test]
fn both_sides_settle_a_dispute_by_splitting_the_deposit() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
    assert_eq!(
        s.agreement.try_settle(&0, &301),
        Err(Ok(Error::InvalidTerms))
    );
    assert_eq!(
        s.agreement.try_settle(&0, &-1),
        Err(Ok(Error::InvalidTerms))
    );
    s.agreement.settle(&0, &200);
    let signers: std::vec::Vec<Address> = s.env.auths().iter().map(|a| a.0.clone()).collect();
    assert!(signers.contains(&s.vendor) && signers.contains(&s.client));
    assert_eq!(s.token.balance(&s.vendor), 200);
    assert_eq!(s.token.balance(&s.client), 800);
    assert_eq!(s.contract_balance(), 0);
    let m = s.agreement.milestones().get(0).unwrap();
    assert!(m.released && m.paid == 200);
    assert_eq!(s.agreement.try_settle(&0, &0), Err(Ok(Error::Closed)));
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
fn a_full_refund_by_agreement_is_not_a_perpetual_license() {
    // Second review #3.
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.settle(&0, &0);
    assert_eq!(s.token.balance(&s.client), 1_000);
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn the_vendor_alone_cannot_settle() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
    let vendor = s.vendor.clone();
    let id = s.agreement.address.clone();
    s.env.mock_auths(&[soroban_sdk::testutils::MockAuth {
        address: &vendor,
        invoke: &soroban_sdk::testutils::MockAuthInvoke {
            contract: &id,
            fn_name: "settle",
            args: (0u32, 300i128).into_val(&s.env),
            sub_invokes: &[],
        },
    }]);
    s.agreement.settle(&0, &300);
}

#[test]
#[should_panic(expected = "Error(Auth, InvalidAction)")]
fn a_stranger_cannot_dispute() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.env.set_auths(&[]);
    s.agreement.dispute(&0);
}

// ---------- the client signs what they read; the token must be honest ----------

#[test]
fn accept_restates_token_and_total() {
    // M3: the client can't sign a different agreement by mistake.
    let s = setup_unaccepted();
    let other = Address::generate(&s.env);
    assert_eq!(
        s.agreement.try_accept(&other, &700, &None),
        Err(Ok(Error::TermsMismatch))
    );
    assert_eq!(
        s.agreement.try_accept(&s.token.address, &699, &None),
        Err(Ok(Error::TermsMismatch))
    );
    assert!(!s.agreement.accepted());
    s.agreement.accept(&s.token.address, &700, &None);
    assert!(s.agreement.accepted());
}

#[test]
fn extend_only_touches_open_unpaid_milestones() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    assert_eq!(
        s.agreement.try_extend(&0, &(30 * DAY)),
        Err(Ok(Error::AlreadyPaid))
    );
}

mod fee_token {
    use soroban_sdk::{contract, contractimpl, Address, Env, Map};

    /// A token that keeps 1% of every transfer (audit p8).
    #[contract]
    pub struct FeeToken;

    #[contractimpl]
    impl FeeToken {
        pub fn mint(env: Env, to: Address, amount: i128) {
            let mut b = Self::all(&env);
            b.set(to.clone(), b.get(to).unwrap_or(0) + amount);
            env.storage().instance().set(&0u32, &b);
        }
        pub fn balance(env: Env, id: Address) -> i128 {
            Self::all(&env).get(id).unwrap_or(0)
        }
        pub fn transfer(env: Env, from: Address, to: Address, amount: i128) {
            from.require_auth();
            let mut b = Self::all(&env);
            let fb = b.get(from.clone()).unwrap_or(0);
            assert!(fb >= amount, "insufficient");
            b.set(from, fb - amount);
            b.set(to.clone(), b.get(to).unwrap_or(0) + amount - amount / 100);
            env.storage().instance().set(&0u32, &b);
        }
        fn all(env: &Env) -> Map<Address, i128> {
            env.storage().instance().get(&0u32).unwrap_or(Map::new(env))
        }
    }
}

#[test]
fn only_stellar_asset_tokens_are_accepted() {
    // M3/p8: a custom token (here one that keeps a 1% fee) could pay out
    // less than the contract owes, or refuse one side. Only a Stellar Asset
    // Contract is accepted; deposit still checks the amount received.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let fee = env.register(fee_token::FeeToken, ());
    let t = terms(&env);
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            Agreement,
            (
                vendor.clone(),
                client.clone(),
                fee.clone(),
                t.clone(),
                None::<Address>,
            ),
        )
    }));
    assert!(res.is_err());
    let account = Address::generate(&env);
    let res = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            Agreement,
            (
                vendor.clone(),
                client.clone(),
                account.clone(),
                t.clone(),
                None::<Address>,
            ),
        )
    }));
    assert!(res.is_err());
}

// ---------- payouts: one side can't block the other's money ----------

struct Blocky<'a> {
    env: Env,
    vendor: Address,
    client: Address,
    tok: TokenClient<'a>,
    sac: StellarAssetClient<'a>,
    a: AgreementClient<'a>,
}

/// One milestone of an odd amount (301), paid in a Stellar asset whose
/// issuer can freeze an account.
fn blocky<'a>() -> Blocky<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    // A real Stellar asset whose issuer can freeze balances (like USDC's).
    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    let tok_id = asset.address();
    let tok = TokenClient::new(&env, &tok_id);
    let sac = StellarAssetClient::new(&env, &tok_id);
    sac.mint(&client, &1_000);
    let t = vec![
        &env,
        MilestoneTerms {
            module: inv(),
            amount: 301,
            due: 10 * DAY,
            grace: 5 * DAY,
            deliver_by: 20 * DAY,
            review: 3 * DAY,
        },
    ];
    let id = env.register(
        Agreement,
        (
            vendor.clone(),
            client.clone(),
            tok_id.clone(),
            t,
            None::<Address>,
        ),
    );
    let a = AgreementClient::new(&env, &id);
    a.accept(&tok_id, &301, &None);
    Blocky {
        env,
        vendor,
        client,
        tok,
        sac,
        a,
    }
}

#[test]
fn a_blocked_vendor_cannot_trap_the_clients_half() {
    let b = blocky();
    b.a.deposit(&b.client, &0);
    b.a.deliver(&0, &BytesN::from_array(&b.env, &[1; 32]));
    b.a.dispute(&0);
    b.sac.set_authorized(&b.vendor, &false); // the vendor's balance is frozen
    b.env.ledger().set_timestamp(31 * DAY);
    b.a.release(&0); // still closes: the split goes through
    assert_eq!(b.tok.balance(&b.client), 1_000 - 301 + 151); // odd unit to the client
    assert_eq!(b.a.owed(&b.vendor), 150);
    assert_eq!(b.tok.balance(&b.a.address), 150);
    // While still blocked, withdrawing fails and keeps the claim.
    assert!(b.a.try_withdraw(&b.vendor).is_err());
    assert_eq!(b.a.owed(&b.vendor), 150);
    b.sac.set_authorized(&b.vendor, &true);
    b.a.withdraw(&b.vendor);
    assert_eq!(b.tok.balance(&b.vendor), 150);
    assert_eq!(b.tok.balance(&b.a.address), 0);
}

#[test]
fn an_owed_payout_can_be_withdrawn_later() {
    let b = blocky();
    b.a.deposit(&b.client, &0);
    b.env.ledger().set_timestamp(21 * DAY);
    b.sac.set_authorized(&b.client, &false);
    b.a.refund(&0); // the client's own account refuses it for now
    assert!(b.a.milestones().get(0).unwrap().refunded);
    assert_eq!(b.a.owed(&b.client), 301);
    b.sac.set_authorized(&b.client, &true);
    assert_eq!(b.a.withdraw(&b.client), 301);
    assert_eq!(b.tok.balance(&b.client), 1_000);
    assert_eq!(b.a.owed(&b.client), 0);
    assert_eq!(b.a.try_withdraw(&b.client), Err(Ok(Error::NothingOwed)));
}

#[test]
fn the_contract_always_holds_exactly_what_it_owes() {
    // Balance invariant: open deposits + owed payouts = contract balance.
    let s = setup();
    let check = |s: &Setup| {
        let open: i128 = s
            .agreement
            .milestones()
            .iter()
            .filter(|m| m.deposited_at != 0 && !m.released && !m.refunded)
            .map(|m| m.terms.amount)
            .sum();
        let owed = s.agreement.owed(&s.vendor) + s.agreement.owed(&s.client);
        assert_eq!(s.contract_balance(), open + owed);
    };
    check(&s);
    s.agreement.deposit(&s.client, &0);
    check(&s);
    s.agreement.deposit(&s.client, &1);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.deliver(&1, &s.hash(2));
    s.agreement.dispute(&1);
    check(&s);
    s.agreement.approve(&0, &s.hash(1));
    check(&s);
    s.agreement.settle(&1, &123);
    check(&s);
    assert_eq!(
        s.token.balance(&s.vendor) + s.token.balance(&s.client),
        1_000
    );
}

#[test]
fn a_vendor_who_never_delivers_cannot_restrict_the_module() {
    // Debate 2, high: depositing late and refunding at once used to be the
    // only way out. Now a missed delivery deadline lifts the restriction by
    // itself, so the trick gains nothing.
    let s = setup();
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly); // deadline (day 20) not passed
    s.at(20 * DAY + 1);
    assert_eq!(s.state(inv()), Access::Active);
    s.agreement.deposit(&s.client, &0);
    s.agreement.refund(&0);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(s.token.balance(&s.client), 1_000);
}

#[test]
fn a_recorded_delivery_keeps_the_module_restricted_until_paid() {
    let s = setup();
    s.agreement.deliver(&0, &s.hash(1));
    s.at(100 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::NotDeposited)));
}

fn stranger_cannot(f: impl FnOnce(&Setup)) {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.env.set_auths(&[]);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| f(&s)));
    assert!(r.is_err());
}

#[test]
fn only_the_right_party_signs_each_step() {
    stranger_cannot(|s| {
        s.agreement.approve(&0, &s.hash(1));
    });
    stranger_cannot(|s| {
        s.agreement.extend(&1, &(25 * DAY));
    });
    stranger_cannot(|s| {
        s.agreement.deposit(&s.client, &1);
    });
    stranger_cannot(|s| {
        s.agreement.settle(&0, &100);
    });
    let s = setup_unaccepted();
    s.env.set_auths(&[]);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        s.agreement.accept(&s.token.address, &700, &None);
    }));
    assert!(r.is_err());
}

// ---------- review 4 (round-2 debate, commit 45f5ef4) ----------

#[test]
fn late_work_never_restricts_the_client() {
    // R4-A1: a hash delivered after the deadline doesn't bring the
    // restriction back, so there's nothing to escape with deposit + refund.
    let s = setup();
    s.at(25 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    s.agreement.deliver(&0, &s.hash(9));
    assert!(!s.agreement.milestones().get(0).unwrap().on_time);
    assert_eq!(s.state(inv()), Access::Active);
    s.at(400 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
fn paying_late_does_not_reopen_the_review() {
    // R4-A2: a late payer can't buy a fresh dispute window and a 50% discount.
    let s = setup();
    s.at(5 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // on time
    s.at(200 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.agreement.try_dispute(&0), Err(Ok(Error::TooLate)));
    s.agreement.release(&0); // review ran long ago
    assert_eq!(s.token.balance(&s.vendor), 300);
    assert_eq!(s.state(inv()), Access::Perpetual);
}

#[test]
fn paying_inside_grace_keeps_the_full_review() {
    let s = setup();
    s.at(5 * DAY);
    s.agreement.deliver(&0, &s.hash(1));
    s.at(14 * DAY); // inside grace (due 10, grace to 15)
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::TooEarly)));
    s.agreement.dispute(&0);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
}

#[test]
fn a_split_both_sign_lifts_the_restriction_a_forced_one_does_not() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deposit(&s.client, &1);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.deliver(&1, &s.hash(2));
    s.agreement.dispute(&0);
    s.agreement.dispute(&1);
    s.agreement.settle(&0, &150);
    s.at(31 * DAY);
    s.agreement.release(&1); // forced half-and-half
    let m = s.agreement.milestones().get(1).unwrap();
    assert!(m.split_by_timeout && m.paid == 200);
    s.at(32 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(s.state(rep()), Access::ReadOnly);
}

#[test]
fn money_clawed_back_is_never_recorded_as_owed() {
    // R4-A3: after an issuer clawback the payout fails instead of closing
    // the milestone with a claim that nothing backs.
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
    asset.issuer().set_flag(IssuerFlags::RevocableFlag);
    asset.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    let tok_id = asset.address();
    let sac = StellarAssetClient::new(&env, &tok_id);
    sac.mint(&client, &1_000);
    let t = vec![
        &env,
        MilestoneTerms {
            module: inv(),
            amount: 300,
            due: 10 * DAY,
            grace: 5 * DAY,
            deliver_by: 20 * DAY,
            review: 3 * DAY,
        },
    ];
    let id = env.register(
        Agreement,
        (
            vendor.clone(),
            client.clone(),
            tok_id.clone(),
            t,
            None::<Address>,
        ),
    );
    let a = AgreementClient::new(&env, &id);
    a.accept(&tok_id, &300, &None);
    a.deposit(&client, &0);
    let h = BytesN::from_array(&env, &[1; 32]);
    a.deliver(&0, &h);
    sac.clawback(&id, &300);
    assert_eq!(a.try_approve(&0, &h), Err(Ok(Error::Underfunded)));
    assert!(!a.milestones().get(0).unwrap().released);
    assert_eq!(a.owed(&vendor), 0);
}

#[test]
fn expired_terms_cannot_be_accepted() {
    // R4-A4: accepting after a payment deadline and its grace would lock
    // the module at once; the vendor must propose new terms.
    let s = setup_unaccepted();
    s.at(16 * DAY);
    assert_eq!(
        s.agreement.try_accept(&s.token.address, &700, &None),
        Err(Ok(Error::TermsExpired))
    );
}

#[test]
fn the_contract_cannot_deposit_to_itself() {
    let b = blocky();
    b.a.deposit(&b.client, &0);
    b.env.ledger().set_timestamp(21 * DAY);
    b.sac.set_authorized(&b.client, &false);
    b.a.refund(&0);
    assert_eq!(b.tok.balance(&b.a.address), 301);
    assert!(b.a.try_deposit(&b.a.address, &0).is_err());
}

#[test]
fn a_closed_milestone_never_pays_twice() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
    s.agreement.settle(&0, &100);
    assert_eq!(s.agreement.try_settle(&0, &300), Err(Ok(Error::Closed)));
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(1)),
        Err(Ok(Error::Closed))
    );
    s.at(60 * DAY);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Closed)));
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::Closed)));
    assert_eq!(s.token.balance(&s.vendor), 100);
    assert_eq!(s.contract_balance(), 0);
}

// ---------- optional mediator (client interview, 19/12) ----------

fn setup_mediated_unaccepted<'a>() -> (Setup<'a>, Address) {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let mediator = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &1_000);
    let id = env.register(
        Agreement,
        (
            vendor.clone(),
            client.clone(),
            sac.address(),
            terms(&env),
            Some(mediator.clone()),
        ),
    );
    let s = Setup {
        token: TokenClient::new(&env, &sac.address()),
        agreement: AgreementClient::new(&env, &id),
        env,
        vendor,
        client,
    };
    (s, mediator)
}

fn setup_mediated<'a>() -> (Setup<'a>, Address) {
    let (s, m) = setup_mediated_unaccepted();
    s.agreement.accept(&s.token.address, &700, &Some(m.clone()));
    (s, m)
}

fn disputed(s: &Setup) {
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.agreement.dispute(&0);
}

#[test]
fn the_mediator_must_be_neutral() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let third = Address::generate(&env);
    let t = || terms(&env);
    assert!(try_register_with(&env, &vendor, &client, t(), Some(third)));
    assert!(!try_register_with(
        &env,
        &vendor,
        &client,
        t(),
        Some(vendor.clone())
    ));
    assert!(!try_register_with(
        &env,
        &vendor,
        &client,
        t(),
        Some(client.clone())
    ));
}

#[test]
fn the_client_restates_the_mediator() {
    let (s, m) = setup_mediated_unaccepted();
    assert_eq!(s.agreement.mediator(), Some(m.clone()));
    let other = Address::generate(&s.env);
    for wrong in [None, Some(other)] {
        assert_eq!(
            s.agreement.try_accept(&s.token.address, &700, &wrong),
            Err(Ok(Error::TermsMismatch))
        );
    }
    s.agreement.accept(&s.token.address, &700, &Some(m));
    // And an agreement without a mediator can't be accepted as if it had one.
    let plain = setup_unaccepted();
    assert_eq!(plain.agreement.mediator(), None);
    assert_eq!(
        plain.agreement.try_accept(
            &plain.token.address,
            &700,
            &Some(Address::generate(&plain.env))
        ),
        Err(Ok(Error::TermsMismatch))
    );
}

#[test]
fn the_mediator_rules_any_split_and_the_restriction_lifts() {
    let (s, m) = setup_mediated();
    disputed(&s);
    let (vendor_before, client_before) = (s.token.balance(&s.vendor), s.token.balance(&s.client));
    s.agreement.mediate(&0, &210);
    assert_eq!(s.env.auths()[0].0, m);
    assert_eq!(s.token.balance(&s.vendor), vendor_before + 210);
    assert_eq!(s.token.balance(&s.client), client_before + 90);
    assert_eq!(s.contract_balance(), 0);
    let ms = s.agreement.milestones().get(0).unwrap();
    assert!(ms.mediated && !ms.split_by_timeout);
    assert_eq!(ms.paid, 210);
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
fn a_ruling_in_full_for_the_vendor_is_perpetual_and_zero_is_not() {
    let (s, _) = setup_mediated();
    disputed(&s);
    s.agreement.mediate(&0, &300);
    assert_eq!(s.state(inv()), Access::Perpetual);

    let (s, _) = setup_mediated();
    disputed(&s);
    let client_before = s.token.balance(&s.client);
    s.agreement.mediate(&0, &0);
    assert_eq!(s.token.balance(&s.client), client_before + 300);
    assert_eq!(s.state(inv()), Access::Active);
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
}

#[test]
fn the_mediator_only_rules_on_open_disputes() {
    let (s, _) = setup_mediated();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    assert_eq!(
        s.agreement.try_mediate(&0, &100),
        Err(Ok(Error::NotDisputed))
    );
    assert_eq!(
        s.agreement.try_mediate(&7, &100),
        Err(Ok(Error::MilestoneNotFound))
    );
    s.agreement.dispute(&0);
    assert_eq!(
        s.agreement.try_mediate(&0, &301),
        Err(Ok(Error::InvalidTerms))
    );
    assert_eq!(
        s.agreement.try_mediate(&0, &-1),
        Err(Ok(Error::InvalidTerms))
    );
    // Both sides can still agree on their own.
    s.agreement.settle(&0, &150);
    assert_eq!(s.agreement.try_mediate(&0, &100), Err(Ok(Error::Closed)));
    assert!(!s.agreement.milestones().get(0).unwrap().mediated);
}

#[test]
fn without_a_mediator_nobody_can_rule() {
    let s = setup();
    disputed(&s);
    assert_eq!(
        s.agreement.try_mediate(&0, &100),
        Err(Ok(Error::NoMediator))
    );
}

#[test]
fn only_the_mediator_signs_a_ruling() {
    let (s, _) = setup_mediated();
    disputed(&s);
    s.env.set_auths(&[]);
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        s.agreement.mediate(&0, &100);
    }));
    assert!(r.is_err());
}

#[test]
fn a_mediator_who_never_rules_cannot_freeze_the_deposit() {
    // The mediator gets 60 days; then the same half-and-half split applies
    // and the module stays read-only.
    let (s, _) = setup_mediated();
    disputed(&s);
    s.at(DAY + 31 * DAY);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
    s.at(DAY + 60 * DAY - 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
    s.at(DAY + 60 * DAY);
    s.agreement.release(&0);
    let ms = s.agreement.milestones().get(0).unwrap();
    assert!(ms.split_by_timeout && !ms.mediated);
    assert_eq!(ms.paid, 150);
    assert_eq!(s.state(inv()), Access::ReadOnly);
}

// =====================================================================
// Review 5 (AI-assisted, 21/12/2026): adversarial review of the mediator.
// `r3_ok_*`: attacks that don't work. `r3_finding_*`: findings accepted as
// designed (see AUDIT.md, Review 5); they assert the alternative property
// and are ignored so the suite records them without failing.
// =====================================================================

use soroban_sdk::testutils::storage::Persistent as _;

const LEDGERS_PER_DAY: u32 = 17_280;

/// Note 1: `bump` keeps the instance alive for 180 days, but the money in
/// escrow lives in the SAC's `Balance(agreement)` entry, which lives 30
/// days after its last touch (env-host 30.0.1, storage_types.rs). In a
/// 60-day mediated dispute with no movement, that entry is archived.
/// No funds are locked: since Protocol 23 archived persistent entries are
/// restored automatically when the transaction lists them (simulation
/// does), paying the restore fee. This test shows the test host restoring:
/// `release` goes through and the TTL is back at the minimum.
#[test]
fn r3_info_escrow_balance_outlives_bump_only_via_auto_restore() {
    let (s, _) = setup_mediated();
    disputed(&s);
    let other = Address::generate(&s.env);
    let admin = StellarAssetClient::new(&s.env, &s.token.address);
    let key = (Symbol::new(&s.env, "Balance"), s.agreement.address.clone());
    let escrow_ttl = |s: &Setup| {
        s.env.as_contract(&s.token.address, || {
            s.env.storage().persistent().get_ttl(&key)
        })
    };
    assert_eq!(escrow_ttl(&s), 30 * LEDGERS_PER_DAY);
    let start = s.env.ledger().sequence();
    for d in (5..=60u32).step_by(5) {
        s.env
            .ledger()
            .set_sequence_number(start + d * LEDGERS_PER_DAY);
        s.at(DAY + d as u64 * DAY);
        s.agreement.bump();
        admin.mint(&other, &1);
    }
    // 60 days of bump: the instance is live, the escrow entry is not.
    assert!(
        s.env.as_contract(&s.agreement.address, || s
            .env
            .storage()
            .instance()
            .get_ttl())
            > 100 * LEDGERS_PER_DAY
    );
    assert!(
        escrow_ttl(&s) < LEDGERS_PER_DAY,
        "escrow ttl {}",
        escrow_ttl(&s)
    );
    s.agreement.release(&0); // goes through only because the host restores it
    assert_eq!(s.token.balance(&s.vendor), 150);
}

/// Same timeline, but `bump` also reads its own balance in the SAC (the
/// proposed fix: `token.balance(&me)` extends the entry by 30 days).
#[test]
fn r3_ok_reading_the_own_balance_keeps_the_escrow_alive() {
    let (s, _) = setup_mediated();
    disputed(&s);
    let other = Address::generate(&s.env);
    let admin = StellarAssetClient::new(&s.env, &s.token.address);
    let start = s.env.ledger().sequence();
    for d in (5..=60u32).step_by(5) {
        s.env
            .ledger()
            .set_sequence_number(start + d * LEDGERS_PER_DAY);
        s.at(DAY + d as u64 * DAY);
        s.agreement.bump();
        s.token.balance(&s.agreement.address); // what a fixed bump would do
        admin.mint(&other, &1);
    }
    s.agreement.release(&0);
    assert_eq!(s.token.balance(&s.vendor), 150);
}

/// Finding 2 (by design): without the vendor's signature, a colluding
/// client and mediator return 100% (or leave 1 unit) and the module stays
/// `Active` forever, `until` 0: for `canWrite`, the same as `Perpetual`.
/// Without a mediator, the vendor's worst case is half + `ReadOnly`.
#[test]
#[ignore = "Review 5: accepted as designed, see AUDIT.md"]
fn r3_finding_a_ruling_the_vendor_never_signed_lifts_the_restriction() {
    let (s, _) = setup_mediated();
    disputed(&s); // on-time delivery, 300 deposited
    s.agreement.mediate(&0, &1); // 1 unit to the vendor, 299 back
    s.at(400 * DAY);
    let a = s.agreement.access(&inv());
    // Same rule as the forced split ("half paid is not paid"): a partial
    // payment the vendor never signed should keep the module restricted.
    assert_eq!(
        (a.state, a.until),
        (Access::ReadOnly, 0),
        "got {:?} until {}",
        a.state,
        a.until
    );
}

/// Finding 3: the constructor accepts as mediator an address that can
/// never sign (the token itself, or the agreement itself). Every dispute
/// then only ends in the half-and-half split, after 60 days instead of 30.
#[test]
#[ignore = "Review 5: accepted as designed, see AUDIT.md"]
fn r3_finding_a_mediator_that_can_never_sign_is_rejected() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(Address::generate(&env))
        .address();
    let as_token = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(
            Agreement,
            (
                vendor.clone(),
                client.clone(),
                token.clone(),
                terms(&env),
                Some(token.clone()),
            ),
        )
    }))
    .is_ok();
    // The vendor can predict the agreement's own address before deploying.
    let me = Address::generate(&env);
    let as_self = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register_at(
            &me,
            Agreement,
            (
                vendor.clone(),
                client.clone(),
                token.clone(),
                terms(&env),
                Some(me.clone()),
            ),
        )
    }))
    .is_ok();
    assert!(
        !as_token && !as_self,
        "accepted: token as mediator={as_token}, agreement as mediator={as_self}"
    );
}

/// Finding 4 (by design): after the forced half-and-half split the module
/// is `ReadOnly` forever and there is no on-chain way back, not even with
/// both signatures: the client cannot pay the other half.
#[test]
#[ignore = "Review 5: accepted as designed, see AUDIT.md"]
fn r3_finding_a_forced_split_has_no_way_back_even_if_both_agree() {
    let s = setup();
    disputed(&s);
    s.at(DAY + 30 * DAY);
    s.agreement.release(&0);
    s.at(16 * DAY + 40 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    // Both sides now want to fix it: every door is closed.
    let tried = [
        s.agreement.try_settle(&0, &300).is_ok(),
        s.agreement.try_deposit(&s.client, &0).is_ok(),
        s.agreement.try_extend(&0, &(400 * DAY)).is_ok(),
        s.agreement.try_approve(&0, &s.hash(1)).is_ok(),
    ];
    assert!(
        tried.iter().any(|ok| *ok) || s.state(inv()) != Access::ReadOnly,
        "no on-chain way out of ReadOnly: {tried:?}"
    );
}

/// Finding 5: a fix sent after the review window (with the payment
/// already releasable and nobody having called `release`) reopens the
/// dispute: money that was already the vendor's is held again for up to
/// 60 days and can go to the mediator.
#[test]
#[ignore = "Review 5: accepted as designed, see AUDIT.md"]
fn r3_finding_a_courtesy_fix_reopens_a_payment_already_due() {
    let (s, _) = setup_mediated();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    s.at(DAY + 3 * DAY + 1); // review over: release is possible
    s.agreement.deliver(&0, &s.hash(2)); // the vendor sends a small fix first
    let reopened = s.agreement.try_dispute(&0).is_ok();
    assert!(!reopened, "a payment already due was put back in dispute");
}

// ---------- attacks that don't work ----------

#[test]
fn r3_ok_the_mediator_cannot_touch_anything_the_client_did_not_dispute() {
    let (s, _) = setup_mediated();
    // not deposited, not delivered, deposited only, delivered + silent,
    // released, refunded: never a ruling.
    assert_eq!(s.agreement.try_mediate(&0, &0), Err(Ok(Error::NotDisputed)));
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.agreement.try_mediate(&0, &0), Err(Ok(Error::NotDisputed)));
    s.agreement.deliver(&0, &s.hash(1));
    assert_eq!(s.agreement.try_mediate(&0, &0), Err(Ok(Error::NotDisputed)));
    s.at(DAY + 3 * DAY + 1);
    assert_eq!(s.agreement.try_mediate(&0, &0), Err(Ok(Error::NotDisputed)));
    s.agreement.release(&0);
    assert_eq!(s.agreement.try_mediate(&0, &0), Err(Ok(Error::Closed)));
    // milestone 1: refunded (nothing delivered by day 30)
    s.agreement.deposit(&s.client, &1);
    s.at(31 * DAY);
    s.agreement.refund(&1);
    assert_eq!(s.agreement.try_mediate(&1, &400), Err(Ok(Error::Closed)));
    assert_eq!(s.token.balance(&s.vendor), 300);
    assert_eq!(s.token.balance(&s.client), 700);
}

#[test]
fn r3_ok_vendor_and_mediator_cannot_start_a_dispute() {
    let (s, m) = setup_mediated();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deliver(&0, &s.hash(1));
    // Only the vendor and the mediator sign: dispute needs the client.
    let id = s.agreement.address.clone();
    let r = s
        .agreement
        .mock_auths(&[
            soroban_sdk::testutils::MockAuth {
                address: &s.vendor,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &id,
                    fn_name: "dispute",
                    args: (0u32,).into_val(&s.env),
                    sub_invokes: &[],
                },
            },
            soroban_sdk::testutils::MockAuth {
                address: &m,
                invoke: &soroban_sdk::testutils::MockAuthInvoke {
                    contract: &id,
                    fn_name: "dispute",
                    args: (0u32,).into_val(&s.env),
                    sub_invokes: &[],
                },
            },
        ])
        .try_dispute(&0);
    assert!(r.is_err());
}

#[test]
fn r3_ok_the_mediator_deadline_cannot_be_stretched_or_cut() {
    let (s, _) = setup_mediated();
    disputed(&s); // disputed at day 1
                  // A redelivery, a second dispute or an approval attempt with the wrong
                  // hash don't move the 60-day clock.
    s.at(20 * DAY);
    s.agreement.deliver(&0, &s.hash(2));
    assert_eq!(s.agreement.try_dispute(&0), Err(Ok(Error::Disputed)));
    assert_eq!(
        s.agreement.try_approve(&0, &s.hash(1)),
        Err(Ok(Error::WrongDeliverable))
    );
    s.at(DAY + 60 * DAY - 1);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Disputed)));
    s.at(DAY + 60 * DAY);
    // The mediator may still rule until someone triggers the split (race).
    s.agreement.mediate(&0, &300);
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::Closed)));
    assert_eq!(s.state(inv()), Access::Perpetual);
}

#[test]
fn r3_ok_late_work_the_client_refunds_before_the_mediator_rules() {
    // Documented: disputing late work keeps the refund open, so a ruling
    // on late work only lands if the client doesn't refund first.
    let (s, _) = setup_mediated();
    s.agreement.deposit(&s.client, &0);
    s.at(21 * DAY);
    s.agreement.deliver(&0, &s.hash(1)); // late
    s.agreement.dispute(&0);
    s.at(50 * DAY);
    s.agreement.refund(&0);
    assert_eq!(s.agreement.try_mediate(&0, &300), Err(Ok(Error::Closed)));
    assert_eq!(s.token.balance(&s.client), 1_000);
    assert_eq!(s.state(inv()), Access::Active);
}

/// 32 milestones, all on one module, 32-character symbols, all delivered
/// and disputed: measures `access` and the size of the state.
#[test]
fn r3_ok_access_with_the_maximum_number_of_milestones() {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let mediator = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &i128::MAX);
    let module = Symbol::new(&env, "abcdefghijklmnopqrstuvwxyz012345");
    let mut t = Vec::new(&env);
    let big = i128::MAX / 32;
    for _ in 0..32 {
        t.push_back(MilestoneTerms {
            module: module.clone(),
            amount: big,
            due: u64::MAX,
            grace: 365 * DAY,
            deliver_by: u64::MAX,
            review: 90 * DAY,
        });
    }
    let id = env.register(
        Agreement,
        (
            vendor,
            client.clone(),
            sac.address(),
            t,
            Some(mediator.clone()),
        ),
    );
    let a = AgreementClient::new(&env, &id);
    a.accept(&sac.address(), &(big * 32), &Some(mediator));
    for i in 0..32u32 {
        a.deposit(&client, &i);
        a.deliver(&i, &BytesN::from_array(&env, &[i as u8; 32]));
        a.dispute(&i);
    }
    env.cost_estimate().budget().reset_default();
    assert_eq!(a.access(&module).state, Access::Active);
    let cpu = env.cost_estimate().budget().cpu_instruction_cost();
    let mem = env.cost_estimate().budget().memory_bytes_cost();
    env.cost_estimate().budget().reset_default();
    a.mediate(&31, &big);
    let cpu_w = env.cost_estimate().budget().cpu_instruction_cost();
    let size = {
        use soroban_sdk::xdr::ToXdr;
        a.milestones().to_xdr(&env).len()
    };
    std::println!(
        "R3 access(32): cpu={cpu} mem={mem}; mediate(32): cpu={cpu_w}; milestones xdr={size} bytes"
    );
    assert!(cpu < 10_000_000 && cpu_w < 20_000_000 && size < 32_000);
}

/// Property under pseudo-random sequences of every function, with a
/// mediator and frozen accounts: the contract always holds exactly what
/// it owes, nobody receives more than was deposited, no milestone pays
/// twice, the mediator only rules on a disputed milestone and `Perpetual`
/// only comes with payment in full.
#[test]
fn r3_ok_random_sequences_never_break_the_money_rules() {
    for seed in 1..=150u64 {
        let env = Env::new_with_config(soroban_sdk::testutils::EnvTestConfig {
            capture_snapshot_at_drop: false,
        });
        env.mock_all_auths();
        env.ledger().set_timestamp(DAY);
        let vendor = Address::generate(&env);
        let client = Address::generate(&env);
        let payer = Address::generate(&env);
        let mediator = Address::generate(&env);
        let asset = env.register_stellar_asset_contract_v2(Address::generate(&env));
        asset.issuer().set_flag(IssuerFlags::RevocableFlag);
        let tok = TokenClient::new(&env, &asset.address());
        let sac = StellarAssetClient::new(&env, &asset.address());
        sac.mint(&client, &10_000);
        sac.mint(&payer, &10_000);
        let mk = |module: Symbol, amount: i128, due: u64, by: u64| MilestoneTerms {
            module,
            amount,
            due: due * DAY,
            grace: 2 * DAY,
            deliver_by: by * DAY,
            review: DAY,
        };
        let t = vec![
            &env,
            mk(inv(), 301, 5, 8),
            mk(inv(), 1, 6, 9),
            mk(rep(), 777, 7, 12),
        ];
        let id = env.register(
            Agreement,
            (
                vendor.clone(),
                client.clone(),
                asset.address(),
                t,
                Some(mediator.clone()),
            ),
        );
        let a = AgreementClient::new(&env, &id);
        a.accept(&asset.address(), &1_079, &Some(mediator.clone()));
        let mut x = seed
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        let mut rnd = |n: u64| {
            x ^= x << 13;
            x ^= x >> 7;
            x ^= x << 17;
            x % n
        };
        let mut now = DAY;
        let total_supply = 20_000i128;
        for _ in 0..60 {
            let i = rnd(3) as u32;
            let before = a.milestones().get(i).unwrap();
            let h = BytesN::from_array(&env, &[rnd(3) as u8 + 1; 32]);
            let op = rnd(14);
            let ok = match op {
                0 => a.try_deposit(&client, &i).is_ok(),
                1 => a.try_deposit(&payer, &i).is_ok(),
                2 => a.try_deliver(&i, &h).is_ok(),
                3 => a.try_approve(&i, &h).is_ok(),
                4 => a.try_dispute(&i).is_ok(),
                5 => a.try_settle(&i, &(rnd(800) as i128)).is_ok(),
                6 => a.try_mediate(&i, &(rnd(800) as i128)).is_ok(),
                7 => a.try_release(&i).is_ok(),
                8 => a.try_refund(&i).is_ok(),
                9 => a.try_extend(&i, &(now + rnd(20) * DAY)).is_ok(),
                10 => a
                    .try_withdraw(if rnd(2) == 0 { &vendor } else { &client })
                    .is_ok(),
                11 => {
                    let who = if rnd(2) == 0 { &vendor } else { &client };
                    sac.set_authorized(who, &(rnd(2) == 0));
                    true
                }
                _ => {
                    now += rnd(15) * DAY + rnd(DAY);
                    env.ledger().set_timestamp(now);
                    true
                }
            };
            let ms = a.milestones();
            let after = ms.get(i).unwrap();
            if op == 6 && ok {
                assert!(
                    before.disputed_at != 0 && !before.released && !before.refunded,
                    "seed {seed}: ruling on undisputed"
                );
            }
            if before.released || before.refunded {
                assert_eq!(
                    before, after,
                    "seed {seed}: closed milestone changed (op {op})"
                );
            }
            let open: i128 = ms
                .iter()
                .filter(|m| m.deposited_at != 0 && !m.released && !m.refunded)
                .map(|m| m.terms.amount)
                .sum();
            let owed = a.owed(&vendor) + a.owed(&client);
            assert_eq!(
                tok.balance(&id),
                open + owed,
                "seed {seed}: balance (op {op})"
            );
            assert_eq!(
                tok.balance(&vendor)
                    + tok.balance(&client)
                    + tok.balance(&payer)
                    + tok.balance(&id),
                total_supply,
                "seed {seed}: supply"
            );
            let paid_in: i128 = ms
                .iter()
                .filter(|m| m.deposited_at != 0)
                .map(|m| m.terms.amount)
                .sum();
            assert!(
                tok.balance(&vendor) + a.owed(&vendor) <= paid_in,
                "seed {seed}: vendor got more than deposited"
            );
            for m in ms.iter() {
                assert!(m.paid >= 0 && m.paid <= m.terms.amount);
                assert!(!(m.released && m.refunded));
            }
            for module in [inv(), rep()] {
                if a.access(&module).state == Access::Perpetual {
                    assert!(
                        ms.iter()
                            .filter(|m| m.terms.module == module)
                            .all(|m| m.released && m.paid == m.terms.amount),
                        "seed {seed}: perpetual unpaid"
                    );
                }
            }
        }
    }
}
