import React, { useRef, useState } from "react";
import type {
  DecisionKey,
  EvalCaseResult,
  ResolvedDecision,
  WorkbenchStateResponse
} from "../../shared/types.js";
import { fetchEvalSuite, injectScenarioApi } from "../api.js";

interface Props {
  state: WorkbenchStateResponse;
  selectedKey: DecisionKey;
  asOf: string | null;
  onSelectKey: (key: DecisionKey) => void;
  onChangeAsOf: (next: string | null) => void;
  onStateChange: (next: WorkbenchStateResponse) => void;
  onBanner: (b: { tone: "green" | "amber" | "danger" | "info"; text: string } | null) => void;
}

const AS_OF_PRESETS: Array<{ label: string; value: string | null; hint: string }> = [
  { label: "Current (Live · Thu Jun 11)", value: null, hint: "All captured sources visible" },
  {
    label: "As of Tue Jun 9 23:59 UTC",
    value: "2026-06-09T23:59:59Z",
    hint: "What was known Tuesday (capturedAt <= Tue)"
  },
  {
    label: "As of Wed Jun 10 18:00 UTC",
    value: "2026-06-10T18:00:00Z",
    hint: "After Claire's $48 email, before Thu slides"
  }
];

function fmtUtc(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    d.toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }) +
    " · " +
    d.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
      timeZone: "UTC"
    }) +
    " UTC"
  );
}

function statusPill(d: ResolvedDecision) {
  if (d.status === "CONFIRMED") return <span className="pill pill-green">Confirmed</span>;
  if (d.status === "CONFLICT_ABSTAIN") {
    return <span className="pill pill-danger">Conflict · Abstain</span>;
  }
  return <span className="pill">No evidence</span>;
}

export const DecisionsView: React.FC<Props> = ({
  state,
  selectedKey,
  asOf,
  onSelectKey,
  onChangeAsOf,
  onStateChange,
  onBanner
}) => {
  const [busy, setBusy] = useState(false);
  const [evalData, setEvalData] = useState<{
    passedCount: number;
    totalCount: number;
    results: EvalCaseResult[];
  } | null>(null);
  const optionRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  const selected =
    state.decisions.find((d) => d.decisionKey === selectedKey) ?? state.decisions[0];

  const handleListKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    let nextIdx: number | null = null;
    if (e.key === "ArrowDown" || e.key === "j") {
      nextIdx = Math.min(state.decisions.length - 1, idx + 1);
    } else if (e.key === "ArrowUp" || e.key === "k") {
      nextIdx = Math.max(0, idx - 1);
    } else if (e.key === "Home") {
      nextIdx = 0;
    } else if (e.key === "End") {
      nextIdx = state.decisions.length - 1;
    }
    if (nextIdx === null) return;
    e.preventDefault();
    const target = state.decisions[nextIdx];
    if (!target) return;
    onSelectKey(target.decisionKey);
    optionRefs.current[target.decisionKey]?.focus();
  };

  const handleInject = async (
    name: "late_discovered_memo" | "rollout_moved_monday" | "billing_conflict" | "rejected_proposal_60",
    focusKey?: DecisionKey
  ) => {
    setBusy(true);
    try {
      const res = await injectScenarioApi(name);
      onStateChange(res.state);
      if (focusKey) onSelectKey(focusKey);
      onBanner({ tone: "info", text: res.message });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Action failed" });
    } finally {
      setBusy(false);
    }
  };

  const handleRunEval = async () => {
    setBusy(true);
    try {
      const res = await fetchEvalSuite();
      setEvalData(res);
      onBanner({
        tone: res.passedCount === res.totalCount ? "green" : "danger",
        text: `Labeled Decision Eval Suite: ${res.passedCount}/${res.totalCount} cases passed.`
      });
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Eval failed" });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div>
      <div className="section-header">
        <div>
          <h1 className="section-title">Project Decision History · {state.projectName}</h1>
          <p className="section-desc">
            Candidate decisions extracted directly from synthetic meeting, email, chat, and slide
            text with explicit supersession rules and bitemporal knowledge cutoffs.
          </p>
        </div>
        <div className="actions-row" style={{ marginTop: 0 }}>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || state.scenarioFlags.lateDiscoveredMemoInjected}
            onClick={() => void handleInject("late_discovered_memo", "seat_price")}
          >
            {state.scenarioFlags.lateDiscoveredMemoInjected
              ? "Late Memo Injected"
              : "+ Inject Late-Discovered Mon Memo ($46, captured Thu)"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || state.scenarioFlags.billingConflictInjected}
            onClick={() => void handleInject("billing_conflict", "billing_terms")}
          >
            {state.scenarioFlags.billingConflictInjected
              ? "Billing Conflict Active"
              : "+ Inject Net-30 vs Net-60 Conflict"}
          </button>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy || state.scenarioFlags.rejectedProposal60Injected}
            onClick={() => void handleInject("rejected_proposal_60", "seat_price")}
          >
            {state.scenarioFlags.rejectedProposal60Injected
              ? "Rejected $60 Email Captured"
              : "+ Inject Rejected $60 Proposal"}
          </button>
          <button type="button" className="btn btn-primary btn-sm" disabled={busy} onClick={() => void handleRunEval()}>
            Run Labeled Eval Suite (12 cases)
          </button>
        </div>
      </div>

      {/* Bitemporal As-Of Knowledge Cutoff Bar */}
      <div className="panel-subtle" style={{ marginBottom: 14 }}>
        <div
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 12,
            flexWrap: "wrap"
          }}
        >
          <div>
            <div className="section-label" style={{ marginBottom: 4 }}>
              Point-in-Time Query ("As Of" Knowledge Cutoff)
            </div>
            <div style={{ fontSize: 12.5, color: "var(--ink-muted)" }}>{state.asOfDefinition}</div>
          </div>
          <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
            {AS_OF_PRESETS.map((preset) => {
              const active = asOf === preset.value;
              return (
                <button
                  key={preset.label}
                  type="button"
                  className={`btn btn-sm ${active ? "btn-primary" : ""}`}
                  onClick={() => onChangeAsOf(preset.value)}
                  title={preset.hint}
                >
                  {preset.label}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="two-col">
        {/* Left: Decisions Listbox */}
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
              Extracted Project Decisions ({state.decisions.length})
            </div>
            <span className="brand-sub">Single Tab stop · ↑/↓</span>
          </div>

          <div role="listbox" aria-label="Project decisions">
            {state.decisions.map((d, idx) => {
              const isSelected = d.decisionKey === selected.decisionKey;
              return (
                <button
                  key={d.decisionKey}
                  ref={(el) => {
                    optionRefs.current[d.decisionKey] = el;
                  }}
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  tabIndex={isSelected ? 0 : -1}
                  className={`list-card ${isSelected ? "selected" : ""}`}
                  onClick={() => onSelectKey(d.decisionKey)}
                  onKeyDown={(e) => handleListKeyDown(e, idx)}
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
                    <strong style={{ fontSize: 13.5 }}>{d.label}</strong>
                    {statusPill(d)}
                  </div>
                  <div style={{ fontSize: 16, fontWeight: 600, marginBottom: 4 }}>
                    {d.currentValue ??
                      (d.status === "CONFLICT_ABSTAIN"
                        ? "Abstained — needs confirmation"
                        : "No confirmed decision")}
                  </div>
                  <div style={{ display: "flex", gap: 6, flexWrap: "wrap", fontSize: 11.5 }}>
                    {d.confirmedBy && (
                      <span className="brand-sub">Owner: {d.confirmedBy}</span>
                    )}
                    {d.ignoredEvents.length > 0 && (
                      <span className="pill pill-amber">
                        {d.ignoredEvents.length} stale/casual ignored
                      </span>
                    )}
                    {d.excludedLaterDiscoveredSources.length > 0 && (
                      <span className="pill pill-accent">
                        {d.excludedLaterDiscoveredSources.length} late source blocked
                      </span>
                    )}
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Right: Decision Detail, Supersession Timeline & Provenance */}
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
                <span className="section-label" style={{ margin: 0 }}>
                  {selected.label}
                </span>
                {statusPill(selected)}
                {asOf && <span className="pill pill-accent">As of {fmtUtc(asOf)}</span>}
              </div>
              <div style={{ fontSize: 26, fontWeight: 700, letterSpacing: "-0.02em", marginTop: 4 }}>
                {selected.currentValue ??
                  (selected.status === "CONFLICT_ABSTAIN"
                    ? "Abstaining — Conflicting Authority"
                    : "No Authoritative Evidence")}
              </div>
              <div style={{ fontSize: 13, color: "var(--ink-muted)", marginTop: 4 }}>
                {selected.explanation}
              </div>
            </div>

            {selected.supportingSourceIds.length > 0 && (
              <div className="panel-subtle" style={{ minWidth: 210 }}>
                <div className="section-label" style={{ marginBottom: 4 }}>
                  Independent Support
                </div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {selected.supportingSourceIds.length} active source(s)
                </div>
                <div className="mono" style={{ fontSize: 11, color: "var(--ink-muted)", marginTop: 3 }}>
                  {selected.supportingSourceIds.join(", ")}
                </div>
              </div>
            )}
          </div>

          {/* Conflict Abstention Panel */}
          {selected.status === "CONFLICT_ABSTAIN" && (
            <div className="banner danger" role="alert" style={{ display: "block" }}>
              <strong>Unresolved equal-authority conflict — Littlebird abstains instead of guessing.</strong>
              <div className="equal-two-col" style={{ marginTop: 10 }}>
                {selected.conflictingAccounts.map((acc) => (
                  <div key={acc.candidateId} className="panel-subtle" style={{ color: "var(--ink)" }}>
                    <div style={{ display: "flex", justifyContent: "space-between", gap: 8 }}>
                      <strong>{acc.value}</strong>
                      <span className="pill pill-danger">{acc.author}</span>
                    </div>
                    <div style={{ fontSize: 12, color: "var(--ink-muted)", marginTop: 4 }}>
                      {acc.sourceTitle} · {fmtUtc(acc.effectiveAt)}
                    </div>
                    <div style={{ fontSize: 12.5, marginTop: 6 }}>“{acc.matchedQuote}”</div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Excluded Later-Discovered Sources (Bitemporal No-Leak Proof) */}
          {selected.excludedLaterDiscoveredSources.length > 0 && (
            <div className="banner info" style={{ display: "block" }}>
              <strong>
                Bitemporal cutoff blocked {selected.excludedLaterDiscoveredSources.length}{" "}
                later-discovered source(s) from leaking into {fmtUtc(asOf)}:
              </strong>
              {selected.excludedLaterDiscoveredSources.map((ex) => (
                <div key={ex.sourceId} style={{ fontSize: 12.5, marginTop: 6 }}>
                  <strong>{ex.title}</strong> — {ex.reason}
                </div>
              ))}
            </div>
          )}

          {/* Authoritative Version Timeline */}
          <div style={{ marginTop: 14 }}>
            <div className="section-label">
              Authoritative Version History ({selected.timeline.length})
            </div>
            {selected.timeline.length === 0 ? (
              <div className="panel-subtle" style={{ color: "var(--ink-muted)", fontSize: 13 }}>
                No authoritative decision candidates matched in the active knowledge window.
              </div>
            ) : (
              selected.timeline.map((item) => (
                <div
                  key={item.candidateId}
                  className={`timeline-item ${
                    item.disposition === "CURRENT"
                      ? "current"
                      : item.disposition === "CONFLICTING"
                        ? "conflict"
                        : ""
                  }`}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      marginBottom: 4
                    }}
                  >
                    <strong>{item.value}</strong>
                    <span
                      className={`pill ${
                        item.disposition === "CURRENT"
                          ? "pill-green"
                          : item.disposition === "CONFLICTING"
                            ? "pill-danger"
                            : ""
                      }`}
                    >
                      v{item.versionNumber} · {item.disposition}
                    </span>
                    <span className="pill">{item.sourceType}</span>
                    <span className="brand-sub">
                      {item.author} · effective {fmtUtc(item.effectiveAt)} · captured{" "}
                      {fmtUtc(item.capturedAt)}
                    </span>
                  </div>
                  <div style={{ fontSize: 13, marginBottom: 3 }}>“{item.matchedQuote}”</div>
                  <div style={{ fontSize: 12, color: "var(--ink-muted)" }}>
                    {item.sourceTitle} — {item.explanation}
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Ignored Stale Artifacts & Casual Mentions */}
          {selected.ignoredEvents.length > 0 && (
            <div style={{ marginTop: 16 }}>
              <div className="section-label">
                Why Reopened Artifacts &amp; Casual Mentions Did Not Change This Decision (
                {selected.ignoredEvents.length})
              </div>
              {selected.ignoredEvents.map((ev) => (
                <div key={ev.candidateId} className="timeline-item ignored">
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      gap: 8,
                      flexWrap: "wrap",
                      marginBottom: 4
                    }}
                  >
                    <strong>{ev.value}</strong>
                    <span className="pill pill-amber">{ev.disposition}</span>
                    <span className="pill">{ev.sourceType}</span>
                    <span className="brand-sub">
                      {ev.artifactCreatedAt
                        ? `authored ${fmtUtc(ev.artifactCreatedAt)} · reopened ${fmtUtc(ev.capturedAt)}`
                        : `captured ${fmtUtc(ev.capturedAt)}`}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, marginBottom: 3 }}>“{ev.matchedQuote}”</div>
                  <div style={{ fontSize: 12.5, color: "var(--amber)", fontWeight: 500 }}>
                    {ev.explanation}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Labeled Evaluation Suite Results */}
      {evalData && (
        <div className="panel" style={{ marginTop: 16 }}>
          <div
            style={{
              display: "flex",
              justifyContent: "space-between",
              alignItems: "center",
              marginBottom: 10
            }}
          >
            <div className="section-label" style={{ margin: 0 }}>
              Labeled Retrieval &amp; Supersession Eval Suite (Expected Answers Stored in Eval
              Fixtures)
            </div>
            <span
              className={`pill ${
                evalData.passedCount === evalData.totalCount ? "pill-green" : "pill-danger"
              }`}
            >
              {evalData.passedCount} / {evalData.totalCount} passed
            </span>
          </div>
          <div style={{ display: "grid", gap: 8 }}>
            {evalData.results.map((r) => (
              <div
                key={r.caseId}
                className="panel-subtle"
                style={{
                  display: "flex",
                  justifyContent: "space-between",
                  alignItems: "flex-start",
                  gap: 12,
                  flexWrap: "wrap"
                }}
              >
                <div>
                  <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
                    <span className={`pill ${r.passed ? "pill-green" : "pill-danger"}`}>
                      {r.passed ? "PASS" : "FAIL"}
                    </span>
                    <strong style={{ fontSize: 13 }}>{r.title}</strong>
                    <span className="mono" style={{ fontSize: 11, color: "var(--ink-faint)" }}>
                      {r.decisionKey}
                      {r.asOf ? ` @ ${fmtUtc(r.asOf)}` : ""}
                    </span>
                  </div>
                  <div style={{ fontSize: 12.5, color: "var(--ink-muted)", marginTop: 4 }}>
                    {r.detail}
                  </div>
                </div>
                <div className="mono" style={{ fontSize: 11.5, textAlign: "right" }}>
                  expected: <strong>{r.expectedValue ?? r.expectedStatus}</strong>
                  <br />
                  actual: <strong>{r.actualValue ?? r.actualStatus}</strong>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
