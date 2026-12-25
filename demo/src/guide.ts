/**
 * The guided tour: one card that says what to do next and points at the button.
 *
 * It isn't a fixed slideshow. Each step is read from the agreement itself, so
 * the tour advances when the chain confirms the action (on testnet or in the
 * mock), and it picks up where the agreement is after a reload.
 */
import { ASSET_CODE, CONGRESS_AGREEMENT, REPO_URL, disputePeriod } from "./config";
import { esc, fmtAmount } from "./format";
import { LATE_SPLIT, disputeDays, reviewEnds } from "./status";
import type { Milestone, Snapshot } from "./types";
import { icon } from "./views";

export interface GuideStep {
  id: string;
  /** Position in the tour, 1-based; 0 for the closing card. */
  n: number;
  title: string;
  /** Trusted HTML built here; values from the chain are escaped. */
  body: string;
  /** CSS selector of the element to point at, if any. */
  target: string | null;
  /** Where that element is, in words (trusted HTML). */
  hint?: string;
  /** Where to go from here; each opens in a new tab. */
  links?: { href: string; label: string }[];
}

export interface GuideInput {
  snap: Snapshot | null;
  /** Chain time, unix seconds. */
  now: number;
  mock: boolean;
  /** The agreement was opened by ID: this browser can't sign for it. */
  foreign: boolean;
  /** Setup is running (creating accounts, the token and the agreement). */
  settingUp: boolean;
}

export const GUIDE_STEPS = 11;

const INV = 0; // inventory: due in minutes, so it can fall to read-only during the demo
const REP = 1; // reports: paid and approved first, so it becomes the client's for good

const cd = (until: number) => `<span class="cd" data-until="${until}"></span>`;
const amt = (m: Milestone) => `${fmtAmount(m.terms.amount)} ${ASSET_CODE}`;
const act = (a: string, i?: number) => `[data-act="${a}"]${i === undefined ? "" : `[data-index="${i}"]`}`;

/** The next thing to do, or null when the tour has nothing to say (an agreement opened by ID). */
export function guideStep(g: GuideInput): GuideStep | null {
  const s = g.snap;
  if (g.foreign) return null;
  if (!s) {
    return {
      id: "create",
      n: 1,
      title: g.settingUp ? "Creating the agreement…" : "Create a demo agreement",
      body: g.mock
        ? "A vendor (Northwind Studio) and a client (Aurora Joias) get an agreement with two milestones. Here the contract's rules run in this page, with a clock you can speed up."
        : "This creates fresh testnet accounts, a demo dollar token and the agreement contract, in about 20 seconds. Every step is a real Stellar transaction.",
      target: g.settingUp ? null : `#overlay ${act("setup")}`,
    };
  }
  // The tour knows the demo's own two modules; any other agreement gets no tour.
  if (s.modules[INV] !== "inventory" || s.modules[REP] !== "reports") return null;
  const inv = s.milestones[INV];
  const rep = s.milestones[REP];
  const invAccess = s.access.inventory;
  const hasMed = !!s.parties.mediator;

  if (!s.accepted) {
    // The contract refuses terms whose due date and grace have already passed.
    if (s.milestones.some((m) => m.terms.due + m.terms.grace < g.now)) {
      return {
        id: "expired",
        n: 2,
        title: "These terms ran out before the client accepted",
        body: "The demo's clocks are short on purpose, and a due date with its grace has already passed. The contract refuses such terms (<code>TermsExpired</code>), so nobody can be made to sign a deal that starts overdue. Let the vendor propose them again.",
        target: `#client ${act("repropose")}`,
        hint: `Click <b>Propose the terms again</b> in the client's agreement card${g.mock ? "" : ": about 20 seconds"}.`,
      };
    }
    return {
      id: "accept",
      n: 2,
      title: "The client accepts the terms",
      body: `On the left, the vendor proposed two milestones: <b>inventory</b> (${amt(inv)}) and <b>reports</b> (${amt(rep)}). On the right, the client signs them${
        hasMed ? ", and the mediator both sides named" : ""
      }. First the seal checks that the contract runs the published paid-to-run code, then the terms are listed in plain words. After this, nobody can change them, not even the vendor.`,
      target: `#client ${act("accept")}`,
      // The due dates are fixed at deployment, so the demo's short clocks already run while the client reads.
      hint: `Click <b>Accept terms</b> in the client's agreement card. The demo's timers are short and already running: Inventory is due in ${cd(inv.terms.due)}, and the terms can be accepted for ${cd(inv.terms.due + inv.terms.grace)}.`,
    };
  }

  // Part one: pay Reports and approve it, so it becomes the client's for good.
  if (!rep.released && !rep.refunded && !rep.disputedAt) {
    if (!rep.depositedAt) {
      return {
        id: "deposit-reports",
        n: 3,
        title: "The client pays for Reports",
        body: `The ${amt(rep)} go into the contract, not to the vendor. The vendor sees the money is committed, and the client keeps it safe until the work is reviewed.`,
        target: `#client ${act("deposit", REP)}`,
        hint: `Click <b>Deposit ${fmtAmount(rep.terms.amount)}</b> in the client's agreement card.`,
      };
    }
    if (!rep.deliveredAt) {
      return {
        id: "deliver-reports",
        n: 4,
        title: "The vendor delivers Reports",
        body: "The vendor records the hash of exactly what it delivered (a build, a release, a document). The client's review window starts now.",
        target: `#vendor ${act("deliver", REP)}`,
        hint: "Click <b>Deliver</b> in the vendor's reports milestone.",
      };
    }
    return {
      id: "approve-reports",
      n: 5,
      title: "The client approves the delivery",
      body: `Approving that exact hash releases the ${amt(rep)} to the vendor. Every milestone of the module is then paid, so watch the Sales report card in the client's software.`,
      target: `#client ${act("approve", REP)}`,
      hint: "Click <b>Approve delivery</b> in the client's agreement card.",
    };
  }

  // Part two: leave Inventory unpaid and watch the software restrict itself.
  if (!inv.depositedAt && !inv.released && !inv.refunded) {
    const flip = invAccess?.until ? ` in ${cd(invAccess.until)}` : "";
    const speed = g.mock ? " To skip the wait, speed up the clock at the top (×60 or +1m)." : "";
    if (invAccess?.state === "Grace") {
      return {
        id: "grace",
        n: 7,
        title: "Grace: it still works, with a warning",
        body: `Inventory's payment is late. The software keeps working and shows a warning, so the client has time to pay. Read-only${flip}.${speed}`,
        target: "#mod-inventory",
        hint: g.mock ? "Nothing to click: speed up the clock, or just wait." : "Nothing to click: just wait.",
      };
    }
    if (invAccess?.state === "ReadOnly") {
      return {
        id: "pay-inventory",
        n: 8,
        title: "Read-only: nothing is deleted. Now pay it",
        body: `Editing inventory is locked, but viewing and Export CSV still work, and no data was touched. Nobody switched anything off: the software asked the contract. Deposit the ${amt(inv)} and editing comes back.`,
        target: `#client ${act("deposit", INV)}`,
        hint: `Click <b>Deposit ${fmtAmount(inv.terms.amount)}</b> in the client's agreement card.`,
      };
    }
    return {
      id: "wait",
      n: 6,
      title: rep.released && rep.paid === rep.terms.amount ? "Reports is yours for good. Now don't pay Inventory" : "Now don't pay Inventory",
      body: `${
        rep.released && rep.paid === rep.terms.amount ? "The Sales report module is <b>Perpetual</b>: this agreement can never restrict it again. " : ""
      }Leave Inventory unpaid and watch its module in the client's software: it goes to grace${flip}, then read-only. You can still edit items until then.${speed}`,
      target: "#mod-inventory",
      hint: g.mock ? "Nothing to click: speed up the clock, or just wait." : "Nothing to click: just wait. You can edit an item meanwhile.",
    };
  }

  // Part three: a disagreement, settled by the mediator.
  if (!inv.released && !inv.refunded) {
    if (!inv.deliveredAt) {
      return {
        id: "deliver-inventory",
        n: 9,
        title: "Paid: editing is back. Now a disagreement",
        body: "Inventory is active again. Let the vendor deliver it, and then the client will say the work isn't what was agreed.",
        target: `#vendor ${act("deliver", INV)}`,
        hint: "Click <b>Deliver</b> in the vendor's inventory milestone.",
      };
    }
    if (!inv.disputedAt) {
      // Nobody disputed inside the review window: silence pays the vendor.
      if (g.now >= reviewEnds(inv)) {
        return {
          id: "silence",
          n: 10,
          title: "The review window ended in silence",
          body: `Nobody disputed the delivery in time, so the ${amt(inv)} are the vendor's: a client who goes quiet can't hold the payment. Anyone can send the release.`,
          target: act("release", INV),
          hint: "Click <b>Release payment</b> in the vendor's inventory milestone.",
        };
      }
      return {
        id: "dispute",
        n: 10,
        title: "The client disputes the delivery",
        body: `A dispute inside the review window stops silence from paying the vendor.${
          g.mock ? "" : ` This milestone's window is short in the demo, ${cd(reviewEnds(inv))} left, so do it now.`
        } The money stays in the contract until someone settles it.`,
        target: `#client ${act("dispute", INV)}`,
        hint: "Click <b>Dispute</b> in the client's agreement card.",
      };
    }
    // Nobody settled or ruled inside the dispute period: the same release call now splits the deposit in half.
    if (g.now >= inv.disputedAt + disputePeriod(hasMed)) {
      return {
        id: "forced-split",
        n: 11,
        title: `${hasMed ? "No ruling" : "No deal"} in ${disputeDays(hasMed)} days: the deposit splits in half`,
        body: `Nobody settled this dispute${
          hasMed ? " and the mediator never ruled" : ""
        }, so the contract ends it by itself: anyone can send the split. Half of the ${amt(inv)} goes to the vendor, half back to the client${
          // Half paid leaves the module read-only only for work delivered on time (lib.rs, `access`).
          inv.onTime ? ", and the module turns read-only, because half paid is not paid." : `. ${LATE_SPLIT}`
        } Nobody can sit on the money.`,
        target: act("release", INV),
        hint: "Click <b>Split in half</b> in the vendor's inventory milestone.",
      };
    }
    return hasMed
      ? {
          id: "mediate",
          n: 11,
          title: "The mediator decides",
          body: `The mediator both sides named looks at what was asked and what was delivered, and splits the ${amt(inv)} any way. ${
            inv.onTime
              ? "The ruling unlocks the module. With no ruling, after 60 days it would split in half and the module would turn read-only, so nobody can sit on the money."
              : `With no ruling, after 60 days it would split in half, so nobody can sit on the money. ${LATE_SPLIT}`
          }`,
          target: act("mediate", INV),
          hint: "Click <b>Mediator decides…</b> in the mediator's panel, and pick a split.",
        }
      : {
          id: "settle",
          n: 11,
          title: "Both sides settle",
          body: `This agreement names no mediator, so vendor and client sign one split of the ${amt(inv)} together. With no deal, after 30 days it splits in half${
            inv.onTime ? " and the module turns read-only." : `. ${LATE_SPLIT}`
          }`,
          target: `#vendor ${act("settle", INV)}`,
          hint: "Click <b>Split by agreement</b> in the vendor's inventory milestone.",
        };
  }

  return {
    id: "done",
    n: 0,
    title: "That's the whole deal",
    body: `Money waited in the contract, the client approved what it reviewed, and an unpaid module fell to read-only without losing data. ${ending(inv, hasMed)} Every step is in the activity list below${
      g.mock ? "" : ", with links to stellar.expert"
    }. The vendor's real software asks the same question with one SDK call: <code>access(module)</code>.`,
    target: null,
    links: [
      { href: REPO_URL, label: "Source and README on GitHub" },
      { href: `?id=${CONGRESS_AGREEMENT}`, label: "The real case, replayed on testnet" },
    ],
  };
}

/** How Inventory's milestone ended, in one sentence. */
function ending(m: Milestone, hasMed: boolean): string {
  if (m.refunded) return "Inventory's deposit went back to the client.";
  if (m.mediated) return "The dispute ended with the mediator's ruling instead of a lawsuit.";
  if (m.splitByTimeout)
    return `Nobody settled the dispute, so after ${hasMed ? 60 : 30} days it split in half${
      m.onTime ? " and the module turned read-only: half paid is not paid." : ". The delivery was late, so the module stayed unrestricted."
    }`;
  if (m.disputedAt) return "The dispute ended with a split both sides signed.";
  return "Inventory was paid to the vendor.";
}

/** The card's HTML. */
export function guideCard(step: GuideStep, busyLabel: string | null): string {
  const dots = Array.from({ length: GUIDE_STEPS }, (_, i) => {
    const k = i + 1;
    const cls = step.n === 0 || k < step.n ? "done" : k === step.n ? "now" : "";
    return `<i class="${cls}"></i>`;
  }).join("");
  return `<div class="guide-card" role="region" aria-label="Guided tour">
    <div class="guide-top">
      <span class="guide-step">${step.n ? `Step ${step.n} of ${GUIDE_STEPS}` : "Tour complete"}</span>
      <button class="guide-x" data-guide="hide" title="Hide the tour (bring it back with Guide at the top)">Hide</button>
    </div>
    <div class="guide-dots" aria-hidden="true">${dots}</div>
    <h3>${esc(step.title)}</h3>
    <p>${step.body}</p>
    ${busyLabel ? `<p class="guide-busy"><span class="spin"></span>${esc(busyLabel)}: the tour moves on when the chain confirms.</p>` : ""}
    ${
      step.hint
        ? // Only on one column (style.css), where what the card rings is out of sight below it: a button to click, or a module to watch.
          `<p class="guide-hint">${step.hint}${
            step.target ? ` <button class="btn small guide-go" data-guide="go">${step.target.startsWith("#mod-") ? "Show the module" : "Show me"}</button>` : ""
          }</p>`
        : ""
    }
    ${step.links ? `<p class="guide-links">${step.links.map((l) => `<a class="ext" href="${esc(l.href)}" target="_blank" rel="noopener">${esc(l.label)}${icon.out}</a>`).join("")}</p>` : ""}
  </div>`;
}
