# paid-to-run

**A software deal that neither side can hold hostage.** A Soroban agreement between a software vendor and a business client, split into milestones. Each milestone pays for one module of the software, and the software follows the payment.

- **The client's money waits in the contract**, not in the vendor's account. The vendor gets it when the client approves the exact delivery they reviewed (named by its hash), or when the review window ends without a dispute. If nothing is delivered by the deadline, the client takes it back. A dispute can't drag on: without a deal in 30 days, the deposit is split in half and the module stays read-only.
- **The vendor's software asks the contract** what it may do with each module. An unpaid module falls to read-only after a grace period. Data is never deleted, and reading and exporting always work.
- **The terms can't change after the client signs.** The contract has no function that replaces its own code, so not even the vendor can rewrite it. Everything is recorded on chain: terms, deliveries (as hashes), deposits, disputes, releases, refunds.

| Milestone | Module access |
|---|---|
| Deposited, or released to the vendor | `Active` |
| Disputed, and both sides signed a split (`settle`) | `Active` |
| Not deposited, before the due date | `Active` |
| Not deposited, past due, inside the grace period | `Grace`: works, with a warning |
| Not deposited, grace period over | `ReadOnly`: read and export still work, nothing is deleted |
| Disputed, no deal in 30 days, split in half | `ReadOnly`: half paid is not paid |
| Delivered late, or nothing delivered by the deadline | `Active`: only work delivered on time can restrict |
| Every milestone of the module paid to the vendor in full | `Perpetual`: this agreement can never restrict the module again |

> **Status:** work in progress for Stellar Hacks: Full Orbit (December 2026). The table under [Status](#status) says what is done, what is simulated and what is not protected, and it is kept true.

How one milestone moves:

```text
deposit ─┬─ deliver ─┬─ client approves the hash ─────────► vendor paid
         │           ├─ review window ends, no dispute ────► vendor paid (anyone can trigger it)
         │           └─ client disputes ─┬─ approve / settle ─► vendor paid, or split as both sign
         │                               └─ 30 days, no deal ──► half to each side, module read-only
         └─ nothing delivered by the deadline ─ refund ────► client gets it back
```

The review window starts when both the delivery and the deposit are there, so work delivered before payment still gets a full review. A delivery made on time stays on time, even if a fix is sent after the deadline. Late work can be refused (refund) during its review window; after that, silence pays it like any other delivery. Sending a new delivery doesn't erase a dispute: the client approves the fix by its hash.

## What each side gets

| | The vendor (software house) | The client (business) |
|---|---|---|
| Before paying | Sees the money committed in the contract before delivering | Keeps the money until the work is delivered and reviewed |
| If the other side stalls | An unpaid module falls to read-only by itself, with no collection calls | Gets the deposit back if nothing is delivered on time |
| If they disagree | A dispute can't drag on: no deal in 30 days means half each, and the module stays read-only | Can dispute inside the review window; silence no longer pays |
| Always | A public record of terms, deliveries and payments | Data is never deleted; read and export always work |

## Why not just another escrow

Milestone escrows, such as [Trustless Work](https://www.trustlesswork.com) on Stellar, hold money until work is approved. They stop at the money. paid-to-run connects the money to the **software itself**: the vendor's app asks the contract what each module may do, so an unpaid module falls to read-only on its own, and a module paid in full can't be restricted again. The escrow is the background; the product is software that follows the payment.

## Why this exists

Built by Valhalla Over Digital, a Brazilian software house, from its own collections problem. One real job: 26 hours of live-stream and speaker support for a two-day international congress, delivered in full. 57% was paid. The rest took more than a month of chasing, screenshots and an out-of-court notice. The amount was small, which is the point: **when a debt is small, collecting it costs more than it's worth**, so the vendor gives up or loses days. Recurring fees for systems already delivered have the same problem: chasing payments and matching receipts by hand.

It isn't just us:

- 59% of US small businesses have invoices more than 30 days overdue, with US$17.7k outstanding on average ([QuickBooks, 2026](https://quickbooks.intuit.com/r/small-business-data/small-business-late-payments-report-2026/)).
- 62% of New York freelancers have not been paid for work they did, and fewer than 1% went to court ([Freelancers Union, 2022](https://blog.freelancersunion.org/2022/05/12/over-60-of-ny-freelancers-report-not-being-paid-for-work-performed)).
- Brazil ended 2025 with a record 8.9 million businesses in default, 8.5 million of them micro and small ([Serasa Experian](https://www.serasaexperian.com.br/sala-de-imprensa/indicadores/recorde-historico-empresas-encerraram-2025-com-rdollar-213-bilhoes-em-dividas-e-inadimplencia-no-maior-patamar-ja-registrado-aponta-serasa-experian/)).

Payment platforms move money. Escrow services hold it. Neither tells the software what was paid for, and neither protects the client from a vendor who controls the software. paid-to-run puts both in one contract that both sides can read.

## Who it's for

Small software houses and studios (5 to 50 people) that sell custom systems or vertical SaaS by milestones (up to 32 per agreement; a monthly fee can be one milestone per month), especially to clients in other countries, where USDC on Stellar settles in seconds and no court is close to both sides. Business-to-business only.

## Status

| Piece | State |
|---|---|
| Agreement contract: propose, accept, deposit, deliver, approve, dispute, settle, release, refund, extend, access | done, 55 unit tests; four AI-assisted adversarial reviews, every finding mapped to a test in [AUDIT.md](AUDIT.md) |
| TypeScript SDK: `access(module)`, `canWrite`, cache, offline policy, `paid-to-run status` CLI | done, 9 unit tests |
| `scripts/deploy-testnet.sh`: live-demo agreement from scratch (fresh accounts, demo token) | done |
| `scripts/congress-case.sh`: the real case replayed on testnet in about 3 minutes | done |
| Testnet deployments | of the contract **before Review 4** (redeploy of the current version pending): [congress case](https://stellar.expert/explorer/testnet/contract/CBM5HIXL5AR4O7TNZKYANPJM6FDRAQVSHEC7DMMSCRV33K57XGH2QBUV) (`stream` Perpetual, `support` ReadOnly) and [live demo](https://stellar.expert/explorer/testnet/contract/CCOO6VRMPEBJVI5GR7YK7EM45U2QGCK726SAANS7Q7NRG334KJWMBQHX); every transaction hash in [deployments/](deployments) |
| [Web demo](demo): vendor and client side by side, two modules changing state live; creates its own testnet agreement from the browser, no backend | walked through end to end on testnet with the contract before Review 4 (accept, deposit, deliver, approve, grace, read-only, dispute, settle); the round-2 fixes pass 52 scripted checks in mock mode, testnet pass pending. Signs with throwaway test keys kept in the browser; wallet connection is on the roadmap |
| Earlier deployments of the first contract version, including one with Circle's testnet USDC | [deployments/archive](deployments/archive) |

## How to run

Requirements: Rust with the `wasm32v1-none` target, Stellar CLI 30.0.1 or later, Node 22.12 or later for the SDK.

```bash
cargo test                        # contract unit tests
stellar contract build            # target/wasm32v1-none/release/agreement.wasm
./scripts/deploy-testnet.sh       # live-demo agreement: inventory goes grace in 3 min, read-only in 6
./scripts/congress-case.sh        # the real case, about 3 minutes, writes deployments/testnet-congress.json
cd sdk && npm ci && npm test
node dist/cli.js status <AGREEMENT_ID> stream support --network testnet
```

Web demo: `cd demo && npm ci && npm run dev`, then open http://localhost:5173 and click **New demo agreement** (about 20 seconds on testnet). `?mock=1` runs it without a network.

The scripts issue their own demo dollar token (`PTRUSD`), so they run without faucets or captchas. Any Stellar asset contract works as the agreement's token, including Circle's USDC.

Using the SDK in the vendor's software:

```ts
import { PaidToRun } from "paid-to-run-sdk";
const ptr = new PaidToRun({ contractId, network: "testnet", offlinePolicy: "closed" });
if (!(await ptr.canWrite("inventory"))) showReadOnlyBanner(); // reads and exports keep working
```

Offline policy: the SDK keeps the last chain answer for 72 hours when the network is down. After that, `"open"` (default, for software on the client's machines) reports `grace`, a warning, and never locks anyone out over a network problem. `"closed"` (for software the vendor hosts) reports `readonly`.

## What it does not protect

- **Self-hosted software can be patched.** If the client runs the code, they can remove the SDK. There the value is the neutral on-chain record of terms, deliveries and payments, which supports collection. The lock is real for software the vendor hosts.
- **Disputes are not judged on chain.** A dispute inside the review window stops silence from paying the vendor. The client can approve a fix, or both sides can sign any split (`settle`). With no deal after 30 days, anyone can close it with a half-and-half split, so neither side can sit on the money; the module then stays read-only, because half paid is not paid. Who was right is decided under the signed master agreement.
- **A vendor who misses the delivery deadline loses the leverage for that milestone.** Late work never restricts the module, and the client may refuse it during its review window and get the deposit back; the module stays `Active`.
- **Refunds go to the client**, also when someone else made the deposit on the client's behalf.
- **No delivery recorded by the deadline means no restriction.** For a monthly fee on software already delivered, the vendor records the delivery hash as soon as the client accepts; otherwise the module can't be restricted and a deposit can be refunded.
- **A delivery hash proves when something was delivered, not what it was worth.**
- **The token issuer can freeze accounts, and some can claw funds back.** With a regulated stablecoin such as USDC, the issuer can block transfers into or out of the contract. Tokens that take a fee on transfer are refused at deposit time. The contract only accepts a Stellar Asset Contract (such as USDC's), so no party controls how the token behaves. A payout to a frozen account doesn't block the other side: it waits in the contract for `withdraw`.
- **The agreement must be kept alive.** Every state change extends its life on chain by about six months, and anyone can call `bump` to extend it. One left untouched for longer is archived (funds stay safe) and must be restored before it answers again.
- **Deposits are held by the contract** until they are released or refunded. Only the rules above move them.

## Legal design

Not legal advice. The design follows a preliminary review:

- Business-to-business only. Not for consumer contracts.
- The on-chain agreement is referenced by a signed master agreement, which ties each Stellar address to a company. The on-chain `accept` proves which key accepted, not which company.
- A grace period and a warning come before any restriction, and only the overdue module is restricted.
- Data is never deleted, encrypted or withheld: reading and export always work (LGPD art. 18, GDPR arts. 15 and 20).
- No personal data on chain: only addresses, amounts, dates and hashes.
- Paying restores access, and a module paid in full becomes perpetual.
- In a Brazilian domestic contract, the price is set in BRL and USDC is the means of payment.

## License

MIT
