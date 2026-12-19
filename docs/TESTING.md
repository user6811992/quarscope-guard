# Testing QuarScope Guard

## Automated tests

From a checkout (Node 22.13+; Python 3.10+ for the Hermes adapter):

```bash
npm test                 # core, MCP, and OpenCode adapter tests (node:test)
npm run test:python      # Hermes adapter unit tests (unittest)
npm run smoke            # end-to-end CLI + MCP + OpenCode adapter smoke test
```

`npm run smoke` (`scripts/smoke-test.mjs`) creates a temporary fixture root with
a SQLite DB/WAL and log file, runs the real CLI with low thresholds, starts the
MCP server over stdio and calls `tools/list` + `tools/call`, imports the
OpenCode adapter and verifies the tool/skill/hook, and prints `PASS`/`FAIL` for
each check. It exits non-zero if any check fails and deletes its temp fixture.

CI runs the Node tests on Ubuntu, Windows, and macOS and the Python adapter
tests on Ubuntu and Windows (`.github/workflows/ci.yml`).

## Manual checks

### 1. CLI

```bash
node bin/quarscope-guard.mjs --version
node bin/quarscope-guard.mjs report --sample-ms 2000
```

Expected:

- JSON with `ok: true`, `version`, `platform`, `disk_write`, `process_writers`,
  `roots`, `findings`, `status`.
- On Linux, `disk_write.method` is `proc-diskstats` and `process_writers` may
  list processes you own.
- On Windows, `disk_write.method` is `win-cim` and the raw `_Total` CIM counter
  is sampled across the requested window (or `skipped` with `--sample-ms 0`);
  `process_writers` is empty with a note.
- On macOS, `disk_write.method` is `iostat-macos` (combined read+write).
- Missing harness directories are normal; `roots` includes only what exists.
- `ok`/`warn`/`critical` reflect thresholds; the CLI exits `0` for all three.

Optional SMART check on Linux:

```bash
node bin/quarscope-guard.mjs report --smart-device /dev/nvme0n1
```

If `smartctl` is installed and the device is accessible, `report.smart.attributes`
contains keys such as `Data Units Written` and `Percentage Used`.

### 2. MCP server

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | node bin/quarscope-guard.mjs mcp
```

Expected: an `initialize` response naming `quarscope-guard`, then a `tools/list`
response containing `quarscope_guard`. In your harness, confirm the tool appears
and a call returns JSON.

### 3. OpenCode adapter

Add `adapters/opencode/quarscope-guard` to `opencode.jsonc` plugins, reload,
then ask:

> Use `quarscope_guard` with `sample_ms: 0` and list the scanned roots.

Expected: JSON report returned; `quarscope-guard` skill appears. Test the block
hook with a deliberately bad command (it should be refused):

```bash
while true; do date >> /tmp/qsg-test.log; done
```

Use a real bounded command such as `git status` normally. Set
`QUARSCOPE_GUARD_BLOCK=0` to disable the hook.

### 4. Hermes adapter

Install/enable `adapters/hermes/quarscope-guard`, then ask Hermes:

> Call `quarscope_guard` with `sample_ms: 0` and report status and findings.

### 5. QuarScope Harness / RE skill

Copy `skills/quarscope-guard/SKILL.md` into a project or user skills directory,
then ask:

> Run QuarScope Guard on this project's data directory and explain any findings.

## Agent-driven test prompt

Paste [TEST-PROMPT.md](TEST-PROMPT.md) into any supported harness. It asks the
agent to run the CLI/tool, report results, and avoid destructive cleanup.

## Known test limitations

- Linux per-process attribution, Windows CIM sampling, and macOS `iostat`
  parsing are only fully exercised on those real operating systems; unit tests
  cover parsers, and a Windows-only test verifies the sampling window.
- `smartctl` output is parsed defensively and depends on the drive exposing
  standard NVMe/SATA attributes; tests cover the parser only.
- Sample windows can miss bursty workloads; run the report during the suspected
  heavy write period or pass a larger `--sample-ms`.
