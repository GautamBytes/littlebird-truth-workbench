import path from "node:path";
import readline from "node:readline";
import { TruthWorkbenchStore } from "./db.js";
import { handleMcpJsonRpc, type JsonRpcRequest } from "./mcpHandler.js";

/**
 * Standalone Model Context Protocol (MCP) stdio server backed directly by the
 * shared local SQLite WAL database (`LITTLEBIRD_DB`).
 * Speaks standard newline-delimited JSON-RPC 2.0 over stdin/stdout.
 */
const dbPath =
  process.env.LITTLEBIRD_DB ?? path.resolve(process.cwd(), "data", "littlebird-truth.sqlite3");

const store = new TruthWorkbenchStore(dbPath);

const rl = readline.createInterface({
  input: process.stdin,
  crlfDelay: Infinity
});

rl.on("line", (line) => {
  const trimmed = line.trim();
  if (!trimmed) return;
  try {
    const req = JSON.parse(trimmed) as JsonRpcRequest;
    const res = handleMcpJsonRpc(store, req);
    if (res) {
      process.stdout.write(`${JSON.stringify(res)}\n`);
    }
  } catch (err) {
    process.stdout.write(
      `${JSON.stringify({
        jsonrpc: "2.0",
        id: null,
        error: {
          code: -32700,
          message: err instanceof Error ? err.message : "Parse error"
        }
      })}\n`
    );
  }
});

rl.on("close", () => {
  store.close();
  process.exit(0);
});
