# Reviews and what changed

The agreement contract went through four adversarial reviews during the hackathon. **They were AI-assisted reviews** (separate Claude agents asked to break the contract and prove each finding with a failing test), **not a professional security audit.** Each finding below links to the test that now covers it, in [`contracts/agreement/src/test.rs`](contracts/agreement/src/test.rs). Run `cargo test` to check them all.

No review found a way to steal funds, pay twice, or move money without the right signature.

## Review 1 (commit a0a3c3c)

| Severity | Finding | Fix | Test |
|---|---|---|---|
| High | A fix sent after the delivery deadline turned on-time work into late work, reopening the refund | `on_time` is set once and never cleared | `a_fix_sent_after_the_deadline_keeps_the_delivery_on_time` |
| High | Work delivered before the deposit (or before `accept`) left the client no review time | Review starts at the later of delivery and deposit; `deliver` needs `accept` | `work_delivered_before_payment_is_reviewed_from_the_deposit`, `nothing_is_delivered_before_the_client_accepts` |
| High | The client had no on-chain way to object: any hash delivered on time was paid by silence | `dispute` inside the review window; `settle` signed by both | `a_dispute_stops_silence_and_ends_in_a_split_if_nobody_agrees`, `a_dispute_must_come_inside_the_review_window` |
| Medium | A late delivery froze the deposit forever | Late work can be refused during its review window; after that, silence pays it | `late_delivery_left_unanswered_is_released`, `on_time_delivery_blocks_refund_late_delivery_can_be_refused` |
| Medium | `approve` didn't name what was approved; a swapped delivery could be approved | `approve(index, deliverable)` must match the latest hash | `approval_names_the_exact_delivery` |
| Medium | A fee-taking token left the contract short; the client signed without restating terms | Only Stellar Asset Contracts; deposit checks the amount received; `accept(token, total)` | `only_stellar_asset_tokens_are_accepted`, `accept_restates_token_and_total` |
| Low | Degenerate terms accepted (review 0 or endless, deadlines in the past) | Constructor bounds | `constructor_rejects_bad_terms` |
| Low | Refusing late work made the module perpetual for free | Perpetual only when every milestone of the module is paid in full | `refused_late_work_is_never_perpetual` |

## Review 2 (commit 4680493)

| Severity | Finding | Fix | Test |
|---|---|---|---|
| High | Resending a delivery (even the same hash) erased the client's dispute | A dispute survives redelivery; the client approves the fix by its hash | `a_redelivery_does_not_erase_the_dispute` |
| High | A dispute over on-time work could last forever: either side could sit on the deposit | Without a deal in 30 days, anyone can close it half-and-half | `a_dispute_stops_silence_and_ends_in_a_split_if_nobody_agrees` |
| Medium | `settle` with nothing to the vendor made the module perpetual | Perpetual needs payment in full | `a_full_refund_by_agreement_is_not_a_perpetual_license` |
| Low | Delivery before `accept` voided the refund the client was about to sign for | `deliver` needs `accept` | `nothing_is_delivered_before_the_client_accepts` |
| Low | A 1-second review window made disputes impossible in practice | Review at least 60 seconds (short, for live demos) | `constructor_rejects_bad_terms` |

## Review 3 (commit 81a4d32)

| Severity | Finding | Fix | Test |
|---|---|---|---|
| High | Depositing late and refunding at once unlocked a restricted module for free | A vendor who lets the delivery deadline pass without delivering can't restrict the module at all, so the trick gains nothing | `a_vendor_who_never_delivers_cannot_restrict_the_module` |
| High | One side's account refusing a transfer (frozen, no trustline) made the other side's payout revert too | Failed payouts are recorded and sent later with `withdraw` | `a_blocked_vendor_cannot_trap_the_clients_half`, `an_owed_payout_can_be_withdrawn_later` |
| Test gap | Balance invariant, negative auth per function | Added | `the_contract_always_holds_exactly_what_it_owes`, `only_the_right_party_signs_each_step` |

## Review 4 (commit 1b2d6cb, fixed in 6fb6fcd)

| Severity | Finding | Fix | Test |
|---|---|---|---|
| High | Work delivered late could still restrict an unpaid module, so the vendor's own delay could lock the client out | Only work delivered on time can restrict; late work never brings the restriction back | `late_work_never_restricts_the_client` |
| High | Paying after the grace period opened a fresh review window, so a late payer could dispute and walk away with half | The review counts the deposit as made by the end of grace at the latest | `paying_late_does_not_reopen_the_review`, `paying_inside_grace_keeps_the_full_review` |
| Medium | A split forced by an unresolved dispute lifted the restriction: disputing anything bought an active module for half the price | A forced split keeps the module read-only (`split_by_timeout`); a split both sides sign lifts it | `a_split_both_sign_lifts_the_restriction_a_forced_one_does_not` |
| Medium | After an issuer clawback, a payout could close the milestone with a claim nothing backs | The payout fails with `Underfunded` instead | `money_clawed_back_is_never_recorded_as_owed` |
| Low | Terms whose payment deadline and grace had already passed could still be accepted | `accept` fails with `TermsExpired` | `expired_terms_cannot_be_accepted` |
| Test gap | Self-deposit, double payout after a settle | Added | `the_contract_cannot_deposit_to_itself`, `a_closed_milestone_never_pays_twice` |

## Added after the reviews: optional mediator (commit a3992e8)

Asked for in a client-side interview: a blind half-and-half split felt unfair, and a business wants someone who looks at what was asked and what was delivered. **Not yet through an adversarial review**; covered by these tests:

| Rule | Test |
|---|---|
| The mediator is neither the vendor nor the client | `the_mediator_must_be_neutral` |
| The client restates the mediator when accepting | `the_client_restates_the_mediator` |
| A ruling splits any way and lifts the restriction; `Perpetual` only with the full amount | `the_mediator_rules_any_split_and_the_restriction_lifts`, `a_ruling_in_full_for_the_vendor_is_perpetual_and_zero_is_not` |
| Only open disputes, only the mediator's signature, none without a mediator | `the_mediator_only_rules_on_open_disputes`, `only_the_mediator_signs_a_ruling`, `without_a_mediator_nobody_can_rule` |
| A mediator who never rules can't freeze the deposit: half each after 60 days, module read-only | `a_mediator_who_never_rules_cannot_freeze_the_deposit` |

## Accepted as designed

- A split both sides sign, or the mediator rules, lifts the restriction (`Active`, or `Perpetual` only when the module is paid in full). A split forced after 30 days of dispute keeps it `ReadOnly`; exporting data always works.
- A refund only exists when the vendor missed the delivery deadline, and late work never restricts, so a refunded milestone leaves the module `Active`.
- After a dispute over late work runs 30 days without a deal, the client can still refund, but anyone can also close it half-and-half first. The client had the whole period to refund.
- An agreement the client never accepted governs nothing (`Active`).
- Reading `access` doesn't extend the agreement's life on chain; every state change does, and anyone can call `bump`.
- The token's issuer can freeze balances and, if its asset allows it, claw funds back. Payouts to a frozen account wait for `withdraw`.
