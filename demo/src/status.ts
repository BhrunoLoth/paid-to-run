/** Plain-language status of a milestone, derived from what the contract returns. */
import { DISPUTE_PERIOD } from "./config";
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

export function reviewEnds(m: Milestone): number {
  return Math.max(m.deliveredAt, m.depositedAt) + m.terms.review;
}

export function milestoneStatus(m: Milestone, now: number): MilestoneStatus {
  const deposited = m.depositedAt !== 0;
  const delivered = m.deliveredAt !== 0;
  if (m.refunded) return { label: "Refunded to the client", tone: "neutral", phase: "paid", closed: true };
  if (m.released) {
    if (m.paid === m.terms.amount) return { label: "Paid to the vendor", tone: "good", phase: "paid", closed: true };
    return { label: "Split and closed", tone: "neutral", phase: "paid", closed: true };
  }
  if (m.disputedAt) {
    return {
      label: "Disputed",
      tone: "bad",
      phase: "review",
      until: m.disputedAt + DISPUTE_PERIOD,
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
