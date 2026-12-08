import React, { useCallback, useEffect, useState } from "react";
import type { DecisionKey, WorkbenchStateResponse } from "../shared/types.js";
import { fetchState, resetDemoApi } from "./api.js";
import { DecisionsView } from "./components/DecisionsView.js";
import { FeedRecheckView } from "./components/FeedRecheckView.js";
import { ForgetPreviewView } from "./components/ForgetPreviewView.js";

type ActiveTab = "decisions" | "feed" | "forget";

export const App: React.FC = () => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("decisions");
  const [selectedDecisionKey, setSelectedDecisionKey] = useState<DecisionKey>("seat_price");
  const [asOf, setAsOf] = useState<string | null>(null);
  const [theme, setTheme] = useState<"light" | "dark">("light");
  const [state, setState] = useState<WorkbenchStateResponse | null>(null);
  const [banner, setBanner] = useState<{
    tone: "green" | "amber" | "danger" | "info";
    text: string;
  } | null>(null);

  const load = useCallback(async (cutoff: string | null) => {
    const data = await fetchState(cutoff);
    setState(data);
  }, []);

  useEffect(() => {
    void load(asOf);
  }, [asOf, load]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement | null)?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.key === "1") setActiveTab("decisions");
      else if (e.key === "2") setActiveTab("feed");
      else if (e.key === "3") setActiveTab("forget");
      else if (e.key.toLowerCase() === "m") setTheme((t) => (t === "light" ? "dark" : "light"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  const handleReset = async () => {
    const res = await resetDemoApi();
    setAsOf(null);
    setState(res.state);
    setSelectedDecisionKey("seat_price");
    setBanner({ tone: "green", text: res.message });
  };

  const pendingRecheckCount =
    state?.feedDrafts.filter((d) => d.status !== "SENT" && d.liveIssues.length > 0).length ?? 0;

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-inner">
          <div className="brand-wrap">
            <div className="brand-mark">lb</div>
            <div>
              <div className="brand-name">Littlebird Truth Workbench</div>
              <div className="brand-sub">
                Independent Littlebird-inspired local prototype · SQLite WAL v
                {state?.schemaVersion ?? 1} · Local MCP /mcp
              </div>
            </div>
          </div>

          <div className="topbar-controls">
            <span className="pill">Synthetic Renewal Story · Zero Live APIs</span>
            <button
              type="button"
              className="btn btn-quiet btn-sm"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? "Dark" : "Light"} <span className="kbd">M</span>
            </button>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => void handleReset()}>
              Reset Demo
            </button>
          </div>
        </div>
      </header>

      <nav className="view-tabs" aria-label="Workbench features">
        <div className="view-tabs-inner">
          <div className="tab-group">
            <button
              type="button"
              className={`tab-btn ${activeTab === "decisions" ? "active" : ""}`}
              onClick={() => setActiveTab("decisions")}
            >
              1. Project Decision History <span className="kbd">1</span>
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === "feed" ? "active" : ""}`}
              onClick={() => setActiveTab("feed")}
            >
              2. Feed Approval Recheck <span className="kbd">2</span>
              {pendingRecheckCount > 0 && (
                <span className="pill pill-amber">{pendingRecheckCount}</span>
              )}
            </button>
            <button
              type="button"
              className={`tab-btn ${activeTab === "forget" ? "active" : ""}`}
              onClick={() => setActiveTab("forget")}
            >
              3. Forget Preview &amp; MCP <span className="kbd">3</span>
            </button>
          </div>

          <span className="brand-sub mono">
            {state
              ? `${state.sources.length} active sources · Summary rev ${state.projectSummary.summaryRevision}`
              : "Loading…"}
          </span>
        </div>
      </nav>

      <main className="workspace-body">
        {banner && (
          <div className={`banner ${banner.tone}`} role="status">
            <span>{banner.text}</span>
            <button type="button" className="btn btn-quiet btn-sm" onClick={() => setBanner(null)}>
              Dismiss
            </button>
          </div>
        )}

        {!state ? (
          <div className="panel" style={{ color: "var(--ink-muted)" }}>
            Loading local SQLite workspace…
          </div>
        ) : activeTab === "decisions" ? (
          <DecisionsView
            state={state}
            selectedKey={selectedDecisionKey}
            asOf={asOf}
            onSelectKey={setSelectedDecisionKey}
            onChangeAsOf={(next) => setAsOf(next)}
            onStateChange={(next) => {
              if (asOf) {
                void load(asOf);
              } else {
                setState(next);
              }
            }}
            onBanner={setBanner}
          />
        ) : activeTab === "feed" ? (
          <FeedRecheckView
            state={state}
            onStateChange={(next) => setState(next)}
            onBanner={setBanner}
          />
        ) : (
          <ForgetPreviewView
            state={state}
            onStateChange={(next) => setState(next)}
            onBanner={setBanner}
          />
        )}
      </main>
    </div>
  );
};
