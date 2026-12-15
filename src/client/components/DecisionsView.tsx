import React, { useRef, useState } from "react";
import type {
  DecisionKey,
  EvalCaseResult,
  ResolvedDecision,
  DecisionVersionEntry,
  WorkbenchStateResponse
} from "../../shared/types.js";
import { fetchEvalSuite, injectScenarioApi } from "../api.js";

import "./decisions.css";

interface Props {
  state: WorkbenchStateResponse;
  selectedKey: DecisionKey;
  asOf: string | null;
  onSelectKey: (key: DecisionKey) => void;
  onChangeAsOf: (next: string | null) => void;
  onStateChange: (next: WorkbenchStateResponse) => void;
  onBanner: (b: { tone: "green" | "amber" | "danger" | "info"; text: string } | null) => void;
}

const dates = [
  { label: "Tuesday", value: "2026-06-09T23:59:59Z" },
  { label: "Wednesday", value: "2026-06-10T18:00:00Z" },
  { label: "Today", value: null }
];

const eventNames: Record<DecisionVersionEntry["disposition"], string> = {
  CURRENT: "Confirmed",
  SUPERSEDED: "Superseded",
  CONFLICTING: "Conflict",
  IGNORED_STALE_ARTIFACT: "Outdated",
  IGNORED_CASUAL_MENTION: "Mention only",
  IGNORED_REJECTED_PROPOSAL: "Rejected",
  IGNORED_PROPOSAL_OR_CONDITIONAL: "Proposal",
  UNCLEAR_AMBIGUOUS: "Unclear"
};

const channels = {
  meeting: "Meeting",
  email: "Email",
  slide: "Reopened slide",
  chat: "Chat",
  doc: "Document"
};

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
    return <span className="pill pill-danger">Needs confirmation</span>;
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

  const selected = state.decisions.find((d) => d.decisionKey === selectedKey) ?? state.decisions[0];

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
      onBanner(null);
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
      onBanner(null);
    } catch (err) {
      onBanner({ tone: "danger", text: err instanceof Error ? err.message : "Eval failed" });
    } finally {
      setBusy(false);
    }
  };

  const events = [...selected.timeline, ...selected.ignoredEvents].sort((a, b) =>
    a.capturedAt.localeCompare(b.capturedAt)
  );
  const conflict = selected.status === "CONFLICT_ABSTAIN";
  const stale = selected.ignoredEvents.find((item) => item.disposition === "IGNORED_STALE_ARTIFACT");
  const flags = state.scenarioFlags;
  const currentDay = dates.find((p) => p.value === state.asOf)?.label;
  const sourceCount = selected.supportingSourceIds.length;
  return (
    <section className="lb-dec">
      <div className="dec-row dec-head">
        <div>
          <h2 className="lb-title">Decision history</h2>
          <p>
            {state.projectName} · {state.asOf ? fmtUtc(state.asOf) : "Thursday, June 11"}
          </p>
        </div>
        <div role="group" aria-label="Known as of" className="dec-days">
          {dates.map((day) => (
            <button
              type="button"
              key={day.label}
              aria-pressed={day.value === asOf}
              disabled={busy}
              onClick={() => onChangeAsOf(day.value)}
            >
              {day.label}
            </button>
          ))}
        </div>
      </div>
      <div className="dec-sheet">
        <div className="dec-list" role="listbox" aria-label="Project decisions">
          {state.decisions.map((d, i) => (
            <button
              type="button"
              key={d.decisionKey}
              role="option"
              ref={(el) => {
                optionRefs.current[d.decisionKey] = el;
              }}
              aria-selected={d === selected}
              tabIndex={d === selected ? 0 : -1}
              onClick={() => onSelectKey(d.decisionKey)}
              onKeyDown={(e) => handleListKeyDown(e, i)}
            >
              <span>{d.label}</span>
              <b>
                {d.currentValue ?? (d.status === "CONFLICT_ABSTAIN" ? "Needs confirmation" : "No evidence")}
              </b>
            </button>
          ))}
        </div>
        <div className="dec-body" key={selected.decisionKey + state.asOf}>
          <div className="dec-row" aria-live="polite">
            <strong>{selected.label}</strong>
            {statusPill(selected)}
          </div>
          <div className="dec-answer">
            {selected.currentValue ?? (conflict ? "Two owners disagree" : "No confirmed answer")}
          </div>
          <p>
            {conflict
              ? "Both owners have equal authority. Ask them to confirm the terms before using a value."
              : selected.confirmedBy
                ? selected.confirmedBy +
                  " · " +
                  sourceCount +
                  (sourceCount === 1 ? " supporting source" : " supporting sources")
                : "No confirmed decision is available for this date."}
          </p>
          {conflict ? (
            <div className="dec-match">
              {selected.conflictingAccounts.map((item) => (
                <div key={item.candidateId}>
                  <strong>{item.author}</strong>
                  <div className="dec-answer">{item.value}</div>
                  <q>{item.matchedQuote}</q>
                  <p>{fmtUtc(item.effectiveAt)}</p>
                </div>
              ))}
            </div>
          ) : (
            <>
              {stale && stale.value !== selected.currentValue && selected.currentValue && (
                <div className="dec-callout">
                  The reopened slide shows <s>{stale.value}</s>. The signed-off value is still{" "}
                  <strong>{selected.currentValue}</strong>.
                </div>
              )}
              {events.length > 0 && (
                <ol className="dec-events">
                  {events.map((item) => (
                    <li key={item.candidateId} data-state={item.disposition}>
                      <details>
                        <summary>
                          <span>
                            {new Date(item.capturedAt).toLocaleDateString("en-US", {
                              weekday: "short",
                              month: "short",
                              day: "numeric",
                              timeZone: "UTC"
                            })}
                          </span>
                          <span>{channels[item.sourceType]}</span>
                          <b>{item.value}</b>
                          <small>{eventNames[item.disposition]}</small>
                        </summary>
                        <div className="dec-quote">
                          <q>{item.matchedQuote}</q>
                          <p>
                            {item.author} · {item.sourceTitle}
                          </p>
                          <p>{item.explanation}</p>
                          <p>
                            Effective {fmtUtc(item.effectiveAt)} · Seen {fmtUtc(item.capturedAt)}
                          </p>
                        </div>
                      </details>
                    </li>
                  ))}
                </ol>
              )}
            </>
          )}
          {selected.excludedLaterDiscoveredSources.length > 0 && (
            <div className="dec-callout">
              A source was discovered after {currentDay}. It cannot change what was known that day.
            </div>
          )}
          <details className="dec-extra">
            <summary>Decision evidence</summary>
            <p>{selected.explanation}</p>
            {selected.supportingSourceIds.map((id) => (
              <p key={id}>
                {state.sources.find((s) => s.sourceId === id)?.title} · <code>{id}</code>
              </p>
            ))}
            {selected.excludedLaterDiscoveredSources.map((ex) => (
              <p key={ex.sourceId}>
                {ex.title} · {ex.reason}
              </p>
            ))}
            <p>{state.asOfDefinition}</p>
            <pre>{JSON.stringify(selected, null, 2)}</pre>
          </details>
        </div>
      </div>
      <div className="dec-row dec-actions">
        <button
          className="btn"
          disabled={busy || flags.lateDiscoveredMemoInjected}
          onClick={() => void handleInject("late_discovered_memo", "seat_price")}
        >
          {flags.lateDiscoveredMemoInjected ? "Late memo added" : "Add late memo"}
        </button>
        <button
          className="btn"
          disabled={busy || flags.rejectedProposal60Injected}
          onClick={() => void handleInject("rejected_proposal_60", "seat_price")}
        >
          {flags.rejectedProposal60Injected ? "$60 proposal rejected" : "Reject $60 proposal"}
        </button>
        <button
          className="btn"
          disabled={busy || flags.billingConflictInjected || !!asOf}
          title={asOf ? "Switch to Today to compare billing terms" : undefined}
          onClick={() => void handleInject("billing_conflict", "billing_terms")}
        >
          {flags.billingConflictInjected ? "Billing conflict added" : "Compare billing terms"}
        </button>
        <button className="btn btn-primary" disabled={busy} onClick={() => void handleRunEval()}>
          Run 12 checks
        </button>
      </div>
      {evalData && (
        <details open className="dec-suite">
          <summary aria-live="polite">
            {evalData.passedCount} / {evalData.totalCount} labeled cases passed
          </summary>
          {evalData.results.map((r) => (
            <div key={r.caseId}>
              <b>
                {r.passed ? "Pass" : "Fail"} · {r.title}
              </b>
              <p>
                {r.decisionKey} {r.asOf && fmtUtc(r.asOf)} · Expected {r.expectedValue ?? r.expectedStatus} ·
                Actual {r.actualValue ?? r.actualStatus}
              </p>
              <p>{r.detail}</p>
            </div>
          ))}
        </details>
      )}
    </section>
  );
};
