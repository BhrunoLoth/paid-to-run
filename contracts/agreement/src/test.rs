#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{storage::Instance as _, Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env, Symbol,
};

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
        (vendor.clone(), client.clone(), sac.address(), t),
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
    s.agreement.accept();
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
    s.at(1_000 * DAY);
    assert_eq!(s.state(inv()), Access::Active);
    assert_eq!(
        s.agreement.try_deposit(&s.client, &0),
        Err(Ok(Error::NotAccepted))
    );
    s.agreement.accept();
    assert_eq!(s.env.auths()[0].0, s.client);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    assert_eq!(s.agreement.try_accept(), Err(Ok(Error::AlreadyAccepted)));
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
    s.agreement.approve(&0);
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
    assert_eq!(s.agreement.try_approve(&0), Err(Ok(Error::NotDelivered)));
    assert_eq!(s.agreement.try_release(&0), Err(Ok(Error::NotDelivered)));

    s.agreement.deliver(&1, &s.hash(2));
    assert_eq!(s.agreement.try_approve(&1), Err(Ok(Error::NotDeposited)));
}

#[test]
fn work_delivered_before_payment_is_paid_on_deposit_after_review() {
    // The real case: work delivered first, money later.
    let s = setup();
    s.agreement.deliver(&0, &s.hash(1));
    s.at(16 * DAY);
    assert_eq!(s.state(inv()), Access::ReadOnly);
    s.agreement.deposit(&s.client, &0);
    assert_eq!(s.state(inv()), Access::Active);
    s.agreement.release(&0); // review window long over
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
    assert_eq!(s.agreement.try_approve(&0), Err(Ok(Error::Closed)));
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
fn on_time_delivery_blocks_refund_late_delivery_does_not() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    s.agreement.deposit(&s.client, &1);
    s.agreement.deliver(&0, &s.hash(1)); // on time
    s.at(31 * DAY);
    s.agreement.deliver(&1, &s.hash(2)); // late: deadline was day 30
    assert_eq!(s.agreement.try_refund(&0), Err(Ok(Error::AlreadyDelivered)));
    // Silence can't turn a late delivery into payment...
    s.at(40 * DAY);
    assert_eq!(s.agreement.try_release(&1), Err(Ok(Error::NotDelivered)));
    // ...but the client may still refund it, or approve it.
    s.agreement.refund(&1);
    assert_eq!(s.token.balance(&s.client), 700);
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
    s.agreement.approve(&0);
    assert_eq!(s.state(inv()), Access::Active);
    s.agreement.approve(&1);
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
    s.agreement.approve(&0);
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
    let ttl = s
        .env
        .as_contract(&s.agreement.address, || s.env.storage().instance().get_ttl());
    assert!(ttl >= 30 * 17_280, "ttl {ttl}");
}

fn try_register(env: &Env, vendor: &Address, client: &Address, t: Vec<MilestoneTerms>) -> bool {
    let token = Address::generate(env);
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(Agreement, (vendor.clone(), client.clone(), token, t))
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
        review: 0,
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
}
