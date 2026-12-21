// A tiny API for the vendor's hosted software, guarded by the agreement.
//   node examples/http-402.mjs <AGREEMENT_ID> [--network testnet] [--port 8402]
// Then, for each module of the agreement:
//   curl -i http://localhost:8402/<module>            # reads always pass: 200
//   curl -i -X POST http://localhost:8402/<module>    # writes: 200, or 402 when the module is read-only
import { createServer } from "node:http";
import { PaidToRun } from "../dist/index.js";
import { requireModule } from "../dist/http.js";

const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 ? args[i + 1] : def;
};
const contractId = args.filter((a, i) => !a.startsWith("--") && !args[i - 1]?.startsWith("--"))[0];
if (!contractId) {
  console.error("usage: node examples/http-402.mjs <AGREEMENT_ID> [--network testnet] [--port 8402]");
  process.exit(2);
}
const ptr = new PaidToRun({ contractId, network: opt("network", "testnet"), offlinePolicy: "closed" });
const port = Number(opt("port", 8402));

const guards = new Map();
createServer((req, res) => {
  const module = new URL(req.url, "http://x").pathname.split("/")[1];
  if (!module) {
    res.statusCode = 404;
    return res.end("try /<module>\n");
  }
  if (!guards.has(module)) guards.set(module, requireModule(ptr, module));
  guards.get(module)(req, res, (err) => {
    if (err) {
      res.statusCode = 500;
      res.setHeader("Content-Type", "application/json");
      return res.end(JSON.stringify({ error: err.message }) + "\n");
    }
    res.setHeader("Content-Type", "application/json");
    res.end(JSON.stringify({ ok: true, module, method: req.method }) + "\n");
  });
}).listen(port, () => console.log(`guarding agreement ${contractId} on http://localhost:${port}/<module>`));
