# paid-to-run web demo

One page, two products side by side, reading one agreement on Stellar testnet.

- **Guided tour.** A card under the header walks through the whole deal in 11 steps and rings the button to press next: create the agreement, accept, pay and deliver Reports, approve it (Perpetual), leave Inventory unpaid (Grace, then Read-only), pay it, deliver, dispute, and let the mediator decide. Each step is read from the agreement itself, so it moves on when the chain confirms the action and picks up where the agreement is after a reload. A dispute nobody ruled on for 60 days (the mock's clock can jump there) turns the last step into the half split, and the closing card links to the source on GitHub and to the real case on testnet. **Hide** puts back a one-line explainer (left is the vendor, right is the client's software; leave a deposit late and watch Active → Grace → Read-only); **Guide** in the top bar brings the tour back. Agreements opened by ID get no tour.
- **Genuine contract seal.** Before the client accepts, their card reads the agreement's code hash from its ledger entry (the SDK's `checkCode`) and compares it with the published build in `src/config.ts`: green when it matches a fixed hash, red when it doesn't or when the code follows another contract's reference (CAP-85). The terms follow in plain words. In mock mode the seal says it is simulated.

- **Right: the client's software.** Aurora Joias, a small back office for a jewelry shop, built by the vendor. Its two modules, `inventory` and `reports`, ask the agreement what they may do, **through the project's own SDK** (`PaidToRun.access` and `canWrite` from [`../sdk`](../sdk/src/index.ts), with its cache and offline rule). `Active` works normally; `Grace` shows a warning with a live countdown; `ReadOnly` turns editing off ("Locked until paid") while viewing and **Export CSV** keep working (nothing is deleted); `Perpetual` shows "Yours for good" (the vendor's console says "Client's for good"). When a module goes from `Grace` or `ReadOnly` back to `Active`, a green banner says "Paid: editing is back, nothing was lost." for 6 s. The client accepts the terms, deposits, approves a delivery by its hash, disputes, refunds and withdraws from the agreement card ("signs as Client"). For a delivery still unpaid after the grace period, the client's row says what a deposit made now gets, in the same words as the vendor's console: the review window is already running (with the time left), or it is over and the deposit goes to the vendor without a new review.
- **Agreements with other modules** (for example the congress case, `stream` and `support`) don't get the shop's tables: each module gets a generic card with its access state and whether the software may edit it.
- **Left: the vendor's console.** Northwind Studio sees each milestone: amount, due date and grace, delivery deadline, deposit, delivery hash, on time, review window, dispute, and what was paid, plus the next step in plain words. For work delivered and still unpaid after the grace period, the next step and the review window say what the contract does with a late deposit: the window is already running, or it is over and the deposit goes to the vendor without a new review. The vendor delivers (sha256 of a release note or a file, hashed in the browser), extends a due date, **Split by agreement (both sign)** and **Release payment (after review)** (anyone can), with the rule for each written under the buttons ("signs as Vendor"). On a disputed delivery the second button reads **Split in half (after 30 days)** (60 with a mediator), because that is what the same call does then. A split both signed lifts the restriction; the half-and-half split after 30 days of unresolved dispute shows as "Split in half after 30 days (module read-only)" and turns the module read-only, as the contract does.
- **The mediator.** The demo agreement names a neutral mediator (in real life an accountant, an association, an arbitration chamber), shown under the vendor's summary ("Mediator G… rules on disputes"; "No mediator" for agreements that name none, such as the congress case). When the client disputes a delivery, the milestone shows a small **Mediator** panel: **Mediator decides…** opens a dialog with the vendor's share (half by default, "Mediator decides: 150 to vendor, 150 back to client") and "Sign as mediator and decide" ("signs as Mediator"). After the ruling the milestone reads "Decided by the mediator: 200 PTRUSD to vendor, 100 back to client" and, like a split both signed, the module is no longer restricted; it is "Yours for good" only if the vendor got the full amount. Without a ruling the deposit splits in half after **60 days** instead of 30 ("Split in half after 60 days (module read-only)"), so a mediator who never rules can't freeze it.
- **Top bar:** network, the agreement's contract ID (links to stellar.expert) and "Last read: ledger #N". **More** holds the test keys, a link to the source on GitHub and **Reset demo**; on a narrow window the bar wraps and **More** ends its row, so the menu opens inside the window. Both panes poll every 4 s from the same RPC reads, so they change together. A read that fails or hangs shows "Read failed, retrying" and polling goes on.
- **Bottom:** transactions sent from this browser (merged across tabs), with links to stellar.expert. Failed simulations show up there too, as plain messages (for example, `TooEarly` on release reads "Review window still open"). A transaction whose confirmation never came is marked "May have landed".

It's a static site: no backend, no server keys.

## Run it

```bash
cd demo
npm ci
npm run dev          # http://localhost:5173 (testnet)
npm run build        # static files in dist/, relative paths: host them anywhere
npx vite preview     # serve dist/ locally
```

- `?mock=1` runs everything against an in-page copy of the contract rules, with a clock you can speed up (×10, ×60) or jump (+1 min, +1 day, +31 days; twice to pass the 60 days a dispute waits for a mediator). No network needed.
- `?mock=1&preset=congress` opens, view only, a mock agreement shaped like the congress case (`stream` paid in full, `support` delivered and never paid).
- `?id=C...` (or **Open existing**) opens an existing agreement on testnet. It is kept in this tab's memory only: it never replaces your own agreement or keys, and **Back to my agreement** returns to it. A contract that isn't an agreement says so.

## How "New demo agreement" works (testnet)

Everything happens in the browser, in this order, and every step is a real testnet transaction:

1. Creates four keypairs (vendor, client, token issuer, mediator) and keeps them in this browser's `localStorage`. **Testnet only.** **More → Test keys** shows them (and their secrets, to import into the Stellar CLI if you like) and the full ID of your agreement; **Reset demo** forgets them. Starting a new agreement while keys exist asks first.
2. Funds the four accounts with friendbot (`https://friendbot.stellar.org`). The mediator pays the fee of its own ruling.
3. One classic transaction signed by the issuer, vendor and client: trustlines to `PTRUSD:<issuer>` for vendor and client, and a 1,000 PTRUSD payment from the issuer to the client.
4. Deploys the PTRUSD Stellar Asset Contract (`Operation.createStellarAssetContract`).
5. The vendor deploys an agreement from the **already uploaded** contract WASM (`Operation.createCustomContract` with constructor args `vendor, client, token, terms, mediator`, the last an `Option<Address>` naming the mediator key). The WASM hash is `AGREEMENT_WASM_HASH` in [`src/config.ts`](src/config.ts) and must match `wasm_sha256` in `deployments/*.json`. **Update it after every redeploy of a changed contract.**

Terms (amounts in 7-decimal base units, so 300 PTRUSD = `3000000000`):

| module | amount | due | grace | deliver by | review |
|---|---|---|---|---|---|
| inventory | 300 | now + 90 s | 60 s | now + 2 days | 90 s |
| reports | 400 | now + 7 days | 3 days | now + 10 days | 2 days |

The client hasn't accepted yet when setup ends: **Accept terms** is the first click of the demo. Accepting restates the token, the total and the mediator (`accept(token, total, mediator)`), so terms with a different mediator can't be signed by mistake (`TermsMismatch`). Inventory's clocks are real terms on chain, only short, so the whole tour takes about 4 minutes on testnet (the contract sets no minimum for a due date or a grace period; `scripts/deploy-testnet.sh` keeps 3 minutes each for a deal driven from the command line). Accept within 2 minutes 30 seconds: after inventory's due date and grace the contract refuses the terms (`TermsExpired`), the page says so, turns **Accept terms** off and offers **Propose the terms again**. Leave inventory unpaid and it goes to `Grace` 90 seconds after setup and to `ReadOnly` a minute later.

A setup that fails part-way (friendbot busy, network down) keeps what it did and resumes from the failed step on **Retry setup** (or **Resume setup** after a reload). It never does a step twice: the hash of each transaction is saved before it is sent and looked up on retry, the mint is skipped if the client already has its trustline, and the deploy reuses its salt, so a retry finds the agreement a lost confirmation left behind instead of deploying an orphan. A setup left part-way by an older version of this page (three keys, no mediator) keeps its keys, adds a mediator key and funds it on **Resume setup**.

## The client's own wallet instead of a test key

**Use my wallet as the client**, on the first screen, makes the client of the new agreement the account of the visitor's Varial wallet (the browser extension formerly called Freighter, through `@stellar/varial-sdk`), set to Testnet. Vendor, token issuer and mediator stay on test keys, because one visitor is playing every part. Test keys stay the default.

- The page never holds a key of the client. For each client action it builds the transaction, the wallet shows it and signs, and the page checks that what came back is the same transaction before sending it (`src/wallet.ts`, `walletSource` in `src/chain.ts`).
- Setup asks the wallet once, for a trustline to the demo token on that account (a new `PTRUSD` issuer every time, so a new trustline every time: testnet only). After that the wallet signs `accept`, `deposit`, `approve`, `dispute` and `refund`. For `settle`, which needs both sides, the wallet sends the transaction and the vendor's test key signs its authorization.
- A transaction waiting for the wallet is valid for 5 minutes instead of 2. The demo's short clocks keep running meanwhile.
- No wallet, a wallet on another network, a request declined, a wallet switched to another account: each is said in words and nothing is sent.

How it is checked: `scripts/external-signer.mjs` runs the whole tour on testnet with a signer in the Node process standing in for the extension (a script can't click inside one), and fails unless the wallet was asked to sign exactly the client's actions, all sent from its own account. The extension's own window is checked by hand: the author did it once, on 23 December 2026, in Chrome on Windows on testnet, through the whole tour, one declined request and one try with the wallet on mainnet, which the demo refused. No script repeats that run. `walkthrough.mjs` covers, without a network, the screen with no wallet installed and a setup whose client is a wallet.

## How the chain is used

All chain access is in [`src/chain.ts`](src/chain.ts), behind a `Chain` interface; [`src/mock.ts`](src/mock.ts) implements the same interface in memory, with the contract's rules in [`src/rules.ts`](src/rules.ts) as pure functions.

- **Module access** is read with the SDK ([`src/access.ts`](src/access.ts)): one `PaidToRun` per agreement, `access(module)` then `canWrite(module)`, with a 1 s cache and a 15 s RPC timeout after which the SDK's offline rule applies (the chip then says "offline"). Mock mode uses the same SDK with its `reader` option pointed at the in-page contract. Vite resolves `../sdk/src` against the demo's own `@stellar/stellar-sdk`, so the bundle holds one copy.
- **Other reads** are RPC simulations of the contract's view functions (no key, no fee): `milestones` (including `split_by_timeout` and `mediated`), `accepted`, `parties`, `mediator` (an agreement deployed before mediators existed has no such function: it reads as no mediator), `owed(vendor)`, `owed(client)`, plus the token's `balance` for vendor, client and contract, and `getLatestLedger` for the ledger number and clock.
- **Every RPC call gives up after 15 s**, and so does each whole read: a hung RPC shows an error and the next poll tries again; an action always ends, never stays on "Simulating…".
- **Writes** are simulated first. A contract error (`Error(Contract, #N)`) is turned into its name (codes 1 to 21, as in `lib.rs`; 20 `NoMediator`, 21 `NotDisputed`) and a human message, before anything is signed. An error raised by the token instead of the agreement (the host's event log names the contract) reads as the token's: a deposit without enough balance says "Not enough PTRUSD in this account." Then the transaction is signed, sent, and polled until it's confirmed or failed; network errors while polling don't end it early. The UI shows Simulating, Signing, Sending, Confirming.
- **Two tabs, one account:** submits take turns through `navigator.locks` and read the account's sequence number inside the lock. If no confirmation comes in 60 s, the message says another tab may have used the same account and to reload.
- **Timebounds** use the ledger's clock (the local clock corrected by the skew seen in `getLatestLedger`), not the visitor's.
- **Split by agreement** (`settle`) needs both signatures: the vendor sends the transaction and the client's authorization entry is signed with `authorizeEntry`, then the transaction is simulated again with the signature in place. In demo-keys mode both keys are in the browser.
- **The mediator's ruling** (`mediate(index, to_vendor)`) is signed by the mediator key alone, which also sends the transaction.
- An agreement opened by ID whose keys aren't in this browser is view only; **Release** still works from any local funded key, since anyone may call it.

## What's real and what's mocked

| | `?mock=1` | testnet (default) |
|---|---|---|
| Contract rules | restated in TypeScript (`rules.ts`) and checked against the real contract on 822 recorded calls: `npm run check:rules` ([how](../conformance/README.md)) | the deployed contract |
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

- `check:encoding` (no network) compares every argument the demo sends (constructor with and without a mediator, all eleven actions including `mediate`, and `accept` restating a mediator or none) with what the contract's own spec, read from the built WASM, produces, and fails if the contract has a function with arguments the demo doesn't encode; decodes `mediator()` (an address or none), `milestones()` (with `split_by_timeout` and `mediated`) and every `access()` state with the SDK's parser; and checks the deployed-address derivation against soroban-sdk's. Build the WASM first with `stellar contract build`.
- `walkthrough.mjs` needs Playwright with Chromium. Against `npx vite preview --port 4173`, it clicks the whole flow in mock mode, checking at each step that the tour names the right next step and rings the right button (accept, deposit, deliver, release too early, approve to `Perpetual`; inventory unpaid going `Active`, `Grace`, `ReadOnly`; deposit restoring it with the green banner; with a mediator, a dispute that leaves the module `Active`, still open after 31 days, and the 60-day half split with its own button, tour step and the module read-only afterwards; mobile layout, with the **More** menu inside the window from 340 to 1000 px wide (sampled every 12 px); the mediator's ruling (default half, a 200/100 ruling with balances, label and the module no longer restricted past due + grace, a full ruling making `reports` `Perpetual`, the panel on a phone, `NotDisputed`, `TermsMismatch` when accept restates another mediator); an agreement without a mediator (no panel, `NoMediator`, the 30-day half split); `TermsExpired` with **Accept terms** off; a deposit made after the grace period (the review already running, then over, said on the vendor's card and on the client's row: release on at once and a dispute too late); a deposit without balance; the congress-like agreement by ID; the closing card's links and the **More** menu's; a laptop-sized window (1366×768), where the notice stays outside the client's pane, the accept buttons stay in view and a ringed module scrolls under its header; the activity log merged across tabs; the link preview's tags and its picture) and saves screenshots. Without a network it checks that testnet setup fails clearly (keeping all four keys for a retry, and adding a mediator key to an older part-way setup), that `?id=` leaves the visitor's own agreement alone, that a hung RPC ends in "Couldn't read the agreement" while polling goes on, that the **More** menu stays inside a narrow window there too (the bar has no mock clock, so it wraps at other widths), and that a contract that isn't an agreement says so.
- `og-image.mjs` (Playwright too) redraws `public/og.png`, the picture a chat or a social network shows when the hosted demo's address is pasted; `index.html` names it in its Open Graph tags, with the hosted address. The demo draws it itself in mock mode, with its own fonts, colors and state chips, so run it again after changing those, then build.

## Not done yet

- Other wallets (Stellar Wallets Kit) and a wallet for the vendor's side: today only the client can sign with a wallet, and only with Varial.
- `AGREEMENT_WASM_HASH` names the agreement WASM uploaded to testnet (the current one, with the mediator). After a redeploy, update it from `deployments/testnet.json`.
- The timeouts, the tab lock, setup resume and the SDK reads were checked in mock mode and with the network blocked or faked; run a testnet pass before a recording.
