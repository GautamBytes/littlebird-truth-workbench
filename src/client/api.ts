import type {
  EvalCaseResult,
  FeedDraftItem,
  ForgetAuditRecord,
  ForgetPreviewResult,
  MockSentEmail,
  ProjectSummary,
  SearchMemoryResponse,
  WorkbenchStateResponse
} from "../shared/types.js";

export class ApiError extends Error {
  status: number;
  code: string;
  details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown> = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

async function reqJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...init,
    headers: {
      ...(init?.body ? { "content-type": "application/json" } : {}),
      ...(init?.headers ?? {})
    }
  });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.code === "string" ? data.code : "REQUEST_FAILED",
      typeof data.error === "string" ? data.error : `HTTP ${res.status}`,
      data
    );
  }
  return data as T;
}

export function fetchState(asOf?: string | null): Promise<WorkbenchStateResponse> {
  const qs = asOf ? `?asOf=${encodeURIComponent(asOf)}` : "";
  return reqJson<WorkbenchStateResponse>(`/api/state${qs}`);
}

export function fetchEvalSuite(): Promise<{
  passedCount: number;
  totalCount: number;
  results: EvalCaseResult[];
}> {
  return reqJson("/api/eval");
}

export function injectScenarioApi(
  name:
    | "late_discovered_memo"
    | "rollout_moved_monday"
    | "unrelated_noise"
    | "billing_conflict"
    | "rejected_proposal_60"
): Promise<{ message: string; state: WorkbenchStateResponse }> {
  return reqJson(`/api/scenarios/${name}`, { method: "POST" });
}

export function updateFeedDraftBodyApi(
  draftId: string,
  body: string
): Promise<{ draft: FeedDraftItem; state: WorkbenchStateResponse }> {
  return reqJson(`/api/feed/${encodeURIComponent(draftId)}/body`, {
    method: "POST",
    body: JSON.stringify({ body })
  });
}

export function approveFeedDraftApi(
  draftId: string
): Promise<{ draft: FeedDraftItem; sentEmail: MockSentEmail; state: WorkbenchStateResponse }> {
  return reqJson(`/api/feed/${encodeURIComponent(draftId)}/approve`, {
    method: "POST"
  });
}

export function resolveFeedRecheckApi(
  draftId: string,
  claimKey: string,
  mode: "apply_claim_update" | "use_suggested_line" | "save_resolved_line",
  customLineText?: string
): Promise<{ draft: FeedDraftItem; state: WorkbenchStateResponse }> {
  return reqJson(`/api/feed/${encodeURIComponent(draftId)}/resolve-recheck`, {
    method: "POST",
    body: JSON.stringify({ claimKey, mode, customLineText })
  });
}

export function previewForgetApi(
  selector: {
    sourceIds?: string[];
    fromTime?: string;
    toTime?: string;
  },
  signal?: AbortSignal
): Promise<{ preview: ForgetPreviewResult }> {
  return reqJson("/api/forget/preview", {
    method: "POST",
    body: JSON.stringify(selector),
    signal
  });
}

export function executeForgetApi(
  selector: { sourceIds?: string[]; fromTime?: string; toTime?: string },
  planHash: string
): Promise<{ audit: ForgetAuditRecord; summary: ProjectSummary; state: WorkbenchStateResponse }> {
  return reqJson("/api/forget/execute", {
    method: "POST",
    body: JSON.stringify({ ...selector, planHash })
  });
}

export function rebuildSummaryApi(): Promise<{
  summary: ProjectSummary;
  state: WorkbenchStateResponse;
}> {
  return reqJson("/api/project/summary/rebuild", { method: "POST" });
}

export function chatSearchApi(q: string, asOf?: string | null): Promise<SearchMemoryResponse> {
  const params = new URLSearchParams({ q });
  if (asOf) params.set("asOf", asOf);
  return reqJson(`/api/chat/search?${params.toString()}`);
}

/**
 * Calls the real local Model Context Protocol (MCP) JSON-RPC 2.0 endpoint (`POST /mcp`).
 */
export async function mcpSearchMemoryApi(
  query: string,
  asOf?: string | null
): Promise<{
  rpcRequest: Record<string, unknown>;
  rpcResponse: Record<string, unknown>;
  payload: SearchMemoryResponse;
}> {
  const rpcRequest = {
    jsonrpc: "2.0",
    id: Date.now(),
    method: "tools/call",
    params: {
      name: "search_memory",
      arguments: asOf ? { query, asOf } : { query }
    }
  };
  const rpcResponse = await reqJson<Record<string, any>>("/mcp", {
    method: "POST",
    body: JSON.stringify(rpcRequest)
  });
  if (!rpcResponse.result?.structuredContent) {
    throw new Error(rpcResponse.error?.message ?? "Memory search did not return any data.");
  }
  const payload = rpcResponse.result.structuredContent as SearchMemoryResponse;
  return { rpcRequest, rpcResponse, payload };
}

export function resetDemoApi(): Promise<{ message: string; state: WorkbenchStateResponse }> {
  return reqJson("/api/reset", { method: "POST" });
}
