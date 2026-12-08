import type { FeedDraftItem, MockSentEmail, SourceRecord } from "../shared/types.js";

export const PROJECT_ID = "proj_acme_renewal";
export const PROJECT_NAME = "Acme Corp Q3 Enterprise Renewal";

export const AS_OF_DEFINITION =
  "Bitemporal knowledge cutoff: 'As of T' evaluates strictly what Littlebird knew at timestamp T (capturedAt <= T AND effectiveAt <= T). Sources discovered/captured after T cannot leak backward into an answer about T.";

/**
 * Initial unified client-renewal story fixtures (synthetic only — zero real customer data).
 * Timeline:
 *  - Mon Jun 8 09:00 UTC: Pitch deck v1 authored ($42/seat, 250 seats) — reopened Thu Jun 11 08:45!
 *  - Mon Jun 8 10:00 UTC: Kickoff call approves $42/seat, 250 seats, Friday, June 12 rollout.
 *  - Wed Jun 10 15:20 UTC: Decision owner Claire Bennett emails confirming $48/seat (superseding $42) & 250 seats & Friday, June 12 rollout.
 *  - Thu Jun 11 08:45 UTC: Old Mon Jun 8 slide mentioning $42/seat is reopened on screen (must NOT revert $48/seat!).
 *  - Thu Jun 11 09:15 UTC: Casual non-owner Slack brainstorming ($45/seat / Wednesday?) — must be ignored.
 *  - Thu Jun 11 14:18 UTC: Confidential meeting segment approving 15% side-letter discount (single-source) + reiterating 250 seats.
 *  - Thu Jun 11 15:00 UTC: Order Form Draft independently confirming 250 seats at $48/seat and Friday, June 12 rollout.
 */
export const SEED_SOURCES: SourceRecord[] = [
  {
    sourceId: "src_call_mon_kickoff",
    projectId: PROJECT_ID,
    sourceType: "meeting",
    title: "Acme Corp Renewal Kickoff Call",
    author: "Jordan Patel (AE)",
    authorRole: "participant",
    channelOrLocation: "Zoom (Bot-free transcript)",
    rawText:
      "Renewal kickoff call with Acme Corp for 250 seats. The deal desk call approved $42/seat as the initial Q3 enterprise rate and approved a Friday, June 12 rollout for workspace onboarding.",
    effectiveAt: "2026-06-08T10:00:00Z",
    capturedAt: "2026-06-08T10:30:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "pricing"
  },
  {
    sourceId: "src_email_wed_owner",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Re: Acme Corp Q3 Pricing Sign-off",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Gmail · claire@northstar-ops.example",
    rawText:
      "Following margin review on Acme Corp (250 seats), I am confirming the final renewal pricing at $48/seat. Please hold the Friday, June 12 rollout timeline unless security raises a blocker.",
    effectiveAt: "2026-06-10T15:20:00Z",
    capturedAt: "2026-06-10T15:21:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "pricing"
  },
  {
    sourceId: "src_slide_thu_reopen",
    projectId: PROJECT_ID,
    sourceType: "slide",
    title: "Acme_Renewal_Pitch_v1.key (Reopened Tab)",
    author: "Sales Enablement Deck",
    authorRole: "observer",
    channelOrLocation: "Active Window · Keynote Slide 4",
    rawText:
      "Acme Corp Enterprise Proposal (Slide deck created Mon Jun 8): Initial commercial model at $42/seat for 250 seats. Reopened for reference on Thu Jun 11.",
    effectiveAt: "2026-06-08T09:00:00Z",
    capturedAt: "2026-06-11T08:45:00Z",
    artifactCreatedAt: "2026-06-08T09:00:00Z",
    confidential: false,
    tag: "stale_artifact"
  },
  {
    sourceId: "src_slack_thu_casual",
    projectId: PROJECT_ID,
    sourceType: "chat",
    title: "#acme-renewal — Brainstorm thread",
    author: "Sam Rivera (Solutions Eng)",
    authorRole: "participant",
    channelOrLocation: "Slack · #acme-renewal",
    rawText:
      "Random thought — what if we floated $45/seat or maybe a Wednesday, June 17 rollout if they push back? Not confirmed, just brainstorming before we talk to legal.",
    effectiveAt: "2026-06-11T09:15:00Z",
    capturedAt: "2026-06-11T09:16:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "casual"
  },
  {
    sourceId: "src_mtg_thu_discount",
    projectId: PROJECT_ID,
    sourceType: "meeting",
    title: "Pricing Side-Channel Segment (14:18–14:24 UTC)",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Meet · Confidential Breakout",
    rawText:
      "Confidential breakout segment: Claire Bennett approved a confidential 15% side-letter discount for Acme Corp contingent on signature before June 30. Keep restricted until legal clears side-letter wording. Confirmed 250 seats remain unchanged.",
    effectiveAt: "2026-06-11T14:18:00Z",
    capturedAt: "2026-06-11T14:24:00Z",
    artifactCreatedAt: null,
    confidential: true,
    tag: "discount"
  },
  {
    sourceId: "src_doc_order_draft",
    projectId: PROJECT_ID,
    sourceType: "doc",
    title: "Acme_Corp_Q3_Order_Form_Draft.md",
    author: "Priya Nair (Legal)",
    authorRole: "participant",
    channelOrLocation: "Docs · Contracts/Acme-Q3",
    rawText:
      "Order Form Summary: Confirmed 250 seats at $48/seat for Acme Corp Q3 Enterprise Renewal. Target onboarding schedule confirmed for Friday, June 12 rollout. Billing terms pending final Finance and Legal sign-off.",
    effectiveAt: "2026-06-11T15:00:00Z",
    capturedAt: "2026-06-11T15:02:00Z",
    artifactCreatedAt: "2026-06-11T15:00:00Z",
    confidential: false,
    tag: "contract"
  }
];

/**
 * Scenario sources that can be injected live during the demo & tests to reproduce every edge case:
 */
export const SCENARIO_SOURCES = {
  /** Later-discovered Monday memo captured Thursday — MUST NOT leak into "as of Tuesday" knowledge! */
  lateDiscoveredMemo: {
    sourceId: "src_email_thu_late_memo",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Fwd: Monday Pricing Memo (Captured Late on Thu)",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Gmail · Forwarded Thread",
    rawText:
      "Forwarded Monday internal memo (originally written Mon Jun 8 16:00 UTC, captured Thu Jun 11 16:30 UTC): Approved interim $46/seat pricing memo before Wednesday's final $48/seat sign-off.",
    effectiveAt: "2026-06-08T16:00:00Z",
    capturedAt: "2026-06-11T16:30:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "late_discovered"
  } satisfies SourceRecord,

  /** Owner moves rollout Friday, June 12 -> Monday, June 15 (triggers Feed Approval Recheck!) */
  rolloutMovedMonday: {
    sourceId: "src_email_thu_rollout_monday",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Update: Acme Corp Rollout Moved to Monday, June 15",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Gmail · claire@northstar-ops.example",
    rawText:
      "Security review needs an extra 24 hours on SSO certificates. I am confirming we are moving the Acme Corp rollout to Monday, June 15.",
    effectiveAt: "2026-06-11T17:10:00Z",
    capturedAt: "2026-06-11T17:11:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "rollout"
  } satisfies SourceRecord,

  /** Unrelated noise update — MUST leave pending Feed approval cards green & unblocked! */
  unrelatedNoise: {
    sourceId: "src_slack_thu_noise",
    projectId: PROJECT_ID,
    sourceType: "chat",
    title: "#brand-assets — Webinar footer SVG",
    author: "Dana Cho (Design)",
    authorRole: "observer",
    channelOrLocation: "Slack · #brand-assets",
    rawText:
      "Uploaded the refreshed Acme Corp monochrome SVG logo for next month's customer webinar footer.",
    effectiveAt: "2026-06-11T17:15:00Z",
    capturedAt: "2026-06-11T17:16:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "noise"
  } satisfies SourceRecord,

  /** Equal-authority concurrent billing conflict — MUST force CONFLICT_ABSTAIN! */
  billingConflictSales: {
    sourceId: "src_email_thu_billing_sales",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Acme Billing Terms — Sales Approval",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Gmail · claire@northstar-ops.example",
    rawText: "For Acme Corp Q3 billing terms, I confirmed Net-30 payment terms with their procurement lead.",
    effectiveAt: "2026-06-11T17:20:00Z",
    capturedAt: "2026-06-11T17:21:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "billing_conflict"
  } satisfies SourceRecord,

  billingConflictFinance: {
    sourceId: "src_email_thu_billing_finance",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Acme Billing Terms — Finance Sign-off",
    author: "Marcus Chen (VP Finance)",
    authorRole: "co_owner",
    channelOrLocation: "Gmail · marcus@northstar-ops.example",
    rawText: "Finance sign-off on Acme Corp billing terms: we approved Net-60 payment terms to match their fiscal quarter.",
    effectiveAt: "2026-06-11T17:20:00Z",
    capturedAt: "2026-06-11T17:21:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "billing_conflict"
  } satisfies SourceRecord,

  /** Owner explicitly rejects proposed $60/seat — MUST keep confirmed $48/seat current! */
  rejectedProposal60: {
    sourceId: "src_email_thu_reject_60",
    projectId: PROJECT_ID,
    sourceType: "email",
    title: "Re: Proposed $60/seat Counter-Offer",
    author: "Claire Bennett (VP Sales)",
    authorRole: "decision_owner",
    channelOrLocation: "Gmail · claire@northstar-ops.example",
    rawText: "I did not approve the proposed $60/seat.",
    effectiveAt: "2026-06-11T17:30:00Z",
    capturedAt: "2026-06-11T17:31:00Z",
    artifactCreatedAt: null,
    confidential: false,
    tag: "rejection"
  } satisfies SourceRecord
};

export const ROLLOUT_DRAFT_LINES = [
  "Hi Elena,",
  "Thanks again for the thorough kickoff session with your engineering and procurement team.",
  "We are aligned on 250 seats at $48/seat for the Acme Corp Q3 enterprise renewal.",
  "Our onboarding team is confirmed for a Friday, June 12 rollout with full workspace provisioning.",
  "Reply here if you want us to circulate the final signature packet today. — Jordan"
];

export const DISCOUNT_DRAFT_LINES = [
  "Hi Elena,",
  "Following up privately on our commercial terms for the Acme Corp Q3 renewal.",
  "As discussed in our pricing breakout, we can include a confidential 15% side-letter discount if signed before June 30.",
  "All 250 seats remain billed at the $48/seat enterprise list rate on the main order form.",
  "Let me know once legal clears the side-letter language. — Jordan"
];

export function buildSeedFeedDrafts(): Omit<FeedDraftItem, "liveIssues">[] {
  const rolloutBody = ROLLOUT_DRAFT_LINES.join("\n\n");
  const discountBody = DISCOUNT_DRAFT_LINES.join("\n\n");

  return [
    {
      draftId: "draft_rollout_client",
      projectId: PROJECT_ID,
      recipientName: "Elena Rostova (Acme Corp)",
      toEmail: "elena.rostova@acmecorp.example",
      subject: "Acme Corp Q3 Renewal — Confirmed Pricing & Rollout Timeline",
      whyPrepared:
        "Prepared automatically after Claire Bennett confirmed $48/seat and Legal posted the Q3 order draft.",
      originalBody: rolloutBody,
      currentBody: rolloutBody,
      status: "READY",
      claimBindings: [
        {
          claimKey: "seat_price",
          label: "Seat Price",
          boundValue: "$48/seat",
          boundVersionId: "seat_price:src_email_wed_owner:$48/seat",
          boundLineIndex: 2,
          originalLineText: ROLLOUT_DRAFT_LINES[2],
          boundSourceIds: ["src_email_wed_owner", "src_doc_order_draft"]
        },
        {
          claimKey: "seat_count",
          label: "Seat Count",
          boundValue: "250 seats",
          boundVersionId: "seat_count:src_doc_order_draft:250 seats",
          boundLineIndex: 2,
          originalLineText: ROLLOUT_DRAFT_LINES[2],
          boundSourceIds: ["src_call_mon_kickoff", "src_email_wed_owner", "src_doc_order_draft"]
        },
        {
          claimKey: "rollout_date",
          label: "Rollout Date",
          boundValue: "Friday, June 12",
          boundVersionId: "rollout_date:src_email_wed_owner:Friday, June 12",
          boundLineIndex: 3,
          originalLineText: ROLLOUT_DRAFT_LINES[3],
          boundSourceIds: ["src_call_mon_kickoff", "src_email_wed_owner", "src_doc_order_draft"]
        }
      ],
      sentAt: null,
      sentEmailId: null,
      updatedAt: "2026-06-11T15:30:00Z"
    },
    {
      draftId: "draft_discount_followup",
      projectId: PROJECT_ID,
      recipientName: "Elena Rostova (Acme Corp)",
      toEmail: "elena.rostova@acmecorp.example",
      subject: "Acme Corp Q3 — Side-Letter Concession Terms",
      whyPrepared:
        "Prepared after the 14:18 UTC pricing side-channel breakout approved a confidential 15% side-letter discount.",
      originalBody: discountBody,
      currentBody: discountBody,
      status: "READY",
      claimBindings: [
        {
          claimKey: "side_letter_discount",
          label: "Side-Letter Discount",
          boundValue: "15% side-letter discount",
          boundVersionId: "side_letter_discount:src_mtg_thu_discount:15% side-letter discount",
          boundLineIndex: 2,
          originalLineText: DISCOUNT_DRAFT_LINES[2],
          boundSourceIds: ["src_mtg_thu_discount"]
        },
        {
          claimKey: "seat_price",
          label: "Seat Price",
          boundValue: "$48/seat",
          boundVersionId: "seat_price:src_email_wed_owner:$48/seat",
          boundLineIndex: 3,
          originalLineText: DISCOUNT_DRAFT_LINES[3],
          boundSourceIds: ["src_email_wed_owner", "src_doc_order_draft"]
        }
      ],
      sentAt: null,
      sentEmailId: null,
      updatedAt: "2026-06-11T15:35:00Z"
    }
  ];
}

/**
 * One external email was ALREADY sent prior to Forget Preview — proves honest disclosure
 * that deleting Littlebird memory cannot recall delivered mail from external inboxes.
 */
export const SEED_MOCK_SENT_EMAILS: MockSentEmail[] = [
  {
    sentId: "sent_ext_midweek_report",
    projectId: PROJECT_ID,
    draftId: null,
    toEmail: "exec-sponsor@acmecorp.example",
    subject: "Acme Corp Q3 Renewal — Mid-Week Executive Summary (Already Sent)",
    body: "Mid-week executive status sent Thu 14:40 UTC: 250 enterprise seats at $48/seat, including reference to the 15% side-letter concession discussed in the 14:18 UTC breakout.",
    sentAt: "2026-06-11T14:40:00Z",
    sourceIds: ["src_email_wed_owner", "src_mtg_thu_discount"],
    isExternalImmutable: true
  }
];
