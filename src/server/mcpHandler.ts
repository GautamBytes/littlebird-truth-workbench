import type { TruthWorkbenchStore } from "./db.js";
import { resolveDecisions } from "./decisionExtractor.js";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export interface JsonRpcRequest {
  jsonrpc: "2.0";
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: "2.0";
  id: string | number | null;
  result?: unknown;
  error?: {
    code: number;
    message: string;
    data?: unknown;
  };
}

export const MCP_TOOLS = [
  {
    name: "search_memory",
    description:
      "Search Littlebird Truth Workbench project memory (sources and resolved decisions). Respects deletions immediately and supports optional bitemporal asOf knowledge cutoffs.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "Search phrase or keywords (e.g., '15% discount', 'seat price', 'rollout')."
        },
        asOf: {
          type: "string",
          description:
            "Optional ISO-8601 bitemporal knowledge cutoff (returns only sources capturedAt <= asOf and effectiveAt <= asOf)."
        }
      },
      required: ["query"]
    }
  },
  {
    name: "get_project_decisions",
    description:
      "Retrieve resolved project decisions with version timelines, provenance, and abstention flags for Acme Corp Q3 Renewal.",
    inputSchema: {
      type: "object",
      properties: {
        asOf: {
          type: "string",
          description: "Optional ISO-8601 bitemporal knowledge cutoff."
        }
      }
    }
  },
  {
    name: "get_project_summary",
    description:
      "Retrieve the latest rebuilt project summary backed strictly by non-deleted active sources.",
    inputSchema: {
      type: "object",
      properties: {}
    }
  }
];

/**
 * Handles a spec-compliant Model Context Protocol (MCP) JSON-RPC 2.0 message
 * directly against the live SQLite WAL TruthWorkbenchStore.
 * Returns null for JSON-RPC notifications (messages without an `id`).
 */
export function handleMcpJsonRpc(
  store: TruthWorkbenchStore,
  req: JsonRpcRequest
): JsonRpcResponse | null {
  const isNotification = req.id === undefined;

  if (req.jsonrpc !== "2.0" || typeof req.method !== "string") {
    return {
      jsonrpc: "2.0",
      id: req.id ?? null,
      error: { code: -32600, message: "Invalid JSON-RPC 2.0 request." }
    };
  }

  if (req.method === "notifications/initialized" || req.method === "notifications/cancelled") {
    return null;
  }

  const id = req.id ?? null;

  if (req.method === "initialize") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: {
          tools: { listChanged: false }
        },
        serverInfo: {
          name: "littlebird-truth-workbench-mcp",
          version: "0.1.0"
        }
      }
    };
  }

  if (req.method === "ping") {
    return { jsonrpc: "2.0", id, result: {} };
  }

  if (req.method === "tools/list") {
    return {
      jsonrpc: "2.0",
      id,
      result: {
        tools: MCP_TOOLS
      }
    };
  }

  if (req.method === "tools/call") {
    const params = req.params ?? {};
    const toolName = typeof params.name === "string" ? params.name : "";
    const args = (params.arguments ?? {}) as Record<string, unknown>;

    if (args.asOf != null && (typeof args.asOf !== "string" || !Number.isFinite(Date.parse(args.asOf)))) {
      return { jsonrpc: "2.0", id, error: { code: -32602, message: "Provide a valid cutoff timestamp." } };
    }
    if (toolName === "search_memory") {
      if (typeof args.query !== "string" || !args.query.trim()) {
        return { jsonrpc: "2.0", id, error: { code: -32602, message: "Enter a nonempty memory query." } };
      }
      const query = args.query;
      const asOf = typeof args.asOf === "string" && args.asOf.trim() ? args.asOf.trim() : null;
      const payload = store.searchMemory(query, asOf);
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(payload, null, 2)
            }
          ],
          structuredContent: payload,
          isError: false
        }
      };
    }

    if (toolName === "get_project_decisions") {
      const asOf = typeof args.asOf === "string" && args.asOf.trim() ? args.asOf.trim() : null;
      const decisions = resolveDecisions(store.listSources(), { asOf });
      const payload = { asOf, decisions };
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(payload, null, 2)
            }
          ],
          structuredContent: payload,
          isError: false
        }
      };
    }

    if (toolName === "get_project_summary") {
      const summary = store.getProjectSummary();
      return {
        jsonrpc: "2.0",
        id,
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(summary, null, 2)
            }
          ],
          structuredContent: summary,
          isError: false
        }
      };
    }

    return {
      jsonrpc: "2.0",
      id,
      error: {
        code: -32602,
        message: `Unknown MCP tool: ${toolName}`
      }
    };
  }

  if (isNotification) return null;

  return {
    jsonrpc: "2.0",
    id,
    error: {
      code: -32601,
      message: `Method not found: ${req.method}`
    }
  };
}
