import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { afterEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { TruthWorkbenchStore } from "../src/server/db.js";
import { extractCandidatesFromSource } from "../src/server/decisionExtractor.js";
import { runDecisionEvalSuite } from "../src/server/evalSuite.js";
import { ROLLOUT_DRAFT_LINES } from "../src/server/seedData.js";

function makeTempDb(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "littlebird-wb-test-"));
  return path.join(dir, "workbench.sqlite3");
}

function cleanupDb(dbPath: string): void {
  fs.rmSync(path.dirname(dbPath), { recursive: true, force: true });
}

async function startServer(store: TruthWorkbenchStore): Promise<{
  baseUrl: string;
  close: () => Promise<void>;
}> {
  const app = createApp(store);
  const server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Failed to bind ephemeral port");
  return {
    baseUrl: `http://127.0.0.1:${addr.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve()))
  };
}

async function apiJson(
  baseUrl: string,
  endpoint: string,
  init: RequestInit = {}
): Promise<{ status: number; data: Record<string, any> }> {
  const res = await fetch(`${baseUrl}${endpoint}`, {
    ...init,
    headers: {
      ...(init.body ? { "content-type": "application/json" } : {}),
      ...(init.headers ?? {})
    }
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, any>;
  return { status: res.status, data };
}

describe("Littlebird Truth Workbench — Acceptance & Integration Suite", () => {
  const cleanups: Array<() => Promise<void> | void> = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      const fn = cleanups.pop();
      if (fn) await fn();
    }
  });

  it("1. Acceptance #1: extracts candidate decisions from raw source text and ignores reopened stale $42 slide after $48 owner email", () => {
    // Prove extraction genuinely parses arbitrary unseen text (no hardcoded answer table)
    const syntheticUnseen = extractCandidatesFromSource({
      sourceId: "src_unseen_text",
      projectId: "proj_test",
      sourceType: "email",
      title: "Unseen rate confirmation",
      author: "CFO",
      authorRole: "decision_owner",
      channelOrLocation: "Gmail",
      rawText: "We confirmed $53/seat for 400 enterprise seats with a Tuesday, July 7 rollout.",
      effectiveAt: "2026-07-01T10:00:00Z",
      capturedAt: "2026-07-01T10:01:00Z",
      artifactCreatedAt: null,
      confidential: false,
      tag: "test"
    });
    expect(syntheticUnseen.find((c) => c.decisionKey === "seat_price")?.extractedValue).toBe(
      "$53/seat"
    );
    expect(syntheticUnseen.find((c) => c.decisionKey === "seat_count")?.extractedValue).toBe(
      "400 seats"
    );
    expect(syntheticUnseen.find((c) => c.decisionKey === "rollout_date")?.extractedValue).toBe(
      "Tuesday, July 7"
    );

    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    cleanups.push(() => {
      store.close();
      cleanupDb(dbPath);
    });

    const state = store.getWorkspaceState();
    const price = state.decisions.find((d) => d.decisionKey === "seat_price")!;
    expect(price.status).toBe("CONFIRMED");
    expect(price.currentValue).toBe("$48/seat");
    expect(price.confirmedBy).toContain("Claire Bennett");
    expect(
      price.ignoredEvents.some(
        (e) => e.sourceId === "src_slide_thu_reopen" && e.disposition === "IGNORED_STALE_ARTIFACT"
      )
    ).toBe(true);
    expect(
      price.ignoredEvents.some(
        (e) => e.sourceId === "src_slack_thu_casual" && e.disposition === "IGNORED_CASUAL_MENTION"
      )
    ).toBe(true);
  });

  it("2. Acceptance #1: 'As of Tuesday' bitemporal cutoff returns $42/seat and blocks later-discovered Monday memo (captured Thu) from leaking", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    // Inject Monday memo ($46/seat, effective Mon Jun 8 16:00) captured late on Thu Jun 11 16:30!
    const injected = await apiJson(srv.baseUrl, "/api/scenarios/late_discovered_memo", {
      method: "POST"
    });
    expect(injected.status).toBe(200);

    // Query "As of Tuesday Jun 9 23:59 UTC" -> MUST return $42/seat, NEVER $46/seat!
    const tueRes = await apiJson(
      srv.baseUrl,
      "/api/state?asOf=2026-06-09T23:59:59Z"
    );
    expect(tueRes.status).toBe(200);
    const tuePrice = tueRes.data.decisions.find((d: any) => d.decisionKey === "seat_price");
    expect(tuePrice.status).toBe("CONFIRMED");
    expect(tuePrice.currentValue).toBe("$42/seat");
    expect(
      tuePrice.excludedLaterDiscoveredSources.some(
        (ex: any) => ex.sourceId === "src_email_thu_late_memo"
      )
    ).toBe(true);

    // Current (live) view still keeps Wed owner $48/seat as active
    const liveRes = await apiJson(srv.baseUrl, "/api/state");
    const livePrice = liveRes.data.decisions.find((d: any) => d.decisionKey === "seat_price");
    expect(livePrice.currentValue).toBe("$48/seat");
  });

  it("3. Acceptance #1: full labeled Decision Evaluation Suite (12 cases stored in eval fixtures) passes 12/12", () => {
    const evalRes = runDecisionEvalSuite();
    expect(evalRes.totalCount).toBe(12);
    expect(evalRes.passedCount).toBe(12);
    for (const c of evalRes.results) {
      expect(c.passed, `${c.caseId}: ${c.detail}`).toBe(true);
    }
  });

  it("4. Acceptance #2: Feed Approval Recheck blocks stale send with 0 mock sends, patches only affected claim line, and preserves edits elsewhere", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentCountBefore = store.listMockSentEmails().length;

    // User manually edits Line 2 (greeting/intro paragraph), leaving Line 4 (rollout claim) untouched
    const editedLines = [...ROLLOUT_DRAFT_LINES];
    editedLines[1] =
      "Great speaking with you and Priya earlier — loved seeing the Acme staging cluster live!";
    const editRes = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: editedLines.join("\n\n") })
    });
    expect(editRes.status).toBe(200);

    // Owner moves rollout from Friday, June 12 -> Monday, June 15
    await apiJson(srv.baseUrl, "/api/scenarios/rollout_moved_monday", { method: "POST" });

    // Approval MUST fail with 409 STALE_FACT_CONFLICT and record ZERO new mock sends!
    const blocked = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("STALE_FACT_CONFLICT");
    expect(store.listMockSentEmails()).toHaveLength(sentCountBefore);
    expect(blocked.data.issues[0].kind).toBe("STALE_CLEAN_PATCH");
    expect(blocked.data.issues[0].boundValue).toBe("Friday, June 12");
    expect(blocked.data.issues[0].liveValue).toBe("Monday, June 15");

    // Apply clean single-line claim patch -> updates ONLY Line 4, keeps user's Line 2 verbatim!
    const patched = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({ claimKey: "rollout_date", mode: "apply_claim_update" })
    });
    expect(patched.status).toBe(200);
    const patchedLines = patched.data.draft.currentBody.split("\n\n");
    expect(patchedLines[1]).toBe(editedLines[1]);
    expect(patchedLines[3]).toContain("Monday, June 15");
    expect(patchedLines[3]).not.toContain("Friday, June 12");

    // Re-approving now succeeds cleanly and records exactly 1 new mock send
    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentCountBefore + 1);
    expect(approved.data.sentEmail.body).toContain(editedLines[1]);
    expect(approved.data.sentEmail.body).toContain("Monday, June 15");
  });

  it("5. Acceptance #2: when user edited the stale line directly, Approval Recheck flags STALE_LINE_CONFLICT with 0 mock sends and lets user resolve explicitly", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentCountBefore = store.listMockSentEmails().length;

    // User directly edits Line 4 (the rollout line itself!)
    const editedLines = [...ROLLOUT_DRAFT_LINES];
    editedLines[3] =
      "Our onboarding team is confirmed for a Friday, June 12 rollout at 9:00 AM PT with Sam on standby.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: editedLines.join("\n\n") })
    });

    // Owner moves rollout to Monday, June 15
    await apiJson(srv.baseUrl, "/api/scenarios/rollout_moved_monday", { method: "POST" });

    // Approve MUST block with 409 STALE_LINE_CONFLICT and record ZERO mock sends
    const blocked = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("STALE_LINE_CONFLICT");
    expect(blocked.data.issues[0].kind).toBe("STALE_LINE_CONFLICT");
    expect(store.listMockSentEmails()).toHaveLength(sentCountBefore);

    // Blind auto-patch MUST refuse (409 LINE_EDIT_CONFLICT) rather than overwriting user's edited line!
    const autoPatchBlocked = await apiJson(
      srv.baseUrl,
      "/api/feed/draft_rollout_client/resolve-recheck",
      {
        method: "POST",
        body: JSON.stringify({ claimKey: "rollout_date", mode: "apply_claim_update" })
      }
    );
    expect(autoPatchBlocked.status).toBe(409);
    expect(autoPatchBlocked.data.code).toBe("LINE_EDIT_CONFLICT");

    // User resolves explicitly keeping their "at 9:00 AM PT with Sam on standby" phrasing + Monday, June 15
    const customResolved =
      "Our onboarding team is confirmed for a Monday, June 15 rollout at 9:00 AM PT with Sam on standby.";
    const resolved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({
        claimKey: "rollout_date",
        mode: "save_resolved_line",
        customLineText: customResolved
      })
    });
    expect(resolved.status).toBe(200);
    expect(resolved.data.draft.currentBody).toContain(customResolved);

    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentCountBefore + 1);
  });

  it("6. Acceptance #2: unrelated project updates leave pending Feed approval cards unblocked", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    await apiJson(srv.baseUrl, "/api/scenarios/unrelated_noise", { method: "POST" });
    const state = await apiJson(srv.baseUrl, "/api/state");
    for (const card of state.data.feedDrafts) {
      expect(card.status, `${card.draftId} should start READY`).toBe("READY");
      expect(card.liveIssues).toHaveLength(0);
    }

    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
  });

  it("7. Acceptance #3: Forget Preview blocks dependent drafts, immediately purges Chat/MCP, rebuilds summary without bringing evidence back, and retains independently supported facts", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    // Before Forget: Chat search finds the confidential 15% side-letter discount
    const chatBefore = await apiJson(srv.baseUrl, "/api/chat/search?q=15%25+side-letter+discount");
    expect(chatBefore.data.totalHits).toBeGreaterThanOrEqual(1);

    // Preview Forget on src_mtg_thu_discount
    const previewRes = await apiJson(srv.baseUrl, "/api/forget/preview", {
      method: "POST",
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"] })
    });
    expect(previewRes.status).toBe(200);
    const preview = previewRes.data.preview;
    expect(preview.factsLosingAllSupport.some((f: any) => f.decisionKey === "side_letter_discount")).toBe(
      true
    );
    expect(
      preview.factsRetainedWithIndependentSupport.some((f: any) => f.decisionKey === "seat_count")
    ).toBe(true);
    expect(
      preview.dependentPendingDrafts.some((d: any) => d.draftId === "draft_discount_followup")
    ).toBe(true);
    expect(
      preview.externalImmutableSentEmails.some((e: any) => e.sentId === "sent_ext_midweek_report")
    ).toBe(true);

    // Stale planHash MUST be rejected (409 STALE_FORGET_PREVIEW)
    const staleExec = await apiJson(srv.baseUrl, "/api/forget/execute", {
      method: "POST",
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"], planHash: "bad_stale_hash" })
    });
    expect(staleExec.status).toBe(409);
    expect(staleExec.data.code).toBe("STALE_FORGET_PREVIEW");

    // Execute Forget with valid planHash
    const execRes = await apiJson(srv.baseUrl, "/api/forget/execute", {
      method: "POST",
      body: JSON.stringify({
        sourceIds: ["src_mtg_thu_discount"],
        planHash: preview.planHash
      })
    });
    expect(execRes.status).toBe(200);

    // Immediately after commit:
    // (a) Chat returns 0 hits for deleted confidential discount
    const chatAfter = await apiJson(srv.baseUrl, "/api/chat/search?q=15%25+side-letter+discount");
    expect(chatAfter.data.totalHits).toBe(0);
    expect(chatAfter.data.matchingDecisions).toHaveLength(0);

    // (b) Dependent pending draft is blocked with 409 DEPENDENCY_FORGOTTEN and 0 new mock sends!
    const sentBeforeAttempt = store.listMockSentEmails().length;
    const blockedDraft = await apiJson(srv.baseUrl, "/api/feed/draft_discount_followup/approve", {
      method: "POST"
    });
    expect(blockedDraft.status).toBe(409);
    expect(blockedDraft.data.code).toBe("DEPENDENCY_FORGOTTEN");
    expect(store.listMockSentEmails()).toHaveLength(sentBeforeAttempt);

    // (c) Summary rebuilt without 15% discount, AND calling Rebuild Summary again NEVER brings it back!
    const summaryText1 = JSON.stringify(execRes.data.summary);
    expect(summaryText1).not.toContain("15%");
    expect(summaryText1).toContain("250 seats");
    expect(summaryText1).toContain("$48/seat");

    const rebuiltAgain = await apiJson(srv.baseUrl, "/api/project/summary/rebuild", {
      method: "POST"
    });
    expect(rebuiltAgain.status).toBe(200);
    const summaryText2 = JSON.stringify(rebuiltAgain.data.summary);
    expect(summaryText2).not.toContain("15%");
    expect(summaryText2).toContain("250 seats");
    expect(summaryText2).toContain("$48/seat");
  });

  it("8. Acceptance #4: real local MCP JSON-RPC 2.0 endpoint (/mcp) reflects Forget immediately and honors bitemporal asOf", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const init = await apiJson(srv.baseUrl, "/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: {} })
    });
    expect(init.status).toBe(200);
    expect(init.data.result.serverInfo.name).toBe("littlebird-truth-workbench-mcp");

    const toolsList = await apiJson(srv.baseUrl, "/mcp", {
      method: "POST",
      body: JSON.stringify({ jsonrpc: "2.0", id: 2, method: "tools/list", params: {} })
    });
    expect(toolsList.data.result.tools.map((t: any) => t.name)).toContain("search_memory");

    // Before Forget: MCP finds 15% side-letter discount
    const mcpBefore = await apiJson(srv.baseUrl, "/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "search_memory", arguments: { query: "15% side-letter discount" } }
      })
    });
    expect(mcpBefore.data.result.structuredContent.totalHits).toBe(1);

    // Execute Forget
    const prev = await apiJson(srv.baseUrl, "/api/forget/preview", {
      method: "POST",
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"] })
    });
    await apiJson(srv.baseUrl, "/api/forget/execute", {
      method: "POST",
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"], planHash: prev.data.preview.planHash })
    });

    // Immediately after Forget: MCP returns 0 hits for 15% discount, still returns 250 seats!
    const mcpAfter = await apiJson(srv.baseUrl, "/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: { name: "search_memory", arguments: { query: "15% side-letter discount" } }
      })
    });
    expect(mcpAfter.data.result.structuredContent.totalHits).toBe(0);

    const mcpSeats = await apiJson(srv.baseUrl, "/mcp", {
      method: "POST",
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "tools/call",
        params: { name: "search_memory", arguments: { query: "250 seats" } }
      })
    });
    expect(mcpSeats.data.result.structuredContent.totalHits).toBeGreaterThanOrEqual(2);
  });

  it("9. Acceptance #4: separate standalone stdio MCP process observes Forget immediately over shared SQLite WAL", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    cleanups.push(() => {
      store.close();
      cleanupDb(dbPath);
    });

    // Spawn separate MCP server process via tsx pointing at the exact same SQLite WAL database
    const tsxBin = path.resolve(process.cwd(), "node_modules", ".bin", "tsx");
    const proc = spawn(tsxBin, ["src/server/mcpStdio.ts"], {
      cwd: process.cwd(),
      env: { ...process.env, LITTLEBIRD_DB: dbPath },
      stdio: ["pipe", "pipe", "pipe"]
    });
    cleanups.push(async () => {
      proc.stdin.end();
      await new Promise((r) => {
        proc.once("exit", r);
        setTimeout(r, 1000);
      });
    });

    const pending = new Map<number, (msg: any) => void>();
    const rl = readline.createInterface({ input: proc.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (pending.has(msg.id)) {
        const resolve = pending.get(msg.id)!;
        pending.delete(msg.id);
        resolve(msg);
      }
    });

    const rpc = (id: number, method: string, params: Record<string, unknown> = {}) =>
      new Promise<any>((resolve) => {
        pending.set(id, resolve);
        proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
      });

    const init = await rpc(1, "initialize");
    expect(init.result.protocolVersion).toBe("2025-03-26");

    // Before deletion: separate stdio MCP process returns the confidential discount segment
    const before = await rpc(2, "tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });
    expect(before.result.structuredContent.totalHits).toBe(1);

    // Commit Forget in the main store process
    const preview = store.previewForget({ sourceIds: ["src_mtg_thu_discount"] });
    store.executeForget({ sourceIds: ["src_mtg_thu_discount"] }, preview.planHash);

    // Immediately after commit: separate stdio MCP process returns 0 hits for discount, >=2 hits for 250 seats!
    const afterDiscount = await rpc(3, "tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });
    expect(afterDiscount.result.structuredContent.totalHits).toBe(0);

    const afterSeats = await rpc(4, "tools/call", {
      name: "search_memory",
      arguments: { query: "250 seats" }
    });
    expect(afterSeats.result.structuredContent.totalHits).toBeGreaterThanOrEqual(2);
  });

  it("10. Reset restores all synthetic renewal sources, drafts, summary, and clears Forget history cleanly", () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    cleanups.push(() => {
      store.close();
      cleanupDb(dbPath);
    });

    const prev = store.previewForget({ sourceIds: ["src_mtg_thu_discount"] });
    store.executeForget({ sourceIds: ["src_mtg_thu_discount"] }, prev.planHash);
    expect(store.searchMemory("15% side-letter discount").totalHits).toBe(0);

    store.resetDemo();
    const restored = store.getWorkspaceState();
    expect(restored.sources.some((s) => s.sourceId === "src_mtg_thu_discount")).toBe(true);
    expect(restored.forgetHistory).toHaveLength(0);
    expect(store.searchMemory("15% side-letter discount").totalHits).toBe(1);
  });

  it("11. Bug 2 regression: editing rollout line Friday -> Saturday while decision stays Friday blocks Approve (409) with 0 mock sends; also blocks ambiguous and unlocatable claims", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // 1. Contradictory Saturday edit while confirmed rollout decision remains Friday, June 12
    const satLines = [...ROLLOUT_DRAFT_LINES];
    satLines[3] =
      "Our onboarding team is confirmed for a Saturday, June 13 rollout with full workspace provisioning.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: satLines.join("\n\n") })
    });

    const blockedSat = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedSat.status).toBe(409);
    expect(blockedSat.data.code).toBe("CLAIM_TEXT_CONTRADICTION");
    expect(blockedSat.data.issues[0].kind).toBe("CLAIM_TEXT_MISMATCH");
    expect(blockedSat.data.issues[0].detectedOutgoingValues).toEqual(["Saturday, June 13"]);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // 2. Ambiguous multi-date edit ("Friday, June 12 or Saturday, June 13")
    const ambLines = [...ROLLOUT_DRAFT_LINES];
    ambLines[3] =
      "Our onboarding team is confirmed for a Friday, June 12 or Saturday, June 13 rollout.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: ambLines.join("\n\n") })
    });
    const blockedAmb = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedAmb.status).toBe(409);
    expect(blockedAmb.data.code).toBe("CLAIM_TEXT_AMBIGUOUS");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // 3. Unlocatable claim ("sometime next week")
    const missingLines = [...ROLLOUT_DRAFT_LINES];
    missingLines[3] = "Our onboarding team will launch sometime next week.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: missingLines.join("\n\n") })
    });
    const blockedMissing = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedMissing.status).toBe(409);
    expect(blockedMissing.data.code).toBe("CLAIM_TEXT_UNLOCATABLE");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);
  });

  it("12. Bug 2 regression: manual conflict resolution that still promises a stale or contradictory date is rejected (409 INVALID_CLAIM_RESOLUTION) with 0 mock sends", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // User edits Line 4 directly, then owner moves rollout Friday, June 12 -> Monday, June 15
    const edited = [...ROLLOUT_DRAFT_LINES];
    edited[3] = "Our onboarding team is confirmed for a Friday, June 12 rollout at 9 AM PT.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: edited.join("\n\n") })
    });
    await apiJson(srv.baseUrl, "/api/scenarios/rollout_moved_monday", { method: "POST" });

    // Attempting manual resolution that STILL promises stale Friday, June 12 MUST fail!
    const badRebind = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({
        claimKey: "rollout_date",
        mode: "save_resolved_line",
        customLineText: "Our onboarding team is confirmed for a Friday, June 12 rollout at 10 AM PT."
      })
    });
    expect(badRebind.status).toBe(409);
    expect(badRebind.data.code).toBe("INVALID_CLAIM_RESOLUTION");

    // Draft remains blocked with 0 mock sends recorded
    const stillBlocked = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(stillBlocked.status).toBe(409);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // Valid manual resolution promising Monday, June 15 succeeds and unlocks clean Approve
    const goodRebind = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({
        claimKey: "rollout_date",
        mode: "save_resolved_line",
        customLineText: "Our onboarding team is confirmed for a Monday, June 15 rollout at 10 AM PT."
      })
    });
    expect(goodRebind.status).toBe(200);

    const okApprove = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(okApprove.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);
  });

  it("13. Bug 3 regression: owner rejection 'I did not approve the proposed $60/seat.' keeps $48/seat current via API scenario and logs IGNORED_REJECTED_PROPOSAL", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const injected = await apiJson(srv.baseUrl, "/api/scenarios/rejected_proposal_60", {
      method: "POST"
    });
    expect(injected.status).toBe(200);

    const price = injected.data.state.decisions.find((d: any) => d.decisionKey === "seat_price");
    expect(price.status).toBe("CONFIRMED");
    expect(price.currentValue).toBe("$48/seat");
    expect(
      price.ignoredEvents.some(
        (e: any) =>
          e.sourceId === "src_email_thu_reject_60" &&
          e.value === "$60/seat" &&
          e.disposition === "IGNORED_REJECTED_PROPOSAL"
      )
    ).toBe(true);
  });

  it("14. Bug 1 regression (server-side): Forget execute rejects mismatched selection vs planHash with 409 and deletes neither source", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const prevA = await apiJson(srv.baseUrl, "/api/forget/preview", {
      method: "POST",
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"] })
    });
    expect(prevA.status).toBe(200);

    // Attempt executing Forget for a different source using Source A's planHash
    const mismatched = await apiJson(srv.baseUrl, "/api/forget/execute", {
      method: "POST",
      body: JSON.stringify({
        sourceIds: ["src_slack_thu_casual"],
        planHash: prevA.data.preview.planHash
      })
    });
    expect(mismatched.status).toBe(409);
    expect(mismatched.data.code).toBe("STALE_FORGET_PREVIEW");

    // Neither source was deleted!
    const activeIds = store.listSources().map((s) => s.sourceId);
    expect(activeIds).toContain("src_mtg_thu_discount");
    expect(activeIds).toContain("src_slack_thu_casual");
  });

  it("15. Feed Approval Recheck (Failure 1 regression): blocks negated bound rollout ('We will not roll out on Friday, June 12.') and conditional wording with 0 mock sends, including on manual rebind", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // 1. Replace bound Line 4 with exact negation while confirmed rollout is Friday, June 12
    const negatedLines = [...ROLLOUT_DRAFT_LINES];
    negatedLines[3] = "We will not roll out on Friday, June 12.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: negatedLines.join("\n\n") })
    });

    const blockedNeg = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedNeg.status).toBe(409);
    expect(blockedNeg.data.code).toBe("CLAIM_TEXT_CONTRADICTION");
    expect(blockedNeg.data.issues[0].discrepancyReason).toBe("NEGATED");
    expect(blockedNeg.data.issues[0].conflictingExcerpt).toBe(
      "We will not roll out on Friday, June 12."
    );
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // Manual rebind trying to save a negated line MUST also be rejected with 409!
    const badNegRebind = await apiJson(
      srv.baseUrl,
      "/api/feed/draft_rollout_client/resolve-recheck",
      {
        method: "POST",
        body: JSON.stringify({
          claimKey: "rollout_date",
          mode: "save_resolved_line",
          customLineText: "We will not roll out on Friday, June 12."
        })
      }
    );
    expect(badNegRebind.status).toBe(409);
    expect(badNegRebind.data.code).toBe("INVALID_CLAIM_RESOLUTION");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // 2. Conditional wording alone must NOT satisfy an affirmative commitment
    const condLines = [...ROLLOUT_DRAFT_LINES];
    condLines[3] = "We might roll out on Friday, June 12 if security finishes in time.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: condLines.join("\n\n") })
    });
    const blockedCond = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedCond.status).toBe(409);
    expect(blockedCond.data.code).toBe("CLAIM_TEXT_AMBIGUOUS");
    expect(blockedCond.data.issues[0].discrepancyReason).toBe("CONDITIONAL");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // 3. Restoring an affirmative commitment allows exactly 1 mock send
    const fixedRes = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({
        claimKey: "rollout_date",
        mode: "use_suggested_line"
      })
    });
    expect(fixedRes.status).toBe(200);
    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);
  });

  it("16. Feed Approval Recheck (Failure 2 regression): blocks contradictory rollout claim in intro paragraph ('Quick correction: rollout is on Saturday, June 13.') with 0 mock sends, then sends cleanly once fixed", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // Leave bound Line 4 (Friday, June 12) intact; add contradictory rollout claim in Line 2!
    const crossLines = [...ROLLOUT_DRAFT_LINES];
    crossLines[1] = `${ROLLOUT_DRAFT_LINES[1]} Quick correction: rollout is on Saturday, June 13.`;
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: crossLines.join("\n\n") })
    });

    const blockedCross = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedCross.status).toBe(409);
    expect(blockedCross.data.code).toBe("CLAIM_TEXT_AMBIGUOUS");
    expect(blockedCross.data.issues[0].conflictLineIndex).toBe(1);
    expect(blockedCross.data.issues[0].conflictingExcerpt).toBe(
      "Quick correction: rollout is on Saturday, June 13."
    );
    expect(blockedCross.data.issues[0].liveValue).toBe("Friday, June 12");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // Resolving via suggested clean Line 2 strips the conflicting sentence, preserves Line 4, and sends ONCE!
    const resolved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({
        claimKey: "rollout_date",
        mode: "use_suggested_line"
      })
    });
    expect(resolved.status).toBe(200);
    expect(resolved.data.draft.currentBody).not.toContain("Saturday, June 13");
    expect(resolved.data.draft.currentBody).toContain("Friday, June 12");

    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);
  });

  it("17. Feed Approval Recheck: accepts unrelated dates (Friday invoice deadline) and clearly historical past-plan references", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // 1. Unrelated invoice deadline date in intro + clearly historical past-plan reference on rollout line
    const validLines = [...ROLLOUT_DRAFT_LINES];
    validLines[1] =
      "Thanks for the kickoff session. Please note our billing team's Friday, June 19 invoice deadline.";
    validLines[3] =
      "Previously we planned a Thursday, June 11 rollout, and our onboarding team is now confirmed for a Friday, June 12 rollout.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: validLines.join("\n\n") })
    });

    const approved1 = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved1.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);

    // 2. Also test "moved the rollout from Friday, June 12 to Monday, June 15" after owner confirms Monday!
    store.resetDemo();
    const sentBefore2 = store.listMockSentEmails().length;
    await apiJson(srv.baseUrl, "/api/scenarios/rollout_moved_monday", { method: "POST" });
    const resolvedFromTo = await apiJson(
      srv.baseUrl,
      "/api/feed/draft_rollout_client/resolve-recheck",
      {
        method: "POST",
        body: JSON.stringify({
          claimKey: "rollout_date",
          mode: "save_resolved_line",
          customLineText:
            "Following security review, we moved the rollout from Friday, June 12 to Monday, June 15."
        })
      }
    );
    expect(resolvedFromTo.status).toBe(200);
    const approved2 = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved2.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore2 + 1);
  });

  it("18. Feed Approval Recheck: Friday-to-Monday refresh still preserves unrelated user edits (including an unrelated Friday invoice deadline in intro)", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;
    const introWithInvoiceDate =
      "Great chatting today — please keep the Friday, June 19 invoice deadline on finance's radar.";
    const edited = [...ROLLOUT_DRAFT_LINES];
    edited[1] = introWithInvoiceDate;
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: edited.join("\n\n") })
    });

    await apiJson(srv.baseUrl, "/api/scenarios/rollout_moved_monday", { method: "POST" });
    const blocked = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("STALE_FACT_CONFLICT");
    expect(blocked.data.issues[0].kind).toBe("STALE_CLEAN_PATCH");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    const patched = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({ claimKey: "rollout_date", mode: "apply_claim_update" })
    });
    expect(patched.status).toBe(200);
    const lines = patched.data.draft.currentBody.split("\n\n");
    expect(lines[1]).toBe(introWithInvoiceDate);
    expect(lines[3]).toContain("Monday, June 15");

    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);
  });

  it("19. Feed Approval Recheck (Date-free cancellation regression): blocks 'Quick update: the rollout is canceled.' in intro with 0 mock sends and rejects manual rebind keeping cancellation; corrected draft sends once", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // Leave bound Friday, June 12 line intact; add date-free cancellation in Line 2!
    const canceledLines = [...ROLLOUT_DRAFT_LINES];
    canceledLines[1] = `${ROLLOUT_DRAFT_LINES[1]} Quick update: the rollout is canceled.`;
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: canceledLines.join("\n\n") })
    });

    const blocked = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blocked.status).toBe(409);
    expect(blocked.data.code).toBe("CLAIM_TEXT_CONTRADICTION");
    expect(blocked.data.issues[0].discrepancyReason).toBe("NEGATED");
    expect(blocked.data.issues[0].conflictLineIndex).toBe(1);
    expect(blocked.data.issues[0].conflictingExcerpt).toBe(
      "Quick update: the rollout is canceled."
    );
    expect(blocked.data.issues[0].liveValue).toBe("Friday, June 12");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // Manual rebind that still keeps a cancellation/hold MUST be rejected with 409!
    const badRebind = await apiJson(
      srv.baseUrl,
      "/api/feed/draft_rollout_client/resolve-recheck",
      {
        method: "POST",
        body: JSON.stringify({
          claimKey: "rollout_date",
          mode: "save_resolved_line",
          customLineText: `${ROLLOUT_DRAFT_LINES[1]} Note: rollout is still on hold.`
        })
      }
    );
    expect(badRebind.status).toBe(409);
    expect(badRebind.data.code).toBe("INVALID_CLAIM_RESOLUTION");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // Removing the contradiction unlocks clean approval and records exactly 1 mock send
    const fixed = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/resolve-recheck", {
      method: "POST",
      body: JSON.stringify({ claimKey: "rollout_date", mode: "use_suggested_line" })
    });
    expect(fixed.status).toBe(200);
    expect(fixed.data.draft.currentBody).not.toContain("canceled");

    const approved = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approved.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);
  });

  it("20. Feed Approval Recheck: blocks date-free rollout hold and postponement statements with 0 mock sends", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // 1. Date-free "on hold"
    const holdLines = [...ROLLOUT_DRAFT_LINES];
    holdLines[1] = `${ROLLOUT_DRAFT_LINES[1]} Heads up: we have placed the rollout on hold.`;
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: holdLines.join("\n\n") })
    });
    const blockedHold = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedHold.status).toBe(409);
    expect(blockedHold.data.code).toBe("CLAIM_TEXT_CONTRADICTION");
    expect(blockedHold.data.issues[0].conflictingExcerpt).toBe(
      "Heads up: we have placed the rollout on hold."
    );
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);

    // 2. Date-free "postponed"
    const postLines = [...ROLLOUT_DRAFT_LINES];
    postLines[1] = `${ROLLOUT_DRAFT_LINES[1]} Unfortunately the rollout is postponed indefinitely.`;
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: postLines.join("\n\n") })
    });
    const blockedPost = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(blockedPost.status).toBe(409);
    expect(blockedPost.data.code).toBe("CLAIM_TEXT_CONTRADICTION");
    expect(store.listMockSentEmails()).toHaveLength(sentBefore);
  });

  it("21. Feed Approval Recheck: allows unrelated webinar cancellation and clearly historical rollout cancellation followed by confirmed plan", async () => {
    const dbPath = makeTempDb();
    const store = new TruthWorkbenchStore(dbPath);
    const srv = await startServer(store);
    cleanups.push(async () => {
      await srv.close();
      store.close();
      cleanupDb(dbPath);
    });

    const sentBefore = store.listMockSentEmails().length;

    // 1. Unrelated webinar cancellation in intro + Friday, June 12 rollout intact -> PASSES!
    const webinarLines = [...ROLLOUT_DRAFT_LINES];
    webinarLines[1] =
      "Quick note: next month's joint customer webinar is canceled, so we will focus on onboarding.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: webinarLines.join("\n\n") })
    });
    const approvedWebinar = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approvedWebinar.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore + 1);

    // 2. Clearly historical rollout cancellation followed by confirmed Friday, June 12 plan -> PASSES!
    store.resetDemo();
    const sentBefore2 = store.listMockSentEmails().length;
    const histLines = [...ROLLOUT_DRAFT_LINES];
    histLines[1] =
      "Previously the rollout was canceled during legal review, and we are glad everything is cleared.";
    histLines[3] =
      "Although the rollout was initially put on hold last week, our onboarding team is now confirmed for a Friday, June 12 rollout.";
    await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/body", {
      method: "POST",
      body: JSON.stringify({ body: histLines.join("\n\n") })
    });
    const approvedHist = await apiJson(srv.baseUrl, "/api/feed/draft_rollout_client/approve", {
      method: "POST"
    });
    expect(approvedHist.status).toBe(200);
    expect(store.listMockSentEmails()).toHaveLength(sentBefore2 + 1);
  });
});
