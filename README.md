# QuarScope Guard

[![CI](https://github.com/user6811992/quarscope-guard/actions/workflows/ci.yml/badge.svg)](https://github.com/user6811992/quarscope-guard/actions/workflows/ci.yml)
[![npm](https://img.shields.io/npm/v/quarscope-guard)](https://www.npmjs.com/package/quarscope-guard)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](LICENSE)

Local-first write-amplification guard for AI agent harnesses.

QuarScope Guard measures host disk write pressure, audits harness state
directories for runaway SQLite WALs, logs, and caches, and gives agents a
skill/hook/MCP tool to avoid wearing out consumer SSDs.

- **Read-only**: never deletes files, stops processes, or modifies databases.
- **No runtime dependencies**, no network access, no telemetry.
- **Works across harnesses**: OpenCode, Hermes, QuarScope Harness/RE, OpenAI
  Codex CLI, Claude Code, Cursor, Gemini/Antigravity, and Aider state roots.
- **CLI + MCP server + native plugins/skills** for any agent workflow.

QuarScope Guard is part of the [QuarScope](https://quarscope.com/) family:
[QuarScope Harness](https://quarscope.com/) is a local-first coding and
reverse-engineering agent harness, and
[QuarScope RE](https://quarscope.com/#quarscope-re) is an offline static
triage workspace. Guard runs standalone and has no dependency on either.

## Why

Agent tools can write far more than the files they appear to save: SQLite WAL
churn, verbose/trace logs, caches, snapshots, and background loops. File sizes
can look normal while bytes written keep climbing. Documented cases include
Codex CLI SQLite trace logging, Antigravity task-log rewrites, and idle OpenCode
writes. QuarScope Guard is a harness-agnostic utility for catching and avoiding
this.

## Quick start

Requires Node.js 22.13+.

```bash
npm install -g quarscope-guard
quarscope-guard --version
quarscope-guard report
```

Or from a checkout:

```bash
git clone https://github.com/user6811992/quarscope-guard
cd quarscope-guard
node bin/quarscope-guard.mjs report
```

Sample output (abridged):

```json
{
  "ok": true,
  "version": "0.1.5",
  "platform": "linux",
  "disk_write": { "bytes_per_sec": 12400, "gib_per_day": 1.0, "method": "proc-diskstats" },
  "process_writers": [
    { "pid": 1234, "name": "opencode-cli", "bytes_per_sec": 8400 }
  ],
  "roots": [
    {
      "path": "/home/me/.local/share/opencode",
      "harness": "opencode",
      "scanned_bytes": 305581147,
      "databases": [{ "path": "opencode.db", "bytes": 271757312, "wal_bytes": 18338152 }],
      "logs": { "count": 19, "total_bytes": 10232915 }
    }
  ],
  "findings": [],
  "status": "ok"
}
```

## Interfaces

| Interface | Use it from | Docs |
|---|---|---|
| CLI | Any terminal / shell tool | [docs/CLI.md](docs/CLI.md) |
| MCP server (`quarscope-guard mcp`) | Codex CLI, Claude Code/Desktop, Cursor, Gemini CLI, OpenCode, Hermes, QuarScope | [docs/MCP.md](docs/MCP.md) |
| Native plugins + skills | OpenCode, Hermes, QuarScope | [docs/ADAPTERS.md](docs/ADAPTERS.md) |
| Generic Agent Skill | Any harness with skills support | [skills/quarscope-guard/SKILL.md](skills/quarscope-guard/SKILL.md) |

### MCP in one block

```toml
# ~/.codex/config.toml (OpenAI Codex CLI)
[mcp_servers.quarscope-guard]
command = "quarscope-guard"
args = ["mcp"]
```

```bash
# Claude Code
claude mcp add quarscope-guard -- quarscope-guard mcp
```

The MCP server exposes one read-only tool, `quarscope_guard`. See
[docs/MCP.md](docs/MCP.md) for Cursor, Gemini CLI, OpenCode, Hermes, and
QuarScope examples.

### OpenCode plugin

Add this repository's adapter to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "plugins": ["<path-to-quarscope-guard>/adapters/opencode/quarscope-guard"]
}
```

It registers the `quarscope_guard` tool, a bundled skill, and an
`execute.before` hook that blocks obvious unbounded shell log writers
(`QUARSCOPE_GUARD_BLOCK=0` disables the hook).

## What it checks

- **Host write rate**: Linux `/proc/diskstats` (plus per-process
  `/proc/<pid>/io` attribution), Windows physical-disk `_Total` CIM raw counter
  delta over the sample window, macOS BSD `iostat` (combined read+write).
- **Known state roots**: OpenCode, Hermes/Heretic, QuarScope Harness/RE, Codex
  CLI, Claude Code, Cursor, Gemini/Antigravity, Aider, `<cwd>/data`, plus any
  `--root`.
- **State hygiene**: SQLite DB + WAL/SHM sizes, log totals, largest files,
  recently modified files, and configurable warnings.
- **Optional SMART**: `--smart-device /dev/nvme0n1` with `smartctl`.

Default thresholds: write rate warn 0.375 MiB/s / critical 2 MiB/s; SQLite WAL
warn 64 MiB; logs warn 50 MiB; state root warn 2 GiB. See
[docs/CLI.md](docs/CLI.md).

## Testing this plugin

Run the automated suite from a checkout:

```bash
npm test
npm run test:python
npm run smoke
```

`npm run smoke` (`scripts/smoke-test.mjs`) creates a temporary fixture, runs the
real CLI and MCP server, imports the OpenCode adapter, and verifies the expected
findings and tool responses.

For a manual, agent-driven check, paste
[docs/TEST-PROMPT.md](docs/TEST-PROMPT.md) into your harness, or ask:

> Run QuarScope Guard (`quarscope-guard report` or the `quarscope_guard` tool)
> and summarize the status, disk write rate, top writers, scanned roots, and
> any findings. Do not delete files or stop processes.

See [docs/TESTING.md](docs/TESTING.md) for manual test steps, expected results,
platform coverage, and troubleshooting.

## Scope and limits

- Read-only audit: it detects write pressure but cannot stop a vendor's internal
  logging bug. Use the findings to update the harness, close idle sessions, or
  reduce log/state retention.
- Host-side bytes written are a lower bound; SSD NAND write amplification is
  higher. Check SMART `Data Units Written` / `Percentage Used` separately.
- `ok` means thresholds were not exceeded, not that a drive is healthy.
- Per-process attribution is Linux-only; Windows/macOS see system write rate and
  state-file analysis only.
- macOS `iostat` reports combined read+write throughput, not writes alone, and
  samples on a 1-second interval. Windows reads the raw CIM `_Total` counter
  twice across the sample window (falling back to an instantaneous reading with
  a `disk_write.note` if the raw counter is unavailable). Sample windows are
  clamped to 0.1–10 s.
- Nested symlinks/junctions are skipped during state scans; an explicitly
  passed root that is itself a symlink is resolved and scanned.
- The OpenCode `execute.before` hook blocks only narrow high-confidence unbounded
  log-writing shell patterns; legitimate bounded commands pass through.
- Thresholds are warnings, not hard caps; active/bursty workloads can trip them.

## Documentation

- [docs/CLI.md](docs/CLI.md) — CLI reference, JSON fields, thresholds, roots
- [docs/MCP.md](docs/MCP.md) — MCP server setup for every supported harness
- [docs/ADAPTERS.md](docs/ADAPTERS.md) — OpenCode, Hermes, QuarScope adapters
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) — internals, data flow, extending
- [docs/TESTING.md](docs/TESTING.md) — automated smoke test + manual tests
- [docs/TEST-PROMPT.md](docs/TEST-PROMPT.md) — copy-paste agent test prompt
- [SECURITY.md](SECURITY.md) — reporting and security scope
- [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)

## Contributing

Run `npm test`, `npm run test:python`, and `npm run smoke` before opening a PR.
To add a harness root, update `defaultRootDefs()` in `src/core.mjs` and add a
test in `tests/core.test.mjs`. Keep the core read-only, dependency-free, and
offline.

## License

MIT. See [LICENSE](LICENSE).
