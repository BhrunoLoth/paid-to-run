#![cfg(test)]
extern crate std;

use super::*;
use ::agreement::{Agreement, AgreementClient as RealAgreement, MilestoneTerms};
use soroban_sdk::{
    contract, contractimpl, symbol_short,
    testutils::{Address as _, Events as _, Ledger},
    token::StellarAssetClient,
    vec, Address, BytesN, Env, Symbol,
};

const DAY: u64 = 86_400;

fn loyalty() -> Symbol {
    symbol_short!("loyalty")
}

struct Setup<'a> {
    env: Env,
    client: Address,
    customer: Address,
    agreement: RealAgreement<'a>,
    points: PointsClient<'a>,
}

impl Setup<'_> {
    fn at(&self, day: u64) {
        self.env.ledger().set_timestamp(day * DAY);
    }
}

/// The real agreement, accepted, with one milestone: module `loyalty`, 300,
/// pay by day 10 (+5 days of grace), deliver by day 20, 3 days of review.
/// The points contract is deployed pointing at it; the client's business
/// awards the points.
fn setup<'a>() -> Setup<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(DAY);

    let vendor = Address::generate(&env);
    let client = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    StellarAssetClient::new(&env, &sac.address()).mint(&client, &1_000);
    let terms = vec![
        &env,
        MilestoneTerms {
            module: loyalty(),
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
            sac.address(),
            terms,
            None::<Address>,
        ),
    );
    let agreement = RealAgreement::new(&env, &id);
    agreement.accept(&sac.address(), &300, &None);

    let points = env.register(Points, (id.clone(), loyalty(), client.clone()));
    Setup {
        customer: Address::generate(&env),
        points: PointsClient::new(&env, &points),
        agreement,
        client,
        env,
    }
}

#[test]
fn writes_follow_the_payment_and_reads_never_stop() {
    let s = setup();

    // Before the due date: Active.
    assert!(s.points.can_write());
    assert_eq!(s.points.award(&s.customer, &10), 10);

    // Past due, inside the grace period: still works.
    s.at(12);
    assert!(s.points.can_write());
    assert_eq!(s.points.award(&s.customer, &5), 15);

    // Grace over, milestone unpaid: writes are refused with #402, nothing changes.
    s.at(16);
    assert!(!s.points.can_write());
    assert_eq!(
        s.points.try_award(&s.customer, &1),
        Err(Ok(Error::PaymentRequired))
    );
    assert_eq!(Error::PaymentRequired as u32, 402);
    // Reading still works and nothing was deleted.
    assert_eq!(s.points.balance(&s.customer), 15);

    // The client deposits: writing is back in the same ledger, with no one
    // re-enabling anything.
    s.agreement.deposit(&s.client, &0);
    assert!(s.points.can_write());
    assert_eq!(s.points.award(&s.customer, &1), 16);
    assert!(!s.points.paid_for_good());
}

#[test]
fn paid_in_full_is_recorded_once_and_announced() {
    let s = setup();
    s.agreement.deposit(&s.client, &0);
    let hash = BytesN::from_array(&s.env, &[7; 32]);
    s.agreement.deliver(&0, &hash);
    assert!(!s.points.paid_for_good());

    s.agreement.approve(&0, &hash); // vendor paid in full: Perpetual
    assert!(s.points.can_write());
    // A read never records anything: only a write that hears `Perpetual` does.
    assert!(!s.points.paid_for_good());

    assert_eq!(s.points.award(&s.customer, &10), 10);
    // That write published two events: paid_for_good, then awarded.
    let events = s.env.events().all();
    assert_eq!(
        events.filter_by_contract(&s.points.address).events().len(),
        2
    );
    assert!(s.points.paid_for_good());

    // The next write publishes only `awarded`: the cord is already cut.
    assert_eq!(s.points.award(&s.customer, &1), 11);
    let events = s.env.events().all();
    assert_eq!(
        events.filter_by_contract(&s.points.address).events().len(),
        1
    );

    // Years later it still writes.
    s.at(3650);
    assert_eq!(s.points.award(&s.customer, &1), 12);
}

/// Stands in for an agreement in the two tests a real one can't play:
/// answering differently after `Perpetual`, and not answering at all.
#[contract]
struct Scripted;

#[contractimpl]
impl Scripted {
    pub fn say(env: Env, state: agreement::Access) {
        env.storage().instance().set(&0u32, &state);
    }
    pub fn access(env: Env, _module: Symbol) -> agreement::AccessInfo {
        let state: agreement::Access = env.storage().instance().get(&0u32).unwrap();
        agreement::AccessInfo { state, until: 0 }
    }
}

#[test]
fn after_paid_for_good_the_agreement_is_never_asked_again() {
    let env = Env::default();
    env.mock_all_auths();
    let scripted = env.register(Scripted, ());
    let script = ScriptedClient::new(&env, &scripted);
    let customer = Address::generate(&env);

    script.say(&agreement::Access::Perpetual);
    let points = PointsClient::new(
        &env,
        &env.register(
            Points,
            (scripted.clone(), loyalty(), Address::generate(&env)),
        ),
    );
    assert_eq!(points.award(&customer, &1), 1);
    assert!(points.paid_for_good());

    // A real agreement can never leave Perpetual. Even if this one did, or
    // stopped answering, the module no longer depends on it.
    script.say(&agreement::Access::ReadOnly);
    assert!(points.can_write());
    assert_eq!(points.award(&customer, &1), 2);
    env.as_contract(&scripted, || env.storage().instance().remove(&0u32)); // access() now fails
    assert_eq!(points.award(&customer, &1), 3);
}

/// Does a deployment with these constructor arguments go through?
fn deploys(env: &Env, agreement: &Address, module: Symbol, operator: &Address) -> bool {
    std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
        env.register(Points, (agreement.clone(), module, operator.clone()))
    }))
    .is_ok()
}

#[test]
fn no_answer_is_never_a_free_pass() {
    let env = Env::default();
    env.mock_all_auths();
    let operator = Address::generate(&env);

    // Deploying against an address that isn't an agreement fails.
    let nobody = Address::generate(&env);
    assert!(!deploys(&env, &nobody, loyalty(), &operator));

    // So does a module name the agreement doesn't have.
    let s = setup();
    assert!(!deploys(
        &s.env,
        &s.agreement.address,
        symbol_short!("payroll"),
        &s.client
    ));
    assert!(deploys(&s.env, &s.agreement.address, loyalty(), &s.client));

    // An agreement that answered at deployment and later doesn't: writes fail, reads work.
    let scripted = env.register(Scripted, ());
    let script = ScriptedClient::new(&env, &scripted);
    script.say(&agreement::Access::Active);
    let points = PointsClient::new(
        &env,
        &env.register(Points, (scripted.clone(), loyalty(), operator)),
    );
    let customer = Address::generate(&env);
    assert_eq!(points.award(&customer, &4), 4);
    env.as_contract(&scripted, || env.storage().instance().remove(&0u32));
    assert!(!points.can_write());
    assert_eq!(points.try_award(&customer, &1), Err(Ok(Error::NoAnswer)));
    assert_eq!(points.balance(&customer), 4);
}

#[test]
fn only_the_operator_awards_and_points_are_positive() {
    let s = setup();
    assert_eq!(
        s.points.try_award(&s.customer, &0),
        Err(Ok(Error::InvalidAmount))
    );
    assert_eq!(
        s.points.try_award(&s.customer, &-5),
        Err(Ok(Error::InvalidAmount))
    );
    s.points.award(&s.customer, &i128::MAX);
    assert_eq!(
        s.points.try_award(&s.customer, &1),
        Err(Ok(Error::InvalidAmount))
    );

    // Without the operator's signature nothing is awarded.
    s.env.set_auths(&[]);
    assert!(s.points.try_award(&s.customer, &1).is_err());
    assert_eq!(s.points.follows(), (s.agreement.address.clone(), loyalty()));
}
