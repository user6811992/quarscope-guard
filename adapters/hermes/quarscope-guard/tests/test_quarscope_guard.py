import json
import sys
import unittest
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

import schemas  # noqa: E402
import tools  # noqa: E402


class QuarScopeGuardTest(unittest.TestCase):
    def test_schema_defaults(self) -> None:
        schema = schemas.QUARSCOPE_GUARD["parameters"]
        self.assertFalse(schema["additionalProperties"])
        self.assertEqual(schema["properties"]["sample_ms"]["default"], 2000)
        self.assertEqual(schemas.QUARSCOPE_GUARD["name"], "quarscope_guard")

    def test_missing_cli(self) -> None:
        with mock.patch.object(tools, "_cli_path", side_effect=FileNotFoundError("missing")):
            result = json.loads(tools.quarscope_guard({}))
        self.assertFalse(result["ok"])
        self.assertIn("missing", result["error"])

    def test_calls_cli_and_parses_json(self) -> None:
        completed = mock.Mock(stdout='{"ok": true, "status": "ok"}', stderr="")
        with mock.patch.object(tools, "_cli_path", return_value=Path("quarscope-guard.mjs")):
            with mock.patch.object(tools, "_node_bin", return_value="node"):
                with mock.patch.object(tools.subprocess, "run", return_value=completed) as run:
                    result = json.loads(
                        tools.quarscope_guard({"root": "/tmp/data", "sample_ms": 100})
                    )
        self.assertTrue(result["ok"])
        command = run.call_args[0][0]
        self.assertEqual(command[:4], ["node", "quarscope-guard.mjs", "report", "--sample-ms"])
        self.assertIn("--root", command)
        self.assertIn("/tmp/data", command)
        self.assertEqual(command[command.index("--sample-ms") + 1], "100")

    def test_rejects_bad_sample_ms(self) -> None:
        result = json.loads(tools.quarscope_guard({"sample_ms": 100000}))
        self.assertFalse(result["ok"])
        self.assertIn("sample_ms", result["error"])

    def test_repo_checkout_has_cli(self) -> None:
        self.assertTrue(tools._cli_path().is_file())


if __name__ == "__main__":
    unittest.main()
