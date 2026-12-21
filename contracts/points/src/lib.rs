//! # points: an example of on-chain software that follows the payment
//!
//! The agreement contract answers one question, `access(module)`. A server
//! can ask it (the SDK and the HTTP 402 guard do). **So can another
//! contract**, in the same transaction, with no oracle and no trusted
//! server in between. This is that case, kept as small as it can be.
//!
//! The story: the vendor delivers one module of the client's system as a
//! Soroban contract, here a loyalty-points ledger. It is deployed pointing
//! at the agreement and at the module name its milestones pay for.
//!
//! - **Writes ask the agreement first.** `award` works while the module is
//!   `Active` or in `Grace`. When it is `ReadOnly`, `award` fails with
//!   `PaymentRequired` (#402) and nothing changes.
//! - **Reads never ask.** `balance` works in every state: nothing is
//!   deleted and nothing is hidden, as in the rest of paid-to-run.
//! - **Paid in full cuts the cord.** The first write that hears `Perpetual`
//!   records it, and from then on this contract never calls the agreement
//!   again. The module keeps working even if the agreement is archived or
//!   the vendor disappears: the lien is gone, and the chain shows it.
//! - **Nobody holds a switch.** There is no admin and no upgrade function.
//!   The vendor can't turn the module off; only the agreement's own rules,
//!   which the client accepted, can restrict it.
//!
//! This contract is not part of the agreement and the agreement doesn't
//! know it exists. Integrating takes the ~25 lines of `mod agreement`
//! below, which restate the one function and the two types being used.
#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, Address, Env, Symbol,
};

#[cfg(test)]
mod test;

/// The part of the agreement's interface this contract uses, restated so
/// the example depends on nothing but the SDK. The tests run against the
/// real agreement contract, so a mismatch here fails them.
pub mod agreement {
    use soroban_sdk::{contractclient, contracttype, Env, Symbol};

    #[contracttype]
    #[derive(Clone, Copy, Debug, Eq, PartialEq)]
    pub enum Access {
        Active,
        Grace,
        ReadOnly,
        Perpetual,
    }

    #[contracttype]
    #[derive(Clone, Debug, Eq, PartialEq)]
    pub struct AccessInfo {
        pub state: Access,
        /// When the state is expected to change next (unix seconds), 0 if never.
        pub until: u64,
    }

    #[contractclient(name = "AgreementClient")]
    pub trait Agreement {
        /// What the software may do with `module` right now.
        fn access(env: Env, module: Symbol) -> AccessInfo;
    }
}
use agreement::{Access, AgreementClient};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// The agreement gave no answer for this module: the address isn't an
    /// agreement, or the agreement has no such module. Never a free pass.
    NoAnswer = 1,
    /// Points are whole and positive.
    InvalidAmount = 2,
    /// The module is read-only under the agreement: a milestone is unpaid
    /// past its grace period. Reading still works; paying restores writing.
    PaymentRequired = 402,
}

#[contracttype]
enum Key {
    /// The agreement this module follows.
    Agreement,
    /// The module name its milestones pay for.
    Module,
    /// Who may award points: the client's business.
    Operator,
    /// Set once the agreement answered `Perpetual`. After that it is never asked again.
    PaidForGood,
    /// A customer's points.
    Points(Address),
}

/// The module was paid in full; this contract stopped asking the agreement.
#[contractevent(topics = ["paid_for_good"])]
pub struct PaidForGood {
    pub agreement: Address,
    pub module: Symbol,
}

/// Points were given to a customer.
#[contractevent(topics = ["awarded"])]
pub struct Awarded {
    #[topic]
    pub customer: Address,
    pub points: i128,
    pub balance: i128,
}

// About 30 days, topped up to about 180 (the network maximum), like the agreement.
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;

#[contract]
pub struct Points;

#[contractimpl]
impl Points {
    /// Deployed by whoever delivers the module. `agreement` and `module`
    /// can't be changed afterwards, and the agreement must already answer
    /// for `module`: a wrong address or name fails the deployment instead
    /// of producing a module nobody can write to.
    pub fn __constructor(
        env: Env,
        agreement: Address,
        module: Symbol,
        operator: Address,
    ) -> Result<(), Error> {
        let s = env.storage().instance();
        s.set(&Key::Agreement, &agreement);
        s.set(&Key::Module, &module);
        s.set(&Key::Operator, &operator);
        Self::ask(&env).map(|_| ())
    }

    /// Gives `customer` points. A write: the agreement is asked first.
    pub fn award(env: Env, customer: Address, points: i128) -> Result<i128, Error> {
        let operator: Address = env.storage().instance().get(&Key::Operator).unwrap();
        operator.require_auth();
        if points <= 0 {
            return Err(Error::InvalidAmount);
        }
        Self::require_writable(&env)?;

        let key = Key::Points(customer.clone());
        let balance = Self::balance(env.clone(), customer.clone())
            .checked_add(points)
            .ok_or(Error::InvalidAmount)?;
        env.storage().persistent().set(&key, &balance);
        env.storage()
            .persistent()
            .extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage()
            .instance()
            .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        Awarded {
            customer,
            points,
            balance,
        }
        .publish(&env);
        Ok(balance)
    }

    /// A customer's points. A read: works in every state and never asks the agreement.
    pub fn balance(env: Env, customer: Address) -> i128 {
        env.storage()
            .persistent()
            .get(&Key::Points(customer))
            .unwrap_or(0)
    }

    /// Would a write go through right now? No signature needed, so anyone
    /// can check it with a simulated call.
    pub fn can_write(env: Env) -> bool {
        Self::paid_for_good(env.clone())
            || matches!(Self::ask(&env), Ok(a) if a != Access::ReadOnly)
    }

    /// True once the module was seen paid in full. From then on the
    /// agreement is never called again.
    pub fn paid_for_good(env: Env) -> bool {
        env.storage().instance().has(&Key::PaidForGood)
    }

    /// The agreement and the module name this contract follows.
    pub fn follows(env: Env) -> (Address, Symbol) {
        let s = env.storage().instance();
        (
            s.get(&Key::Agreement).unwrap(),
            s.get(&Key::Module).unwrap(),
        )
    }

    /// One cross-contract call: what does the agreement say about our module?
    fn ask(env: &Env) -> Result<Access, Error> {
        let (agreement, module) = Self::follows(env.clone());
        match AgreementClient::new(env, &agreement).try_access(&module) {
            Ok(Ok(info)) => Ok(info.state),
            _ => Err(Error::NoAnswer),
        }
    }

    /// The gate every write goes through.
    fn require_writable(env: &Env) -> Result<(), Error> {
        if Self::paid_for_good(env.clone()) {
            return Ok(());
        }
        match Self::ask(env)? {
            Access::ReadOnly => Err(Error::PaymentRequired),
            Access::Active | Access::Grace => Ok(()),
            Access::Perpetual => {
                // The agreement can never restrict this module again, so stop asking.
                env.storage().instance().set(&Key::PaidForGood, &true);
                let (agreement, module) = Self::follows(env.clone());
                PaidForGood { agreement, module }.publish(env);
                Ok(())
            }
        }
    }
}
