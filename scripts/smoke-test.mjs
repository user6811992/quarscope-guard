#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// End-to-end smoke test for a QuarScope Guard checkout or npm install.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "quarscope-guard.mjs");
const results = [];

function check(name, condition, detail = "") {
  const ok = Boolean(condition);
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail && !ok ? ` — ${detail}` : ""}`);
}

function runCli(args) {
  return spawnSync(process.execPath, [BIN, ...args], {
    encoding: "utf8",
    timeout: 20000,
    windowsHide: true,
  });
}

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

async function main() {
  const fixture = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-smoke-"));
  try {
    fs.mkdirSync(path.join(fixture, "log"), { recursive: true });
    fs.writeFileSync(path.join(fixture, "harness.db"), Buffer.alloc(64, 1));
    fs.writeFileSync(path.join(fixture, "harness.db-wal"), Buffer.alloc(256, 2));
    fs.writeFileSync(path.join(fixture, "log", "opencode.log"), Buffer.alloc(512, 3));

    const version = runCli(["--version"]);
    check(
      "CLI --version",
      version.status === 0 && /^\d+\.\d+\.\d+$/.test(version.stdout.trim()),
      version.stdout.trim() || version.stderr,
    );

    const reportRun = runCli([
      "report",
      "--root",
      fixture,
      "--no-defaults",
      "--sample-ms",
      "0",
      "--wal-warn-mb",
      "0.0001",
      "--log-warn-mb",
      "0.0001",
      "--root-warn-mb",
      "0.0001",
    ]);
    let report = null;
    try {
      report = JSON.parse(reportRun.stdout);
    } catch {
      // reported below
    }
    check("CLI report prints valid JSON", reportRun.status === 0 && report && report.ok === true);
    check("CLI scan labels the explicit root as custom", report?.roots?.[0]?.harness === "custom");
    check(
      "CLI finds SQLite WAL sidecar",
      report?.roots?.[0]?.databases?.[0]?.wal_bytes === 256,
      JSON.stringify(report?.roots?.[0]?.databases),
    );
    const codes = new Set((report?.findings || []).map((finding) => finding.code));
    check(
      "CLI emits expected threshold findings",
      ["sqlite-wal-large", "log-large", "state-root-large"].every((code) => codes.has(code)),
      [...codes].join(", "),
    );
    check("CLI status is warn for fixture thresholds", report?.status === "warn", report?.status);

    const mcp = await runMcp([
      {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: { protocolVersion: "2025-06-18", capabilities: {}, clientInfo: { name: "smoke" } },
      },
      { jsonrpc: "2.0", method: "notifications/initialized" },
      { jsonrpc: "2.0", id: 2, method: "tools/list" },
      {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "quarscope_guard",
          arguments: { roots: [fixture], include_defaults: false, sample_ms: 0 },
        },
      },
    ]);
    check("MCP server exits cleanly", mcp.code === 0, mcp.stderr);
    const init = mcp.messages.find((message) => message.id === 1);
    check("MCP initialize returns server info", init?.result?.serverInfo?.name === "quarscope-guard");
    const listed = mcp.messages.find((message) => message.id === 2);
    check(
      "MCP tools/list exposes quarscope_guard",
      listed?.result?.tools?.[0]?.name === "quarscope_guard",
    );
    const call = mcp.messages.find((message) => message.id === 3);
    let mcpReport = null;
    try {
      mcpReport = JSON.parse(call?.result?.content?.[0]?.text || "null");
    } catch {
      // reported below
    }
    check(
      "MCP tools/call returns report JSON",
      call?.result?.isError === false && mcpReport?.ok === true && mcpReport?.roots?.[0]?.path === path.resolve(fixture),
    );

    const adapterUrl = pathToFileURL(
      path.join(ROOT, "adapters", "opencode", "quarscope-guard", "register.js"),
    ).href;
    const adapter = await import(adapterUrl);
    const tools = new Map();
    const skills = new Map();
    const hooks = new Map();
    await adapter.register({
      tool: {
        transform: async (callback) => callback({ add: (tool) => tools.set(tool.name, tool) }),
        hook: async (name, callback) => hooks.set(name, callback),
      },
      skill: {
        transform: async (callback) => callback({ add: (skill) => skills.set(skill.id, skill) }),
      },
    });
    check("OpenCode adapter registers quarscope_guard", tools.has("quarscope_guard"));
    check("OpenCode adapter registers quarscope-guard skill", skills.has("quarscope-guard"));
    let blocked = false;
    try {
      hooks.get("execute.before")?.({
        tool: "bash",
        input: { command: "while true; do date >> log.txt; done" },
      });
    } catch {
      blocked = true;
    }
    check("OpenCode hook blocks unbounded log loop", blocked);
    check(
      "Hermes adapter files exist",
      fs.existsSync(path.join(ROOT, "adapters", "hermes", "quarscope-guard", "tools.py")),
    );
  } finally {
    fs.rmSync(fixture, { recursive: true, force: true });
  }

  const passed = results.filter((result) => result.ok).length;
  const failedCount = results.length - passed;
  console.log(`\n${passed}/${results.length} checks passed${failedCount ? ` (${failedCount} failed)` : ""}`);
  if (failedCount) process.exitCode = 1;
}

await main();
