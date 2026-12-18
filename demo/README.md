# paid-to-run web demo

One page, two products side by side, reading one agreement on Stellar testnet:

- **Right: the client's software.** Aurora Joias, a small back office for a jewelry shop, built by the vendor. Its two modules, `inventory` and `reports`, ask the agreement what they may do. `Active` works normally; `Grace` shows a warning with a live countdown; `ReadOnly` turns editing off while viewing and **Export CSV** keep working (nothing is deleted); `Perpetual` shows "Yours for good". The client accepts the terms, deposits, approves a delivery by its hash, disputes, refunds and withdraws from the agreement panel at the bottom.
- **Left: the vendor's console.** Northwind Studio sees each milestone: amount, due date and grace, delivery deadline, deposit, delivery hash, on time, review window, dispute, and what was paid. The vendor delivers (sha256 of a release note or a file, hashed in the browser), extends a due date, settles (vendor and client both sign) and releases (anyone can).
- **Top bar:** network, the agreement's contract ID (links to stellar.expert) and "Last read: ledger #N". Both panes poll every 4 s from the same RPC reads, so they change together.
- **Bottom:** transactions sent from this browser, with links to stellar.expert. Failed simulations show up there too, as plain messages (for example, `TooEarly` on release reads "Review window still open").

It's a static site: no backend, no server keys.

## Run it

```bash
cd demo
npm install
npm run dev          # http://localhost:5173 (testnet)
npm run build        # static files in dist/, relative paths: host them anywhere
npx vite preview     # serve dist/ locally
```

- `?mock=1` runs everything against an in-page copy of the contract rules, with a clock you can speed up (×10, ×60) or jump (+1 min, +1 day, +31 days). No network needed.
- `?id=C...` opens an existing agreement on testnet.

## How "New demo agreement" works (testnet)

Everything happens in the browser, in this order, and every step is a real testnet transaction:

1. Creates three keypairs (vendor, client, token issuer) and keeps them in this browser's `localStorage`. **Testnet only.** The **Keys** button shows them (and their secrets, to import into the Stellar CLI if you like); **Reset demo** forgets them.
2. Funds the three accounts with friendbot (`https://friendbot.stellar.org`).
3. One classic transaction signed by all three: trustlines to `PTRUSD:<issuer>` for vendor and client, and a 1,000 PTRUSD payment from the issuer to the client.
4. Deploys the PTRUSD Stellar Asset Contract (`Operation.createStellarAssetContract`).
5. The vendor deploys an agreement from the **already uploaded** contract WASM (`Operation.createCustomContract` with constructor args `vendor, client, token, terms`). The WASM hash is `AGREEMENT_WASM_HASH` in [`src/config.ts`](src/config.ts) and must match `wasm_sha256` in `deployments/*.json`. **Update it after every redeploy of a changed contract.**

Terms (amounts in 7-decimal base units, so 300 PTRUSD = `3000000000`):

| module | amount | due | grace | deliver by | review |
|---|---|---|---|---|---|
| inventory | 300 | now + 3 min | 3 min | now + 2 days | 2 min |
| reports | 400 | now + 7 days | 3 days | now + 10 days | 2 days |

The client hasn't accepted yet when setup ends: **Accept terms** is the first click of the demo. Leave inventory unpaid and it goes to `Grace` 3 minutes after setup and to `ReadOnly` 3 minutes later.

A setup that fails part-way (friendbot busy, network down) keeps what it did and resumes from the failed step on **Retry setup**.

## How the chain is used

All chain access is in [`src/chain.ts`](src/chain.ts), behind a `Chain` interface; [`src/mock.ts`](src/mock.ts) implements the same interface in memory.

- **Reads** are RPC simulations of the contract's view functions (no key, no fee): `milestones`, `accepted`, `parties`, `access(module)` for each module, `owed(vendor)`, `owed(client)`, plus the token's `balance` for vendor, client and contract, and `getLatestLedger` for the ledger number.
- **Writes** are simulated first. A contract error (`Error(Contract, #N)`) is turned into its name (codes 1 to 17, as in `lib.rs`) and a human message, before anything is signed. Then the transaction is signed, sent, and polled until it's confirmed or failed; the UI shows Simulating, Signing, Sending, Confirming, and never stays stuck.
- **Settle** needs both signatures: the vendor sends the transaction and the client's authorization entry is signed with `authorizeEntry`, then the transaction is simulated again with the signature in place. In demo-keys mode both keys are in the browser.
- An agreement opened by ID whose keys aren't in this browser is view only; **Release** still works from any local funded key, since anyone may call it.

## What's real and what's mocked

| | `?mock=1` | testnet (default) |
|---|---|---|
| Contract rules | replayed in TypeScript (`mock.ts`, mirrors `lib.rs`) | the deployed contract |
| Accounts, token, friendbot | fake addresses, 1,000 PTRUSD in memory | real testnet accounts and a real Stellar asset |
| Transactions | fake hashes, no stellar.expert links | real, linked to stellar.expert |
| Clock | adjustable | ledger time |
| Payouts that can't be sent (`owed`, `withdraw`) | never happen | as the contract does them |

The shop's data (items and sales) lives only in `localStorage` in both modes; it's the client's own data and the agreement never touches it.

## Checks

```bash
npm run build                       # type-check and build
npm run check:encoding -- ../target/wasm32v1-none/release/agreement.wasm
NODE_PATH=$(npm root -g) node scripts/walkthrough.mjs http://localhost:4173/ shots
```

- `check:encoding` (no network) compares every argument the demo sends (constructor and all ten actions) with what the contract's own spec, read from the built WASM, produces, and decodes `milestones()` and every `access()` state. Build the WASM first with `stellar contract build`.
- `walkthrough.mjs` needs Playwright with Chromium. Against `npx vite preview --port 4173`, it clicks the whole flow in mock mode (accept, deposit, deliver, release too early, approve to `Perpetual`; inventory unpaid going `Active`, `Grace`, `ReadOnly`; deposit restoring it; dispute and the 30-day half split) and saves screenshots. It also checks that testnet setup without a network fails with a clear message.

## Not done yet

- Signing with a wallet (Stellar Wallets Kit) instead of demo keys.
- The demo was built and checked without access to testnet; the testnet path has only been exercised up to the network call. Try it on a machine with internet first.
