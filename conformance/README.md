# Is the demo's mock still the contract?

The web demo runs without a network with `?mock=1`. For that, `demo/src/rules.ts` restates the agreement contract's rules in TypeScript, and a restated rule can drift from the real one.

`agreement-trace.json` is the guard. The contract's own test suite (`contracts/agreement/src/test/conformance.rs`) plays 39 call sequences against the real contract, 9 scripted and 30 random from a fixed seed, and records after each of the 822 calls: the result or error code, both modules' access state, every field of every milestone, the token balances and what is owed.

- `cargo test` fails if the committed file is no longer what the contract does.
- `cd demo && npm run check:rules` replays the same calls on the mock and fails on the first difference.

CI runs both. After a deliberate change to the contract's rules: `UPDATE_TRACE=1 cargo test conformance`, then fix `demo/src/rules.ts` until `npm run check:rules` passes.

What it does not cover: signatures (both sides run with authorization mocked), frozen or clawed-back tokens (the mock has no issuer), and the storage lifetime (TTL).
