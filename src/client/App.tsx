import React, { useCallback, useEffect, useRef, useState } from "react";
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

  const [generation, setGeneration] = useState(0);
  const [resetting, setResetting] = useState(false);
  const request = useRef(0);
  const update = useCallback((next: WorkbenchStateResponse) => {
    ++request.current;
    setState(next);
    setAsOf(next.asOf);
  }, []);
  const load = useCallback(
    async (cutoff: string | null) => {
      const id = ++request.current;
      try {
        const next = await fetchState(cutoff);
        if (id === request.current) update(next);
      } catch {
        if (id === request.current)
          setBanner({ tone: "danger", text: "Could not load the project. Check the local server." });
      }
    },
    [update]
  );
  useEffect(() => {
    void load(null);
  }, [load]);

  useEffect(() => {
    document.documentElement.setAttribute("data-theme", theme);
  }, [theme]);

  const navigate = useCallback(
    (tab: ActiveTab) => {
      setActiveTab(tab);
      setBanner(null);
      if (tab !== "decisions") {
        ++request.current;
        if (asOf) void load(null);
      }
      window.scrollTo(0, 0);
    },
    [asOf, load]
  );
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey || e.defaultPrevented || !state || resetting) return;
      if ((e.target as HTMLElement).closest("input,textarea,select,[contenteditable=true],dialog")) return;
      if (e.key === "1") navigate("decisions");
      if (e.key === "2") navigate("feed");
      if (e.key === "3") navigate("forget");
      if (e.key.toLowerCase() === "m") setTheme((t) => (t === "light" ? "dark" : "light"));
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [navigate, state, resetting]);

  const handleReset = async () => {
    setResetting(true);
    ++request.current;
    try {
      const res = await resetDemoApi();
      update(res.state);
      setSelectedDecisionKey("seat_price");
      setActiveTab("decisions");
      setBanner(null);
      setGeneration((v) => v + 1);
      window.scrollTo(0, 0);
    } catch {
      setBanner({ tone: "danger", text: "Reset failed. Check your local server." });
    } finally {
      setResetting(false);
    }
  };

  return (
    <div className="app-shell">
      <header className="lb-head">
        <div>
          <h1>
            <svg width="30" height="28" viewBox="0 0 32 30" aria-hidden="true" fill="currentColor">
              <path d="M2 3 Q17 6 20 14 Q25 7 30 12 L32 14 L28 15 Q24 26 14 24 L8 29 L11 22 Q7 20 4 13 L12 16 Q5 12 2 3" />
            </svg>
            Littlebird
          </h1>
          <nav aria-label="Renewal project">
            {(["decisions", "feed", "forget"] as const).map((tab, i) => (
              <button
                key={tab}
                data-testid={"tab-" + tab}
                aria-current={tab === activeTab ? "page" : undefined}
                aria-keyshortcuts={String(i + 1)}
                onClick={() => navigate(tab)}
                disabled={!state || resetting}
              >
                {["Decisions", "Feed", "Forget"][i]} <span>{i + 1}</span>
              </button>
            ))}
          </nav>
          <aside>
            <button
              className="btn btn-quiet"
              onClick={() => setTheme((t) => (t === "light" ? "dark" : "light"))}
            >
              {theme === "light" ? "Dark" : "Light"}
            </button>
            <button
              data-testid="reset"
              className="btn"
              disabled={resetting}
              onClick={() => void handleReset()}
            >
              Reset demo
            </button>
          </aside>
        </div>
      </header>
      <main className="workspace-body" key={generation}>
        <div className="lb-context">
          <span>Acme Corp　/　Q3 renewal</span>
          <span>Local demo · Mock email only</span>
        </div>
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
            onChangeAsOf={(next) => {
              setBanner(null);
              void load(next);
            }}
            onStateChange={(next) => {
              if (asOf) {
                void load(asOf);
              } else {
                update(next);
              }
            }}
            onBanner={setBanner}
          />
        ) : activeTab === "feed" ? (
          <FeedRecheckView state={state} onStateChange={update} onBanner={setBanner} />
        ) : (
          <ForgetPreviewView state={state} onStateChange={update} onBanner={setBanner} />
        )}
      </main>
    </div>
  );
};
