# Harness adapters and skills

The core CLI and MCP server are harness-agnostic. Native adapters add tools,
hooks, and skills where a harness supports them.

| Adapter | Location | Registers |
|---|---|---|
| OpenCode V2 plugin + skill | `adapters/opencode/quarscope-guard` | tool `quarscope_guard`, skill `quarscope-guard`, `execute.before` shell hook |
| Hermes plugin + skill | `adapters/hermes/quarscope-guard` | tool `quarscope_guard`, skill `quarscope-guard` |
| QuarScope Harness / RE skill | `skills/quarscope-guard` | generic `quarscope-guard` skill |
| Generic Agent Skill | `skills/quarscope-guard/SKILL.md` | copy into any harness skills directory |

## OpenCode

1. Make the CLI reachable: `npm install -g quarscope-guard`, or keep the repo
   checkout in place (the adapter resolves `../../../bin/quarscope-guard.mjs`).
2. Add the adapter to `~/.config/opencode/opencode.jsonc`:

```jsonc
{
  "$schema": "https://opencode.ai/config.json",
  "plugins": ["<path-to-quarscope-guard>/adapters/opencode/quarscope-guard"]
}
```

3. Reload/reopen OpenCode. You get:
   - tool `quarscope_guard` with optional `root` and `sample_ms` (0–10000)
   - skill `quarscope-guard` (auto-invoked on SSD/disk-write topics)
   - `execute.before` hook: blocks shell commands matching narrow unbounded log
     writer patterns (`while true`/`while :` loops whose `do ... done` body
     writes to a disk file, or `yes` in command position piped/redirected to a
     disk file; `/dev/null` and Windows `NUL` sinks are ignored, quoted or
     unquoted). Set `QUARSCOPE_GUARD_BLOCK=0` to disable.

Environment overrides: `QUARSCOPE_GUARD_BIN` (executable), `QUARSCOPE_GUARD_CLI`
(path to `bin/quarscope-guard.mjs`), `QUARSCOPE_GUARD_NODE`.

Tool output is JSON from the CLI. The hook does not block bounded commands and
does not modify tool output.

## Hermes

```bash
npm install -g quarscope-guard
hermes plugins install <owner>/quarscope-guard/adapters/hermes/quarscope-guard --enable
```

Or from a checkout, point Hermes at `adapters/hermes/quarscope-guard`. The
plugin provides tool `quarscope_guard` with optional `root` and `sample_ms`
(0–10000) and bundles the `quarscope-guard` skill. It invokes the CLI via Node
(`QUARSCOPE_GUARD_CLI`, `QUARSCOPE_GUARD_NODE` overrides).

## QuarScope Harness / QuarScope RE

Copy the canonical skill into a project or user skills directory:

```bash
# project skill
mkdir -p <project>/skills/quarscope-guard
cp skills/quarscope-guard/SKILL.md <project>/skills/quarscope-guard/SKILL.md

# user skill on Linux
mkdir -p ~/.local/share/quarscope-harness/skills/quarscope-guard
cp skills/quarscope-guard/SKILL.md ~/.local/share/quarscope-harness/skills/quarscope-guard/SKILL.md
```

The skill instructs the agent to run `quarscope-guard report --root "<data-dir>"`
via `run_command` and follow the prevention rules. No QuarScope code changes are
required.

## Generic skill installation

Copy `skills/quarscope-guard/` into any harness skills directory that uses
`SKILL.md` frontmatter (OpenCode, Claude Code, Codex, Hermes, QuarScope, and
compatible agents). The skill uses the `quarscope_guard` tool if present and
falls back to the `quarscope-guard` CLI.

## Safety and permissions

- Adapters spawn the local CLI/Node process only; no network calls.
- The CLI reads directory metadata, SQLite sidecar sizes, `/proc` counters, and
  optional `smartctl` output. It does not read conversation contents.
- The OpenCode hook is intentionally narrow; set `QUARSCOPE_GUARD_BLOCK=0` to
  disable blocking while keeping the audit tool and skill.
