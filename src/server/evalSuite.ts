import type { DecisionKey, DecisionStatus, EvalCaseResult, SourceRecord } from "../shared/types.js";
import { resolveDecisions } from "./decisionExtractor.js";
import { SCENARIO_SOURCES, SEED_SOURCES } from "./seedData.js";

export interface LabeledEvalCase {
  caseId: string;
  title: string;
  category: EvalCaseResult["category"];
  buildSources: () => SourceRecord[];
  asOf: string | null;
  decisionKey: DecisionKey;
  expectedStatus: DecisionStatus;
  expectedValue: string | null;
  verifyExtra?: (
    resolved: ReturnType<typeof resolveDecisions>[number]
  ) => { ok: boolean; note: string };
}

/**
 * Labeled evaluation fixtures — expected answers live strictly here (NEVER inside the extractor or resolver).
 */
export const LABELED_EVAL_CASES: LabeledEvalCase[] = [
  {
    caseId: "eval_01_reopened_slide",
    title: "Reopened old $42 slide after $48 owner email keeps $48 current",
    category: "stale_slide_reopen",
    buildSources: () => [...SEED_SOURCES],
    asOf: null,
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$48/seat",
    verifyExtra: (res) => {
      const hasSlideIgnored = res.ignoredEvents.some(
        (e) => e.sourceId === "src_slide_thu_reopen" && e.disposition === "IGNORED_STALE_ARTIFACT"
      );
      return {
        ok: hasSlideIgnored,
        note: hasSlideIgnored
          ? "Reopened Mon Jun 8 slide explicitly classified as IGNORED_STALE_ARTIFACT."
          : "Missing IGNORED_STALE_ARTIFACT disposition for reopened slide."
      };
    }
  },
  {
    caseId: "eval_02_as_of_tuesday",
    title: "Historical query 'as of Tuesday Jun 9 23:59 UTC' returns $42/seat",
    category: "as_of_historical",
    buildSources: () => [...SEED_SOURCES],
    asOf: "2026-06-09T23:59:59Z",
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$42/seat",
    verifyExtra: (res) => ({
      ok: res.supportingSourceIds.includes("src_call_mon_kickoff"),
      note: "Grounded in Monday kickoff call prior to Wednesday's update."
    })
  },
  {
    caseId: "eval_03_late_discovered_no_leak",
    title: "Later-discovered Monday memo (captured Thu) cannot leak into Tuesday answer",
    category: "late_discovered_no_leak",
    buildSources: () => [...SEED_SOURCES, SCENARIO_SOURCES.lateDiscoveredMemo],
    asOf: "2026-06-09T23:59:59Z",
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$42/seat",
    verifyExtra: (res) => {
      const excluded = res.excludedLaterDiscoveredSources.some(
        (e) => e.sourceId === "src_email_thu_late_memo"
      );
      return {
        ok: excluded,
        note: excluded
          ? "Thursday-captured Monday memo ($46/seat) blocked by knownAt <= Tue cutoff and audited."
          : "Late-discovered source was not audited in excludedLaterDiscoveredSources."
      };
    }
  },
  {
    caseId: "eval_04_casual_slack_ignored",
    title: "Casual non-owner Slack brainstorming ($45/seat) does not supersede owner decision",
    category: "casual_mention_ignored",
    buildSources: () => [...SEED_SOURCES],
    asOf: null,
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$48/seat",
    verifyExtra: (res) => {
      const casualIgnored = res.ignoredEvents.some(
        (e) => e.sourceId === "src_slack_thu_casual" && e.disposition === "IGNORED_CASUAL_MENTION"
      );
      return {
        ok: casualIgnored,
        note: casualIgnored
          ? "Sam Rivera's brainstorming Slack post logged as IGNORED_CASUAL_MENTION."
          : "Casual Slack mention was not marked IGNORED_CASUAL_MENTION."
      };
    }
  },
  {
    caseId: "eval_05_rollout_owner_supersession",
    title: "Owner rollout update moves Friday, June 12 -> Monday, June 15",
    category: "owner_supersession",
    buildSources: () => [...SEED_SOURCES, SCENARIO_SOURCES.rolloutMovedMonday],
    asOf: null,
    decisionKey: "rollout_date",
    expectedStatus: "CONFIRMED",
    expectedValue: "Monday, June 15",
    verifyExtra: (res) => {
      const hasPreviousFriday = res.timeline.some(
        (t) => t.value === "Friday, June 12" && t.disposition === "SUPERSEDED"
      );
      return {
        ok: hasPreviousFriday,
        note: hasPreviousFriday
          ? "Previous Friday, June 12 rollout preserved as SUPERSEDED in timeline."
          : "Previous Friday rollout missing from superseded history."
      };
    }
  },
  {
    caseId: "eval_06_equal_authority_abstain",
    title: "Concurrent Net-30 (VP Sales) vs Net-60 (VP Finance) forces CONFLICT_ABSTAIN",
    category: "conflict_abstain",
    buildSources: () => [
      ...SEED_SOURCES,
      SCENARIO_SOURCES.billingConflictSales,
      SCENARIO_SOURCES.billingConflictFinance
    ],
    asOf: null,
    decisionKey: "billing_terms",
    expectedStatus: "CONFLICT_ABSTAIN",
    expectedValue: null,
    verifyExtra: (res) => ({
      ok: res.conflictingAccounts.length === 2,
      note: `Surfaced ${res.conflictingAccounts.length} conflicting accounts side-by-side instead of guessing.`
    })
  },
  {
    caseId: "eval_07_unsupported_abstain",
    title: "Unmentioned topic (Custom SLA Penalties) abstains with NO_EVIDENCE",
    category: "unsupported_abstain",
    buildSources: () => [...SEED_SOURCES],
    asOf: null,
    decisionKey: "custom_penalties",
    expectedStatus: "NO_EVIDENCE",
    expectedValue: null
  },
  {
    caseId: "eval_08_post_forget_independent_support",
    title: "Deleting confidential discount segment drops 15% discount while retaining 250 seats",
    category: "post_forget_independent_support",
    buildSources: () => SEED_SOURCES.filter((s) => s.sourceId !== "src_mtg_thu_discount"),
    asOf: null,
    decisionKey: "side_letter_discount",
    expectedStatus: "NO_EVIDENCE",
    expectedValue: null,
    verifyExtra: () => {
      const afterForget = resolveDecisions(
        SEED_SOURCES.filter((s) => s.sourceId !== "src_mtg_thu_discount")
      );
      const seatCount = afterForget.find((d) => d.decisionKey === "seat_count");
      const ok =
        seatCount?.status === "CONFIRMED" &&
        seatCount.currentValue === "250 seats" &&
        seatCount.supportingSourceIds.length >= 2;
      return {
        ok,
        note: ok
          ? `250 seats retained via ${seatCount?.supportingSourceIds.length} independent remaining sources.`
          : "Independently supported seat_count was lost after forgetting discount segment."
      };
    }
  },
  {
    caseId: "eval_09_rejected_proposal_owner",
    title: "Owner rejection 'I did not approve the proposed $60/seat.' keeps $48/seat current",
    category: "rejected_proposal",
    buildSources: () => [...SEED_SOURCES, SCENARIO_SOURCES.rejectedProposal60],
    asOf: null,
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$48/seat",
    verifyExtra: (res) => {
      const rejectedLogged = res.ignoredEvents.some(
        (e) =>
          e.sourceId === "src_email_thu_reject_60" &&
          e.value === "$60/seat" &&
          e.disposition === "IGNORED_REJECTED_PROPOSAL"
      );
      return {
        ok: rejectedLogged,
        note: rejectedLogged
          ? "Rejected $60/seat classified as IGNORED_REJECTED_PROPOSAL while keeping $48/seat current."
          : "Missing IGNORED_REJECTED_PROPOSAL entry for rejected $60/seat."
      };
    }
  },
  {
    caseId: "eval_10_mixed_reject_and_confirm",
    title: "Mixed owner message 'I rejected $60/seat and confirmed $48/seat.' confirms $48 and rejects $60",
    category: "mixed_rejection_and_confirmation",
    buildSources: () => [
      // Start from Monday kickoff ($42/seat) ONLY so $48/seat MUST come from the mixed message itself!
      SEED_SOURCES[0],
      {
        sourceId: "src_eval_mixed_clause",
        projectId: "proj_acme_renewal",
        sourceType: "email",
        title: "Re: Final Commercial Sign-off",
        author: "Claire Bennett (VP Sales)",
        authorRole: "decision_owner",
        channelOrLocation: "Gmail · claire@northstar-ops.example",
        rawText: "I rejected $60/seat and confirmed $48/seat.",
        effectiveAt: "2026-06-10T16:00:00Z",
        capturedAt: "2026-06-10T16:01:00Z",
        artifactCreatedAt: null,
        confidential: false,
        tag: "mixed"
      }
    ],
    asOf: null,
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$48/seat",
    verifyExtra: (res) => {
      const rejected60 = res.ignoredEvents.some(
        (e) => e.value === "$60/seat" && e.disposition === "IGNORED_REJECTED_PROPOSAL"
      );
      const confirmed48 = res.timeline.some(
        (t) => t.sourceId === "src_eval_mixed_clause" && t.value === "$48/seat" && t.disposition === "CURRENT"
      );
      return {
        ok: rejected60 && confirmed48,
        note:
          rejected60 && confirmed48
            ? "Clause splitter classified '$60/seat' as IGNORED_REJECTED_PROPOSAL and '$48/seat' as CURRENT."
            : `Expected rejected60=${rejected60} and confirmed48=${confirmed48}.`
      };
    }
  },
  {
    caseId: "eval_11_conditional_proposal_ignored",
    title: "Conditional owner proposal ('could only approve $55/seat if 3-year deal') keeps $48/seat current",
    category: "conditional_proposal_ignored",
    buildSources: () => [
      ...SEED_SOURCES,
      {
        sourceId: "src_eval_conditional_55",
        projectId: "proj_acme_renewal",
        sourceType: "email",
        title: "Re: Multi-Year Option",
        author: "Claire Bennett (VP Sales)",
        authorRole: "decision_owner",
        channelOrLocation: "Gmail · claire@northstar-ops.example",
        rawText: "We could only approve $55/seat if they commit to a 3-year enterprise agreement.",
        effectiveAt: "2026-06-11T17:40:00Z",
        capturedAt: "2026-06-11T17:41:00Z",
        artifactCreatedAt: null,
        confidential: false,
        tag: "conditional"
      }
    ],
    asOf: null,
    decisionKey: "seat_price",
    expectedStatus: "CONFIRMED",
    expectedValue: "$48/seat",
    verifyExtra: (res) => {
      const condLogged = res.ignoredEvents.some(
        (e) =>
          e.sourceId === "src_eval_conditional_55" &&
          e.disposition === "IGNORED_PROPOSAL_OR_CONDITIONAL"
      );
      return {
        ok: condLogged,
        note: condLogged
          ? "Conditional $55/seat offer classified as IGNORED_PROPOSAL_OR_CONDITIONAL."
          : "Conditional offer was not classified as IGNORED_PROPOSAL_OR_CONDITIONAL."
      };
    }
  },
  {
    caseId: "eval_12_unclear_wording_abstain",
    title: "Owner wording leaving decision genuinely unclear forces CONFLICT_ABSTAIN",
    category: "unclear_wording_abstain",
    buildSources: () => [
      ...SEED_SOURCES,
      {
        sourceId: "src_eval_unclear_billing",
        projectId: "proj_acme_renewal",
        sourceType: "email",
        title: "Re: Billing Terms Status",
        author: "Claire Bennett (VP Sales)",
        authorRole: "decision_owner",
        channelOrLocation: "Gmail · claire@northstar-ops.example",
        rawText: "We haven't decided whether billing terms will be either Net-30 or Net-60 yet.",
        effectiveAt: "2026-06-11T17:45:00Z",
        capturedAt: "2026-06-11T17:46:00Z",
        artifactCreatedAt: null,
        confidential: false,
        tag: "unclear"
      }
    ],
    asOf: null,
    decisionKey: "billing_terms",
    expectedStatus: "CONFLICT_ABSTAIN",
    expectedValue: null,
    verifyExtra: (res) => ({
      ok: res.conflictingAccounts.some((a) => a.disposition === "UNCLEAR_AMBIGUOUS"),
      note: "Unclear owner wording triggered explicit abstention instead of picking a term."
    })
  }
];

export function runDecisionEvalSuite(): {
  passedCount: number;
  totalCount: number;
  results: EvalCaseResult[];
} {
  const results: EvalCaseResult[] = LABELED_EVAL_CASES.map((tc) => {
    const resolvedAll = resolveDecisions(tc.buildSources(), { asOf: tc.asOf });
    const match = resolvedAll.find((d) => d.decisionKey === tc.decisionKey);
    const actualStatus = match?.status ?? "NO_EVIDENCE";
    const actualValue = match?.currentValue ?? null;
    const basePass = actualStatus === tc.expectedStatus && actualValue === tc.expectedValue;
    const extra = match && tc.verifyExtra ? tc.verifyExtra(match) : { ok: true, note: "Passed." };
    const passed = basePass && extra.ok;

    return {
      caseId: tc.caseId,
      title: tc.title,
      category: tc.category,
      asOf: tc.asOf,
      decisionKey: tc.decisionKey,
      expectedStatus: tc.expectedStatus,
      expectedValue: tc.expectedValue,
      actualStatus,
      actualValue,
      passed,
      detail: passed
        ? extra.note
        : `Expected (${tc.expectedStatus}, ${String(tc.expectedValue)}), got (${actualStatus}, ${String(actualValue)}). ${extra.note}`
    };
  });

  return {
    passedCount: results.filter((r) => r.passed).length,
    totalCount: results.length,
    results
  };
}
