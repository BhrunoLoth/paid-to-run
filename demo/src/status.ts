/** Plain-language status of a milestone, derived from what the contract returns. */
import { ASSET_CODE, disputePeriod } from "./config";
import { fmtAmount } from "./format";
import type { Milestone } from "./types";

export type Phase = "deposit" | "delivery" | "review" | "paid";

export interface MilestoneStatus {
  /** Short label, e.g. "In review". */
  label: string;
  tone: "neutral" | "info" | "warn" | "bad" | "good";
  /** Countdown target (unix secs) and what it counts to. */
  until?: number;
  untilLabel?: string;
  /** Which step of deposit → delivery → review → paid is current. */
  phase: Phase;
  closed: boolean;
}

/**
 * Mirrors `Milestone::review_ends` (lib.rs): paying late doesn't reopen a
 * review that already ran, so the deposit counts as made by the end of the
 * grace period at the latest.
 */
export function reviewEnds(m: Milestone): number {
  const paid = Math.min(m.depositedAt, m.terms.due + m.terms.grace);
  return Math.max(m.deliveredAt, paid) + m.terms.review;
}

/** Days a dispute may stay open before the half split: 30, or 60 when the terms name a mediator. */
export const disputeDays = (hasMediator: boolean) => disputePeriod(hasMediator) / 86_400;

export const forcedSplitLabel = (hasMediator: boolean) => `Split in half after ${disputeDays(hasMediator)} days (module read-only)`;

/** "Decided by the mediator: 200 PTRUSD to vendor, 100 back to client" */
export function mediatedLabel(m: Milestone): string {
  return `Decided by the mediator: ${fmtAmount(m.paid)} ${ASSET_CODE} to vendor, ${fmtAmount(m.terms.amount - m.paid)} back to client`;
}

/** `hasMediator`: the agreement names a mediator (the dispute period is then 60 days, not 30). */
export function milestoneStatus(m: Milestone, now: number, hasMediator = false): MilestoneStatus {
  const deposited = m.depositedAt !== 0;
  const delivered = m.deliveredAt !== 0;
  if (m.refunded) return { label: "Refunded to the client", tone: "neutral", phase: "paid", closed: true };
  if (m.released) {
    if (m.mediated) return { label: mediatedLabel(m), tone: m.paid === m.terms.amount ? "good" : "neutral", phase: "paid", closed: true };
    if (m.paid === m.terms.amount) return { label: "Paid to the vendor", tone: "good", phase: "paid", closed: true };
    if (m.splitByTimeout) return { label: forcedSplitLabel(hasMediator), tone: "bad", phase: "paid", closed: true };
    return { label: "Split by agreement (both signed)", tone: "neutral", phase: "paid", closed: true };
  }
  if (m.disputedAt) {
    return {
      label: hasMediator ? "Disputed: the mediator can decide" : "Disputed",
      tone: "bad",
      phase: "review",
      until: m.disputedAt + disputePeriod(hasMediator),
      untilLabel: "half-and-half split in",
      closed: false,
    };
  }
  if (deposited && delivered) {
    const end = reviewEnds(m);
    if (now < end) return { label: "In review", tone: "info", phase: "review", until: end, untilLabel: "review ends in", closed: false };
    return { label: "Review over, ready to release", tone: "good", phase: "review", closed: false };
  }
  if (deposited) {
    if (now <= m.terms.deliverBy)
      return { label: "Deposited, waiting for delivery", tone: "info", phase: "delivery", until: m.terms.deliverBy, untilLabel: "deliver within", closed: false };
    return { label: "Delivery deadline missed", tone: "bad", phase: "delivery", closed: false };
  }
  if (delivered) {
    if (now <= m.terms.due)
      return { label: "Delivered, waiting for deposit", tone: "info", phase: "deposit", until: m.terms.due, untilLabel: "deposit due in", closed: false };
    return { label: "Delivered, deposit overdue", tone: "warn", phase: "deposit", closed: false };
  }
  if (now <= m.terms.due)
    return { label: "Waiting for deposit", tone: "neutral", phase: "deposit", until: m.terms.due, untilLabel: "due in", closed: false };
  return { label: "Deposit overdue", tone: "warn", phase: "deposit", closed: false };
}

/** The one thing that moves this milestone forward, in the vendor's words. */
export function nextStep(m: Milestone, accepted: boolean, now: number, amount: string, hasMediator = false): string | null {
  if (!accepted) return "Next: the client accepts the terms. Until then nothing is restricted.";
  if (m.released || m.refunded) return null;
  const deposited = m.depositedAt !== 0;
  const delivered = m.deliveredAt !== 0;
  if (m.disputedAt) {
    const days = disputeDays(hasMediator);
    if (now >= m.disputedAt + disputePeriod(hasMediator))
      return `Next: ${days} days passed without a ${hasMediator ? "deal or a ruling" : "deal"}. Anyone can release: the deposit splits in half and the module stays read-only.`;
    if (hasMediator)
      return `Next: deliver a fix the client approves, agree a split both sign, or the mediator decides. Without a ruling, after ${days} days it splits in half and the module stays read-only.`;
    return `Next: deliver a fix the client approves, or agree a split both sign. After ${days} days without a deal it splits in half and the module stays read-only.`;
  }
  if (deposited && delivered) {
    if (now < reviewEnds(m)) return "Next: the client approves this delivery, or the review window ends in silence and you release the payment.";
    return "Next: release the payment. The review window ended without a dispute.";
  }
  if (deposited) {
    if (now <= m.terms.deliverBy) return "Next: deliver the work. Its sha256 goes on chain and the client reviews it.";
    return "Delivery deadline missed: deliver now, or the client may take the deposit back.";
  }
  if (delivered) return `Next: the client deposits ${amount}. The review starts then.`;
  return `Next: the client deposits ${amount} and you deliver, in either order.`;
}
