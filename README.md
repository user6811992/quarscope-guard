# QuarScope Guard

Local-first write-amplification guard for AI agent harnesses. It measures host
disk write pressure, audits harness state directories for runaway SQLite WALs,
logs, and caches, and gives agents a skill/hook/MCP tool to avoid wearing out
consumer SSDs.

MIT licensed. No runtime dependencies. No network access. No telemetry. Read-only:
it never deletes files, stops processes, or modifies databases.

## Why

Agent tools can write far more than the files they appear to save: SQLite WAL
churn, verbose/trace logs, caches, snapshots, and background loops. File sizes can
look normal while bytes written keep climbing. Documented cases include Codex CLI
SQLite trace logging, Antigravity task-log rewrites, and idle OpenCode writes.
QuarScope Guard is a harness-agnostic utility for catching and avoiding this.

## Install

Requires Node.js 22.13+.

```bash
git clone https://github.com/user6811992/quarscope-guard
cd quarscope-guard
npm link          # puts quarscope-guard and quarscope-guard-mcp on PATH
```

Or run without installing:

```bash
node bin/quarscope-guard.mjs report
```

## CLI

```bash
quarscope-guard report
quarscope-guard report --root "/path/to/project/data" --sample-ms 3000
quarscope-guard report --smart-device /dev/nvme0n1
```

Output is JSON:

- `disk_write`: host write rate (bytes/sec, GiB/day) over the sample window.
  Linux uses `/proc/diskstats`, Windows the physical-disk `_Total` CIM counter,
  macOS BSD `iostat` combined throughput (read+write).
- `process_writers`: Linux per-process write rate from `/proc/<pid>/io` deltas
  (readable processes only). Empty with a note on other platforms.
- `roots[]`: scanned state directories with `harness`, `databases` (DB + WAL/SHM
  sizes), `logs`, `largest_files`, and `recent_120s`.
- `smart`: optional SMART/TBW attributes when `--smart-device` is passed and
  `smartctl` is installed.
- `findings[]` / `status`: `ok`, `warn`, or `critical`.
- `thresholds`: active limits.

Default thresholds: system write rate warn 0.375 MiB/s / critical 2 MiB/s;
SQLite WAL warn 64 MiB; log total warn 50 MiB; state root warn 2 GiB. All are
configurable with the CLI flags from `quarscope-guard --help`.

Built-in state roots: OpenCode, Hermes/Heretic, QuarScope Harness/RE, Codex CLI,
Claude Code, Cursor, Gemini/Antigravity, Aider, and `<cwd>/data`. Use `--root`
for anything else (and `--no-defaults` to scan only explicit roots).

## MCP server (works across harnesses)

`quarscope-guard mcp` starts a stdio MCP server exposing the read-only
`quarscope_guard` tool. Use it from any MCP-capable harness, including
OpenAI Codex CLI, Claude Code/Desktop, Cursor, Gemini CLI, OpenCode, Hermes, and
QuarScope.

OpenAI Codex CLI (`~/.codex/config.toml`):

```toml
[mcp_servers.quarscope-guard]
command = "quarscope-guard"
args = ["mcp"]
```

Claude Code:

```bash
claude mcp add quarscope-guard -- quarscope-guard mcp
```

Any MCP client config:

```json
{
  "mcpServers": {
    "quarscope-guard": {
      "command": "quarscope-guard",
      "args": ["mcp"]
    }
  }
}
```

## Skills and native adapters

- Generic Agent Skill: [`skills/quarscope-guard/SKILL.md`](skills/quarscope-guard/SKILL.md)
  (copy into a harness skills directory).
- OpenCode plugin + skill: [`adapters/opencode/quarscope-guard`](adapters/opencode/quarscope-guard/README.md)
  - registers tool `quarscope_guard`, skill `quarscope-guard`, and an
    `execute.before` hook that blocks obvious unbounded shell log writers.
- Hermes plugin + skill: [`adapters/hermes/quarscope-guard`](adapters/hermes/quarscope-guard/README.md)
  - registers tool `quarscope_guard`.
- QuarScope Harness/RE skill: [`adapters/quarscope/README.md`](adapters/quarscope/README.md)
  - uses the canonical skill and the CLI via `run_command`.

Environment variables: `QUARSCOPE_GUARD_CLI` (path to `bin/quarscope-guard.mjs`),
`QUARSCOPE_GUARD_BIN`, `QUARSCOPE_GUARD_NODE`, `QUARSCOPE_GUARD_SMART_DEVICE`,
`QUARSCOPE_GUARD_BLOCK=0` (disable the OpenCode shell hook).

## Scope and limits

- Read-only audit: it detects write pressure, it cannot stop a vendor's internal
  logging bug. Use the findings to update the harness, close idle sessions, or
  reduce log/state retention.
- Host-side bytes written are a lower bound; SSD NAND write amplification is
  higher. Check SMART `Data Units Written` / `Percentage Used` separately.
- `ok` means thresholds were not exceeded, not that a drive is healthy.
- Per-process attribution is Linux-only; Windows/macOS see system write rate and
  state-file analysis only.
- macOS `iostat` reports combined read+write throughput, not writes alone.
- The OpenCode `execute.before` hook blocks only narrow high-confidence unbounded
  log-writing shell patterns; legitimate bounded commands pass through.
- Thresholds are warnings, not hard caps; active/bursty workloads can trip them.

## Test

```bash
npm test
npm run test:python
```

## License

MIT. See [`LICENSE`](LICENSE), [`SECURITY.md`](SECURITY.md), and
[`THIRD_PARTY_NOTICES.md`](THIRD_PARTY_NOTICES.md).
