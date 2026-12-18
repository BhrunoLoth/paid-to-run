#![no_std]
//! # paid-to-run: agreement contract
//!
//! One contract instance = one service agreement between a vendor and a client.
//! The agreement is split into milestones. Each milestone unlocks one software
//! module and has an amount, a due date and a grace period.
//!
//! The software that was delivered asks this contract, through the SDK, what
//! it may do with each module:
//!
//! | situation                                   | access      |
//! |---------------------------------------------|-------------|
//! | milestone paid                              | `Active`    |
//! | not paid, before the due date               | `Active`    |
//! | not paid, past due, inside the grace period | `Grace`     |
//! | not paid, grace period over                 | `ReadOnly`  |
//! | every milestone paid                        | `Perpetual` |
//!
//! `ReadOnly` never means "delete" or "lock out": the client always keeps
//! reading and exporting their own data.
//!
//! Lifecycle: the vendor deploys the agreement with the proposed terms
//! (constructor), the client signs them with `accept`, and only then can
//! milestones be paid. Until the client accepts, every module is `Active`:
//! an agreement the client never signed governs nothing.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// Terms of one milestone, as both parties sign them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneTerms {
    /// Software module this milestone pays for (e.g. `inventory`).
    pub module: Symbol,
    /// Amount in the agreement's token, in base units.
    pub amount: i128,
    /// Unix timestamp (seconds) when payment is due.
    pub due: u64,
    /// Seconds after `due` before the module falls to read-only.
    pub grace: u64,
}

/// A milestone and what has happened to it.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    pub terms: MilestoneTerms,
    /// Ledger timestamp of the payment, 0 if unpaid.
    pub paid_at: u64,
    /// Hash of what the vendor delivered (commit, build or archive), if any.
    pub deliverable: Option<BytesN<32>>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Parties {
    pub vendor: Address,
    pub client: Address,
    pub token: Address,
}

#[contracttype]
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub enum Access {
    Active,
    Grace,
    ReadOnly,
    Perpetual,
}

/// Answer to "what may the software do with this module?".
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AccessInfo {
    pub state: Access,
    /// When the state is expected to change next (unix seconds), 0 if never.
    pub until: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    InvalidTerms = 1,
    MilestoneNotFound = 2,
    AlreadyPaid = 3,
    ModuleNotFound = 4,
    NotAccepted = 5,
    AlreadyAccepted = 6,
}

/// Keep the agreement alive for months without anyone touching it.
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;
const MAX_MILESTONES: u32 = 32;

fn bump(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[contracttype]
enum Key {
    Parties,
    Milestones,
    Accepted,
}

#[contractevent(topics = ["accepted"])]
pub struct Accepted {
    pub client: Address,
}

#[contractevent(topics = ["delivered"])]
pub struct Delivered {
    #[topic]
    pub index: u32,
    pub hash: BytesN<32>,
}

#[contractevent(topics = ["paid"])]
pub struct Paid {
    #[topic]
    pub index: u32,
    pub amount: i128,
}

#[contractevent(topics = ["settled"])]
pub struct Settled {
    pub total: i128,
}

#[contract]
pub struct Agreement;

#[contractimpl]
impl Agreement {
    /// The vendor creates the agreement with the proposed terms.
    pub fn __constructor(
        env: Env,
        vendor: Address,
        client: Address,
        token: Address,
        terms: Vec<MilestoneTerms>,
    ) -> Result<(), Error> {
        vendor.require_auth();
        if terms.is_empty() || terms.len() > MAX_MILESTONES || vendor == client {
            return Err(Error::InvalidTerms);
        }
        let mut total: i128 = 0;
        let mut milestones = Vec::new(&env);
        for t in terms.iter() {
            if t.amount <= 0 {
                return Err(Error::InvalidTerms);
            }
            total = total.checked_add(t.amount).ok_or(Error::InvalidTerms)?;
            milestones.push_back(Milestone {
                terms: t,
                paid_at: 0,
                deliverable: None,
            });
        }
        env.storage().instance().set(
            &Key::Parties,
            &Parties {
                vendor,
                client,
                token,
            },
        );
        env.storage().instance().set(&Key::Milestones, &milestones);
        bump(&env);
        Ok(())
    }

    /// Anyone may keep the agreement from being archived.
    pub fn bump(env: Env) {
        bump(&env);
    }

    /// The client signs the proposed terms. Payments are possible only after this.
    pub fn accept(env: Env) -> Result<(), Error> {
        if Self::accepted(env.clone()) {
            return Err(Error::AlreadyAccepted);
        }
        let parties = Self::parties(env.clone());
        parties.client.require_auth();
        env.storage().instance().set(&Key::Accepted, &true);
        bump(&env);
        Accepted {
            client: parties.client,
        }
        .publish(&env);
        Ok(())
    }

    /// Whether the client has signed the terms.
    pub fn accepted(env: Env) -> bool {
        env.storage().instance().get(&Key::Accepted).unwrap_or(false)
    }

    /// Vendor records the hash of what was delivered for a milestone.
    /// Can be called again to record a newer delivery.
    pub fn deliver(env: Env, index: u32, hash: BytesN<32>) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        parties.vendor.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        // Once paid, the record of what was delivered is final.
        if m.paid_at != 0 {
            return Err(Error::AlreadyPaid);
        }
        m.deliverable = Some(hash.clone());
        ms.set(index, m);
        env.storage().instance().set(&Key::Milestones, &ms);
        bump(&env);
        Delivered { index, hash }.publish(&env);
        Ok(())
    }

    /// Client pays a milestone. The token goes straight to the vendor.
    pub fn pay(env: Env, index: u32) -> Result<(), Error> {
        if !Self::accepted(env.clone()) {
            return Err(Error::NotAccepted);
        }
        let parties = Self::parties(env.clone());
        parties.client.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.paid_at != 0 {
            return Err(Error::AlreadyPaid);
        }
        token::Client::new(&env, &parties.token).transfer(
            &parties.client,
            &parties.vendor,
            &m.terms.amount,
        );
        // paid_at must be non-zero even on a ledger at time 0 (tests).
        m.paid_at = env.ledger().timestamp().max(1);
        let amount = m.terms.amount;
        ms.set(index, m);
        env.storage().instance().set(&Key::Milestones, &ms);
        bump(&env);
        Paid { index, amount }.publish(&env);

        if ms.iter().all(|m| m.paid_at != 0) {
            let total = ms.iter().map(|m| m.terms.amount).sum();
            Settled { total }.publish(&env);
        }
        Ok(())
    }

    /// What the software may do with `module` right now.
    pub fn access(env: Env, module: Symbol) -> Result<AccessInfo, Error> {
        let ms = Self::milestones(env.clone());
        if !ms.iter().any(|m| m.terms.module == module) {
            return Err(Error::ModuleNotFound);
        }
        if !Self::accepted(env.clone()) {
            return Ok(AccessInfo {
                state: Access::Active,
                until: 0,
            });
        }
        if ms.iter().all(|m| m.paid_at != 0) {
            return Ok(AccessInfo {
                state: Access::Perpetual,
                until: 0,
            });
        }
        let now = env.ledger().timestamp();
        // Worst state across the module's milestones wins.
        let mut best = AccessInfo {
            state: Access::Active,
            until: 0,
        };
        for m in ms.iter() {
            if m.terms.module != module {
                continue;
            }
            if m.paid_at != 0 {
                continue;
            }
            let grace_end = m.terms.due.saturating_add(m.terms.grace);
            let info = if now <= m.terms.due {
                AccessInfo {
                    state: Access::Active,
                    until: m.terms.due,
                }
            } else if now <= grace_end {
                AccessInfo {
                    state: Access::Grace,
                    until: grace_end,
                }
            } else {
                AccessInfo {
                    state: Access::ReadOnly,
                    until: 0,
                }
            };
            best = worse(best, info);
        }
        Ok(best)
    }

    pub fn parties(env: Env) -> Parties {
        env.storage().instance().get(&Key::Parties).unwrap()
    }

    pub fn milestones(env: Env) -> Vec<Milestone> {
        env.storage().instance().get(&Key::Milestones).unwrap()
    }
}

fn rank(a: Access) -> u8 {
    match a {
        Access::Perpetual => 0,
        Access::Active => 1,
        Access::Grace => 2,
        Access::ReadOnly => 3,
    }
}

/// Keeps the more restrictive state; on a tie, the earlier deadline.
fn worse(a: AccessInfo, b: AccessInfo) -> AccessInfo {
    match rank(a.state).cmp(&rank(b.state)) {
        core::cmp::Ordering::Less => b,
        core::cmp::Ordering::Greater => a,
        core::cmp::Ordering::Equal => {
            if a.until == 0 || (b.until != 0 && b.until < a.until) {
                b
            } else {
                a
            }
        }
    }
}
