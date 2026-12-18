# QuarScope Guard for Hermes

Hermes plugin + skill that audits agent-caused SSD write pressure using the
`quarscope-guard` CLI.

## Tool: `quarscope_guard`

Read-only JSON audit: system write rate, known harness state directories
(OpenCode, Hermes/Heretic, QuarScope, Codex, Claude Code, Cursor,
Gemini/Antigravity, Aider), SQLite WAL/SHM sizes, log totals, largest files,
recent writes, Linux per-process writers, and findings (`ok` / `warn` /
`critical`).

Arguments: optional `root` (extra state directory) and `sample_ms` (0-10000;
0 skips the live sample).

## Install

From the `quarscope-guard` repo:

```bash
npm install -g .                     # puts quarscope-guard on PATH
hermes plugins install <owner>/quarscope-guard/adapters/hermes/quarscope-guard --enable
```

Requires Node.js 22.13+ (or set `QUARSCOPE_GUARD_NODE`). Environment overrides:
`QUARSCOPE_GUARD_CLI`, `QUARSCOPE_GUARD_NODE`.

## Scope / limits

- Read-only: never deletes files or stops processes.
- Linux write rate from `/proc/diskstats` + per-process `/proc/<pid>/io`;
  Windows from the physical-disk `_Total` CIM counter; macOS from combined
  read+write BSD `iostat` throughput. Host bytes written are lower than NAND
  writes.
- Thresholds are warnings, not hard caps; active workloads can trip them.

## Test

```bash
python -m unittest discover -s adapters/hermes/quarscope-guard/tests -p "test_*.py"
```
