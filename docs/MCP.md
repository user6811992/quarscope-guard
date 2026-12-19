# MCP server

`quarscope-guard mcp` (alias binary: `quarscope-guard-mcp`) runs a stdio MCP
server with newline-delimited JSON-RPC 2.0. It exposes one read-only tool:

- `quarscope_guard` — audit disk-write pressure and harness state roots.

No network connections, no filesystem writes, no telemetry.

## Tool input

| Field | Type | Default | Description |
|---|---|---|---|
| `root` | string | none | Extra absolute state directory to scan. |
| `roots` | string[] | none | List of extra state directories to scan. |
| `include_defaults` | boolean | `true` | Also scan built-in harness state paths. |
| `sample_ms` | integer 0–10000 | `2000` | Live write-rate sample window; `0` skips sampling. Values above 0 are clamped to 100–10000 ms and the report's `sample_ms` is the effective window (with `requested_sample_ms` when clamped). |
| `smart_device` | string | none | `smartctl` device for SMART/TBW attributes. |

Arguments are validated against this schema: unknown fields, wrong types,
non-integer or out-of-range `sample_ms`, and non-object `arguments` return a
JSON-RPC `-32602` error instead of running the report.

The response content is a JSON text block with the same shape as
`quarscope-guard report` (see [CLI.md](CLI.md)). Tool failures return
`isError: true` with a short text explanation.

Supported MCP methods: `initialize`, `notifications/initialized`, `ping`,
`tools/list`, `tools/call`, `resources/list` (empty), `prompts/list` (empty).
`initialize` negotiates one of the supported protocol versions (`2025-06-18`,
`2025-03-26`, `2024-11-05`); an unknown requested version falls back to
`2025-06-18`. An empty JSON-RPC batch returns a `-32600` invalid-request error.
Requests without an `id` are JSON-RPC notifications and never receive a
response, including `initialize`, `ping`, `tools/list`, `resources/list`,
`prompts/list`, and `tools/call`; a batch containing only notifications writes
nothing, and a mixed batch returns only the request responses.

## Client setup

### OpenAI Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.quarscope-guard]
command = "quarscope-guard"
args = ["mcp"]
```

If `quarscope-guard` is not on PATH, use `command = "node"` and
`args = ["C:\\path\\to\\quarscope-guard\\bin\\quarscope-guard.mjs", "mcp"]`.

### Claude Code

```bash
claude mcp add quarscope-guard -- quarscope-guard mcp
```

Or in `.mcp.json` / `claude_desktop_config.json`:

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

### Cursor (`.cursor/mcp.json` or Cursor settings)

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

### Gemini CLI (`~/.gemini/settings.json`)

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

### OpenCode

Use the native plugin (recommended) or add the MCP server:
`opencode.jsonc` supports local MCP commands with the same
`command` + `args` shape. Native plugin setup is in [ADAPTERS.md](ADAPTERS.md).

### Hermes

Use the native plugin (`adapters/hermes/quarscope-guard`) for a direct tool, or
register the stdio MCP server `quarscope-guard` with args `["mcp"]` if your
Hermes version supports MCP servers.

### QuarScope Harness / RE

The native skill is in [ADAPTERS.md](ADAPTERS.md). You can also add a local MCP
server entry pointing to `quarscope-guard mcp` in `data/mcp.json` if you prefer
a tool over a skill/CLI call.

## Manual protocol check

```bash
printf '%s\n' \
  '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18"}}' \
  '{"jsonrpc":"2.0","method":"notifications/initialized"}' \
  '{"jsonrpc":"2.0","id":2,"method":"tools/list"}' | quarscope-guard mcp
```

Or use the bundled smoke test:

```bash
npm run smoke
```

## Example prompt

> Use `quarscope_guard` with `sample_ms: 2000` and summarize status, disk write
> rate, process writers, scanned roots, and findings. Do not delete files or
> stop processes.

## Limits

- Read-only: detects write pressure; does not stop harness-internal logging
  bugs or modify configuration.
- Host counters are platform-dependent (see [CLI.md](CLI.md)).
- A single `sample_ms` window can miss bursty workloads; call again or use CLI
  `--sample-ms 5000`.
