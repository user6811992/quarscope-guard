# Security policy

QuarScope Guard is a read-only local audit tool. It does not modify files,
delete data, stop processes, or open network connections.

## Supported versions

Security fixes land on the latest release and on `main`.

## Reporting a vulnerability

Use GitHub private vulnerability reporting:

https://github.com/user6811992/quarscope-guard/security/advisories/new

Or email **contact@quarscope.com** (brand aliases: `contact@quarscope.net`,
`contact@quarscope.dev`).

Do not open a public issue for a vulnerability. Include the version, operating
system, a minimal reproduction and the impact. This is a volunteer project, so
acknowledgement is best effort; no bounty is offered.

## Scope

- Command injection through CLI options or path handling.
- Path traversal or unintended reads outside requested/scanned state roots.
- MCP server protocol handling, malformed input, or arbitrary tool invocation.
- Secrets exposed in tool output or logs (state file names/sizes are reported,
  not file contents).
- Supply-chain issues in optional adapters or dependencies (the core has no
  runtime npm dependencies).
