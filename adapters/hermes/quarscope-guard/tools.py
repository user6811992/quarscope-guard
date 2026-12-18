# SPDX-License-Identifier: MIT
"""Hermes tool: read-only QuarScope Guard audit."""

from __future__ import annotations

import json
import os
import shutil
import subprocess
from pathlib import Path
from typing import Any

CLI_NAME = "quarscope-guard.mjs"


def _cli_path() -> Path:
    configured = os.environ.get("QUARSCOPE_GUARD_CLI")
    candidates = []
    if configured:
        candidates.append(Path(configured).expanduser())
    candidates += [
        Path(__file__).resolve().parents[3] / "bin" / CLI_NAME,
        Path.home() / ".local" / "share" / "quarscope-guard" / "bin" / CLI_NAME,
    ]
    for candidate in candidates:
        if candidate.is_file():
            return candidate.resolve()
    raise FileNotFoundError(
        "QuarScope Guard CLI not found. Set QUARSCOPE_GUARD_CLI to the path of "
        f"bin/{CLI_NAME} or install the quarscope-guard package on PATH."
    )


def _node_bin() -> str:
    configured = os.environ.get("QUARSCOPE_GUARD_NODE")
    if configured:
        return configured
    return shutil.which("node") or "node"


def _dumps(payload: dict[str, Any]) -> str:
    return json.dumps(payload, ensure_ascii=False)


def quarscope_guard(args: dict[str, Any], **_kwargs: Any) -> str:
    try:
        raw_sample = args.get("sample_ms")
        sample_ms = 2000 if raw_sample in (None, "") else int(raw_sample)
        if not 0 <= sample_ms <= 10000:
            raise ValueError("sample_ms must be between 0 and 10000")
        command = [_node_bin(), str(_cli_path()), "report", "--sample-ms", str(sample_ms)]
        root = args.get("root")
        if root is not None:
            root = str(root).strip()
            if root:
                command += ["--root", root]
        result = subprocess.run(
            command,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            timeout=30,
        )
        raw = (result.stdout or "").strip()
        if not raw:
            detail = (result.stderr or "").strip()[-800:]
            return _dumps({"ok": False, "error": f"quarscope-guard returned no output: {detail}"})
        try:
            payload = json.loads(raw)
        except ValueError:
            return _dumps({"ok": False, "error": f"quarscope-guard returned invalid JSON: {raw[-800:]}"})
        return _dumps(payload)
    except Exception as error:
        return _dumps({"ok": False, "error": f"{type(error).__name__}: {error}"})
