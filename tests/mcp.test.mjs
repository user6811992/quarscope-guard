import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  createMcpHandler,
  SUPPORTED_PROTOCOL_VERSIONS,
  TOOL_NAME,
} from "../src/mcp-server.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "quarscope-guard.mjs");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

function runMcp(lines) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, "mcp"], {
      stdio: ["pipe", "pipe", "pipe"],
      windowsHide: true,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("close", (code) => {
      const messages = stdout
        .split(/\r?\n/)
        .filter((line) => line.trim())
        .map((line) => JSON.parse(line));
      resolve({ code, stderr, messages });
    });
    for (const line of lines) child.stdin.write(JSON.stringify(line) + "\n");
    child.stdin.end();
  });
}

test("MCP tools/call rejects arguments that violate the advertised schema", async () => {
  let calls = 0;
  const handle = createMcpHandler({
    runReport: async (options) => {
      calls += 1;
      return { ok: true, options };
    },
  });
  const invalid = [
    { sample_ms: -5 },
    { sample_ms: 999999 },
    { sample_ms: 1.5 },
    { sample_ms: "100" },
    { root: 123 },
    { roots: [123] },
    { roots: "not-a-list" },
    { include_defaults: "yes" },
    { foo: 1 },
  ];
  for (const [index, args] of invalid.entries()) {
    const response = await handle({
      jsonrpc: "2.0",
      id: index + 1,
      method: "tools/call",
      params: { name: TOOL_NAME, arguments: args },
    });
    assert.equal(response.error?.code, -32602, JSON.stringify(args));
  }
  for (const args of [null, "not-an-object", 42, [1]]) {
    const response = await handle({
      jsonrpc: "2.0",
      id: 100,
      method: "tools/call",
      params: { name: TOOL_NAME, arguments: args },
    });
    assert.equal(response.error?.code, -32602, JSON.stringify(args));
  }
  assert.equal(calls, 0, "invalid arguments must not run the report");

  const ok = await handle({
    jsonrpc: "2.0",
    id: 200,
    method: "tools/call",
    params: {
      name: TOOL_NAME,
      arguments: { roots: ["/tmp/example"], include_defaults: false, sample_ms: 250 },
    },
  });
  assert.equal(ok.result.isError, false);
  assert.deepEqual(JSON.parse(ok.result.content[0].text).options, {
    roots: ["/tmp/example"],
    includeDefaults: false,
    sampleMs: 250,
  });

  const omitted = await handle({
    jsonrpc: "2.0",
    id: 201,
    method: "tools/call",
    params: { name: TOOL_NAME },
  });
  assert.equal(omitted.result.isError, false);
  assert.equal(calls, 2);
});

test("MCP suppresses responses to JSON-RPC notifications for known methods", async () => {
  let calls = 0;
  const handle = createMcpHandler({
    runReport: async (options) => {
      calls += 1;
      return { ok: true, options };
    },
  });
  const notifications = [
    { jsonrpc: "2.0", method: "initialize", params: { protocolVersion: "2025-06-18" } },
    { jsonrpc: "2.0", method: "ping" },
    { jsonrpc: "2.0", method: "tools/list" },
    { jsonrpc: "2.0", method: "resources/list" },
    { jsonrpc: "2.0", method: "prompts/list" },
    {
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: TOOL_NAME, arguments: { sample_ms: 0, include_defaults: false } },
    },
    { jsonrpc: "2.0", method: "tools/call", params: { name: "unknown", arguments: {} } },
    { jsonrpc: "2.0", method: "notifications/initialized" },
    { jsonrpc: "2.0", method: "unknown/method" },
  ];
  for (const message of notifications) {
    assert.equal(await handle(message), null, JSON.stringify(message));
  }
  assert.equal(calls, 1, "a tools/call notification still runs the report without answering");
});

test("MCP server drops notification responses from single lines and batches", async () => {
  const { code, stderr, messages } = await runMcp([
    { jsonrpc: "2.0", method: "ping" },
    { jsonrpc: "2.0", method: "tools/list" },
    {
      jsonrpc: "2.0",
      method: "tools/call",
      params: { name: TOOL_NAME, arguments: { sample_ms: 0, include_defaults: false } },
    },
    { jsonrpc: "2.0", method: "tools/call", params: { name: "unknown", arguments: {} } },
    { jsonrpc: "2.0", id: 1, method: "ping" },
    [
      { jsonrpc: "2.0", method: "ping" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      { jsonrpc: "2.0", method: "tools/list" },
    ],
    [{ jsonrpc: "2.0", method: "ping" }],
  ]);
  assert.equal(code, 0, stderr);
  assert.equal(messages.length, 2, JSON.stringify(messages));
  assert.equal(messages[0].id, 1);
  assert.ok(Array.isArray(messages[1]));
  assert.equal(messages[1].length, 1);
  assert.equal(messages[1][0].id, 2);
  assert.equal(messages[1][0].result.tools[0].name, TOOL_NAME);
});

test("MCP initialize negotiates a supported protocol version", async () => {
  const handle = createMcpHandler({ runReport: async () => ({ ok: true }) });
  const known = await handle({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2025-03-26" },
  });
  assert.equal(known.result.protocolVersion, "2025-03-26");
  const unknown = await handle({
    jsonrpc: "2.0",
    id: 2,
    method: "initialize",
    params: { protocolVersion: "banana" },
  });
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(unknown.result.protocolVersion));
  const missing = await handle({ jsonrpc: "2.0", id: 3, method: "initialize" });
  assert.ok(SUPPORTED_PROTOCOL_VERSIONS.includes(missing.result.protocolVersion));
});

test("MCP server answers an empty JSON-RPC batch with an invalid-request error", async () => {
  const { code, stderr, messages } = await runMcp([[]]);
  assert.equal(code, 0, stderr);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].error.code, -32600);
});

test("MCP server handles initialize, tools/list and tools/call", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-mcp-"));
  try {
    const { code, stderr, messages } = await runMcp([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "test" } },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: TOOL_NAME,
          arguments: { roots: [root], include_defaults: false, sample_ms: 0 },
        },
      },
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "nope", arguments: {} } },
      { jsonrpc: "2.0", id: 5, method: "unknown/method" },
    ]);
    assert.equal(code, 0, stderr);
    assert.equal(messages.length, 5);

    const init = messages.find((message) => message.id === 1);
    assert.equal(init.result.protocolVersion, "2025-06-18");
    assert.equal(init.result.serverInfo.name, "quarscope-guard");
    assert.equal(init.result.serverInfo.version, PKG.version);

    const list = messages.find((message) => message.id === 2);
    assert.equal(list.result.tools.length, 1);
    assert.equal(list.result.tools[0].name, TOOL_NAME);
    assert.equal(list.result.tools[0].inputSchema.properties.sample_ms.default, 2000);

    const call = messages.find((message) => message.id === 3);
    assert.equal(call.result.isError, false);
    const report = JSON.parse(call.result.content[0].text);
    assert.equal(report.ok, true);
    assert.equal(report.roots[0].path, path.resolve(root));

    const unknownTool = messages.find((message) => message.id === 4);
    assert.equal(unknownTool.error.code, -32602);
    const unknownMethod = messages.find((message) => message.id === 5);
    assert.equal(unknownMethod.error.code, -32601);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
