#![no_std]
//! # paid-to-run: agreement contract
//!
//! One contract instance = one service agreement between a vendor and a client,
//! split into milestones. Each milestone pays for one software module. Neither
//! side can hold the other hostage:
//!
//! - **The client is protected.** Payment is a deposit into this contract, not
//!   a transfer to the vendor. The vendor gets it when the client approves the
//!   delivery, or when the review window after the delivery ends in silence.
//!   If nothing is delivered by the delivery deadline, the client takes the
//!   deposit back. The terms can't change after the client accepts: this
//!   contract has no upgrade function and is not deployed from a shared
//!   executable (see stellar/discussions #2092).
//! - **The vendor is protected.** The software asks this contract, through the
//!   SDK, what it may do with each module:
//!
//! | milestone                                    | module access |
//! |----------------------------------------------|---------------|
//! | deposited, or refunded (vendor didn't deliver)| `Active`     |
//! | not deposited, before the due date           | `Active`      |
//! | not deposited, past due, inside grace period | `Grace`       |
//! | not deposited, grace period over             | `ReadOnly`    |
//! | every milestone closed (released or refunded)| `Perpetual`   |
//!
//! `ReadOnly` never means "delete" or "lock out": the client always keeps
//! reading and exporting their own data.
//!
//! Lifecycle: the vendor deploys the agreement with the proposed terms
//! (constructor), the client signs them with `accept`. Until then the
//! agreement governs nothing: every module is `Active` and no deposit is taken.

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, token, Address, BytesN,
    Env, Symbol, Vec,
};

#[cfg(test)]
mod test;

/// Terms of one milestone, as the vendor proposes and the client accepts them.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct MilestoneTerms {
    /// Software module this milestone pays for (e.g. `inventory`).
    pub module: Symbol,
    /// Amount in the agreement's token, in base units.
    pub amount: i128,
    /// Unix timestamp (seconds) by which the client must deposit.
    pub due: u64,
    /// Seconds after `due` before the module falls to read-only.
    pub grace: u64,
    /// Unix timestamp by which the vendor must deliver, or the client may
    /// take a deposit back.
    pub deliver_by: u64,
    /// Seconds the client has to review a delivery before the deposit is
    /// released to the vendor without an explicit approval.
    pub review: u64,
}

/// A milestone and what has happened to it. Timestamps are 0 until set.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    pub terms: MilestoneTerms,
    pub deposited_at: u64,
    pub delivered_at: u64,
    /// Hash of what the vendor delivered (commit, build or archive), if any.
    pub deliverable: Option<BytesN<32>>,
    pub released: bool,
    pub refunded: bool,
}

impl Milestone {
    fn closed(&self) -> bool {
        self.released || self.refunded
    }

    /// Delivered by the delivery deadline. Only an on-time delivery protects
    /// the vendor from a refund and lets silence release the deposit.
    fn delivered_on_time(&self) -> bool {
        self.delivered_at != 0 && self.delivered_at <= self.terms.deliver_by
    }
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
    /// The milestone is already deposited, released or refunded.
    AlreadyPaid = 3,
    ModuleNotFound = 4,
    NotAccepted = 5,
    AlreadyAccepted = 6,
    NotDeposited = 7,
    NotDelivered = 8,
    /// The review window is still open (release) or the delivery
    /// deadline hasn't passed (refund).
    TooEarly = 9,
    /// An on-time delivery exists, so the deposit can't be refunded.
    AlreadyDelivered = 10,
    Closed = 11,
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

#[contractevent(topics = ["proposed"])]
pub struct Proposed {
    pub vendor: Address,
    pub client: Address,
    pub token: Address,
    pub total: i128,
}

#[contractevent(topics = ["accepted"])]
pub struct Accepted {
    pub client: Address,
}

#[contractevent(topics = ["deposited"])]
pub struct Deposited {
    #[topic]
    pub index: u32,
    pub from: Address,
    pub amount: i128,
}

#[contractevent(topics = ["delivered"])]
pub struct Delivered {
    #[topic]
    pub index: u32,
    pub hash: BytesN<32>,
}

#[contractevent(topics = ["released"])]
pub struct Released {
    #[topic]
    pub index: u32,
    pub amount: i128,
    /// true if the client approved, false if the review window ran out.
    pub approved: bool,
}

#[contractevent(topics = ["refunded"])]
pub struct Refunded {
    #[topic]
    pub index: u32,
    pub amount: i128,
}

#[contractevent(topics = ["extended"])]
pub struct Extended {
    #[topic]
    pub index: u32,
    pub due: u64,
}

#[contractevent(topics = ["settled"])]
pub struct Settled {
    pub released: i128,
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
                deposited_at: 0,
                delivered_at: 0,
                deliverable: None,
                released: false,
                refunded: false,
            });
        }
        env.storage().instance().set(
            &Key::Parties,
            &Parties {
                vendor: vendor.clone(),
                client: client.clone(),
                token: token.clone(),
            },
        );
        env.storage().instance().set(&Key::Milestones, &milestones);
        bump(&env);
        Proposed {
            vendor,
            client,
            token,
            total,
        }
        .publish(&env);
        Ok(())
    }

    /// The client signs the proposed terms.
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

    /// Deposits a milestone's amount into this contract. Anyone may pay on the
    /// client's behalf (a finance team, a sponsor, a recovered account). The
    /// module counts as paid from now on.
    pub fn deposit(env: Env, from: Address, index: u32) -> Result<(), Error> {
        if !Self::accepted(env.clone()) {
            return Err(Error::NotAccepted);
        }
        from.require_auth();
        let parties = Self::parties(env.clone());
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.deposited_at != 0 || m.closed() {
            return Err(Error::AlreadyPaid);
        }
        let amount = m.terms.amount;
        token::Client::new(&env, &parties.token).transfer(
            &from,
            &env.current_contract_address(),
            &amount,
        );
        // Non-zero even on a ledger at time 0 (tests).
        m.deposited_at = env.ledger().timestamp().max(1);
        ms.set(index, m);
        Self::save(&env, &ms);
        Deposited {
            index,
            from,
            amount,
        }
        .publish(&env);
        Ok(())
    }

    /// The vendor records the hash of what was delivered. A newer delivery
    /// replaces the older one and restarts the review window, until the
    /// milestone is closed.
    pub fn deliver(env: Env, index: u32, hash: BytesN<32>) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        parties.vendor.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        m.deliverable = Some(hash.clone());
        m.delivered_at = env.ledger().timestamp().max(1);
        ms.set(index, m);
        Self::save(&env, &ms);
        Delivered { index, hash }.publish(&env);
        Ok(())
    }

    /// The client approves the delivery: the deposit goes to the vendor now.
    pub fn approve(env: Env, index: u32) -> Result<(), Error> {
        Self::parties(env.clone()).client.require_auth();
        Self::do_release(&env, index, true)
    }

    /// Anyone may release a deposit once the review window after an on-time
    /// delivery has passed without approval: silence is approval. A late
    /// delivery is released only by the client's `approve`.
    pub fn release(env: Env, index: u32) -> Result<(), Error> {
        let m = Self::milestones(env.clone())
            .get(index)
            .ok_or(Error::MilestoneNotFound)?;
        if !m.delivered_on_time() {
            return Err(Error::NotDelivered);
        }
        if env.ledger().timestamp() < m.delivered_at.saturating_add(m.terms.review) {
            return Err(Error::TooEarly);
        }
        Self::do_release(&env, index, false)
    }

    /// The client takes a deposit back when nothing was delivered by the
    /// delivery deadline (a late delivery doesn't block the refund). The
    /// milestone is closed and no longer counts against the module.
    pub fn refund(env: Env, index: u32) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        parties.client.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.deposited_at == 0 {
            return Err(Error::NotDeposited);
        }
        if m.delivered_on_time() {
            return Err(Error::AlreadyDelivered);
        }
        if env.ledger().timestamp() <= m.terms.deliver_by {
            return Err(Error::TooEarly);
        }
        let amount = m.terms.amount;
        token::Client::new(&env, &parties.token).transfer(
            &env.current_contract_address(),
            &parties.client,
            &amount,
        );
        m.refunded = true;
        ms.set(index, m);
        Self::save(&env, &ms);
        Refunded { index, amount }.publish(&env);
        Self::maybe_settled(&env, &ms);
        Ok(())
    }

    /// The vendor may give the client more time to pay. Only later, never
    /// earlier: the vendor can't tighten the terms.
    pub fn extend(env: Env, index: u32, new_due: u64) -> Result<(), Error> {
        Self::parties(env.clone()).vendor.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if new_due <= m.terms.due {
            return Err(Error::InvalidTerms);
        }
        m.terms.due = new_due;
        ms.set(index, m);
        Self::save(&env, &ms);
        Extended {
            index,
            due: new_due,
        }
        .publish(&env);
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
        if ms.iter().all(|m| m.closed()) {
            return Ok(AccessInfo {
                state: Access::Perpetual,
                until: 0,
            });
        }
        let now = env.ledger().timestamp();
        // The most restrictive state across the module's milestones wins.
        let mut out = AccessInfo {
            state: Access::Active,
            until: 0,
        };
        for m in ms.iter() {
            if m.terms.module != module || m.deposited_at != 0 || m.refunded {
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
            out = worse(out, info);
        }
        Ok(out)
    }

    /// Anyone may keep the agreement from being archived.
    pub fn bump(env: Env) {
        bump(&env);
    }

    pub fn parties(env: Env) -> Parties {
        env.storage().instance().get(&Key::Parties).unwrap()
    }

    pub fn milestones(env: Env) -> Vec<Milestone> {
        env.storage().instance().get(&Key::Milestones).unwrap()
    }

    fn save(env: &Env, ms: &Vec<Milestone>) {
        env.storage().instance().set(&Key::Milestones, ms);
        bump(env);
    }

    fn do_release(env: &Env, index: u32, approved: bool) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.deposited_at == 0 {
            return Err(Error::NotDeposited);
        }
        if m.delivered_at == 0 {
            return Err(Error::NotDelivered);
        }
        let amount = m.terms.amount;
        token::Client::new(env, &parties.token).transfer(
            &env.current_contract_address(),
            &parties.vendor,
            &amount,
        );
        m.released = true;
        ms.set(index, m);
        Self::save(env, &ms);
        Released {
            index,
            amount,
            approved,
        }
        .publish(env);
        Self::maybe_settled(env, &ms);
        Ok(())
    }

    fn maybe_settled(env: &Env, ms: &Vec<Milestone>) {
        if ms.iter().all(|m| m.closed()) {
            let released = ms
                .iter()
                .filter(|m| m.released)
                .map(|m| m.terms.amount)
                .sum();
            Settled { released }.publish(env);
        }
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
