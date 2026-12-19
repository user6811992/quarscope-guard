---
name: quarscope-guard
description: Audit and reduce agent-caused SSD write amplification (runaway logs, SQLite WAL churn, idle loops). Use when the user mentions SSD wear, disk writes, write amplification, storage, or after long unattended/background jobs.
version: 0.1.1
author: QuarScope
license: MIT
---

# QuarScope Guard

Agent harnesses can wear SSDs through small repeated writes: SQLite WAL churn,
trace/verbose logs, caches, snapshots, and background loops. File size can look
stable while bytes written keep climbing, so measure writes rather than size.

## Procedure

1. Use the `quarscope_guard` tool if your harness exposes it, or run the CLI:

   ```bash
   quarscope-guard report
   ```

   Pass `--root <dir>` to include a project data directory (for example a
   QuarScope Harness/RE `data` folder), `--sample-ms 0` to skip the live disk
   sample, or `--smart-device /dev/nvme0n1` on Linux for SMART/TBW attributes.
   Built-in paths cover OpenCode, Hermes/Heretic, QuarScope, Codex, Claude Code,
   Cursor, Gemini/Antigravity, and Aider.
2. Read `status`, `findings`, `disk_write`, `process_writers`, and each root's
   `databases`, `logs`, `largest_files`, and `recent_120s`. A high write rate
   while idle, a large WAL, or a large log total means something is writing too
   often.
3. If a process you started is the cause, stop only that process. Remove only
   clearly disposable caches/tool outputs after user confirmation; lower log
   verbosity or rotate logs instead of deleting state. Never delete or move
   SQLite databases, sessions, credentials, or evidence files.
4. Report measured numbers and remaining findings. `ok` means thresholds were
   not exceeded, not that the drive is healthy.

## Prevention rules while working

- Do not start unbounded `while true`, watch/log-tail, or retry-loop commands
  that write to disk. Use one-shot runs, bounded loops, and stop background
  jobs you started before finishing.
- Do not leave dev servers, file watchers, log tailers, or idle agent sessions
  running after the task.
- Avoid debug/trace logging and huge persistent transcripts; cap redirected
  output (for example pipe through `head` or bound retries).
- Keep disposable outputs small or temporary. On Linux, tmpfs is fine for
  disposable caches only, never for SQLite DBs, sessions, credentials, or
  evidence.
- Keep llama-server/backend logs at default level and cap redirected log files;
  do not put prompt-cache files on SSD unless intended.
- After a long unattended task, run `quarscope-guard report` once and report
  any findings.
