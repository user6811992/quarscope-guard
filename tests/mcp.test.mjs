import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";
import { TOOL_NAME } from "../src/mcp-server.mjs";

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
