"""release.yml, read from its text as test_desktop_release_workflow.py reads Desktop's: the CLI takes only the macOS
helper its job recorded, the Windows signing job signs only the terminal host's files the build recorded, and staging
takes only those the job before it recorded. The bash steps run here, on files made up for them."""
import hashlib
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from test_desktop_release_workflow import OWN_NAMES, READ_ONLY, dotted, expression, header, jobs, leg_outputs, run_step, steps

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
HOST = ("harness-pty.exe", "harness-launch.exe", "harness.exe", "conpty.dll", "OpenConsole.exe", "harness-serial.exe")
FILES = [f"harness-pty-windows-{arch}/{file}" for arch in ("x64", "arm64") for file in HOST]
AGAIN = "start a new run; a release goes out as the next version"


def recorded(files):
    return " ".join(f"{name}={dotted(hashlib.sha256(data.encode()).hexdigest())}" for name, data in files.items())


class CliReleaseWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.release = jobs((WORKFLOWS / "release.yml").read_text())
        cls.windows = (WORKFLOWS / "windows.yml").read_text()

    def step(self, job, text):
        """The index of the one step of job that holds text."""
        found = [index for index, step in enumerate(steps(job)) if text in step]
        self.assertEqual(len(found), 1, f"steps holding {text!r}: {len(found)}")
        return found[0]

    def always(self, step):
        """step runs whenever its job gets to it, and its failure ends the job."""
        # A step's first key stands at its start, the others under it.
        self.assertNotRegex(step, r"(?m)^(?:        )?(?:if|continue-on-error): ")

    def run_on(self, step, files, under=".pty", **env):
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "scripts").symlink_to(ROOT / "scripts")
            for name, data in files.items():
                file = Path(folder, under, name)
                file.parent.mkdir(parents=True, exist_ok=True)
                file.write_text(data)
            return run_step(step, folder, **env)

    def test_a_failed_job_never_counts_as_done(self):
        for name in ("process-images", "publish", "pty-build", "pty-sign", "windows-staging"):
            with self.subTest(job=name):
                self.assertNotIn("    continue-on-error: ", self.release[name].split("\n    steps:\n")[0])

    def test_the_jobs_that_only_build_or_read_may_only_read(self):
        for name in ("version", "process-images"):
            with self.subTest(job=name):
                self.assertRegex(self.release[name], READ_ONLY)

    def test_windows_checks_the_script_out_as_bash_reads_it(self):
        lines = (ROOT / ".gitattributes").read_text().splitlines()
        self.assertIn("scripts/check-recorded.sh text eol=lf", lines)

    def test_the_manifest_to_write_is_one_plain_file_name(self):
        job = self.release["version"]
        step = steps(job)[self.step(job, "id: resolve")]
        product = "harness/cli/metadata.json"
        for given, written, staging in (
                ("", product, "harness/staging"), (product, product, "harness/staging"),
                ("harness/cli/metadata-test.json", "harness/cli/metadata-test.json", "harness/staging-dry-run"),
                ("harness/cli/a.json\nversion=1.0.0", None, None), ("harness/cli/../a.json", None, None),
                ("harness/desktop/metadata.json", None, None), ("harness/cli/metadata", None, None)):
            with self.subTest(given=given), tempfile.TemporaryDirectory() as folder:
                done, output = run_step(step, folder, REF_NAME="main", INPUT_VERSION="1.5.4", INPUT_METADATA_PATH=given,
                                        GITHUB_STEP_SUMMARY=os.devnull)
                if written is None:
                    self.assertNotEqual(done.returncode, 0)
                    self.assertEqual(output, "")
                    self.assertIn("::error::metadata_path", done.stdout)
                else:
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertEqual(output, f"version=1.5.4\nmetadata_path={written}\nstaging_prefix={staging}\n")

    def test_a_release_uses_nothing_an_earlier_run_kept(self):
        # The local actions it uses: test_desktop_release_workflow.py.
        called = {"inputs.release": True}
        for workflow in ("release.yml", "windows.yml"):
            for name, job in jobs((WORKFLOWS / workflow).read_text()).items():
                never = "\n    steps:\n" not in job or "\n    if: ${{ !inputs.release }}\n" in f"\n{header(job)}\n"
                for step in () if never else steps(job):
                    with self.subTest(workflow=workflow, job=name, step=step.split("\n", 1)[0]):
                        skipped = re.search(r"(?m)^        if: \$\{\{ (!inputs\.release) \}\}$", step)
                        if "uses: actions/cache" in step or "uses: Swatinem/rust-cache@" in step:
                            self.assertTrue(skipped)
                        for kept in () if skipped else re.findall(r"(?m)^          cache: (.+)$", step):
                            self.assertRegex(kept, r"^\$\{\{ .+ \}\}$")
                            self.assertEqual(expression(kept[3:-2], called), "")

    def test_the_cli_takes_only_the_macos_helper_its_job_recorded(self):
        job = self.release["process-images"]
        self.assertIn("    outputs:\n      recorded: ${{ steps.record.outputs.recorded }}", header(job))
        record = self.step(job, "id: record\n")
        self.assertLess(self.step(job, "build-process-images.py --output"), record)
        self.assertEqual(record + 1, self.step(job, "uses: actions/upload-artifact@"))
        self.always(steps(job)[record])
        files = {"process-images.json": "the helper"}
        with tempfile.TemporaryDirectory() as temp:
            Path(temp, "process-images.json").write_text("the helper")
            done, output = run_step(steps(job)[record], temp, RUNNER_TEMP=temp)
        self.assertEqual((done.returncode, output), (0, f"recorded={recorded(files)}\n"), done.stderr)
        job = self.release["publish"]
        compare = self.step(job, "name: Check the file is the one process-images recorded\n")
        self.assertEqual(compare, self.step(job, "uses: actions/download-artifact@") + 1)
        self.assertLess(compare, self.step(job, "run: npm ci\n"))
        self.assertLess(compare, self.step(job, "uses: google-github-actions/auth@"))
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.process-images.outputs.recorded }}\n", step)
        self.compares(step, files, "process-images", "uploaded", under=".process-images")

    def test_the_host_is_the_files_the_publish_script_and_the_installer_take(self):
        self.assertIn(f"FILES=({' '.join(HOST)})\n", (ROOT / "cli/scripts/publish-pty-payload.sh").read_text())
        self.assertIn("$HarnessPtyFiles = @({})\n".format(", ".join(f"'{file}'" for file in HOST)),
                      (ROOT / "cli/scripts/install.ps1").read_text().replace("\r\n", "\n"))

    def test_the_build_records_each_file_under_its_architectures_name(self):
        job = jobs(self.windows)["windows-pty"]
        self.assertEqual(leg_outputs(job, "record"), OWN_NAMES)
        # release.yml calls this workflow, so its caller reads them as the workflow's own outputs.
        called = self.windows.split("\n  workflow_call:\n", 1)[1].split("\npermissions:\n", 1)[0]
        for arch in ("x64", "arm64"):
            self.assertRegex(called, rf"(?m)^      {arch}:\n(?:        description: .+\n)?"
                                     rf"        value: \$\{{\{{ jobs\.windows-pty\.outputs\.{arch} \}}\}}$")
        record = self.step(job, "id: record\n")
        self.assertEqual(record, self.step(job, "name: Collect the payload\n") + 1)
        upload = steps(job)[record + 1]
        self.assertTrue(upload.startswith("uses: actions/upload-artifact@"), upload)
        self.assertIn("          path: payload/\n", upload)
        step = steps(job)[record]
        self.always(step)
        self.assertIn("foreach ($file in {})".format(", ".join(f"'{file}'" for file in HOST)), step)
        self.assertIn('"${{ matrix.artifact }}/$file=$sha"', step)
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", step)
        self.assertIn('-Value "${{ matrix.arch }}=$($recorded -join \' \')" -Encoding utf8NoBOM\n', step)

    def test_pty_sign_signs_only_the_files_the_build_recorded(self):
        job = self.release["pty-sign"]
        compare = self.step(job, "name: Check the files are the ones pty-build recorded\n")
        self.assertEqual(compare, self.step(job, "uses: actions/download-artifact@") + 1)
        self.assertLess(compare, self.step(job, "uses: ./.github/actions/windows-signing"))
        self.assertIn("            /scripts/check-recorded.sh\n", job)
        step = steps(job)[compare]
        self.assertIn("        shell: bash\n", step)
        self.assertIn("RECORDED: ${{ needs.pty-build.outputs.x64 }} ${{ needs.pty-build.outputs.arm64 }}\n", step)
        files = {name: f"the bytes of {name}" for name in FILES}
        self.compares(step, files, "pty-build", "signed")
        # The signing action signs every program it finds: a file more stops it before.
        for more in ("harness-pty-windows-x64/other.exe", "harness-pty-windows-other/harness.exe", "other.dll"):
            with self.subTest(more=more):
                done, _ = self.run_on(step, {**files, more: more}, RECORDED=recorded(files))
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn("::error::The artifacts hold a file pty-build did not record; nothing was signed: "
                              f"{AGAIN}\n", done.stdout)

    def test_pty_sign_records_the_files_after_it_signed_them(self):
        job = self.release["pty-sign"]
        self.assertIn("    outputs:\n      signed: ${{ steps.record.outputs.signed }}", header(job))
        record = self.step(job, "id: record\n")
        self.assertEqual(record, self.step(job, "uses: ./.github/actions/windows-signing") + 1)
        # Nothing but the two hand-overs comes after it.
        after = steps(job)[record + 1:]
        self.assertEqual([step.split("@")[0] for step in after], ["uses: actions/upload-artifact"] * 2)
        self.assertIn("        shell: bash\n", steps(job)[record])
        self.always(steps(job)[record])
        signed = {name: f"signed {name}" for name in FILES}
        done, output = self.run_on(steps(job)[record], signed)
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(output, f"signed={recorded(signed)}\n")

    def test_staging_takes_only_the_files_the_job_before_it_recorded(self):
        job = self.release["windows-staging"]
        compare = self.step(job, "name: Check the files are the ones the job before recorded\n")
        self.assertEqual(compare, self.step(job, "uses: actions/download-artifact@") + 1)
        self.assertLess(compare, self.step(job, "uses: google-github-actions/auth@"))
        step = steps(job)[compare]
        given = dict(re.findall(r"(?m)^          (\w+): \$\{\{ (.+) \}\}$", step))
        built = {"needs.pty-build.outputs.x64": "x64=1", "needs.pty-build.outputs.arm64": "arm64=1"}
        for result, signed, expected in (("success", "x64=2 arm64=2", ("pty-sign", "x64=2 arm64=2")),
                                         # Signing off: the files go out as the build made them.
                                         ("skipped", None, ("pty-build", "x64=1 arm64=1")),
                                         # A signing job that handed on nothing: a missing sum.
                                         ("success", None, ("pty-sign", ""))):
            values = {**built, "needs.pty-sign.result": result, "needs.pty-sign.outputs.signed": signed}
            with self.subTest(result=result, signed=signed):
                self.assertEqual((expression(given["MAKER"], values), expression(given["RECORDED"], values) or ""),
                                 expected)
        for maker in ("pty-build", "pty-sign"):
            self.compares(step, {name: f"the bytes of {name}" for name in FILES}, maker, "uploaded", MAKER=maker)

    def compares(self, step, files, maker, done_to, **env):
        """step passes only the files maker recorded, and says of any other what to do."""
        self.always(step)
        right, names = recorded(files), list(files)
        done, output = self.run_on(step, files, RECORDED=right, **env)
        self.assertEqual((done.returncode, output), (0, ""), done.stdout + done.stderr)

        def refused(files, given, why):
            with self.subTest(maker=maker, why=why):
                done, _ = self.run_on(step, files, RECORDED=given, **env)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn(f"::error::{why}; nothing was {done_to}: {AGAIN}\n", done.stdout)

        for name in {names[0], names[-1]}:
            refused({**files, name: "another file"}, right, f"The files are not the ones {maker} recorded")
            refused({other: data for other, data in files.items() if other != name} | {"beside": ""}, right,
                    f"{name}, which {maker} recorded, is not there")
            refused(files, recorded({other: data for other, data in files.items() if other != name}) or " ",
                    f"{maker} handed on no sha256 of {name}")

    def test_the_check_refuses_an_empty_list_of_files(self):
        with tempfile.TemporaryDirectory() as folder:
            done = subprocess.run(["bash", str(ROOT / "scripts/check-recorded.sh"), "a-job", "signed", folder],
                                  env={**os.environ, "RECORDED": ""}, capture_output=True, text=True, timeout=30)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn(f"::error::The files are not the ones a-job recorded; nothing was signed: {AGAIN}\n", done.stdout)


if __name__ == "__main__":
    unittest.main()
