# AGENTS.md

Steps to build, test and deploy this repository. Run them in order from the repository root.

1. `rustup target add wasm32v1-none`
2. `cargo test` (expected: all tests pass)
3. `stellar contract build` (requires Stellar CLI 30.0.1+)
4. `./scripts/deploy-testnet.sh` (requires network access to Stellar testnet; creates local identities `ptr-vendor`, `ptr-client`, `ptr-issuer` and writes `deployments/testnet.json`)
