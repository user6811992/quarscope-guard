import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import {
  VERSION,
  parseDiskstats,
  parseMacIostat,
  parseSmartctl,
  processWritersFromDelta,
  defaultRootDefs,
  scanRoot,
  buildReport,
  effectiveSampleMs,
  parseArgs,
  windowsRawRate,
  systemSample,
} from "../src/core.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const BIN = path.join(ROOT, "bin", "quarscope-guard.mjs");
const PKG = JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8"));

test("parseDiskstats sums whole disks and ignores partitions and loops", () => {
  const text = [
    "   8       0 sda 10 0 50 1 20 0 4096 2 0 3 4",
    "   8       1 sda1 10 0 50 1 20 0 4096 2 0 3 4",
    " 259       0 nvme0n1 1 0 1 1 2 0 2048 2 0 3 4",
    " 259       1 nvme0n1p1 1 0 1 1 2 0 2048 2 0 3 4",
    "   7       0 loop0 1 0 1 1 2 0 99999 2 0 3 4",
  ].join("\n");
  assert.equal(parseDiskstats(text), (4096 + 2048) * 512);
});

test("parseMacIostat returns combined throughput from the last data line", () => {
  const text = "              disk0\ndisk0  KB/t tps  MB/s\n16.00 100 1.56\n";
  const parsed = parseMacIostat(text);
  assert.equal(parsed.method, "iostat-macos");
  assert.equal(parsed.bytes_per_sec, 16 * 1024 * 100);
  assert.match(parsed.note, /read\+write/);
  assert.equal(parseMacIostat("no numbers here"), null);
});

test("windowsRawRate computes bytes per second from raw counter deltas", () => {
  assert.equal(windowsRawRate(1000, 5000, 2), 2000);
  assert.equal(windowsRawRate(5000, 5000, 2), 0);
  assert.equal(windowsRawRate(5000, 4000, 2), null);
  assert.equal(windowsRawRate(1000, 5000, 0), null);
  assert.equal(windowsRawRate(Number.NaN, 5000, 1), null);
});

test(
  "Windows systemSample waits for the requested sample window",
  { skip: process.platform !== "win32" },
  async () => {
    const started = Date.now();
    const sample = await systemSample(1000);
    const elapsed = Date.now() - started;
    assert.equal(sample.disk.method, "win-cim");
    if (sample.disk.bytes_per_sec !== null && !sample.disk.note) {
      assert.ok(elapsed >= 1000, `expected >= 1000ms sample window, got ${elapsed}ms`);
    } else {
      assert.ok(sample.disk.note, "an unsampled fallback must explain itself in note");
    }
  },
);

test("parseSmartctl extracts key endurance attributes", () => {
  const text = [
    "Data Units Written:                 1,234,567 [632 GB]",
    "Percentage Used:                    2%",
    "Available Spare:                    100%",
    "Some unrelated line: ignored",
  ].join("\n");
  const attrs = parseSmartctl(text);
  assert.equal(attrs["Data Units Written"], "1,234,567 [632 GB]");
  assert.equal(attrs["Percentage Used"], "2%");
  assert.equal(attrs["Available Spare"], "100%");
  assert.equal(attrs["Some unrelated line"], undefined);
});

test("processWritersFromDelta computes per-process write rate", () => {
  const before = new Map([
    ["10", { pid: 10, name: "opencode-cli", cmd: "opencode", write_bytes: 1000 }],
    ["20", { pid: 20, name: "idle", cmd: "idle", write_bytes: 500 }],
  ]);
  const after = new Map([
    ["10", { pid: 10, name: "opencode-cli", cmd: "opencode", write_bytes: 5000 }],
    ["20", { pid: 20, name: "idle", cmd: "idle", write_bytes: 500 }],
  ]);
  const writers = processWritersFromDelta(before, after, 2);
  assert.equal(writers.length, 1);
  assert.equal(writers[0].pid, 10);
  assert.equal(writers[0].bytes_per_sec, 2000);
  assert.equal(writers[0].lifetime_write_bytes, 5000);
});

test("default roots include the major harnesses with labels", () => {
  const labels = new Set(defaultRootDefs().map((def) => def.harness));
  for (const name of [
    "opencode",
    "hermes",
    "quarscope",
    "codex",
    "claude-code",
    "cursor",
    "gemini",
    "aider",
  ]) {
    assert.ok(labels.has(name), `missing harness root: ${name}`);
  }
});

test("scanRoot flags large WAL, logs, and state root with harness label", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-"));
  try {
    fs.mkdirSync(path.join(root, "log"), { recursive: true });
    fs.writeFileSync(path.join(root, "harness.db"), Buffer.alloc(64, 1));
    fs.writeFileSync(path.join(root, "harness.db-wal"), Buffer.alloc(256, 2));
    fs.writeFileSync(path.join(root, "log", "opencode.log"), Buffer.alloc(512, 3));
    const scan = scanRoot(
      { path: root, harness: "quarscope" },
      {
        walWarnBytes: 128,
        logWarnBytes: 256,
        rootWarnBytes: 512,
        maxEntries: 100,
        maxDepth: 4,
      },
    );
    assert.equal(scan.exists, true);
    assert.equal(scan.harness, "quarscope");
    assert.equal(scan.databases[0].path, "harness.db");
    assert.equal(scan.databases[0].wal_bytes, 256);
    const codes = scan.findings.map((item) => item.code).sort();
    assert.deepEqual(codes, ["log-large", "sqlite-wal-large", "state-root-large"]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("buildReport returns ok for a small quiet root", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-"));
  try {
    fs.writeFileSync(path.join(root, "small.log"), "hello", "utf8");
    const report = await buildReport({
      roots: [root],
      includeDefaults: false,
      sampleMs: 0,
    });
    assert.equal(report.ok, true);
    assert.equal(report.status, "ok");
    assert.equal(report.version, VERSION);
    assert.equal(report.roots.length, 1);
    assert.equal(report.roots[0].scanned_bytes, 5);
    assert.ok(Array.isArray(report.process_writers));
    assert.ok(typeof report.process_note === "string");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("effectiveSampleMs clamps live windows while keeping 0 as skipped", () => {
  assert.equal(effectiveSampleMs(0), 0);
  assert.equal(effectiveSampleMs(-5), 0);
  assert.equal(effectiveSampleMs(1), 100);
  assert.equal(effectiveSampleMs(99.4), 100);
  assert.equal(effectiveSampleMs(200), 200);
  assert.equal(effectiveSampleMs(12000), 10000);
});

test("buildReport reports the effective sample window and the clamped request", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-sample-"));
  try {
    const low = await buildReport({ roots: [root], includeDefaults: false, sampleMs: 1 });
    assert.equal(low.sample_ms, 100);
    assert.equal(low.requested_sample_ms, 1);
    const skipped = await buildReport({ roots: [root], includeDefaults: false, sampleMs: 0 });
    assert.equal(skipped.sample_ms, 0);
    assert.equal(skipped.requested_sample_ms, undefined);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("parseArgs parses report and mcp options", () => {
  const args = parseArgs([
    "report",
    "--root",
    "a",
    "--root",
    "b",
    "--sample-ms",
    "0",
    "--wal-warn-mb",
    "8",
    "--smart-device",
    "/dev/nvme0",
    "--no-defaults",
  ]);
  assert.equal(args.command, "report");
  assert.deepEqual(args.roots, ["a", "b"]);
  assert.equal(args.sampleMs, 0);
  assert.equal(args.walWarnBytes, 8 * 1048576);
  assert.equal(args.smartDevice, "/dev/nvme0");
  assert.equal(args.includeDefaults, false);
  assert.equal(parseArgs(["mcp"]).command, "mcp");
  assert.equal(parseArgs(["--version"]).version, true);
});

test("version surfaces match package.json", () => {
  assert.equal(VERSION, PKG.version);

  const version = spawnSync(process.execPath, [BIN, "--version"], {
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), PKG.version);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-version-"));
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "report", "--root", root, "--no-defaults", "--sample-ms", "0"],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).version, PKG.version);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test("CLI prints version and JSON report", () => {
  const version = spawnSync(process.execPath, [BIN, "--version"], {
    encoding: "utf8",
    timeout: 15000,
  });
  assert.equal(version.status, 0, version.stderr);
  assert.equal(version.stdout.trim(), VERSION);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), "quarscope-guard-cli-"));
  try {
    const result = spawnSync(
      process.execPath,
      [BIN, "report", "--root", root, "--no-defaults", "--sample-ms", "0"],
      { encoding: "utf8", timeout: 15000 },
    );
    assert.equal(result.status, 0, result.stderr);
    const payload = JSON.parse(result.stdout);
    assert.equal(payload.ok, true);
    assert.equal(payload.roots[0].path, path.resolve(root));
    assert.equal(payload.roots[0].harness, "custom");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
