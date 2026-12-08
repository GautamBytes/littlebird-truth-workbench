import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import type {
  ClaimRecheckIssue,
  DraftClaimBinding,
  FeedAuditEvent,
  FeedDraftItem,
  ForgetAuditRecord,
  ForgetPreviewResult,
  MockSentEmail,
  ProjectSummary,
  ProjectSummaryBullet,
  ResolvedDecision,
  SearchHit,
  SearchMemoryResponse,
  SourceRecord,
  SourceType,
  WorkbenchStateResponse
} from "../shared/types.js";
import { resolveDecisions } from "./decisionExtractor.js";
import {
  verifyFullEmailClaim,
  type FullEmailClaimCheck
} from "./outgoingClaimValidator.js";
import {
  AS_OF_DEFINITION,
  buildSeedFeedDrafts,
  PROJECT_ID,
  PROJECT_NAME,
  SCENARIO_SOURCES,
  SEED_MOCK_SENT_EMAILS,
  SEED_SOURCES
} from "./seedData.js";

export const LATEST_SCHEMA_VERSION = 1;

export class HttpError extends Error {
  status: number;
  code: string;
  details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

function nowIso(): string {
  return new Date().toISOString();
}

function makeId(prefix: string): string {
  return `${prefix}_${crypto.randomBytes(4).toString("hex")}`;
}

function sha256Short(payload: unknown): string {
  return crypto.createHash("sha256").update(JSON.stringify(payload)).digest("hex").slice(0, 16);
}

function splitParagraphs(body: string): string[] {
  return body.split("\n\n");
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function countOccurrencesInsensitive(haystack: string, needle: string): number {
  const re = new RegExp(escapeRegExp(needle), "gi");
  return [...haystack.matchAll(re)].length;
}

function buildBodyWithReplacedLine(paragraphs: string[], lineIdx: number, nextLine: string): string {
  const copy = [...paragraphs];
  while (copy.length <= lineIdx) copy.push("");
  copy[lineIdx] = nextLine;
  return copy.join("\n\n");
}

export class TruthWorkbenchStore {
  readonly dbPath: string;
  private db: DatabaseSync;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:") {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.initSchema();
    this.seedIfEmpty();
  }

  close(): void {
    this.db.close();
  }

  private withTx<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const out = fn();
      this.db.exec("COMMIT;");
      return out;
    } catch (err) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // ignore
      }
      throw err;
    }
  }

  private initSchema(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sources (
        source_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        source_type TEXT NOT NULL,
        title TEXT NOT NULL,
        author TEXT NOT NULL,
        author_role TEXT NOT NULL,
        channel_or_location TEXT NOT NULL,
        raw_text TEXT NOT NULL,
        effective_at TEXT NOT NULL,
        captured_at TEXT NOT NULL,
        artifact_created_at TEXT,
        confidential INTEGER NOT NULL DEFAULT 0,
        tag TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS feed_drafts (
        draft_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        recipient_name TEXT NOT NULL,
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        why_prepared TEXT NOT NULL,
        original_body TEXT NOT NULL,
        current_body TEXT NOT NULL,
        status TEXT NOT NULL,
        claim_bindings_json TEXT NOT NULL,
        sent_at TEXT,
        sent_email_id TEXT,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS feed_audit (
        event_id TEXT PRIMARY KEY,
        draft_id TEXT NOT NULL,
        action TEXT NOT NULL,
        detail TEXT NOT NULL,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS mock_sent_emails (
        sent_id TEXT PRIMARY KEY,
        project_id TEXT NOT NULL,
        draft_id TEXT,
        to_email TEXT NOT NULL,
        subject TEXT NOT NULL,
        body TEXT NOT NULL,
        sent_at TEXT NOT NULL,
        source_ids_json TEXT NOT NULL,
        is_external_immutable INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS project_summaries (
        project_id TEXT PRIMARY KEY,
        summary_revision INTEGER NOT NULL,
        headline TEXT NOT NULL,
        bullets_json TEXT NOT NULL,
        source_ids_json TEXT NOT NULL,
        rebuilt_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS forget_audits (
        forget_id TEXT PRIMARY KEY,
        plan_hash TEXT NOT NULL,
        deleted_source_ids_json TEXT NOT NULL,
        deleted_source_titles_json TEXT NOT NULL,
        flagged_draft_ids_json TEXT NOT NULL,
        rebuilt_summary_revision INTEGER NOT NULL,
        executed_at TEXT NOT NULL
      );
    `);

    const existing = this.db
      .prepare("SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations")
      .get() as { v: number };
    if (Number(existing.v) < LATEST_SCHEMA_VERSION) {
      this.db
        .prepare(
          "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, 'initial_truth_workbench_schema', ?)"
        )
        .run(LATEST_SCHEMA_VERSION, nowIso());
      this.db.exec(`PRAGMA user_version = ${LATEST_SCHEMA_VERSION};`);
    }
  }

  private seedIfEmpty(): void {
    const countRow = this.db.prepare("SELECT COUNT(*) AS cnt FROM sources").get() as {
      cnt: number;
    };
    const forgetCount = this.db.prepare("SELECT COUNT(*) AS cnt FROM forget_audits").get() as {
      cnt: number;
    };
    if (Number(countRow.cnt) > 0 || Number(forgetCount.cnt) > 0) return;

    this.withTx(() => {
      for (const s of SEED_SOURCES) {
        this.insertSourceRow(s);
      }
      for (const d of buildSeedFeedDrafts()) {
        this.db
          .prepare(`
            INSERT INTO feed_drafts (
              draft_id, project_id, recipient_name, to_email, subject, why_prepared,
              original_body, current_body, status, claim_bindings_json, sent_at, sent_email_id, updated_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            d.draftId,
            d.projectId,
            d.recipientName,
            d.toEmail,
            d.subject,
            d.whyPrepared,
            d.originalBody,
            d.currentBody,
            d.status,
            JSON.stringify(d.claimBindings),
            d.sentAt,
            d.sentEmailId,
            d.updatedAt
          );
      }
      for (const e of SEED_MOCK_SENT_EMAILS) {
        this.db
          .prepare(`
            INSERT INTO mock_sent_emails (
              sent_id, project_id, draft_id, to_email, subject, body, sent_at, source_ids_json, is_external_immutable
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            e.sentId,
            e.projectId,
            e.draftId,
            e.toEmail,
            e.subject,
            e.body,
            e.sentAt,
            JSON.stringify(e.sourceIds),
            e.isExternalImmutable ? 1 : 0
          );
      }
      this.writeRebuiltSummaryRow(1);
    });
  }

  private insertSourceRow(s: SourceRecord): void {
    this.db
      .prepare(`
        INSERT OR REPLACE INTO sources (
          source_id, project_id, source_type, title, author, author_role,
          channel_or_location, raw_text, effective_at, captured_at, artifact_created_at,
          confidential, tag
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        s.sourceId,
        s.projectId,
        s.sourceType,
        s.title,
        s.author,
        s.authorRole,
        s.channelOrLocation,
        s.rawText,
        s.effectiveAt,
        s.capturedAt,
        s.artifactCreatedAt,
        s.confidential ? 1 : 0,
        s.tag
      );
  }

  resetDemo(): void {
    this.withTx(() => {
      this.db.exec(`
        DELETE FROM forget_audits;
        DELETE FROM project_summaries;
        DELETE FROM mock_sent_emails;
        DELETE FROM feed_audit;
        DELETE FROM feed_drafts;
        DELETE FROM sources;
      `);
    });
    this.seedIfEmpty();
  }

  listSources(): SourceRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM sources ORDER BY effective_at ASC, captured_at ASC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sourceId: r.source_id as string,
      projectId: r.project_id as string,
      sourceType: r.source_type as SourceType,
      title: r.title as string,
      author: r.author as string,
      authorRole: r.author_role as SourceRecord["authorRole"],
      channelOrLocation: r.channel_or_location as string,
      rawText: r.raw_text as string,
      effectiveAt: r.effective_at as string,
      capturedAt: r.captured_at as string,
      artifactCreatedAt: (r.artifact_created_at as string | null) ?? null,
      confidential: Boolean(r.confidential),
      tag: r.tag as string
    }));
  }

  private buildSummaryFromSources(sources: SourceRecord[]): {
    headline: string;
    bullets: ProjectSummaryBullet[];
    sourceIds: string[];
  } {
    const decisions = resolveDecisions(sources);
    const byKey = new Map(decisions.map((d) => [d.decisionKey, d]));
    const bullets: ProjectSummaryBullet[] = [];
    const usedIds = new Set<string>();

    const seatPrice = byKey.get("seat_price");
    const seatCount = byKey.get("seat_count");
    if (seatPrice?.status === "CONFIRMED" || seatCount?.status === "CONFIRMED") {
      const ids = Array.from(
        new Set([...(seatPrice?.supportingSourceIds ?? []), ...(seatCount?.supportingSourceIds ?? [])])
      );
      ids.forEach((id) => usedIds.add(id));
      bullets.push({
        key: "commercial_terms",
        label: "Commercial Terms",
        text: `Confirmed ${seatCount?.currentValue ?? "enterprise seats"} at ${seatPrice?.currentValue ?? "pending rate"} (confirmed by ${seatPrice?.confirmedBy ?? seatCount?.confirmedBy ?? "deal team"}).`,
        sourceIds: ids
      });
    }

    const rollout = byKey.get("rollout_date");
    if (rollout?.status === "CONFIRMED") {
      rollout.supportingSourceIds.forEach((id) => usedIds.add(id));
      bullets.push({
        key: "rollout_schedule",
        label: "Rollout Schedule",
        text: `Workspace onboarding scheduled for ${rollout.currentValue} rollout (${rollout.confirmedBy}).`,
        sourceIds: [...rollout.supportingSourceIds]
      });
    }

    const discount = byKey.get("side_letter_discount");
    if (discount?.status === "CONFIRMED") {
      discount.supportingSourceIds.forEach((id) => usedIds.add(id));
      bullets.push({
        key: "side_letter_discount",
        label: "Confidential Side-Letter",
        text: `Includes confidential ${discount.currentValue} approved by ${discount.confirmedBy}.`,
        sourceIds: [...discount.supportingSourceIds]
      });
    }

    const billing = byKey.get("billing_terms");
    if (billing?.status === "CONFLICT_ABSTAIN") {
      const ids = billing.conflictingAccounts.map((a) => a.sourceId);
      ids.forEach((id) => usedIds.add(id));
      bullets.push({
        key: "billing_terms",
        label: "Billing Terms (Unresolved Conflict)",
        text: billing.explanation,
        sourceIds: ids
      });
    } else if (billing?.status === "CONFIRMED") {
      billing.supportingSourceIds.forEach((id) => usedIds.add(id));
      bullets.push({
        key: "billing_terms",
        label: "Billing Terms",
        text: `Payment terms confirmed as ${billing.currentValue}.`,
        sourceIds: [...billing.supportingSourceIds]
      });
    }

    const headline = `${PROJECT_NAME}: ${seatCount?.currentValue ?? "Enterprise"} renewal at ${seatPrice?.currentValue ?? "TBD"} · Rollout ${rollout?.currentValue ?? "TBD"}`;
    return {
      headline,
      bullets,
      sourceIds: Array.from(usedIds)
    };
  }

  private writeRebuiltSummaryRow(nextRevision?: number): ProjectSummary {
    const existing = this.db
      .prepare("SELECT summary_revision FROM project_summaries WHERE project_id = ?")
      .get(PROJECT_ID) as { summary_revision: number } | undefined;
    const rev = nextRevision ?? (existing ? Number(existing.summary_revision) + 1 : 1);
    const sources = this.listSources();
    const built = this.buildSummaryFromSources(sources);
    const ts = nowIso();

    this.db
      .prepare(`
        INSERT INTO project_summaries (project_id, summary_revision, headline, bullets_json, source_ids_json, rebuilt_at)
        VALUES (?, ?, ?, ?, ?, ?)
        ON CONFLICT(project_id) DO UPDATE SET
          summary_revision = excluded.summary_revision,
          headline = excluded.headline,
          bullets_json = excluded.bullets_json,
          source_ids_json = excluded.source_ids_json,
          rebuilt_at = excluded.rebuilt_at
      `)
      .run(
        PROJECT_ID,
        rev,
        built.headline,
        JSON.stringify(built.bullets),
        JSON.stringify(built.sourceIds),
        ts
      );

    return {
      projectId: PROJECT_ID,
      summaryRevision: rev,
      headline: built.headline,
      bullets: built.bullets,
      sourceIds: built.sourceIds,
      rebuiltAt: ts
    };
  }

  getProjectSummary(): ProjectSummary {
    const row = this.db
      .prepare("SELECT * FROM project_summaries WHERE project_id = ?")
      .get(PROJECT_ID) as Record<string, unknown> | undefined;
    if (!row) {
      return this.withTx(() => this.writeRebuiltSummaryRow(1));
    }
    return {
      projectId: row.project_id as string,
      summaryRevision: Number(row.summary_revision),
      headline: row.headline as string,
      bullets: JSON.parse(row.bullets_json as string) as ProjectSummaryBullet[],
      sourceIds: JSON.parse(row.source_ids_json as string) as string[],
      rebuiltAt: row.rebuilt_at as string
    };
  }

  rebuildProjectSummary(): ProjectSummary {
    return this.withTx(() => this.writeRebuiltSummaryRow());
  }

  /**
   * Evaluates live Feed draft claim bindings against current SQLite sources & decisions.
   * Distinguishes:
   *  - FORGOTTEN_DEPENDENCY (bound source deleted and claim no longer independently supported)
   *  - CONFLICT_ABSTAIN (bound decision now in unresolved conflict)
   *  - STALE_CLEAN_PATCH (bound claim changed, user did NOT edit that specific line -> clean 1-line merge!)
   *  - STALE_LINE_CONFLICT (bound claim changed AND user edited that exact line -> conflict resolution UI!)
   */
  private evaluateDraftIssues(
    draft: Omit<FeedDraftItem, "liveIssues">,
    liveSources: SourceRecord[],
    liveDecisions: ResolvedDecision[]
  ): ClaimRecheckIssue[] {
    if (draft.status === "SENT") return [];
    const activeSourceIds = new Set(liveSources.map((s) => s.sourceId));
    const decisionByKey = new Map(liveDecisions.map((d) => [d.decisionKey, d]));
    const paragraphs = splitParagraphs(draft.currentBody);
    const issues: ClaimRecheckIssue[] = [];

    for (const binding of draft.claimBindings) {
      const live = decisionByKey.get(binding.claimKey);
      const currentLine = paragraphs[binding.boundLineIndex] ?? "";
      const userEditedThisLine = currentLine !== binding.originalLineText;

      // 1. Check if the underlying evidence was forgotten/deleted and NO remaining independent support confirms this claim
      const survivingBoundSources = binding.boundSourceIds.filter((id) => activeSourceIds.has(id));
      const stillIndependentlySupported =
        live &&
        live.status === "CONFIRMED" &&
        live.currentValue?.toLowerCase() === binding.boundValue.toLowerCase() &&
        live.supportingSourceIds.length > 0;

      if (
        (survivingBoundSources.length === 0 && !stillIndependentlySupported) ||
        !live ||
        live.status === "NO_EVIDENCE"
      ) {
        issues.push({
          claimKey: binding.claimKey,
          label: binding.label,
          kind: "FORGOTTEN_DEPENDENCY",
          boundValue: binding.boundValue,
          liveValue: null,
          boundLineIndex: binding.boundLineIndex,
          currentLineText: currentLine,
          originalLineText: binding.originalLineText,
          suggestedLineText: null,
          newSourceTitle: null,
          newSourceAuthor: null,
          newSourceQuote: null,
          newSourceEffectiveAt: null,
          newVersionId: null,
          explanation: `Blocked: the source supporting "${binding.boundValue}" was deleted from Littlebird memory and has no independent remaining support. Remove or rewrite this claim before sending.`
        });
        continue;
      }

      if (live.status === "CONFLICT_ABSTAIN") {
        issues.push({
          claimKey: binding.claimKey,
          label: binding.label,
          kind: "CONFLICT_ABSTAIN",
          boundValue: binding.boundValue,
          liveValue: null,
          boundLineIndex: binding.boundLineIndex,
          currentLineText: currentLine,
          originalLineText: binding.originalLineText,
          suggestedLineText: null,
          newSourceTitle: live.conflictingAccounts[0]?.sourceTitle ?? null,
          newSourceAuthor: live.conflictingAccounts.map((a) => a.author).join(" vs. "),
          newSourceQuote: live.explanation,
          newSourceEffectiveAt: live.conflictingAccounts[0]?.effectiveAt ?? null,
          newVersionId: live.currentVersionId,
          explanation: live.explanation
        });
        continue;
      }

      // 2. Material claim change (e.g., Friday, June 12 -> Monday, June 15)
      if (
        live.currentValue &&
        live.currentValue.toLowerCase() !== binding.boundValue.toLowerCase()
      ) {
        const winnerEntry = live.timeline.find((t) => t.disposition === "CURRENT");
        const baseForSuggestion = userEditedThisLine ? currentLine : binding.originalLineText;
        const occurrencesInOriginal = countOccurrencesInsensitive(
          binding.originalLineText,
          binding.boundValue
        );
        const occurrencesInCurrent = countOccurrencesInsensitive(currentLine, binding.boundValue);

        let suggestedLineText: string | null = null;
        if (!userEditedThisLine && occurrencesInOriginal === 1) {
          const regex = new RegExp(escapeRegExp(binding.boundValue), "i");
          const candidate = binding.originalLineText.replace(regex, live.currentValue);
          const fullCandidateBody = buildBodyWithReplacedLine(
            paragraphs,
            binding.boundLineIndex,
            candidate
          );
          if (
            verifyFullEmailClaim(
              binding.claimKey,
              fullCandidateBody,
              binding.boundLineIndex,
              live.currentValue
            ).ok
          ) {
            suggestedLineText = candidate;
          }
        } else if (userEditedThisLine && occurrencesInCurrent === 1) {
          const regex = new RegExp(escapeRegExp(binding.boundValue), "i");
          const candidate = currentLine.replace(regex, live.currentValue);
          const fullCandidateBody = buildBodyWithReplacedLine(
            paragraphs,
            binding.boundLineIndex,
            candidate
          );
          if (
            verifyFullEmailClaim(
              binding.claimKey,
              fullCandidateBody,
              binding.boundLineIndex,
              live.currentValue
            ).ok
          ) {
            suggestedLineText = candidate;
          }
        } else if (baseForSuggestion) {
          const outgoingCheck = verifyFullEmailClaim(
            binding.claimKey,
            draft.currentBody,
            binding.boundLineIndex,
            live.currentValue
          );
          if (outgoingCheck.reason === "CONTRADICTION" && outgoingCheck.detected.length === 1) {
            const regex = new RegExp(escapeRegExp(outgoingCheck.detected[0]), "i");
            const candidate = baseForSuggestion.replace(regex, live.currentValue);
            const fullCandidateBody = buildBodyWithReplacedLine(
              paragraphs,
              binding.boundLineIndex,
              candidate
            );
            if (
              verifyFullEmailClaim(
                binding.claimKey,
                fullCandidateBody,
                binding.boundLineIndex,
                live.currentValue
              ).ok
            ) {
              suggestedLineText = candidate;
            }
          }
        }

        // Only offer automatic single-line patch when the stale line was NOT edited AND the full-email patch is unambiguous!
        const canAutoPatchCleanly = !userEditedThisLine && suggestedLineText !== null;

        issues.push({
          claimKey: binding.claimKey,
          label: binding.label,
          kind: canAutoPatchCleanly ? "STALE_CLEAN_PATCH" : "STALE_LINE_CONFLICT",
          boundValue: binding.boundValue,
          liveValue: live.currentValue,
          boundLineIndex: binding.boundLineIndex,
          conflictLineIndex: binding.boundLineIndex,
          conflictingExcerpt: currentLine,
          currentLineText: currentLine,
          originalLineText: binding.originalLineText,
          suggestedLineText,
          newSourceTitle: winnerEntry?.sourceTitle ?? null,
          newSourceAuthor: live.confirmedBy,
          newSourceQuote: winnerEntry?.matchedQuote ?? null,
          newSourceEffectiveAt: live.confirmedAt,
          newVersionId: live.currentVersionId,
          explanation: canAutoPatchCleanly
            ? `${binding.label} changed (${binding.boundValue} → ${live.currentValue}) after this card was drafted. Line ${binding.boundLineIndex + 1} can be updated cleanly while keeping your edits to all other paragraphs.`
            : `${binding.label} changed (${binding.boundValue} → ${live.currentValue}), AND line ${binding.boundLineIndex + 1} was manually edited or cannot be patched unambiguously. Resolve the conflict explicitly so your edits are never overwritten.`
        });
        continue;
      }

      // 3. Decision did NOT change — validate what the FULL outgoing email asserts about this claim!
      if (live.currentValue) {
        const outgoingCheck: FullEmailClaimCheck = verifyFullEmailClaim(
          binding.claimKey,
          draft.currentBody,
          binding.boundLineIndex,
          live.currentValue
        );

        if (!outgoingCheck.ok) {
          const winnerEntry = live.timeline.find((t) => t.disposition === "CURRENT");
          const conflictIdx = outgoingCheck.conflictLineIndex ?? binding.boundLineIndex;
          const conflictLine = paragraphs[conflictIdx] ?? "";
          const excerpt = outgoingCheck.conflictingExcerpt ?? conflictLine;

          let suggestedLineText: string | null = null;
          if (conflictIdx === binding.boundLineIndex) {
            if (
              outgoingCheck.reason === "CONTRADICTION" &&
              outgoingCheck.detected.length === 1
            ) {
              const regex = new RegExp(escapeRegExp(outgoingCheck.detected[0]), "i");
              const candidate = conflictLine.replace(regex, live.currentValue);
              const candidateBody = buildBodyWithReplacedLine(paragraphs, conflictIdx, candidate);
              if (
                verifyFullEmailClaim(
                  binding.claimKey,
                  candidateBody,
                  binding.boundLineIndex,
                  live.currentValue
                ).ok
              ) {
                suggestedLineText = candidate;
              }
            }
            if (!suggestedLineText) {
              const fallbackBody = buildBodyWithReplacedLine(
                paragraphs,
                binding.boundLineIndex,
                binding.originalLineText
              );
              if (
                verifyFullEmailClaim(
                  binding.claimKey,
                  fallbackBody,
                  binding.boundLineIndex,
                  live.currentValue
                ).ok
              ) {
                suggestedLineText = binding.originalLineText;
              }
            }
          } else if (excerpt && conflictLine.includes(excerpt)) {
            // Conflict is in a different paragraph (e.g. Line 2 added a contradictory rollout sentence)
            const stripped = conflictLine
              .replace(excerpt, "")
              .replace(/\s{2,}/g, " ")
              .trim();
            if (stripped) {
              const candidateBody = buildBodyWithReplacedLine(paragraphs, conflictIdx, stripped);
              if (
                verifyFullEmailClaim(
                  binding.claimKey,
                  candidateBody,
                  binding.boundLineIndex,
                  live.currentValue
                ).ok
              ) {
                suggestedLineText = stripped;
              }
            }
          }

          const explanation =
            outgoingCheck.reason === "NEGATED"
              ? `Outgoing draft negates confirmed ${binding.label} (${live.currentValue}) on Line ${conflictIdx + 1}: "${excerpt}"`
              : outgoingCheck.reason === "CONTRADICTION"
                ? `Outgoing draft contradicts confirmed ${binding.label} (${live.currentValue}) on Line ${conflictIdx + 1}: "${excerpt}"`
                : outgoingCheck.reason === "AMBIGUOUS"
                  ? `Outgoing draft makes conflicting or ambiguous ${binding.label} claims (confirmed: ${live.currentValue}). Conflicting excerpt on Line ${conflictIdx + 1}: "${excerpt}"`
                  : outgoingCheck.reason === "CONDITIONAL"
                    ? `Outgoing draft uses conditional/uncertain language for confirmed ${binding.label} (${live.currentValue}) on Line ${conflictIdx + 1}: "${excerpt}"`
                    : `Cannot confirm an affirmative commitment to ${binding.label} (${live.currentValue}) in the outgoing draft (checked Line ${conflictIdx + 1}).`;

          issues.push({
            claimKey: binding.claimKey,
            label: binding.label,
            kind: "CLAIM_TEXT_MISMATCH",
            boundValue: binding.boundValue,
            liveValue: live.currentValue,
            boundLineIndex: binding.boundLineIndex,
            conflictLineIndex: conflictIdx,
            conflictingExcerpt: excerpt,
            currentLineText: conflictLine,
            originalLineText: binding.originalLineText,
            suggestedLineText,
            detectedOutgoingValues: outgoingCheck.detected,
            discrepancyReason: outgoingCheck.reason,
            newSourceTitle: winnerEntry?.sourceTitle ?? null,
            newSourceAuthor: live.confirmedBy,
            newSourceQuote: winnerEntry?.matchedQuote ?? null,
            newSourceEffectiveAt: live.confirmedAt,
            newVersionId: live.currentVersionId,
            explanation
          });
        }
      }
    }

    return issues;
  }

  private hydrateDrafts(
    liveSources: SourceRecord[],
    liveDecisions: ResolvedDecision[]
  ): FeedDraftItem[] {
    const rows = this.db
      .prepare("SELECT * FROM feed_drafts ORDER BY draft_id ASC")
      .all() as Array<Record<string, unknown>>;

    return rows.map((r) => {
      const base: Omit<FeedDraftItem, "liveIssues"> = {
        draftId: r.draft_id as string,
        projectId: r.project_id as string,
        recipientName: r.recipient_name as string,
        toEmail: r.to_email as string,
        subject: r.subject as string,
        whyPrepared: r.why_prepared as string,
        originalBody: r.original_body as string,
        currentBody: r.current_body as string,
        status: r.status as FeedDraftItem["status"],
        claimBindings: JSON.parse(r.claim_bindings_json as string) as DraftClaimBinding[],
        sentAt: (r.sent_at as string | null) ?? null,
        sentEmailId: (r.sent_email_id as string | null) ?? null,
        updatedAt: r.updated_at as string
      };
      const liveIssues = this.evaluateDraftIssues(base, liveSources, liveDecisions);
      let computedStatus = base.status;
      if (base.status !== "SENT") {
        if (liveIssues.some((i) => i.kind === "FORGOTTEN_DEPENDENCY")) {
          computedStatus = "BLOCKED_FORGOTTEN_EVIDENCE";
        } else if (liveIssues.length > 0) {
          computedStatus = "NEEDS_RECHECK";
        } else {
          computedStatus = "READY";
        }
      }
      return {
        ...base,
        status: computedStatus,
        liveIssues
      };
    });
  }

  updateFeedDraftBody(draftId: string, nextBody: string): FeedDraftItem {
    return this.withTx(() => {
      const row = this.db
        .prepare("SELECT * FROM feed_drafts WHERE draft_id = ?")
        .get(draftId) as Record<string, unknown> | undefined;
      if (!row) throw new HttpError(404, "DRAFT_NOT_FOUND", `Draft ${draftId} not found.`);
      if (row.status === "SENT") {
        throw new HttpError(409, "ALREADY_SENT", "Cannot edit an already sent email.");
      }

      this.db
        .prepare("UPDATE feed_drafts SET current_body = ?, updated_at = ? WHERE draft_id = ?")
        .run(nextBody, nowIso(), draftId);

      const sources = this.listSources();
      const decisions = resolveDecisions(sources);
      return this.hydrateDrafts(sources, decisions).find((d) => d.draftId === draftId)!;
    });
  }

  /**
   * Resolves a stale Feed draft claim issue:
   *  - mode = "apply_claim_update": ONLY updates the stale claim line (refuses if user edited that exact line
   *    unless mode === "use_suggested_line" or "save_resolved_line"!), preserving edits to all other paragraphs!
   *  - mode = "use_suggested_line": user explicitly chose to replace their edited line with the suggested updated line.
   *  - mode = "save_resolved_line": user manually edited the conflicted line (customLineText) and confirmed rebinding.
   */
  resolveFeedRecheck(
    draftId: string,
    claimKey: string,
    mode: "apply_claim_update" | "use_suggested_line" | "save_resolved_line",
    customLineText?: string
  ): FeedDraftItem {
    return this.withTx(() => {
      const sources = this.listSources();
      const decisions = resolveDecisions(sources);
      const draft = this.hydrateDrafts(sources, decisions).find((d) => d.draftId === draftId);
      if (!draft) throw new HttpError(404, "DRAFT_NOT_FOUND", `Draft ${draftId} not found.`);
      if (draft.status === "SENT") {
        throw new HttpError(409, "ALREADY_SENT", "Draft has already been sent.");
      }

      const issue = draft.liveIssues.find((i) => i.claimKey === claimKey);
      if (!issue) {
        throw new HttpError(400, "NO_ACTIVE_ISSUE", `No stale claim issue found for ${claimKey}.`);
      }
      if (issue.kind === "FORGOTTEN_DEPENDENCY") {
        throw new HttpError(
          409,
          "DEPENDENCY_FORGOTTEN",
          "Cannot auto-patch a claim whose source was deleted. Edit/remove the claim manually."
        );
      }
      if (
        (issue.kind === "STALE_LINE_CONFLICT" || issue.kind === "CLAIM_TEXT_MISMATCH") &&
        mode === "apply_claim_update"
      ) {
        throw new HttpError(
          409,
          "LINE_EDIT_CONFLICT",
          "This line was manually edited or contradicts the confirmed claim — resolve the conflict explicitly instead of auto-patching."
        );
      }

      const paragraphs = splitParagraphs(draft.currentBody);
      let replacementLine: string;
      if (mode === "save_resolved_line") {
        if (!customLineText?.trim()) {
          throw new HttpError(400, "EMPTY_LINE", "Resolved line cannot be empty.");
        }
        replacementLine = customLineText.trim();
      } else {
        if (!issue.suggestedLineText) {
          throw new HttpError(400, "NO_SUGGESTION", "No unambiguous replacement line available.");
        }
        replacementLine = issue.suggestedLineText;
      }

      const liveDecision = decisions.find((d) => d.decisionKey === claimKey);
      if (!liveDecision || liveDecision.status !== "CONFIRMED" || !liveDecision.currentValue) {
        throw new HttpError(
          409,
          "NO_CONFIRMED_DECISION",
          `Cannot rebind ${issue.label}: no confirmed project decision exists.`
        );
      }

      const targetLineIdx = issue.conflictLineIndex ?? issue.boundLineIndex;
      const updatedBody = buildBodyWithReplacedLine(paragraphs, targetLineIdx, replacementLine);

      // Apply full-email semantic validation across EVERY binding affected by this resolution!
      const bindingsToValidate = draft.claimBindings.filter(
        (b) => b.claimKey === claimKey || b.boundLineIndex === targetLineIdx
      );
      for (const b of bindingsToValidate) {
        const targetDecision = decisions.find((d) => d.decisionKey === b.claimKey);
        const expectedVal = targetDecision?.currentValue ?? b.boundValue;
        const check = verifyFullEmailClaim(b.claimKey, updatedBody, b.boundLineIndex, expectedVal);
        if (!check.ok) {
          const excerptPart = check.conflictingExcerpt ? ` ("${check.conflictingExcerpt}")` : "";
          const detail =
            check.reason === "NEGATED"
              ? `resolved email negates confirmed ${expectedVal}${excerptPart}`
              : check.reason === "CONTRADICTION"
                ? `resolved email contradicts confirmed ${expectedVal}${excerptPart}`
                : check.reason === "CONDITIONAL"
                  ? `resolved email uses conditional/uncertain language for ${expectedVal}${excerptPart}`
                  : check.reason === "AMBIGUOUS"
                    ? `resolved email contains conflicting claims (${check.detected.join(", ")})${excerptPart}`
                    : `resolved email does not affirmatively commit to confirmed ${b.label} (${expectedVal})`;
          throw new HttpError(
            409,
            "INVALID_CLAIM_RESOLUTION",
            `Cannot rebind ${b.label} to ${expectedVal}: ${detail}.`,
            {
              claimKey: b.claimKey,
              expectedValue: expectedVal,
              conflictingExcerpt: check.conflictingExcerpt,
              detectedOutgoingValues: check.detected,
              discrepancyReason: check.reason
            }
          );
        }
      }

      const updatedBindings = draft.claimBindings.map((b) =>
        b.claimKey === claimKey
          ? {
              ...b,
              boundValue: liveDecision.currentValue ?? b.boundValue,
              boundVersionId: liveDecision.currentVersionId ?? b.boundVersionId,
              originalLineText:
                targetLineIdx === b.boundLineIndex ? replacementLine : b.originalLineText,
              boundSourceIds: [...liveDecision.supportingSourceIds]
            }
          : b
      );

      const ts = nowIso();
      this.db
        .prepare(`
          UPDATE feed_drafts
          SET current_body = ?, claim_bindings_json = ?, status = 'READY', updated_at = ?
          WHERE draft_id = ?
        `)
        .run(updatedBody, JSON.stringify(updatedBindings), ts, draftId);

      this.db
        .prepare(
          "INSERT INTO feed_audit (event_id, draft_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run(
          makeId("faud"),
          draftId,
          mode === "apply_claim_update" ? "CLAIM_PATCHED_CLEAN" : "LINE_CONFLICT_RESOLVED",
          `Updated ${issue.label} (${issue.boundValue} → ${liveDecision.currentValue}) on line ${issue.boundLineIndex + 1} via ${mode}; all other paragraphs preserved.`,
          ts
        );

      return this.hydrateDrafts(sources, decisions).find((d) => d.draftId === draftId)!;
    });
  }

  /**
   * Atomic approval-time recheck & mock send inside ONE SQLite BEGIN IMMEDIATE transaction.
   * On ANY stale fact, line edit conflict, or forgotten dependency:
   *  - Logs SEND_BLOCKED in feed_audit
   *  - Inserts ZERO rows into mock_sent_emails
   *  - Throws 409 with exact issue list and provenance!
   */
  approveFeedDraft(draftId: string): { draft: FeedDraftItem; sentEmail: MockSentEmail } {
    let blockedErr: HttpError | null = null;
    const out = this.withTx(() => {
      const sources = this.listSources();
      const decisions = resolveDecisions(sources);
      const draft = this.hydrateDrafts(sources, decisions).find((d) => d.draftId === draftId);
      if (!draft) throw new HttpError(404, "DRAFT_NOT_FOUND", `Draft ${draftId} not found.`);
      if (draft.status === "SENT") {
        throw new HttpError(409, "ALREADY_SENT", "This draft has already been sent.");
      }

      if (draft.liveIssues.length > 0) {
        const primary = draft.liveIssues[0];
        const code =
          primary.kind === "FORGOTTEN_DEPENDENCY"
            ? "DEPENDENCY_FORGOTTEN"
            : primary.kind === "STALE_LINE_CONFLICT"
              ? "STALE_LINE_CONFLICT"
              : primary.kind === "CLAIM_TEXT_MISMATCH"
                ? primary.discrepancyReason === "AMBIGUOUS" ||
                  primary.discrepancyReason === "CONDITIONAL"
                  ? "CLAIM_TEXT_AMBIGUOUS"
                  : primary.discrepancyReason === "UNLOCATABLE"
                    ? "CLAIM_TEXT_UNLOCATABLE"
                    : "CLAIM_TEXT_CONTRADICTION"
                : "STALE_FACT_CONFLICT";
        const newStatus =
          primary.kind === "FORGOTTEN_DEPENDENCY"
            ? "BLOCKED_FORGOTTEN_EVIDENCE"
            : "NEEDS_RECHECK";
        const ts = nowIso();
        this.db
          .prepare("UPDATE feed_drafts SET status = ?, updated_at = ? WHERE draft_id = ?")
          .run(newStatus, ts, draftId);
        this.db
          .prepare(
            "INSERT INTO feed_audit (event_id, draft_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .run(
            makeId("faud"),
            draftId,
            "APPROVAL_BLOCKED",
            `[${code}] ${primary.explanation} Zero mock emails sent.`,
            ts
          );

        blockedErr = new HttpError(409, code, primary.explanation, {
          issues: draft.liveIssues
        });
        return null;
      }

      const ts = nowIso();
      const sentId = makeId("sent");
      const allSourceIds = Array.from(
        new Set(draft.claimBindings.flatMap((b) => b.boundSourceIds))
      );

      this.db
        .prepare(`
          INSERT INTO mock_sent_emails (
            sent_id, project_id, draft_id, to_email, subject, body, sent_at, source_ids_json, is_external_immutable
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)
        `)
        .run(
          sentId,
          draft.projectId,
          draft.draftId,
          draft.toEmail,
          draft.subject,
          draft.currentBody,
          ts,
          JSON.stringify(allSourceIds)
        );

      this.db
        .prepare(
          "UPDATE feed_drafts SET status = 'SENT', sent_at = ?, sent_email_id = ?, updated_at = ? WHERE draft_id = ?"
        )
        .run(ts, sentId, ts, draftId);

      this.db
        .prepare(
          "INSERT INTO feed_audit (event_id, draft_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)"
        )
        .run(
          makeId("faud"),
          draftId,
          "APPROVED_AND_SENT",
          `All ${draft.claimBindings.length} bound claim(s) verified current at approval time. Recorded mock send ${sentId}.`,
          ts
        );

      const updatedDraft = this.hydrateDrafts(sources, decisions).find(
        (d) => d.draftId === draftId
      )!;
      const sentEmail: MockSentEmail = {
        sentId,
        projectId: draft.projectId,
        draftId: draft.draftId,
        toEmail: draft.toEmail,
        subject: draft.subject,
        body: draft.currentBody,
        sentAt: ts,
        sourceIds: allSourceIds,
        isExternalImmutable: true
      };
      return { draft: updatedDraft, sentEmail };
    });

    if (blockedErr) throw blockedErr;
    return out!;
  }

  /**
   * Injects one of the named synthetic demo scenarios cleanly into SQLite and rebuilds summary.
   */
  injectScenario(
    scenario:
      | "late_discovered_memo"
      | "rollout_moved_monday"
      | "unrelated_noise"
      | "billing_conflict"
      | "rejected_proposal_60"
  ): { message: string } {
    return this.withTx(() => {
      if (scenario === "late_discovered_memo") {
        this.insertSourceRow(SCENARIO_SOURCES.lateDiscoveredMemo);
        this.writeRebuiltSummaryRow();
        return {
          message:
            "Injected late-discovered Monday memo ($46/seat, captured Thu Jun 11 16:30 UTC). Query 'As of Tuesday' to verify it cannot leak backward."
        };
      }
      if (scenario === "rollout_moved_monday") {
        this.insertSourceRow(SCENARIO_SOURCES.rolloutMovedMonday);
        this.writeRebuiltSummaryRow();
        return {
          message:
            "Claire Bennett confirmed moving rollout to Monday, June 15. Pending client rollout draft now triggers Approval Recheck."
        };
      }
      if (scenario === "unrelated_noise") {
        this.insertSourceRow(SCENARIO_SOURCES.unrelatedNoise);
        return {
          message:
            "Captured unrelated #brand-assets SVG upload. Pending Feed approval cards remain green and unaffected."
        };
      }
      if (scenario === "rejected_proposal_60") {
        this.insertSourceRow(SCENARIO_SOURCES.rejectedProposal60);
        this.writeRebuiltSummaryRow();
        return {
          message:
            "Captured owner email: 'I did not approve the proposed $60/seat.' Confirmed $48/seat remains active and $60/seat is logged as IGNORED_REJECTED_PROPOSAL."
        };
      }
      this.insertSourceRow(SCENARIO_SOURCES.billingConflictSales);
      this.insertSourceRow(SCENARIO_SOURCES.billingConflictFinance);
      this.writeRebuiltSummaryRow();
      return {
        message:
          "Injected concurrent equal-authority billing sign-offs (Net-30 VP Sales vs. Net-60 VP Finance) — Billing Terms now abstains and asks for confirmation."
      };
    });
  }

  private resolveForgetSelection(selector: {
    sourceIds?: string[];
    fromTime?: string;
    toTime?: string;
  }): SourceRecord[] {
    const all = this.listSources();
    if (selector.sourceIds && selector.sourceIds.length > 0) {
      const idSet = new Set(selector.sourceIds);
      return all.filter((s) => idSet.has(s.sourceId));
    }
    if (selector.fromTime && selector.toTime) {
      const fromMs = Date.parse(selector.fromTime);
      const toMs = Date.parse(selector.toTime);
      return all.filter((s) => {
        const t = Date.parse(s.capturedAt);
        return t >= fromMs && t <= toMs;
      });
    }
    return [];
  }

  previewForget(selector: {
    sourceIds?: string[];
    fromTime?: string;
    toTime?: string;
  }): ForgetPreviewResult {
    const allSources = this.listSources();
    const toDelete = this.resolveForgetSelection(selector);
    if (toDelete.length === 0) {
      throw new HttpError(400, "EMPTY_FORGET_SELECTION", "Select at least one active source to forget.");
    }

    const deleteSet = new Set(toDelete.map((s) => s.sourceId));
    const remainingSources = allSources.filter((s) => !deleteSet.has(s.sourceId));
    const titleById = new Map(allSources.map((s) => [s.sourceId, s.title]));

    const beforeDecisions = resolveDecisions(allSources);
    const afterDecisions = resolveDecisions(remainingSources);
    const afterByKey = new Map(afterDecisions.map((d) => [d.decisionKey, d]));

    const factsLosingAllSupport: ForgetPreviewResult["factsLosingAllSupport"] = [];
    const factsRetainedWithIndependentSupport: ForgetPreviewResult["factsRetainedWithIndependentSupport"] =
      [];

    for (const before of beforeDecisions) {
      if (before.status !== "CONFIRMED" || !before.currentValue) continue;
      const touched = before.supportingSourceIds.some((id) => deleteSet.has(id));
      const after = afterByKey.get(before.decisionKey);

      if (!after || after.status === "NO_EVIDENCE") {
        factsLosingAllSupport.push({
          decisionKey: before.decisionKey,
          label: before.label,
          previousValue: before.currentValue,
          reason: `Sole supporting source(s) selected for deletion — fact will be removed from Decisions, Summary, Chat, and MCP.`
        });
      } else if (after.status === "CONFIRMED" && after.currentValue) {
        if (touched || after.supportingSourceIds.length > 0) {
          factsRetainedWithIndependentSupport.push({
            decisionKey: after.decisionKey,
            label: after.label,
            value: after.currentValue,
            remainingSourceIds: after.supportingSourceIds,
            remainingSourceTitles: after.supportingSourceIds.map((id) => titleById.get(id) ?? id)
          });
        }
      }
    }

    // Pending Feed drafts that rely on deleted sources
    const draftsAfter = this.hydrateDrafts(remainingSources, afterDecisions);
    const dependentPendingDrafts: ForgetPreviewResult["dependentPendingDrafts"] = draftsAfter
      .filter(
        (d) =>
          d.status !== "SENT" &&
          d.liveIssues.some((i) => i.kind === "FORGOTTEN_DEPENDENCY")
      )
      .map((d) => ({
        draftId: d.draftId,
        subject: d.subject,
        toEmail: d.toEmail,
        affectedClaims: d.liveIssues
          .filter((i) => i.kind === "FORGOTTEN_DEPENDENCY")
          .map((i) => `${i.label} (${i.boundValue})`),
        action: "FLAG_AND_BLOCK" as const
      }));

    // Summary impact
    const currentSummary = this.getProjectSummary();
    const nextSummary = this.buildSummaryFromSources(remainingSources);
    const nextBulletKeys = new Set(nextSummary.bullets.map((b) => b.key));
    const bulletsRemoved = currentSummary.bullets
      .filter((b) => !nextBulletKeys.has(b.key))
      .map((b) => `${b.label}: ${b.text}`);
    const bulletsRetained = nextSummary.bullets.map((b) => `${b.label}: ${b.text}`);

    // Already-sent external emails that referenced any deleted source
    const sentEmails = this.listMockSentEmails();
    const externalImmutableSentEmails = sentEmails
      .filter((e) => e.sourceIds.some((id) => deleteSet.has(id)))
      .map((e) => ({
        sentId: e.sentId,
        toEmail: e.toEmail,
        subject: e.subject,
        sentAt: e.sentAt,
        warning: `Already delivered externally to ${e.toEmail} on ${e.sentAt} — deleting Littlebird memory cannot recall delivered emails from recipients' inboxes.`
      }));

    const selectedSourceIds = toDelete.map((s) => s.sourceId).sort();
    const planHash = sha256Short({
      selectedSourceIds,
      dependentDraftIds: dependentPendingDrafts.map((d) => d.draftId).sort(),
      summaryRev: currentSummary.summaryRevision,
      sourceCount: allSources.length
    });

    return {
      planHash,
      selectedSourceIds,
      sourcesToDelete: toDelete.map((s) => ({
        sourceId: s.sourceId,
        title: s.title,
        sourceType: s.sourceType,
        effectiveAt: s.effectiveAt,
        capturedAt: s.capturedAt,
        excerpt: s.rawText
      })),
      factsLosingAllSupport,
      factsRetainedWithIndependentSupport,
      dependentPendingDrafts,
      summaryImpact: {
        currentRevision: currentSummary.summaryRevision,
        willRebuild: true,
        bulletsRemoved,
        bulletsRetained
      },
      retrievalImpact: {
        chatPurgedImmediately: true,
        mcpPurgedImmediately: true
      },
      externalImmutableSentEmails
    };
  }

  /**
   * Executes Forget atomically inside ONE SQLite BEGIN IMMEDIATE transaction:
   *  1. Validates planHash (rejects stale previews with 409 STALE_FORGET_PREVIEW)
   *  2. Hard-deletes selected rows from `sources` (zero confidential text left in memory tables!)
   *  3. Flags dependent pending `feed_drafts` as BLOCKED_FORGOTTEN_EVIDENCE
   *  4. Rebuilds `project_summaries` strictly from remaining non-deleted sources
   *  5. Logs redacted `forget_audits` record
   */
  executeForget(
    selector: { sourceIds?: string[]; fromTime?: string; toTime?: string },
    expectedPlanHash: string
  ): { audit: ForgetAuditRecord; summary: ProjectSummary } {
    return this.withTx(() => {
      const preview = this.previewForget(selector);
      if (preview.planHash !== expectedPlanHash) {
        throw new HttpError(
          409,
          "STALE_FORGET_PREVIEW",
          "Project sources or pending drafts changed since Forget Preview was computed. Re-run preview before deleting."
        );
      }

      const ts = nowIso();
      const delStmt = this.db.prepare("DELETE FROM sources WHERE source_id = ?");
      for (const id of preview.selectedSourceIds) {
        delStmt.run(id);
      }

      const flaggedDraftIds: string[] = [];
      for (const dep of preview.dependentPendingDrafts) {
        this.db
          .prepare(
            "UPDATE feed_drafts SET status = 'BLOCKED_FORGOTTEN_EVIDENCE', updated_at = ? WHERE draft_id = ?"
          )
          .run(ts, dep.draftId);
        this.db
          .prepare(
            "INSERT INTO feed_audit (event_id, draft_id, action, detail, created_at) VALUES (?, ?, ?, ?, ?)"
          )
          .run(
            makeId("faud"),
            dep.draftId,
            "FLAGGED_BY_FORGET",
            `Send blocked after source deletion: ${dep.affectedClaims.join(", ")} no longer supported.`,
            ts
          );
        flaggedDraftIds.push(dep.draftId);
      }

      const rebuiltSummary = this.writeRebuiltSummaryRow();
      const forgetId = makeId("fgt");
      const titles = preview.sourcesToDelete.map((s) => s.title);

      this.db
        .prepare(`
          INSERT INTO forget_audits (
            forget_id, plan_hash, deleted_source_ids_json, deleted_source_titles_json,
            flagged_draft_ids_json, rebuilt_summary_revision, executed_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?)
        `)
        .run(
          forgetId,
          expectedPlanHash,
          JSON.stringify(preview.selectedSourceIds),
          JSON.stringify(titles),
          JSON.stringify(flaggedDraftIds),
          rebuiltSummary.summaryRevision,
          ts
        );

      return {
        audit: {
          forgetId,
          planHash: expectedPlanHash,
          deletedSourceIds: preview.selectedSourceIds,
          deletedSourceTitles: titles,
          flaggedDraftIds,
          rebuiltSummaryRevision: rebuiltSummary.summaryRevision,
          executedAt: ts
        },
        summary: rebuiltSummary
      };
    });
  }

  /**
   * Shared retrieval engine backing BOTH in-app Chat Search AND the real MCP `search_memory` tool.
   * Reads strictly from live non-deleted `sources` in SQLite WAL, honoring bitemporal `asOf` when supplied.
   */
  searchMemory(query: string, asOf?: string | null): SearchMemoryResponse {
    const clean = query.trim();
    const allSources = this.listSources();
    const asOfMs = asOf ? Date.parse(asOf) : null;

    const visibleSources =
      asOfMs !== null
        ? allSources.filter(
            (s) => Date.parse(s.capturedAt) <= asOfMs && Date.parse(s.effectiveAt) <= asOfMs
          )
        : allSources;

    const tokens = clean
      .toLowerCase()
      .split(/[\s,;:!?()]+/)
      .filter((t) => t.length >= 2);

    const hits: SearchHit[] = [];
    for (const s of visibleSources) {
      const hay = `${s.title} ${s.author} ${s.rawText} ${s.tag}`.toLowerCase();
      let score = 0;
      if (clean.length > 0 && hay.includes(clean.toLowerCase())) {
        score += 10;
      }
      for (const tok of tokens) {
        if (hay.includes(tok)) score += 2;
      }
      if (score > 0 || clean.length === 0) {
        hits.push({
          sourceId: s.sourceId,
          sourceType: s.sourceType,
          title: s.title,
          author: s.author,
          effectiveAt: s.effectiveAt,
          capturedAt: s.capturedAt,
          snippet: s.rawText,
          score
        });
      }
    }

    hits.sort((a, b) => b.score - a.score || Date.parse(b.effectiveAt) - Date.parse(a.effectiveAt));

    const decisions = resolveDecisions(visibleSources, { asOf });
    const matchingDecisions = decisions
      .filter((d) => {
        if (d.status === "NO_EVIDENCE") return false;
        if (clean.length === 0) return true;
        const hay = `${d.label} ${d.decisionKey} ${d.currentValue ?? ""} ${d.explanation}`.toLowerCase();
        return hay.includes(clean.toLowerCase()) || tokens.some((t) => hay.includes(t));
      })
      .map((d) => ({
        decisionKey: d.decisionKey,
        label: d.label,
        status: d.status,
        currentValue: d.currentValue,
        confirmedBy: d.confirmedBy
      }));

    return {
      query: clean,
      asOf: asOf ?? null,
      totalHits: hits.length,
      hits,
      matchingDecisions
    };
  }

  listMockSentEmails(): MockSentEmail[] {
    const rows = this.db
      .prepare("SELECT * FROM mock_sent_emails ORDER BY sent_at DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      sentId: r.sent_id as string,
      projectId: r.project_id as string,
      draftId: (r.draft_id as string | null) ?? null,
      toEmail: r.to_email as string,
      subject: r.subject as string,
      body: r.body as string,
      sentAt: r.sent_at as string,
      sourceIds: JSON.parse(r.source_ids_json as string) as string[],
      isExternalImmutable: Boolean(r.is_external_immutable)
    }));
  }

  listFeedAudit(): FeedAuditEvent[] {
    const rows = this.db
      .prepare("SELECT * FROM feed_audit ORDER BY rowid DESC LIMIT 20")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      eventId: r.event_id as string,
      draftId: r.draft_id as string,
      action: r.action as string,
      detail: r.detail as string,
      createdAt: r.created_at as string
    }));
  }

  listForgetHistory(): ForgetAuditRecord[] {
    const rows = this.db
      .prepare("SELECT * FROM forget_audits ORDER BY rowid DESC")
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      forgetId: r.forget_id as string,
      planHash: r.plan_hash as string,
      deletedSourceIds: JSON.parse(r.deleted_source_ids_json as string) as string[],
      deletedSourceTitles: JSON.parse(r.deleted_source_titles_json as string) as string[],
      flaggedDraftIds: JSON.parse(r.flagged_draft_ids_json as string) as string[],
      rebuiltSummaryRevision: Number(r.rebuilt_summary_revision),
      executedAt: r.executed_at as string
    }));
  }

  getWorkspaceState(asOf?: string | null): WorkbenchStateResponse {
    const sources = this.listSources();
    const decisions = resolveDecisions(sources, { asOf });
    const liveDecisions = asOf ? resolveDecisions(sources) : decisions;
    const feedDrafts = this.hydrateDrafts(sources, liveDecisions);
    const sourceIds = new Set(sources.map((s) => s.sourceId));

    return {
      projectId: PROJECT_ID,
      projectName: PROJECT_NAME,
      schemaVersion: LATEST_SCHEMA_VERSION,
      asOf: asOf ?? null,
      asOfDefinition: AS_OF_DEFINITION,
      sources,
      decisions,
      feedDrafts,
      feedAudit: this.listFeedAudit(),
      mockSentEmails: this.listMockSentEmails(),
      projectSummary: this.getProjectSummary(),
      forgetHistory: this.listForgetHistory(),
      scenarioFlags: {
        reopenedOldSlideInjected: sourceIds.has("src_slide_thu_reopen"),
        lateDiscoveredMemoInjected: sourceIds.has("src_email_thu_late_memo"),
        rolloutMovedToMondayInjected: sourceIds.has("src_email_thu_rollout_monday"),
        unrelatedNoiseInjected: sourceIds.has("src_slack_thu_noise"),
        billingConflictInjected:
          sourceIds.has("src_email_thu_billing_sales") &&
          sourceIds.has("src_email_thu_billing_finance"),
        rejectedProposal60Injected: sourceIds.has("src_email_thu_reject_60"),
        discountSegmentForgotten: !sourceIds.has("src_mtg_thu_discount")
      }
    };
  }
}
