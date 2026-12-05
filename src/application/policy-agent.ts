import type { PolicyCitation } from "../../contracts/policy-analysis-v1.d.ts";

export interface PolicyAgentConfig {
  endpoint: URL;
  token: string;
  timeoutMs: number;
}

export function policyAgentFromEnv(env: NodeJS.ProcessEnv): PolicyAgentConfig | undefined {
  const { ORTH_POLICY_AGENT_URL: url, ORTH_POLICY_AGENT_TOKEN: token, ORTH_POLICY_AGENT_TIMEOUT_MS: timeout } = env;
  if (url === undefined && token === undefined && timeout === undefined) return;
  const endpoint = URL.parse(url ?? "");
  const local = endpoint?.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(endpoint.hostname);
  if (!endpoint || (!local && endpoint.protocol !== "https:") ||
      endpoint.username || endpoint.password || endpoint.hash || endpoint.search || !token || !/^[\x21-\x7e]+$/.test(token)) {
    throw new Error("Set ORTH_POLICY_AGENT_URL to HTTPS or loopback HTTP and provide ORTH_POLICY_AGENT_TOKEN");
  }
  const timeoutMs = timeout === undefined ? 8000 : Number(timeout);
  if (!Number.isInteger(timeoutMs) || timeoutMs < 50 || timeoutMs > 30000) {
    throw new Error("ORTH_POLICY_AGENT_TIMEOUT_MS must be an integer from 50 to 30000");
  }
  return { endpoint, token, timeoutMs };
}

type AgentFailure = { status: "agent_timeout" | "agent_unavailable" | "agent_error" };

async function readAgentJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) return null;
  const content = new TextDecoder();
  let size = 0;
  let body = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return JSON.parse(body + content.decode());
      size += value.byteLength;
      if (size > 8192) return null;
      body += content.decode(value, { stream: true });
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export async function requestAgent(config: PolicyAgentConfig, payload: object):
  Promise<{ status: "received"; body: unknown } | AgentFailure> {
  const signal = AbortSignal.timeout(config.timeoutMs);
  let response: Response;
  try {
    response = await fetch(config.endpoint, {
      method: "POST", redirect: "error", signal,
      headers: { Authorization: "Bearer " + config.token, "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ contract_version: 1, ...payload })
    });
  } catch {
    return { status: signal.aborted ? "agent_timeout" : "agent_unavailable" };
  }
  if (!response.ok) {
    void response.body?.cancel().catch(() => {});
    return { status: [408, 504].includes(response.status) ? "agent_timeout"
      : [429, 503].includes(response.status) ? "agent_unavailable" : "agent_error" };
  }
  try {
    return { status: "received", body: await readAgentJson(response) };
  } catch {
    return { status: signal.aborted ? "agent_timeout" : "agent_error" };
  }
}

export async function selectPolicyEvidence(config: PolicyAgentConfig, question: string, history: string[],
    citations: PolicyCitation[]): Promise<{ status: "selected"; citations: PolicyCitation[] } | AgentFailure> {
  const selection = await requestAgent(config, {
    question, previous_questions: history,
    evidence: citations.map(({ region, round, title, version_label, section, excerpt, aspect, date }, index) => ({
      id: index + 1, region, round, title, version_label, section, excerpt, aspect, date
    }))
  });
  if (selection.status !== "received") return selection;
  const { body } = selection;
  const ids: unknown = body && typeof body === "object" && "selected_evidence" in body ? body.selected_evidence : null;
  if (!Array.isArray(ids) || ids.length > citations.length || new Set(ids).size !== ids.length ||
      !ids.every(id => Number.isInteger(id) && id >= 1 && id <= citations.length)) return { status: "agent_error" };
  return { status: "selected", citations: ids.map(id => citations[id - 1]) };
}
