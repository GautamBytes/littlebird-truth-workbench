import { it, expect } from "vitest";
import { TruthWorkbenchStore } from "../src/server/db.js";
import { handleMcpJsonRpc } from "../src/server/mcpHandler.js";

it.each([{}, { query: 42 }, { query: " " }, { query: "Acme", asOf: "yesterday" }])(
  "rejects an invalid memory query without returning project content %j",
  (args) => {
    const store = new TruthWorkbenchStore(":memory:");
    try {
      const reply = handleMcpJsonRpc(store, {
        jsonrpc: "2.0",
        id: 1,
        method: "tools/call",
        params: { name: "search_memory", arguments: args }
      });
      expect(reply?.error?.code).toBe(-32602);
      expect(reply?.result).toBeUndefined();
    } finally {
      store.close();
    }
  }
);
