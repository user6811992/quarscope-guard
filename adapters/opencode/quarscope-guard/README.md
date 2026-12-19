# QuarScope Guard for OpenCode

OpenCode V2 plugin + skill that audits agent-caused SSD write pressure and blocks
high-confidence unbounded shell log writers.

## Tool: `quarscope_guard`

Returns JSON from `quarscope-guard report`:

- `disk_write`: host write rate (bytes/sec, GiB/day) over the sample window
- `process_writers`: top per-process writers on Linux (from `/proc/<pid>/io`)
- `roots[]`: scanned state directories with `harness`, `databases` (DB + WAL/SHM
  sizes), `logs`, `largest_files`, `recent_120s`
- `findings[]` / `status`: `ok`, `warn`, or `critical`
- `thresholds`: active limits

Arguments: optional `root` (extra state directory) and `sample_ms` (0-10000;
0 skips the live sample; positive values are clamped to 100-10000 ms and the
report's `sample_ms` is the effective window). Read-only: never deletes files
or stops processes.

## `execute.before` hook

Blocks high-confidence shell commands that create unbounded log writers
(`while true`/`while :` loops whose `do ... done` body writes to a disk file,
or `yes` in command position piped/redirected to a disk file; `/dev/null` and
Windows `NUL` sinks are ignored, quoted or unquoted). Set
`QUARSCOPE_GUARD_BLOCK=0` to disable the block. Bounded commands pass through,
including commands that merely mention `yes` as an argument.

## Install

1. Put the CLI on PATH (`npm install -g .` from the repo root) or copy the repo
   somewhere the adapter can find it. The adapter auto-detects
   `../../../bin/quarscope-guard.mjs` in this repo, or `QUARSCOPE_GUARD_CLI`
   (path to `bin/quarscope-guard.mjs`) / `QUARSCOPE_GUARD_BIN`.
2. Add this plugin directory to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["<path-to-quarscope-guard>/adapters/opencode/quarscope-guard"]
}
```

Environment overrides: `QUARSCOPE_GUARD_CLI`, `QUARSCOPE_GUARD_BIN`,
`QUARSCOPE_GUARD_NODE` (node executable; default `node`).

## Test

```bash
node --test adapters/opencode/quarscope-guard/tests/register.test.mjs
```
