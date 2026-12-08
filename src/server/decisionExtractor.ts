import type {
  CandidateKind,
  DecisionKey,
  DecisionVersionEntry,
  ExcludedSourceNote,
  ExtractedCandidate,
  ResolvedDecision,
  SourceRecord
} from "../shared/types.js";

export const DECISION_METADATA: Array<{ key: DecisionKey; label: string }> = [
  { key: "seat_price", label: "Seat Price" },
  { key: "rollout_date", label: "Rollout Date" },
  { key: "seat_count", label: "Seat Count" },
  { key: "side_letter_discount", label: "Confidential Side-Letter Discount" },
  { key: "billing_terms", label: "Billing Terms" },
  { key: "custom_penalties", label: "Custom SLA Penalties" }
];

const REJECTION_CUES =
  /\b(did\s+not\s+approve|didn't\s+approve|do\s+not\s+approve|don't\s+approve|not\s+approv(?:ed|ing)|did\s+not\s+confirm|didn't\s+confirm|not\s+confirm(?:ed|ing)|reject(?:ed|ing|s)?|declin(?:ed|ing|e|s)?|veto(?:ed|ing|es)?|turn(?:ed|ing)?\s+down|cannot\s+approve|can't\s+approve|won't\s+approve|will\s+not\s+approve|refus(?:ed|ing|e|s)?|ruled\s+out|rescind(?:ed|ing)?|withdr(?:ew|awn|aw)|not\s+going\s+with|not\s+accepting|nix(?:ed)?)\b/i;

const UNCLEAR_CUES =
  /\b(haven't\s+decided|have\s+not\s+decided|not\s+decided|still\s+deciding|undecided|unclear|unsure|not\s+sure|torn\s+between|could\s+go\s+either\s+way|either\b.*\bor\b|tbd|open\s+question|pending\s+final\s+decision|revisiting\s+whether|need\s+to\s+revisit)\b/i;

const CASUAL_CUES =
  /\b(random\s+thought|what\s+if|maybe|just\s+brainstorming|floated|heard\s+we\s+might|spitballing)\b/i;

const CONDITIONAL_MODAL_CUES =
  /\b(would\s+(?:only\s+)?(?:approve|confirm|accept|consider|do)|could\s+(?:only\s+)?(?:approve|confirm|accept|consider|do|we)|might\s+(?:approve|confirm|do|work|be)|may\s+(?:approve|confirm)|only\s+if\b|subject\s+to\s+(?:board|finance|legal|cfo|vp)\s+approval)\b/i;

const PROPOSAL_OR_CONDITIONAL_CUES =
  /\b(propos(?:ed|al|ing|e)|suggest(?:ed|ing|s)?|pitch(?:ed|ing)?|if\s+(?:they|we|legal|finance|procurement)|assuming\s+|provided\s+that|pending\s+(?:approval|sign-off|review))\b/i;

const AFFIRMATIVE_CONFIRMATION_CUES =
  /\b(approved|approving|confirmed|confirming|finalized|finalizing|signed\s+off|sign-off|agreed\s+on|moving\s+the\s+.*\s+rollout|hold\s+the\s+.*\s+timeline|scheduled\s+for|target\s+onboarding\s+schedule\s+confirmed)\b/i;

function splitSentences(text: string): string[] {
  return text
    .split(/(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Splits a sentence into semantic clauses so mixed messages such as
 * "I rejected $60/seat and confirmed $48/seat." classify each candidate
 * strictly from the clause that contains it.
 */
export function splitClauses(sentence: string): string[] {
  const parts = sentence
    .split(
      /\s*;\s*|\s+—\s+|\s+-\s+|\s*,?\s+(?:but|however|whereas|although)\s+|\s+and\s+(?=(?:i|we|they|he|she|claire|marcus|finance|legal|the\s+\w+\s+)?(?:approved|approving|approve|confirmed|confirming|confirm|rejected|rejecting|reject|declined|declining|decline|vetoed|did\s+not|didn't|do\s+not|don't|cannot|can't|won't|will\s+not|agreed|finalized|proposed|suggested|moving|hold|maybe|still\s+deciding|haven't\s+decided)\b)/i
    )
    .map((c) => c.trim())
    .filter(Boolean);
  return parts.length > 0 ? parts : [sentence];
}

function senderAuthorityRank(role: SourceRecord["authorRole"]): number {
  if (role === "decision_owner" || role === "co_owner") return 3;
  if (role === "participant") return 2;
  return 1;
}

function classifyClause(
  source: SourceRecord,
  clause: string,
  fullSentence: string
): {
  kind: CandidateKind;
  authorityRank: number;
} {
  // 1. Reopened historical artifact: slide or stale reopened document never supersedes live confirmations
  const isReopenedOldArtifact =
    (source.sourceType === "slide" || source.sourceType === "doc") &&
    source.artifactCreatedAt !== null &&
    Date.parse(source.capturedAt) - Date.parse(source.artifactCreatedAt) > 60 * 60 * 1000;

  if (isReopenedOldArtifact || source.sourceType === "slide") {
    return { kind: "historical_artifact", authorityRank: 1 };
  }

  // 2. Explicit rejection / negation in the containing clause ALWAYS blocks confirmation regardless of sender authority!
  if (REJECTION_CUES.test(clause)) {
    return { kind: "rejected_proposal", authorityRank: 1 };
  }

  // 3. Explicit unclear / undecided / ambiguous language
  if (UNCLEAR_CUES.test(clause)) {
    return { kind: "unclear_ambiguous", authorityRank: senderAuthorityRank(source.authorRole) };
  }

  // 4. Casual brainstorming mention
  if (CASUAL_CUES.test(clause) || CASUAL_CUES.test(fullSentence)) {
    return { kind: "casual_mention", authorityRank: 1 };
  }

  // 5. Conditional modal around approval (e.g. "could only approve $55/seat if they sign 3 years")
  if (CONDITIONAL_MODAL_CUES.test(clause)) {
    return { kind: "proposal_or_conditional", authorityRank: 1 };
  }

  // 6. Affirmative confirmation in the containing clause -> valid decision ranked by sender authority!
  if (AFFIRMATIVE_CONFIRMATION_CUES.test(clause)) {
    return {
      kind: "authoritative_decision",
      authorityRank: senderAuthorityRank(source.authorRole)
    };
  }

  // 7. Proposal / conditional / bare unconfirmed mention (never treated as confirmed even from an owner!)
  if (PROPOSAL_OR_CONDITIONAL_CUES.test(clause)) {
    return { kind: "proposal_or_conditional", authorityRank: 1 };
  }

  return { kind: "proposal_or_conditional", authorityRank: 1 };
}

/**
 * Real deterministic candidate extractor: reads raw source text + provenance metadata
 * and classifies each candidate strictly from the clause containing it.
 */
export function extractCandidatesFromSource(source: SourceRecord): ExtractedCandidate[] {
  const sentences = splitSentences(source.rawText);
  const candidates: ExtractedCandidate[] = [];
  const seenKeyValues = new Set<string>();

  const pushCandidate = (
    decisionKey: DecisionKey,
    label: string,
    extractedValue: string,
    normalizedValue: string,
    clause: string,
    sentence: string
  ) => {
    const { kind, authorityRank } = classifyClause(source, clause, sentence);
    const dedupe = `${source.sourceId}:${decisionKey}:${normalizedValue}:${kind}`;
    if (seenKeyValues.has(dedupe)) return;
    seenKeyValues.add(dedupe);

    candidates.push({
      candidateId: `${decisionKey}:${source.sourceId}:${normalizedValue}:${kind}`,
      sourceId: source.sourceId,
      decisionKey,
      label,
      extractedValue,
      normalizedValue,
      matchedQuote: clause,
      kind,
      author: source.author,
      authorRole: source.authorRole,
      sourceType: source.sourceType,
      sourceTitle: source.title,
      effectiveAt: source.effectiveAt,
      capturedAt: source.capturedAt,
      artifactCreatedAt: source.artifactCreatedAt,
      authorityRank
    });
  };

  for (const sentence of sentences) {
    const clauses = splitClauses(sentence);
    for (const clause of clauses) {
      // 1. Seat Price: "$42/seat", "$48 per seat", "$60/seat"
      const priceMatches = [...clause.matchAll(/\$(\d+(?:\.\d{1,2})?)\s*(?:\/|\s+per\s+)seat/gi)];
      for (const m of priceMatches) {
        const beforeIdx = clause.toLowerCase().indexOf("before wednesday");
        if (beforeIdx !== -1 && (m.index ?? 0) > beforeIdx) continue;
        const val = `$${m[1]}/seat`;
        pushCandidate("seat_price", "Seat Price", val, val.toLowerCase(), clause, sentence);
      }

      // 2. Rollout Date: "Friday, June 12", "Monday, June 15", "Wednesday, June 17"
      const rolloutMatch = clause.match(
        /\b((?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s+(?:Jan(?:uary)?|Feb(?:ruary)?|Mar(?:ch)?|Apr(?:il)?|May|Jun(?:e)?|Jul(?:y)?|Aug(?:ust)?|Sep(?:tember)?|Oct(?:ober)?|Nov(?:ember)?|Dec(?:ember)?)\s+\d{1,2})\b/i
      );
      if (rolloutMatch && /\b(rollout|onboarding|launch|timeline)\b/i.test(clause)) {
        const val = rolloutMatch[1].replace(/\s+/g, " ");
        pushCandidate("rollout_date", "Rollout Date", val, val.toLowerCase(), clause, sentence);
      }

      // 3. Seat Count: "250 seats", "250 enterprise seats"
      const seatCountMatch = clause.match(/\b(\d{2,5})\s+(?:enterprise\s+)?seats\b/i);
      if (seatCountMatch) {
        const val = `${seatCountMatch[1]} seats`;
        pushCandidate("seat_count", "Seat Count", val, val.toLowerCase(), clause, sentence);
      }

      // 4. Confidential Side-Letter Discount: "15% side-letter discount" / "15% concession"
      const discountMatch = clause.match(
        /\b(\d{1,2}%\s+(?:side-letter\s+discount|discount|concession))\b/i
      );
      if (discountMatch) {
        const val = discountMatch[1].replace(/\s+/g, " ");
        pushCandidate(
          "side_letter_discount",
          "Confidential Side-Letter Discount",
          val,
          val.toLowerCase(),
          clause,
          sentence
        );
      }

      // 5. Billing Terms: "Net-30", "Net-60", "Net 45" (supports multiple mentions in unclear clauses like "Net-30 or Net-60")
      const billingMatches = [...clause.matchAll(/\b(Net[-\s]?(?:15|30|45|60|90))\b/gi)];
      for (const bm of billingMatches) {
        const normalized = bm[1].replace(/\s+/, "-").replace(/^net/i, "Net");
        pushCandidate(
          "billing_terms",
          "Billing Terms",
          normalized,
          normalized.toLowerCase(),
          clause,
          sentence
        );
      }

      // 6. Custom SLA Penalties
      const penaltyMatch = clause.match(/\b(\d{1,2}%\s+(?:SLA\s+credit|service\s+credit|penalty))\b/i);
      if (penaltyMatch) {
        const val = penaltyMatch[1];
        pushCandidate(
          "custom_penalties",
          "Custom SLA Penalties",
          val,
          val.toLowerCase(),
          clause,
          sentence
        );
      }
    }
  }

  return candidates;
}

export function extractAllCandidates(sources: SourceRecord[]): ExtractedCandidate[] {
  return sources.flatMap((src) => extractCandidatesFromSource(src));
}

function formatShortUtc(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) +
    " " +
    d.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC"
    }) +
    " UTC"
  );
}

function mapNonAuthDisposition(kind: CandidateKind): DecisionVersionEntry["disposition"] {
  if (kind === "historical_artifact") return "IGNORED_STALE_ARTIFACT";
  if (kind === "rejected_proposal") return "IGNORED_REJECTED_PROPOSAL";
  if (kind === "proposal_or_conditional") return "IGNORED_PROPOSAL_OR_CONDITIONAL";
  if (kind === "unclear_ambiguous") return "UNCLEAR_AMBIGUOUS";
  return "IGNORED_CASUAL_MENTION";
}

function explainIgnoredEvent(c: ExtractedCandidate, winner?: ExtractedCandidate): string {
  const vsWinner = winner
    ? ` did not supersede ${winner.author}'s ${formatShortUtc(winner.effectiveAt)} confirmation (${winner.extractedValue})`
    : " does not establish a confirmed decision";

  if (c.kind === "historical_artifact") {
    return `Reopened slide was authored ${formatShortUtc(c.artifactCreatedAt ?? c.effectiveAt)} (${c.extractedValue}); viewing it on ${formatShortUtc(c.capturedAt)}${vsWinner}.`;
  }
  if (c.kind === "rejected_proposal") {
    return `Rejected/negated statement ("${c.matchedQuote}") by ${c.author} explicitly declined ${c.extractedValue} and${vsWinner}.`;
  }
  if (c.kind === "proposal_or_conditional") {
    return `Unconfirmed proposal or conditional language ("${c.matchedQuote}") by ${c.author}${vsWinner}.`;
  }
  if (c.kind === "unclear_ambiguous") {
    return `Ambiguous/undecided wording ("${c.matchedQuote}") by ${c.author}${vsWinner}.`;
  }
  return `Casual non-authoritative mention (${c.extractedValue}) by ${c.author}${vsWinner}.`;
}

/**
 * Resolves all project decisions from active sources using explicit bitemporal,
 * clause-modality, and authority supersession rules.
 */
export function resolveDecisions(
  sources: SourceRecord[],
  options?: { asOf?: string | null }
): ResolvedDecision[] {
  const asOfIso = options?.asOf ?? null;
  const asOfMs = asOfIso ? Date.parse(asOfIso) : null;

  const visibleSources: SourceRecord[] = [];
  const laterDiscovered: SourceRecord[] = [];

  for (const src of sources) {
    if (asOfMs !== null) {
      const capturedMs = Date.parse(src.capturedAt);
      const effectiveMs = Date.parse(src.effectiveAt);
      if (capturedMs > asOfMs) {
        if (effectiveMs <= asOfMs) {
          laterDiscovered.push(src);
        }
        continue;
      }
      if (effectiveMs > asOfMs) {
        continue;
      }
    }
    visibleSources.push(src);
  }

  const visibleCandidates = extractAllCandidates(visibleSources);
  const laterDiscoveredCandidates = extractAllCandidates(laterDiscovered);

  return DECISION_METADATA.map(({ key, label }) => {
    const keyCandidates = visibleCandidates
      .filter((c) => c.decisionKey === key)
      .sort((a, b) => {
        const effDiff = Date.parse(a.effectiveAt) - Date.parse(b.effectiveAt);
        if (effDiff !== 0) return effDiff;
        const capDiff = Date.parse(a.capturedAt) - Date.parse(b.capturedAt);
        if (capDiff !== 0) return capDiff;
        return a.sourceId.localeCompare(b.sourceId);
      });

    const excludedLaterDiscoveredSources: ExcludedSourceNote[] = laterDiscoveredCandidates
      .filter((c) => c.decisionKey === key)
      .map((c) => ({
        sourceId: c.sourceId,
        title: c.sourceTitle,
        effectiveAt: c.effectiveAt,
        capturedAt: c.capturedAt,
        reason: `Authored ${formatShortUtc(c.effectiveAt)}, but not captured by Littlebird until ${formatShortUtc(c.capturedAt)} — excluded from '${formatShortUtc(asOfIso!)}' knowledge cutoff so later-discovered sources cannot leak backward.`
      }));

    const authoritative = keyCandidates.filter((c) => c.kind === "authoritative_decision");
    const unclearEvents = keyCandidates.filter((c) => c.kind === "unclear_ambiguous");
    const nonAuthoritative = keyCandidates.filter(
      (c) => c.kind !== "authoritative_decision" && c.kind !== "unclear_ambiguous"
    );

    // If an authoritative owner explicitly left the decision unclear with NO later confirmation, ABSTAIN!
    const latestAuthMs =
      authoritative.length > 0
        ? Math.max(...authoritative.map((c) => Date.parse(c.effectiveAt)))
        : -Infinity;
    const activeOwnerUnclear = unclearEvents.filter(
      (u) => u.authorityRank >= 3 && Date.parse(u.effectiveAt) >= latestAuthMs
    );

    if (activeOwnerUnclear.length > 0) {
      const conflictingAccounts: DecisionVersionEntry[] = activeOwnerUnclear.map((u, idx) => ({
        versionNumber: idx + 1,
        candidateId: u.candidateId,
        sourceId: u.sourceId,
        sourceType: u.sourceType,
        sourceTitle: u.sourceTitle,
        author: u.author,
        authorRole: u.authorRole,
        value: u.extractedValue,
        matchedQuote: u.matchedQuote,
        effectiveAt: u.effectiveAt,
        capturedAt: u.capturedAt,
        artifactCreatedAt: u.artifactCreatedAt,
        disposition: "UNCLEAR_AMBIGUOUS",
        explanation: `Decision owner (${u.author}) left ${label} explicitly unclear/undecided.`
      }));

      return {
        decisionKey: key,
        label,
        status: "CONFLICT_ABSTAIN",
        currentValue: null,
        currentVersionId: `unclear:${key}:${activeOwnerUnclear[0].sourceId}`,
        confirmedBy: null,
        confirmedAt: null,
        supportingSourceIds: [],
        conflictingAccounts,
        timeline: conflictingAccounts,
        ignoredEvents: nonAuthoritative.map((c) => ({
          versionNumber: null,
          candidateId: c.candidateId,
          sourceId: c.sourceId,
          sourceType: c.sourceType,
          sourceTitle: c.sourceTitle,
          author: c.author,
          authorRole: c.authorRole,
          value: c.extractedValue,
          matchedQuote: c.matchedQuote,
          effectiveAt: c.effectiveAt,
          capturedAt: c.capturedAt,
          artifactCreatedAt: c.artifactCreatedAt,
          disposition: mapNonAuthDisposition(c.kind),
          explanation: explainIgnoredEvent(c)
        })),
        excludedLaterDiscoveredSources,
        explanation: `Abstaining: ${activeOwnerUnclear[0].author} explicitly left ${label} unclear/undecided ("${activeOwnerUnclear[0].matchedQuote}"). Confirm before acting.`
      };
    }

    if (authoritative.length === 0) {
      const ignoredEvents: DecisionVersionEntry[] = [...nonAuthoritative, ...unclearEvents].map(
        (c) => ({
          versionNumber: null,
          candidateId: c.candidateId,
          sourceId: c.sourceId,
          sourceType: c.sourceType,
          sourceTitle: c.sourceTitle,
          author: c.author,
          authorRole: c.authorRole,
          value: c.extractedValue,
          matchedQuote: c.matchedQuote,
          effectiveAt: c.effectiveAt,
          capturedAt: c.capturedAt,
          artifactCreatedAt: c.artifactCreatedAt,
          disposition: mapNonAuthDisposition(c.kind),
          explanation: explainIgnoredEvent(c)
        })
      );

      return {
        decisionKey: key,
        label,
        status: "NO_EVIDENCE",
        currentValue: null,
        currentVersionId: null,
        confirmedBy: null,
        confirmedAt: null,
        supportingSourceIds: [],
        conflictingAccounts: [],
        timeline: [],
        ignoredEvents,
        excludedLaterDiscoveredSources,
        explanation:
          excludedLaterDiscoveredSources.length > 0
            ? `No authoritative source was known as of ${formatShortUtc(asOfIso!)}.`
            : `No authoritative evidence found for ${label} in active project sources.`
      };
    }

    // Check for genuine equal-authority concurrent conflict within latest window
    const maxEffectiveMs = Math.max(...authoritative.map((c) => Date.parse(c.effectiveAt)));
    const latestWindow = authoritative.filter(
      (c) => maxEffectiveMs - Date.parse(c.effectiveAt) <= 15 * 60 * 1000
    );
    const maxRankInLatest = Math.max(...latestWindow.map((c) => c.authorityRank));
    const topLatest = latestWindow.filter((c) => c.authorityRank === maxRankInLatest);
    const distinctTopValues = new Map<string, ExtractedCandidate>();
    for (const c of topLatest) {
      distinctTopValues.set(c.normalizedValue, c);
    }

    if (distinctTopValues.size > 1) {
      const conflictIds = new Set(topLatest.map((c) => c.candidateId));
      const timeline: DecisionVersionEntry[] = authoritative.map((c, idx) => ({
        versionNumber: idx + 1,
        candidateId: c.candidateId,
        sourceId: c.sourceId,
        sourceType: c.sourceType,
        sourceTitle: c.sourceTitle,
        author: c.author,
        authorRole: c.authorRole,
        value: c.extractedValue,
        matchedQuote: c.matchedQuote,
        effectiveAt: c.effectiveAt,
        capturedAt: c.capturedAt,
        artifactCreatedAt: c.artifactCreatedAt,
        disposition: conflictIds.has(c.candidateId) ? "CONFLICTING" : "SUPERSEDED",
        explanation: conflictIds.has(c.candidateId)
          ? `Conflicting equal-authority confirmation (${c.extractedValue}) by ${c.author} — requires human confirmation.`
          : `Earlier version (${c.extractedValue}) superseded by later updates.`
      }));

      const conflictingAccounts = timeline.filter((t) => t.disposition === "CONFLICTING");
      return {
        decisionKey: key,
        label,
        status: "CONFLICT_ABSTAIN",
        currentValue: null,
        currentVersionId: `conflict:${key}:${conflictingAccounts.map((a) => a.sourceId).join("+")}`,
        confirmedBy: null,
        confirmedAt: null,
        supportingSourceIds: [],
        conflictingAccounts,
        timeline,
        ignoredEvents: [],
        excludedLaterDiscoveredSources,
        explanation: `Abstaining: ${conflictingAccounts
          .map((a) => `${a.author} confirmed ${a.value}`)
          .join(" vs. ")} with equal authority. Confirm which term holds before acting.`
      };
    }

    // Rank valid confirmations by sender authority, then latest effectiveAt:
    // Decision owners (rank 3) outrank participants (rank 2); within same top authority, latest effectiveAt wins.
    const maxAuthority = Math.max(...authoritative.map((c) => c.authorityRank));
    const topAuthorityCandidates = authoritative.filter((c) => c.authorityRank === maxAuthority);
    const winner = topAuthorityCandidates[topAuthorityCandidates.length - 1];

    const supportingSources = Array.from(
      new Set(
        authoritative
          .filter((c) => c.normalizedValue === winner.normalizedValue)
          .map((c) => c.sourceId)
      )
    );

    const timeline: DecisionVersionEntry[] = authoritative.map((c, idx) => {
      const isWinner = c.candidateId === winner.candidateId;
      const corroboratesWinner = !isWinner && c.normalizedValue === winner.normalizedValue;
      const isSupersedingEarlier = Date.parse(c.effectiveAt) < Date.parse(winner.effectiveAt);
      return {
        versionNumber: idx + 1,
        candidateId: c.candidateId,
        sourceId: c.sourceId,
        sourceType: c.sourceType,
        sourceTitle: c.sourceTitle,
        author: c.author,
        authorRole: c.authorRole,
        value: c.extractedValue,
        matchedQuote: c.matchedQuote,
        effectiveAt: c.effectiveAt,
        capturedAt: c.capturedAt,
        artifactCreatedAt: c.artifactCreatedAt,
        disposition: isWinner || corroboratesWinner ? "CURRENT" : "SUPERSEDED",
        explanation: isWinner
          ? `Active authoritative decision confirmed by ${c.author} on ${formatShortUtc(c.effectiveAt)}.`
          : corroboratesWinner
            ? `Independently corroborates ${winner.extractedValue} (${c.sourceTitle}).`
            : isSupersedingEarlier
              ? `Superseded by ${winner.author}'s confirmation of ${winner.extractedValue} on ${formatShortUtc(winner.effectiveAt)}.`
              : `Lower-authority entry did not override ${winner.author}'s confirmation of ${winner.extractedValue}.`
      };
    });

    const ignoredEvents: DecisionVersionEntry[] = [...nonAuthoritative, ...unclearEvents].map(
      (c) => ({
        versionNumber: null,
        candidateId: c.candidateId,
        sourceId: c.sourceId,
        sourceType: c.sourceType,
        sourceTitle: c.sourceTitle,
        author: c.author,
        authorRole: c.authorRole,
        value: c.extractedValue,
        matchedQuote: c.matchedQuote,
        effectiveAt: c.effectiveAt,
        capturedAt: c.capturedAt,
        artifactCreatedAt: c.artifactCreatedAt,
        disposition: mapNonAuthDisposition(c.kind),
        explanation: explainIgnoredEvent(c, winner)
      })
    );

    const currentVersionId = `${key}:${winner.sourceId}:${winner.extractedValue}`;
    const ignoredNote =
      ignoredEvents.length > 0
        ? ` Ignored ${ignoredEvents.length} rejected, proposed, casual, or stale-artifact event(s).`
        : "";

    return {
      decisionKey: key,
      label,
      status: "CONFIRMED",
      currentValue: winner.extractedValue,
      currentVersionId,
      confirmedBy: winner.author,
      confirmedAt: winner.effectiveAt,
      supportingSourceIds: supportingSources,
      conflictingAccounts: [],
      timeline,
      ignoredEvents,
      excludedLaterDiscoveredSources,
      explanation: `Current value ${winner.extractedValue} confirmed by ${winner.author} (${formatShortUtc(winner.effectiveAt)}), backed by ${supportingSources.length} active source(s).${ignoredNote}`
    };
  });
}
