# SPDX-License-Identifier: MIT
"""Tool schema for QuarScope Guard (Hermes)."""

QUARSCOPE_GUARD = {
    "name": "quarscope_guard",
    "description": (
        "Audit disk-write pressure from AI agent harnesses (runaway logs, SQLite "
        "WAL churn, idle loops, caches). Read-only: returns JSON with system write "
        "rate, state directory sizes, SQLite WAL sizes, logs, largest files, "
        "findings, and process write attribution where available. Use after "
        "long/background jobs or when the user mentions SSD wear, disk writes, or "
        "write amplification. It does not delete files or stop processes."
    ),
    "parameters": {
        "type": "object",
        "properties": {
            "root": {
                "type": "string",
                "description": (
                    "Optional absolute state directory to include in the scan (for "
                    "example a QuarScope data folder). Built-in harness state paths "
                    "are scanned automatically."
                ),
            },
            "sample_ms": {
                "type": "integer",
                "minimum": 0,
                "maximum": 10000,
                "default": 2000,
                "description": (
                    "Disk write-rate sample window in milliseconds. 0 skips the live "
                    "sample and only inspects state files."
                ),
            },
        },
        "additionalProperties": False,
    },
}
