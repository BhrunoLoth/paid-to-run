/**
 * HTTP 402 Payment Required, backed by the agreement.
 *
 * Put it in front of the routes of a module in software the vendor hosts.
 * Reads always pass: viewing and exporting data never depend on payment.
 * A write to a module whose milestone is unpaid past its grace period gets
 * `402 Payment Required` with a JSON body that says which agreement to pay.
 *
 *   import { requireModule } from "paid-to-run-sdk/http";
 *   app.use("/inventory", requireModule(ptr, "inventory"));      // Express, Connect, node:http
 *
 *   const guard = guardFetch(ptr, "inventory");                  // Next.js route handlers, Hono, Workers
 *   export async function POST(req: Request) { return (await guard(req)) ?? handle(req); }
 */
import { AgreementError, type AccessInfo, type PaidToRun } from "./index.js";

export interface GuardOptions {
  /** Methods that only read and always pass. Default GET, HEAD, OPTIONS. */
  readMethods?: string[];
  /** A page where the agreement can be seen and paid. Default: the contract on stellar.expert. */
  agreementUrl?: string;
  /**
   * Let writes through while the chain has never answered this process (the
   * SDK's "open" offline rule). Default false: hosted software fails closed.
   */
  allowUnverifiedWrites?: boolean;
}

/** The 402 body, as an RFC 9457 problem document. */
export interface PaymentRequired {
  type: string;
  title: "Payment Required" | "Service Unavailable";
  /** 503 when the chain never answered this process: nothing says the module is unpaid, nothing says it is paid. */
  status: 402 | 503;
  detail: string;
  module: string;
  state: AccessInfo["state"];
  agreement: string;
  network: string;
  agreementUrl: string;
  /** Where the answer came from: the chain, the SDK's cache, or its offline rule. */
  source: AccessInfo["source"];
}

export interface Decision {
  allow: boolean;
  access: AccessInfo;
  /** Headers for any guarded response: the module's state, and when it changes. */
  headers: Record<string, string>;
  /** Set when `allow` is false. */
  problem?: PaymentRequired;
}

const READS = ["GET", "HEAD", "OPTIONS"];
export const PROBLEM_TYPE = "https://github.com/BhrunoLoth/paid-to-run#http-402-payment-required";

function urlOf(ptr: PaidToRun, opts: GuardOptions): string {
  return opts.agreementUrl ?? `https://stellar.expert/explorer/${ptr.network === "mainnet" ? "public" : "testnet"}/contract/${ptr.contractId}`;
}

/** Whether a request with this method may go through to the module. Framework-free. */
export async function decide(ptr: PaidToRun, module: string, method: string, opts: GuardOptions = {}): Promise<Decision> {
  const reads = (opts.readMethods ?? READS).map((m) => m.toUpperCase());
  const isRead = reads.includes(method.toUpperCase());
  let access: AccessInfo;
  try {
    access = await ptr.access(module);
  } catch (err) {
    // Reads never depend on the agreement, not even on a misconfigured one.
    if (!isRead) throw err;
    return { allow: true, access: { module, state: "active", until: null, source: "offline", checkedAt: null }, headers: { "Paid-To-Run-Error": String((err as Error)?.message ?? err).split("\n")[0] } };
  }
  const headers: Record<string, string> = { "Paid-To-Run-Access": access.state };
  // A due date pushed "forever" (extend to u64::MAX) doesn't fit a Date.
  if (access.until && Number.isFinite(new Date(access.until).getTime())) headers["Paid-To-Run-Until"] = new Date(access.until).toISOString();
  const unverified = access.source === "offline" && access.checkedAt === null && !opts.allowUnverifiedWrites;
  if (isRead || (access.state !== "readonly" && !unverified)) return { allow: true, access, headers };
  const agreementUrl = urlOf(ptr, opts);
  const status = access.state === "readonly" && access.source !== "offline" ? 402 : unverified ? 503 : 402;
  return {
    allow: false,
    access,
    headers: { ...headers, "Content-Type": "application/problem+json" },
    problem: {
      type: PROBLEM_TYPE,
      title: status === 402 ? "Payment Required" : "Service Unavailable",
      status,
      detail:
        status === 503
          ? `Writes to module "${module}" wait: this server hasn't reached the agreement yet, so nothing says whether it is paid. Reading and export still work.`
          : access.source === "offline"
            ? `Module "${module}" is read-only: the agreement couldn't be read and this server's offline rule is closed. Reading and export still work.`
            : `Module "${module}" is read-only under the agreement: a milestone is unpaid past its grace period, or was split after a dispute nobody settled. Reading and export still work; the agreement page says what restores writing.`,
      module,
      state: access.state,
      agreement: ptr.contractId,
      network: ptr.network,
      agreementUrl,
      source: access.source,
    },
  };
}

/** The parts of Node's request and response the middleware uses (Express and Connect extend them). */
interface Req {
  method?: string;
}
interface Res {
  statusCode: number;
  setHeader(name: string, value: string): unknown;
  end(body?: string): unknown;
}
type Next = (err?: unknown) => void;

/** Express / Connect / node:http middleware for one module. */
export function requireModule(ptr: PaidToRun, module: string, opts: GuardOptions = {}) {
  return (req: Req, res: Res, next: Next): void => {
    decide(ptr, module, req.method ?? "GET", opts).then(
      (d) => {
        for (const [k, v] of Object.entries(d.headers)) res.setHeader(k, v);
        if (d.allow) return next();
        res.statusCode = d.problem!.status;
        res.end(JSON.stringify(d.problem));
      },
      // A wrong module or contract is a configuration error: let the app's error handler see it.
      (err: unknown) => next(err instanceof AgreementError ? err : new AgreementError(String(err))),
    );
  };
}

/**
 * For fetch-style handlers: resolves to a 402 Response to return as is, or
 * to null when the request may go on.
 */
export function guardFetch(ptr: PaidToRun, module: string, opts: GuardOptions = {}) {
  return async (request: Request): Promise<Response | null> => {
    const d = await decide(ptr, module, request.method, opts);
    return d.allow ? null : new Response(JSON.stringify(d.problem), { status: d.problem!.status, headers: d.headers });
  };
}
