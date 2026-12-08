import React, { useEffect, useState } from "react";
import type { ClaimRecheckIssue, FeedDraftItem, WorkbenchStateResponse } from "../../shared/types.js";
import {
  ApiError,
  approveFeedDraftApi,
  injectScenarioApi,
  resolveFeedRecheckApi,
  updateFeedDraftBodyApi
} from "../api.js";

interface Props {
  state: WorkbenchStateResponse;
  onStateChange: (next: WorkbenchStateResponse) => void;
  onBanner: (b: { tone: "green" | "amber" | "danger" | "info"; text: string } | null) => void;
}

function splitParagraphs(body: string): string[] {
  return body.split("\n\n");
}

function statusBadge(d: FeedDraftItem) {
  if (d.status === "SENT") return <span className="pill pill-green">Sent (Mock)</span>;
  if (d.status === "BLOCKED_FORGOTTEN_EVIDENCE") {
    return <span className="pill pill-danger">Blocked · Forgotten Source</span>;
  }
  if (d.status === "NEEDS_RECHECK" || d.liveIssues.length > 0) {
    return <span className="pill pill-amber">Recheck Required</span>;
  }
  return <span className="pill pill-green">Verified · Ready</span>;
}

export const FeedRecheckView: React.FC<Props> = ({ state, onStateChange, onBanner }) => {
  const [selectedId, setSelectedId] = useState<string>(
    state.feedDrafts.find((d) => d.draftId === "draft_rollout_client")?.draftId ??
      state.feedDrafts[0]?.draftId ??
      "draft_rollout_client"
  );
  const [busy, setBusy] = useState(false);
  const [paragraphs, setParagraphs] = useState<string[]>([]);
  const [dirty, setDirty] = useState(false);
  const [conflictDraftLines, setConflictDraftLines] = useState<Record<string, string>>({});

  const selected =
    state.feedDrafts.find((d) => d.draftId === selectedId) ?? state.feedDrafts[0];

  useEffect(() => {
    if (!selected) return;
    setParagraphs(splitParagraphs(selected.currentBody));
    setDirty(false);
    const nextConflicts: Record<string, string> = {};
    for (const iss of selected.liveIssues) {
      if (iss.kind === "STALE_LINE_CONFLICT" || iss.kind === "CLAIM_TEXT_MISMATCH") {
        nextConflicts[iss.claimKey] = iss.suggestedLineText ?? iss.currentLineText;
      }
    }
    setConflictDraftLines(nextConflicts);
  }, [selected?.draftId, selected?.currentBody, selected?.updatedAt]);

  const handleParagraphEdit = (idx: number, val: string) => {
    setParagraphs((prev) => {
      const copy = [...prev];
      copy[idx] = val;
      return copy;
    });
    setDirty(true);
  };

  const persistEditsIfDirty = async (): Promise<FeedDraftItem | null> => {
    if (!selected) return null;
    if (!dirty) return selected;
    const res = await updateFeedDraftBodyApi(selected.draftId, paragraphs.join("\n\n"));
    onStateChange(res.state);
    setDirty(false);
    return res.draft;
  };

  const handleSaveEdits = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await persistEditsIfDirty();
      onBanner({ tone: "green", text: "Saved your manual draft edits." });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Save failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!selected) return;
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const res = await approveFeedDraftApi(selected.draftId);
      onStateChange(res.state);
      onBanner({
        tone: "green",
        text: `Approved & sent via mock sender (${res.sentEmail.sentId}) — all bound claims verified current.`
      });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        onBanner({
          tone: "danger",
          text: `[409 ${err.code}] Send blocked — 0 mock emails sent. ${err.message}`
        });
        // Refresh state to surface updated audit & status
        const refreshed = await fetch("/api/state").then((r) => r.json());
        onStateChange(refreshed);
      } else {
        onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Approval failed" });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleResolveIssue = async (
    issue: ClaimRecheckIssue,
    mode: "apply_claim_update" | "use_suggested_line" | "save_resolved_line"
  ) => {
    if (!selected) return;
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const customLine =
        mode === "save_resolved_line" ? conflictDraftLines[issue.claimKey] : undefined;
      const res = await resolveFeedRecheckApi(selected.draftId, issue.claimKey, mode, customLine);
      onStateChange(res.state);
      onBanner({
        tone: "green",
        text:
          mode === "apply_claim_update"
            ? `Updated only Line ${issue.boundLineIndex + 1} (${issue.boundValue} → ${issue.liveValue}); your manual edits to other paragraphs were preserved.`
            : `Resolved stale-line conflict on Line ${issue.boundLineIndex + 1} and rebound claim to ${issue.liveValue}.`
      });
    } catch (err) {
      const msg =
        err instanceof ApiError
          ? `[${err.status} ${err.code}] ${err.message}`
          : err instanceof Error
            ? err.message
            : "Resolution failed";
      onBanner({ tone: "danger", text: msg });
    } finally {
      setBusy(false);
    }
  };

  const handleInject = async (name: "rollout_moved_monday" | "unrelated_noise") => {
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const res = await injectScenarioApi(name);
      onStateChange(res.state);
      onBanner({ tone: name === "rollout_moved_monday" ? "amber" : "green", text: res.message });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setBusy(false);
    }
  };

  const issueByLine = new Map<number, ClaimRecheckIssue>();
  for (const iss of selected?.liveIssues ?? []) {
    issueByLine.set(iss.conflictLineIndex ?? iss.boundLineIndex, iss);
  }

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Feed Approval Recheck</h1>
          <p className="section-desc">
            Each outgoing Feed draft binds to exact project decision versions. Approval atomically
            rechecks claims before sending—updating only stale claims when you edited elsewhere, or
            surfacing a line conflict if you edited the stale line directly.
          </p>
        </div>
        <div className="actions-row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="btn btn-amber btn-sm"
            disabled={busy || state.scenarioFlags.rolloutMovedToMondayInjected}
            onClick={() => void handleInject("rollout_moved_monday")}
          >
            {state.scenarioFlags.rolloutMovedToMondayInjected
              ? "Rollout Moved → Monday, June 15"
              : "Simulate Owner Change: Rollout Friday → Monday"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || state.scenarioFlags.unrelatedNoiseInjected}
            onClick={() => void handleInject("unrelated_noise")}
          >
            {state.scenarioFlags.unrelatedNoiseInjected
              ? "Unrelated Noise Captured"
              : "+ Capture Unrelated Logo Update"}
          </button>
        </div>
      </div>

      <div className="two-col">
        {/* Left: Feed Cards + Mock Sent Ledger */}
        <div>
          <div className="panel" style={{ padding: 12, marginBottom: 14 }}>
            <div className="section-label">Pending &amp; Sent Feed Approval Cards</div>
            {state.feedDrafts.map((d) => (
              <button
                key={d.draftId}
                type="button"
                className={`list-card ${d.draftId === selected?.draftId ? "selected" : ""}`}
                onClick={() => setSelectedId(d.draftId)}
              >
                <div
                  style={{
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                    gap: 8,
                    marginBottom: 4
                  }}
                >
                  <strong style={{ fontSize: 13 }}>{d.recipientName}</strong>
                  {statusBadge(d)}
                </div>
                <div style={{ fontSize: 13, fontWeight: 500, marginBottom: 4 }}>{d.subject}</div>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)" }}>
                  Bound claims: {d.claimBindings.map((b) => `${b.label} (${b.boundValue})`).join(" · ")}
                </div>
              </button>
            ))}
          </div>

          <div className="panel" style={{ padding: 12 }}>
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                marginBottom: 8
              }}
            >
              <div className="section-label" style={{ margin: 0 }}>
                Mock Sent Email Ledger
              </div>
              <span className="pill">{state.mockSentEmails.length} recorded</span>
            </div>
            {state.mockSentEmails.map((m) => (
              <div key={m.sentId} className="panel-subtle" style={{ marginBottom: 8 }}>
                <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                  <strong style={{ fontSize: 12.5 }}>{m.subject}</strong>
                  <span className="mono" style={{ fontSize: 11, color: "var(--ink-faint)" }}>
                    {m.sentId}
                  </span>
                </div>
                <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 2 }}>
                  To: {m.toEmail}
                </div>
              </div>
            ))}
          </div>
        </div>

        {/* Right: Selected Draft Editor & Recheck Conflict UI */}
        {selected && (
          <div className="panel">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "flex-start",
                gap: 12,
                flexWrap: "wrap",
                marginBottom: 12
              }}
            >
              <div>
                <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                  <strong style={{ fontSize: 16 }}>{selected.subject}</strong>
                  {statusBadge(selected)}
                </div>
                <div style={{ fontSize: 12.5, color: "var(--ink-muted)", marginTop: 3 }}>
                  To: <span className="mono">{selected.toEmail}</span> · {selected.whyPrepared}
                </div>
              </div>
            </div>

            {/* Bound Claims Summary */}
            <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginBottom: 12 }}>
              {selected.claimBindings.map((b) => {
                const iss = selected.liveIssues.find((i) => i.claimKey === b.claimKey);
                return (
                  <span
                    key={b.claimKey}
                    className={`pill ${
                      iss?.kind === "FORGOTTEN_DEPENDENCY" ||
                      iss?.kind === "STALE_LINE_CONFLICT" ||
                      iss?.kind === "CLAIM_TEXT_MISMATCH"
                        ? "pill-danger"
                        : iss
                          ? "pill-amber"
                          : "pill-green"
                    }`}
                  >
                    {b.label}: {b.boundValue}
                    {iss?.kind === "CLAIM_TEXT_MISMATCH"
                      ? ` (draft says ${iss.detectedOutgoingValues?.length ? iss.detectedOutgoingValues.join(", ") : "missing"})`
                      : iss?.liveValue
                        ? ` → ${iss.liveValue}`
                        : iss
                          ? " (blocked)"
                          : " ✓"}
                  </span>
                );
              })}
            </div>

            {/* Active Recheck Issues */}
            {selected.liveIssues.map((iss) => (
              <div
                key={iss.claimKey}
                className={`banner ${
                  iss.kind === "STALE_CLEAN_PATCH" ? "amber" : "danger"
                }`}
                role="alert"
                style={{ display: "block" }}
              >
                <div style={{ fontWeight: 600, marginBottom: 4 }}>
                    {iss.kind === "STALE_CLEAN_PATCH" &&
                      `Material Change Detected: ${iss.boundValue} → ${iss.liveValue} (Line ${iss.boundLineIndex + 1})`}
                    {iss.kind === "STALE_LINE_CONFLICT" &&
                      `Stale Line Edit Conflict: ${iss.boundValue} → ${iss.liveValue} (Line ${iss.boundLineIndex + 1})`}
                    {iss.kind === "CLAIM_TEXT_MISMATCH" &&
                      `Outgoing Claim Mismatch (${iss.discrepancyReason ?? "CONTRADICTION"}): Confirmed ${iss.liveValue} · Conflict on Line ${(iss.conflictLineIndex ?? iss.boundLineIndex) + 1}`}
                    {iss.kind === "FORGOTTEN_DEPENDENCY" &&
                      `Blocked — Source Forgotten: ${iss.label} (${iss.boundValue})`}
                    {iss.kind === "CONFLICT_ABSTAIN" &&
                      `Blocked — Unresolved Conflict on ${iss.label}`}
                </div>
                <div style={{ fontSize: 12.5, marginBottom: 6 }}>{iss.explanation}</div>
                {iss.conflictingExcerpt && iss.kind === "CLAIM_TEXT_MISMATCH" && (
                  <div
                    className="panel-subtle"
                    style={{ color: "var(--ink)", fontSize: 12.5, marginBottom: 8 }}
                  >
                    <strong>
                      Conflicting Excerpt (Line {(iss.conflictLineIndex ?? iss.boundLineIndex) + 1}):
                    </strong>{" "}
                    “{iss.conflictingExcerpt}” · <strong>Confirmed {iss.label}:</strong>{" "}
                    {iss.liveValue}
                  </div>
                )}
                {iss.newSourceTitle && (
                  <div
                    className="panel-subtle"
                    style={{ color: "var(--ink)", fontSize: 12, marginBottom: 8 }}
                  >
                    <strong>New Source:</strong> {iss.newSourceTitle} ({iss.newSourceAuthor}) — “
                    {iss.newSourceQuote}”
                  </div>
                )}

                {iss.kind === "STALE_CLEAN_PATCH" && (
                  <div className="actions-row" style={{ marginTop: 6 }}>
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busy}
                      onClick={() => void handleResolveIssue(iss, "apply_claim_update")}
                    >
                      Update Stale Claim Line Only (Keep My Other Edits)
                    </button>
                  </div>
                )}

                {(iss.kind === "STALE_LINE_CONFLICT" || iss.kind === "CLAIM_TEXT_MISMATCH") && (
                  <div style={{ marginTop: 8 }}>
                    <div className="equal-two-col" style={{ marginBottom: 8 }}>
                      <div className="panel-subtle" style={{ color: "var(--ink)" }}>
                        <div className="section-label">
                          Your Edited Line {(iss.conflictLineIndex ?? iss.boundLineIndex) + 1}
                        </div>
                        <div style={{ fontSize: 12.5 }}>{iss.currentLineText}</div>
                      </div>
                      <div className="panel-subtle" style={{ color: "var(--ink)" }}>
                        <div className="section-label">
                          Suggested Confirmed Line ({iss.liveValue})
                        </div>
                        <div style={{ fontSize: 12.5 }}>
                          {iss.suggestedLineText ?? "(No automatic suggestion — edit line below)"}
                        </div>
                      </div>
                    </div>
                    <label
                      htmlFor={`conflict-resolve-${iss.claimKey}`}
                      className="section-label"
                      style={{ display: "block", color: "inherit" }}
                    >
                      Or edit the resolved line manually (must match confirmed {iss.liveValue}):
                    </label>
                    <textarea
                      id={`conflict-resolve-${iss.claimKey}`}
                      className="textarea"
                      value={conflictDraftLines[iss.claimKey] ?? ""}
                      onChange={(e) =>
                        setConflictDraftLines((prev) => ({
                          ...prev,
                          [iss.claimKey]: e.target.value
                        }))
                      }
                    />
                    <div className="actions-row">
                      {iss.suggestedLineText && (
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          disabled={busy}
                          onClick={() => void handleResolveIssue(iss, "use_suggested_line")}
                        >
                          Use Suggested Confirmed Line
                        </button>
                      )}
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busy || !(conflictDraftLines[iss.claimKey] ?? "").trim()}
                        onClick={() => void handleResolveIssue(iss, "save_resolved_line")}
                      >
                        Save My Resolved Line &amp; Rebind
                      </button>
                    </div>
                  </div>
                )}
              </div>
            ))}

            {/* Paragraph-Level Editable Email Composer */}
            <div className="section-label">
              Email Draft Paragraphs (Edit any paragraph to test untouched-line merge vs. stale-line
              conflict)
            </div>
            {paragraphs.map((p, idx) => {
              const lineIssue = issueByLine.get(idx);
              const boundClaimsHere = selected.claimBindings.filter((b) => b.boundLineIndex === idx);
              return (
                <div
                  key={`${selected.draftId}-line-${idx}`}
                  className={`para-box ${
                    lineIssue?.kind === "STALE_LINE_CONFLICT" ||
                    lineIssue?.kind === "CLAIM_TEXT_MISMATCH" ||
                    lineIssue?.kind === "FORGOTTEN_DEPENDENCY"
                      ? "conflict"
                      : lineIssue
                        ? "stale"
                        : ""
                  }`}
                >
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      gap: 8,
                      marginBottom: 4
                    }}
                  >
                    <label
                      htmlFor={`draft-line-${idx}`}
                      className="section-label"
                      style={{ margin: 0 }}
                    >
                      Line {idx + 1}
                    </label>
                    <div style={{ display: "flex", gap: 5, flexWrap: "wrap" }}>
                      {boundClaimsHere.map((b) => (
                        <span key={b.claimKey} className="pill">
                          Tracks: {b.label}
                        </span>
                      ))}
                    </div>
                  </div>
                  <textarea
                    id={`draft-line-${idx}`}
                    className="textarea"
                    style={{ minHeight: idx === 0 ? 40 : 54 }}
                    disabled={selected.status === "SENT"}
                    value={p}
                    onChange={(e) => handleParagraphEdit(idx, e.target.value)}
                  />
                </div>
              );
            })}

            <div className="actions-row">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || selected.status === "SENT"}
                onClick={() => void handleApprove()}
              >
                {selected.status === "SENT"
                  ? "Already Sent (Mock)"
                  : "Approve & Send (Rechecks Claims)"}
              </button>
              <button
                type="button"
                className="btn"
                disabled={busy || !dirty || selected.status === "SENT"}
                onClick={() => void handleSaveEdits()}
              >
                Save Draft Edits
              </button>
            </div>

            {/* Recheck Audit Log */}
            {state.feedAudit.length > 0 && (
              <div style={{ marginTop: 16 }}>
                <div className="section-label">Approval Recheck Audit Log</div>
                {state.feedAudit.slice(0, 5).map((ev) => (
                  <div key={ev.eventId} className="panel-subtle" style={{ marginBottom: 6, fontSize: 12 }}>
                    <span className="pill" style={{ marginRight: 6 }}>
                      {ev.action}
                    </span>
                    {ev.detail}
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
