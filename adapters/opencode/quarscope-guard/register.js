// SPDX-License-Identifier: MIT
import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const NODE = process.env.QUARSCOPE_GUARD_NODE || "node";

const GUARD_SCHEMA = {
  type: "object",
  properties: {
    root: {
      type: "string",
      description:
        "Optional absolute state directory to include in the scan (for example a " +
        "QuarScope data folder). Built-in harness state paths are scanned automatically.",
    },
    sample_ms: {
      type: "integer",
      minimum: 0,
      maximum: 10000,
      default: 2000,
      description:
        "Disk write-rate sample window in milliseconds. 0 skips the live sample " +
        "and only inspects state files.",
    },
  },
  additionalProperties: false,
};

const GUARD_DESCRIPTION =
  "Audit disk-write pressure from AI agent harnesses (runaway logs, SQLite WAL " +
  "churn, idle loops, caches). Read-only: returns JSON with system write rate, " +
  "state directory sizes, SQLite WAL sizes, logs, largest files, findings, and " +
  "process write attribution where available. Use after long/background jobs or " +
  "when the user mentions SSD wear, disk writes, or write amplification. It does " +
  "not delete files or stop processes.";

export function resolveRunner() {
  const bin = String(process.env.QUARSCOPE_GUARD_BIN || "").trim();
  if (bin) return { command: bin, prefix: [] };
  const cli = String(process.env.QUARSCOPE_GUARD_CLI || "").trim();
  if (cli) return { command: NODE, prefix: [path.resolve(cli)] };
  const candidates = [
    path.resolve(HERE, "..", "..", "..", "bin", "quarscope-guard.mjs"),
    path.join(os.homedir(), ".local", "share", "quarscope-guard", "bin", "quarscope-guard.mjs"),
  ];
  const found = candidates.find((candidate) => fs.existsSync(candidate));
  if (found) return { command: NODE, prefix: [found] };
  return { command: "quarscope-guard", prefix: [] };
}

export function buildCliArgs(input = {}) {
  const sampleMs = Number(input.sample_ms ?? 2000);
  const args = ["report", "--sample-ms", String(Number.isFinite(sampleMs) ? sampleMs : 2000)];
  if (input.root) args.push("--root", String(input.root));
  return args;
}

// Device sinks that never write to disk (unquoted, quoted, or Windows NUL).
const HARMLESS_SINKS = new Set(["/dev/null", "/dev/zero", "/dev/stdout", "/dev/stderr", "nul"]);

function isHarmlessTarget(target) {
  return HARMLESS_SINKS.has(String(target).trim().toLowerCase());
}

function redirectTargets(text) {
  const targets = [];
  const re = /(?:>>|>\||>)\s*(?:"([^"]*)"|'([^']*)'|([^\s;&|<>()]+))/g;
  let match;
  while ((match = re.exec(text))) {
    const target = match[1] ?? match[2] ?? match[3] ?? "";
    if (target) targets.push(target);
  }
  return targets;
}

function teeTargets(text) {
  const targets = [];
  const re = /\btee\b([^\n;|&<>]*)/g;
  let match;
  while ((match = re.exec(text))) {
    const tokenRe = /"([^"]*)"|'([^']*)'|([^\s"'<>|;&]+)/g;
    let token;
    while ((token = tokenRe.exec(match[1] || ""))) {
      const value = token[1] ?? token[2] ?? token[3] ?? "";
      if (!value || value.startsWith("-")) continue;
      targets.push(value);
    }
  }
  return targets;
}

function hasRedirectDiskTarget(text) {
  return redirectTargets(text).some((target) => !isHarmlessTarget(target));
}

function hasTeeDiskTarget(text) {
  return teeTargets(text).some((target) => !isHarmlessTarget(target));
}

function hasDiskWriteTarget(text) {
  return hasRedirectDiskTarget(text) || hasTeeDiskTarget(text);
}

const UNBOUNDED_LOOP_RE = /\bwhile\s+(?:true\b|:)/gi;

function unboundedLoopWritesDisk(command) {
  UNBOUNDED_LOOP_RE.lastIndex = 0;
  let match;
  while ((match = UNBOUNDED_LOOP_RE.exec(command))) {
    const window = command.slice(match.index, match.index + match[0].length + 240);
    if (hasDiskWriteTarget(window)) return true;
  }
  return false;
}

function yesStreamWritesDisk(command) {
  if (!/\byes\b/i.test(command)) return false;
  const pipe = command.indexOf("|");
  if (pipe === -1) return false;
  const downstream = command.slice(pipe + 1);
  if (hasTeeDiskTarget(downstream)) return true;
  return /\bhead\b/i.test(downstream) && hasRedirectDiskTarget(downstream);
}

export const WASTE_PATTERNS = [
  {
    id: "unbounded-log-loop",
    test: (command) => unboundedLoopWritesDisk(command),
    reason: "unbounded loop writing to a disk file",
  },
  {
    id: "yes-log-loop",
    test: (command) => yesStreamWritesDisk(command),
    reason: "unbounded stream writing to a disk file",
  },
];

export function findWastefulCommand(input) {
  if (!input || typeof input !== "object") return null;
  const command =
    typeof input.command === "string"
      ? input.command
      : typeof input.cmd === "string"
        ? input.cmd
        : typeof input.script === "string"
          ? input.script
          : "";
  if (!command) return null;
  for (const pattern of WASTE_PATTERNS) {
    if (pattern.test(command)) return pattern;
  }
  return null;
}

function runCli(args) {
  return new Promise((resolve) => {
    const runner = resolveRunner();
    execFile(
      runner.command,
      [...runner.prefix, ...args],
      { timeout: 30000, maxBuffer: 4 * 1024 * 1024, windowsHide: true },
      (error, stdout, stderr) => {
        const raw = String(stdout || "").trim();
        if (!raw) {
          resolve({
            ok: false,
            error: `${error?.name || "Error"}: ${String(stderr || "").trim() || error?.message || "no output"}`,
          });
          return;
        }
        try {
          resolve(JSON.parse(raw));
        } catch {
          resolve({ ok: false, error: `quarscope-guard returned invalid JSON: ${raw.slice(-500)}` });
        }
      },
    );
  });
}

export async function register(ctx) {
  await ctx.tool.transform((editor) => {
    editor.add({
      name: "quarscope_guard",
      description: GUARD_DESCRIPTION,
      input: GUARD_SCHEMA,
      execute: async (input) => ({
        content: JSON.stringify(await runCli(buildCliArgs(input || {}))),
      }),
    });
  });

  if (typeof ctx.tool.hook === "function") {
    await ctx.tool.hook("execute.before", (event) => {
      if (String(process.env.QUARSCOPE_GUARD_BLOCK || "1") === "0") return;
      if (!/^(bash|shell|run_command|execute)$/i.test(String(event.tool || ""))) return;
      const wasteful = findWastefulCommand(event.input);
      if (wasteful) {
        throw new Error(
          `quarscope_guard blocked ${wasteful.id} (${wasteful.reason}). Use a bounded loop or ` +
            "one-shot command, or set QUARSCOPE_GUARD_BLOCK=0 to override.",
        );
      }
    });
  }

  if (ctx.skill && typeof ctx.skill.transform === "function") {
    const skillPath = path.join(HERE, "skills", "quarscope-guard", "SKILL.md");
    const content = fs.readFileSync(skillPath, "utf8");
    await ctx.skill.transform((editor) => {
      editor.add({
        id: "quarscope-guard",
        name: "QuarScope Guard",
        description:
          "Audit and reduce agent-caused SSD write amplification (runaway logs, " +
          "SQLite WAL churn, idle loops). Use when the user mentions SSD wear, disk " +
          "writes, write amplification, or after long unattended/background jobs.",
        path: skillPath,
        content,
        autoinvoke: true,
      });
    });
  }
}
