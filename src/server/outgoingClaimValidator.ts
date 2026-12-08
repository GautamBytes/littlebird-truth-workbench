import type { DecisionKey } from "../shared/types.js";
import { splitClauses } from "./decisionExtractor.js";

export type ClaimMentionStance = "AFFIRMATIVE" | "NEGATION" | "CONDITIONAL" | "HISTORICAL_REFERENCE";

export type OutgoingDiscrepancyReason =
  | "CONTRADICTION"
  | "NEGATED"
  | "CONDITIONAL"
  | "AMBIGUOUS"
  | "UNLOCATABLE";

export interface OutgoingClaimMention {
  lineIndex: number;
  clause: string;
  raw: string;
  norm: string;
  stance: ClaimMentionStance;
}

export interface FullEmailClaimCheck {
  ok: boolean;
  reason?: OutgoingDiscrepancyReason;
  conflictLineIndex?: number;
  conflictingExcerpt?: string;
  detected: string[];
  mentions: OutgoingClaimMention[];
}

const ROLLOUT_TOPIC_CUES =
  /\b(roll\s*out|rolling\s+out|rolled\s+out|rollout|onboarding|launch(?:ing|ed)?|go[-\s]?live|provision(?:ing)?|deploy(?:ment|ing)?)\b/i;

const UNRELATED_EVENT_NOUNS =
  /\b(webinar|event|summit|conference|workshop|podcast|newsletter|dinner|happy\s+hour|offsite)\b/i;

const ROLLOUT_CORE_NOUNS =
  /\b(roll\s*out|rolling\s+out|rolled\s+out|rollout|onboarding|go[-\s]?live|provision(?:ing)?|deploy(?:ment|ing)?)\b/i;

const ROLLOUT_STATUS_BLOCK_CUES =
  /\b(cancel(?:led|ed|ing)?|postpon(?:ed|ing|e)|(?:is|are|now|currently|remains?|been|placed|put(?:ting)?)\s+(?:the\s+|our\s+|this\s+)?(?:(?:roll\s*out|rollout|onboarding|launch|go[-\s]?live|deployment)\s+)?on\s+hold|\bon\s+hold\b|paus(?:ed|ing|e)|delay(?:ed|ing)?\s+indefinitely|push(?:ed|ing)?\s+indefinitely|suspend(?:ed|ing)?|scrap(?:ped|ping)?|call(?:ed|ing)?\s+off|halted|abort(?:ed|ing)?|not\s+(?:going\s+ahead|proceeding|happening|launching|rolling\s*out)|no\s+longer\s+(?:rolling\s*out|launching|onboarding|going\s+live|happening|proceeding))\b/i;

const STATUS_UNBLOCKED_CUES =
  /\b(not\s+(?:cancel(?:led|ed)?|postponed|paused|on\s+hold|suspended)|no\s+longer\s+(?:cancel(?:led|ed)?|postponed|paused|on\s+hold|suspended)|off\s+hold|unpaused|reinstated)\b/i;

const ROLLOUT_STATUS_SENTINEL = "__rollout_status_blocked__";

const UNRELATED_DATE_TOPIC_CUES =
  /\b(invoice|billing|payment|webinar|signature\s+deadline|sign\s+before|signed\s+before|contract\s+deadline|q[1-4]\s+close|fiscal\s+quarter|side[-\s]?letter)\b/i;

const NEGATION_CUES =
  /\b(will\s+not|won't|cannot|can't|do\s+not|don't|did\s+not|didn't|not\s+(?:roll(?:ing)?\s*out|launch(?:ing)?|deploy(?:ing)?|provision(?:ing)?|confirmed|scheduled|happening|going\s+live|at|including|offering|be\s+rolling)|no\s+longer|unable\s+to|cancel(?:led|ed|ing)?|abort(?:ed|ing)?|off\s+the\s+table|ruled\s+out)\b/i;

const CONDITIONAL_CUES =
  /\b(if\s+(?!signed\s+before\b)|unless\s+|maybe|might|could\s+(?:roll|launch|do|be)|tentative(?:ly)?|pending\s+|hoping\s+to|assuming\s+|subject\s+to|not\s+sure|unclear|tbd|possibly|potentially)\b/i;

const CLAUSE_HISTORICAL_CUES =
  /\b(previously|originally|earlier(?:\s+this\s+\w+|\s+we|\s+rollout|\s+launch|\s+onboarding)?|used\s+to|prior\s+plan|formerly|last\s+week|initially|at\s+first|before\s+today|was\s+(?:temporarily|briefly|previously|originally|earlier)\s+(?:cancel(?:led|ed)?|postponed|paused|on\s+hold)|after\s+(?:an|the)\s+(?:earlier|previous|initial)\s+(?:rollout\s+|launch\s+)?(?:cancellation|pause|hold|postponement))\b/i;

const CURRENT_COMMITMENT_CUES =
  /\b(now\s+(?:confirmed|scheduled|targeting|moving|rolling)|is\s+now|are\s+now|currently\s+confirmed|confirmed\s+for)\b/i;

const SPAN_LOCAL_HISTORICAL_PREFIX =
  /(?:instead\s+of|rather\s+than|formerly|previously(?:\s+(?:(?:we|they|the\s+team)\s+)?(?:targeted|planned|scheduled|slated|discussed|set)(?:\s+(?:for|on))?)?|originally(?:\s+(?:(?:we|they|the\s+team)\s+)?(?:targeted|planned|scheduled|slated|discussed|set)(?:\s+(?:for|on))?)?|earlier(?:\s+(?:target|plan|date|window|rollout))?(?:\s+(?:of|on|for))?|unlike\s+(?:our\s+|the\s+)?(?:earlier|previous|original))\s+(?:a\s+|the\s+|our\s+)?$/i;

const SPAN_LOCAL_FROM_PREFIX =
  /(?:moved|pushed|shifted|changed|rescheduled|updated|slipped)\s+(?:the\s+(?:\w+\s+){0,3})?from\s+(?:a\s+|the\s+)?$/i;

const SPAN_LOCAL_NEGATION_PREFIX =
  /\b(?:not|no\s+longer|won't\s+roll\s*out\s+on|will\s+not\s+roll\s*out\s+on|cannot\s+roll\s*out\s+on)\s+(?:a\s+|the\s+|on\s+)?$/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function extractUniqueSpans(
  text: string,
  patterns: RegExp[],
  normalize: (raw: string) => string
): Array<{ raw: string; norm: string; start: number; end: number }> {
  const spans: Array<{ raw: string; norm: string; start: number; end: number }> = [];
  for (const pat of patterns) {
    const cloned = new RegExp(pat.source, pat.flags);
    for (const m of text.matchAll(cloned)) {
      if (m.index === undefined) continue;
      const start = m.index;
      const end = start + m[0].length;
      const overlaps = spans.some((s) => start < s.end && end > s.start);
      if (overlaps) continue;
      spans.push({ raw: m[0], norm: normalize(m[0]), start, end });
    }
  }
  spans.sort((a, b) => a.start - b.start);
  return spans;
}

function extractSpansForClaimKey(
  claimKey: DecisionKey,
  clause: string,
  isBoundLine: boolean
): Array<{ raw: string; norm: string; start: number; end: number }> {
  if (claimKey === "rollout_date") {
    const hasRolloutCue = ROLLOUT_TOPIC_CUES.test(clause);
    const hasUnrelatedCue = UNRELATED_DATE_TOPIC_CUES.test(clause);
    if (!hasRolloutCue) {
      // Unrelated dates (e.g. Friday invoice deadline, Tuesday webinar) outside rollout context are ignored!
      if (!isBoundLine || hasUnrelatedCue) return [];
    }
    return extractUniqueSpans(
      clause,
      [
        /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\b/gi,
        /\b(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2}\b/gi,
        /\b(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday)\b/gi
      ],
      (s) => s.trim().toLowerCase().replace(/\s+/g, " ")
    );
  }

  if (claimKey === "seat_price") {
    const patterns = isBoundLine
      ? [/\$\d+(?:\.\d{1,2})?\s*(?:\/|\s+per\s+)seat\b/gi, /\$\d+(?:\.\d{1,2})?\b/gi]
      : [/\$\d+(?:\.\d{1,2})?\s*(?:\/|\s+per\s+)seat\b/gi];
    return extractUniqueSpans(clause, patterns, (s) => {
      const num = s.match(/\$(\d+(?:\.\d{1,2})?)/)?.[1];
      return num ? `$${num}/seat` : s.trim().toLowerCase();
    });
  }

  if (claimKey === "seat_count") {
    return extractUniqueSpans(clause, [/\b\d{1,6}\s+(?:enterprise\s+)?seats?\b/gi], (s) => {
      const num = s.match(/\d+/)?.[0];
      return num ? `${num} seats` : s.trim().toLowerCase();
    });
  }

  if (claimKey === "side_letter_discount") {
    if (!isBoundLine && !/\b(discount|concession|side[-\s]?letter)\b/i.test(clause)) {
      return [];
    }
    return extractUniqueSpans(
      clause,
      [/\b\d{1,2}%\s*(?:side-letter\s+discount|discount|concession)?\b/gi],
      (s) => s.match(/\d{1,2}%/)?.[0]?.toLowerCase() ?? s.trim().toLowerCase()
    );
  }

  if (claimKey === "billing_terms") {
    return extractUniqueSpans(clause, [/\bNet[-\s]?\d{1,3}\b/gi], (s) =>
      s.replace(/\s+/, "-").trim().toLowerCase()
    );
  }

  return [];
}

function normalizeExpectedValue(claimKey: DecisionKey, expectedValue: string): string {
  const base = expectedValue.trim().toLowerCase().replace(/\s+/g, " ");
  if (claimKey === "seat_price") {
    return base.replace(/\s+per\s+seat/i, "/seat");
  }
  if (claimKey === "seat_count") {
    return base.replace(/\s+enterprise\s+/i, " ");
  }
  if (claimKey === "side_letter_discount") {
    return expectedValue.match(/\d{1,2}%/)?.[0]?.toLowerCase() ?? base;
  }
  if (claimKey === "billing_terms") {
    return base.replace(/\s+/, "-");
  }
  return base;
}

function classifyMentionStance(
  clause: string,
  span: { start: number; end: number },
  allSpansInClause: Array<{ start: number; end: number }>
): ClaimMentionStance {
  const prefix = clause.slice(Math.max(0, span.start - 70), span.start);
  const after = clause.slice(span.end);

  // 1. Span-local historical transitions: "moved from Friday, June 12 to Monday, June 15",
  // "instead of Friday, June 12", "previously planned for Thursday, June 11"
  if (SPAN_LOCAL_HISTORICAL_PREFIX.test(prefix)) {
    return "HISTORICAL_REFERENCE";
  }
  if (SPAN_LOCAL_FROM_PREFIX.test(prefix) && /\s+to\s+/i.test(after)) {
    return "HISTORICAL_REFERENCE";
  }
  if (
    /\bfrom\s+(?:a\s+|the\s+)?$/i.test(prefix) &&
    allSpansInClause.some((other) => other.start > span.end) &&
    /\s+to\s+/i.test(clause.slice(span.end, allSpansInClause.find((o) => o.start > span.end)!.start))
  ) {
    return "HISTORICAL_REFERENCE";
  }

  // 2. Clause-level purely historical reference (no current-tense commitment in the same clause)
  if (CLAUSE_HISTORICAL_CUES.test(clause) && !CURRENT_COMMITMENT_CUES.test(clause)) {
    return "HISTORICAL_REFERENCE";
  }

  // 3. Explicit negation (either clause-wide like "We will not roll out on Friday, June 12." or local prefix)
  if (SPAN_LOCAL_NEGATION_PREFIX.test(prefix) || NEGATION_CUES.test(clause)) {
    return "NEGATION";
  }

  // 4. Conditional / uncertain phrasing ("We might roll out on Friday, June 12 if security clears")
  if (CONDITIONAL_CUES.test(clause)) {
    return "CONDITIONAL";
  }

  return "AFFIRMATIVE";
}

/**
 * Validates what the FULL outgoing email actually asserts about a tracked claim across
 * ALL paragraphs (the bound paragraph AND any other paragraph making a claim on the same topic).
 *
 * - Distinguishes affirmative commitments from negations, conditions, and historical past-plan references.
 * - Ignores unrelated dates/numbers in other contexts (e.g., a Friday invoice deadline).
 * - Blocks approval when the confirmed claim is negated, contradicted anywhere in the email,
 *   left conditional/ambiguous, or missing an affirmative commitment.
 */
export function verifyFullEmailClaim(
  claimKey: DecisionKey,
  fullBody: string,
  boundLineIndex: number,
  expectedValue: string
): FullEmailClaimCheck {
  const paragraphs = fullBody.split("\n\n");
  const expectedNorm = normalizeExpectedValue(claimKey, expectedValue);
  const mentions: OutgoingClaimMention[] = [];

  for (let pIdx = 0; pIdx < paragraphs.length; pIdx++) {
    const para = paragraphs[pIdx]?.trim() ?? "";
    if (!para) continue;
    const isBoundLine = pIdx === boundLineIndex;

    for (const sentence of splitSentences(para)) {
      const subMatch = sentence.match(/^(?:Although|Even\s+though|While|After)\s+([^,]+),\s+(.+)$/i);
      const baseParts = subMatch ? [`${sentence.slice(0, sentence.indexOf(","))}`, subMatch[2]] : [sentence];
      const clauses = baseParts
        .flatMap((part) => part.split(/,\s+(?:and|so)\s+/i))
        .flatMap((part) => splitClauses(part))
        .map((c) => c.trim())
        .filter(Boolean);
      for (const clause of clauses) {
        const spans = extractSpansForClaimKey(claimKey, clause, isBoundLine);
        for (const sp of spans) {
          const stance = classifyMentionStance(clause, sp, spans);
          mentions.push({
            lineIndex: pIdx,
            clause,
            raw: sp.raw,
            norm: sp.norm,
            stance
          });
        }

        // Date-free rollout status check: catch "the rollout is canceled / postponed / on hold"
        // even when the clause contains NO date! Ignore unrelated events (e.g. webinar canceled)
        // and clearly historical rollout cancellations followed by the current confirmed plan.
        if (claimKey === "rollout_date" && spans.length === 0) {
          const isUnrelatedEvent =
            UNRELATED_EVENT_NOUNS.test(clause) && !ROLLOUT_CORE_NOUNS.test(clause);
          const isRolloutClause = ROLLOUT_TOPIC_CUES.test(clause) && !isUnrelatedEvent;
          if (
            isRolloutClause &&
            !STATUS_UNBLOCKED_CUES.test(clause) &&
            ROLLOUT_STATUS_BLOCK_CUES.test(clause)
          ) {
            const isHistorical =
              CLAUSE_HISTORICAL_CUES.test(clause) && !CURRENT_COMMITMENT_CUES.test(clause);
            const statusMatch = clause.match(ROLLOUT_STATUS_BLOCK_CUES)?.[0] ?? "canceled/on hold";
            mentions.push({
              lineIndex: pIdx,
              clause: sentence,
              raw: statusMatch,
              norm: ROLLOUT_STATUS_SENTINEL,
              stance: isHistorical ? "HISTORICAL_REFERENCE" : "NEGATION"
            });
          }
        }
      }
    }
  }

  const affirmativeMatches = mentions.filter(
    (m) => m.stance === "AFFIRMATIVE" && m.norm === expectedNorm
  );
  const affirmativeContradictions = mentions.filter(
    (m) => m.stance === "AFFIRMATIVE" && m.norm !== expectedNorm
  );
  const negatedExpected = mentions.filter(
    (m) =>
      m.stance === "NEGATION" &&
      (m.norm === expectedNorm || m.norm === ROLLOUT_STATUS_SENTINEL)
  );
  const conditionalMentions = mentions.filter((m) => m.stance === "CONDITIONAL");

  // 1. Explicit negation of the confirmed value anywhere in the email (e.g. "We will not roll out on Friday, June 12.")
  if (negatedExpected.length > 0) {
    const first = negatedExpected[0];
    return {
      ok: false,
      reason: "NEGATED",
      conflictLineIndex: first.lineIndex,
      conflictingExcerpt: first.clause,
      detected: Array.from(new Set(negatedExpected.map((m) => m.raw))),
      mentions
    };
  }

  // 2. Affirmative assertion of a different/contradictory value anywhere in the email
  if (affirmativeContradictions.length > 0) {
    const first = affirmativeContradictions[0];
    const isAmbiguous = affirmativeMatches.length > 0 || new Set(affirmativeContradictions.map((m) => m.norm)).size > 1;
    const detected = Array.from(
      new Set([
        ...affirmativeContradictions.map((m) => m.raw),
        ...affirmativeMatches.map((m) => m.raw)
      ])
    );
    return {
      ok: false,
      reason: isAmbiguous ? "AMBIGUOUS" : "CONTRADICTION",
      conflictLineIndex: first.lineIndex,
      conflictingExcerpt: first.clause,
      detected,
      mentions
    };
  }

  // 3. Conditional / uncertain phrasing on the tracked claim
  if (conditionalMentions.length > 0) {
    const first = conditionalMentions[0];
    return {
      ok: false,
      reason: "CONDITIONAL",
      conflictLineIndex: first.lineIndex,
      conflictingExcerpt: first.clause,
      detected: Array.from(new Set(conditionalMentions.map((m) => m.raw))),
      mentions
    };
  }

  // 4. Must make at least one clear affirmative commitment matching the confirmed value
  if (affirmativeMatches.length === 0) {
    const fallbackIdx = Math.min(boundLineIndex, Math.max(0, paragraphs.length - 1));
    return {
      ok: false,
      reason: "UNLOCATABLE",
      conflictLineIndex: fallbackIdx,
      conflictingExcerpt: paragraphs[boundLineIndex]?.trim() || "(bound paragraph removed)",
      detected: [],
      mentions
    };
  }

  return {
    ok: true,
    detected: Array.from(new Set(affirmativeMatches.map((m) => m.raw))),
    mentions
  };
}
