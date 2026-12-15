"""release-desktop.yml, read from its text as device-app/scripts/test_release_workflow.py reads release-device.yml:
which jobs run build code, which one holds the Tauri key and which ones hold the bucket. Nothing runs."""
from pathlib import Path
import re
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
KEY = {"TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"}
# The workflow grants every job id-token: write, from which build code could mint the token the GCP federation accepts.
READ_ONLY = r"(?m)^    permissions:\n      contents: read\n    \S"


def code(text):
    """text without its comment lines, so a comment's words are never taken for the workflow's."""
    return "".join(line for line in text.splitlines(keepends=True) if not line.lstrip().startswith("#"))


def jobs(text):
    """Each job's lines under `jobs:`, comments left out."""
    body = text.split("\njobs:\n", 1)[1]
    return {name: code(job) for name, job in re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", body)}


def header(job):
    """What a job sets before its steps: every step sees it."""
    return job.split("\n    steps:\n", 1)[0]


def steps(job):
    return re.split(r"(?m)^      - ", job.split("\n    steps:\n", 1)[1])[1:]


def needs(job):
    return set(re.search(r"(?m)^    needs: \[(.+)\]$", job).group(1).split(", "))


def checkout(job):
    """The paths a job's sparse checkout lists."""
    listed = re.search(r"(?m)^          sparse-checkout: \|\n((?:            .+\n)+)", job).group(1)
    return {line.strip().lstrip("/") for line in listed.splitlines()}


def modules(path):
    """path and the repository modules it loads, and theirs in turn, in each way the release scripts load one."""
    loaded, pending = set(), [Path(path)]
    while pending:
        path = pending.pop()
        if path.as_posix() in loaded:
            continue
        loaded.add(path.as_posix())
        text = (ROOT / path).read_text()
        pending += [path.parent / name for name in re.findall(r"""with_name\(['"]([\w-]+\.py)['"]\)""", text)]
        pending += [path.parent / f"{name}.py" for name in re.findall(r"""\bsibling\(['"]([\w-]+)['"]\)""", text)]
        pending += [Path(name) for name in re.findall(r"""ROOT / ['"]([\w/-]+\.py)['"]""", text)]
        # A module beside the script, imported the plain way, loads from there; `import a, b as c` loads each name.
        names = re.findall(r"(?m)^\s*from (\w+)", text)
        names += [part.split()[0] for listed in re.findall(r"(?m)^\s*import ([\w ,]+)", text)
                  for part in listed.split(",") if part.strip()]
        pending += [path.parent / f"{name}.py" for name in names if (ROOT / path.parent / f"{name}.py").is_file()]
    return loaded


class ReleaseDesktopWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.jobs = jobs((ROOT / ".github/workflows/release-desktop.yml").read_text())

    def job(self, name):
        if name not in self.jobs:
            self.fail(f"release-desktop.yml has no {name} job")
        return self.jobs[name]

    def step(self, job, text):
        """The index of the one step of job that holds text."""
        found = [index for index, step in enumerate(steps(job)) if text in step]
        self.assertEqual(len(found), 1, f"steps holding {text!r}: {len(found)}")
        return found[0]

    def test_build_linux_runs_build_code_with_no_secret_no_gcp_and_no_token(self):
        job = self.job("build-linux")
        for text in ("secrets.", "google-github-actions/auth", "setup-gcloud", "gcloud", "TAURI_SIGNING", "id-token"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        self.assertRegex(job, READ_ONLY)
        self.step(job, 'bash scripts/package-desktop-linux.sh "$VERSION"')
        upload = steps(job)[self.step(job, "actions/upload-artifact@")]
        self.assertIn("name: desktop-linux-${{ matrix.arch }}\n", upload)
        self.assertIn("path: desktop/build/linux-release/\n", upload)

    def test_build_linux_checks_out_the_apt_installer_it_runs(self):
        job = self.job("build-linux")
        self.step(job, "bash ../scripts/apt-install.sh ")
        self.assertIn("scripts/apt-install.sh", checkout(job))

    def test_build_linux_runs_appimagetool_only_when_its_pinned_sha256_matches(self):
        # What appimagetool packages gets Harness's signature, so the tool is pinned by its bytes, not only its tag.
        job = self.job("build-linux")
        download = steps(job)[self.step(job, "appimagetool-${APPIMAGE_ARCH}.AppImage")]
        self.assertIn("APPIMAGE_ARCH: ${{ matrix.arch == 'arm64' && 'aarch64' || 'x86_64' }}\n", download)
        sums = re.search(r"APPIMAGETOOL_SHA256: \$\{\{ matrix\.arch == 'arm64' && '([0-9a-f]{64})' \|\| '([0-9a-f]{64})' \}\}\n",
                         download)
        self.assertIsNotNone(sums, "a pinned sha256 for each architecture")
        self.assertNotEqual(sums.group(1), sums.group(2))
        check = download.find('"$APPIMAGETOOL_SHA256  $RUNNER_TEMP/appimagetool" | sha256sum --check --strict')
        self.assertGreater(check, download.find("curl -fL"))
        self.assertLess(check, download.find("chmod +x"))

    def test_sign_linux_holds_the_key_and_runs_no_build_code(self):
        job = self.job("sign-linux")
        self.assertRegex(job, r"(?m)^    needs: \[version, build-linux\]$")
        self.assertRegex(job, READ_ONLY)
        # The signer's script and installer, the check, and the key the check trusts: nothing a build reads.
        self.assertIn("          sparse-checkout: |\n"
                      "            /desktop/scripts/sign-desktop-linux.sh\n"
                      "            /scripts/verify-desktop-release.py\n"
                      "            /device-app/scripts/release-setup.sh\n"
                      "            /device-app/src-tauri/tauri.conf.json\n"
                      "          sparse-checkout-cone-mode: false\n", job)
        order = [self.step(job, text) for text in (
            "release-setup.sh minisign", "actions/download-artifact@", 'sign-desktop-linux.sh "$VERSION"',
            '--signed', "actions/upload-artifact@")]
        self.assertEqual(order, sorted(set(order)))
        named = steps(job)
        sign, check, upload = order[2], order[3], order[4]
        self.assertNotIn("secrets.", header(job))
        holders = [index for index, step in enumerate(named) if "secrets." in step or "TAURI_SIGNING" in step]
        self.assertEqual(holders, [sign])
        self.assertEqual(set(re.findall(r"secrets\.(\w+)", named[sign])), KEY)
        for name in ("Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage", "Harness-linux-x64.AppImage",
                     "Harness-linux-arm64.AppImage"):
            with self.subTest(checked=name):
                self.assertIn(name, named[check])
        self.assertIn("verify-desktop-release.py", named[check])
        self.assertIn("name: desktop-linux-signatures\n", named[upload])
        self.assertIn("overwrite: true\n", named[upload])
        for text in ("flutter", "appimagetool", "google-github-actions/auth", "gcloud"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        self.assertNotRegex(job, r"\bapt(-get)?\b")

    def test_upload_linux_holds_gcp_and_no_key(self):
        job = self.job("upload-linux")
        self.assertRegex(job, r"(?m)^    needs: \[version, build-linux, sign-linux\]$")
        self.step(job, "uses: google-github-actions/auth@")
        download = steps(job)[self.step(job, "actions/download-artifact@")]
        self.assertIn("pattern: desktop-linux-*\n", download)
        self.assertIn("merge-multiple: true\n", download)
        upload = self.step(job, 'upload-desktop-linux.sh "$VERSION"')
        self.assertLess(self.step(job, "uses: ./.github/actions/setup-gcloud"), upload)
        self.assertNotIn("TAURI_SIGNING", job)

    def test_upload_linux_uploads_only_appimages_their_signatures_verify(self):
        # The merged download holds build-linux's artifact too, made by build code: sign-linux's check is repeated on the
        # very files that go up.
        job = self.job("upload-linux")
        check = self.step(job, "--signed")
        self.assertIn('python3 -I scripts/verify-desktop-release.py "$VERSION"', steps(job)[check])
        for name in ("Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage", "Harness-linux-x64.AppImage",
                     "Harness-linux-arm64.AppImage"):
            with self.subTest(checked=name):
                self.assertIn(f"linux-release/{name}", steps(job)[check])
        self.assertLess(self.step(job, "actions/download-artifact@"), check)
        self.assertLess(check, self.step(job, 'upload-desktop-linux.sh "$VERSION"'))
        # The check and the key it trusts, the one the apps pin.
        self.assertLessEqual({"scripts/verify-desktop-release.py", "device-app/src-tauri/tauri.conf.json"}, checkout(job))

    def test_build_windows_runs_build_code_with_no_token(self):
        job = self.job("build-windows")
        self.assertRegex(job, READ_ONLY)
        for text in ("secrets.", "google-github-actions/auth", "setup-gcloud"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)

    def test_one_switch_marks_the_bridge_and_every_tool_that_builds_signs_uploads_or_publishes_hears_it(self):
        text = (ROOT / ".github/workflows/release-desktop.yml").read_text()
        # This release is the bridge (RELEASE.md, "Tim: the bridge release"); the release after it removes the line.
        self.assertRegex(code(text.split("\njobs:\n", 1)[0]), r"(?m)^  DESKTOP_BRIDGE: --bridge$")
        # A value other than --bridge or nothing stops the run before anything builds.
        version = steps(self.job("version"))[self.step(self.job("version"), "DESKTOP_BRIDGE")]
        self.assertIn('if [[ -n "${DESKTOP_BRIDGE:-}" && "$DESKTOP_BRIDGE" != --bridge ]]', version)
        for job, tool in (("preflight", "python3 -I scripts/publish-desktop-manifest.py"),
                          ("preflight", "desktop-release-candidate.py reuse"),
                          ("build-macos", "build-macos-variants.py"), ("build-linux", "package-desktop-linux.sh"),
                          ("sign-linux", "bash desktop/scripts/sign-desktop-linux.sh"),
                          ("upload-linux", "bash desktop/scripts/upload-desktop-linux.sh"),
                          ("upload-windows", "bash desktop/scripts/upload-desktop-windows.sh"),
                          ("publish", "python3 -I scripts/publish-desktop-manifest.py"),
                          ("publish", "--receipt desktop-release-verification.json"),
                          ("candidate", "desktop-release-candidate.py seal")):
            with self.subTest(job=job, tool=tool):
                step = steps(self.job(job))[self.step(self.job(job), tool)]
                self.assertIn("${DESKTOP_BRIDGE:-}", step)

    def test_the_bridges_preflight_asks_for_a_passed_update_pair_of_the_release_commit(self):
        job = self.job("preflight")
        check = steps(job)[self.step(job, "--check-only")]
        # The bridge's publication needs the pair; a candidate, which writes no live key, asks for none.
        self.assertIn('if [[ "$PREPARE_ONLY" == true ]]; then args+=(--candidate); '
                      'else args+=(--update-pair "$GITHUB_SHA"); fi', check)
        self.assertIn("PREPARE_ONLY: ${{ inputs.prepare_only }}\n", check)
        self.assertIn("GH_TOKEN: ${{ github.token }}\n", check)
        # The token reads runs: the workflow grants actions: read, and the job narrows nothing.
        text = (ROOT / ".github/workflows/release-desktop.yml").read_text()
        self.assertRegex(text.split("\njobs:\n", 1)[0], r"(?m)^permissions:\n(?:  .*\n)*  actions: read\b")
        self.assertNotIn("\n    permissions:", header(job))

    def test_upload_windows_checks_out_every_script_its_upload_runs(self):
        # The bridge's rename runs there from a sparse checkout: a file left out fails it with "can't open file".
        upload = (ROOT / "desktop/scripts/upload-desktop-windows.sh").read_text()
        ran = {f"desktop/scripts/{name}" for name in re.findall(r'"\$REPO/desktop/scripts/([\w.-]+)"', upload)}
        self.assertIn("desktop/scripts/harness_shaped_zip.py", ran)
        self.assertLessEqual(ran, checkout(self.job("upload-windows")))

    def test_build_windows_names_tims_files_and_signing_keeps_them(self):
        build = self.job("build-windows")
        self.assertIn("-Destination 'windows-release/Tim-windows-${{ matrix.arch }}.zip'", build)
        self.assertIn("-Destination '../windows-release/Tim-install.exe'", build)
        sign = self.job("sign-windows")
        self.assertIn('"windows-release/desktop-windows-$arch/Tim-windows-$arch.zip"', sign)
        self.assertNotIn("Harness-windows", sign)
        self.assertNotIn("harness-install.exe", sign)

    def test_the_release_notes_list_tims_files_and_the_bridges_say_what_moves(self):
        release = steps(self.job("github-release"))[self.step(self.job("github-release"), "| Windows x64 |")]
        for name in ("Tim-macos-arm64.dmg", "Tim-macos.dmg", "Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage",
                     "Tim-install.exe", "Tim-windows-x64.zip", "Tim-windows-arm64.zip"):
            with self.subTest(name=name):
                self.assertIn(f"[{name}](${{base}}/{name})", release)
        self.assertNotRegex(release, r"\[(Harness-|harness-install)")
        self.assertIn('if [ -n "${DESKTOP_BRIDGE:-}" ]; then', release)
        # The move repoints a shortcut or pin to the old Harness.exe (pty/src/desktop/legacy.rs); Windows 11's Start
        # pins are no shortcut files, and Explorer keeps the old taskbar icon until it restarts.
        for words in ("Tim.app", "Programs\\Tim", "Tim.AppImage", "follow it", "Windows 11", "until Explorer restarts"):
            with self.subTest(words=words):
                self.assertIn(words, release)
        self.assertNotIn("pin Tim again", release)

    def test_the_release_and_its_fallback_notes_are_titled_tim(self):
        job = self.job("github-release")
        self.assertIn("name: Tim ${{ needs.version.outputs.version }}\n", job)
        self.assertIn("printf 'Tim %s\\n\\n' \"$VERSION\"", job)
        self.assertNotIn("Harness Desktop", job)

    def test_no_other_job_names_the_signing_key(self):
        self.assertEqual({name for name, job in self.jobs.items() if "TAURI_SIGNING" in job}, {"sign-linux"})

    def test_publish_candidate_and_cleanup_wait_for_the_linux_upload(self):
        for name in ("publish", "candidate"):
            with self.subTest(job=name):
                job = self.job(name)
                condition = re.search(r"(?m)^    if: (.+)$", job).group(1)
                self.assertIn("needs.upload-linux.result == 'success'", condition)
                self.assertNotIn("needs.build-linux.result", condition)
                self.assertIn("upload-linux", needs(job))
                # They check the Linux signatures against the key Harness Device pins.
                self.assertIn("            /device-app/src-tauri/tauri.conf.json\n", job)
        self.assertLessEqual({"sign-linux", "upload-linux"}, needs(self.job("cleanup")))

    def test_the_publication_check_checks_out_every_module_it_loads_and_every_upload_script_it_runs(self):
        # Only a dispatched run uses this checkout, and the only real runs of the create-only uploads, seal and promote
        # are there: a file left out fails them with FileNotFoundError.
        job = self.job("publication-test")
        checks = re.findall(r"python3 -I (scripts/[\w-]+\.py)", job)
        self.assertEqual(sorted(checks), ["scripts/check-desktop-candidate-gcs.py", "scripts/check-desktop-publication-gcs.py"])
        needed = set().union(*(modules(check) for check in checks))
        # Reached only through the fixture and the publisher, so a walk that stopped at the checks would miss it.
        self.assertIn("scripts/verify-desktop-release.py", needed)
        # The scripts whose gcs_cp and upload line the publication check runs, from desktop/scripts/.
        uploads = re.findall(r'"([\w-]+\.sh)"', (ROOT / "scripts/check-desktop-publication-gcs.py").read_text())
        needed |= {f"desktop/scripts/{name}" for name in uploads}
        self.assertEqual(sorted(needed - checkout(job)), [])


    def test_every_job_that_reaches_a_versioned_upload_checks_out_the_one_check_before_it(self):
        # Each uploader runs scripts/gcs_put_once.py before every versioned upload (#5382): a job without it fails
        # its first upload with "can't open file".
        reaches = ("upload-desktop-linux.sh", "upload-desktop-windows.sh", "build-macos-variants.py",
                   "desktop-release-candidate.py", "check-desktop-publication-gcs.py")
        workflows = {name: jobs((ROOT / ".github/workflows" / name).read_text())
                     for name in ("release-desktop.yml", "desktop-internal-build.yml")}
        found = set()
        for workflow, listed in workflows.items():
            for name, job in listed.items():
                if "\n    steps:\n" not in job or not any(script in "".join(steps(job)) for script in reaches):
                    continue
                found.add(f"{workflow}:{name}")
                with self.subTest(workflow=workflow, job=name):
                    self.assertIn("scripts/gcs_put_once.py", checkout(job))
        # The walk itself is checked: a renamed script would otherwise leave nothing to look at.
        self.assertEqual(found, {f"release-desktop.yml:{name}" for name in (
            "preflight", "build-macos", "upload-linux", "upload-windows", "cleanup", "candidate", "expire-candidates",
            "publication-test")} | {"desktop-internal-build.yml:build-macos"})


class UpdatePairTitleTests(unittest.TestCase):
    def test_the_gate_asks_for_the_title_a_dispatch_from_the_newest_release_gets(self):
        # publish-desktop-manifest.py's gate takes a pair only under this title: no old_tag, so N-1 is the newest release.
        pair = (ROOT / ".github/workflows/desktop-update-pair.yml").read_text()
        self.assertIn("run-name: Desktop update pair from ${{ inputs.old_tag || 'the newest release' }}\n", pair)
        publisher = (ROOT / "scripts/publish-desktop-manifest.py").read_text()
        self.assertIn('UPDATE_PAIR_TITLE = "Desktop update pair from the newest release"', publisher)


class ManifestWriteCheckoutTests(unittest.TestCase):
    def test_every_job_that_publishes_macos_checks_out_the_manifest_write(self):
        # upload-desktop.sh writes its keys through scripts/gcs_manifest.py (#5421), checks them with it before it
        # uploads, and sources lib/gcs.sh for its hash: a sparse checkout without one fails the macOS publish.
        upload = (ROOT / "desktop/scripts/upload-desktop.sh").read_text()
        self.assertIn('MANIFEST_PY="$APP_DIR/../scripts/gcs_manifest.py"', upload)
        self.assertIn('source "$APP_DIR/../cli/scripts/lib/gcs.sh"', upload)
        for workflow in ("release-desktop.yml", "desktop-internal-build.yml"):
            with self.subTest(workflow=workflow):
                job = jobs((ROOT / ".github/workflows" / workflow).read_text())["build-macos"]
                self.assertIn("build-macos-variants.py", job)
                self.assertLessEqual({"scripts/gcs_manifest.py", "scripts/gcs_put_once.py", "cli/scripts/lib/gcs.sh"},
                                     checkout(job))


class InternalBuildWorkflowTests(unittest.TestCase):
    def test_the_internal_build_hands_out_tims_dmg_from_where_the_uploader_packaged_it(self):
        build = jobs((ROOT / ".github/workflows/desktop-internal-build.yml").read_text())["build-macos"]
        links = steps(build)[[index for index, step in enumerate(steps(build)) if "Hand out the links" in step][0]]
        self.assertIn("artifact=Tim-macos\n", links)
        self.assertIn("artifact=Tim-macos-arm64\n", links)
        # build-macos-variants.py's OUTPUT_DIR for Tim's shape, and upload-desktop.sh's name there.
        self.assertIn('"build/macos-variants/$variant/tim/Tim-macos-${VERSION}.dmg"', links)
        self.assertNotIn("Harness-macos", links)


class ModulesTests(unittest.TestCase):
    def test_modules_follows_each_name_of_one_import(self):
        with tempfile.TemporaryDirectory() as folder:
            for name, body in (("main.py", "import os, first, second as other\n"), ("first.py", ""), ("second.py", "")):
                (Path(folder) / name).write_text(body)
            # An absolute path stays itself under ROOT /.
            self.assertEqual(modules(Path(folder) / "main.py"),
                             {f"{folder}/{name}.py" for name in ("main", "first", "second")})


if __name__ == "__main__":
    unittest.main()
