# QuarScope Guard test prompt

Copy the block below into your AI coding harness (OpenCode, Hermes, QuarScope
Harness/RE, Codex CLI, Claude Code, Cursor, Gemini CLI, etc.). It is safe: it
asks for a read-only audit and forbids destructive cleanup.

```text
Test QuarScope Guard in this environment.

1. Verify the CLI: run `quarscope-guard --version` (or `node <repo>/bin/quarscope-guard.mjs --version`).
2. Run the audit: `quarscope-guard report --sample-ms 2000` (or call the `quarscope_guard` tool with `sample_ms: 2000` if your harness exposes it).
3. Report back:
   - status and version
   - disk_write (bytes/sec, GiB/day, method)
   - top process_writers with names and rates (if any)
   - each scanned root's harness label, total size, SQLite database/WAL sizes, and log totals
   - every finding code and message
4. If a finding looks high, explain the likely cause using ONLY the report data. Do not delete files, move databases, kill processes, or change config. You may suggest a follow-up command for the user.
5. If the report is empty or a tool is missing, check that Node.js 22.13+ is installed and that `quarscope-guard` is on PATH (or run the repo CLI directly) and report the exact error.
```

If you installed the native plugin/skill, also confirm:

- OpenCode: `quarscope_guard` tool and `quarscope-guard` skill exist; an
  unbounded `while true; do date >> log.txt; done` command is blocked.
- Hermes: `quarscope_guard` tool is registered and returns JSON.
- QuarScope: the `quarscope-guard` skill loads and runs the CLI with the
  project `data` directory as `--root`.

Optional Linux-only SMART check:

```text
Run `quarscope-guard report --smart-device /dev/nvme0n1` and summarize Data Units Written and Percentage Used if smartctl is available.
```
