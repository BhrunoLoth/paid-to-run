# paid-to-run

**Software that follows the payment.** The vendor's software asks one question, `access(module)`, and a Soroban contract answers `Active`, `Grace`, `ReadOnly` or `Perpetual` from what has actually been paid. The app asks it, an API in front of the app turns the answer into HTTP 402, and another contract can ask it on chain.

A software vendor and a business client sign the deal once, milestone by milestone, each milestone paying for one module. After that, neither side can hold the other hostage.

![One module of the client's software following the payment: Active, Grace, ReadOnly, Active again after the deposit, Perpetual once paid in full](docs/access.gif)

*One module of the client's software in the [web demo](demo), asking the agreement what it may do. Shown in mock mode with the clock sped up; the same page creates and runs a real agreement on testnet, and the mock's rules are [checked against the contract](conformance/README.md).*

**Check it in 60 seconds**

- **Open the demo, nothing to install:** [bhrunoloth.github.io/paid-to-run](https://bhrunoloth.github.io/paid-to-run/). Click **New demo agreement** (about 20 seconds on testnet) and follow the guide; [with `?mock=1`](https://bhrunoloth.github.io/paid-to-run/?mock=1) the same page runs without a network.
- **The real case, replayed on testnet** (with the vendor's own test keys and a demo token): [open it in the demo](https://bhrunoloth.github.io/paid-to-run/?id=CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ), view only, or see [the congress agreement](https://stellar.expert/explorer/testnet/contract/CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ) on stellar.expert. One module was paid in full, the other was delivered and never paid. [The same case paid in Circle's testnet USDC](https://stellar.expert/explorer/testnet/contract/CACEILVZPE3RBVY32CARD7YSYIZOLSZGXJVJ7IYP76LYIIV5PJ4A422M).
- **Ask it what the software may do** (Node 22.12+, no Rust needed). Expected: `stream: perpetual (chain)`, `support: readonly (chain)`. A line ending in `(offline)` with exit code 3 means testnet RPC wasn't reached: that is the SDK's offline rule, not the chain's answer.

  ```bash
  cd sdk && npm ci && npm run build
  node dist/cli.js status CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ stream support --network testnet
  ```

  Or without cloning, from [the package on npm](https://www.npmjs.com/package/paid-to-run-sdk): `npx -y paid-to-run-sdk status CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ stream support`
- **Run the demo locally:** `cd demo && npm ci && npm run dev`, open http://localhost:5173, click **New demo agreement**. Add `?mock=1` to run it without a network.
- **Three more ways to ask the same question:** an API in front of the module answers a write with [HTTP 402 Payment Required](#http-402-payment-required); [another contract](#on-chain-too-a-contract-that-follows-the-payment) refuses the write on chain, with no server in between; and `paid-to-run inspect` / `statement` [check an agreement before signing and print its receipt or payment notice](#before-signing-and-after-inspect-and-statement).

How it works:

- **The vendor's software asks the contract** what it may do with each module. An unpaid module falls to read-only after a grace period. Data is never deleted, and reading and exporting always work. Once every milestone of a module is paid, it is `Perpetual`: the agreement can never restrict it again.
- **There is an escrow inside, and it is the mechanism, not the product.** An escrow answers "who gets the money?" once. This answers "what may the software do right now?" every time the software asks, for as long as it runs. The client's money waits in the contract, not in the vendor's account. The vendor gets it when the client approves the exact delivery they reviewed (named by its hash), or when the review window ends without a dispute. If nothing is delivered by the deadline, the client takes it back. A dispute goes to the **mediator** both sides named in the terms, if any (an accountant, an association, an arbitration chamber), who can split the deposit any way. It can't drag on: without a deal or a ruling, the deposit is split in half after 30 days (60 with a mediator) and the module turns read-only.
- **The rules can't change after the client signs.** The contract has no function that replaces its own code, so not even the vendor can rewrite it; the vendor can only give the client more time to pay (`extend`). Before signing, the client's screen checks that the address runs this published build. Anyone can rebuild the source and get the exact bytes running on testnet ([how](AGENTS.md#check-that-testnet-runs-this-source-about-3-minutes)). Everything is recorded on chain: terms, deliveries (as hashes), deposits, disputes, releases, refunds.

| Milestone | Module access |
|---|---|
| Deposited, or released to the vendor | `Active` |
| Disputed, and both sides signed a split (`settle`) or the mediator ruled (`mediate`) | `Active` |
| Not deposited, before the due date | `Active` |
| Not deposited, past due, inside the grace period | `Grace`: works, with a warning |
| Not deposited, grace period over | `ReadOnly`: read and export still work, nothing is deleted |
| Disputed, no deal or ruling in 30 days (60 with a mediator), split in half | `ReadOnly` once the due date and grace have passed (work delivered on time): half paid is not paid, and the milestone can't be paid any more |
| Delivered late, or nothing delivered by the deadline | `Active`: once the delivery deadline passes without an on-time delivery, the milestone stops restricting the module. Before that deadline, an overdue deposit restricts it even if nothing was delivered yet |
| Every milestone of the module paid to the vendor in full | `Perpetual`: this agreement can never restrict the module again |

> **Status:** built for Stellar Hacks: Full Orbit (December 2026), running on Stellar testnet. The table under [Status](#status) says what is done, what is only checked in simulation and what is not protected, and it is kept true.

## Why this exists

Built by Valhalla Over Digital, a Brazilian software house, from its own collections problem. One real job: 26 hours of live-stream and speaker support for a two-day international congress, delivered in full. 57% was paid. The rest, R$ 300, took more than a month of chasing, screenshots and an out-of-court notice. The amount was small, which is the point: **when a debt is small, collecting it costs more than it's worth**, so the vendor gives up or loses days. Recurring fees for systems already delivered have the same problem: chasing payments and matching receipts by hand.

Valhalla plans to use paid-to-run, with the [clause template](docs/clause-template.md), in its next milestone-based client project.

It isn't just us:

- 59% of the businesses in Intuit QuickBooks' 2026 late payments report have invoices overdue by 30 days or more, up from 47% a year earlier, and those waiting on unpaid invoices are owed $17.7K on average ([QuickBooks, 2026](https://quickbooks.intuit.com/r/small-business-data/small-business-late-payments-report-2026/)).
- 62% of New York freelancers surveyed had a client refuse to pay them at least once, and fewer than 1% took legal action ([Freelancers Union, 2022](https://blog.freelancersunion.org/2022/05/12/over-60-of-ny-freelancers-report-not-being-paid-for-work-performed)).
- Brazil ended 2025 with a record 8.9 million businesses in default, 8.5 million of them micro and small ([Serasa Experian](https://www.serasaexperian.com.br/sala-de-imprensa/indicadores/recorde-historico-empresas-encerraram-2025-com-rdollar-213-bilhoes-em-dividas-e-inadimplencia-no-maior-patamar-ja-registrado-aponta-serasa-experian/)).

Billing platforms can tell the software what was paid (Stripe Entitlements does), but the vendor controls them, so the client has no protection from a vendor who controls the software. Escrow services protect the money but tell the software nothing. paid-to-run puts both in one contract that both sides can read.

## What vendors told us so far

As of 28 December 2026: **three complete answers, all from direct conversations, and none from the form.** That is a signal, not proof of demand. All three agreed in writing to be quoted anonymously, and at least two are personal contacts of the author, which makes a kind answer more likely. Quotes are translated from Portuguese. Valhalla's own case is told above and is not counted here. Neither is one more account that arrived on 28 December, told apart below the table.

| | Professional at a technology company | Owner of a design agency | Owner of an agency outside software |
|---|---|---|---|
| Clients paying late or disappearing? | "Yes, many." On a project of R$ 80 thousand a month, the client was slow to pay and the project stopped | Yes, but mild: about 15 days late, renegotiated into instalments. It cost more time talking than money | Not in the last 12 months. Years ago, a client didn't pay a tax due in the client's state and the agency had to pay it |
| Protection today | Down payment, contract, switching the system off | Contract (sometimes agreed over WhatsApp) and "unplugging" what was delivered | Holding back the delivery |
| Would use it? | Yes, "a very good idea" | Yes, if the client can pay in instalments and both sides are sure the project goes on | Yes, if almost all of what they deliver were digital |
| Fair price | 1% to 1.5% of the volume | Pay per use, around 5%, like a card machine; a subscription ties you down and is cancelled in a month with no project | A percentage in tiers by project size (up to 10k, 50k, 100k and so on); a subscription might suit agencies but is harder to manage |

**What supports the idea.** Two of the three have had clients pay late. All three protect themselves with the delivery itself: two switch off what they delivered, one holds it back. That is the one-sided leverage this project replaces with rules both sides sign.

**One more account, not counted above.** On 28 December, after seeing the project, Fox Eye Corp, a company that works with international contracts, sent the author a voice message and allowed him to use it in his presentations. It had delivered three months of work to a client abroad and was not paid; it says that left it R$ 80 thousand in debt. "Maybe if we had had your project before, we wouldn't have had this problem", it said, and it hopes to put it in its next international contracts. We keep it apart from the three answers: it is not an answer to our questions, it says nothing about price, it comes from someone who knows the author, and the company has not used the product. The message doesn't say what kind of work it was; for work that isn't software, only the escrow part applies. The quote is translated from the messaging app's transcript of the audio.

**Interest after the hackathon, by the author's account.** Two companies have told the author they want to use paid-to-run once the hackathon is over: Fox Eye Corp, above, and the company of the first person in the table. Both agreed to be mentioned here, the second without its name. Neither has used the product or agreed to a price, and the repository can't show those conversations.

**What goes against our plan, or isn't solved.**

- **Price.** All three suggested a percentage; we had planned one flat price and a subscription. We now plan a fixed price by project size, which is closer to what they asked for but still not a percentage ([How it makes money](#how-it-makes-money)).
- **Severity.** For the design agency the late payment was an annoyance, not a loss, and the third person had no late client in the last year.
- **Digital deliveries only.** The third person would use it only if their work were almost all digital. That is a real limit: a physical product can't turn read-only, so outside software only the escrow would be left.
- **Instalments.** Milestones are instalments agreed up front, and the vendor can give more time (`extend`), but an overdue milestone can't be split into smaller payments: each one is deposited whole.
- **Digital dollars.** A sales contact at another company answered only how it gets paid from abroad: mostly PayPal, then card and bank transfer. We don't count that as validation. It points to an adoption barrier: nobody we heard from mentioned being paid in digital dollars today.

**Response rate.** About 18 direct messages to companies brought that one partial reply and no complete answer. A LinkedIn post, a TabNews post, a WhatsApp group of agency owners and developers, and the public form brought none. This was the week before Christmas, and only one-to-one conversations worked. No other complete answer had arrived by 27 December. The account of 28 December, above, came after that date and is reported apart.

## Who it's for

Small software houses and studios (5 to 50 people) that sell custom systems or vertical SaaS by milestones (up to 32 per agreement; a monthly fee can be one milestone per month), especially to clients in other countries, where USDC on Stellar settles in seconds and no court is close to both sides. Business-to-business only.

**How the client pays.** The client needs a Stellar account that holds the agreement's token (for USDC, a trustline) and buys USDC at an exchange or through a Stellar anchor. The client doesn't have to pay from that account: `deposit(from, index)` takes the payer's own signature, so a finance team or a payment partner can fund a milestone for the client. Refunds still go to the client. Paying in reais through Pix via a local anchor is on the roadmap.

## What each side gets

| | The vendor (software house) | The client (business) |
|---|---|---|
| Before paying | Sees the money committed in the contract before delivering | Keeps the money until the work is delivered and reviewed |
| If the other side stalls | An unpaid module falls to read-only by itself, with no collection calls | Gets the deposit back if nothing is delivered on time |
| If they disagree | A neutral mediator they both named decides; nobody can stall forever (half each after 30 or 60 days, module read-only) | Can dispute inside the review window; silence no longer pays; the mediator looks at what was asked and what was delivered |
| Always | A public record of terms, deliveries and payments | Data is never deleted; read and export always work |

## Status

| Piece | State |
|---|---|
| Agreement contract: propose, accept, deposit, deliver, approve, dispute, settle, mediate, release, refund, extend, access | done, 72 unit tests (plus 4 ignored that record Review 5 findings accepted as designed); five AI-assisted adversarial reviews (not a professional audit; the fifth covers the mediator), every finding in [AUDIT.md](AUDIT.md); the deployed WASM rebuilds byte for byte from this source: CI checks the build against the hash recorded in `deployments/` and downloads the code of the three recorded testnet agreements to compare it with the same hash, and [anyone can do the same](AGENTS.md#check-that-testnet-runs-this-source-about-3-minutes). GitHub also keeps a signed build attestation for that hash: `gh attestation verify` passed on the code fetched from testnet, and the same section says how to repeat it |
| TypeScript SDK: `access(module)`, `canWrite`, cache, offline policy, HTTP 402 guard (`requireModule`, `guardFetch`), `verifyBuild`, `checkCode`, `inspect`, `statement`; `paid-to-run status`, `verify`, `inspect` and `statement` CLI | done, 51 unit tests; on npm as [`paid-to-run-sdk`](https://www.npmjs.com/package/paid-to-run-sdk) ([sdk/README.md](sdk/README.md)) |
| `scripts/deploy-testnet.sh`: live-demo agreement from scratch (fresh accounts, demo token) | done |
| `scripts/congress-case.sh`: the real case replayed on testnet in about 3 minutes | done |
| Testnet deployments of the current contract | done: [congress case](https://stellar.expert/explorer/testnet/contract/CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ) (`stream` Perpetual, `support` ReadOnly) and [live demo](https://stellar.expert/explorer/testnet/contract/CD4ABRC5DCIIZNGTQKJU4K2HHDAMTPJLQKEDTUZUD2X4EYYABI6TZTQG); every transaction hash in [deployments/](deployments) |
| [Web demo](demo): vendor and client side by side, two modules changing state live; creates its own testnet agreement from the browser, no backend | current version walked through on testnet (accept, deposit, deliver, approve, grace, read-only, editing back after payment, deposit with no balance, two tabs sending at once, resume after reload, open by ID, mediator ruling); the forced half split (after 30 days, 60 with a mediator) is checked in mock mode only (165 scripted checks). The mock's rules are not trusted by eye: they are replayed against what the real contract did on 822 recorded calls ([conformance/](conformance/README.md)). Signs with throwaway test keys kept in the browser by default. The client can connect their own Varial wallet (formerly Freighter) instead: that path was run on testnet with a scripted signer standing in for the extension ([external-signer.mjs](demo/scripts/external-signer.mjs)). With the extension itself it was checked by hand once: on 23 December 2026 the author ran the whole tour on testnet in Chrome on Windows, the wallet signed the client's actions, a request declined in the wallet sent nothing, and with the wallet set to mainnet the demo refused to start. That is one run by one person, with no recording in this repository |
| The congress case paid in Circle's testnet USDC, same contract code (`189efe73…`) | done: [agreement](https://stellar.expert/explorer/testnet/contract/CACEILVZPE3RBVY32CARD7YSYIZOLSZGXJVJ7IYP76LYIIV5PJ4A422M), 4.00 USDC deposited and released to the vendor, `support` read-only; hashes in [deployments/testnet-congress-usdc.json](deployments/testnet-congress-usdc.json) |
| [Example contract `points`](#on-chain-too-a-contract-that-follows-the-payment): a Soroban module whose writes ask the agreement | done as an example, 5 unit tests against the real agreement contract; on testnet [one instance follows `stream`](https://stellar.expert/explorer/testnet/contract/CBNDBJP662F46KJMRWAEKBXJOQHZUGEZBQCEJDPFHH6QKIEIZW2CMRLS) (writes, `paid_for_good` true) and [one follows `support`](https://stellar.expert/explorer/testnet/contract/CAZBLRKTAV2OF4TWK3MVIBYI533LZ6SAA234WUOS2QS7BKDTIRZ4ZWEG) (writes refused with #402); not covered by the reviews in AUDIT.md |
| Earlier deployments of the first contract version | [deployments/archive](deployments/archive) |

### What was built during the hackathon

Everything in this repository was written during Stellar Hacks: Full Orbit. The GitHub repository was created on 18 December 2026 at 00:02 UTC, the first commit followed a minute later, and the earliest testnet deployments, in [deployments/archive](deployments/archive), are from the same night; the git history and the ledger timestamps on stellar.expert show the rest. No code comes from an earlier project. What is reused is open source and listed in the manifests (`soroban-sdk`, `@stellar/stellar-sdk`, Vite), plus the idea credited to Nick Szabo [at the end of this page](#the-idea-is-from-1997-the-care-is-new).

The author directs the work: decides what is built, approves each plan before it is carried out, reviews the changes and edits parts by hand. The code and the documents were written with AI assistance (Claude, named in each commit's trailer). The real case is the author's, and the testnet runs were made from the author's own machine. The reviews in [AUDIT.md](AUDIT.md) are AI-assisted too, and say so. The congress case figures (26 hours, 57% paid, R$ 300 chased for more than a month) are the author's own account: the repository can show the case replayed on testnet, not the original invoices.

## How to run

Requirements: Rust (pinned in `rust-toolchain.toml`) with the `wasm32v1-none` target, Stellar CLI 30.0.1 or later (30.1.0 to rebuild the deployed bytes), Node 22.12 or later for the SDK.

```bash
cargo test                        # contract unit tests
stellar contract build            # target/wasm32v1-none/release/agreement.wasm
./scripts/deploy-testnet.sh       # live-demo agreement: inventory goes grace in 3 min, read-only in 6
./scripts/congress-case.sh        # the real case, about 3 minutes, writes deployments/local/testnet-congress.json
cd sdk && npm ci && npm test
node dist/cli.js status <AGREEMENT_ID> stream support --network testnet
```

![The client's software reading the contract: the unpaid Inventory module is read-only, with export still working; the Reports module, paid in full, is the client's for good](docs/demo-readonly.png)

*The [web demo](demo): the vendor's console (left) and the client's software (right) read the same agreement. Inventory's milestone is unpaid and past its grace period, so it is read-only and export still works; Reports was paid in full, so it is the client's for good. Shown in mock mode.*

Web demo: `cd demo && npm ci && npm run dev`, then open http://localhost:5173 and click **New demo agreement** (about 20 seconds on testnet). `?mock=1` runs it without a network.

The scripts issue their own demo dollar token (`PTRUSD`), so they run without faucets or captchas. Any Stellar asset contract works as the agreement's token: `ASSET=USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5 ./scripts/congress-case.sh` runs the case on Circle's testnet USDC (the client account must already hold 4 USDC), which is how [this agreement](https://stellar.expert/explorer/testnet/contract/CACEILVZPE3RBVY32CARD7YSYIZOLSZGXJVJ7IYP76LYIIV5PJ4A422M) was made.

The client doesn't need a page of ours to sign. The demo signs with throwaway keys by default to stay one click long (it can also use the client's own Varial wallet), but `accept`, `deposit`, `approve` and `dispute` are ordinary contract calls: the client makes them with their own key from the Stellar CLI (these are the calls `scripts/congress-case.sh` sends) or from any wallet that signs Soroban transactions.

```bash
stellar contract invoke --id <AGREEMENT_ID> --source <client-key> --network testnet -- accept --token <TOKEN_ID> --total <SUM_OF_MILESTONES>
stellar contract invoke --id <AGREEMENT_ID> --source <client-key> --network testnet -- deposit --from <CLIENT_ADDRESS> --index 0
```

`paid-to-run inspect <AGREEMENT_ID>` says first whether the address runs the published code, then prints the token and the total to restate (`--total` takes base units: 7 decimals for a Stellar asset, so 7.00 is `70000000`).

Using the SDK in the vendor's software (`npm install paid-to-run-sdk`; [sdk/README.md](sdk/README.md) has the details):

```ts
import { PaidToRun } from "paid-to-run-sdk";
import { fileStore } from "paid-to-run-sdk/store";
const ptr = new PaidToRun({ contractId, network: "testnet", offlinePolicy: "closed", store: fileStore("./paid-to-run-state.json") });
if (!(await ptr.canWrite("inventory"))) showReadOnlyBanner(); // reads and exports keep working
```

Offline policy: the SDK keeps the last chain answer for 72 hours when the network is down. After that, `"open"` (default, for software on the client's machines) reports `grace`, a warning, and never locks anyone out over a network problem. `"closed"` (for software the vendor hosts) reports `readonly`. The last answer lives in memory; pass a `store` (a file, `localStorage`, anything with `getItem` and `setItem`) and it survives a restart too. Without one, a server that restarts while the RPC is down starts from nothing: read-only under the closed rule, `active` under the open one.

## How the money moves

One milestone, from deposit to payout:

```text
deposit ─┬─ deliver ─┬─ client approves the hash ─────────► vendor paid
         │           ├─ review window ends, no dispute ────► vendor paid (anyone can trigger it)
         │           └─ client disputes ─┬─ approve / settle ─► vendor paid, or split as both sign
         │                               ├─ mediator rules ─────► split as the mediator decides
         │                               └─ 30 days (60 with a mediator), nothing ─► half each, module read-only
         └─ nothing delivered by the deadline ─ refund ────► client gets it back
```

The review window starts when both the delivery and the deposit are there, so work delivered before payment still gets a full review, as long as the deposit arrives by the end of the grace period. A later deposit doesn't restart the clock: the window then counts from the end of grace, or from the delivery if that came later, and a deposit made once it is over goes to the vendor without a new review. A delivery made on time stays on time, even if a fix is sent after the deadline. Late work can be refused (refund) during its review window; after that, silence pays it like any other delivery. Sending a new delivery doesn't erase a dispute: the client approves the fix by its hash.

## HTTP 402 Payment Required

This is `access(module)` again, placed at the door of an API. HTTP has had a status code for "Payment Required" since 1997. On Stellar, [x402](https://developers.stellar.org/docs/build/agentic-payments/x402) now uses it to charge per request, for APIs and AI agents. paid-to-run uses the same code for a different question: nobody pays per call, and the `402` is the answer of an agreement two companies signed. In software the vendor hosts, put one middleware in front of a module's routes, and a write to a module whose milestone is unpaid past its grace period gets `402` with the agreement to pay. Reads always pass, so viewing and exporting never depend on payment.

```ts
import { requireModule, guardFetch } from "paid-to-run-sdk/http";
app.use("/api/inventory", requireModule(ptr, "inventory"));            // Express, Connect, node:http

const guard = guardFetch(ptr, "inventory");                             // Next.js route handlers, Hono, Workers
export async function POST(req: Request) { return (await guard(req)) ?? handle(req); }
```

The real congress case answers it on testnet: `support` was delivered and never paid, `stream` was paid in full.

```bash
cd "$(git rev-parse --show-toplevel)/sdk" && npm ci && npm run build
node examples/http-402.mjs CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ &
curl -i -X POST http://localhost:8402/support   # 402 Payment Required, application/problem+json naming the agreement
curl -i http://localhost:8402/support           # 200: reading still works
curl -i -X POST http://localhost:8402/stream    # 200: paid in full
```

Every guarded response carries `Paid-To-Run-Access` (and `Paid-To-Run-Until` when the state will change), so the vendor's front end can show the grace warning before anything is restricted. The 402 body is an RFC 9457 problem document: `module`, `state`, `agreement`, `network`, `agreementUrl` and where the answer came from (`chain`, `cache` or the offline rule).

## On chain too: a contract that follows the payment

A server isn't the only thing that can ask. Any Soroban contract can call `access(module)` on an agreement **in the same transaction**: no oracle, no API key, no server in the middle to trust. That only works because the agreement lives on the same ledger as the software asking it.

[`contracts/points`](contracts/points/src/lib.rs) is the smallest example: one module of the client's system delivered as a contract, here a loyalty-points ledger. It is not part of the agreement, and the agreement doesn't know it exists.

```rust
match AgreementClient::new(env, &agreement).try_access(&module) {
    Ok(Ok(info)) => match info.state {
        Access::Active | Access::Grace => Ok(()),             // write
        Access::ReadOnly => Err(Error::PaymentRequired),      // #402: nothing changes, reads still work
        Access::Perpetual => { /* record it and never ask again */ Ok(()) }
    },
    _ => Err(Error::NoAnswer),                                // never a free pass
}
```

- **Writes ask first; reads never do.** `award` fails with `PaymentRequired` (#402) while the module is read-only. `balance` answers in every state.
- **Paid in full cuts the cord.** The first write that hears `Perpetual` records it, and the contract never calls the agreement again. The module keeps working even if the agreement is archived or the vendor disappears. Szabo's "remove the lien when the last payment is made" becomes something anyone can read on the ledger: `paid_for_good` is `true`.
- **Nobody holds a switch.** No admin, no upgrade function. The vendor can't turn it off; only the rules the client accepted can restrict it.

Five tests run it against the real agreement contract (`cargo test -p points`), so the few lines it restates from the agreement's interface are checked against the real thing.

On testnet, two instances follow the congress agreement (`./scripts/points-example.sh`, about a minute; hashes in [deployments/testnet-points.json](deployments/testnet-points.json)):

| Follows | Contract | What happened |
|---|---|---|
| `stream`, paid in full | [`CBNDBJP6…CMRLS`](https://stellar.expert/explorer/testnet/contract/CBNDBJP662F46KJMRWAEKBXJOQHZUGEZBQCEJDPFHH6QKIEIZW2CMRLS) | `award` went through; `paid_for_good` was `false` before that write and is `true` since |
| `support`, unpaid and read-only | [`CAZBLRKT…ZWEG`](https://stellar.expert/explorer/testnet/contract/CAZBLRKTAV2OF4TWK3MVIBYI533LZ6SAA234WUOS2QS7BKDTIRZ4ZWEG) | `award` was refused with `Error(Contract, #402)`; `balance` still reads |

Check it with any funded testnet identity (a simulated read, nothing is sent):

```bash
stellar contract invoke --id CAZBLRKTAV2OF4TWK3MVIBYI533LZ6SAA234WUOS2QS7BKDTIRZ4ZWEG --source <you> --network testnet -- can_write       # false
stellar contract invoke --id CBNDBJP662F46KJMRWAEKBXJOQHZUGEZBQCEJDPFHH6QKIEIZW2CMRLS --source <you> --network testnet -- paid_for_good   # true
```

It is an example of what the agreement makes possible, not part of the product: the five reviews in [AUDIT.md](AUDIT.md) cover the agreement, not this contract, and the agreement's own code and hash did not change to make it work.

## Is this file the delivery the client approved?

The delivery hash also protects the client. `verifyBuild(module, sha256)` asks the agreement whether a build is the delivery recorded for that module, and whether it was paid in full; `paid-to-run verify` does it for a file. A client can check, at any time and without asking the vendor, that a build they hold is exactly the delivery recorded and paid, and not a version swapped in later. The check compares file hashes; it cannot attest to what a remote server is running.

```bash
cd "$(git rev-parse --show-toplevel)/sdk" && npm ci && npm run build
printf congress-stream-26h > /tmp/stream-delivery    # in the congress case, the "build" was this text
node dist/cli.js verify CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ stream /tmp/stream-delivery
# stream: paid (sha256 11c9b6ac…), then: the delivery recorded for milestone 0 of "stream", paid to the vendor in full
```

Exit codes: 0 paid in full, 4 recorded but not paid in full (in review, disputed, split, refunded), 5 not recorded (never delivered, or replaced by a later fix), 3 the chain wasn't reached, 1 a missing file or an error. The agreement keeps only each milestone's latest delivery, so an earlier build that a fix replaced answers 5.

## Before signing, and after: inspect and statement

A client asked to sign an agreement should know it is the real thing. `checkCode()` reads the code hash from the contract's ledger entry and compares it with the published build (`189efe73…`, the one this source rebuilds to). "Published" means public and reproducible, not professionally audited: the reviews are in [AUDIT.md](AUDIT.md). It is genuine only if the hash is fixed and matches. Code that follows another contract's reference (CAP-85) is never called genuine, even when it runs the same build today, because whoever controls that reference can swap it. The web demo shows this check as a seal on the client's accept card, followed by the terms in plain words. Verifying source is not new on Stellar ([SEP-55](https://github.com/stellar/stellar-protocol/blob/master/ecosystem/sep-0055.md), contract build verification, is a draft standard for it); what this adds is the check on the client's own screen, right before they sign.

```bash
cd "$(git rev-parse --show-toplevel)/sdk" && npm ci && npm run build
node dist/cli.js inspect CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ
# GENUINE: CBSH4FYE… (Stellar testnet), then the parties, the mediator and each milestone in plain words
```

Exit codes: 0 genuine, 6 not the published code, 3 the chain wasn't reached, 1 not an agreement or an invalid ID.

After signing, `statement()` turns the agreement's state into a text either side can paste into an e-mail: a receipt when everything was paid, a payment notice for what is overdue, and where each open milestone stands, with a link anyone can check. In English or Portuguese:

```bash
node dist/cli.js statement CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ --lang pt
# AVISO DE PAGAMENTO: 3,00 PTRUSD em atraso. … Etapa 0 · stream: paga integralmente. Etapa 1 · support: em atraso, somente leitura
```

Exit codes: 0 nothing overdue, 7 something is overdue, 6 not the published code (no receipt or notice is printed then), 3 the chain wasn't reached, 1 not an agreement or an invalid ID. Wrong usage exits 2. In the real case, the notice that took us a month to put together is one command. A statement is a reading of the on-chain record, not a legal document by itself; the [clause template](docs/clause-template.md) is what ties that record to the services contract.

## How it makes money

The contract takes no fee: every token deposited goes to the vendor, back to the client, or to whoever the mediator or both sides decide. The business is the service around it, charged to the software house **per agreement, with no subscription**: no project, no bill. A mediator's fee, when there is one, is agreed between the parties in the master agreement.

Planned prices, not on sale yet and **still being validated**: one fixed price per agreement, set by the size of the project.

| Agreement's total value | Price per agreement | As a share of the project |
|---|---|---|
| Up to R$ 10 thousand | R$ 190 | 1.9% at R$ 10 thousand, 3.8% at R$ 5 thousand |
| Up to R$ 50 thousand | R$ 390 | 1.3% at R$ 30 thousand |
| Up to R$ 100 thousand | R$ 790 | 0.8% at R$ 100 thousand |
| Above R$ 100 thousand | R$ 1,490 | 0.5% at R$ 300 thousand |

- **Why tiers.** All three people who [answered in full](#what-vendors-told-us-so-far) suggested a price that grows with the project, and one described these size bands. A fixed price inside each band keeps the bill known before signing. The bands come from that answer; the amounts are ours, and nobody has agreed to pay them yet.
- **What we rule out: a high, uncapped percentage.** It pushes two parties who already know each other to close the deal outside the tool.
- **What we dropped: a monthly subscription.** Nobody preferred one, one person said it gets cancelled in the first month without a project, and another that it is harder to manage.

For comparison, [Escrow.com](https://www.escrow.com/fee-calculator) charges 2.4% to 2.6% to hold amounts up to US$ 50,000, and only holds the money.

## Why Stellar

- **USDC is issued on Stellar.** Circle issues USDC directly on Stellar (no bridge), and the contract moves it through its Stellar Asset Contract. A Brazilian vendor and a client abroad settle a milestone in seconds, without a bank wire. The congress case [runs on Circle's testnet USDC](https://stellar.expert/explorer/testnet/contract/CACEILVZPE3RBVY32CARD7YSYIZOLSZGXJVJ7IYP76LYIIV5PJ4A422M) with the same contract code.
- **Only Stellar Asset Contracts are accepted.** The constructor checks that the token's code is a Stellar Asset Contract, so no party, not even the vendor, controls how the payment token behaves. Tokens that take a fee on transfer are refused at deposit, and a payout blocked by the issuer waits in the contract for `withdraw` instead of blocking the other side.
- **Asking costs nothing.** `access(module)` is a read: the SDK simulates it against an RPC and never submits a transaction, so the vendor's software can ask on every screen without a key or a fee. On testnet the public RPC is free; on mainnet the vendor uses an RPC provider. Only state changes (deposit, deliver, approve, dispute) are transactions.
- **Contracts can ask, not only servers.** `access(module)` is an ordinary contract function, so another Soroban contract calls it inside its own transaction and acts on the answer in the same step, with no oracle and no server to trust ([an example on testnet](#on-chain-too-a-contract-that-follows-the-payment)).
- **Terms fixed at creation.** A Soroban constructor stores the terms when the contract is created, and the contract has no function that replaces its own code.
- **It lives as long as the deal.** When less than 30 days of life are left, every state change, or a `bump` that anyone can call, extends the agreement to about 180 days.

## Not a marketplace: the infrastructure of the contract you already close

paid-to-run doesn't find clients or freelancers. It's for a software house and a business that already agreed on a project, usually off any platform, and want that agreement to enforce itself: money waits in a contract, a neutral mediator they pick settles disputes, and the delivered software follows the payment.

**Direct competitors: on-chain milestone escrows.** Holding money and naming an arbiter is common ground; none of them tells the delivered software what was paid.

| | Who decides a dispute | Tells the software what was paid |
|---|---|---|
| [Trustless Work](https://docs.trustlesswork.com/trustless-work/technology-overview/roles-in-trustless-work) | a dispute resolver address set per escrow | no |
| [Otorga](https://github.com/RaYYeR220/otorga) (built on Trustless Work) | one named arbiter; its README says there is no fallback if the arbiter disappears | no |
| [Pacta](https://github.com/ralphcoins/pacta) | a jury of staked jurors, by majority | no |
| [LinkBayar](https://github.com/lembang78/linkbayar) | an arbiter | once: a paid link unlocks content |
| [SealedMilestone](https://github.com/pikyoe/sealed-milestone) | an arbiter; silence pays, a deadline refunds, half each if the arbiter doesn't decide in 14 days | no |
| **paid-to-run** | an optional mediator both sides named, or a split both sign; if nobody acts, half each after 30 days (60 with a mediator) | **yes, continuously**: `Active`, `Grace`, `ReadOnly`, `Perpetual` per module |

**What a software house and its client use today instead.**

| Today | What goes wrong | What paid-to-run changes |
|---|---|---|
| A contract with a down payment, then collections and court | Small debts cost more to collect than they're worth; the client has no guarantee the work comes | The money is committed before work starts; an unpaid module restricts itself; nobody goes to court over a small milestone |
| A marketplace: [Workana](https://help.workana.com/hc/en-us/articles/360041235874), [Upwork](https://www.upwork.com/resources/is-upwork-free) | A cut of every project (Workana: 20% of the first US$300 a client pays the freelancer, then 10%, then 5% above US$3,000, plus 4.5% from the client; Upwork: 0% to 15% from the freelancer plus client fees), so parties that already know each other close the deal outside | No marketplace cut and no platform in the middle; disputes go to a mediator the two choose |
| The vendor's own kill switch in the software | The client must trust the vendor not to switch it off unfairly, and switching off a client's system can be unlawful | Restriction follows public rules both signed: grace first, read-only, never deleting or withholding data, and the client's money is protected too |

Fees and dispute rules checked on 19 December 2026 in each project's own docs or README.

## What it does not protect

- **Self-hosted software can be patched.** If the client runs the code, they can remove the SDK. There the value is the neutral on-chain record of terms, deliveries and payments, which supports collection. The lock is real for software the vendor hosts.
- **The contract doesn't judge disputes; people do.** A dispute inside the review window stops silence from paying the vendor. The client can approve a fix, both sides can sign any split (`settle`), or the mediator named in the terms can rule any split (`mediate`). With no deal and no ruling after 30 days (60 when there is a mediator), anyone can close it with a half-and-half split, so neither side, nor a mediator who disappears, can sit on the money. For work delivered on time, the module is then read-only once the due date and grace have passed, because half paid is not paid, and that milestone can't be paid any more: the parties settle the rest outside the contract.
- **Without a mediator, the half split can pay for poor work.** A vendor who records any delivery on time and waits out a dispute still gets half after 30 days, and a client who disputes good work gets half back. When a milestone is worth arguing over, name a mediator.
- **A mediator is trusted.** They can give any part of a disputed milestone to either side, and only on milestones the client disputed. Both sides must agree on who it is: the vendor names them when proposing, and the client restates the same address when accepting. Who they are and what they charge belong in the signed master agreement. A mediator who sides with the client can rule almost nothing to the vendor, and the module is then free: that is the trust both sides place in them.
- **A vendor who misses the delivery deadline loses the leverage for that milestone.** Late work never restricts the module, and the client may refuse it during its review window and get the deposit back; the module stays `Active`.
- **Refunds go to the client**, also when someone else made the deposit on the client's behalf.
- **No delivery recorded by the deadline means no restriction.** For a monthly fee on software already delivered, the vendor records the delivery hash as soon as the client accepts; otherwise the module can't be restricted and a deposit can be refunded.
- **A delivery hash proves when something was delivered, not what it was worth.**
- **The token issuer can freeze accounts, and some can claw funds back.** With a regulated stablecoin such as USDC, the issuer can block transfers into or out of the contract. Tokens that take a fee on transfer are refused at deposit time. The contract only accepts a Stellar Asset Contract (such as USDC's), so neither party controls how the token behaves; the issuer keeps its own powers (freeze, clawback, minting). A payout to a frozen account doesn't block the other side: it waits in the contract for `withdraw`.
- **The agreement must be kept alive.** When less than 30 days of life are left, any state change or a `bump` (anyone can call it) extends it to about six months. One left untouched for longer is archived (funds stay safe) and must be restored before it answers again.
- **The offline rule lives in memory unless you give it a store.** By default the SDK keeps the last chain answer only while the app runs; with a `store` it survives a restart, and is then as trustworthy as the machine holding it. With the open rule (the default), an app that has never reached the chain and has nothing stored treats a module as `Active`; with the closed rule, as read-only, and the HTTP 402 guard answers 503 to writes until the chain answers once (unless `allowUnverifiedWrites` is set). A vendor who hosts the software controls that network path; a client who runs it can cut it, which is the self-hosted case above.
- **Deposits are held by the contract** until they are released or refunded. Only the rules above move them.

## Legal design

Not legal advice. The design follows a preliminary review. A clause template for the signed master agreement, in English and Portuguese, is in [docs/clause-template.md](docs/clause-template.md).

- Business-to-business only. Not for consumer contracts.
- The on-chain agreement is referenced by a signed master agreement, which ties each Stellar address to a company. The on-chain `accept` proves which key accepted, not which company.
- A grace period and a warning come before any restriction, and only the overdue module is restricted.
- Data is never deleted, encrypted or withheld: reading and export always work, so the client, as controller, can keep answering its own customers' access and portability requests (LGPD art. 18; GDPR arts. 15 and 20).
- No personal data on chain: only addresses, amounts, dates and hashes.
- Paying an overdue milestone restores access, and a module paid in full becomes perpetual. A milestone split in half after an unresolved dispute can't be paid any more, so, for work delivered on time, its module turns read-only and stays that way.
- A mediator, when named, is identified in the master agreement with their fee and the evidence they will look at; their on-chain ruling carries out that clause. "Mediator" is the contract's name for a neutral third party who decides; in Brazil that is not mediation under Law 13.140/2015 (mediators there don't decide), so the Portuguese clause calls it a *terceiro decisor*.
- In a Brazilian domestic contract, the price is set in BRL and USDC is the means of payment.

## The idea is from 1997. The care is new.

In 1997 Nick Szabo, who coined the term "smart contract", described a car bought on credit: if the payments stop, control of the car goes back to the bank, and once the loan is paid the lien is removed for good. He also warned that "it would be rude to revoke operation of the car while it's doing 75 down the freeway" ([Smart Contracts: Formalizing and Securing Relationships on Public Networks](https://firstmonday.org/ojs/index.php/fm/article/download/548/469?inline=1), First Monday, 1997).

The blunt versions of that idea exist, and show what goes wrong:

- About two million US cars had starter-interrupt devices by 2014, in about a quarter of subprime auto loans. One driver said hers shut down on the freeway ([CNBC, 2014](https://www.cnbc.com/2014/09/25/miss-a-payment-good-luck-moving-that-car.html)).
- In a CGAP survey, 63% wanted pay-as-you-go solar. Once the remote lockout was explained, 40% did ([CGAP, 2018](https://cgap.org/node/3144)).
- A switch one side hides in the code ends in court: in 2025 a US developer was sentenced to four years in prison for code that locked his employer's users out ([US Department of Justice](https://www.justice.gov/opa/pr/chinese-national-who-deployed-kill-switch-code-employers-network-sentenced-four-years-prison)).

paid-to-run is the careful version. Both sides sign the rule in the open, before any work starts. Nothing stops "at 75": an unpaid module gets a grace period, then turns read-only, and reading and exporting data always work. Only the overdue module is affected. A module paid in full is the client's for good, which is Szabo's lien removed, provably.

It also works both ways. The economist Oliver Williamson showed that deals hold when each side gives the other a hostage ("Credible Commitments: Using Hostages to Support Exchange", American Economic Review, 1983). Here the client's hostage is the deposit, held by the contract. The vendor's hostage is its leverage: work delivered late restricts nothing, and a client who contests a delivery isn't locked out while it's decided.

## License

MIT
