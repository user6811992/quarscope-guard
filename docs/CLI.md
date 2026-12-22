# QuarScope Guard CLI

Zero-dependency Node.js CLI. Read-only: it never deletes files, stops processes,
or opens network connections.

## Commands

```bash
quarscope-guard report [options]   # audit and print JSON
quarscope-guard mcp                # start the MCP stdio server
quarscope-guard --version
quarscope-guard --help
```

Without a global install:

```bash
node bin/quarscope-guard.mjs report
```

`report` prints JSON and exits `0` for `ok`, `warn`, and `critical` statuses.
Invalid arguments or runtime errors print `{"ok": false, "error": "..."}` and
exit `2`. Consumers should check `findings` / `status` rather than the exit code.

## Options

| Option | Default | Description |
|---|---|---|
| `--root <dir>` | none | Add a state directory to scan (repeatable). Labels it `custom`. |
| `--no-defaults` | off | Skip built-in harness state paths. |
| `--sample-ms <ms>` | `2000` | Disk write-rate sample window, clamped to 100–10000 ms (`0` skips the live sample). The report's `sample_ms` is the effective window; when a request was clamped it also includes `requested_sample_ms`. |
| `--warn-mbps <n>` | `0.375` | Warn threshold in MiB/s. |
| `--crit-mbps <n>` | `2` | Critical threshold in MiB/s. |
| `--wal-warn-mb <n>` | `64` | SQLite WAL size warning threshold in MiB. |
| `--log-warn-mb <n>` | `50` | Total `.log` bytes warning threshold in MiB per root. |
| `--root-warn-mb <n>` | `2048` | Scanned root size warning threshold in MiB. |
| `--max-entries <n>` | `4000` | Max files scanned per root (sets `truncated: true` when hit). |
| `--smart-device <dev>` | env `QUARSCOPE_GUARD_SMART_DEVICE` | Run `smartctl -A <dev>` and include endurance attributes. |
| `--json` | — | Accepted for compatibility; output is always JSON. |

## Built-in harness roots

Missing directories are skipped. Nested symlinks/junctions are not followed; an
explicitly passed root that is itself a symlink is resolved and scanned. `.git`,
`node_modules`, `__pycache__`, and `.venv` are skipped during walks.

| Harness | Paths |
|---|---|
| `opencode` | `~/.local/share/opencode`, `~/.cache/opencode` |
| `hermes` | `~/.hermes`, `~/.heretic` |
| `quarscope` | Windows `%LOCALAPPDATA%\QuarScopeHarness\data`, `%LOCALAPPDATA%\QuarScopeRE\data`; Linux `~/.local/share/quarscope-harness`, `~/.local/share/quarscope-re`; plus `~/.quarscope` everywhere |
| `codex` | `~/.codex` |
| `claude-code` | `~/.claude`, plus Claude desktop app dir (`%APPDATA%\Claude`, `~/Library/Application Support/Claude`, or `~/.config/Claude`) |
| `cursor` | `~/.cursor`, plus Cursor app dir (`%APPDATA%\Cursor`, `~/Library/Application Support/Cursor`, or `~/.config/Cursor`) |
| `gemini` | `~/.gemini` (includes Gemini CLI and Antigravity data where present) |
| `aider` | `~/.aider` |
| `project-data` | `<current working directory>/data` |

## Output shape

```jsonc
{
  "ok": true,
  "version": "0.1.5",
  "timestamp": "2026-12-18T20:00:00.000Z",
  "platform": "linux",
  "sample_ms": 2000, // effective window; requested_sample_ms appears only when clamped
  "disk_write": {
    "bytes_per_sec": 12400,
    "gib_per_day": 1.0,
    "method": "proc-diskstats" // or win-cim, iostat-macos, skipped, unavailable
  },
  "process_writers": [
    {
      "pid": 1234,
      "name": "opencode-cli",
      "cmd": "/usr/bin/opencode",
      "bytes_per_sec": 8400,
      "lifetime_write_bytes": 123456789
    }
  ],
  "process_note": "per-process write_bytes delta from /proc/<pid>/io (readable processes only)",
  "thresholds": {
    "warn_bytes_per_sec": 393216,
    "critical_bytes_per_sec": 2097152,
    "wal_warn_bytes": 67108864,
    "log_warn_bytes": 52428800,
    "root_warn_bytes": 2147483648
  },
  "roots": [
    {
      "path": "/home/me/.local/share/opencode",
      "harness": "opencode",
      "exists": true,
      "scanned_bytes": 305581147,
      "file_count": 1500,
      "truncated": false,
      "databases": [
        { "path": "opencode.db", "bytes": 271757312, "wal_bytes": 18338152, "shm_bytes": 32768 }
      ],
      "logs": {
        "count": 19,
        "total_bytes": 10232915,
        "largest": [{ "path": "log/opencode.log", "bytes": 10178615, "age_seconds": 30 }]
      },
      "largest_files": [{ "path": "opencode.db", "bytes": 271757312, "age_seconds": 107 }],
      "recent_120s": { "files": 3, "bytes": 281995817 },
      "findings": []
    }
  ],
  "smart": {
    "device": "/dev/nvme0n1",
    "available": true,
    "exit_code": 0,
    "attributes": { "Data Units Written": "1,234,567 [632 GB]", "Percentage Used": "2%" },
    "note": null
  },
  "findings": [],
  "status": "ok",
  "notes": [
    "Host-side bytes written only; SSD NAND write amplification is usually higher.",
    "ok means thresholds were not exceeded, not that a drive is healthy."
  ]
}
```

`smart` is only present when `--smart-device` (or
`QUARSCOPE_GUARD_SMART_DEVICE`) is set. `process_writers` is populated on Linux
only; other platforms include a `process_note` explaining the limitation.

## Findings and status

| Code | Severity | Trigger |
|---|---|---|
| `write-rate-high` | `warn` | Sampled host write rate >= `--warn-mbps` |
| `write-rate-critical` | `critical` | Sampled host write rate >= `--crit-mbps` |
| `sqlite-wal-large` | `warn` | Any `*.db`/`*.sqlite` `-wal` sidecar >= `--wal-warn-mb` |
| `log-large` | `warn` | Total `.log` bytes in one root >= `--log-warn-mb` |
| `state-root-large` | `warn` | Total scanned bytes in one root >= `--root-warn-mb` |

`status` is `critical` if any finding is critical, `warn` if any finding is a
warning, otherwise `ok`. CLEAN/`ok` means no known threshold matched, not that a
drive is healthy.

## Platform counters and limits

| Platform | Host write counter | Per-process attribution |
|---|---|---|
| Linux | `/proc/diskstats` field 10 (sectors written × 512) | `/proc/<pid>/io` `write_bytes` delta for readable processes |
| Windows | `Win32_PerfRawData_PerfDisk_PhysicalDisk` `_Total` `DiskWriteBytesPersec` delta over the sample window | Not available (use Resource Monitor/ETW) |
| macOS | BSD `iostat -d -w 1 -c 2 disk0` combined read+write throughput | Not available |
| Other | Unavailable (`bytes_per_sec: null`) | Not available |

Host bytes written are a lower bound: filesystem metadata/journal writes and SSD
NAND write amplification are additional. Use `smartctl`/vendor tools for
drive-level endurance.

Windows sampling reads the raw `_Total` counter before and after the sample
window. If the raw counter is unavailable it falls back to a single
`Win32_PerfFormattedData_PerfDisk_PhysicalDisk` reading and sets
`disk_write.note` explaining that the sample window was not applied. On macOS,
`iostat` samples on a fixed 1-second interval regardless of `--sample-ms`.

## Maintenance guidance (read-only tool)

When findings appear, the skill/hook recommends: stop only processes you
started; lower log verbosity or rotate logs; close idle agent sessions; update
known-buggy harness versions; keep disposable caches off SSD where safe (never
SQLite databases, sessions, credentials, or evidence); keep 15–20% free space
and TRIM enabled. The tool itself does not take those actions.
