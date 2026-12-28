# paid-to-run-sdk

Ask a [paid-to-run](https://github.com/BhrunoLoth/paid-to-run#readme) agreement on Stellar what your software may do with a module. One call, four answers: `active`, `grace`, `readonly`, `perpetual`.

```ts
import { PaidToRun } from "paid-to-run-sdk";

const ptr = new PaidToRun({ contractId: "C…", network: "testnet", offlinePolicy: "closed" });
if (!(await ptr.canWrite("inventory"))) showReadOnlyBanner(); // reads and exports keep working
```

Reading costs nothing and needs no key: the SDK simulates `access(module)` on a Soroban RPC. Node 22.12 or newer; it also runs in a browser bundle (the [web demo](https://bhrunoloth.github.io/paid-to-run/) uses it).

## Install

```bash
npm install paid-to-run-sdk
npx paid-to-run status CBSH4FYE3L2U3SCJCCCXPFUHJF52ADI4AX72DPL3YJOWDJ3JKA2VHCJJ stream support
```

Expected on testnet: `stream: perpetual (chain)`, `support: readonly (chain)`. A line ending in `(offline)` with exit code 3 means the testnet RPC wasn't reached.

To build it from source instead: clone [the repository](https://github.com/BhrunoLoth/paid-to-run), then `cd sdk && npm ci && npm pack` writes `paid-to-run-sdk-0.1.0.tgz`, which `npm install` accepts in place of the name.

## What it exports

| Import | What it is |
|---|---|
| `PaidToRun` | `access(module)`, `canWrite(module)`, `verifyBuild(module, sha256)`, `checkCode()`, `inspect()` |
| `statement`, `formatStatement` | A receipt or a payment notice, in English or Portuguese, from an `inspect()` result |
| `PUBLISHED_WASM_SHA256` | The build this source rebuilds to; `checkCode()` compares the chain with it |
| `paid-to-run-sdk/http` | `requireModule(ptr, module)` for Express, Connect and `node:http`; `guardFetch(ptr, module)` for fetch-style handlers. A write to a read-only module gets `402 Payment Required` |
| `paid-to-run-sdk/store` | `fileStore(path)`: keeps the last chain answer on disk |
| `paid-to-run` (command) | `status`, `verify`, `inspect`, `statement`; `--help` lists them |

Every function is documented where it is declared, in [`src/index.ts`](https://github.com/BhrunoLoth/paid-to-run/blob/main/sdk/src/index.ts), [`src/http.ts`](https://github.com/BhrunoLoth/paid-to-run/blob/main/sdk/src/http.ts) and [`src/statement.ts`](https://github.com/BhrunoLoth/paid-to-run/blob/main/sdk/src/statement.ts).

## When the network is down

The chain is asked at most once a minute per module (`cacheTtlMs`). If it can't be reached, the last answer is used for 72 hours (`offlineMaxAgeMs`), and a due date the chain announced still passes. After that, or with no answer at all:

- `offlinePolicy: "open"` (default) reports `grace`, or `active` if the chain never answered. A network problem never locks anyone out. For software on the client's own machines.
- `offlinePolicy: "closed"` reports `readonly`. For software the vendor hosts.

`perpetual` is never downgraded: a module paid in full stays paid.

The last answer lives in memory unless you pass a `store`, so without one a restart forgets it. With the closed rule that means a paid module turns read-only if the server restarts during an RPC outage; with the open rule, an unpaid one reports `active`. Pass a store to keep it:

```ts
import { fileStore } from "paid-to-run-sdk/store";
new PaidToRun({ contractId, offlinePolicy: "closed", store: fileStore("./paid-to-run-state.json") });

new PaidToRun({ contractId, store: localStorage }); // in a browser
```

Anything with `getItem` and `setItem` works, sync or async (Redis, a database row). The stored answer is used only when the chain can't be reached, never instead of asking. It is as trustworthy as the machine it sits on: under the open rule, on the client's machine, the client can edit it, exactly as they can block the RPC. The open rule is a courtesy, not a lock.

Every answer says where it came from (`source`: `chain`, `cache` or `offline`) and when the chain last answered (`checkedAt`).

## Errors

A contract that isn't an agreement, or a module the agreement doesn't have, throws `AgreementError` with the contract's error code. That is never treated as "offline". A network failure never throws from `access()`: the offline rule answers. `verifyBuild`, `checkCode` and `inspect` always ask the chain and throw when it can't be reached, because a guess there would be a lie.

## Tests

```bash
npm ci && npm test   # 51 tests, no network needed
```

Chain reads are injected (`reader`, `milestonesReader`, `codeReader`, `view`, `now`), so every rule above is tested without a network. [`examples/http-402.mjs`](https://github.com/BhrunoLoth/paid-to-run/blob/main/sdk/examples/http-402.mjs) is a 40-line API guarded by an agreement; the main README shows it answering 402 on testnet.

MIT, like the rest of the repository.
