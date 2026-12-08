import express, { type NextFunction, type Request, type Response } from "express";
import fs from "node:fs";
import path from "node:path";
import { HttpError, TruthWorkbenchStore } from "./db.js";
import { runDecisionEvalSuite } from "./evalSuite.js";
import { handleMcpJsonRpc, type JsonRpcRequest } from "./mcpHandler.js";

export function createApp(store: TruthWorkbenchStore): express.Express {
  const app = express();
  app.use(express.json({ limit: "1mb" }));

  app.get("/api/health", (_req, res) => {
    res.json({ ok: true, dbPath: store.dbPath });
  });

  app.get("/api/state", (req, res) => {
    const asOf =
      typeof req.query.asOf === "string" && req.query.asOf.trim() ? req.query.asOf.trim() : null;
    res.json(store.getWorkspaceState(asOf));
  });

  app.get("/api/eval", (_req, res) => {
    res.json(runDecisionEvalSuite());
  });

  app.post("/api/scenarios/:name", (req, res) => {
    const name = req.params.name;
    if (
      name !== "late_discovered_memo" &&
      name !== "rollout_moved_monday" &&
      name !== "unrelated_noise" &&
      name !== "billing_conflict" &&
      name !== "rejected_proposal_60"
    ) {
      throw new HttpError(400, "UNKNOWN_SCENARIO", `Unknown scenario: ${name}`);
    }
    const result = store.injectScenario(name);
    res.json({
      ...result,
      state: store.getWorkspaceState()
    });
  });

  app.post("/api/feed/:draftId/body", (req, res) => {
    const body = typeof req.body?.body === "string" ? req.body.body : "";
    const draft = store.updateFeedDraftBody(req.params.draftId, body);
    res.json({ draft, state: store.getWorkspaceState() });
  });

  app.post("/api/feed/:draftId/approve", (req, res) => {
    const result = store.approveFeedDraft(req.params.draftId);
    res.json({ ...result, state: store.getWorkspaceState() });
  });

  app.post("/api/feed/:draftId/resolve-recheck", (req, res) => {
    const claimKey = typeof req.body?.claimKey === "string" ? req.body.claimKey : "";
    const mode = req.body?.mode;
    const customLineText =
      typeof req.body?.customLineText === "string" ? req.body.customLineText : undefined;
    if (
      mode !== "apply_claim_update" &&
      mode !== "use_suggested_line" &&
      mode !== "save_resolved_line"
    ) {
      throw new HttpError(400, "INVALID_MODE", "Invalid recheck resolution mode.");
    }
    const draft = store.resolveFeedRecheck(req.params.draftId, claimKey, mode, customLineText);
    res.json({ draft, state: store.getWorkspaceState() });
  });

  app.post("/api/forget/preview", (req, res) => {
    const sourceIds = Array.isArray(req.body?.sourceIds)
      ? req.body.sourceIds.filter((s: unknown): s is string => typeof s === "string")
      : undefined;
    const fromTime = typeof req.body?.fromTime === "string" ? req.body.fromTime : undefined;
    const toTime = typeof req.body?.toTime === "string" ? req.body.toTime : undefined;
    const preview = store.previewForget({ sourceIds, fromTime, toTime });
    res.json({ preview });
  });

  app.post("/api/forget/execute", (req, res) => {
    const sourceIds = Array.isArray(req.body?.sourceIds)
      ? req.body.sourceIds.filter((s: unknown): s is string => typeof s === "string")
      : undefined;
    const fromTime = typeof req.body?.fromTime === "string" ? req.body.fromTime : undefined;
    const toTime = typeof req.body?.toTime === "string" ? req.body.toTime : undefined;
    const planHash = typeof req.body?.planHash === "string" ? req.body.planHash : "";
    const result = store.executeForget({ sourceIds, fromTime, toTime }, planHash);
    res.json({ ...result, state: store.getWorkspaceState() });
  });

  app.post("/api/project/summary/rebuild", (_req, res) => {
    const summary = store.rebuildProjectSummary();
    res.json({ summary, state: store.getWorkspaceState() });
  });

  app.get("/api/chat/search", (req, res) => {
    const q = typeof req.query.q === "string" ? req.query.q : "";
    const asOf =
      typeof req.query.asOf === "string" && req.query.asOf.trim() ? req.query.asOf.trim() : null;
    res.json(store.searchMemory(q, asOf));
  });

  app.post("/api/reset", (_req, res) => {
    store.resetDemo();
    res.json({
      message: "Synthetic Acme Corp renewal state restored.",
      state: store.getWorkspaceState()
    });
  });

  // Real local Model Context Protocol (MCP) Streamable HTTP JSON-RPC 2.0 endpoint
  app.post("/mcp", (req, res) => {
    const rpc = req.body as JsonRpcRequest;
    const reply = handleMcpJsonRpc(store, rpc);
    if (!reply) {
      res.status(202).end();
      return;
    }
    res.json(reply);
  });

  // Serve built client assets when dist/client exists
  const clientDir = path.resolve(process.cwd(), "dist", "client");
  if (fs.existsSync(clientDir)) {
    app.use(express.static(clientDir));
    app.get("/{*splat}", (req, res, next) => {
      if (req.path.startsWith("/api/") || req.path === "/mcp") return next();
      res.sendFile(path.join(clientDir, "index.html"));
    });
  }

  app.use((err: unknown, _req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof HttpError) {
      res.status(err.status).json({
        error: err.message,
        code: err.code,
        ...(err.details ?? {})
      });
      return;
    }
    res.status(500).json({
      error: err instanceof Error ? err.message : "Internal server error",
      code: "INTERNAL_ERROR"
    });
  });

  return app;
}
