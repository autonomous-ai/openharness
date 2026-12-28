"""Run with python3 -B -m unittest discover -s scripts/chief. No GPU needed."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import patch

import worker


HERE = Path(__file__).parent
TRAIN, SCORE, FORGET = map(json.loads, (HERE / "smoke.jsonl").read_text().splitlines())
OTHER = "c" * 64
NEXT = "d" * 64


class Model:
    """A deterministic stand-in for CUDA, with real persistence across workers."""

    trained = []
    evaluated = []
    candidate = 1.0

    def __init__(self, path=None):
        self.weight = 0.0 if path is None else float((path / "weight").read_text())

    def fit(self, pairs, path):
        self.trained.append(pairs)
        self.weight = self.candidate

    def scores(self, rows):
        self.evaluated.append(rows)
        return [[self.weight if a == "Wait" else 0.0 for a in row["actions"]] for row in rows]

    def save(self, path):
        (path / "weight").write_text(str(self.weight))


class WorkerTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name) / "state"
        self.owner = self.root / TRAIN["owner"]
        self.worker = worker.Worker(self.root)
        self.run_command = self.worker.handle
        Model.trained, Model.evaluated, Model.candidate = [], [], 1.0
        fake = patch.object(worker, "Rewards", Model)
        fake.start()
        self.addCleanup(fake.stop)

    def test_smoke_chronology_restart_and_forget(self):
        result = self.run_command(TRAIN)
        self.assertTrue(result["ok"] and result["promoted"])
        self.assertEqual((result["accuracy"], result["baseline"]), (1.0, 0.5))
        self.assertEqual(Model.trained, [TRAIN["examples"][:-7]])
        expected = [e["prompt"] for e in TRAIN["examples"][-7:]]
        self.assertEqual([[r["prompt"] for r in rows] for rows in Model.evaluated], [expected, expected])
        for path in [self.root, self.owner]:
            self.assertEqual(path.stat().st_mode & 0o777, 0o700)
        self.assertNotIn(expected[0], b"".join(p.read_bytes() for p in self.owner.rglob("*") if p.is_file()).decode())
        self.assertTrue(self.run_command(TRAIN)["promoted"])
        self.assertEqual(len(Model.trained), 1)
        scores = {"ok": True, "scores": [[1.0, 0.0], [0.0, 1.0]]}
        self.assertEqual(worker.Worker(self.root).handle(SCORE), scores)
        self.assertEqual(self.run_command(SCORE), scores)
        self.assertFalse(self.run_command(dict(SCORE, owner=OTHER))["ok"])
        self.assertFalse(self.run_command(dict(SCORE, version=NEXT))["ok"])
        self.assertTrue(self.run_command(dict(TRAIN, owner=OTHER))["promoted"])
        for _ in range(2):
            self.assertEqual(self.run_command(FORGET), {"ok": True})
        self.assertFalse(self.owner.exists())
        self.assertFalse(self.run_command(SCORE)["ok"])
        self.assertEqual(self.run_command(dict(SCORE, owner=OTHER)), scores)

    def test_declined_and_failed_candidates_leave_previous_adapter(self):
        self.assertTrue(self.run_command(TRAIN)["promoted"])
        attempt = dict(TRAIN, version=NEXT)
        with patch.object(worker.os, "replace", side_effect=OSError("private input")):
            failure = self.run_command(attempt)
        self.assertFalse(failure["ok"])
        self.assertNotIn("private input", str(failure))
        self.assertTrue(self.run_command(SCORE)["ok"])
        declined = self.run_command(attempt)
        self.assertEqual(declined["baseline"], 1.0)
        self.assertFalse(declined["promoted"])
        self.assertFalse(self.run_command(attempt)["promoted"])
        self.assertEqual(len(Model.trained), 3)
        self.assertFalse(self.run_command(dict(SCORE, version=NEXT))["ok"])
        self.assertTrue(self.run_command(SCORE)["ok"])
        self.assertEqual(len(list(self.owner.rglob("weight"))), 1)

    def test_evaluates_saved_adapter_and_cleans_interrupted_writes(self):
        with patch.object(Model, "save", lambda self, path: (path / "weight").write_text("0")):
            result = self.run_command(TRAIN)
        self.assertFalse(result["promoted"])
        self.assertFalse(self.run_command(SCORE)["ok"])
        stale = self.owner / NEXT
        stale.mkdir()
        (stale / "partial").touch()
        self.assertTrue(self.run_command(dict(TRAIN, version=NEXT))["promoted"])
        self.assertFalse((stale / "partial").exists())
        self.assertTrue(self.run_command(dict(SCORE, version=NEXT))["ok"])

    def test_newest_vote_replaces_reversed_pair_without_holdout_overlap(self):
        pairs = TRAIN["examples"]
        first = pairs[0]
        changed = dict(first, chosen=first["rejected"], rejected=first["chosen"])
        train, held = worker.split(pairs + [changed])
        self.assertNotIn(first, train)
        self.assertEqual(held[-1], {"prompt": first["prompt"], "actions": ["Notify earlier", "Wait"]})

    def test_weak_or_nonfinite_reward_never_publishes(self):
        for weight in (0.0, -1.0, float("nan")):
            Model.candidate = weight
            result = self.run_command(dict(TRAIN, version=str(len(Model.trained)) * 64))
            self.assertFalse(result.get("promoted"))
            if weight != weight:
                self.assertFalse(result["ok"])
        self.assertFalse(list(self.owner.rglob("weight")))

    def test_only_explicit_distinct_comparisons_count(self):
        pair = TRAIN["examples"][0]
        for invalid in ({"prompt": "p"}, dict(pair, skipped=True), dict(pair, chosen=" "),
                        dict(pair, rejected=pair["chosen"]), dict(pair, prompt="x" * 241)):
            self.assertFalse(self.run_command(dict(TRAIN, examples=[invalid]))["ok"])
        for few in ([pair], [pair] * 128):
            result = self.run_command(dict(TRAIN, examples=few))
            self.assertTrue(result["ok"])
            self.assertFalse(result["promoted"])
        self.assertFalse(Model.trained)

    def test_reject_bad_shapes_paths_and_owner_symlink(self):
        for cmd in (None, [], {}, dict(FORGET, op="reset"), dict(FORGET, owner="../x"),
                    dict(TRAIN, owner=OTHER.upper()), dict(TRAIN, version="b" * 63),
                    dict(TRAIN, examples=TRAIN["examples"] * 5), dict(SCORE, rows=[]),
                    dict(SCORE, rows=[{"prompt": "p", "actions": []}]),
                    dict(SCORE, rows=SCORE["rows"] * 65), dict(FORGET, extra=True)):
            self.assertFalse(self.run_command(cmd)["ok"])
        self.root.mkdir(mode=0o700, exist_ok=True)
        target = self.root / OTHER
        target.mkdir(mode=0o700)
        self.owner.symlink_to(target)
        self.assertFalse(self.run_command(TRAIN)["ok"])
        self.assertFalse(self.run_command(FORGET)["ok"])
        self.assertTrue(target.exists())
        self.assertFalse(Model.trained)

    def test_line_protocol_recovers_without_echo_or_gpu_dependencies(self):
        lines = [b"private text", b"\xff", b"X" * (2**20 + 1),
                 json.dumps(SCORE).encode(), json.dumps(FORGET).encode()]
        run = subprocess.run([sys.executable, "-B", str(HERE / "worker.py")],
                             input=b"\n".join(lines), capture_output=True, check=True,
                             env=dict(os.environ, CHIEF_STATE_DIR=str(self.root)), timeout=10)
        self.assertEqual(run.stderr, b"")
        self.assertNotIn(b"private text", run.stdout)
        out = list(map(json.loads, run.stdout.splitlines()))
        self.assertEqual([r["ok"] for r in out], [False, False, False, False, True])
        self.assertEqual(out[3]["error"], "version_mismatch")


if __name__ == "__main__":
    unittest.main()
