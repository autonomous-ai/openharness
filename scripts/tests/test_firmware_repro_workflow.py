"""The nightly firmware reproducibility check (#5526): each device's firmware built twice from one commit, at two
checkout paths of different lengths, and the app images compared. Its shape is held here, and its two scripts run as
the runner runs them: the compare step's verdict line, and the report job's one issue, against a fake gh."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import textwrap
import unittest

from test_cli_e2e_workflow import jobs, steps
from test_codex_hook_trust import run_blocks
from test_pr_e2e_jobs import step

ROOT = Path(__file__).resolve().parents[2]
WORKFLOW = ROOT / ".github/workflows/firmware-repro.yml"
DEVICES = ("pro", "max", "dial")
TITLE = "Firmware builds are not reproducible"
RUN = "https://github.com/o/r/actions/runs/7"
SHA_A = "a" * 63 + "1"
SHA_B = "b" * 63 + "2"


def text():
    return WORKFLOW.read_text()


def workflow_jobs():
    # The `on:` block's triggers sit at the same depth as jobs, so only the text under `jobs:` holds jobs.
    return jobs(text().split("\njobs:\n", 1)[-1])


def header(job):
    """A job's keys before its steps, each line whole."""
    return job.split("\n    steps:\n", 1)[0] + "\n"


def runner_shell():
    """The workflow names bash for its steps, so the runner runs each with pipefail as well as -e."""
    if re.search(r"(?m)^defaults:\n  run:\n    shell: bash$", text()):
        return ["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c"]
    return ["bash", "-e", "-c"]


def script(job, name):
    found = step(workflow_jobs()[job], name)
    if found is None:
        raise AssertionError(f"{job} has no step named {name!r}")
    return textwrap.dedent(run_blocks(found)[0])


class ShapeTests(unittest.TestCase):
    def test_it_runs_nightly_and_by_hand_only(self):
        on = text().split("\non:\n", 1)[1].split("\n\n", 1)[0]
        self.assertEqual(re.findall(r"(?m)^  ([\w-]+):", on), ["schedule", "workflow_dispatch"])
        self.assertIn("    - cron: '47 6 * * *'\n", on)
        for absent in ("pull_request", "push:", "secrets."):
            self.assertNotIn(absent, text())

    def test_each_job_has_only_the_permissions_it_needs(self):
        self.assertIn("\npermissions: {}\n", text())
        self.assertEqual(list(workflow_jobs()), ["build", "report"])
        build, report = workflow_jobs()["build"], workflow_jobs()["report"]
        self.assertIn("    permissions:\n      contents: read\n", header(build))
        self.assertIn("    permissions:\n      issues: write\n", header(report))
        for name, job in (("build", build), ("report", report)):
            with self.subTest(job=name):
                self.assertEqual(len(re.findall(r"(?m)^      [a-z-]+: (?:read|write)$", header(job))), 1)
                self.assertRegex(header(job), r"(?m)^    timeout-minutes: \d+$")
        # Only the report job writes, and only an issue.
        for absent in (": write", "gh issue", "GH_TOKEN"):
            self.assertNotIn(absent, text().replace(report, ""))

    def test_the_report_runs_only_after_a_failed_nightly_and_checks_nothing_out(self):
        report = workflow_jobs()["report"]
        self.assertIn("    needs: build\n", report)
        self.assertIn("    if: ${{ failure() && github.event_name == 'schedule' }}\n", report)
        self.assertNotIn("actions/checkout", report)

    def test_the_container_is_pinned_by_digest(self):
        self.assertRegex(header(workflow_jobs()["build"]),
                         r"(?m)^    container: espressif/idf:v5\.5\.4@sha256:[0-9a-f]{64}$")

    def test_every_action_is_pinned_by_a_full_commit(self):
        uses = re.findall(r"(?m)^\s+(?:- )?uses: (.+)$", text())
        self.assertTrue(uses)
        for found in uses:
            with self.subTest(uses=found):
                self.assertRegex(found, r"^[\w-]+/[\w-]+@[0-9a-f]{40} # v\d+$")

    def test_the_three_devices_each_build_in_their_own_leg(self):
        build = header(workflow_jobs()["build"])
        self.assertIn("      fail-fast: false\n", build)
        self.assertIn(f"        device: [{', '.join(DEVICES)}]\n", build)
        self.assertIn("    runs-on: ubuntu-24.04\n", build)
        compiled = script("build", "Build both copies as a release does")
        for device, folder, image in (("pro", "devices/harness-pro/firmware", "harness_pro.bin"),
                                      ("max", "devices/harness-max/firmware", "harness_max.bin"),
                                      ("dial", "devices/harness-device/firmware", "interns_commander.bin")):
            with self.subTest(device=device):
                self.assertRegex(compiled, rf"(?m)^  {device}\) folder={re.escape(folder)}; image={re.escape(image)};")
        self.assertIn("-DIDF_TARGET=esp32s3", compiled)
        self.assertIn("python -m pip install pillow==12.1.1", compiled)

    def test_it_checks_out_twice_at_paths_of_different_lengths_and_builds_and_compares_both(self):
        build = workflow_jobs()["build"]
        checkouts = [s for s in steps(build) if "uses: actions/checkout@" in s]
        paths = [re.search(r"(?m)^\s+path: (\S+)$", s)[1] for s in checkouts]
        self.assertEqual(len(paths), 2)
        self.assertNotEqual(len(paths[0]), len(paths[1]))
        for checkout in checkouts:
            self.assertIn("persist-credentials: false\n", checkout)
        compiled = script("build", "Build both copies as a release does")
        self.assertIn('SOURCE_DATE_EPOCH="$(git -c safe.directory=\'*\' -C a log -1 --format=%ct)"', compiled)
        for path, side in zip(paths, ("a", "b")):
            self.assertRegex(compiled, rf"(?m)^build {re.escape(path)} {side}$")
        self.assertIn('here="$(realpath "$1/$folder")"', compiled)
        compare = step(build, "Compare the app images")
        self.assertIn("        if: always()\n", compare)
        self.assertIn("          BUILT: ${{ steps.build.outcome }}\n", compare)
        upload = next(s for s in steps(build) if "uses: actions/upload-artifact@" in s)
        for line in ("if: always()\n", "name: repro-${{ matrix.device }}\n", "path: repro.txt\n"):
            self.assertIn(line, upload)
        self.assertRegex(upload, r"retention-days: [1-7]\n")

    def test_values_reach_the_scripts_only_through_env(self):
        for name, job in workflow_jobs().items():
            for run in run_blocks(job):
                with self.subTest(job=name):
                    self.assertNotIn("${{", run)


class CompareTests(unittest.TestCase):
    def compare(self, built, a=None, b=None):
        with tempfile.TemporaryDirectory() as folder:
            images = Path(folder) / "images"
            images.mkdir()
            for name, content in (("a.bin", a), ("b.bin", b)):
                if content is not None:
                    (images / name).write_bytes(content)
            summary = Path(folder) / "summary.md"
            run = subprocess.run([*runner_shell(), script("build", "Compare the app images")], cwd=folder,
                                 capture_output=True, text=True, timeout=60,
                                 env={**os.environ, "DEVICE": "max", "BUILT": built,
                                      "GITHUB_STEP_SUMMARY": str(summary)})
            line = (Path(folder) / "repro.txt").read_text()
            self.assertEqual(summary.read_text(), line)
            return run, line

    def test_the_same_image_is_green(self):
        run, line = self.compare("success", b"image", b"image")
        self.assertEqual(run.returncode, 0, run.stderr)
        self.assertRegex(line, r"^max same [0-9a-f]{64}\n$")

    def test_different_images_are_red_with_both_shas(self):
        run, line = self.compare("success", b"image", b"image2")
        self.assertNotEqual(run.returncode, 0)
        self.assertRegex(line, r"^max differ ([0-9a-f]{64}) (?!\1)[0-9a-f]{64}\n$")

    def test_a_failed_build_is_red_and_still_named(self):
        for built, a, b in (("failure", b"image", b"image"), ("success", b"image", None), ("failure", None, None)):
            with self.subTest(built=built, a=a, b=b):
                run, line = self.compare(built, a, b)
                self.assertNotEqual(run.returncode, 0)
                self.assertEqual(line, "max build-failed\n")


class ReportTests(unittest.TestCase):
    def report(self, verdicts, issue=""):
        """Runs the report job's script as the runner does, with these artifact files ({folder: content}) and a gh that
        records each call and lists the given open issue; returns each call's arguments."""
        with tempfile.TemporaryDirectory() as folder:
            temp = Path(folder) / "temp"
            for name, content in verdicts.items():
                (temp / "repro" / name).mkdir(parents=True)
                (temp / "repro" / name / "repro.txt").write_text(content)
            calls = Path(folder) / "calls"
            calls.mkdir()
            bin_dir = Path(folder) / "bin"
            bin_dir.mkdir()
            gh = bin_dir / "gh"
            gh.write_text('#!/bin/sh\nprintf \'%s\\0\' "$@" > "$CALLS/$(ls "$CALLS" | wc -l | tr -d \' \')"\n'
                          'if [ "$1 $2" = "issue list" ]; then printf \'%s\\n\' "$FAKE_ISSUE"; fi\n')
            gh.chmod(0o755)
            run = subprocess.run([*runner_shell(), script("report", "Open or update the one issue")],
                                 cwd=folder, capture_output=True, text=True, timeout=60,
                                 env={**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "CALLS": str(calls),
                                      "FAKE_ISSUE": issue, "RUNNER_TEMP": str(temp), "RUN": RUN,
                                      "GITHUB_REPOSITORY": "o/r", "GH_TOKEN": "token"})
            self.assertEqual(run.returncode, 0, run.stderr)
            return [(calls / str(n)).read_text().split("\0")[:-1] for n in range(len(list(calls.iterdir())))]

    def body(self, call):
        return call[call.index("--body") + 1]

    def test_a_differ_line_opens_the_one_issue_with_both_shas(self):
        calls = self.report({"repro-pro": f"pro differ {SHA_A} {SHA_B}\n", "repro-max": f"max same {SHA_A}\n",
                             "repro-dial": "dial build-failed\n"})
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[0][:8], ["issue", "list", "--repo", "o/r", "--state", "open", "--author",
                                        "app/github-actions"])
        self.assertIn(f'map(select(.title == "{TITLE}"))[0].number // empty', calls[0])
        self.assertEqual(calls[1][:6], ["issue", "create", "--repo", "o/r", "--title", TITLE])
        body = self.body(calls[1])
        self.assertIn(f"- pro: differ, {SHA_A} and {SHA_B}\n", body)
        self.assertIn("- max: same\n", body)
        self.assertIn("- dial: did not build\n", body)
        self.assertIn(f"- The run: {RUN}", body)

    def test_an_open_issue_gets_a_comment_instead(self):
        calls = self.report({"repro-max": f"max differ {SHA_A} {SHA_B}\n"}, issue="42")
        self.assertEqual(len(calls), 2)
        self.assertEqual(calls[1][:5], ["issue", "comment", "42", "--repo", "o/r"])
        body = self.body(calls[1])
        self.assertIn(f"- max: differ, {SHA_A} and {SHA_B}\n", body)
        self.assertIn("- pro: no verdict\n", body)

    def test_anything_but_a_whole_known_line_reads_as_no_verdict(self):
        bad = "c" * 64
        for verdicts in ({"repro-pro": f"pro differ {bad[:63]} {SHA_B}\n"},
                         {"repro-pro": f"pro differ {bad.upper()} {SHA_B}\n"},
                         {"repro-pro": f"pro differ {bad} {SHA_B} extra\n"},
                         {"repro-pro": f"pro differ {bad}\n"},
                         {"repro-pro": f"pro same {bad} {SHA_B}\n"},
                         {"repro-pro": f"pro differ {bad} {SHA_B}\nmore\n"},
                         {"repro-pro": f"pro  differ {bad} {SHA_B}\n"},
                         {"repro-pro": f"max differ {bad} {SHA_B}\n"},
                         {"repro-pro": f"eye differ {bad} {SHA_B}\n"},
                         {"repro-eye": f"eye differ {bad} {SHA_B}\n"},
                         {"repro-pro": f"pro differ {bad} $(touch pwned)\n"}):
            with self.subTest(verdicts=verdicts):
                calls = self.report(verdicts)
                body = self.body(calls[-1])
                for device in DEVICES:
                    self.assertIn(f"- {device}: no verdict\n", body)
                for absent in (bad[:63], bad.upper(), "eye", "extra", "more", "pwned", "differ,"):
                    self.assertNotIn(absent, body)
                self.assertIn("did not finish", body)

    def test_no_artifact_at_all_still_opens_the_issue(self):
        calls = self.report({})
        self.assertEqual(calls[1][:2], ["issue", "create"])
        self.assertIn("- pro: no verdict\n", self.body(calls[1]))


if __name__ == "__main__":
    unittest.main()
