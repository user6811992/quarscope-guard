// SPDX-License-Identifier: MIT
// QuarScope Guard core: local-first write-amplification audit for AI agent harnesses.
// Zero runtime dependencies. Read-only: never deletes files, kills processes, or
// opens network connections.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { setTimeout as sleep } from "node:timers/promises";

// Single source of truth: package.json "version". Keeps CLI, report JSON, and
// MCP serverInfo in sync with the published package version.
export const VERSION = JSON.parse(
  fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"),
).version;

export const DEFAULTS = {
  sampleMs: 2000,
  warnBps: 384 * 1024,
  critBps: 2 * 1024 * 1024,
  walWarnBytes: 64 * 1024 * 1024,
  logWarnBytes: 50 * 1024 * 1024,
  rootWarnBytes: 2 * 1024 * 1024 * 1024,
  maxEntries: 4000,
  maxDepth: 4,
  processTop: 8,
};

export function effectiveSampleMs(sampleMs = DEFAULTS.sampleMs) {
  const requested = Number(sampleMs);
  if (!Number.isFinite(requested) || requested <= 0) return 0;
  return Math.min(Math.max(Math.round(requested), 100), 10000);
}

const SKIP_DIRS = new Set([".git", "node_modules", "__pycache__", ".venv"]);
const DISK_RE = /^(sd[a-z]+|hd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme\d+n\d+|mmcblk\d+|md\d+)$/;
const SMART_KEYS = /(Data Units Written|Percentage Used|Total_LBAs_Written|Wear_Leveling_Count|Available Spare|Media and Data Integrity Errors|Critical Warning|Power_On_Hours|Unsafe_Shutdowns)/i;

export function parseDiskstats(text) {
  let sectors = 0;
  for (const line of String(text || "").split(/\r?\n/)) {
    const fields = line.trim().split(/\s+/);
    if (fields.length < 14) continue;
    if (!DISK_RE.test(fields[2])) continue;
    const value = Number(fields[9]);
    if (Number.isFinite(value)) sectors += value;
  }
  return sectors * 512;
}

export function parseMacIostat(text) {
  let last = null;
  for (const line of String(text || "").split(/\r?\n/)) {
    const tokens = line.trim().split(/\s+/).filter(Boolean);
    if (tokens.length < 3) continue;
    const nums = tokens.map(Number);
    if (!nums.every(Number.isFinite)) continue;
    const kbPerTransfer = nums[nums.length - 3];
    const tps = nums[nums.length - 2];
    last = { kbPerTransfer, tps };
  }
  if (!last) return null;
  return {
    bytes_per_sec: Math.round(last.kbPerTransfer * 1024 * last.tps),
    method: "iostat-macos",
    note: "combined disk throughput (read+write) from BSD iostat; not write-only",
  };
}

export function parseSmartctl(text) {
  const attributes = {};
  for (const line of String(text || "").split(/\r?\n/)) {
    const match = SMART_KEYS.exec(line);
    if (!match) continue;
    const value = line.slice(match.index + match[0].length).replace(/^[\s:=-]+/, "").trim();
    if (value) attributes[match[1]] = value;
  }
  return attributes;
}

export function defaultRootDefs() {
  const home = os.homedir();
  const appData = process.env.APPDATA || path.join(home, "AppData", "Roaming");
  const localAppData = process.env.LOCALAPPDATA || path.join(home, "AppData", "Local");
  const desktopAppDirs = (name) => {
    if (process.platform === "win32") return [path.join(appData, name)];
    if (process.platform === "darwin") return [path.join(home, "Library", "Application Support", name)];
    return [path.join(home, ".config", name)];
  };
  const quarscopePaths = process.platform === "win32"
    ? [
        path.join(localAppData, "QuarScopeHarness", "data"),
        path.join(localAppData, "QuarScopeRE", "data"),
        path.join(home, ".quarscope"),
      ]
    : [
        path.join(home, ".local", "share", "quarscope-harness"),
        path.join(home, ".local", "share", "quarscope-re"),
        path.join(home, ".quarscope"),
      ];
  return [
    {
      harness: "opencode",
      paths: [path.join(home, ".local", "share", "opencode"), path.join(home, ".cache", "opencode")],
    },
    {
      harness: "hermes",
      paths: [path.join(home, ".hermes"), path.join(home, ".heretic")],
    },
    { harness: "quarscope", paths: quarscopePaths },
    { harness: "codex", paths: [path.join(home, ".codex")] },
    { harness: "claude-code", paths: [path.join(home, ".claude"), ...desktopAppDirs("Claude")] },
    { harness: "cursor", paths: [path.join(home, ".cursor"), ...desktopAppDirs("Cursor")] },
    { harness: "gemini", paths: [path.join(home, ".gemini")] },
    { harness: "aider", paths: [path.join(home, ".aider")] },
    { harness: "project-data", paths: [path.join(process.cwd(), "data")] },
  ];
}

export function defaultRoots() {
  const seen = new Set();
  const out = [];
  for (const def of defaultRootDefs()) {
    for (const candidate of def.paths) {
      const resolved = path.resolve(candidate);
      const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
      if (seen.has(key)) continue;
      seen.add(key);
      try {
        if (fs.statSync(resolved).isDirectory()) out.push(resolved);
      } catch {
        // Missing harness directories are normal.
      }
    }
  }
  return out;
}

function fileSize(file) {
  try {
    const stat = fs.statSync(file);
    return stat.isFile() ? stat.size : 0;
  } catch {
    return 0;
  }
}

function walk(dir, depth, acc, options) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    if (acc.entries >= options.maxEntries) {
      acc.truncated = true;
      return;
    }
    const full = path.join(dir, entry.name);
    let stat;
    try {
      stat = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) {
      if (depth >= options.maxDepth || SKIP_DIRS.has(entry.name)) continue;
      walk(full, depth + 1, acc, options);
    } else if (stat.isFile()) {
      acc.entries += 1;
      acc.files.push({
        path: full,
        rel: path.relative(acc.root, full).split(path.sep).join("/"),
        size: stat.size,
        mtimeMs: stat.mtimeMs,
      });
    }
  }
}

export function scanRoot(root, options = {}) {
  const opts = { ...DEFAULTS, ...options };
  const rootPath = typeof root === "string" ? root : root?.path;
  const harness = typeof root === "string" ? "custom" : root?.harness || "custom";
  const abs = path.resolve(String(rootPath || ""));
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch {
    return { path: abs, harness, exists: false, findings: [] };
  }
  if (!stat.isDirectory()) {
    return { path: abs, harness, exists: false, note: "not a directory", findings: [] };
  }

  const acc = { root: abs, files: [], entries: 0, truncated: false };
  walk(abs, 0, acc, opts);
  const now = Date.now();
  let scannedBytes = 0;
  let recentFiles = 0;
  let recentBytes = 0;
  const databases = [];
  const logs = [];

  for (const file of acc.files) {
    scannedBytes += file.size;
    const base = path.basename(file.path).toLowerCase();
    if (base.endsWith("-wal") || base.endsWith("-shm")) continue;
    if (/\.(db|sqlite|sqlite2|sqlite3)$/.test(base)) {
      databases.push({
        path: file.rel,
        bytes: file.size,
        wal_bytes: fileSize(file.path + "-wal"),
        shm_bytes: fileSize(file.path + "-shm"),
      });
    }
    if (base.endsWith(".log")) {
      logs.push({
        path: file.rel,
        bytes: file.size,
        age_seconds: Math.max(0, Math.round((now - file.mtimeMs) / 1000)),
      });
    }
    if (now - file.mtimeMs <= 120000) {
      recentFiles += 1;
      recentBytes += file.size;
    }
  }

  const findings = [];
  if (scannedBytes >= opts.rootWarnBytes) {
    findings.push({
      severity: "warn",
      code: "state-root-large",
      root: abs,
      harness,
      bytes: scannedBytes,
      message: `agent state directory is ${(scannedBytes / 1073741824).toFixed(2)} GiB`,
    });
  }
  for (const database of databases) {
    if (database.wal_bytes >= opts.walWarnBytes) {
      findings.push({
        severity: "warn",
        code: "sqlite-wal-large",
        root: abs,
        harness,
        path: database.path,
        bytes: database.wal_bytes,
        message: `${database.path} WAL is ${(database.wal_bytes / 1048576).toFixed(1)} MiB; check SQLite checkpoint/retention settings`,
      });
    }
  }
  const logBytes = logs.reduce((sum, item) => sum + item.bytes, 0);
  if (logBytes >= opts.logWarnBytes) {
    findings.push({
      severity: "warn",
      code: "log-large",
      root: abs,
      harness,
      bytes: logBytes,
      message: `log files total ${(logBytes / 1048576).toFixed(1)} MiB in ${abs}`,
    });
  }

  databases.sort((a, b) => b.bytes + b.wal_bytes - (a.bytes + a.wal_bytes));
  logs.sort((a, b) => b.bytes - a.bytes);
  const largest = [...acc.files]
    .sort((a, b) => b.size - a.size)
    .slice(0, 10)
    .map((file) => ({
      path: file.rel,
      bytes: file.size,
      age_seconds: Math.max(0, Math.round((now - file.mtimeMs) / 1000)),
    }));

  return {
    path: abs,
    harness,
    exists: true,
    scanned_bytes: scannedBytes,
    file_count: acc.files.length,
    truncated: acc.truncated,
    databases: databases.slice(0, 20),
    logs: { count: logs.length, total_bytes: logBytes, largest: logs.slice(0, 5) },
    largest_files: largest,
    recent_120s: { files: recentFiles, bytes: recentBytes },
    findings,
  };
}

export function collectRoots(options = {}) {
  const seen = new Set();
  const out = [];
  const add = (candidate, harness) => {
    const resolved = path.resolve(String(candidate));
    const key = process.platform === "win32" ? resolved.toLowerCase() : resolved;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ path: resolved, harness });
  };
  for (const entry of options.roots || []) {
    if (entry && typeof entry === "object") add(entry.path, entry.harness || "custom");
    else add(entry, "custom");
  }
  if (options.includeDefaults !== false) {
    for (const def of defaultRootDefs()) {
      for (const candidate of def.paths) {
        try {
          if (fs.statSync(path.resolve(candidate)).isDirectory()) add(candidate, def.harness);
        } catch {
          // Missing harness directory.
        }
      }
    }
  }
  return out;
}

function readProcIo() {
  const out = new Map();
  let pids;
  try {
    pids = fs.readdirSync("/proc");
  } catch {
    return out;
  }
  for (const pid of pids) {
    if (!/^\d+$/.test(pid)) continue;
    try {
      const io = fs.readFileSync(`/proc/${pid}/io`, "utf8");
      const match = /^write_bytes:\s*(\d+)/m.exec(io);
      if (!match) continue;
      let name = pid;
      let cmd = "";
      try {
        name = fs.readFileSync(`/proc/${pid}/comm`, "utf8").trim() || pid;
      } catch {
        // Process may have exited.
      }
      try {
        cmd = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim().slice(0, 160);
      } catch {
        // Optional detail.
      }
      out.set(pid, { pid: Number(pid), name, cmd, write_bytes: Number(match[1]) });
    } catch {
      // Not readable for this user or process exited.
    }
  }
  return out;
}

export function processWritersFromDelta(before, after, seconds, top = DEFAULTS.processTop) {
  const writers = [];
  for (const [pid, current] of after) {
    const previous = before.get(pid);
    if (!previous) continue;
    const delta = current.write_bytes - previous.write_bytes;
    if (!(delta > 0)) continue;
    writers.push({
      pid: current.pid,
      name: current.name,
      cmd: current.cmd,
      bytes_per_sec: Math.round(delta / Math.max(seconds, 0.001)),
      lifetime_write_bytes: current.write_bytes,
    });
  }
  writers.sort((a, b) => b.bytes_per_sec - a.bytes_per_sec);
  return writers.slice(0, top);
}

async function linuxSystemSample(sampleMs) {
  if (!(sampleMs > 0)) {
    return {
      disk: { bytes_per_sec: null, gib_per_day: null, method: "skipped" },
      processes: [],
      process_note: "sample_ms=0; per-process attribution skipped",
    };
  }
  try {
    const beforeDisk = parseDiskstats(fs.readFileSync("/proc/diskstats", "utf8"));
    const beforeProc = readProcIo();
    const started = Date.now();
    await sleep(effectiveSampleMs(sampleMs));
    const afterDisk = parseDiskstats(fs.readFileSync("/proc/diskstats", "utf8"));
    const afterProc = readProcIo();
    const seconds = Math.max(0.001, (Date.now() - started) / 1000);
    const bps = Math.round((afterDisk - beforeDisk) / seconds);
    return {
      disk: {
        bytes_per_sec: bps,
        gib_per_day: Math.round((bps * 86400 / 1073741824) * 100) / 100,
        method: "proc-diskstats",
      },
      processes: processWritersFromDelta(beforeProc, afterProc, seconds),
      process_note: "per-process write_bytes delta from /proc/<pid>/io (readable processes only)",
    };
  } catch (error) {
    return {
      disk: { bytes_per_sec: null, gib_per_day: null, method: "proc-diskstats", note: String(error.message || error) },
      processes: [],
      process_note: "per-process attribution unavailable",
    };
  }
}

export function windowsRawRate(before, after, seconds) {
  if (![before, after, seconds].every(Number.isFinite) || seconds <= 0) return null;
  const delta = after - before;
  if (delta < 0) return null;
  return Math.round(delta / seconds);
}

function windowsFormattedWriteRate() {
  const script =
    "$d=(Get-CimInstance -ClassName Win32_PerfFormattedData_PerfDisk_PhysicalDisk " +
    "-Filter \"Name='_Total'\" -ErrorAction SilentlyContinue).DiskWriteBytesPersec; " +
    "if ($null -eq $d) { '' } else { [string]([int64]$d) }";
  try {
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: 10000, windowsHide: true },
    );
    const value = Number(String(result.stdout || "").trim());
    if (result.status === 0 && Number.isFinite(value) && value >= 0) {
      return { bytes_per_sec: Math.round(value), method: "win-cim" };
    }
    const detail = String(result.stderr || "").trim().slice(-200);
    return { bytes_per_sec: null, method: "win-cim", note: detail || `exit ${result.status}` };
  } catch (error) {
    return { bytes_per_sec: null, method: "win-cim", note: String(error.message || error) };
  }
}

function windowsDiskWriteRate(sampleMs = DEFAULTS.sampleMs) {
  const windowMs = effectiveSampleMs(sampleMs);
  const script = [
    "$ErrorActionPreference='SilentlyContinue'",
    "$a=Get-CimInstance -ClassName Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter \"Name='_Total'\"",
    "if($null -eq $a){ exit 0 }",
    "$sw=[System.Diagnostics.Stopwatch]::StartNew()",
    `Start-Sleep -Milliseconds ${windowMs}`,
    "$b=Get-CimInstance -ClassName Win32_PerfRawData_PerfDisk_PhysicalDisk -Filter \"Name='_Total'\"",
    "$sw.Stop()",
    "if($null -eq $b){ exit 0 }",
    "$dt=[int64](([decimal]$b.Timestamp_Sys100NS - [decimal]$a.Timestamp_Sys100NS)/10000)",
    "[Console]::Out.WriteLine(('{0} {1} {2} {3}' -f [int64]$a.DiskWriteBytesPersec,[int64]$b.DiskWriteBytesPersec,$dt,[int64]$sw.ElapsedMilliseconds))",
  ].join("; ");
  try {
    const result = spawnSync(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { encoding: "utf8", timeout: windowMs + 15000, windowsHide: true },
    );
    const tokens = String(result.stdout || "").trim().split(/\s+/).map(Number);
    if (
      result.status === 0 &&
      tokens.length === 4 &&
      tokens.every(Number.isFinite) &&
      tokens[0] >= 0 &&
      tokens[1] >= 0
    ) {
      const [before, after, counterMs, elapsedMs] = tokens;
      const seconds = (counterMs > 0 ? counterMs : elapsedMs) / 1000;
      const bytesPerSec = windowsRawRate(before, after, seconds);
      if (bytesPerSec !== null) return { bytes_per_sec: bytesPerSec, method: "win-cim" };
      return { bytes_per_sec: null, method: "win-cim", note: "raw disk counter reset during sample" };
    }
  } catch {
    // Fall through to the instantaneous formatted counter below.
  }
  const fallback = windowsFormattedWriteRate();
  if (fallback.bytes_per_sec !== null) {
    return { ...fallback, note: "instantaneous CIM reading; raw counter sample unavailable" };
  }
  return fallback;
}

function macosIostatRate() {
  try {
    const result = spawnSync("iostat", ["-d", "-w", "1", "-c", "2", "disk0"], {
      encoding: "utf8",
      timeout: 8000,
    });
    const parsed = parseMacIostat(result.stdout || "");
    if (result.status === 0 && parsed) return parsed;
    const detail = String(result.stderr || "").trim().slice(-200);
    return {
      bytes_per_sec: null,
      method: "iostat-macos",
      note: detail || `exit ${result.status}`,
    };
  } catch (error) {
    return { bytes_per_sec: null, method: "iostat-macos", note: String(error.message || error) };
  }
}

export async function systemSample(sampleMs = DEFAULTS.sampleMs) {
  const windowMs = effectiveSampleMs(sampleMs);
  let sample;
  if (process.platform === "linux") sample = await linuxSystemSample(windowMs);
  else if (process.platform === "win32") {
    const disk = windowMs > 0 ? windowsDiskWriteRate(windowMs) : { bytes_per_sec: null, method: "skipped" };
    sample = {
      disk,
      processes: [],
      process_note: "per-process write attribution is not available on Windows; use Resource Monitor/ETW",
    };
  } else if (process.platform === "darwin") {
    const disk = windowMs > 0 ? macosIostatRate() : { bytes_per_sec: null, method: "skipped" };
    sample = {
      disk,
      processes: [],
      process_note: "per-process write attribution is not available on macOS in this build",
    };
  } else {
    sample = {
      disk: { bytes_per_sec: null, method: "unavailable", note: "no disk write counter on this platform" },
      processes: [],
      process_note: "per-process write attribution unavailable on this platform",
    };
  }
  if (typeof sample.disk.bytes_per_sec === "number") {
    sample.disk.gib_per_day = Math.round((sample.disk.bytes_per_sec * 86400 / 1073741824) * 100) / 100;
  } else {
    sample.disk.gib_per_day = null;
  }
  return sample;
}

export async function diskWriteRate(sampleMs = DEFAULTS.sampleMs) {
  return (await systemSample(sampleMs)).disk;
}

export function readSmart(smartDevice) {
  if (!smartDevice) return null;
  try {
    const result = spawnSync("smartctl", ["-A", String(smartDevice)], {
      encoding: "utf8",
      timeout: 10000,
      windowsHide: true,
    });
    const stdout = result.stdout || "";
    const attributes = parseSmartctl(stdout);
    return {
      device: String(smartDevice),
      available: Object.keys(attributes).length > 0,
      exit_code: result.status,
      attributes,
      note: result.error?.message || (result.status ? String(result.stderr || "").trim().slice(-200) : null),
    };
  } catch (error) {
    return { device: String(smartDevice), available: false, attributes: {}, note: String(error.message || error) };
  }
}

export async function buildReport(options = {}) {
  const opts = { ...DEFAULTS, ...options };
  if (!Array.isArray(opts.roots)) opts.roots = [];
  const requestedSampleMs = opts.sampleMs === undefined ? DEFAULTS.sampleMs : opts.sampleMs;
  const sampleMs = effectiveSampleMs(requestedSampleMs);
  const rootEntries = collectRoots(opts);
  const roots = rootEntries.map((root) => scanRoot(root, opts));
  const sample = await systemSample(sampleMs);
  const disk = sample.disk;
  const findings = roots.flatMap((root) => root.findings || []);

  if (typeof disk.bytes_per_sec === "number") {
    if (disk.bytes_per_sec >= opts.critBps) {
      findings.push({
        severity: "critical",
        code: "write-rate-critical",
        bytes_per_sec: disk.bytes_per_sec,
        message: `system disk writes are ${(disk.bytes_per_sec / 1048576).toFixed(2)} MiB/s (~${disk.gib_per_day} GiB/day)`,
      });
    } else if (disk.bytes_per_sec >= opts.warnBps) {
      findings.push({
        severity: "warn",
        code: "write-rate-high",
        bytes_per_sec: disk.bytes_per_sec,
        message: `system disk writes are ${(disk.bytes_per_sec / 1048576).toFixed(2)} MiB/s (~${disk.gib_per_day} GiB/day)`,
      });
    }
  }

  const status = findings.some((item) => item.severity === "critical")
    ? "critical"
    : findings.some((item) => item.severity === "warn")
      ? "warn"
      : "ok";

  const report = {
    ok: true,
    version: VERSION,
    timestamp: new Date().toISOString(),
    platform: process.platform,
    sample_ms: sampleMs,
    ...(requestedSampleMs !== sampleMs ? { requested_sample_ms: requestedSampleMs } : {}),
    disk_write: disk,
    process_writers: sample.processes || [],
    process_note: sample.process_note || null,
    thresholds: {
      warn_bytes_per_sec: opts.warnBps,
      critical_bytes_per_sec: opts.critBps,
      wal_warn_bytes: opts.walWarnBytes,
      log_warn_bytes: opts.logWarnBytes,
      root_warn_bytes: opts.rootWarnBytes,
    },
    roots,
    findings,
    status,
    notes: [
      "Host-side bytes written only; SSD NAND write amplification is usually higher.",
      "ok means thresholds were not exceeded, not that a drive is healthy.",
    ],
  };
  const smartDevice = opts.smartDevice || process.env.QUARSCOPE_GUARD_SMART_DEVICE;
  if (smartDevice) report.smart = readSmart(smartDevice);
  return report;
}

function numberArg(value, name) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) throw new Error(`${name} must be a non-negative number`);
  return number;
}

export function parseArgs(argv) {
  const out = { command: "report", help: false, version: false, roots: [] };
  let index = 0;
  if (argv[0] && !argv[0].startsWith("-")) {
    out.command = argv[0];
    index = 1;
  }
  for (; index < argv.length; index += 1) {
    const arg = argv[index];
    const next = () => {
      if (index + 1 >= argv.length) throw new Error(`missing value for ${arg}`);
      index += 1;
      return argv[index];
    };
    if (arg === "--root") out.roots.push(next());
    else if (arg === "--sample-ms") out.sampleMs = numberArg(next(), arg);
    else if (arg === "--warn-mbps") out.warnBps = numberArg(next(), arg) * 1048576;
    else if (arg === "--crit-mbps") out.critBps = numberArg(next(), arg) * 1048576;
    else if (arg === "--wal-warn-mb") out.walWarnBytes = numberArg(next(), arg) * 1048576;
    else if (arg === "--log-warn-mb") out.logWarnBytes = numberArg(next(), arg) * 1048576;
    else if (arg === "--root-warn-mb") out.rootWarnBytes = numberArg(next(), arg) * 1048576;
    else if (arg === "--max-entries") out.maxEntries = Math.max(1, Math.floor(numberArg(next(), arg)));
    else if (arg === "--smart-device") out.smartDevice = next();
    else if (arg === "--no-defaults") out.includeDefaults = false;
    else if (arg === "--json") continue;
    else if (arg === "--version" || arg === "-V") out.version = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else throw new Error(`unknown argument: ${arg}`);
  }
  return out;
}

export const HELP = `quarscope-guard ${VERSION} - report agent-caused disk write pressure

Usage:
  quarscope-guard report [options]
  quarscope-guard mcp            start the MCP stdio server
  quarscope-guard --help
  quarscope-guard --version

Options:
  --root <dir>         Add a state directory to scan (repeatable)
  --no-defaults        Skip built-in harness state paths
  --sample-ms <ms>     Disk write-rate sample window (default ${DEFAULTS.sampleMs}; 0 skips; clamped 100-10000)
  --warn-mbps <n>      Warn threshold in MiB/s (default ${DEFAULTS.warnBps / 1048576})
  --crit-mbps <n>      Critical threshold in MiB/s (default ${DEFAULTS.critBps / 1048576})
  --wal-warn-mb <n>    SQLite WAL size warning threshold (default ${DEFAULTS.walWarnBytes / 1048576})
  --log-warn-mb <n>    Total log size warning threshold (default ${DEFAULTS.logWarnBytes / 1048576})
  --root-warn-mb <n>   State root size warning threshold (default ${DEFAULTS.rootWarnBytes / 1048576})
  --max-entries <n>    Max files scanned per root (default ${DEFAULTS.maxEntries})
  --smart-device <dev> Optional smartctl device for SMART/TBW attributes
  --json               Accepted for compatibility; output is always JSON
`;

export function isMainModule(metaUrl, argv1 = process.argv[1]) {
  if (!argv1) return false;
  return path.resolve(argv1) === fileURLToPath(metaUrl);
}
