import "./feed.css";
import React, { useEffect, useState } from "react";
import type { ClaimRecheckIssue, FeedDraftItem, WorkbenchStateResponse } from "../../shared/types.js";
import {
  ApiError,
  approveFeedDraftApi,
  fetchState,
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
  if (d.status === "SENT") return <span className="pill pill-green">Sent locally</span>;
  if (d.status === "BLOCKED_FORGOTTEN_EVIDENCE") {
    return <span className="pill pill-danger">Source removed</span>;
  }
  if (d.status === "NEEDS_RECHECK" || d.liveIssues.length > 0) {
    return <span className="pill pill-amber">Needs review</span>;
  }
  return <span className="pill pill-green">Ready to review</span>;
}

export const FeedRecheckView: React.FC<Props> = ({ state, onStateChange, onBanner }) => {
  const [selectedId, setSelectedId] = useState<string>(
    state.feedDrafts.find((d) => d.draftId === "draft_rollout_client")?.draftId ??
      state.feedDrafts[0]?.draftId ??
      "draft_rollout_client"
  );
  const [busy, setBusy] = useState(false);
  const [paragraphs, setParagraphs] = useState<string[]>([]);
  const [notice, setNotice] = useState<{ tone: "green" | "danger" | "amber"; text: string } | null>(null);
  const [dirty, setDirty] = useState(false);
  const [conflictDraftLines, setConflictDraftLines] = useState<Record<string, string>>({});

  const selected = state.feedDrafts.find((d) => d.draftId === selectedId) ?? state.feedDrafts[0];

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
    setNotice(null);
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
    onBanner(null);
    setBusy(true);
    try {
      await persistEditsIfDirty();
      setNotice({ tone: "green", text: "Draft saved. Facts will be checked again on approval." });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Save failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleApprove = async () => {
    if (!selected) return;
    onBanner(null);
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const res = await approveFeedDraftApi(selected.draftId);
      onStateChange(res.state);
      setNotice({ tone: "green", text: "All checks passed. Saved to the local outbox." });
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) {
        setNotice({ tone: "danger", text: "Send blocked. Resolve the flagged facts first." });
        try {
          onStateChange(await fetchState());
        } catch {
          onBanner({ tone: "danger", text: "Could not refresh the draft. Reload to check its status." });
        }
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
    onBanner(null);
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const customLine = mode === "save_resolved_line" ? conflictDraftLines[issue.claimKey] : undefined;
      const res = await resolveFeedRecheckApi(selected.draftId, issue.claimKey, mode, customLine);
      onStateChange(res.state);
      const before = splitParagraphs(selected.originalBody);
      const saved = splitParagraphs(res.draft.currentBody);
      const unchanged = paragraphs.filter((text, i) => text !== before[i] && text === saved[i]).length;
      setNotice({
        tone: "green",
        text: "Updated the flagged line." + (unchanged ? " Your other edits are intact." : "")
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
    onBanner(null);
    setBusy(true);
    try {
      await persistEditsIfDirty();
      const res = await injectScenarioApi(name);
      onStateChange(res.state);
      setNotice(
        name === "rollout_moved_monday"
          ? null
          : { tone: "green", text: "Logo updated. No change to the renewal terms." }
      );
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setBusy(false);
    }
  };

  async function changeDraft(id: string) {
    setBusy(true);
    try {
      await persistEditsIfDirty();
      onBanner(null);
      setNotice(null);
      setSelectedId(id);
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Could not save this draft." });
    } finally {
      setBusy(false);
    }
  }

  const issueByLine = new Map<number, ClaimRecheckIssue>();
  for (const iss of selected?.liveIssues ?? []) {
    issueByLine.set(iss.conflictLineIndex ?? iss.boundLineIndex, iss);
  }

  if (!selected) return <p>No drafts available.</p>;
  const sent = selected.status === "SENT";
  const issues = sent ? [] : selected.liveIssues;
  const sends = state.mockSentEmails.filter((m) => m.draftId === selected.draftId).length;
  const original = splitParagraphs(selected.originalBody);
  const intro = "Thanks for taking the time today. I’ll share the notes with your team.";
  const rollout = selected.draftId === "draft_rollout_client";
  const moved = state.scenarioFlags.rolloutMovedToMondayInjected;
  return (
    <section className="lb-feed">
      <div className="lf-row lf-head">
        <h2 className="lb-title">Review before sending</h2>
        <div className="lf-actions">
          {rollout && (
            <button
              type="button"
              className="btn"
              disabled={busy || sent || moved}
              onClick={() => void handleInject("rollout_moved_monday")}
            >
              {moved ? "Rollout moved to Monday" : "Move rollout to Monday"}
            </button>
          )}
          <select
            aria-label="Selected draft"
            disabled={busy}
            value={selected.draftId}
            onChange={(e) => void changeDraft(e.target.value)}
          >
            {state.feedDrafts.map((d) => (
              <option key={d.draftId} value={d.draftId}>
                {d.draftId === "draft_rollout_client" ? "Rollout email" : d.subject}
              </option>
            ))}
          </select>
        </div>
      </div>
      <div className="lf-layout">
        <article className="panel lf-letter">
          <div className="lf-row lf-recipient">
            <span>
              To　<b>{selected.recipientName}</b>
            </span>
            {dirty ? <span className="pill">Unsaved edits</span> : statusBadge(selected)}
          </div>
          <h3>{selected.subject}</h3>
          <div className="lf-body">
            {paragraphs.map((text, idx) => {
              const issue = issueByLine.get(idx);
              const changed = original[idx] !== text;
              const isClaim = selected.claimBindings.some((c) => c.boundLineIndex === idx);
              return (
                <div
                  key={idx}
                  className={"lf-line " + (issue && !sent ? "lf-urgent" : changed ? "lf-edited" : "")}
                >
                  <textarea
                    aria-label={"Paragraph " + (idx + 1)}
                    id={"draft-line-" + idx}
                    value={text}
                    rows={1}
                    readOnly={sent || busy}
                    onChange={(e) => handleParagraphEdit(idx, e.target.value)}
                  />
                  {changed && !issue && <small>{isClaim ? "Updated" : "Your edit"}</small>}
                </div>
              );
            })}
          </div>
          <div className="lf-row lf-bottom">
            <div className="lf-actions">
              {!sent && rollout && paragraphs[1] === original[1] && (
                <button className="btn btn-sm" disabled={busy} onClick={() => handleParagraphEdit(1, intro)}>
                  Personalize intro
                </button>
              )}
              {!sent && dirty && (
                <button className="btn btn-sm" disabled={busy} onClick={() => void handleSaveEdits()}>
                  Save draft
                </button>
              )}
              {sent && <span className="pill pill-green">Saved to outbox</span>}
            </div>
            <button className="btn btn-primary" disabled={busy || sent} onClick={() => void handleApprove()}>
              {sent ? "Sent locally" : "Approve & send"}
            </button>
          </div>
        </article>
        <aside className="panel lf-checks">
          <div className="lf-row">
            <h3>Fact check</h3>
            <span className="pill">
              {sends} mock {sends === 1 ? "send" : "sends"}
            </span>
          </div>
          <p className="lf-muted">Only this draft · No external emails</p>
          <div role="status">{notice && <p className={"lf-note " + notice.tone}>{notice.text}</p>}</div>
          {issues.map((issue) => {
            const clean = issue.kind === "STALE_CLEAN_PATCH";
            const editable = issue.kind === "STALE_LINE_CONFLICT" || issue.kind === "CLAIM_TEXT_MISMATCH";
            const heading = clean
              ? issue.label + " changed"
              : issue.kind === "FORGOTTEN_DEPENDENCY"
                ? "Supporting source removed"
                : issue.kind === "CONFLICT_ABSTAIN"
                  ? "Conflicting decisions"
                  : "Check your wording";
            return (
              <div className="lf-diff" key={issue.claimKey}>
                <strong>{heading}</strong>
                <div className="lf-compare">
                  <div>
                    <small>Draft</small>
                    <del>{issue.detectedOutgoingValues?.join(", ") || issue.boundValue}</del>
                  </div>
                  <span>→</span>
                  <div>
                    <small>Latest</small>
                    <b>{issue.liveValue || "Unconfirmed"}</b>
                  </div>
                </div>
                {issue.newSourceQuote && (
                  <p>
                    “{issue.newSourceQuote}”
                    <small>
                      {issue.newSourceAuthor} · {issue.newSourceTitle}
                    </small>
                  </p>
                )}
                {clean && (
                  <button
                    className="btn btn-primary"
                    disabled={busy}
                    onClick={() => void handleResolveIssue(issue, "apply_claim_update")}
                  >
                    {issue.claimKey === "rollout_date" ? "Update date only" : "Update this line"}
                  </button>
                )}
                {!clean && <p>{issue.explanation}</p>}
                {editable && (
                  <>
                    <small>Your wording</small>
                    <p>{issue.conflictingExcerpt || issue.currentLineText}</p>
                    {issue.suggestedLineText && (
                      <>
                        <small>Suggested replacement</small>
                        <p>{issue.suggestedLineText}</p>
                        <button
                          className="btn"
                          disabled={busy}
                          onClick={() => void handleResolveIssue(issue, "use_suggested_line")}
                        >
                          Use suggested line
                        </button>
                      </>
                    )}
                    <label>
                      Or resolve manually
                      <textarea
                        aria-label="Resolved line"
                        className="textarea"
                        value={
                          conflictDraftLines[issue.claimKey] ??
                          issue.suggestedLineText ??
                          issue.currentLineText
                        }
                        onChange={(e) =>
                          setConflictDraftLines({ ...conflictDraftLines, [issue.claimKey]: e.target.value })
                        }
                      />
                    </label>
                    <button
                      className="btn"
                      disabled={busy || !conflictDraftLines[issue.claimKey]?.trim()}
                      onClick={() => void handleResolveIssue(issue, "save_resolved_line")}
                    >
                      Save resolved line
                    </button>
                  </>
                )}
              </div>
            );
          })}
          {selected.claimBindings
            .filter((b) => !issues.some((i) => i.claimKey === b.claimKey))
            .map((b) => (
              <div key={b.claimKey} className="lf-row lf-fact">
                <span>{b.label}</span>
                <b>{b.boundValue}</b>
              </div>
            ))}
          {!issues.length && (
            <p className="lf-muted">
              {sent
                ? "Values at the time of approval."
                : dirty
                  ? "Save or approve to check your edits."
                  : "Approval checks these values against the latest decisions."}
            </p>
          )}
        </aside>
      </div>
      <details className="panel lf-detail">
        <summary>Sources, approval history &amp; local outbox</summary>
        <p>
          {selected.toEmail} · {selected.whyPrepared}
        </p>
        {selected.claimBindings.map((b) => (
          <p key={b.claimKey}>
            {b.label} · {b.boundVersionId} · {b.boundSourceIds.join(", ")}
          </p>
        ))}
        <button
          className="btn"
          disabled={busy || state.scenarioFlags.unrelatedNoiseInjected}
          onClick={() => void handleInject("unrelated_noise")}
        >
          Capture unrelated logo update
        </button>
        <h3>Approval history</h3>
        {state.feedAudit.map((ev) => (
          <p key={ev.eventId}>
            {ev.action} · {ev.detail}
          </p>
        ))}
        <h3>Local outbox · {state.mockSentEmails.length}</h3>
        {state.mockSentEmails.map((m) => (
          <p key={m.sentId}>
            {m.subject} · {m.toEmail} · {m.sentId}
          </p>
        ))}
      </details>
    </section>
  );
};
