# paid-to-run

**Software that follows the payment.** A Soroban agreement between a vendor and a client, split into milestones. The software the vendor delivers asks the agreement what it may do with each module:

| Milestone | Module access |
|---|---|
| Paid, or not yet due | `Active` |
| Past due, inside the grace period | `Grace` (works, with a warning) |
| Grace period over | `ReadOnly`: the client keeps reading and exporting their data, nothing is deleted |
| Every milestone paid | `Perpetual` |

Both parties sign the terms when the agreement is created. Payments go from the client to the vendor through the contract, in USDC on Stellar. The vendor records the hash of each delivery on chain.

> Status: **work in progress** (Stellar Hacks: Full Orbit, December 2026). What is done, what is simulated and what is not protected is listed below and kept up to date.

## Why this exists

Built by [Valhalla Over Digital](https://github.com/BhrunoLoth), a Brazilian software house, from its own collections problem. One real case: 26 hours of live-stream and speaker support for a two-day international congress, delivered in full. Agreed: R$700. Received: R$400 (57.14%). More than a month of collection and an out-of-court notice for the remaining 42.86%. Monthly fees for systems already delivered have the same problem: chasing payments and matching receipts by hand.

Payment platforms move money. They don't make the software, the delivery and the payment agree with each other. paid-to-run does.

## Status

| Piece | State |
|---|---|
| Agreement contract (milestones, pay, deliver, access) | done, 9 unit tests |
| TypeScript SDK (`access(module)` with cache and offline rule) | planned |
| Demo app (a small product configurator with two modules) | planned |
| Fleet of agreements on one shared executable (CAP-85) + freeze on settlement | planned |
| Testnet deployment with contract IDs and transactions | planned |

## How to run

Requirements: Rust with the `wasm32v1-none` target, Stellar CLI 30.0.1 or later.

```bash
cargo test                 # unit tests
stellar contract build     # builds target/wasm32v1-none/release/agreement.wasm
```

## What it does not protect

- Code that the client runs on their own servers can have the SDK removed. There, the value is the on-chain record of terms, deliveries and payments, usable for collection. The technical lock is real for software the vendor hosts (SaaS).
- No dispute resolution or arbitration in this version.

## License

MIT
