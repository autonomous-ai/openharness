"""The end-to-end shards are planned from cli/ci-e2e-durations.json; this refreshes it from passing runs' summaries."""
import importlib.util
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

SCRIPT = Path(__file__).resolve().parents[1] / "cli-e2e-durations.py"
spec = importlib.util.spec_from_file_location("cli_e2e_durations", SCRIPT)
tool = importlib.util.module_from_spec(spec)
spec.loader.exec_module(tool)

RUNS = "https://github.com/autonomous-ai/openharness/actions/runs/"
CURRENT = {
    "schema": 1,
    "source": "Local end-to-end runs on a Mac.",
    "description": "Scheduling hints only. Files without a hint cost the default.",
    "defaultDurationMs": 60000,
    "durationMs": {"e2e/gone.e2e.ts": 5000},
}


def summary(durations, suite="e2e", status="passed"):
    """A cli-e2e-summary.json as verify-cli-test-shards.py writes it, with what this reads."""
    return {"schema": 1, "suite": suite, "status": status, "files": len(durations), "durations_ms": durations}


class E2eDurationRefreshTests(unittest.TestCase):
    def test_takes_each_files_longest_time_rounded_up_and_leaves_out_files_under_a_second(self):
        document = tool.durations_document({
            "1": summary({"e2e/a.e2e.ts": 120_000, "e2e/b.e2e.ts": 999, "e2e/c.e2e.ts": 4_000}),
            "2": summary({"e2e/a.e2e.ts": 130_001, "e2e/b.e2e.ts": 900, "e2e/sub/d.e2e.ts": 1_000}),
        }, CURRENT)
        self.assertEqual(document["durationMs"], {"e2e/a.e2e.ts": 130_100, "e2e/c.e2e.ts": 4_000,
                                                  "e2e/sub/d.e2e.ts": 1_000})

    def test_keeps_the_files_schema_default_and_description_and_records_the_runs(self):
        document = tool.durations_document({"1": summary({"e2e/a.e2e.ts": 2_000}),
                                            "2": summary({"e2e/a.e2e.ts": 3_000})}, CURRENT)
        self.assertEqual(document, {
            "schema": 1, "sourceRuns": [RUNS + "1", RUNS + "2"], "description": CURRENT["description"],
            "defaultDurationMs": 60000, "durationMs": {"e2e/a.e2e.ts": 3_000},
        })

    def test_refuses_a_summary_that_is_not_a_passing_end_to_end_run(self):
        for bad in (summary({"e2e/a.e2e.ts": 2_000}, suite="unit"), summary({"e2e/a.e2e.ts": 2_000}, status="failed"),
                    summary({"src/a.spec.ts": 2_000}), summary({"e2e/../a.e2e.ts": 2_000}),
                    summary({"e2e/a.e2e.ts": "2000"}), summary({})):
            with self.subTest(summary=bad), self.assertRaises(ValueError):
                tool.durations_document({"1": bad}, CURRENT)

    def test_the_command_writes_the_hints_file_from_run_summary_pairs(self):
        with tempfile.TemporaryDirectory() as folder:
            root = Path(folder)
            output = root / "ci-e2e-durations.json"
            output.write_text(json.dumps(CURRENT))
            for run, ms in (("11", 2_000), ("12", 2_500)):
                (root / f"{run}.json").write_text(json.dumps(summary({"e2e/a.e2e.ts": ms})))
            done = subprocess.run([sys.executable, "-I", str(SCRIPT), f"11={root / '11.json'}",
                                   f"12={root / '12.json'}", "--output", str(output)], capture_output=True, text=True,
                                  timeout=30)
            self.assertEqual(done.returncode, 0, done.stderr)
            written = json.loads(output.read_text())
            self.assertEqual(written["durationMs"], {"e2e/a.e2e.ts": 2_500})
            self.assertEqual(written["sourceRuns"], [RUNS + "11", RUNS + "12"])
            self.assertTrue(output.read_text().endswith("}\n"))
            bad = subprocess.run([sys.executable, "-I", str(SCRIPT), str(root / "11.json"), "--output", str(output)],
                                 capture_output=True, text=True, timeout=30)
            self.assertNotEqual(bad.returncode, 0)
            self.assertIn("RUN=SUMMARY", bad.stderr)


if __name__ == "__main__":
    unittest.main()
