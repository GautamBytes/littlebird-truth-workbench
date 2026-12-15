import React, { useEffect, useRef, useState } from "react";
import type { ForgetPreviewResult, WorkbenchStateResponse } from "../../shared/types.js";
import {
  chatSearchApi,
  executeForgetApi,
  mcpSearchMemoryApi,
  previewForgetApi,
  rebuildSummaryApi
} from "../api.js";
import "./forget.css";

interface Props {
  state: WorkbenchStateResponse;
  onStateChange: (next: WorkbenchStateResponse) => void;
  onBanner: (b: { tone: "green" | "amber" | "danger" | "info"; text: string } | null) => void;
}

const discountId = "src_mtg_thu_discount";
const discount = "15% side-letter discount";
const key = (ids: string[]) => [...ids].sort().join(",");

async function search(q: string) {
  const [chat, mcp] = await Promise.all([chatSearchApi(q), mcpSearchMemoryApi(q)]);
  if (!mcp.payload) throw new Error("MCP did not return a result.");
  return { q, chat, mcp };
}
type Search = Awaited<ReturnType<typeof search>>;
type Receipt = { q: string; chat: number; mcp: number; removed: number; blocked: number };

export const ForgetPreviewView: React.FC<Props> = ({ state, onStateChange, onBanner }) => {
  const [ids, setIds] = useState(() =>
    state.sources.some((s) => s.sourceId === discountId) ? [discountId] : []
  );
  const [preview, setPreview] = useState<ForgetPreviewResult | null>(null);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [busy, setBusy] = useState<"preview" | "commit" | "search" | "summary" | null>(null);
  const [query, setQuery] = useState(discount);
  const [results, setResults] = useState<Search | null>(null);
  const seq = useRef(0);
  const controller = useRef<AbortController | null>(null);
  const sourceKey = key(state.sources.map((s) => s.sourceId));

  useEffect(() => {
    setIds((prev) => prev.filter((id) => state.sources.some((s) => s.sourceId === id)));
    setPreview(null);
  }, [sourceKey]);

  useEffect(
    () => () => {
      seq.current++;
      controller.current?.abort();
    },
    []
  );
  const locked = busy !== null && busy !== "preview";
  const selected = state.sources.filter((s) => ids.includes(s.sourceId));
  const ready = preview && ids.length > 0 && key(preview.selectedSourceIds) === key(ids);
  const term = query.trim();
  const baseline = receipt?.q === term ? receipt : null;

  function toggle(id: string) {
    seq.current++;
    controller.current?.abort();
    setPreview(null);
    setBusy(null);
    setReceipt(null);
    setIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  }

  async function run(action: NonNullable<typeof busy>, q = term) {
    const request = ++seq.current;
    setBusy(action);
    onBanner(null);
    let removed = false;
    try {
      if (action === "preview") {
        setReceipt(null);
        controller.current = new AbortController();
        const [response, check] = await Promise.all([
          previewForgetApi({ sourceIds: ids }, controller.current.signal),
          search(q)
        ]);
        if (request !== seq.current) return;
        if (key(response.preview.selectedSourceIds) !== key(ids))
          throw new Error("Sources changed. Refresh to review them.");
        setQuery(q);
        setResults(check);
        setPreview(response.preview);
      } else if (action === "commit" && preview && ready) {
        const before = results?.q === q ? results : await search(q);
        const res = await executeForgetApi({ sourceIds: ids }, preview.planHash);
        onStateChange(res.state);
        setPreview(null);
        setIds([]);
        setResults(null);
        setReceipt({
          q,
          chat: before.chat.totalHits,
          mcp: before.mcp.payload.totalHits,
          removed: res.audit.deletedSourceIds.length,
          blocked: res.audit.flaggedDraftIds.length
        });
        removed = true;
        const after = await search(q);
        if (request === seq.current) setResults(after);
      } else if (action === "summary") {
        const res = await rebuildSummaryApi();
        setPreview(null);
        onStateChange(res.state);
      } else if (action === "search") {
        setQuery(q);
        setResults(null);
        const result = await search(q);
        if (request === seq.current) setResults(result);
      }
    } catch (err) {
      if (request !== seq.current) return;
      if (action === "commit") setPreview(null);
      onBanner({
        tone: "danger",
        text: removed
          ? "Source removed. Check Chat and MCP again to verify retrieval."
          : err instanceof Error
            ? err.message
            : "Could not complete this action. Try again."
      });
    } finally {
      if (request === seq.current) setBusy(null);
    }
  }

  return (
    <section className="lb-forget">
      <div className="fg-row">
        <div>
          <h2 className="lb-title">Forget a source</h2>
          <p>Check which decisions and drafts depend on it before removing it.</p>
        </div>
        <div className="fg-actions">
          <button
            className="btn btn-primary"
            disabled={!!busy || !ids.length}
            onClick={() => void run("preview", term || discount)}
          >
            {busy === "preview" ? "Checking…" : "Preview impact"}
          </button>
          <button
            className="btn btn-danger"
            disabled={!!busy || !ready}
            onClick={() => void run("commit", term || discount)}
          >
            Confirm &amp; forget
          </button>
        </div>
      </div>
      <div className="fg-main">
        <div className="panel fg-sources">
          <div className="fg-row">
            <h3>Project sources</h3>
            <small>{ids.length} selected</small>
          </div>
          {selected.map((s) => (
            <label className="fg-selected" key={s.sourceId}>
              <input type="checkbox" checked disabled={locked} onChange={() => toggle(s.sourceId)} />
              <span>
                {s.confidential && <small>Confidential · </small>}
                <small>{s.sourceType}</small>
                <strong>{s.title}</strong>
                <p>{s.rawText}</p>
              </span>
            </label>
          ))}
          {!ids.length && (
            <p>
              {receipt ? "The selected sources have been removed." : "Choose a source to review its impact."}
            </p>
          )}
          <details open={!ids.length && !receipt}>
            <summary>Other sources ({state.sources.length - ids.length})</summary>
            {state.sources
              .filter((s) => !ids.includes(s.sourceId))
              .map((s) => (
                <label key={s.sourceId}>
                  <input
                    type="checkbox"
                    checked={false}
                    disabled={locked}
                    onChange={() => toggle(s.sourceId)}
                  />
                  <span>
                    <strong>{s.title}</strong>
                    <p>{s.rawText}</p>
                  </span>
                </label>
              ))}
          </details>
        </div>
        <div className="fg-right">
          <div className="panel fg-impact" aria-live="polite">
            {ready ? (
              <>
                <div className="fg-row">
                  <h3>What would change?</h3>
                  <small>Preview only</small>
                </div>
                <div className="fg-halves">
                  <div className="fg-out">
                    <b>−　Loses all support</b>
                    {preview.factsLosingAllSupport.map((f) => (
                      <strong key={f.decisionKey}>{f.previousValue}</strong>
                    ))}
                    {!preview.factsLosingAllSupport.length && <p>None</p>}
                  </div>
                  <div className="fg-keep">
                    <b>✓　Still supported</b>
                    {preview.factsRetainedWithIndependentSupport.map((f) => (
                      <strong key={f.decisionKey} title={f.remainingSourceTitles.join(", ")}>
                        {f.value}
                      </strong>
                    ))}
                    {!preview.factsRetainedWithIndependentSupport.length && <p>None</p>}
                  </div>
                </div>
                {preview.dependentPendingDrafts.map((d) => (
                  <div className="fg-line" key={d.draftId}>
                    <b>Draft blocked</b>
                    {d.subject}
                  </div>
                ))}
                {preview.externalImmutableSentEmails.map((e) => (
                  <div className="fg-line" key={e.sentId}>
                    <b>Cannot recall</b>
                    {e.subject}
                  </div>
                ))}
              </>
            ) : (
              <>
                <div className="fg-row">
                  <h3>{receipt ? "Memory updated" : "Current project memory"}</h3>
                  <small>Summary · v{state.projectSummary.summaryRevision}</small>
                </div>
                {receipt && (
                  <p role="status">
                    {receipt.removed} {receipt.removed === 1 ? "source" : "sources"} removed ·{" "}
                    {receipt.blocked} {receipt.blocked === 1 ? "draft" : "drafts"} blocked · Summary rebuilt
                  </p>
                )}
                <div className="fg-facts">
                  {state.decisions
                    .filter((d) => d.status === "CONFIRMED")
                    .map((d) => (
                      <div key={d.decisionKey}>
                        <small>{d.label}</small>
                        <strong>{d.currentValue}</strong>
                      </div>
                    ))}
                </div>
              </>
            )}
          </div>
          <div className="panel">
            <div className="fg-row">
              <h3>Check what’s searchable</h3>
              <small>Chat + local MCP</small>
            </div>
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (term && !busy) void run("search");
              }}
            >
              <input
                className="text-input"
                aria-label="Memory search"
                id="retrieval-query-input"
                value={query}
                disabled={!!busy}
                onChange={(e) => {
                  setQuery(e.target.value);
                  setResults(null);
                }}
              />
              <button type="submit" className="btn" disabled={!!busy || !term}>
                Verify Chat + MCP
              </button>
            </form>
            <div className="fg-actions">
              <button className="fg-quick" disabled={!!busy} onClick={() => void run("search", discount)}>
                Discount
              </button>
              <button className="fg-quick" disabled={!!busy} onClick={() => void run("search", "250 seats")}>
                250 seats
              </button>
            </div>
            {results && (
              <div className="fg-results" role="status">
                <div>
                  Chat{" "}
                  <strong>
                    {baseline && <small>{baseline.chat} → </small>}
                    {results.chat.totalHits} {results.chat.totalHits === 1 ? "hit" : "hits"}
                  </strong>
                </div>
                <div>
                  MCP{" "}
                  <strong>
                    {baseline && <small>{baseline.mcp} → </small>}
                    {results.mcp.payload.totalHits} {results.mcp.payload.totalHits === 1 ? "hit" : "hits"}
                  </strong>
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <details className="panel">
        <summary>Project summary · v{state.projectSummary.summaryRevision}</summary>
        <div className="fg-row">
          <h3>{state.projectSummary.headline}</h3>
          <button className="btn" disabled={!!busy} onClick={() => void run("summary")}>
            Rebuild summary
          </button>
        </div>
        {state.projectSummary.bullets.map((b) => (
          <p key={b.key}>
            <b>{b.label}</b> · {b.text}
            <br />
            <small>{b.sourceIds.join(", ")}</small>
          </p>
        ))}
      </details>
      {ready && (
        <details className="panel">
          <summary>Impact details &amp; plan hash</summary>
          <pre>{JSON.stringify(preview, null, 2)}</pre>
        </details>
      )}
      {results && (
        <details className="panel">
          <summary>Search evidence &amp; MCP response</summary>
          <pre>{JSON.stringify(results, null, 2)}</pre>
        </details>
      )}
    </section>
  );
};
