# AGENTS.md

Steps to build and test this repository. Run them in order from the repository root.

1. `rustup target add wasm32v1-none`
2. `cargo test` (expected: all tests pass)
3. `stellar contract build` (requires Stellar CLI 30.0.1+)
