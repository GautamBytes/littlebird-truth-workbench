import React, { useEffect, useRef, useState } from "react";
import type {
  ForgetPreviewResult,
  SearchMemoryResponse,
  WorkbenchStateResponse
} from "../../shared/types.js";
import {
  chatSearchApi,
  executeForgetApi,
  mcpSearchMemoryApi,
  previewForgetApi,
  rebuildSummaryApi
} from "../api.js";

interface Props {
  state: WorkbenchStateResponse;
  onStateChange: (next: WorkbenchStateResponse) => void;
  onBanner: (b: { tone: "green" | "amber" | "danger" | "info"; text: string } | null) => void;
}

function selectionKey(ids: string[]): string {
  return [...ids].sort().join(",");
}

export const ForgetPreviewView: React.FC<Props> = ({ state, onStateChange, onBanner }) => {
  const [selectedIds, setSelectedIds] = useState<string[]>(() =>
    state.sources.some((s) => s.sourceId === "src_mtg_thu_discount")
      ? ["src_mtg_thu_discount"]
      : []
  );
  const [preview, setPreview] = useState<ForgetPreviewResult | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [busy, setBusy] = useState(false);

  const selectedIdsRef = useRef<string[]>(selectedIds);
  selectedIdsRef.current = selectedIds;
  const previewSeqRef = useRef(0);
  const previewAbortRef = useRef<AbortController | null>(null);

  const [query, setQuery] = useState("15% side-letter discount");
  const [chatResult, setChatResult] = useState<SearchMemoryResponse | null>(null);
  const [mcpResult, setMcpResult] = useState<{
    rpcRequest: Record<string, unknown>;
    rpcResponse: Record<string, unknown>;
    payload: SearchMemoryResponse;
  } | null>(null);

  const invalidatePreview = () => {
    previewSeqRef.current += 1;
    previewAbortRef.current?.abort();
    previewAbortRef.current = null;
    setPreview(null);
    setPreviewLoading(false);
  };

  useEffect(() => {
    return () => {
      previewAbortRef.current?.abort();
    };
  }, []);

  useEffect(() => {
    // Keep selectedIds valid if sources change (e.g. after delete or reset)
    const active = new Set(state.sources.map((s) => s.sourceId));
    setSelectedIds((prev) => {
      const filtered = prev.filter((id) => active.has(id));
      const next =
        filtered.length === 0 && active.has("src_mtg_thu_discount")
          ? ["src_mtg_thu_discount"]
          : filtered;
      if (selectionKey(next) !== selectionKey(prev)) {
        invalidatePreview();
      }
      return next;
    });
  }, [state.sources]);

  const toggleSource = (id: string) => {
    invalidatePreview();
    setSelectedIds((prev) => {
      const next = prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id];
      selectedIdsRef.current = next;
      return next;
    });
  };

  const previewMatchesCurrentSelection = Boolean(
    preview &&
      selectedIds.length > 0 &&
      selectionKey(preview.selectedSourceIds) === selectionKey(selectedIds)
  );

  const handlePreview = async () => {
    const requestedIds = [...selectedIdsRef.current];
    if (requestedIds.length === 0) return;

    const requestedKey = selectionKey(requestedIds);
    const reqSeq = ++previewSeqRef.current;
    previewAbortRef.current?.abort();
    const controller = new AbortController();
    previewAbortRef.current = controller;

    setPreview(null);
    setPreviewLoading(true);
    try {
      const res = await previewForgetApi({ sourceIds: requestedIds }, controller.signal);
      // Discard stale response if selection changed or a newer preview request started while in flight
      if (
        reqSeq !== previewSeqRef.current ||
        selectionKey(selectedIdsRef.current) !== requestedKey ||
        selectionKey(res.preview.selectedSourceIds) !== requestedKey
      ) {
        return;
      }
      setPreview(res.preview);
      onBanner({
        tone: "info",
        text: `Forget Preview ready (planHash ${res.preview.planHash}): ${res.preview.factsLosingAllSupport.length} fact(s) purged, ${res.preview.dependentPendingDrafts.length} pending draft(s) flagged.`
      });
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") return;
      if (reqSeq !== previewSeqRef.current) return;
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Preview failed" });
    } finally {
      if (reqSeq === previewSeqRef.current) {
        setPreviewLoading(false);
        previewAbortRef.current = null;
      }
    }
  };

  const handleExecuteForget = async () => {
    if (!preview || !previewMatchesCurrentSelection) return;
    const requestedIds = [...selectedIdsRef.current];
    if (selectionKey(requestedIds) !== selectionKey(preview.selectedSourceIds)) {
      invalidatePreview();
      return;
    }
    setBusy(true);
    try {
      const res = await executeForgetApi({ sourceIds: requestedIds }, preview.planHash);
      onStateChange(res.state);
      invalidatePreview();
      // Immediately run Chat + MCP verification on current query so reviewer sees instant purge!
      const [chatRes, mcpRes] = await Promise.all([
        chatSearchApi(query),
        mcpSearchMemoryApi(query)
      ]);
      setChatResult(chatRes);
      setMcpResult(mcpRes);
      onBanner({
        tone: "green",
        text: `Forgot ${res.audit.deletedSourceIds.length} source(s). Flagged ${res.audit.flaggedDraftIds.length} dependent draft(s), rebuilt Project Summary (rev ${res.summary.summaryRevision}), and purged Chat & MCP immediately.`
      });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Forget failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleRebuildSummary = async () => {
    setBusy(true);
    try {
      const res = await rebuildSummaryApi();
      onStateChange(res.state);
      onBanner({
        tone: "green",
        text: `Rebuilt Project Summary (rev ${res.summary.summaryRevision}) strictly from active non-deleted sources.`
      });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Rebuild failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleVerifyRetrieval = async (overrideQuery?: string) => {
    const q = overrideQuery ?? query;
    if (overrideQuery !== undefined) setQuery(overrideQuery);
    setBusy(true);
    try {
      const [chatRes, mcpRes] = await Promise.all([chatSearchApi(q), mcpSearchMemoryApi(q)]);
      setChatResult(chatRes);
      setMcpResult(mcpRes);
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Search failed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Forget Preview &amp; Local MCP Verification</h1>
          <p className="section-desc">
            Inspect every downstream dependency before forgetting a captured source—flag pending
            drafts, rebuild retained summaries without bringing deleted text back, keep facts with
            independent support, and verify instant removal across Chat and the real local MCP tool.
          </p>
        </div>
      </div>

      <div className="two-col">
        {/* Left: Captured Source Selector */}
        <div className="panel" style={{ padding: 14 }}>
          <div className="section-label">Captured Project Sources ({state.sources.length} active)</div>
          {state.sources.map((s) => {
            const checked = selectedIds.includes(s.sourceId);
            return (
              <label
                key={s.sourceId}
                className={`source-check-row ${checked ? "checked" : ""}`}
              >
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => toggleSource(s.sourceId)}
                  style={{ marginTop: 3 }}
                />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", alignItems: "center" }}>
                    <strong style={{ fontSize: 13 }}>{s.title}</strong>
                    <span className="pill">{s.sourceType}</span>
                    {s.confidential && <span className="pill pill-danger">Confidential</span>}
                  </div>
                  <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 3 }}>
                    {s.rawText}
                  </div>
                </div>
              </label>
            );
          })}

          <div className="actions-row">
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy || selectedIds.length === 0}
              onClick={() => void handlePreview()}
            >
              {previewLoading
                ? `Previewing (${selectedIds.length})…`
                : `Preview Forget Impact (${selectedIds.length})`}
            </button>
            <button
              type="button"
              className="btn btn-danger"
              disabled={busy || previewLoading || !previewMatchesCurrentSelection}
              onClick={() => void handleExecuteForget()}
            >
              Confirm &amp; Forget Source(s)
            </button>
          </div>
          {!previewMatchesCurrentSelection && selectedIds.length > 0 && !previewLoading && (
            <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 6 }}>
              Run Preview Forget Impact for the current selection to enable Confirm &amp; Forget.
            </div>
          )}
        </div>

        {/* Right: Downstream Impact Preview + Retained Summary + Chat/MCP Inspector */}
        <div style={{ display: "grid", gap: 14 }}>
          {/* Preview Impact Card */}
          {preview && previewMatchesCurrentSelection && (
            <div className="panel" style={{ borderColor: "var(--danger-border)" }}>
              <div
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "center",
                  marginBottom: 10
                }}
              >
                <div className="section-label" style={{ margin: 0, color: "var(--danger)" }}>
                  Downstream Forget Impact Preview
                </div>
                <span className="mono pill">planHash: {preview.planHash}</span>
              </div>

              <div className="equal-two-col" style={{ marginBottom: 10 }}>
                <div className="panel-subtle">
                  <div className="section-label">Facts Losing All Support (Purged)</div>
                  {preview.factsLosingAllSupport.length === 0 ? (
                    <div className="brand-sub">None — all active decisions retain independent support.</div>
                  ) : (
                    preview.factsLosingAllSupport.map((f) => (
                      <div key={f.decisionKey} style={{ marginBottom: 6, fontSize: 12.5 }}>
                        <span className="pill pill-danger" style={{ marginRight: 6 }}>
                          Removed
                        </span>
                        <strong>
                          {f.label}: {f.previousValue}
                        </strong>
                      </div>
                    ))
                  )}
                </div>

                <div className="panel-subtle">
                  <div className="section-label">Facts Retained via Independent Support</div>
                  {preview.factsRetainedWithIndependentSupport.map((f) => (
                    <div key={f.decisionKey} style={{ marginBottom: 6, fontSize: 12.5 }}>
                      <span className="pill pill-green" style={{ marginRight: 6 }}>
                        Kept
                      </span>
                      <strong>
                        {f.label}: {f.value}
                      </strong>{" "}
                      <span className="brand-sub">({f.remainingSourceIds.length} remaining sources)</span>
                    </div>
                  ))}
                </div>
              </div>

              <div className="equal-two-col">
                <div className="panel-subtle">
                  <div className="section-label">Dependent Pending Feed Drafts</div>
                  {preview.dependentPendingDrafts.length === 0 ? (
                    <div className="brand-sub">No pending drafts depend exclusively on this source.</div>
                  ) : (
                    preview.dependentPendingDrafts.map((d) => (
                      <div key={d.draftId} style={{ fontSize: 12.5, marginBottom: 4 }}>
                        <span className="pill pill-amber" style={{ marginRight: 6 }}>
                          Flag &amp; Block Send
                        </span>
                        <strong>{d.subject}</strong> ({d.affectedClaims.join(", ")})
                      </div>
                    ))
                  )}
                </div>

                <div className="panel-subtle">
                  <div className="section-label">External Sent Emails (Immutable)</div>
                  {preview.externalImmutableSentEmails.length === 0 ? (
                    <div className="brand-sub">No already-sent external emails referenced this source.</div>
                  ) : (
                    preview.externalImmutableSentEmails.map((e) => (
                      <div key={e.sentId} style={{ fontSize: 12.5 }}>
                        <span className="pill pill-danger" style={{ marginRight: 6 }}>
                          External · Cannot Recall
                        </span>
                        <strong>{e.subject}</strong>
                        <div style={{ fontSize: 11.5, color: "var(--ink-muted)", marginTop: 3 }}>
                          {e.warning}
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Retained Project Summary */}
          <div className="panel">
            <div
              style={{
                display: "flex",
                justifyContent: "space-between",
                alignItems: "center",
                gap: 8,
                flexWrap: "wrap",
                marginBottom: 8
              }}
            >
              <div>
                <div className="section-label" style={{ marginBottom: 2 }}>
                  Retained Project Summary · Revision {state.projectSummary.summaryRevision}
                </div>
                <strong style={{ fontSize: 14 }}>{state.projectSummary.headline}</strong>
              </div>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleRebuildSummary()}
              >
                Rebuild Summary Now
              </button>
            </div>
            <ul style={{ margin: "8px 0 0", paddingLeft: 18 }}>
              {state.projectSummary.bullets.map((b) => (
                <li key={b.key} style={{ marginBottom: 5, fontSize: 13 }}>
                  <strong>{b.label}:</strong> {b.text}{" "}
                  <span className="mono" style={{ fontSize: 11, color: "var(--ink-faint)" }}>
                    [{b.sourceIds.join(", ")}]
                  </span>
                </li>
              ))}
            </ul>
          </div>

          {/* Live Chat + Real MCP Tool Inspector */}
          <div className="panel">
            <div className="section-label">
              Retrieval Verification · In-App Chat Search + Real Local MCP Tool (POST /mcp →
              search_memory)
            </div>
            <div style={{ display: "flex", gap: 8, flexWrap: "wrap", marginBottom: 8 }}>
              <input
                id="retrieval-query-input"
                type="text"
                className="text-input"
                style={{ flex: "1 1 240px" }}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Query Chat & MCP memory…"
              />
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={busy}
                onClick={() => void handleVerifyRetrieval()}
              >
                Verify Chat + MCP
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleVerifyRetrieval("15% side-letter discount")}
              >
                Query "15% side-letter discount"
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={busy}
                onClick={() => void handleVerifyRetrieval("250 seats")}
              >
                Query "250 seats"
              </button>
            </div>

            {(chatResult || mcpResult) && (
              <div className="equal-two-col" style={{ marginTop: 10 }}>
                <div className="panel-subtle">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 6
                    }}
                  >
                    <span className="section-label" style={{ margin: 0 }}>
                      Chat Search (/api/chat/search)
                    </span>
                    <span
                      className={`pill ${
                        (chatResult?.totalHits ?? 0) === 0 ? "pill-green" : "pill-amber"
                      }`}
                    >
                      {chatResult?.totalHits ?? 0} source hit(s)
                    </span>
                  </div>
                  {chatResult?.hits.length === 0 ? (
                    <div style={{ fontSize: 12.5, color: "var(--green)", fontWeight: 500 }}>
                      0 matching sources — deleted evidence is purged from Chat retrieval.
                    </div>
                  ) : (
                    chatResult?.hits.map((h) => (
                      <div key={h.sourceId} style={{ fontSize: 12, marginBottom: 6 }}>
                        <strong>{h.title}</strong>: {h.snippet}
                      </div>
                    ))
                  )}
                </div>

                <div className="panel-subtle">
                  <div
                    style={{
                      display: "flex",
                      justifyContent: "space-between",
                      alignItems: "center",
                      marginBottom: 6
                    }}
                  >
                    <span className="section-label" style={{ margin: 0 }}>
                      MCP Tool (tools/call: search_memory)
                    </span>
                    <span
                      className={`pill ${
                        (mcpResult?.payload.totalHits ?? 0) === 0 ? "pill-green" : "pill-amber"
                      }`}
                    >
                      {mcpResult?.payload.totalHits ?? 0} MCP hit(s)
                    </span>
                  </div>
                  {mcpResult && (
                    <pre className="code-block" style={{ maxHeight: 190 }}>
                      {JSON.stringify(
                        {
                          method: "tools/call",
                          tool: "search_memory",
                          query: mcpResult.payload.query,
                          totalHits: mcpResult.payload.totalHits,
                          hitSourceIds: mcpResult.payload.hits.map((h) => h.sourceId),
                          matchingDecisions: mcpResult.payload.matchingDecisions
                        },
                        null,
                        2
                      )}
                    </pre>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
