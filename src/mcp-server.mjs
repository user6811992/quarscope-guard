// SPDX-License-Identifier: MIT
// QuarScope Guard MCP stdio server. Newline-delimited JSON-RPC 2.0.
import readline from "node:readline";
import { buildReport, VERSION } from "./core.mjs";

export const TOOL_NAME = "quarscope_guard";

export const TOOL_DESCRIPTION =
  "Audit disk-write pressure from AI agent harnesses (runaway logs, SQLite WAL " +
  "churn, idle loops, caches). Read-only: returns JSON with system write rate, " +
  "state directory sizes (OpenCode, Hermes, QuarScope, Codex, Claude Code, Cursor, " +
  "Gemini/Antigravity, Aider), SQLite WAL sizes, logs, largest files, findings, " +
  "and Linux per-process write attribution. Use after long/background jobs or " +
  "when the user mentions SSD wear, disk writes, or write amplification. It does " +
  "not delete files or stop processes.";

export const TOOL_SCHEMA = {
  type: "object",
  properties: {
    root: {
      type: "string",
      description: "Optional absolute state directory to include in the scan.",
    },
    roots: {
      type: "array",
      items: { type: "string" },
      description: "Optional list of additional state directories to include.",
    },
    include_defaults: {
      type: "boolean",
      default: true,
      description: "Scan built-in harness state paths in addition to explicit roots.",
    },
    sample_ms: {
      type: "integer",
      minimum: 0,
      maximum: 10000,
      default: 2000,
      description: "Disk write-rate sample window in milliseconds; 0 skips the live sample.",
    },
    smart_device: {
      type: "string",
      description: "Optional smartctl device path for SMART/TBW attributes.",
    },
  },
  additionalProperties: false,
};

function rpcResult(id, result) {
  return { jsonrpc: "2.0", id, result };
}

function rpcError(id, code, message) {
  return { jsonrpc: "2.0", id, error: { code, message } };
}

function toolInputToOptions(args = {}) {
  const roots = [];
  if (typeof args.root === "string" && args.root.trim()) roots.push(args.root.trim());
  if (Array.isArray(args.roots)) {
    for (const root of args.roots) {
      if (typeof root === "string" && root.trim()) roots.push(root.trim());
    }
  }
  const sampleMs = Number(args.sample_ms ?? 2000);
  return {
    roots,
    includeDefaults: args.include_defaults !== false,
    sampleMs: Number.isFinite(sampleMs) ? sampleMs : 2000,
    smartDevice: typeof args.smart_device === "string" ? args.smart_device : undefined,
  };
}

export function createMcpHandler({ runReport = buildReport } = {}) {
  return async function handle(message) {
    if (!message || message.jsonrpc !== "2.0") {
      return rpcError(null, -32600, "invalid JSON-RPC 2.0 request");
    }
    const { id, method, params } = message;
    if (typeof method !== "string") return rpcError(id ?? null, -32600, "missing method");
    const isNotification = id === undefined || id === null;
    try {
      if (method === "notifications/initialized" || method.startsWith("notifications/")) {
        return null;
      }
      if (method === "initialize") {
        const requested = typeof params?.protocolVersion === "string" ? params.protocolVersion : null;
        return rpcResult(id, {
          protocolVersion: requested || "2024-11-05",
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: "quarscope-guard", version: VERSION },
        });
      }
      if (method === "ping") return rpcResult(id, {});
      if (method === "tools/list") {
        return rpcResult(id, {
          tools: [{ name: TOOL_NAME, description: TOOL_DESCRIPTION, inputSchema: TOOL_SCHEMA }],
        });
      }
      if (method === "resources/list") return rpcResult(id, { resources: [] });
      if (method === "prompts/list") return rpcResult(id, { prompts: [] });
      if (method === "tools/call") {
        const name = params?.name;
        if (name !== TOOL_NAME) return rpcError(id, -32602, `unknown tool: ${String(name)}`);
        try {
          const report = await runReport(toolInputToOptions(params?.arguments || {}));
          return rpcResult(id, {
            content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
            isError: false,
          });
        } catch (error) {
          return rpcResult(id, {
            content: [{ type: "text", text: `quarscope_guard failed: ${String(error?.message || error)}` }],
            isError: true,
          });
        }
      }
      if (isNotification) return null;
      return rpcError(id, -32601, `method not found: ${method}`);
    } catch (error) {
      return isNotification ? null : rpcError(id, -32603, String(error?.message || error));
    }
  };
}

export async function startMcpServer({
  input = process.stdin,
  output = process.stdout,
  runReport = buildReport,
} = {}) {
  const handle = createMcpHandler({ runReport });
  const send = (message) => {
    if (message) output.write(JSON.stringify(message) + "\n");
  };
  const rl = readline.createInterface({ input, crlfDelay: Infinity });
  for await (const line of rl) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      send(rpcError(null, -32700, "parse error"));
      continue;
    }
    if (Array.isArray(message)) {
      const responses = [];
      for (const item of message) {
        const response = await handle(item);
        if (response) responses.push(response);
      }
      if (responses.length) output.write(JSON.stringify(responses) + "\n");
      continue;
    }
    send(await handle(message));
  }
}
