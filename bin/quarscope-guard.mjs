#!/usr/bin/env node
// SPDX-License-Identifier: MIT
import { buildReport, parseArgs, HELP, VERSION } from "../src/core.mjs";
import { startMcpServer } from "../src/mcp-server.mjs";

async function main() {
  try {
    const args = parseArgs(process.argv.slice(2));
    if (args.version) {
      process.stdout.write(VERSION + "\n");
      return;
    }
    if (args.help) {
      process.stdout.write(HELP);
      return;
    }
    if (args.command === "mcp") {
      await startMcpServer();
      return;
    }
    if (args.command !== "report") throw new Error(`unknown command: ${args.command}`);
    const report = await buildReport(args);
    process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  } catch (error) {
    process.stdout.write(JSON.stringify({ ok: false, error: String(error?.message || error) }) + "\n");
    process.exitCode = 2;
  }
}

await main();
