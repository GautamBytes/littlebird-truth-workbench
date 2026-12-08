export type SourceType = "meeting" | "email" | "chat" | "slide" | "doc";
export type AuthorRole = "decision_owner" | "co_owner" | "participant" | "observer";

export type DecisionKey =
  | "seat_price"
  | "rollout_date"
  | "seat_count"
  | "side_letter_discount"
  | "billing_terms"
  | "custom_penalties";

export type CandidateKind =
  | "authoritative_decision"
  | "rejected_proposal"
  | "proposal_or_conditional"
  | "unclear_ambiguous"
  | "historical_artifact"
  | "casual_mention";
export type DecisionStatus = "CONFIRMED" | "CONFLICT_ABSTAIN" | "NO_EVIDENCE";

export interface SourceRecord {
  sourceId: string;
  projectId: string;
  sourceType: SourceType;
  title: string;
  author: string;
  authorRole: AuthorRole;
  channelOrLocation: string;
  rawText: string;
  /** When the statement/decision occurred (for historical slides/docs, the artifact's authored timestamp). */
  effectiveAt: string;
  /** When Littlebird first captured/ingested this source (bitemporal knowledge cutoff: knownAt). */
  capturedAt: string;
  /** Original creation date of a slide/document when reopened later on screen. */
  artifactCreatedAt: string | null;
  confidential: boolean;
  tag: string;
}

export interface ExtractedCandidate {
  candidateId: string;
  sourceId: string;
  decisionKey: DecisionKey;
  label: string;
  extractedValue: string;
  normalizedValue: string;
  matchedQuote: string;
  kind: CandidateKind;
  author: string;
  authorRole: AuthorRole;
  sourceType: SourceType;
  sourceTitle: string;
  effectiveAt: string;
  capturedAt: string;
  artifactCreatedAt: string | null;
  authorityRank: number;
}

export interface DecisionVersionEntry {
  versionNumber: number | null;
  candidateId: string;
  sourceId: string;
  sourceType: SourceType;
  sourceTitle: string;
  author: string;
  authorRole: AuthorRole;
  value: string;
  matchedQuote: string;
  effectiveAt: string;
  capturedAt: string;
  artifactCreatedAt: string | null;
  disposition:
    | "CURRENT"
    | "SUPERSEDED"
    | "CONFLICTING"
    | "IGNORED_STALE_ARTIFACT"
    | "IGNORED_CASUAL_MENTION"
    | "IGNORED_REJECTED_PROPOSAL"
    | "IGNORED_PROPOSAL_OR_CONDITIONAL"
    | "UNCLEAR_AMBIGUOUS";
  explanation: string;
}

export interface ExcludedSourceNote {
  sourceId: string;
  title: string;
  effectiveAt: string;
  capturedAt: string;
  reason: string;
}

export interface ResolvedDecision {
  decisionKey: DecisionKey;
  label: string;
  status: DecisionStatus;
  currentValue: string | null;
  currentVersionId: string | null;
  confirmedBy: string | null;
  confirmedAt: string | null;
  supportingSourceIds: string[];
  conflictingAccounts: DecisionVersionEntry[];
  timeline: DecisionVersionEntry[];
  ignoredEvents: DecisionVersionEntry[];
  excludedLaterDiscoveredSources: ExcludedSourceNote[];
  explanation: string;
}

export interface DraftClaimBinding {
  claimKey: DecisionKey;
  label: string;
  boundValue: string;
  boundVersionId: string;
  boundLineIndex: number;
  originalLineText: string;
  boundSourceIds: string[];
}

export interface ClaimRecheckIssue {
  claimKey: DecisionKey;
  label: string;
  kind:
    | "STALE_CLEAN_PATCH"
    | "STALE_LINE_CONFLICT"
    | "CLAIM_TEXT_MISMATCH"
    | "FORGOTTEN_DEPENDENCY"
    | "CONFLICT_ABSTAIN";
  boundValue: string;
  liveValue: string | null;
  boundLineIndex: number;
  conflictLineIndex?: number;
  conflictingExcerpt?: string;
  currentLineText: string;
  originalLineText: string;
  suggestedLineText: string | null;
  detectedOutgoingValues?: string[];
  discrepancyReason?: "CONTRADICTION" | "NEGATED" | "CONDITIONAL" | "AMBIGUOUS" | "UNLOCATABLE";
  newSourceTitle: string | null;
  newSourceAuthor: string | null;
  newSourceQuote: string | null;
  newSourceEffectiveAt: string | null;
  newVersionId: string | null;
  explanation: string;
}

export interface FeedDraftItem {
  draftId: string;
  projectId: string;
  recipientName: string;
  toEmail: string;
  subject: string;
  whyPrepared: string;
  originalBody: string;
  currentBody: string;
  status: "READY" | "NEEDS_RECHECK" | "BLOCKED_FORGOTTEN_EVIDENCE" | "SENT";
  claimBindings: DraftClaimBinding[];
  liveIssues: ClaimRecheckIssue[];
  sentAt: string | null;
  sentEmailId: string | null;
  updatedAt: string;
}

export interface FeedAuditEvent {
  eventId: string;
  draftId: string;
  action: string;
  detail: string;
  createdAt: string;
}

export interface MockSentEmail {
  sentId: string;
  projectId: string;
  draftId: string | null;
  toEmail: string;
  subject: string;
  body: string;
  sentAt: string;
  sourceIds: string[];
  isExternalImmutable: boolean;
}

export interface ProjectSummaryBullet {
  key: string;
  label: string;
  text: string;
  sourceIds: string[];
}

export interface ProjectSummary {
  projectId: string;
  summaryRevision: number;
  headline: string;
  bullets: ProjectSummaryBullet[];
  sourceIds: string[];
  rebuiltAt: string;
}

export interface ForgetPreviewResult {
  planHash: string;
  selectedSourceIds: string[];
  sourcesToDelete: Array<{
    sourceId: string;
    title: string;
    sourceType: SourceType;
    effectiveAt: string;
    capturedAt: string;
    excerpt: string;
  }>;
  factsLosingAllSupport: Array<{
    decisionKey: DecisionKey;
    label: string;
    previousValue: string;
    reason: string;
  }>;
  factsRetainedWithIndependentSupport: Array<{
    decisionKey: DecisionKey;
    label: string;
    value: string;
    remainingSourceIds: string[];
    remainingSourceTitles: string[];
  }>;
  dependentPendingDrafts: Array<{
    draftId: string;
    subject: string;
    toEmail: string;
    affectedClaims: string[];
    action: "FLAG_AND_BLOCK";
  }>;
  summaryImpact: {
    currentRevision: number;
    willRebuild: boolean;
    bulletsRemoved: string[];
    bulletsRetained: string[];
  };
  retrievalImpact: {
    chatPurgedImmediately: boolean;
    mcpPurgedImmediately: boolean;
  };
  externalImmutableSentEmails: Array<{
    sentId: string;
    toEmail: string;
    subject: string;
    sentAt: string;
    warning: string;
  }>;
}

export interface ForgetAuditRecord {
  forgetId: string;
  planHash: string;
  deletedSourceIds: string[];
  deletedSourceTitles: string[];
  flaggedDraftIds: string[];
  rebuiltSummaryRevision: number;
  executedAt: string;
}

export interface SearchHit {
  sourceId: string;
  sourceType: SourceType;
  title: string;
  author: string;
  effectiveAt: string;
  capturedAt: string;
  snippet: string;
  score: number;
}

export interface SearchMemoryResponse {
  query: string;
  asOf: string | null;
  totalHits: number;
  hits: SearchHit[];
  matchingDecisions: Array<{
    decisionKey: DecisionKey;
    label: string;
    status: DecisionStatus;
    currentValue: string | null;
    confirmedBy: string | null;
  }>;
}

export interface EvalCaseResult {
  caseId: string;
  title: string;
  category:
    | "stale_slide_reopen"
    | "as_of_historical"
    | "late_discovered_no_leak"
    | "casual_mention_ignored"
    | "owner_supersession"
    | "conflict_abstain"
    | "unsupported_abstain"
    | "post_forget_independent_support"
    | "rejected_proposal"
    | "mixed_rejection_and_confirmation"
    | "conditional_proposal_ignored"
    | "unclear_wording_abstain";
  asOf: string | null;
  decisionKey: DecisionKey;
  expectedStatus: DecisionStatus;
  expectedValue: string | null;
  actualStatus: DecisionStatus;
  actualValue: string | null;
  passed: boolean;
  detail: string;
}

export interface WorkbenchStateResponse {
  projectId: string;
  projectName: string;
  schemaVersion: number;
  asOf: string | null;
  asOfDefinition: string;
  sources: SourceRecord[];
  decisions: ResolvedDecision[];
  feedDrafts: FeedDraftItem[];
  feedAudit: FeedAuditEvent[];
  mockSentEmails: MockSentEmail[];
  projectSummary: ProjectSummary;
  forgetHistory: ForgetAuditRecord[];
  scenarioFlags: {
    reopenedOldSlideInjected: boolean;
    lateDiscoveredMemoInjected: boolean;
    rolloutMovedToMondayInjected: boolean;
    unrelatedNoiseInjected: boolean;
    billingConflictInjected: boolean;
    rejectedProposal60Injected: boolean;
    discountSegmentForgotten: boolean;
  };
}
