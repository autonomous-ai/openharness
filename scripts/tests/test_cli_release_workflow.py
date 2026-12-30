"""release.yml, read from its text as test_desktop_release_workflow.py reads Desktop's: the CLI takes only the macOS
helper its job recorded, publish uploads only the bundle its job recorded and compares what is served with it, the
Windows signing job signs only the terminal host's files the build recorded, and staging takes only those the job before
it recorded. The bash steps run here, on files made up for them."""
import hashlib
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

from test_desktop_release_workflow import (OWN_NAMES, READ_ONLY, code, dotted, expression, header, jobs, leg_outputs,
                                           needed, ran, run_step, steps)

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
HOST = ("harness-pty.exe", "harness-launch.exe", "harness.exe", "conpty.dll", "OpenConsole.exe", "harness-serial.exe")
BUNDLE = ("cli.js", "notify.mjs", "inbox.mjs")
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
        for name in ("process-images", "build-cli", "typecheck", "publish", "pty-build", "pty-sign", "windows-staging"):
            with self.subTest(job=name):
                self.assertNotIn("    continue-on-error: ", self.release[name].split("\n    steps:\n")[0])

    def test_the_jobs_that_only_build_or_read_may_only_read(self):
        for name in ("version", "process-images", "build-cli", "typecheck", "pty-signatures"):
            with self.subTest(job=name):
                self.assertRegex(self.release[name], READ_ONLY)

    def test_a_job_signs_in_only_by_its_own_permission(self):
        text = code((WORKFLOWS / "release.yml").read_text())
        self.assertIn("\npermissions:\n  contents: read\n\n", text)
        signing_in = {name for name, job in self.release.items()
                      if "google-github-actions/auth@" in job or "actions/windows-signing\n" in job}
        self.assertEqual(signing_in, {"preflight", "publish", "pty-sign", "windows-staging", "promote-pty"})
        for name, job in self.release.items():
            with self.subTest(job=name):
                # The whole block: a right more than these is seen too.
                given = re.findall(r"(?m)^    permissions:(.*)\n((?:      .+\n)*)", header(job) + "\n")
                expected = [("", "      contents: read\n      id-token: write\n" if name in signing_in else
                             "      contents: write\n" if name == "github-release" else "      contents: read\n")]
                # A called workflow names its own.
                self.assertEqual([(rest.strip(), re.sub(r" +#.*", "", block)) for rest, block in given],
                                 [] if name == "pty-build" else expected)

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
                                        PROMOTE_PTY="false", GITHUB_STEP_SUMMARY=os.devnull)
                if written is None:
                    self.assertNotEqual(done.returncode, 0)
                    self.assertEqual(output, "")
                    self.assertIn("::error::metadata_path", done.stdout)
                else:
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertEqual(output, f"version=1.5.4\nmetadata_path={written}\nstaging_prefix={staging}\n")

    def test_no_script_holds_a_workflow_expression(self):
        # GitHub writes an expression into the script before a shell reads it: a value comes through env instead.
        for name, job in self.release.items():
            for step in steps(job) if "\n    steps:\n" in job else ():
                with self.subTest(job=name, step=step.split("\n", 1)[0]):
                    self.assertNotIn("${{", "".join(re.split(r"(?:^|\n        )run: ", step)[1:]))

    def test_a_promotion_is_refused_for_another_manifest(self):
        job = self.release["version"]
        step = steps(job)[self.step(job, "id: resolve")]
        self.assertIn("          PROMOTE_PTY: ${{ inputs.promote_pty }}\n", step)
        # A pushed tag has no inputs: PROMOTE_PTY is empty.
        for promote, given, passes in (("true", "", True), ("true", "harness/cli/metadata.json", True),
                                       ("true", "harness/cli/metadata-test.json", False),
                                       ("false", "harness/cli/metadata-test.json", True), ("", "", True)):
            with self.subTest(promote=promote, given=given), tempfile.TemporaryDirectory() as folder:
                done, output = run_step(step, folder, REF_NAME="main", INPUT_VERSION="1.5.4", INPUT_METADATA_PATH=given,
                                        PROMOTE_PTY=promote, GITHUB_STEP_SUMMARY=os.devnull)
                self.assertEqual(done.returncode == 0, passes, done.stdout + done.stderr)
                if not passes:
                    self.assertEqual(output, "")
                    self.assertIn("::error::promote_pty", done.stdout)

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
        job = self.release["build-cli"]
        compare = self.step(job, "name: Check the file is the one process-images recorded\n")
        self.assertEqual(compare, self.step(job, "uses: actions/download-artifact@") + 1)
        self.assertLess(compare, self.step(job, "run: npm ci\n"))
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.process-images.outputs.recorded }}\n", step)
        self.compares(step, files, "process-images", "bundled", under=".process-images")

    def test_the_bundle_is_recorded_after_its_checks_and_handed_on_whole(self):
        job = self.release["build-cli"]
        self.assertEqual(needed(job), ["version", "process-images"])
        self.assertIn("    outputs:\n      recorded: ${{ steps.record.outputs.recorded }}", header(job))
        bundle = self.step(job, 'run: bash cli/scripts/bundle-cli.sh "$VERSION"\n')
        record = self.step(job, "id: record\n")
        self.assertEqual((bundle + 1, record + 1), (record, self.step(job, "uses: actions/upload-artifact@")))
        self.assertEqual(record + 2, len(steps(job)))
        self.always(steps(job)[bundle])
        self.always(steps(job)[record])
        upload = steps(job)[record + 1]
        self.assertIn("          path: |\n" + "".join(f"            cli/dist/{name}\n" for name in BUNDLE), upload)
        self.assertIn("          if-no-files-found: error\n", upload)
        files = {name: f"the bytes of {name}" for name in BUNDLE}
        done, output = self.run_on(steps(job)[record], files, under="cli/dist")
        self.assertEqual((done.returncode, output), (0, f"recorded={recorded(files)}\n"), done.stderr)
        # A file the bundle lacks is no empty sum handed on.
        done, output = self.run_on(steps(job)[record], {name: files[name] for name in BUNDLE[:2]}, under="cli/dist")
        self.assertNotEqual(done.returncode, 0)
        self.assertEqual(output, "")

    def test_publish_uploads_only_the_bundle_its_job_recorded(self):
        job = self.release["publish"]
        self.assertEqual(needed(job), ["version", "preflight", "build-cli", "typecheck"])
        compare = self.step(job, "name: Check the files are the ones build-cli recorded\n")
        self.assertEqual(compare, self.step(job, "uses: actions/download-artifact@") + 1)
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.build-cli.outputs.recorded }}\n", step)
        self.compares(step, {name: f"the bytes of {name}" for name in BUNDLE}, "build-cli", "uploaded", under="cli/dist")
        # It makes nothing and starts nothing of the bundle: these steps and no other, and only the download and the check
        # name its folder. upload-cli.sh is held to the same in test_release_uploads.py.
        self.assertEqual([re.split(r"@|\n", step)[0] for step in steps(job)],
                         ["uses: actions/checkout", "uses: actions/setup-node",
                          "name: Authenticate to GCP (workload identity federation)",
                          "uses: google-github-actions/setup-gcloud", "uses: actions/download-artifact",
                          "name: Check the files are the ones build-cli recorded", "name: Publish the CLI",
                          "name: Verify the published release against the bundle",
                          "name: Publish and verify the CLI installer"])
        self.assertEqual([index for index, step in enumerate(steps(job)) if "cli/dist" in step], [compare - 1, compare])
        self.assertEqual(step.split("\n        run: |\n", 1)[1].strip(),
                         f"bash scripts/check-recorded.sh build-cli uploaded cli/dist {' '.join(BUNDLE)}")
        for text in ("npm", "npx", "yarn", "child_process", "dist/"):
            with self.subTest(text=text):
                self.assertNotIn(text, "".join(steps(job)[compare + 1:]))
        # A dry run's manifest is the one it writes, and it leaves the installer people run alone.
        self.assertIn("      METADATA_PATH: ${{ needs.version.outputs.metadata_path }}\n", header(job) + "\n")
        self.assertEqual(job.count("METADATA_PATH:"), 1)
        installer = steps(job)[self.step(job, "name: Publish and verify the CLI installer\n")]
        self.assertIn("        if: needs.version.outputs.metadata_path == 'harness/cli/metadata.json'\n", installer)
        upload = self.step(job, 'run: bash cli/scripts/upload-cli.sh "$VERSION"\n')
        # Nothing runs between the check and the upload.
        self.assertEqual(upload, compare + 1)
        self.assertEqual(self.step(job, "name: Verify the published release"), upload + 1)
        self.assertLess(upload + 1, self.step(job, "name: Publish and verify the CLI installer\n"))

    def test_a_cli_whose_types_do_not_check_is_not_published(self):
        job = self.release["typecheck"]
        check = steps(job)[self.step(job, "run: npm run typecheck\n")]
        self.always(check)
        # A promotion's own two jobs: no other needs them.
        listed = {name: job for name, job in self.release.items() if name not in ("pty-signatures", "promote-pty")}
        values = {"inputs.promote_pty": False, "vars.WINDOWS_SIGNING": "required", "github.event_name": "push",
                  "github.ref": "refs/tags/v1.2.3_cli"}
        after = {"publish", "windows-staging", "github-release"}
        self.assertEqual(ran(listed, values), set(listed))
        for failed in ("build-cli", "typecheck", "process-images", "preflight"):
            with self.subTest(failed=failed):
                self.assertFalse(after & ran(listed, values, {failed}))
        # A promotion builds nothing.
        promoted = {**values, "inputs.promote_pty": True, "github.event_name": "workflow_dispatch"}
        self.assertFalse(({"build-cli", "typecheck", "pty-build"} | after) & ran(listed, promoted))

    def test_what_is_served_is_the_bundle_that_was_recorded(self):
        job = self.release["publish"]
        step = steps(job)[self.step(job, "name: Verify the published release")]
        self.always(step)
        self.assertIn("RECORDED: ${{ needs.build-cli.outputs.recorded }}\n", step)
        files = {name: f"the bytes of {name}" for name in BUNDLE}

        def entry(served, version="1.2.3"):
            return {"cli": {"version": version, **{
                name.split(".")[0]: {"url": f"https://served/{name}", "size": len(data),
                                     "sha256": hashlib.sha256(data.encode()).hexdigest()}
                for name, data in served.items()}}}

        def verify(served, manifest, given=recorded(files)):
            with tempfile.TemporaryDirectory() as folder:
                bin_ = Path(folder, "bin")
                bin_.mkdir()
                Path(folder, "manifest").write_text(json.dumps(manifest))
                Path(folder, "served.json").write_text(json.dumps(served))
                (bin_ / "curl").write_text('#!/bin/bash\nwhile [[ "$1" != -o ]]; do shift; done\n'
                                           f'cp "{folder}/manifest" "$2"\n')
                (bin_ / "curl").chmod(0o755)
                Path(folder, "fetch.cjs").write_text(
                    f"const served = require({json.dumps(folder + '/served.json')})\n"
                    "globalThis.fetch = async (url) => { const body = served[url.split('/').pop()]\n"
                    "  return { ok: body !== undefined, status: body === undefined ? 404 : 200,\n"
                    "           arrayBuffer: async () => new TextEncoder().encode(body).buffer } }\n")
                done, _ = run_step(step, folder, PATH=f"{bin_}{os.pathsep}{os.environ['PATH']}",
                                   NODE_OPTIONS=f"--require {folder}/fetch.cjs", VERSION="1.2.3", RECORDED=given,
                                   GCS_BUCKET="b", METADATA_PATH="harness/cli/metadata.json",
                                   GITHUB_STEP_SUMMARY=os.devnull)
                return done

        done = verify(files, entry(files))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        other = {**files, "notify.mjs": "other bytes"}
        for why, served, manifest, given, says in (
                # A manifest and a file that agree with each other, but are not what build-cli made.
                ("other bytes, named right", other, entry(other), recorded(files),
                 "notify.mjs: not the file build-cli recorded"),
                ("other bytes", other, entry(files), recorded(files), "notify: sha256"),
                ("a file not served", {name: files[name] for name in BUNDLE[1:]}, entry(files), recorded(files), "404"),
                ("another version", files, entry(files, "1.2.2"), recorded(files), "expected 1.2.3"),
                ("no sums handed on", files, entry(files), "", "build-cli handed on no sha256 of cli.js"),
                ("a sum missing", files, entry(files), recorded({name: files[name] for name in BUNDLE[:2]}),
                 "build-cli handed on no sha256 of inbox.mjs")):
            with self.subTest(why=why):
                done = verify(served, manifest, given)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertRegex(done.stderr, f"::error::.*{re.escape(says)}")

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
