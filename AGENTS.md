# AGENTS.md

How to check, build, test and run this repository on Stellar testnet. Run commands from the repository root.

Requirements: Rust (the version in `rust-toolchain.toml`, installed by rustup on first use) with the `wasm32v1-none` target, Stellar CLI 30.0.1 or later (30.1.0 to rebuild the deployed bytes), Node 22.12 or later, network access to Stellar testnet.

## Fast path: about 60 seconds, no Rust needed

Ask the agreement already on testnet (the real congress case) what the software may do:

```bash
cd sdk && npm ci && npm run build
node dist/cli.js status $(node -p "require('../deployments/testnet-congress.json').agreement") stream support --network testnet
```

Expected: `stream: perpetual (chain)` (paid in full) and `support: readonly (chain)` (delivered, never paid). If the line ends in `(offline)` and the command exits with code 3, testnet RPC wasn't reachable: the state shown is the SDK's offline rule, not the chain's answer.

## HTTP 402 on the same agreement: about 30 seconds after the fast path

```bash
cd "$(git rev-parse --show-toplevel)/sdk" && node examples/http-402.mjs $(node -p "require('../deployments/testnet-congress.json').agreement") &
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8402/support   # 402
curl -s -o /dev/null -w "%{http_code}\n" http://localhost:8402/support           # 200
curl -s -o /dev/null -w "%{http_code}\n" -X POST http://localhost:8402/stream    # 200
```

The example uses the closed offline rule (software the vendor hosts). If testnet RPC has never been reached, every write gets 503 and the body says the agreement hasn't been reached yet; reads still get 200.

## Is a build the one delivered and paid?

```bash
cd "$(git rev-parse --show-toplevel)/sdk" && printf congress-stream-26h > /tmp/stream-delivery && printf other > /tmp/other
node dist/cli.js verify $(node -p "require('../deployments/testnet-congress.json').agreement") stream /tmp/stream-delivery    # paid, exit 0
printf congress-speaker-support > /tmp/support-delivery
node dist/cli.js verify $(node -p "require('../deployments/testnet-congress.json').agreement") support /tmp/support-delivery  # recorded, exit 4
node dist/cli.js verify $(node -p "require('../deployments/testnet-congress.json').agreement") stream /tmp/other               # unknown, exit 5
```

## Before signing, and after: inspect and statement

```bash
cd "$(git rev-parse --show-toplevel)/sdk"
node dist/cli.js inspect $(node -p "require('../deployments/testnet-congress.json').agreement")                  # GENUINE, exit 0
node dist/cli.js inspect $(node -p "require('../deployments/testnet-congress.json').token")                      # NOT THE PUBLISHED CODE (a token), exit 6
node dist/cli.js statement $(node -p "require('../deployments/testnet-congress.json').agreement") --lang pt      # notice for support, exit 7
```

Expected: `inspect` starts with `GENUINE` and the code hash `189efe73…`, then the parties and each milestone in plain words. `statement` prints a payment notice for `support` (3,00 PTRUSD overdue, read-only) and `stream` paid in full. Exit codes: `inspect` 0 genuine, 6 not the published code; `statement` 0 nothing overdue, 7 something overdue, 6 not the published code; both 3 when testnet RPC wasn't reached and 1 for an address that isn't an agreement.

## Check that testnet runs this source: about 3 minutes

The deployed contract can be rebuilt byte for byte. With Stellar CLI 30.1.0 and the Rust version pinned in `rust-toolchain.toml`:

```bash
stellar contract build
sha256sum target/wasm32v1-none/release/agreement.wasm
stellar contract fetch --id $(node -p "require('./deployments/testnet-congress.json').agreement") --network testnet -o /tmp/deployed.wasm
sha256sum /tmp/deployed.wasm
```

Expected: both print `189efe7343c5b8d9256ed9c92893a5c68a912a4f5f3a9ea25048c091d52771d5`, the `wasm_sha256` in `deployments/`. CI rebuilds it on every push and fails if it differs from the hash recorded in `deployments/`; the `fetch` above is what compares it with the chain.

## Full path: about 11 minutes, most of it compiling Rust the first time

1. `rustup target add wasm32v1-none`
2. `cargo test` (expected: 71 tests pass and 4 are ignored, the Review 5 findings accepted as designed; about 6 minutes on a first build)
3. `stellar contract build`
4. `./scripts/deploy-testnet.sh` (creates local identities `ptr-vendor`, `ptr-client`, `ptr-issuer`, a demo token and one agreement; writes `deployments/local/testnet.json`)
5. `./scripts/congress-case.sh` (about 3 minutes; replays the real case; writes `deployments/local/testnet-congress.json`; expected at the end: `stream` Perpetual, `support` ReadOnly)
6. `cd sdk && npm ci && npm test` (expected: 51 tests pass)
7. `node dist/cli.js status <agreement from step 5> stream support --network testnet` (expected: `stream: perpetual`, `support: readonly`)

The scripts write under `deployments/local/` (ignored by git). `RECORD=1` writes the versioned files in `deployments/` instead; that is how the agreements linked from the README were recorded.

## Web demo: about 2 minutes

8. `cd demo && npm ci && npm run dev`, open http://localhost:5173 and click **New demo agreement** (about 20 seconds on testnet: accounts from friendbot, a demo token, a fresh agreement with short timers). The client's software (right) and the vendor's console (left) read the same agreement and change state together. `?mock=1` runs the same page without a network.
