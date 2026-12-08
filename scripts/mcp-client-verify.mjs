#!/usr/bin/env node
/**
 * Separate standalone Model Context Protocol (MCP) client verifier.
 * Connects to Littlebird Truth Workbench over BOTH:
 *   1. Stdio MCP transport (spawning `dist/server/server/mcpStdio.js` against the shared SQLite WAL DB)
 *   2. HTTP MCP transport (`POST http://127.0.0.1:<PORT>/mcp`)
 *
 * Verifies real MCP `initialize`, `notifications/initialized`, `tools/list`, and
 * `tools/call(search_memory)` BEFORE and AFTER Forget commits!
 */
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");

class StdioMcpClient {
  constructor(dbPath) {
    this.proc = spawn("node", [path.join(ROOT, "dist/server/server/mcpStdio.js")], {
      cwd: ROOT,
      env: { ...process.env, LITTLEBIRD_DB: dbPath },
      stdio: ["pipe", "pipe", "pipe"]
    });
    this.nextId = 1;
    this.pending = new Map();
    const rl = readline.createInterface({ input: this.proc.stdout });
    rl.on("line", (line) => {
      if (!line.trim()) return;
      const msg = JSON.parse(line);
      if (msg.id !== undefined && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(`MCP error ${msg.error.code}: ${msg.error.message}`));
        else resolve(msg.result);
      }
    });
  }

  request(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  }

  notify(method, params = {}) {
    this.proc.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", method, params })}\n`);
  }

  async close() {
    this.proc.stdin.end();
    await new Promise((r) => {
      this.proc.once("exit", r);
      setTimeout(r, 1000);
    });
  }
}

async function httpMcpCall(baseUrl, id, method, params = {}) {
  const res = await fetch(`${baseUrl}/mcp`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ jsonrpc: "2.0", id, method, params })
  });
  if (res.status === 202) return null;
  const json = await res.json();
  if (json.error) throw new Error(`HTTP MCP error ${json.error.code}: ${json.error.message}`);
  return json.result;
}

async function startHttpServer(port, dbPath) {
  const proc = spawn("node", [path.join(ROOT, "dist/server/server/index.js")], {
    cwd: ROOT,
    env: { ...process.env, HOST: "127.0.0.1", PORT: String(port), LITTLEBIRD_DB: dbPath },
    stdio: ["ignore", "pipe", "pipe"]
  });
  await new Promise((resolve, reject) => {
    let out = "";
    const timer = setTimeout(() => reject(new Error(`Server start timeout:\n${out}`)), 10000);
    proc.stdout.on("data", (d) => {
      out += d.toString("utf8");
      if (out.includes(`http://127.0.0.1:${port}`)) {
        clearTimeout(timer);
        resolve();
      }
    });
    proc.stderr.on("data", (d) => (out += d.toString("utf8")));
    proc.once("exit", (c) => {
      clearTimeout(timer);
      reject(new Error(`Server exited ${c}:\n${out}`));
    });
  });
  return proc;
}

async function main() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "littlebird-mcp-verify-"));
  const dbPath = path.join(tmpDir, "workbench.sqlite3");
  const port = 4231;
  const baseUrl = `http://127.0.0.1:${port}`;
  const serverProc = await startHttpServer(port, dbPath);
  const stdioClient = new StdioMcpClient(dbPath);

  try {
    // 1. Handshake & tools/list over BOTH stdio and HTTP MCP transports
    const stdioInit = await stdioClient.request("initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "standalone-stdio-mcp-client", version: "1.0.0" },
      capabilities: {}
    });
    stdioClient.notify("notifications/initialized");
    const stdioTools = await stdioClient.request("tools/list");

    const httpInit = await httpMcpCall(baseUrl, 1, "initialize", {
      protocolVersion: "2025-03-26",
      clientInfo: { name: "standalone-http-mcp-client", version: "1.0.0" },
      capabilities: {}
    });
    const httpTools = await httpMcpCall(baseUrl, 2, "tools/list");

    // 2. BEFORE Forget: query confidential 15% side-letter discount via BOTH MCP transports
    const stdioBefore = await stdioClient.request("tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });
    const httpBefore = await httpMcpCall(baseUrl, 3, "tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });

    if (
      stdioBefore.structuredContent.totalHits < 1 ||
      httpBefore.structuredContent.totalHits < 1
    ) {
      throw new Error("Expected MCP search_memory to return confidential discount BEFORE Forget.");
    }

    // 3. Execute Forget Preview -> Forget Execute on src_mtg_thu_discount via HTTP API
    const previewRes = await fetch(`${baseUrl}/api/forget/preview`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ sourceIds: ["src_mtg_thu_discount"] })
    }).then((r) => r.json());

    const execRes = await fetch(`${baseUrl}/api/forget/execute`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        sourceIds: ["src_mtg_thu_discount"],
        planHash: previewRes.preview.planHash
      })
    }).then((r) => r.json());

    // 4. IMMEDIATELY AFTER Forget commits: query BOTH separate MCP clients!
    const stdioAfterDiscount = await stdioClient.request("tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });
    const httpAfterDiscount = await httpMcpCall(baseUrl, 4, "tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });

    if (
      stdioAfterDiscount.structuredContent.totalHits !== 0 ||
      httpAfterDiscount.structuredContent.totalHits !== 0 ||
      stdioAfterDiscount.structuredContent.matchingDecisions.length !== 0
    ) {
      throw new Error(
        `Forgotten evidence leaked via MCP! stdio=${JSON.stringify(stdioAfterDiscount.structuredContent)} http=${JSON.stringify(httpAfterDiscount.structuredContent)}`
      );
    }

    // 5. Trigger explicit Project Summary rebuild and verify deleted discount stays absent via MCP!
    const rebuildRes = await fetch(`${baseUrl}/api/project/summary/rebuild`, {
      method: "POST"
    }).then((r) => r.json());
    const stdioSummaryAfterRebuild = await stdioClient.request("tools/call", {
      name: "get_project_summary",
      arguments: {}
    });
    const httpSummaryAfterRebuild = await httpMcpCall(baseUrl, 5, "tools/call", {
      name: "get_project_summary",
      arguments: {}
    });
    const stdioAfterRebuildSearch = await stdioClient.request("tools/call", {
      name: "search_memory",
      arguments: { query: "15% side-letter discount" }
    });
    if (
      JSON.stringify(stdioSummaryAfterRebuild.structuredContent).includes("15%") ||
      JSON.stringify(httpSummaryAfterRebuild.structuredContent).includes("15%") ||
      stdioAfterRebuildSearch.structuredContent.totalHits !== 0
    ) {
      throw new Error("Deleted 15% discount reappeared after summary rebuild!");
    }

    // 6. Verify independently supported facts ($48/seat & 250 seats) remain searchable via MCP!
    const stdioAfterSeats = await stdioClient.request("tools/call", {
      name: "search_memory",
      arguments: { query: "250 seats" }
    });
    const httpAfterSeats = await httpMcpCall(baseUrl, 6, "tools/call", {
      name: "search_memory",
      arguments: { query: "250 seats" }
    });
    if (
      stdioAfterSeats.structuredContent.totalHits < 2 ||
      httpAfterSeats.structuredContent.totalHits < 2
    ) {
      throw new Error("Independently supported 250 seats disappeared from MCP after Forget!");
    }

    console.log(
      JSON.stringify(
        {
          verifiedSeparateMcpClients: true,
          protocolVersion: stdioInit.protocolVersion,
          httpServerName: httpInit.serverInfo.name,
          registeredTools: stdioTools.tools.map((t) => t.name),
          httpToolsCount: httpTools.tools.length,
          beforeForget: {
            stdioDiscountHits: stdioBefore.structuredContent.totalHits,
            httpDiscountHits: httpBefore.structuredContent.totalHits
          },
          forgetExecuted: {
            deletedSourceIds: execRes.audit.deletedSourceIds,
            flaggedDraftIds: execRes.audit.flaggedDraftIds,
            rebuiltSummaryRevision: execRes.audit.rebuiltSummaryRevision
          },
          afterForgetAndSummaryRebuild: {
            rebuiltSummaryRevisionAfterExplicitRebuild: rebuildRes.summary.summaryRevision,
            stdioDiscountHits: stdioAfterDiscount.structuredContent.totalHits,
            httpDiscountHits: httpAfterDiscount.structuredContent.totalHits,
            stdioDiscountHitsAfterRebuild: stdioAfterRebuildSearch.structuredContent.totalHits,
            summaryContainsDiscount: false,
            stdioIndependent250SeatsHits: stdioAfterSeats.structuredContent.totalHits,
            httpIndependent250SeatsHits: httpAfterSeats.structuredContent.totalHits
          }
        },
        null,
        2
      )
    );
  } finally {
    await stdioClient.close();
    serverProc.kill("SIGTERM");
    await new Promise((r) => setTimeout(r, 200));
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
