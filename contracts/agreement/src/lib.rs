#![no_std]
//! # paid-to-run: agreement contract
//!
//! One contract instance = one service agreement between a vendor and a client,
//! split into milestones. Each milestone pays for one software module. Neither
//! side can hold the other hostage:
//!
//! - **The client is protected.** Payment is a deposit into this contract, not
//!   a transfer to the vendor. The vendor gets it when the client approves the
//!   exact delivery they reviewed, or when the review window ends without the
//!   client disputing it. A dispute is decided by the mediator both sides
//!   named in the terms, if any, who may split the deposit any way. It can't
//!   last forever: without a deal or a ruling, the deposit is split in half
//!   after 30 days (60 when there is a mediator). If nothing is delivered by
//!   the delivery deadline, the client takes the deposit back. The terms can't change after the
//!   client accepts: this contract has no function that replaces its own code
//!   (see stellar/discussions #2092).
//! - **The vendor is protected.** The software asks this contract, through the
//!   SDK, what it may do with each module:
//!
//! | the module's milestones                         | module access |
//! |-------------------------------------------------|---------------|
//! | each one deposited, released or refunded        | `Active`      |
//! | one not deposited, before its due date          | `Active`      |
//! | one not deposited, past due, inside grace       | `Grace`       |
//! | one not deposited, grace period over            | `ReadOnly`    |
//! | one not delivered on time, deadline passed      | `Active`      |
//! | one split as both signed, or as the mediator ruled | `Active`   |
//! | one split in half after an unresolved dispute   | `ReadOnly`    |
//! | every one paid to the vendor in full            | `Perpetual`   |
//!
//! `ReadOnly` never means "delete" or "lock out": the client always keeps
//! reading and exporting their own data.
//!
//! Lifecycle: the vendor deploys the agreement with the proposed terms
//! (constructor), the client signs them with `accept`. Until then the
//! agreement governs nothing: every module is `Active` and no deposit is taken.
//!
//! A milestone moves like this:
//!
//! ```text
//! deposit ─┬─ deliver ─┬─ approve(hash) ───────────────► released
//!          │           ├─ review window ends in silence ► released (anyone calls release)
//!          │           └─ dispute ─┬─ approve / settle ─► released (split as both sign)
//!          │                       ├─ mediate ──────────► released (split as the mediator rules)
//!          │                       └─ 30 days (60 with a mediator), no deal ─► half to each side
//!          └─ nothing delivered by deliver_by ─ refund ─► refunded
//! a late delivery: the client may refund it during its review window,
//! after that silence releases it like any other delivery.
//! ```

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, panic_with_error, token,
    Address, BytesN, Env, Executable, Symbol, Vec,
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
    /// Time of the latest delivery.
    pub delivered_at: u64,
    /// Hash of the latest delivery (commit, build or archive), if any.
    pub deliverable: Option<BytesN<32>>,
    /// Something was delivered by `deliver_by`. Never goes back to false, so
    /// a later fix doesn't turn on-time work into late work.
    pub on_time: bool,
    /// When the client contested a delivery inside its review window (0 if
    /// never). Silence no longer releases the deposit, and a new delivery
    /// doesn't undo the dispute: the client approves the fix by its hash,
    /// both sides `settle`, the mediator rules (`mediate`), or after
    /// `DISPUTE_PERIOD` (`MEDIATED_PERIOD` with a mediator) the deposit is
    /// split in half.
    pub disputed_at: u64,
    pub released: bool,
    pub refunded: bool,
    /// What went to the vendor when the milestone closed.
    pub paid: i128,
    /// Closed by the half-and-half split after an unresolved dispute. The
    /// module stays restricted: half paid is not paid.
    pub split_by_timeout: bool,
    /// Closed by the mediator's ruling.
    pub mediated: bool,
}

impl Milestone {
    fn closed(&self) -> bool {
        self.released || self.refunded
    }

    /// The client's review window starts when the client can see both the
    /// work and their own money in the contract, whichever comes last.
    fn review_ends(&self) -> u64 {
        // Paying late doesn't reopen a review that already ran: the deposit
        // counts as made by the end of the grace period at the latest.
        let paid = self
            .deposited_at
            .min(self.terms.due.saturating_add(self.terms.grace));
        self.delivered_at
            .max(paid)
            .saturating_add(self.terms.review)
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
    /// A delivery stands (on time, or late and not refused in time), so the
    /// deposit can't be refunded.
    AlreadyDelivered = 10,
    Closed = 11,
    /// The client disputed the delivery: silence no longer releases it.
    Disputed = 12,
    /// The hash the client approved isn't the latest delivery.
    WrongDeliverable = 13,
    /// The token or amounts don't match what was agreed.
    TermsMismatch = 14,
    /// The review window is over.
    TooLate = 15,
    /// Nothing is waiting to be withdrawn for this address.
    NothingOwed = 16,
    /// The token must be a Stellar Asset Contract (such as USDC's), whose
    /// behaviour no party to the agreement can change.
    UnsupportedToken = 17,
    /// The contract holds less than it must pay out (the token's issuer
    /// clawed funds back).
    Underfunded = 18,
    /// A payment deadline has already passed with its grace period; the
    /// vendor must propose new terms.
    TermsExpired = 19,
    /// The agreement names no mediator.
    NoMediator = 20,
    /// Only a disputed milestone can be ruled on.
    NotDisputed = 21,
}

/// Keep the agreement alive for months without anyone touching it.
const DAY_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_LEDGERS;
const TTL_EXTEND_TO: u32 = 180 * DAY_LEDGERS;
const MAX_MILESTONES: u32 = 32;
const DAY_SECS: u64 = 86_400;
const MAX_REVIEW: u64 = 90 * DAY_SECS;
const MAX_GRACE: u64 = 365 * DAY_SECS;
/// Short enough for a live demo, long enough to send a dispute.
const MIN_REVIEW: u64 = 60;
/// How long a dispute may stay open before the deposit is split in half.
const DISPUTE_PERIOD: u64 = 30 * DAY_SECS;
/// With a mediator named, they get this long to rule before the same
/// half-and-half split applies, so a mediator who disappears can't freeze
/// the deposit.
const MEDIATED_PERIOD: u64 = 60 * DAY_SECS;

fn bump(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[contracttype]
enum Key {
    Parties,
    Milestones,
    Accepted,
    /// Neutral third party who may rule on disputes (optional).
    Mediator,
    /// Payouts that couldn't be sent (frozen account, missing trustline),
    /// waiting for `withdraw`.
    Owed(Address),
}

#[contractevent(topics = ["proposed"])]
pub struct Proposed {
    pub vendor: Address,
    pub client: Address,
    pub token: Address,
    pub total: i128,
    pub mediator: Option<Address>,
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
    pub on_time: bool,
}

#[contractevent(topics = ["disputed"])]
pub struct Disputed {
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

#[contractevent(topics = ["resolved"])]
pub struct Resolved {
    #[topic]
    pub index: u32,
    pub to_vendor: i128,
    pub to_client: i128,
}

/// The mediator ruled on a dispute; `resolved` follows with the amounts.
#[contractevent(topics = ["mediated"])]
pub struct Mediated {
    #[topic]
    pub index: u32,
    pub mediator: Address,
    pub to_vendor: i128,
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

/// A payout couldn't be sent and waits for `withdraw`.
#[contractevent(topics = ["owed"])]
pub struct Owed {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["withdrawn"])]
pub struct Withdrawn {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

#[contractevent(topics = ["completed"])]
pub struct Completed {
    /// Total that went to the vendor over the whole agreement.
    pub paid: i128,
}

#[contract]
pub struct Agreement;

#[contractimpl]
impl Agreement {
    /// The vendor creates the agreement with the proposed terms, optionally
    /// naming a mediator (an accountant, an association, an arbitration
    /// chamber) the client must restate when accepting.
    pub fn __constructor(
        env: Env,
        vendor: Address,
        client: Address,
        token: Address,
        terms: Vec<MilestoneTerms>,
        mediator: Option<Address>,
    ) -> Result<(), Error> {
        vendor.require_auth();
        if terms.is_empty() || terms.len() > MAX_MILESTONES || vendor == client {
            return Err(Error::InvalidTerms);
        }
        if let Some(m) = &mediator {
            if *m == vendor || *m == client {
                return Err(Error::InvalidTerms);
            }
        }
        if !matches!(token.executable(), Some(Executable::StellarAsset)) {
            return Err(Error::UnsupportedToken);
        }
        let now = env.ledger().timestamp();
        let mut total: i128 = 0;
        let mut milestones = Vec::new(&env);
        for t in terms.iter() {
            if t.amount <= 0
                || t.due <= now
                || t.deliver_by <= now
                || t.review < MIN_REVIEW
                || t.review > MAX_REVIEW
                || t.grace > MAX_GRACE
            {
                return Err(Error::InvalidTerms);
            }
            total = total.checked_add(t.amount).ok_or(Error::InvalidTerms)?;
            milestones.push_back(Milestone {
                terms: t,
                deposited_at: 0,
                delivered_at: 0,
                deliverable: None,
                on_time: false,
                disputed_at: 0,
                released: false,
                refunded: false,
                paid: 0,
                split_by_timeout: false,
                mediated: false,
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
        if let Some(m) = &mediator {
            env.storage().instance().set(&Key::Mediator, m);
        }
        bump(&env);
        Proposed {
            vendor,
            client,
            token,
            total,
            mediator,
        }
        .publish(&env);
        Ok(())
    }

    /// The client signs the proposed terms, restating the token, the total
    /// and the mediator they read, so a wrong agreement can't be signed by
    /// mistake.
    pub fn accept(
        env: Env,
        token: Address,
        total: i128,
        mediator: Option<Address>,
    ) -> Result<(), Error> {
        if Self::accepted(env.clone()) {
            return Err(Error::AlreadyAccepted);
        }
        let parties = Self::parties(env.clone());
        parties.client.require_auth();
        let agreed: i128 = Self::milestones(env.clone())
            .iter()
            .map(|m| m.terms.amount)
            .sum();
        if token != parties.token || total != agreed || mediator != Self::mediator(env.clone()) {
            return Err(Error::TermsMismatch);
        }
        let now = env.ledger().timestamp();
        if Self::milestones(env.clone())
            .iter()
            .any(|m| m.terms.due.saturating_add(m.terms.grace) < now)
        {
            return Err(Error::TermsExpired);
        }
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
        env.storage()
            .instance()
            .get(&Key::Accepted)
            .unwrap_or(false)
    }

    /// Deposits a milestone's amount into this contract. Anyone may pay on the
    /// client's behalf (a finance team, a sponsor); a refund always goes to
    /// the client. The module counts as paid from now on.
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
        let tc = token::Client::new(&env, &parties.token);
        let me = env.current_contract_address();
        let before = tc.balance(&me);
        tc.transfer(&from, &me, &amount);
        // A token that takes a fee or rebases would leave the contract short
        // of what it later owes; refuse it (the whole call is rolled back).
        if tc.balance(&me) - before != amount {
            return Err(Error::TermsMismatch);
        }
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

    /// The vendor records the hash of what was delivered, once the client
    /// has accepted the terms. A newer delivery replaces the older one and
    /// opens a new review window, until the milestone is closed.
    pub fn deliver(env: Env, index: u32, hash: BytesN<32>) -> Result<(), Error> {
        if !Self::accepted(env.clone()) {
            return Err(Error::NotAccepted);
        }
        let parties = Self::parties(env.clone());
        parties.vendor.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        let now = env.ledger().timestamp().max(1);
        if now <= m.terms.deliver_by {
            m.on_time = true;
        }
        m.deliverable = Some(hash.clone());
        m.delivered_at = now;
        let on_time = m.on_time;
        ms.set(index, m);
        Self::save(&env, &ms);
        Delivered {
            index,
            hash,
            on_time,
        }
        .publish(&env);
        Ok(())
    }

    /// The client approves the delivery they reviewed, named by its hash:
    /// the deposit goes to the vendor now. Works late, or after a dispute.
    pub fn approve(env: Env, index: u32, deliverable: BytesN<32>) -> Result<(), Error> {
        Self::parties(env.clone()).client.require_auth();
        let m = Self::milestone(&env, index)?;
        if m.deliverable.is_some() && m.deliverable != Some(deliverable) {
            return Err(Error::WrongDeliverable);
        }
        Self::do_release(&env, index, true)
    }

    /// The client contests the latest delivery inside its review window.
    /// The deposit stays in the contract until the client approves a
    /// delivery, both sides sign a `settle`, the mediator rules, or the
    /// dispute period passes and
    /// `release` splits it in half.
    pub fn dispute(env: Env, index: u32) -> Result<(), Error> {
        Self::parties(env.clone()).client.require_auth();
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.deposited_at == 0 {
            return Err(Error::NotDeposited);
        }
        let hash = m.deliverable.clone().ok_or(Error::NotDelivered)?;
        if m.disputed_at != 0 {
            return Err(Error::Disputed);
        }
        let now = env.ledger().timestamp();
        if now >= m.review_ends() {
            return Err(Error::TooLate);
        }
        m.disputed_at = now.max(1);
        ms.set(index, m);
        Self::save(&env, &ms);
        Disputed { index, hash }.publish(&env);
        Ok(())
    }

    /// Both sides agree how to split a deposit: `to_vendor` goes to the
    /// vendor, the rest back to the client, and the milestone closes.
    pub fn settle(env: Env, index: u32, to_vendor: i128) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        parties.vendor.require_auth();
        parties.client.require_auth();
        Self::split(&env, index, Some(to_vendor), false)
    }

    /// The mediator named in the terms rules on a disputed milestone:
    /// `to_vendor` goes to the vendor, the rest back to the client. Like a
    /// split both sides sign, the ruling lifts the restriction; the module is
    /// `Perpetual` only if the vendor got the full amount.
    pub fn mediate(env: Env, index: u32, to_vendor: i128) -> Result<(), Error> {
        let mediator = Self::mediator(env.clone()).ok_or(Error::NoMediator)?;
        mediator.require_auth();
        let m = Self::milestone(&env, index)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.disputed_at == 0 {
            return Err(Error::NotDisputed);
        }
        Mediated {
            index,
            mediator,
            to_vendor,
        }
        .publish(&env);
        Self::split(&env, index, Some(to_vendor), true)
    }

    /// Anyone may release a deposit once the review window after a delivery
    /// has passed without approval or dispute: silence is approval. A
    /// dispute left without a deal or a ruling for `DISPUTE_PERIOD`
    /// (`MEDIATED_PERIOD` when there is a mediator) is split in half.
    pub fn release(env: Env, index: u32) -> Result<(), Error> {
        let m = Self::milestone(&env, index)?;
        if m.delivered_at == 0 {
            return Err(Error::NotDelivered);
        }
        if m.disputed_at != 0 {
            let period = if Self::mediator(env.clone()).is_some() {
                MEDIATED_PERIOD
            } else {
                DISPUTE_PERIOD
            };
            if env.ledger().timestamp() < m.disputed_at.saturating_add(period) {
                return Err(Error::Disputed);
            }
            return Self::split(&env, index, None, false);
        }
        if env.ledger().timestamp() < m.review_ends() {
            return Err(Error::TooEarly);
        }
        Self::do_release(&env, index, false)
    }

    /// The client takes a deposit back when nothing was delivered by the
    /// delivery deadline. Late work may be refused the same way during its
    /// review window, or afterwards if the client disputed it in time.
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
        let now = env.ledger().timestamp();
        if now <= m.terms.deliver_by {
            return Err(Error::TooEarly);
        }
        let late_still_open = m.disputed_at != 0 || now < m.review_ends();
        if m.on_time || (m.delivered_at != 0 && !late_still_open) {
            return Err(Error::AlreadyDelivered);
        }
        let amount = m.terms.amount;
        m.refunded = true;
        ms.set(index, m);
        Self::save(&env, &ms);
        Self::pay_out(&env, &parties.token, &parties.client, amount);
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
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.deposited_at != 0 {
            return Err(Error::AlreadyPaid);
        }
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
        if ms
            .iter()
            .filter(|m| m.terms.module == module)
            .all(|m| m.released && m.paid == m.terms.amount)
        {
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
            // Nothing is owed for this milestone when it's paid, closed by
            // approval, silence, refund or a split both signed, or when the
            // vendor missed the delivery deadline: only work delivered on
            // time can restrict the client. A split forced by an unresolved
            // dispute paid the vendor only half, so it still restricts.
            if m.terms.module != module
                || (m.deposited_at != 0 && !m.closed())
                || (m.closed() && !m.split_by_timeout)
                || (!m.on_time && now > m.terms.deliver_by)
            {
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

    /// Sends `to` a payout that couldn't be delivered earlier. Anyone may
    /// call it; the money only ever goes to `to`.
    pub fn withdraw(env: Env, to: Address) -> Result<i128, Error> {
        let key = Key::Owed(to.clone());
        let amount: i128 = env.storage().instance().get(&key).unwrap_or(0);
        if amount == 0 {
            return Err(Error::NothingOwed);
        }
        env.storage().instance().remove(&key);
        bump(&env);
        token::Client::new(&env, &Self::parties(env.clone()).token).transfer(
            &env.current_contract_address(),
            &to,
            &amount,
        );
        Withdrawn { to, amount }.publish(&env);
        Ok(amount)
    }

    /// What is waiting for `to` to withdraw.
    pub fn owed(env: Env, to: Address) -> i128 {
        env.storage().instance().get(&Key::Owed(to)).unwrap_or(0)
    }

    /// Anyone may keep the agreement from being archived.
    pub fn bump(env: Env) {
        bump(&env);
    }

    pub fn parties(env: Env) -> Parties {
        env.storage().instance().get(&Key::Parties).unwrap()
    }

    /// The neutral third party who may rule on disputes, if one was named.
    pub fn mediator(env: Env) -> Option<Address> {
        env.storage().instance().get(&Key::Mediator)
    }

    pub fn milestones(env: Env) -> Vec<Milestone> {
        env.storage().instance().get(&Key::Milestones).unwrap()
    }

    fn milestone(env: &Env, index: u32) -> Result<Milestone, Error> {
        Self::milestones(env.clone())
            .get(index)
            .ok_or(Error::MilestoneNotFound)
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
        m.released = true;
        m.paid = amount;
        ms.set(index, m);
        Self::save(env, &ms);
        Self::pay_out(env, &parties.token, &parties.vendor, amount);
        Released {
            index,
            amount,
            approved,
        }
        .publish(env);
        Self::maybe_settled(env, &ms);
        Ok(())
    }

    /// Closes a deposited milestone, sending `to_vendor` to the vendor and
    /// the rest to the client (half each when `None`).
    fn split(env: &Env, index: u32, to_vendor: Option<i128>, mediated: bool) -> Result<(), Error> {
        let parties = Self::parties(env.clone());
        let mut ms = Self::milestones(env.clone());
        let mut m = ms.get(index).ok_or(Error::MilestoneNotFound)?;
        if m.closed() {
            return Err(Error::Closed);
        }
        if m.deposited_at == 0 {
            return Err(Error::NotDeposited);
        }
        let amount = m.terms.amount;
        let forced = to_vendor.is_none();
        let to_vendor = to_vendor.unwrap_or(amount / 2);
        if to_vendor < 0 || to_vendor > amount {
            return Err(Error::InvalidTerms);
        }
        let to_client = amount - to_vendor;
        m.released = true;
        m.paid = to_vendor;
        m.split_by_timeout = forced;
        m.mediated = mediated;
        ms.set(index, m);
        Self::save(env, &ms);
        Self::pay_out(env, &parties.token, &parties.vendor, to_vendor);
        Self::pay_out(env, &parties.token, &parties.client, to_client);
        Resolved {
            index,
            to_vendor,
            to_client,
        }
        .publish(env);
        Self::maybe_settled(env, &ms);
        Ok(())
    }

    /// Pays `to` now if the token lets it, otherwise keeps it for
    /// `withdraw`. One side can't block the other's payout (a missing
    /// trustline, a frozen account) by making the whole call fail.
    fn pay_out(env: &Env, token: &Address, to: &Address, amount: i128) {
        if amount <= 0 {
            return;
        }
        let tc = token::Client::new(env, token);
        let me = env.current_contract_address();
        // Money that isn't there (an issuer clawback) can't be owed: fail
        // the whole call instead of recording a claim with nothing behind it.
        if tc.balance(&me) < amount {
            panic_with_error!(env, Error::Underfunded);
        }
        let sent = tc.try_transfer(&me, to, &amount);
        if !matches!(sent, Ok(Ok(()))) {
            let key = Key::Owed(to.clone());
            let before: i128 = env.storage().instance().get(&key).unwrap_or(0);
            env.storage().instance().set(&key, &(before + amount));
            Owed {
                to: to.clone(),
                amount,
            }
            .publish(env);
        }
    }

    fn maybe_settled(env: &Env, ms: &Vec<Milestone>) {
        if ms.iter().all(|m| m.closed()) {
            let paid = ms.iter().map(|m| m.paid).sum();
            Completed { paid }.publish(env);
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
