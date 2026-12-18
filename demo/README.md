# paid-to-run web demo

One page, two products side by side, reading one agreement on Stellar testnet. A fixed line under the header says how to read it: left is the vendor who builds it, right is the client's software reading the contract; leave a deposit late and watch Active → Grace → Read-only.

- **Right: the client's software.** Aurora Joias, a small back office for a jewelry shop, built by the vendor. Its two modules, `inventory` and `reports`, ask the agreement what they may do, **through the project's own SDK** (`PaidToRun.access` and `canWrite` from [`../sdk`](../sdk/src/index.ts), with its cache and offline rule). `Active` works normally; `Grace` shows a warning with a live countdown; `ReadOnly` turns editing off ("Locked until paid") while viewing and **Export CSV** keep working (nothing is deleted); `Perpetual` shows "Yours for good". When a module goes from `Grace` or `ReadOnly` back to `Active`, a green banner says "Paid: editing is back, nothing was lost." for 6 s. The client accepts the terms, deposits, approves a delivery by its hash, disputes, refunds and withdraws from the agreement card ("signs as Client").
- **Agreements with other modules** (for example the congress case, `stream` and `support`) don't get the shop's tables: each module gets a generic card with its access state and whether the software may edit it.
- **Left: the vendor's console.** Northwind Studio sees each milestone: amount, due date and grace, delivery deadline, deposit, delivery hash, on time, review window, dispute, and what was paid, plus the next step in plain words. The vendor delivers (sha256 of a release note or a file, hashed in the browser), extends a due date, **Split by agreement (both sign)** and **Release payment (after review)** (anyone can), with the rule for each written under the buttons ("signs as Vendor"). A split both signed lifts the restriction; the half-and-half split after 30 days of unresolved dispute shows as "Split in half after 30 days (module read-only)" and keeps the module read-only, as the contract does.
- **Top bar:** network, the agreement's contract ID (links to stellar.expert) and "Last read: ledger #N". Both panes poll every 4 s from the same RPC reads, so they change together. A read that fails or hangs shows "Read failed, retrying" and polling goes on.
- **Bottom:** transactions sent from this browser (merged across tabs), with links to stellar.expert. Failed simulations show up there too, as plain messages (for example, `TooEarly` on release reads "Review window still open"). A transaction whose confirmation never came is marked "May have landed".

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
- `?mock=1&preset=congress` opens, view only, a mock agreement shaped like the congress case (`stream` paid in full, `support` delivered and never paid).
- `?id=C...` (or **Open existing**) opens an existing agreement on testnet. It is kept in this tab's memory only: it never replaces your own agreement or keys, and **Back to my agreement** returns to it. A contract that isn't an agreement says so.

## How "New demo agreement" works (testnet)

Everything happens in the browser, in this order, and every step is a real testnet transaction:

1. Creates three keypairs (vendor, client, token issuer) and keeps them in this browser's `localStorage`. **Testnet only.** The **Keys** button shows them (and their secrets, to import into the Stellar CLI if you like) and the full ID of your agreement; **Reset demo** forgets them. Starting a new agreement while keys exist asks first.
2. Funds the three accounts with friendbot (`https://friendbot.stellar.org`).
3. One classic transaction signed by all three: trustlines to `PTRUSD:<issuer>` for vendor and client, and a 1,000 PTRUSD payment from the issuer to the client.
4. Deploys the PTRUSD Stellar Asset Contract (`Operation.createStellarAssetContract`).
5. The vendor deploys an agreement from the **already uploaded** contract WASM (`Operation.createCustomContract` with constructor args `vendor, client, token, terms`). The WASM hash is `AGREEMENT_WASM_HASH` in [`src/config.ts`](src/config.ts) and must match `wasm_sha256` in `deployments/*.json`. **Update it after every redeploy of a changed contract.**

Terms (amounts in 7-decimal base units, so 300 PTRUSD = `3000000000`):

| module | amount | due | grace | deliver by | review |
|---|---|---|---|---|---|
| inventory | 300 | now + 3 min | 3 min | now + 2 days | 2 min |
| reports | 400 | now + 7 days | 3 days | now + 10 days | 2 days |

The client hasn't accepted yet when setup ends: **Accept terms** is the first click of the demo. Accept within 6 minutes: after inventory's due date and grace the contract refuses the terms (`TermsExpired`), and the page says so. Leave inventory unpaid and it goes to `Grace` 3 minutes after setup and to `ReadOnly` 3 minutes later.

A setup that fails part-way (friendbot busy, network down) keeps what it did and resumes from the failed step on **Retry setup** (or **Resume setup** after a reload). It never does a step twice: the hash of each transaction is saved before it is sent and looked up on retry, the mint is skipped if the client already has its trustline, and the deploy reuses its salt, so a retry finds the agreement a lost confirmation left behind instead of deploying an orphan.

## How the chain is used

All chain access is in [`src/chain.ts`](src/chain.ts), behind a `Chain` interface; [`src/mock.ts`](src/mock.ts) implements the same interface in memory.

- **Module access** is read with the SDK ([`src/access.ts`](src/access.ts)): one `PaidToRun` per agreement, `access(module)` then `canWrite(module)`, with a 1 s cache and a 15 s RPC timeout after which the SDK's offline rule applies (the chip then says "offline"). Mock mode uses the same SDK with its `reader` option pointed at the in-page contract. Vite resolves `../sdk/src` against the demo's own `@stellar/stellar-sdk`, so the bundle holds one copy.
- **Other reads** are RPC simulations of the contract's view functions (no key, no fee): `milestones` (including `split_by_timeout`), `accepted`, `parties`, `owed(vendor)`, `owed(client)`, plus the token's `balance` for vendor, client and contract, and `getLatestLedger` for the ledger number and clock.
- **Every RPC call gives up after 15 s**, and so does each whole read: a hung RPC shows an error and the next poll tries again; an action always ends, never stays on "Simulating…".
- **Writes** are simulated first. A contract error (`Error(Contract, #N)`) is turned into its name (codes 1 to 19, as in `lib.rs`) and a human message, before anything is signed. An error raised by the token instead of the agreement (the host's event log names the contract) reads as the token's: a deposit without enough balance says "Not enough PTRUSD in this account." Then the transaction is signed, sent, and polled until it's confirmed or failed; network errors while polling don't end it early. The UI shows Simulating, Signing, Sending, Confirming.
- **Two tabs, one account:** submits take turns through `navigator.locks` and read the account's sequence number inside the lock. If no confirmation comes in 60 s, the message says another tab may have used the same account and to reload.
- **Timebounds** use the ledger's clock (the local clock corrected by the skew seen in `getLatestLedger`), not the visitor's.
- **Split by agreement** (`settle`) needs both signatures: the vendor sends the transaction and the client's authorization entry is signed with `authorizeEntry`, then the transaction is simulated again with the signature in place. In demo-keys mode both keys are in the browser.
- An agreement opened by ID whose keys aren't in this browser is view only; **Release** still works from any local funded key, since anyone may call it.

## What's real and what's mocked

| | `?mock=1` | testnet (default) |
|---|---|---|
| Contract rules | replayed in TypeScript (`mock.ts`, mirrors `lib.rs` of 6fb6fcd) | the deployed contract |
| Module access | the SDK, with `reader` pointed at the mock | the SDK reading the chain |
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

- `check:encoding` (no network) compares every argument the demo sends (constructor and all ten actions) with what the contract's own spec, read from the built WASM, produces; decodes `milestones()` (with `split_by_timeout`) and every `access()` state with the SDK's parser; and checks the deployed-address derivation against soroban-sdk's. Build the WASM first with `stellar contract build`.
- `walkthrough.mjs` needs Playwright with Chromium. Against `npx vite preview --port 4173`, it clicks the whole flow in mock mode (accept, deposit, deliver, release too early, approve to `Perpetual`; inventory unpaid going `Active`, `Grace`, `ReadOnly`; deposit restoring it with the green banner; dispute and the 30-day half split leaving the module read-only; mobile layout; `TermsExpired`; a deposit without balance; the congress-like agreement by ID; the activity log merged across tabs) and saves screenshots. Without a network it checks that testnet setup fails clearly, that `?id=` leaves the visitor's own agreement alone, that a hung RPC ends in "Couldn't read the agreement" while polling goes on, and that a contract that isn't an agreement says so.

## Not done yet

- Signing with a wallet (Stellar Wallets Kit) instead of demo keys.
- `AGREEMENT_WASM_HASH` still names the WASM on testnet today, built before `split_by_timeout`, `Underfunded` and `TermsExpired`. New demo agreements keep the old rules until the new WASM is uploaded and the hash updated. The demo reads both (a missing `split_by_timeout` reads as false).
- The timeouts, the tab lock, setup resume and the SDK reads were checked in mock mode and with the network blocked or faked; run a testnet pass before a recording.
