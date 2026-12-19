# Architecture and development notes

## Layout

```text
bin/
  quarscope-guard.mjs       CLI entry: report, mcp, --help, --version
  quarscope-guard-mcp.mjs   MCP-only entry
src/
  core.mjs                  root discovery, scanner, write sampling, report, CLI args
  mcp-server.mjs            dependency-free stdio MCP server (JSON-RPC 2.0)
skills/
  quarscope-guard/SKILL.md  canonical Agent Skill
adapters/
  opencode/quarscope-guard  OpenCode V2 plugin + bundled skill + hook
  hermes/quarscope-guard    Hermes plugin + bundled skill
  quarscope/README.md       QuarScope Harness/RE installation notes
docs/                       CLI, MCP, adapters, testing, test prompt
scripts/smoke-test.mjs      end-to-end local verification script
tests/                      node:test suites for core and MCP
```

## Data flow

1. `collectRoots()` merges explicit `--root`/`roots` entries with existing
   built-in harness state directories from `defaultRootDefs()`. Each root is
   labelled with its harness name; duplicates are skipped.
2. `scanRoot()` walks each root (max entries/depth, skipping nested symlinks and
   dependency/cache noise), collecting file sizes/mtimes. It derives:
   - SQLite databases and their `-wal`/`-shm` sidecar sizes
   - `.log` file totals and largest logs
   - largest files and files modified in the last 120 seconds
   - threshold findings (`sqlite-wal-large`, `log-large`, `state-root-large`)
3. `effectiveSampleMs()` normalizes a requested live window: `0` skips, and
   any positive value is rounded and clamped to 100–10000 ms.
   `systemSample()` samples the host write counter for that window:
   - Linux: before/after `/proc/diskstats` plus `/proc/<pid>/io` `write_bytes`
     deltas for readable processes → `process_writers`
   - Windows: `Win32_PerfRawData_PerfDisk_PhysicalDisk` `_Total`
     `DiskWriteBytesPersec` before/after delta over the sample window (falls
     back to one formatted CIM reading with a `note` if the raw counter is
     unavailable)
   - macOS: BSD `iostat -d -w 1 -c 2 disk0` combined throughput (fixed 1 s
     interval)
4. `buildReport()` adds write-rate findings, sets `status` (`ok`/`warn`/
   `critical`), reports the effective `sample_ms` (and `requested_sample_ms`
   when the request was clamped), optionally attaches `smart` attributes via
   `smartctl -A`, and returns JSON.
5. The MCP server wraps `buildReport()` in `quarscope_guard`; adapters either
   spawn the CLI or call the MCP server.

## Read-only guarantees

- No file writes, deletes, renames, or chmod.
- No process signals or kills.
- No network sockets or DNS lookups.
- Nested symlinks/junctions are skipped during walks (no link traversal); an
  explicitly passed root path that is itself a symlink is resolved and scanned.
- File contents are not read for state scanning; only metadata and sidecar
  sizes. `/proc` counters and optional `smartctl` output are read for metrics.
- No telemetry or persistent state.

## Platform support

| Platform | Write counter | Per-process | Notes |
|---|---|---|---|
| Linux | `/proc/diskstats` write sectors | `/proc/<pid>/io` delta | Primary target; root-like access may improve coverage |
| Windows | CIM `Win32_PerfRawData_PerfDisk_PhysicalDisk` `_Total` raw counter delta over the sample window | — | Requires PowerShell/CIM; formatted single-shot fallback noted |
| macOS | BSD `iostat` | — | Combined read+write, not writes alone |

Other platforms return `bytes_per_sec: null` with a note but still scan state
roots.

## Adding a harness root

Edit `defaultRootDefs()` in `src/core.mjs` and add the harness label/paths; then
extend `tests/core.test.mjs` (`default roots include the major harnesses with
labels`). Keep paths OS-specific only where needed and use `os.homedir()` plus
`APPDATA`/`LOCALAPPDATA` rather than hardcoded user names.

## Thresholds

All thresholds are in `DEFAULTS` (`src/core.mjs`) and exposed as CLI flags.
Findings are warnings only; the CLI exits `0` for `ok`/`warn`/`critical` and
non-zero only on argument/runtime errors. Maintain JSON output compatibility
when adding fields.

## Adding tests

- Core tests: `tests/core.test.mjs` (parsers, scanner, report, CLI)
- MCP tests: `tests/mcp.test.mjs` (spawns `bin/quarscope-guard.mjs mcp`)
- OpenCode adapter tests: `adapters/opencode/quarscope-guard/tests/register.test.mjs`
- Hermes adapter tests: `adapters/hermes/quarscope-guard/tests/test_*.py`
- End-to-end smoke: `npm run smoke`

CI runs Node tests on Ubuntu, Windows, and macOS and Python adapter tests on
Ubuntu and Windows (`.github/workflows/ci.yml`). Publishing to npm is done by
`.github/workflows/publish.yml` via GitHub OIDC trusted publishing (no tokens).
