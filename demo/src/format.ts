import { ASSET_CODE, DECIMALS } from "./config";

const UNIT = 10n ** BigInt(DECIMALS);

/**
 * The token the open agreement is paid in, as its own contract names it
 * (`symbol()` and `name()`): every amount on screen carries this code. An
 * agreement opened by ID may be paid in any Stellar asset (USDC, for one), so
 * the demo's own token code is only the default while nothing is open.
 */
let asset: { code: string; name: string | null } = { code: ASSET_CODE, name: null };
export const assetCode = (): string => asset.code;
/** The asset's full name, "CODE:ISSUER" for a Stellar asset, when the token gave one. */
export const assetName = (): string | null => asset.name;
/** Called with every snapshot; `null` when no agreement is open. */
export function setAsset(a: { code: string; name: string | null } | null): void {
  asset = a ?? { code: ASSET_CODE, name: null };
}

/** A token's `symbol()` as the unit of an amount; "token" when it gave nothing printable. */
export function unitOf(symbol: unknown): string {
  const s = typeof symbol === "string" ? symbol.trim() : "";
  if (s === "native") return "XLM";
  return /^[A-Za-z0-9]{1,12}$/.test(s) ? s : "token";
}

/** 3000000000n → "300", 1234567n → "0.1234567". */
export function fmtAmount(v: bigint): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / UNIT;
  const frac = (a % UNIT).toString().padStart(DECIMALS, "0").replace(/0+$/, "");
  const w = whole.toLocaleString("en-US");
  return (neg ? "-" : "") + (frac ? `${w}.${frac}` : w);
}

export function parseAmount(s: string): bigint {
  const t = s.trim();
  if (!/^\d+(\.\d{0,7})?$/.test(t)) throw new Error("Enter an amount like 150 or 150.5");
  const [w, f = ""] = t.split(".");
  return BigInt(w) * UNIT + BigInt(f.padEnd(DECIMALS, "0"));
}

export function short(id: string, head = 4, tail = 4): string {
  return id.length <= head + tail + 1 ? id : `${id.slice(0, head)}…${id.slice(-tail)}`;
}

/** Countdown like "2:41", "3h 12m", "6d 4h". */
export function fmtLeft(secs: number): string {
  const s = Math.max(0, Math.floor(secs));
  if (s < 3600) return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
  return `${Math.floor(s / 86400)}d ${Math.floor((s % 86400) / 3600)}h`;
}

/** Duration like "3 min", "2 days". */
export function fmtDuration(secs: number): string {
  if (secs % 86400 === 0) return `${secs / 86400} day${secs === 86400 ? "" : "s"}`;
  if (secs % 3600 === 0) return `${secs / 3600} h`;
  if (secs % 60 === 0) return `${secs / 60} min`;
  return `${secs} s`;
}

export function fmtDate(secs: number): string {
  return new Date(secs * 1000).toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function fmtClock(ms: number): string {
  return new Date(ms).toLocaleTimeString("en-US", { hour12: false });
}

export function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

export async function sha256Hex(data: string | ArrayBuffer): Promise<string> {
  const bytes = typeof data === "string" ? new TextEncoder().encode(data) : new Uint8Array(data);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

export function randomHex(bytes = 32): string {
  const a = new Uint8Array(bytes);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** "22:07" when it's today (by the given clock), else "Dec 28, 22:01". */
export function fmtWhen(secs: number, nowSecs: number): string {
  const d = new Date(secs * 1000);
  const n = new Date(nowSecs * 1000);
  const time = d.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hour12: false });
  return d.toDateString() === n.toDateString() ? time : `${d.toLocaleDateString("en-US", { month: "short", day: "numeric" })}, ${time}`;
}
