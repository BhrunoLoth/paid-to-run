# AGENTS.md

Steps to build, test and run this repository on Stellar testnet. Run them in order from the repository root. Requirements: Rust, Stellar CLI 30.0.1+, Node 22.12+, network access to Stellar testnet.

1. `rustup target add wasm32v1-none`
2. `cargo test` (expected: 41 tests pass)
3. `stellar contract build`
4. `./scripts/deploy-testnet.sh` (creates local identities `ptr-vendor`, `ptr-client`, `ptr-issuer`, a demo token and one agreement; writes `deployments/testnet.json`)
5. `./scripts/congress-case.sh` (about 3 minutes; replays the real case; writes `deployments/testnet-congress.json`; expected at the end: `stream` Perpetual (its only milestone was paid in full), `support` ReadOnly)
6. `cd sdk && npm install && npm test` (expected: 7 tests pass)
7. `node dist/cli.js status <agreement from deployments/testnet-congress.json> stream support --network testnet` (expected: `stream: perpetual`, `support: readonly`)
