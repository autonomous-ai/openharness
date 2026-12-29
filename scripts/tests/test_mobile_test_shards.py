"""mobile-checks runs the phone's tests in two shards. The files are split by the step's own command, run here as ci.yml
has it in a folder of made-up tests, with a stand-in for `flutter` that writes down what it was asked to run."""
from collections import Counter
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest

from test_desktop_release_workflow import header, jobs, steps

CI = Path(__file__).resolve().parents[2] / ".github/workflows/ci.yml"


class MobileShardTests(unittest.TestCase):
    def setUp(self):
        self.job = jobs(CI.read_text())["mobile-checks"]
        self.step, = [step for step in steps(self.job) if "name: Run mobile test shard\n" in step]
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        (self.root / "bin").mkdir()
        flutter = self.root / "bin/flutter"
        flutter.write_text('#!/bin/sh\nprintf "%s\\n" "$@" >> "$ASKED"\nexit "${EXIT:-0}"\n')
        flutter.chmod(0o755)

    def run_shard(self, shard, shards, exit_code=0):
        asked = self.root / f"asked-{shard}"
        script = textwrap.dedent(self.step.split("        run: |\n", 1)[1])
        env = {"PATH": f"{self.root / 'bin'}:{os.environ['PATH']}", "SHARD": str(shard), "SHARDS": str(shards),
               "ASKED": str(asked), "EXIT": str(exit_code)}
        # As GitHub starts a step with `shell: bash`.
        run = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script],
                             cwd=self.root / "mobile", env=env, capture_output=True, text=True)
        words = asked.read_text().splitlines() if asked.exists() else []
        return run.returncode, [word for word in words if word.startswith("test/")], words

    def write(self, count):
        names = [f"test/{'viewer/' if i % 3 else ''}case_{i}_test.dart" for i in range(count)]
        for name in [*names, "test/support/helper.dart", "test/flutter_test_config.dart", "lib/a_test.dart"]:
            path = self.root / "mobile" / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.touch()
        return names

    def test_two_shards_run_each_test_file_once(self):
        shards = [int(n) for n in re.search(r"shard: \[([0-9, ]+)\]", header(self.job))[1].split(",")]
        self.assertEqual(shards, [1, 2])
        for count in (7, 8, 405):
            with self.subTest(count=count):
                names = self.write(count)
                seen = Counter()
                sizes = []
                for shard in shards:
                    (self.root / f"asked-{shard}").unlink(missing_ok=True)
                    code, files, _ = self.run_shard(shard, len(shards))
                    self.assertEqual(code, 0)
                    seen.update(files)
                    sizes.append(len(files))
                self.assertEqual(seen, Counter(names))
                self.assertLessEqual(max(sizes) - min(sizes), 1)

    def test_a_name_with_a_space_or_a_quote_stays_one_file(self):
        self.write(0)
        names = ["test/a --name=zz_test.dart", "test/it's_test.dart"]
        for name in names:
            (self.root / "mobile" / name).parent.mkdir(parents=True, exist_ok=True)
            (self.root / "mobile" / name).touch()
        seen = []
        for shard in (1, 2):
            code, files, words = self.run_shard(shard, 2)
            self.assertEqual(code, 0)
            self.assertFalse([word for word in words if word.startswith("--name")])
            seen += files
        self.assertEqual(sorted(seen), names)

    def test_a_failing_test_fails_the_shard(self):
        self.write(4)
        self.assertNotEqual(self.run_shard(1, 2, exit_code=1)[0], 0)

    def test_no_test_file_fails_the_shard(self):
        # `flutter test` with no file named runs them all.
        (self.root / "mobile/test").mkdir(parents=True)
        code, _, words = self.run_shard(1, 2)
        self.assertNotEqual(code, 0)
        self.assertEqual(words, [])

    def test_the_total_is_the_matrix_and_the_limit_stays(self):
        # A total above the shards would leave files unrun with every job green; a second axis would raise it so.
        matrix = re.search(r"(?m)^      matrix:\n((?:        .*\n)+)", self.job)[1]
        self.assertEqual([line.strip() for line in matrix.splitlines()], ["shard: [1, 2]"])
        self.assertIn("          SHARD: ${{ matrix.shard }}\n          SHARDS: ${{ strategy.job-total }}\n", self.step)
        self.assertIn("        shell: bash\n", self.step)
        self.assertIn("    timeout-minutes: 15\n", header(self.job))
        self.assertIn("-mobile-checks-${{ strategy.job-index }}\n", header(self.job))
        self.assertIn("      fail-fast: false\n", header(self.job))


if __name__ == "__main__":
    unittest.main()
