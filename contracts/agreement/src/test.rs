#![cfg(test)]
extern crate std;

use super::*;
use soroban_sdk::{
    symbol_short,
    testutils::{Address as _, Ledger},
    token::{StellarAssetClient, TokenClient},
    vec, Address, BytesN, Env,
};

const DAY: u64 = 86_400;

struct Setup<'a> {
    env: Env,
    vendor: Address,
    client: Address,
    token: TokenClient<'a>,
    agreement: AgreementClient<'a>,
}

/// Two milestones: `inventory` (300, due day 10, grace 5 days)
/// and `reports` (400, due day 20, grace 5 days).
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);

    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &1_000);

    let terms = vec![
        &env,
        MilestoneTerms {
            module: symbol_short!("inventory"),
            amount: 300,
            due: 10 * DAY,
            grace: 5 * DAY,
        },
        MilestoneTerms {
            module: symbol_short!("reports"),
            amount: 400,
            due: 20 * DAY,
            grace: 5 * DAY,
        },
    ];
    let id = env.register(
        Agreement,
        (vendor.clone(), client.clone(), sac.address(), terms),
    );
    let agreement = AgreementClient::new(&env, &id);
    agreement.accept();
    Setup {
        token: TokenClient::new(&env, &sac.address()),
        agreement,
        env,
        vendor,
        client,
    }
}

fn at(env: &Env, t: u64) {
    env.ledger().set_timestamp(t);
}

#[test]
fn unpaid_module_goes_active_grace_readonly() {
    let s = setup();
    let inv = symbol_short!("inventory");

    let a = s.agreement.access(&inv);
    assert_eq!(a.state, Access::Active);
    assert_eq!(a.until, 10 * DAY);

    at(&s.env, 12 * DAY);
    let a = s.agreement.access(&inv);
    assert_eq!(a.state, Access::Grace);
    assert_eq!(a.until, 15 * DAY);

    at(&s.env, 16 * DAY);
    assert_eq!(s.agreement.access(&inv).state, Access::ReadOnly);
}

#[test]
fn paying_late_restores_access() {
    let s = setup();
    let inv = symbol_short!("inventory");
    at(&s.env, 16 * DAY);
    assert_eq!(s.agreement.access(&inv).state, Access::ReadOnly);

    s.agreement.pay(&0);
    assert_eq!(s.agreement.access(&inv).state, Access::Active);
    assert_eq!(s.token.balance(&s.vendor), 300);
    assert_eq!(s.token.balance(&s.client), 700);
}

#[test]
fn modules_are_independent() {
    let s = setup();
    at(&s.env, 16 * DAY);
    assert_eq!(
        s.agreement.access(&symbol_short!("inventory")).state,
        Access::ReadOnly
    );
    assert_eq!(
        s.agreement.access(&symbol_short!("reports")).state,
        Access::Active
    );
}

#[test]
fn settling_everything_makes_it_perpetual() {
    let s = setup();
    s.agreement.pay(&0);
    s.agreement.pay(&1);
    at(&s.env, 1_000 * DAY);
    for m in [symbol_short!("inventory"), symbol_short!("reports")] {
        let a = s.agreement.access(&m);
        assert_eq!(a.state, Access::Perpetual);
        assert_eq!(a.until, 0);
    }
    assert_eq!(s.token.balance(&s.vendor), 700);
}

#[test]
fn cannot_pay_twice() {
    let s = setup();
    s.agreement.pay(&0);
    assert_eq!(s.agreement.try_pay(&0), Err(Ok(Error::AlreadyPaid)));
}

#[test]
fn unknown_milestone_and_module() {
    let s = setup();
    assert_eq!(s.agreement.try_pay(&9), Err(Ok(Error::MilestoneNotFound)));
    assert_eq!(
        s.agreement.try_access(&symbol_short!("nope")),
        Err(Ok(Error::ModuleNotFound))
    );
}

#[test]
fn vendor_records_deliverable_hash() {
    let s = setup();
    let h = BytesN::from_array(&s.env, &[7u8; 32]);
    s.agreement.deliver(&0, &h);
    assert_eq!(s.agreement.milestones().get(0).unwrap().deliverable, Some(h));
}

#[test]
fn only_client_pays_and_only_vendor_delivers() {
    let s = setup();
    s.agreement.pay(&0);
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.client);

    let h = BytesN::from_array(&s.env, &[1u8; 32]);
    s.agreement.deliver(&1, &h);
    let auths = s.env.auths();
    assert_eq!(auths[0].0, s.vendor);
}

#[test]
fn constructor_rejects_bad_terms() {
    let env = Env::default();
    env.mock_all_auths();
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let token = Address::generate(&env);
    let bad = vec![
        &env,
        MilestoneTerms {
            module: symbol_short!("x"),
            amount: 0,
            due: 1,
            grace: 0,
        },
    ];
    let r = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(Agreement, (vendor, client, token, bad))
    }));
    assert!(r.is_err());
}

#[test]
fn client_must_accept_before_paying() {
    let env = Env::default();
    env.mock_all_auths();
    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    let terms = vec![
        &env,
        MilestoneTerms {
            module: symbol_short!("inventory"),
            amount: 300,
            due: 10,
            grace: 5,
        },
    ];
    let id = env.register(Agreement, (vendor, client.clone(), sac.address(), terms));
    let a = AgreementClient::new(&env, &id);

    // Unsigned agreement governs nothing, even long past due.
    env.ledger().set_timestamp(1_000);
    assert_eq!(a.access(&symbol_short!("inventory")).state, Access::Active);
    assert_eq!(a.try_pay(&0), Err(Ok(Error::NotAccepted)));

    a.accept();
    assert_eq!(env.auths()[0].0, client);
    assert!(a.accepted());
    assert_eq!(a.access(&symbol_short!("inventory")).state, Access::ReadOnly);
    assert_eq!(a.try_accept(), Err(Ok(Error::AlreadyAccepted)));
}

#[test]
fn deliverable_is_final_after_payment() {
    let s = setup();
    s.agreement.deliver(&0, &BytesN::from_array(&s.env, &[1u8; 32]));
    s.agreement.pay(&0);
    assert_eq!(
        s.agreement.try_deliver(&0, &BytesN::from_array(&s.env, &[2u8; 32])),
        Err(Ok(Error::AlreadyPaid))
    );
}

#[test]
fn state_changes_extend_ttl() {
    use soroban_sdk::testutils::storage::Instance as _;
    let s = setup();
    let ttl = s.env.as_contract(&s.agreement.address, || s.env.storage().instance().get_ttl());
    assert!(ttl >= 30 * 17_280, "ttl {ttl}");
}
