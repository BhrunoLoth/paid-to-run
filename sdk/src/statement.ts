/**
 * A statement of an agreement, read from the chain: a receipt for what was
 * paid, a notice for what is overdue, and where each open milestone stands.
 *
 *   const s = statement(await ptr.inspect(), Math.floor(Date.now() / 1000));
 *   console.log(formatStatement(s, "pt"));
 */
import type { Inspection, MilestoneDetail } from "./index.js";

/** Contract constants, as in contracts/agreement/src/lib.rs. */
const DISPUTE_PERIOD = 30 * 86_400;
const MEDIATED_PERIOD = 60 * 86_400;

export type LineKind =
  /** Paid to the vendor in full. */
  | "paid"
  /** Closed with part of the deposit to each side (both signed, mediator or forced split). */
  | "split"
  /** The deposit went back to the client. */
  | "refunded"
  /** Not deposited and past its due date: the client owes it. */
  | "overdue"
  /** Not deposited, not due yet. */
  | "upcoming"
  /** Not deposited, but the vendor missed the delivery deadline: nothing is owed. */
  | "vendor-late"
  /** Deposited, the vendor hasn't delivered yet. */
  | "awaiting-delivery"
  /** Deposited, the vendor missed the delivery deadline: the client may take the deposit back. */
  | "refundable"
  /** Delivered and deposited, inside the client's review window. */
  | "in-review"
  /** The review window ended with no dispute: the deposit belongs to the vendor. */
  | "accepted-by-silence"
  /** Contested by the client and not resolved yet. */
  | "disputed"
  /** The client hasn't accepted the terms: nothing is owed yet. */
  | "proposed";

export interface StatementLine {
  index: number;
  module: string;
  kind: LineKind;
  amount: bigint;
  /** What the vendor received (closed milestones). */
  paid: bigint;
  /** sha256 of the latest delivery, null if none. */
  deliverable: string | null;
  /** The date that matters for this line (due date, review end, split date…), unix seconds, 0 if none. */
  at: number;
  /** A second date: the grace end of an overdue milestone, the delivery deadline of an open one. */
  until: number;
  /** For `split`: who decided it. */
  by?: "both" | "mediator" | "timeout";
  /** For `overdue`: the review window of the recorded delivery has already run out, so a deposit made now can't be contested. */
  reviewOver?: boolean;
}

export interface Statement {
  contractId: string;
  network: "testnet" | "mainnet";
  /** When it was read, unix seconds. */
  asOf: number;
  vendor: string;
  client: string;
  mediator: string | null;
  symbol: string | null;
  accepted: boolean;
  genuine: boolean;
  total: bigint;
  /** Paid to the vendor so far. */
  paidTotal: bigint;
  /** Due and not deposited. */
  overdueTotal: bigint;
  lines: StatementLine[];
}

function reviewEnds(m: MilestoneDetail): number {
  const deposit = Math.min(m.depositedAt, m.due + m.grace);
  return Math.max(m.deliveredAt, deposit) + m.review;
}

function line(m: MilestoneDetail, accepted: boolean, hasMediator: boolean, now: number): StatementLine {
  const base = { index: m.index, module: m.module, amount: m.amount, paid: m.paid, deliverable: m.deliverable, at: 0, until: 0 };
  if (m.refunded) return { ...base, kind: "refunded" };
  if (m.released) {
    if (m.paid === m.amount) return { ...base, kind: "paid" };
    const by = m.splitByTimeout ? "timeout" : m.mediated ? "mediator" : "both";
    // As in `access`: a forced split restricts only on-time work, and only once due + grace has passed.
    return { ...base, kind: "split", by, until: by === "timeout" && m.onTime ? m.due + m.grace : 0 };
  }
  if (!accepted) return { ...base, kind: "proposed", at: m.due };
  if (!m.deposited) {
    if (!m.onTime && now > m.deliverBy) return { ...base, kind: "vendor-late", at: m.deliverBy };
    if (now <= m.due) return { ...base, kind: "upcoming", at: m.due, until: m.due + m.grace };
    // As in `review_ends`: a deposit made now counts as made at due + grace at the latest.
    const reviewOver = m.deliveredAt !== 0 && now >= Math.max(m.deliveredAt, m.due + m.grace) + m.review;
    return { ...base, kind: "overdue", at: m.due, until: m.due + m.grace, reviewOver };
  }
  if (m.disputedAt) {
    return { ...base, kind: "disputed", at: m.disputedAt, until: m.disputedAt + (hasMediator ? MEDIATED_PERIOD : DISPUTE_PERIOD) };
  }
  if (!m.deliverable) {
    if (now > m.deliverBy) return { ...base, kind: "refundable", at: m.deliverBy };
    return { ...base, kind: "awaiting-delivery", at: m.deliverBy };
  }
  const ends = reviewEnds(m);
  if (now < ends) return { ...base, kind: "in-review", at: ends };
  return { ...base, kind: "accepted-by-silence", at: ends };
}

/** Builds a statement from what `inspect()` read, as of `now` (unix seconds). */
export function statement(i: Inspection, now: number): Statement {
  const lines = i.milestones.map((m) => line(m, i.accepted, i.mediator !== null, now));
  return {
    contractId: i.contractId,
    network: i.network,
    asOf: now,
    vendor: i.vendor,
    client: i.client,
    mediator: i.mediator,
    symbol: i.symbol,
    accepted: i.accepted,
    genuine: i.code.genuine,
    total: i.total,
    paidTotal: lines.reduce((a, l) => a + (l.kind === "paid" || l.kind === "split" ? l.paid : 0n), 0n),
    overdueTotal: lines.reduce((a, l) => a + (l.kind === "overdue" ? l.amount : 0n), 0n),
    lines,
  };
}

/** Stellar Asset Contracts always use 7 decimals. */
export function formatAmount(v: bigint, symbol: string | null, lang: "en" | "pt" = "en"): string {
  const neg = v < 0n;
  const a = neg ? -v : v;
  const whole = a / 10_000_000n;
  let frac = (a % 10_000_000n).toString().padStart(7, "0").replace(/0+$/, "");
  if (frac.length < 2) frac = frac.padEnd(2, "0");
  const sep = lang === "pt" ? "," : ".";
  const group = lang === "pt" ? "." : ",";
  const w = whole.toString().replace(/\B(?=(\d{3})+(?!\d))/g, group);
  return `${neg ? "-" : ""}${w}${sep}${frac} ${symbol ?? (lang === "pt" ? "unidades" : "units")}`;
}

export function formatDate(sec: number, lang: "en" | "pt" = "en"): string {
  const d = new Date(sec * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  const time = `${p(d.getUTCHours())}:${p(d.getUTCMinutes())} UTC`;
  return lang === "pt"
    ? `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)}/${d.getUTCFullYear()} ${time}`
    : `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${time}`;
}

const T = {
  en: {
    title: "Agreement statement",
    contract: "Agreement",
    asOf: "Read from the chain",
    vendor: "Vendor",
    client: "Client",
    mediator: "Mediator",
    none: "none",
    notGenuine: "WARNING: this contract does not run the published paid-to-run code. Run `paid-to-run inspect` before relying on it.",
    proposedHead: "PROPOSED TERMS: the client hasn't accepted them, so nothing is owed yet.",
    receiptHead: (total: string) => `RECEIPT: every milestone was paid to the vendor in full (${total}). Every module is the client's for good.`,
    noticeHead: (owed: string) => `PAYMENT NOTICE: ${owed} is past due. The software restricts only the unpaid modules; data can always be read and exported.`,
    paidSoFar: (paid: string, total: string) => `Paid to the vendor so far: ${paid} of ${total}.`,
    milestone: (n: number, mod: string, amt: string) => `Milestone ${n} · ${mod} · ${amt}`,
    paid: "Paid in full to the vendor.",
    split: (paid: string, by: string) => `Closed by ${by}: ${paid} to the vendor, the rest back to the client.`,
    by: { both: "both parties", mediator: "the mediator's ruling", timeout: "the half split after an unresolved dispute" },
    splitLate: " The work was delivered late, so this milestone restricts nothing.",
    splitRestricts: (d: string, already: boolean) => (already ? ` The module has been read-only since ${d}; this milestone can't be paid any more.` : ` The module turns read-only on ${d}; this milestone can't be paid any more.`),
    reviewOver: " The review window of the recorded delivery is over: a deposit made now goes to the vendor without a new review.",
    refunded: "The deposit went back to the client.",
    overdue: (due: string, grace: string, readOnly: boolean) =>
      readOnly ? `OVERDUE since ${due}. The module has been read-only since ${grace}. Paying restores it at once.` : `OVERDUE since ${due}. Grace period until ${grace}, then the module turns read-only.`,
    upcoming: (due: string) => `Due on ${due}.`,
    vendorLate: (d: string) => `Not owed: the vendor didn't deliver by ${d}, so this milestone restricts nothing.`,
    awaiting: (d: string) => `Deposited. The vendor delivers by ${d}.`,
    refundable: (d: string) => `Deposited, but the vendor didn't deliver by ${d}: the client may take the deposit back.`,
    review: (d: string) => `Delivered and deposited. The client reviews until ${d}; if they say nothing, the vendor is paid.`,
    silence: (d: string) => `The review ended on ${d} with no dispute: the deposit is the vendor's (anyone can call release).`,
    disputed: (d: string, until: string, med: boolean) =>
      `Contested by the client on ${d}. ${med ? "The mediator rules, or both sign a split" : "Both sign a split"}; with no decision by ${until}, the deposit is split in half.`,
    proposed: (d: string) => `Proposed, due on ${d} once accepted.`,
    delivered: "Delivery sha256",
    check: "Anyone can check this statement against the chain",
    footer: "Generated by paid-to-run from the agreement's on-chain state. Dates in UTC.",
  },
  pt: {
    title: "Extrato do acordo",
    contract: "Acordo",
    asOf: "Lido da blockchain em",
    vendor: "Fornecedor",
    client: "Cliente",
    mediator: "Mediador",
    none: "nenhum",
    notGenuine: "ATENÇÃO: este contrato não roda o código publicado do paid-to-run. Rode `paid-to-run inspect` antes de confiar nele.",
    proposedHead: "TERMOS PROPOSTOS: o cliente ainda não aceitou, então nada é devido.",
    receiptHead: (total: string) => `QUITAÇÃO: todas as etapas foram pagas integralmente ao fornecedor (${total}). Todos os módulos são do cliente para sempre.`,
    noticeHead: (owed: string) => `AVISO DE PAGAMENTO: ${owed} em atraso. O software restringe só os módulos não pagos; os dados continuam podendo ser lidos e exportados.`,
    paidSoFar: (paid: string, total: string) => `Pago ao fornecedor até agora: ${paid} de ${total}.`,
    milestone: (n: number, mod: string, amt: string) => `Etapa ${n} · ${mod} · ${amt}`,
    paid: "Paga integralmente ao fornecedor.",
    split: (paid: string, by: string) => `Encerrada por ${by}: ${paid} ao fornecedor, o restante de volta ao cliente.`,
    by: { both: "acordo entre as partes", mediator: "decisão do mediador", timeout: "divisão pela metade após contestação sem solução" },
    splitLate: " O trabalho foi entregue com atraso, então esta etapa não restringe nada.",
    splitRestricts: (d: string, already: boolean) => (already ? ` O módulo está somente leitura desde ${d}; esta etapa não pode mais ser paga.` : ` O módulo fica somente leitura em ${d}; esta etapa não pode mais ser paga.`),
    reviewOver: " A janela de revisão da entrega registrada já acabou: um depósito feito agora vai para o fornecedor sem nova revisão.",
    refunded: "O depósito voltou para o cliente.",
    overdue: (due: string, grace: string, readOnly: boolean) =>
      readOnly ? `EM ATRASO desde ${due}. O módulo está somente leitura desde ${grace}. Pagar libera na hora.` : `EM ATRASO desde ${due}. Carência até ${grace}; depois o módulo fica somente leitura.`,
    upcoming: (due: string) => `Vence em ${due}.`,
    vendorLate: (d: string) => `Nada devido: o fornecedor não entregou até ${d}, então esta etapa não restringe nada.`,
    awaiting: (d: string) => `Depositada. O fornecedor entrega até ${d}.`,
    refundable: (d: string) => `Depositada, mas o fornecedor não entregou até ${d}: o cliente pode pegar o depósito de volta.`,
    review: (d: string) => `Entregue e depositada. O cliente revisa até ${d}; se não disser nada, o fornecedor recebe.`,
    silence: (d: string) => `A revisão terminou em ${d} sem contestação: o depósito é do fornecedor (qualquer um pode chamar release).`,
    disputed: (d: string, until: string, med: boolean) =>
      `Contestada pelo cliente em ${d}. ${med ? "O mediador decide, ou as partes assinam uma divisão" : "As partes assinam uma divisão"}; sem decisão até ${until}, o depósito é dividido pela metade.`,
    proposed: (d: string) => `Proposta, vence em ${d} depois do aceite.`,
    delivered: "sha256 da entrega",
    check: "Qualquer um pode conferir este extrato na blockchain",
    footer: "Gerado pelo paid-to-run a partir do estado do acordo na blockchain. Horários em UTC.",
  },
} as const;

/** Plain-text statement, ready to paste in an e-mail or a message. */
export function formatStatement(s: Statement, lang: "en" | "pt" = "en"): string {
  const t = T[lang];
  const amt = (v: bigint) => formatAmount(v, s.symbol, lang);
  const date = (v: number) => formatDate(v, lang);
  const out: string[] = [];
  out.push(`${t.title}`, "");
  out.push(`${t.contract}: ${s.contractId} (Stellar ${s.network})`);
  out.push(`${t.asOf}: ${date(s.asOf)}`);
  out.push(`${t.vendor}: ${s.vendor}`);
  out.push(`${t.client}: ${s.client}`);
  out.push(`${t.mediator}: ${s.mediator ?? t.none}`, "");
  if (!s.genuine) out.push(t.notGenuine, "");
  // A contract that isn't the published code gets no receipt and no notice: its answers prove nothing.
  if (!s.genuine) {
    /* warning above only */
  } else if (!s.accepted) out.push(t.proposedHead);
  else if (s.lines.every((l) => l.kind === "paid")) out.push(t.receiptHead(amt(s.total)));
  else if (s.overdueTotal > 0n) out.push(t.noticeHead(amt(s.overdueTotal)));
  if (s.accepted) out.push(t.paidSoFar(amt(s.paidTotal), amt(s.total)));
  out.push("");
  for (const l of s.lines) {
    out.push(t.milestone(l.index, l.module, amt(l.amount)));
    let text: string;
    switch (l.kind) {
      case "paid": text = t.paid; break;
      case "split":
        text = t.split(amt(l.paid), t.by[l.by ?? "both"]);
        if (l.by === "timeout") text += l.until ? t.splitRestricts(date(l.until), s.asOf > l.until) : t.splitLate;
        break;
      case "refunded": text = t.refunded; break;
      case "overdue": text = t.overdue(date(l.at), date(l.until), s.asOf > l.until) + (l.reviewOver ? t.reviewOver : ""); break;
      case "upcoming": text = t.upcoming(date(l.at)); break;
      case "vendor-late": text = t.vendorLate(date(l.at)); break;
      case "awaiting-delivery": text = t.awaiting(date(l.at)); break;
      case "refundable": text = t.refundable(date(l.at)); break;
      case "in-review": text = t.review(date(l.at)); break;
      case "accepted-by-silence": text = t.silence(date(l.at)); break;
      case "disputed": text = t.disputed(date(l.at), date(l.until), s.mediator !== null); break;
      case "proposed": text = t.proposed(date(l.at)); break;
    }
    out.push(`  ${text}`);
    if (l.deliverable) out.push(`  ${t.delivered}: ${l.deliverable}`);
    out.push("");
  }
  out.push(`${t.check}: https://stellar.expert/explorer/${s.network === "mainnet" ? "public" : "testnet"}/contract/${s.contractId}`);
  out.push(t.footer);
  return out.join("\n");
}
