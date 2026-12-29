"""release-desktop.yml, read from its text as device-app/scripts/test_release_workflow.py reads release-device.yml:
which jobs run build code, which one holds the Tauri key and which ones hold the bucket. Only the bash steps that record
or compare a sum run, in a temp folder."""
import fnmatch
import hashlib
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import textwrap
import unittest

from workflow_text import plain

ROOT = Path(__file__).resolve().parents[2]
KEY = {"TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"}
# The workflow grants every job id-token: write, from which build code could mint the token the GCP federation accepts.
READ_ONLY = r"(?m)^    permissions:\n      contents: read\n    \S"


def code(text):
    """text without its comment lines, so a comment's words are never taken for the workflow's."""
    return "".join(line for line in text.splitlines(keepends=True) if not line.lstrip().startswith("#"))


def jobs(text):
    """Each job's lines under `jobs:`, comments left out and anchors written out."""
    body = plain(text).split("\njobs:\n", 1)[1]
    return {name: code(job) for name, job in re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", body)}


def header(job):
    """What a job sets before its steps: every step sees it."""
    return job.split("\n    steps:\n", 1)[0]


def steps(job):
    return re.split(r"(?m)^      - ", job.split("\n    steps:\n", 1)[1])[1:]


def needs(job):
    return set(re.search(r"(?m)^    needs: \[(.+)\]$", job).group(1).split(", "))


def expression(text, values):
    """A workflow expression's value, as GitHub works it out: values holds each context name, a missing one is null."""
    parts = re.split(r"('[^']*')", text)
    for index in range(0, len(parts), 2):
        part = re.sub(r"\b(?:github|inputs|matrix|needs|steps|vars)(?:\.[\w-]+)+",
                      lambda name: f"values.get({name[0]!r})", parts[index])
        parts[index] = re.sub(r"!(?!=)", " not ", part).replace("&&", " and ").replace("||", " or ")
    return eval("".join(parts).strip(), {"values": values, "always": lambda: True, "cancelled": lambda: False,
                                         "startsWith": lambda text, start: (text or "").startswith(start),
                                         "format": lambda text, *args: text.format(*args)})


def leg_outputs(job, step):
    """What each leg of job's matrix gives as x64 and arm64, whatever its step set: here both names."""
    given = re.findall(r"(?m)^      (x64|arm64): \$\{\{(.+)\}\}$", header(job))
    values = {f"steps.{step}.outputs.{arch}": f"{arch}'s sum" for arch in ("x64", "arm64")}
    return {leg: {name: expression(text, {**values, "matrix.arch": leg}) for name, text in given}
            for leg in ("x64", "arm64")}


# Each leg gives its own name only: an empty output is not set, so the legs never write over each other's.
OWN_NAMES = {"x64": {"x64": "x64's sum", "arm64": ""}, "arm64": {"x64": "", "arm64": "arm64's sum"}}


def needed(job):
    found = re.search(r"(?m)^    needs: \[?([\w, -]+)\]?$", header(job))
    return found[1].split(", ") if found else []


def ran(listed, values, failed=()):
    """The jobs that run for a run's values, as GitHub decides it: one whose condition calls no status function needs
    every job before it, near and far, to have succeeded. Those in failed run and fail."""
    results, values = {}, dict(values)

    def before(name):
        return {name for need in needed(listed[name]) for name in {need} | before(need)}

    def settle(name):
        if name in results:
            return
        for need in needed(listed[name]):
            settle(need)
        condition = re.search(r"(?m)^    if: (.+)$", header(listed[name]))
        condition = condition[1].removeprefix("${{").removesuffix("}}") if condition else ""
        runs = not condition or expression(condition, values)
        if not re.search(r"\b(?:always|cancelled|success|failure)\(\)", condition):
            runs = runs and all(results[need] == "success" for need in before(name))
        results[name] = "skipped" if not runs else "failure" if name in failed else "success"
        values[f"needs.{name}.result"] = results[name]

    for name in listed:
        settle(name)
    return {name for name, result in results.items() if result != "skipped"}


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


def dotted(sum):
    """A sum as a job output carries it: a dot after each character."""
    return "".join(f"{character}." for character in sum)


def run_step(step, folder, **env):
    """step's bash script, run in folder as the job's runner runs it, and what it wrote to GITHUB_OUTPUT."""
    output = Path(folder, "GITHUB_OUTPUT")
    output.write_text("")
    script = textwrap.dedent(step.split("\n        run: |\n", 1)[1])
    done = subprocess.run(["bash", "-c", script], cwd=folder, capture_output=True, text=True, timeout=30,
                          env=dict(os.environ, GITHUB_OUTPUT=str(output), **env))
    return done, output.read_text()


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
                      "            /scripts/check-recorded.sh\n"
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
        for name in ("Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage"):
            with self.subTest(checked=name):
                self.assertIn(name, named[check])
        self.assertNotIn("Harness-linux", named[check])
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
        for name in ("Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage"):
            with self.subTest(checked=name):
                self.assertIn(f"linux-release/{name}", steps(job)[check])
        self.assertNotIn("Harness-linux", steps(job)[check])
        self.assertLess(self.step(job, "actions/download-artifact@"), check)
        self.assertLess(check, self.step(job, 'upload-desktop-linux.sh "$VERSION"'))
        # The check and the key it trusts, the one the apps pin.
        self.assertLessEqual({"scripts/verify-desktop-release.py", "device-app/src-tauri/tauri.conf.json"}, checkout(job))

    def test_build_macos_keeps_the_builds_dart_symbols_and_never_stops_for_them(self):
        # The runner is gone when the job ends, and a build elsewhere is another build: its addresses are not the
        # released app's (#6256). The one dSYM serves both variants, which are copies of the one build.
        job = self.job("build-macos")
        build = self.step(job, "build-macos-variants.py")
        keep = steps(job)[build + 2]
        self.assertIn("uses: actions/upload-artifact@", keep)
        self.assertIn("path: desktop/build/macos/Build/Products/Release/App.framework.dSYM\n", keep)
        self.assertRegex(keep, r"(?m)^          name: .*\$\{\{ needs\.version\.outputs\.version \}\}")
        self.assertIn("if-no-files-found: warn\n", keep)
        self.assertIn("continue-on-error: true\n", keep)
        # Before it, says loudly, never stopping, where they are not the built App's, one UUID per chip.
        match = steps(job)[build + 1]
        self.assertIn("dwarfdump --uuid", match)
        self.assertIn("release=build/macos/Build/Products/Release\n", match)
        self.assertIn('"$release/App.framework.dSYM"', match)
        self.assertIn('"$release/Harness.app/Contents/Frameworks/App.framework/App"', match)
        self.assertIn("::warning", match)
        self.assertNotRegex(match, r"\bexit [1-9]|set -[a-z]*e")

    def test_build_windows_runs_build_code_with_no_token(self):
        job = self.job("build-windows")
        self.assertRegex(job, READ_ONLY)
        for text in ("secrets.", "google-github-actions/auth", "setup-gcloud"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)

    # windows-installer decides whether the last signed Tim-install.exe goes out again (#6348). It only reads.
    def test_windows_installer_holds_no_right_but_to_read_the_repository(self):
        job = self.job("windows-installer")
        self.assertRegex(job, READ_ONLY)
        for text in ("secrets.", "google-github-actions/auth", "gcloud", "id-token", "environment:", "windows-signing",
                     "azure", "cargo", "needs"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        self.assertRegex(job, r"(?m)^    runs-on: windows-latest$")
        self.assertRegex(job, r"(?m)^    timeout-minutes: 10$")
        # The script and what it compares: its git reads trees, so the checkout stays blobless.
        self.assertEqual(checkout(job), {"scripts/desktop-windows-installer.py", "installer/",
                                         "desktop/windows/runner/resources/app_icon.ico"})
        self.assertEqual([path for path in re.findall(r"uses: (\S+?)@", job)], ["actions/checkout", "actions/upload-artifact"])

    def test_windows_installer_hands_on_its_choice_and_the_kept_file(self):
        job = self.job("windows-installer")
        choose = steps(job)[self.step(job, "id: choose\n")]
        self.assertIn("run: python -I scripts/desktop-windows-installer.py\n", choose)
        self.assertIn("WINDOWS_SIGNING: ${{ vars.WINDOWS_SIGNING }}\n", choose)
        self.assertIn("PUBLISHER: ${{ vars.WINDOWS_SIGNING_PUBLISHER || 'AUTONOMOUS INC.' }}\n", choose)
        # Always the live manifest's file: no other manifest's path reaches the script.
        self.assertNotIn("metadata", job)
        for name in ("keep", "built", "sha256"):
            self.assertIn(f"      {name}: ${{{{ steps.choose.outputs.{name} }}}}\n", job)
        upload = steps(job)[self.step(job, "actions/upload-artifact@")]
        self.assertIn("if: steps.choose.outputs.keep == 'true'\n", upload)
        self.assertIn("name: kept-windows-installer\n", upload)
        self.assertIn("path: kept-installer/Tim-install.exe\n", upload)
        self.assertIn("if-no-files-found: error\n", upload)
        # sign-windows and upload-windows take desktop-windows-*: the kept file comes to neither that way.
        for name in ("sign-windows", "upload-windows"):
            pattern = re.search(r"pattern: (\S+)\n", self.job(name))[1]
            self.assertFalse(fnmatch.fnmatch("kept-windows-installer", pattern))

    def test_a_kept_installer_is_neither_built_nor_signed(self):
        build = self.job("build-windows")
        self.assertIn("windows-installer", needs(build))
        self.assertIn("if: matrix.arch == 'x64' && needs.windows-installer.outputs.keep != 'true'\n",
                      steps(build)[self.step(build, "name: Build harness-install.exe\n")])
        sign = self.job("sign-windows")
        self.assertIn("windows-installer", needs(sign))
        self.assertNotIn("kept-windows-installer", sign)
        moves = [line.strip() for line in sign.splitlines() if "Tim-install.exe" in line]
        # Compared, moved in, moved back, and recorded.
        self.assertEqual(len(moves), 4)
        for move, does in zip(moves, (r"\$files \+=", r"Move-Item", r"Move-Item", r"\$files \+=")):
            self.assertRegex(move, rf"^if \(\$env:INSTALLER_KEPT -ne 'true'\) \{{ {does} .+ \}}$")
        for index in (index for index, step in enumerate(steps(sign)) if "Tim-install.exe" in step):
            self.assertIn("INSTALLER_KEPT: ${{ needs.windows-installer.outputs.keep }}\n", steps(sign)[index])

    # Each job takes only the files the job before it recorded (#6365).
    AGAIN = "start a new run; a release goes out as the next version"
    LINUX = ("Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage")

    def test_build_linux_records_its_appimage_under_its_architectures_name(self):
        job = self.job("build-linux")
        self.assertEqual(leg_outputs(job, "record"), OWN_NAMES)
        record = self.step(job, "id: record\n")
        self.assertEqual(record, self.step(job, "scripts/package-desktop-linux.sh") + 1)
        self.assertLess(record, self.step(job, "actions/upload-artifact@"))
        self.assertIn("ARCH: ${{ matrix.arch }}\n", steps(job)[record])
        for arch in ("x64", "arm64"):
            with self.subTest(arch=arch), tempfile.TemporaryDirectory() as folder:
                file = Path(folder, f"build/linux-release/Tim-linux-{arch}.AppImage")
                file.parent.mkdir(parents=True)
                file.write_bytes(b"an AppImage")
                done, output = run_step(steps(job)[record], folder, ARCH=arch)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(output, f"{arch}={file.name}={dotted(hashlib.sha256(b'an AppImage').hexdigest())}\n")

    def test_sign_linux_signs_only_the_appimages_build_linux_recorded(self):
        job = self.job("sign-linux")
        self.assertIn("    outputs:\n      signed: ${{ steps.compare.outputs.signed }}\n", header(job))
        compare = self.step(job, "id: compare\n")
        self.assertLess(self.step(job, "actions/download-artifact@"), compare)
        self.assertLess(compare, self.step(job, 'sign-desktop-linux.sh "$VERSION"'))
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.build-linux.outputs.x64 }} ${{ needs.build-linux.outputs.arm64 }}\n", step)
        # What it hands on is what it compared.
        self.compares_the_appimages(step, "build-linux", "signed", lambda right: f"signed={right}\n")

    def test_upload_linux_uploads_only_the_appimages_sign_linux_handed_on(self):
        job = self.job("upload-linux")
        compare = self.step(job, "name: Check the AppImages are the ones sign-linux recorded\n")
        self.assertLess(self.step(job, "actions/download-artifact@"), compare)
        self.assertLess(compare, self.step(job, "uses: google-github-actions/auth@"))
        self.assertLess(compare, self.step(job, 'upload-desktop-linux.sh "$VERSION"'))
        self.assertIn("/scripts/check-recorded.sh\n", job)
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.sign-linux.outputs.signed }}\n", step)
        self.compares_the_appimages(step, "sign-linux", "uploaded", lambda right: "")

    def compares_the_appimages(self, step, maker, done_to, handed_on):
        """step passes only the two AppImages maker recorded, and says of any other what to do."""
        x64, arm64 = (f"{name}={dotted(hashlib.sha256(name.encode()).hexdigest())}" for name in self.LINUX)
        right = f"{x64} {arm64}"

        def compared(recorded, other=None, gone=None):
            with tempfile.TemporaryDirectory() as folder:
                Path(folder, "linux-release").mkdir()
                Path(folder, "scripts").symlink_to(ROOT / "scripts")
                for name in self.LINUX:
                    if name != gone:
                        Path(folder, "linux-release", name).write_text("another file" if name == other else name)
                return run_step(step, folder, RECORDED=recorded)

        done, output = compared(right)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(output, handed_on(right))
        refused = [(right, name, None) for name in self.LINUX] + [(right, None, name) for name in self.LINUX]
        refused += [(recorded, None, None) for recorded in (
            # Plain sums, as sha256sum prints them.
            " ".join(f"{name}={hashlib.sha256(name.encode()).hexdigest()}" for name in self.LINUX),
            " ".join(f"{name}={dotted(hashlib.sha256(name.encode()).hexdigest().upper())}" for name in self.LINUX),
            f"{right} {x64}", f"{arm64} {x64}", f"{right}\n")]
        for recorded, other, gone in refused:
            with self.subTest(recorded=recorded, other=other, gone=gone):
                done, output = compared(recorded, other, gone)
                self.assertEqual((done.returncode, output), (1, ""), done.stdout + done.stderr)
                why = f"{gone}, which {maker} recorded, is not there" if gone else f"The files are not the ones {maker} recorded"
                self.assertIn(f"::error::{why}; nothing was {done_to}: {self.AGAIN}\n", done.stdout)
        for recorded, name in ((f" {arm64}", self.LINUX[0]), (f"{x64} ", self.LINUX[1]), (" ", self.LINUX[0]),
                               (f"{self.LINUX[0]}= {arm64}", self.LINUX[0])):
            with self.subTest(missing=recorded):
                done, output = compared(recorded)
                self.assertEqual((done.returncode, output), (1, ""), done.stdout + done.stderr)
                self.assertIn(f"::error::{maker} handed on no sha256 of {name}; nothing was {done_to}: {self.AGAIN}\n",
                              done.stdout)

    def test_build_windows_records_its_files_under_its_architectures_name(self):
        job = self.job("build-windows")
        self.assertEqual(leg_outputs(job, "record"), OWN_NAMES)
        record = self.step(job, "id: record\n")
        self.assertLess(self.step(job, "name: Build harness-install.exe\n"), record)
        self.assertEqual(record + 1, self.step(job, "actions/upload-artifact@"))
        step = steps(job)[record]
        # The zip, then the installer when this leg made one: the order sign-windows reads them in.
        order = [step.index(text) for text in ("@('Tim-windows-${{ matrix.arch }}.zip')", "+= 'Tim-install.exe'",
                                               "Get-FileHash ", '-Value "${{ matrix.arch }}=')]
        self.assertEqual(order, sorted(order))
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", step)

    def test_sign_windows_compares_the_files_before_it_opens_one(self):
        job = self.job("sign-windows")
        compare = self.step(job, "name: Check the files are the ones build-windows recorded\n")
        self.assertLess(self.step(job, "actions/download-artifact@"), compare)
        self.assertEqual(compare + 1, self.step(job, "name: Open the zips\n"))
        for index, step in enumerate(steps(job)):
            if "Expand-Archive" in step or "uses: ./.github/actions/windows-signing\n" in step:
                self.assertLess(compare, index)
        step = steps(job)[compare]
        self.assertIn("RECORDED: ${{ needs.build-windows.outputs.x64 }} ${{ needs.build-windows.outputs.arm64 }}\n", step)
        order = [step.index(text) for text in (
            "@('desktop-windows-x64/Tim-windows-x64.zip')", "+= 'desktop-windows-x64/Tim-install.exe'",
            "+= 'desktop-windows-arm64/Tim-windows-arm64.zip'",
            # A missing sum, named; then every file of the artifacts, and nothing beside them, against the whole line.
            f'throw "build-windows handed on no sha256 of $name; nothing was signed: {self.AGAIN}"',
            # A file that isn't there is left out of the line, so the line differs.
            "Test-Path -LiteralPath", "Get-FileHash ",
            "Get-ChildItem -LiteralPath windows-release -Recurse -File -Force",
            "if ($there.Count -ne $files.Count -or ($taken -join ' ') -cne $env:RECORDED) { "
            f"throw 'The artifacts are not the files build-windows recorded; nothing was signed: {self.AGAIN}' }}\n")]
        self.assertEqual(order, sorted(order))
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", step)

    def mac_app(self, folder):
        """A job's working directory, desktop/, with a build in it: a framework's link, a program and a file."""
        app = Path(folder, "desktop/build/macos/Build/Products/Release/Harness.app/Contents")
        version = app / "Frameworks/App.framework/Versions/A"
        version.mkdir(parents=True)
        (version / "App").write_text("the app's code")
        (version.parent / "Current").symlink_to("A")
        (app / "MacOS").mkdir()
        (app / "MacOS/Harness").write_text("the program")
        (app / "MacOS/Harness").chmod(0o755)
        Path(folder, "scripts").symlink_to(ROOT / "scripts")
        return Path(folder, "desktop")

    def test_build_macos_runs_build_code_with_no_secret_and_no_token(self):
        job = self.job("build-macos")
        self.assertRegex(job, READ_ONLY)
        for text in ("secrets.", "google-github-actions/auth", "gcloud", "id-token", "actions/macos-signing", "SIGN_IDENTITY"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        build = steps(job)[self.step(job, "build-macos-variants.py")]
        self.assertIn('run: python3 -I scripts/build-macos-variants.py "$VERSION" --only build\n', build)

    def test_sign_macos_signs_only_the_app_build_macos_recorded(self):
        # The tar keeps what an artifact does not: a framework's links and the program's mode.
        job = self.job("build-macos")
        self.assertIn("    outputs:\n      recorded: ${{ steps.record.outputs.recorded }}\n", header(job))
        record = self.step(job, "id: record\n")
        self.assertLess(self.step(job, "build-macos-variants.py"), record)
        self.assertIn("path: desktop/build/macos-unsigned/Harness.app.tar\n", steps(job)[record + 1])
        self.assertIn("name: desktop-macos-unsigned\n", steps(job)[record + 1])
        sign = self.job("sign-macos")
        compare = self.step(sign, "name: Check the app is the one build-macos recorded\n")
        self.assertIn("name: desktop-macos-unsigned\n", steps(sign)[compare - 1])
        self.assertIn("path: desktop/build/macos-unsigned\n", steps(sign)[compare - 1])
        self.assertIn("RECORDED: ${{ needs.build-macos.outputs.recorded }}\n", steps(sign)[compare])
        with tempfile.TemporaryDirectory() as built, tempfile.TemporaryDirectory() as signer:
            desktop = self.mac_app(built)
            done, output = run_step(steps(job)[record], desktop)
            self.assertEqual(done.returncode, 0, done.stderr)
            tar = (desktop / "build/macos-unsigned/Harness.app.tar").read_bytes()
            right = f"Harness.app.tar={dotted(hashlib.sha256(tar).hexdigest())}"
            self.assertEqual(output, f"recorded={right}\n")
            Path(signer, "scripts").symlink_to(ROOT / "scripts")
            taken = Path(signer, "desktop/build/macos-unsigned/Harness.app.tar")
            taken.parent.mkdir(parents=True)
            app = Path(signer, "desktop/build/macos/Build/Products/Release/Harness.app")
            for data, recorded, why in (
                    (b"another app", right, "The files are not the ones build-macos recorded"),
                    (tar, "", "build-macos handed on no sha256 of Harness.app.tar"), (tar, right, None)):
                with self.subTest(why=why):
                    taken.write_bytes(data)
                    done, _ = run_step(steps(sign)[compare], Path(signer, "desktop"), RECORDED=recorded)
                    if why:
                        self.assertNotEqual(done.returncode, 0)
                        self.assertIn(f"::error::{why}; nothing was signed: {self.AGAIN}\n", done.stdout)
                        self.assertFalse(app.exists())
                    else:
                        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            self.assertEqual(os.readlink(app / "Contents/Frameworks/App.framework/Versions/Current"), "A")
            self.assertEqual((app / "Contents/MacOS/Harness").stat().st_mode & 0o777, 0o755)

    def test_sign_macos_takes_an_app_whose_every_link_stays_inside_it(self):
        sign = self.job("sign-macos")
        step = steps(sign)[self.step(sign, "name: Check the app is the one build-macos recorded\n")]

        def link(target, name="Contents/Resources"):
            return lambda app: (app / name).symlink_to(target)

        def twice(app):
            os.link(app / "Contents/MacOS/Harness", app / "Contents/MacOS/Again")

        def elsewhere(app):
            app.rename(app.with_name("Other.app"))
            app.symlink_to("Other.app")

        for why, change, taken in (
                ("inside", link("MacOS"), True), ("a name with dots", link("a..b"), True),
                ("absolute", link("/etc/hosts"), False), ("above", link("../../beside"), False),
                ("above, later", link("MacOS/../../../beside"), False), ("above, alone", link(".."), False),
                ("above, after a byte that is no text", link(os.fsdecode(b"b\xff/../../x")), False),
                ("one file, two names", twice, False), ("the app itself", elsewhere, False)):
            with self.subTest(why=why), tempfile.TemporaryDirectory() as folder:
                desktop = self.mac_app(folder)
                release = desktop / "build/macos/Build/Products/Release"
                change(release / "Harness.app")
                tar = desktop / "build/macos-unsigned/Harness.app.tar"
                tar.parent.mkdir(parents=True)
                subprocess.run(["tar", "-C", release, "-cf", tar, *os.listdir(release)], check=True, timeout=30)
                shutil.rmtree(release)
                sum = dotted(hashlib.sha256(tar.read_bytes()).hexdigest())
                # Whatever the runner's language is, the check reads the links byte by byte.
                done, _ = run_step(step, desktop, RECORDED=f"Harness.app.tar={sum}", LC_ALL="en_US.UTF-8")
                self.assertEqual(done.returncode, 0 if taken else 1, done.stdout + done.stderr)
                if not taken:
                    self.assertIn("::error::Harness.app holds more than folders, files of its own and links that stay inside "
                                  f"it; nothing was signed: {self.AGAIN}\n", done.stdout)

    def test_sign_macos_holds_the_certificate_and_runs_no_build_code(self):
        job = self.job("sign-macos")
        self.assertRegex(job, r"(?m)^    needs: \[version, build-macos\]$")
        self.assertRegex(job, READ_ONLY)
        for text in ("desktop-flutter", "flutter", "google-github-actions/auth", "gcloud", "id-token"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        # What it runs, and what those scripts load: nothing a build reads.
        self.assertEqual(checkout(job), {
            ".github/actions/macos-signing/", "desktop/scripts/build-macos-variants.py",
            "desktop/scripts/publish-macos-variant.sh", "desktop/scripts/upload-desktop.sh",
            "desktop/macos/Runner/Release.entitlements", "scripts/check-recorded.sh", "scripts/validate-change.py",
            "scripts/verify-desktop-release.py", "scripts/gcs_put_once.py", "scripts/gcs_manifest.py",
            "cli/scripts/lib/gcs.sh"})
        order = [self.step(job, text) for text in (
            "actions/download-artifact@", "check-recorded.sh build-macos signed", "uses: ./.github/actions/macos-signing\n",
            "python3 -I scripts/build-macos-variants.py", "security delete-keychain", "id: record\n", "name: desktop-macos-signed\n")]
        self.assertEqual(order, sorted(set(order)))
        holders = [index for index, step in enumerate(steps(job)) if "secrets." in step]
        self.assertEqual(holders, order[2:4])
        self.assertNotIn("secrets.", header(job))
        sign = steps(job)[order[3]]
        self.assertIn('build-macos-variants.py "$VERSION" --only sign ', sign)
        self.assertIn("SIGN_IDENTITY: ${{ secrets.APPLE_SIGNING_IDENTITY }}\n", sign)
        self.assertIn("path: desktop/build/macos-variants/*/tim/Tim-macos-*\n", steps(job)[order[6]])
        self.assertEqual(order[4], order[3] + 1)
        self.assertIn("if: always()\n", steps(job)[order[4]])

    def test_upload_macos_holds_the_bucket_and_no_certificate(self):
        job = self.job("upload-macos")
        self.assertRegex(job, r"(?m)^    needs: \[version, sign-macos\]$")
        self.assertRegex(job, r"(?m)^    runs-on: ubuntu-latest$")
        self.assertEqual(set(re.findall(r"secrets\.(\w+)", job)),
                         {"GCP_WORKLOAD_IDENTITY_PROVIDER", "GCP_SERVICE_ACCOUNT"})
        self.assertNotIn("macos-signing", job)
        order = [self.step(job, text) for text in (
            "actions/download-artifact@", "check-recorded.sh sign-macos uploaded", "uses: google-github-actions/auth@",
            "uses: ./.github/actions/setup-gcloud",
            "python3 -I desktop/scripts/build-macos-variants.py")]
        self.assertEqual(order, sorted(set(order)))
        self.assertIn("name: desktop-macos-signed\n", steps(job)[order[0]])
        self.assertIn("path: desktop/build/macos-variants\n", steps(job)[order[0]])
        upload = steps(job)[order[4]]
        self.assertIn('build-macos-variants.py "$VERSION" --only upload ', upload)
        self.assertIn('--metadata-prefix "$SCRATCH_PREFIX" --artifact-prefix "$ARTIFACT_PREFIX"\n', upload)

    def test_upload_macos_uploads_only_the_files_sign_macos_recorded(self):
        job = self.job("upload-macos")
        step = steps(job)[self.step(job, "check-recorded.sh sign-macos uploaded")]
        self.assertIn("RECORDED: ${{ needs.sign-macos.outputs.recorded }}\n", step)
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "scripts").symlink_to(ROOT / "scripts")
            sums, files = [], {}
            for variant, suffix in (("intel", "macos"), ("apple-silicon", "macos-arm64")):
                for kind in ("zip", "dmg"):
                    file = Path(folder, f"desktop/build/macos-variants/{variant}/tim/Tim-macos-1.2.3.{kind}")
                    file.parent.mkdir(parents=True, exist_ok=True)
                    file.write_text(f"{variant} {kind}")
                    files[f"Tim-{suffix}.{kind}"] = file
                    sums.append(f"Tim-{suffix}.{kind}={dotted(hashlib.sha256(file.read_bytes()).hexdigest())}")

            def run(recorded):
                return run_step(step, folder, VERSION="1.2.3", RECORDED=recorded)[0]

            self.assertEqual(run(" ".join(sums)).returncode, 0)
            for index, (name, file) in enumerate(files.items()):
                with self.subTest(name=name):
                    done = run(" ".join(sums[:index] + sums[index + 1:]))
                    self.assertEqual(done.returncode, 1)
                    self.assertIn(f"sign-macos handed on no sha256 of {name}; nothing was uploaded: {self.AGAIN}", done.stdout)
                    data = file.read_text()
                    file.write_text("another file")
                    done = run(" ".join(sums))
                    self.assertEqual(done.returncode, 1)
                    self.assertIn("The files are not the ones sign-macos recorded; nothing was uploaded", done.stdout)
                    file.write_text(data)

    def test_sign_macos_records_the_four_files_it_packaged(self):
        job = self.job("sign-macos")
        self.assertIn("    outputs:\n      recorded: ${{ steps.record.outputs.recorded }}\n", header(job))
        record = self.step(job, "id: record\n")
        self.assertLess(self.step(job, "python3 -I scripts/build-macos-variants.py"), record)
        self.assertIn("      VERSION: ${{ needs.version.outputs.version }}\n", header(job))
        with tempfile.TemporaryDirectory() as folder:
            expected = []
            # upload-desktop.sh's own record of what it packaged, which its upload holds the files to.
            for variant, suffix in (("intel", "macos"), ("apple-silicon", "macos-arm64")):
                sums = [(kind, hashlib.sha256(f"{variant} {kind}".encode()).hexdigest()) for kind in ("zip", "dmg")]
                packaged = Path(folder, f"build/macos-variants/{variant}/tim/Tim-macos-1.2.3.packaged")
                packaged.parent.mkdir(parents=True)
                packaged.write_text("".join(f"{sum}  Tim-macos-1.2.3.{kind}\n" for kind, sum in sums) + "notarization: on\n")
                expected += [f"Tim-{suffix}.{kind}={dotted(sum)}" for kind, sum in sums]
            done, output = run_step(steps(job)[record], folder, VERSION="1.2.3")
            self.assertEqual(done.returncode, 0, done.stderr)
            self.assertEqual(output, f"recorded={' '.join(expected)}\n")
            packaged.unlink()
            self.assertNotEqual(run_step(steps(job)[record], folder, VERSION="1.2.3")[0].returncode, 0)

    def recorded(self, name, text, **values):
        """The names and sums FILES_SHA256 hands to the step of job name that holds text, in a run with these outputs."""
        job = self.job(name)
        step = steps(job)[self.step(job, text)]
        found = re.search(r"(?m)^          FILES_SHA256: >-\n((?:            .+\n)+)", step)
        self.assertIsNotNone(found, f"{name} hands on no FILES_SHA256")
        listed = {part for part in re.findall(r"needs\.([\w-]+)", found[1])}
        self.assertLessEqual(listed, needs(job))
        values = {f"needs.{key}": value for key, value in values.items()}
        said = re.sub(r"\$\{\{(.+?)\}\}", lambda part: str(expression(part[1], values) or ""), found[1])
        return said.split()

    def test_publish_and_candidate_take_each_files_sum_from_the_job_that_made_it(self):
        built = {"sign-macos.outputs.recorded": "mac=1 mac=2", "sign-linux.outputs.signed": "linux=1 linux=2",
                 "build-windows.outputs.x64": "x64=built install=built", "build-windows.outputs.arm64": "arm64=built",
                 "sign-windows.result": "success", "sign-windows.outputs.signed": "x64=signed arm64=signed install=signed",
                 "windows-installer.outputs.keep": "false", "windows-installer.outputs.sha256": "0."}
        first = ["mac=1", "mac=2", "linux=1", "linux=2"]
        for name, text in (("publish", "--parts parts"), ("candidate", "desktop-release-candidate.py seal")):
            with self.subTest(job=name):
                self.assertEqual(self.recorded(name, text, **built),
                                 first + ["x64=signed", "arm64=signed", "install=signed"])
                kept = {"sign-windows.outputs.signed": "x64=signed arm64=signed", "windows-installer.outputs.keep": "true"}
                self.assertEqual(self.recorded(name, text, **{**built, **kept}),
                                 first + ["x64=signed", "arm64=signed", "Tim-install.exe=0."])
                # Signing off: the files go out as build-windows made them.
                off = {"sign-windows.result": "skipped", "sign-windows.outputs.signed": ""}
                self.assertEqual(self.recorded(name, text, **{**built, **off}),
                                 first + ["x64=built", "install=built", "arm64=built"])
                # A signing job that handed on nothing is a missing sum, never the unsigned files'.
                self.assertEqual(self.recorded(name, text, **{**built, "sign-windows.outputs.signed": ""}), first)

    # promote writes a file's address from its destination; the uploads and publish take it from the same two outputs.
    def test_publish_takes_the_address_promote_and_the_uploads_write(self):
        publish = self.job("publish")
        step = steps(publish)[self.step(publish, "--parts parts")]
        base, prefix = (f"${{{{ needs.version.outputs.{name} }}}}" for name in ("artifact_base_url", "artifact_prefix"))
        self.assertIn(f"          ADDRESS: {base}/{prefix}\n", step)
        self.assertRegex(step, r'publish-desktop-manifest\.py "\$VERSION" \\\n +"[^"\n]+" --parts parts --address "\$ADDRESS" "\$\{args\[@\]\}"\n')
        self.assertIn(f"          DESTINATION: {prefix}\n", self.job("preflight"))
        for name in ("upload-macos", "upload-linux", "upload-windows"):
            for line in (f"CDN_ASSET_BASE_URL: {base}\n", f"ARTIFACT_PREFIX: {prefix}\n"):
                self.assertIn(line, header(self.job(name)), name)
        version = self.job("version")
        resolve = steps(version)[self.step(version, "id: resolve")]
        run = dict(REF_NAME="v1.2.3_desktop", INPUT_VERSION="", GITHUB_RUN_ID="7", GITHUB_RUN_ATTEMPT="1", GCS_BUCKET="bucket")
        for case, inputs, expected in (
                ("a release", {}, "https://cdn.autonomous.ai/harness/desktop/1.2.3"),
                ("another manifest", dict(INPUT_METADATA_PATH="harness/desktop/metadata-test.json"), "https://cdn.autonomous.ai/harness/desktop/1.2.3"),
                ("the promotion check", dict(TEST_REUSE="true"),
                 "https://storage.googleapis.com/bucket/harness/desktop/.candidate-check/7-1/artifacts")):
            with self.subTest(case=case), tempfile.TemporaryDirectory() as folder:
                done, output = run_step(resolve, folder, **{**run, "INPUT_METADATA_PATH": "", "PREPARE_ONLY": "false",
                                                            "TEST_REUSE": "false",
                                                            "GITHUB_STEP_SUMMARY": os.devnull, **inputs})
                self.assertEqual(done.returncode, 0, done.stderr)
                said = dict(line.partition("=")[::2] for line in output.splitlines())
                self.assertEqual(f"{said['artifact_base_url']}/{said['artifact_prefix']}", expected)

    def test_a_reused_candidates_sums_come_from_its_receipt(self):
        preflight = self.job("preflight")
        self.assertIn("      recorded: ${{ steps.candidate.outputs.recorded }}", header(preflight))
        # No build job ran, and windows-installer's choice is not the candidate's.
        reused = {"preflight.outputs.reused": "true", "preflight.outputs.recorded": "a=1 b=2", "sign-windows.result": "skipped",
                  "windows-installer.outputs.keep": "true", "windows-installer.outputs.sha256": "0."}
        self.assertEqual(self.recorded("publish", "--parts parts", **reused), ["a=1", "b=2"])
        self.assertEqual(self.recorded("publish", "--parts parts", **{**reused, "preflight.outputs.recorded": ""}), [])

    # The upload takes only the files the signing job recorded (#6363).
    def test_sign_windows_records_its_files_after_its_last_change_to_them(self):
        job = self.job("sign-windows")
        listed = steps(job)
        output = re.search(r"(?m)^    outputs:\n      signed: \$\{\{ steps\.([\w-]+)\.outputs\.signed \}\}\n    \S", header(job))
        self.assertIsNotNone(output, "sign-windows has no output `signed`, or another one beside it")
        write = self.step(job, f"id: {output[1]}\n")
        self.assertTrue(listed[write].startswith("name: Write the signed zips\n"), listed[write])
        self.assertEqual([index for index, step in enumerate(listed) if "GITHUB_OUTPUT" in step], [write])
        # Within the step: the zips are closed and the installer is moved back, then each is read, then said.
        order = [listed[write].rindex(text) for text in ("$archive.Dispose()", "Move-Item ", "$files = ", "$files += ",
                                                         "Get-FileHash ", "GITHUB_OUTPUT")]
        self.assertEqual(order, sorted(order))
        self.assertIn("        shell: pwsh", header(job))
        self.assertIn("$files = @('desktop-windows-x64/Tim-windows-x64.zip', 'desktop-windows-arm64/Tim-windows-arm64.zip')\n",
                      listed[write])
        self.assertIn("$files += 'desktop-windows-x64/Tim-install.exe' }\n", listed[write])
        # A dot after each character of a sum, the one form upload-desktop-windows.sh reads.
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", listed[write])
        # After it only the hand-over, which changes no file.
        self.assertEqual(len(listed[write + 1:]), 2)
        for step in listed[write + 1:]:
            self.assertTrue(step.startswith("uses: actions/upload-artifact@"), step)

    def test_upload_windows_passes_on_what_each_job_recorded(self):
        job = self.job("upload-windows")
        upload = steps(job)[self.step(job, 'upload-desktop-windows.sh "$VERSION"')]
        line = re.search(r"(?m)^          FILES_SHA256: (.+)$", upload)
        self.assertIsNotNone(line, "the upload gets no FILES_SHA256")

        def passed(keep, signed="", sha256=""):
            values = {"needs.sign-windows.outputs.signed": signed, "needs.windows-installer.outputs.keep": keep,
                      "needs.windows-installer.outputs.sha256": sha256}
            return re.sub(r"\$\{\{(.+?)\}\}", lambda part: expression(part[1], values), line[1])

        zips = f"Tim-windows-x64.zip={'a' * 64} Tim-windows-arm64.zip={'b' * 64}"
        new = f"{zips} Tim-install.exe={'c' * 64}"
        self.assertEqual(passed("false", signed=new), new)
        self.assertEqual(passed("true", signed=zips, sha256="d" * 64), f"{zips} Tim-install.exe={'d' * 64}")
        # windows-installer's sha256 counts only for an installer it keeps.
        self.assertEqual(passed("false", signed=new, sha256="d" * 64), new)
        # Signing off: nothing was signed, and nothing is kept.
        self.assertEqual(passed("false"), "")
        # Whether the line may be empty comes from the job that writes it.
        self.assertIn("          SIGN_RESULT: ${{ needs.sign-windows.result }}\n", upload)
        self.assertNotIn("WINDOWS_SIGNING", upload)
        self.assertNotIn("${{", upload.split("        run: ", 1)[1])

    def test_upload_windows_takes_the_kept_file_and_the_release_that_built_it(self):
        job = self.job("upload-windows")
        self.assertIn("windows-installer", needs(job))
        kept = self.step(job, "name: kept-windows-installer\n")
        self.assertIn("if: needs.windows-installer.outputs.keep == 'true'\n", steps(job)[kept])
        self.assertIn("path: windows-release\n", steps(job)[kept])
        upload = self.step(job, 'upload-desktop-windows.sh "$VERSION"')
        self.assertLess(self.step(job, "pattern: desktop-windows-*"), kept)
        self.assertLess(kept, upload)
        for name, output in (("KEPT", "keep"), ("BUILT", "built")):
            self.assertIn(f"INSTALLER_{name}: ${{{{ needs.windows-installer.outputs.{output} }}}}\n", steps(job)[upload])
        # FILES_SHA256 says every file's hash, the kept one's too.
        self.assertNotIn("INSTALLER_SHA256", job)

    def test_the_installers_build_step_stays_as_it_was_for_the_last_file(self):
        # The step is no file of installer/, so windows-installer does not see it change.
        ask = "a change here needs a new installer: raise version in installer/Cargo.toml"
        job = self.job("build-windows")
        step = steps(job)[self.step(job, "name: Build harness-install.exe\n")]
        self.assertEqual(step.rstrip(), """name: Build harness-install.exe
        if: matrix.arch == 'x64' && needs.windows-installer.outputs.keep != 'true'
        working-directory: installer
        env:
          HARNESS_INSTALL_BASE: https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/
          HARNESS_INSTALL_VERSION: ${{ env.VERSION }}
        run: |
          cargo build --locked --release --target ${{ matrix.target }}
          if ($LASTEXITCODE -ne 0) { throw "harness-install build failed ($LASTEXITCODE)" }
          Copy-Item -LiteralPath 'target/${{ matrix.target }}/release/harness-install.exe' -Destination '../windows-release/Tim-install.exe'""", ask)
        # The job's own environment reaches the build too.
        self.assertIn("\n    env:\n      VERSION: ${{ needs.version.outputs.version }}\n    defaults:\n", job, ask)
        self.assertIn("arch: x64, target: x86_64-pc-windows-msvc }", job, ask)

    # What runs, worked out from the jobs' own conditions.
    RELEASE = {"github.event_name": "push", "github.ref": "refs/tags/v1.5.2_desktop", "github.ref_name": "v1.5.2_desktop",
               "vars.WINDOWS_SIGNING": "required"}

    def dispatch(self, **inputs):
        return dict(self.RELEASE, **{"github.event_name": "workflow_dispatch", "github.ref": "refs/heads/main",
                                     "inputs.version": "1.5.2"}, **{f"inputs.{name}": value for name, value in inputs.items()})

    def test_the_installer_check_runs_its_own_job_and_no_other(self):
        for others in ((), ("prepare_only",), ("test_candidate_reuse",), ("test_publication",)):
            with self.subTest(others=others):
                self.assertEqual(ran(self.jobs, self.dispatch(test_installer=True, **dict.fromkeys(others, True))),
                                 {"windows-installer"})

    def test_every_other_run_is_as_it_was_with_the_choice_beside_it(self):
        release = {"version", "preflight", "windows-installer", "build-macos", "sign-macos", "upload-macos",
                   "build-linux", "sign-linux", "upload-linux", "build-windows", "sign-windows", "upload-windows", "publish", "github-release", "cleanup"}
        self.assertEqual(ran(self.jobs, self.RELEASE), release)
        self.assertEqual(ran(self.jobs, dict(self.RELEASE, **{"vars.WINDOWS_SIGNING": None})), release - {"sign-windows"})
        self.assertEqual(ran(self.jobs, self.dispatch(prepare_only=True)),
                         release - {"publish", "github-release"} | {"candidate"})
        self.assertEqual(ran(self.jobs, dict(self.RELEASE, **{"needs.preflight.outputs.reused": "true"})),
                         {"version", "preflight", "windows-installer", "publish", "github-release", "cleanup"})
        self.assertEqual(ran(self.jobs, self.dispatch(test_publication=True)), {"publication-test"})
        self.assertEqual(ran(self.jobs, {"github.event_name": "schedule"}), {"expire-candidates"})

    def test_a_stop_of_any_macos_job_publishes_nothing(self):
        for name in ("build-macos", "sign-macos", "upload-macos"):
            for values, last in ((self.RELEASE, "publish"), (self.dispatch(prepare_only=True), "candidate")):
                with self.subTest(name=name, last=last):
                    self.assertIn(last, ran(self.jobs, values))
                    self.assertNotIn(last, ran(self.jobs, values, failed=(name,)))

    def test_a_stop_of_windows_installer_stops_the_release_before_anything_is_built(self):
        # A platform that uploads beside a stop uses the version up: cleanup takes its part away, so a rerun of the
        # failed jobs has none to publish, and a macOS build made again has other bytes (RELEASE.md).
        for values in (self.RELEASE, dict(self.RELEASE, **{"vars.WINDOWS_SIGNING": None}), self.dispatch(prepare_only=True),
                       dict(self.RELEASE, **{"needs.preflight.outputs.reused": "true"})):
            with self.subTest(values=values):
                self.assertEqual(ran(self.jobs, values, failed=("windows-installer",)),
                                 {"version", "windows-installer", "cleanup"})

    def test_the_installer_check_is_titled_as_one_and_never_as_a_candidate(self):
        text = (ROOT / ".github/workflows/release-desktop.yml").read_text()
        title = re.search(r"(?m)^run-name: (.+)$", text)[1]

        def titled(values):
            return re.sub(r"\$\{\{(.+?)\}\}", lambda found: str(expression(found[1], values)), title)

        self.assertEqual(titled(self.dispatch(test_installer=True)), "Desktop installer check 1.5.2")
        self.assertEqual(titled(self.dispatch(test_installer=True, prepare_only=True)), "Desktop installer check 1.5.2")
        # desktop-release-candidate.py finds a candidate by this title.
        self.assertEqual(titled(self.dispatch(prepare_only=True)), "Desktop candidate 1.5.2")
        self.assertEqual(titled(self.RELEASE), "Desktop release v1.5.2_desktop")
        self.assertIn("-${{ inputs.test_installer }}\n", re.search(r"(?m)^  group: desktop-release-\$.+\n", text)[0])
        self.assertRegex(text, r"(?m)^      test_installer:\n        description: .+\n        type: boolean\n        default: false$")

    def test_the_bridge_is_gone_from_the_release(self):
        # The bridge was 1.4.77 (RELEASE.md, "Tim: the bridge release"): no switch, no flag, no Harness-shaped file.
        text = (ROOT / ".github/workflows/release-desktop.yml").read_text()
        for word in ("DESKTOP_BRIDGE", "--bridge", "--update-pair", "--candidate", "harness_shaped_zip",
                     "Harness-linux", "Harness-macos", "Harness-windows"):
            with self.subTest(word=word):
                self.assertNotIn(word, text)
        # The preflight asks GitHub nothing: no token on the step that checks the live manifest.
        job = self.job("preflight")
        check = steps(job)[self.step(job, "--check-only")]
        self.assertNotIn("GH_TOKEN", check)

    def test_upload_windows_checks_out_every_script_its_upload_runs(self):
        # A file left out of the sparse checkout fails the upload with "can't open file".
        upload = (ROOT / "desktop/scripts/upload-desktop-windows.sh").read_text()
        ran = set(re.findall(r'"\$REPO/([\w./-]+)"', upload))
        self.assertEqual(ran, {"desktop/scripts/check-windows-zip.py", "scripts/gcs_put_once.py", "scripts/verify-desktop-release.py"})
        self.assertLessEqual(ran, checkout(self.job("upload-windows")))

    def test_build_windows_names_tims_files_and_signing_keeps_them(self):
        build = self.job("build-windows")
        self.assertIn("-Destination 'windows-release/Tim-windows-${{ matrix.arch }}.zip'", build)
        self.assertIn("-Destination '../windows-release/Tim-install.exe'", build)
        sign = self.job("sign-windows")
        self.assertIn('"windows-release/desktop-windows-$arch/Tim-windows-$arch.zip"', sign)
        self.assertNotIn("Harness-windows", sign)
        self.assertNotIn("harness-install.exe", sign)

    def test_the_release_notes_list_tims_files(self):
        release = steps(self.job("github-release"))[self.step(self.job("github-release"), "| Windows x64 |")]
        for name in ("Tim-macos-arm64.dmg", "Tim-macos.dmg", "Tim-linux-x64.AppImage", "Tim-linux-arm64.AppImage",
                     "Tim-install.exe", "Tim-windows-x64.zip", "Tim-windows-arm64.zip"):
            with self.subTest(name=name):
                self.assertIn(f"[{name}](${{base}}/{name})", release)
        self.assertNotRegex(release, r"\[(Harness-|harness-install)")
        # The bridge's own notes, what moved from Harness to Tim, went out once with 1.4.77.
        self.assertNotIn("Harness is now Tim", release)

    def test_the_release_and_its_fallback_notes_are_titled_tim(self):
        job = self.job("github-release")
        self.assertIn("name: Tim ${{ needs.version.outputs.version }}\n", job)
        self.assertIn("printf 'Tim %s\\n\\n' \"$VERSION\"", job)
        self.assertNotIn("Harness Desktop", job)

    def test_no_other_job_names_the_signing_key(self):
        self.assertEqual({name for name, job in self.jobs.items() if "TAURI_SIGNING" in job}, {"sign-linux"})

    def test_preflight_outlasts_the_wait_for_a_candidate_and_the_check_of_its_files(self):
        candidate = (ROOT / "scripts/desktop-release-candidate.py").read_text()
        wait = int(re.search(r"(?m)^MAX_AGE_SECONDS = (\d+)$", candidate).group(1))
        minutes = int(re.search(r"(?m)^    timeout-minutes: (\d+)", self.job("preflight")).group(1))
        # Nine files, three at a time, 90 s each at most; and the job's own steps before.
        self.assertGreaterEqual(minutes * 60, wait + 3 * 90 + 120)

    def test_preflight_has_the_key_a_reused_candidates_linux_signatures_are_checked_against(self):
        self.assertIn("            /device-app/src-tauri/tauri.conf.json\n", self.job("preflight"))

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

    def test_the_manifest_to_write_is_one_plain_file_name(self):
        job = self.job("version")
        step = steps(job)[self.step(job, "id: resolve")]
        product = "harness/desktop/metadata.json"
        for given, written in (("", product), (product, product),
                               ("harness/desktop/metadata-test.json", "harness/desktop/metadata-test.json"),
                               ("harness/desktop/a.json\nscratch_prefix=harness/desktop", None),
                               ("harness/desktop/1.5.4/a.json", None), ("harness/desktop/../a.json", None),
                               ("harness/cli/metadata.json", None), ("harness/desktop/metadata.json ", None),
                               ("harness/desktop/metadata", None)):
            with self.subTest(given=given), tempfile.TemporaryDirectory() as folder:
                done, output = run_step(step, folder, REF_NAME="main", INPUT_VERSION="1.5.4", INPUT_METADATA_PATH=given,
                                        PREPARE_ONLY="false", TEST_REUSE="false", GCS_BUCKET="bucket", GITHUB_RUN_ID="7",
                                        GITHUB_RUN_ATTEMPT="1", GITHUB_STEP_SUMMARY=str(Path(folder, "summary")))
                if written is None:
                    self.assertNotEqual(done.returncode, 0)
                    self.assertEqual(output, "")
                    self.assertIn("::error::metadata_path", done.stdout)
                else:
                    self.assertEqual(done.returncode, 0, done.stderr)
                    self.assertIn(f"\nmetadata_path={written}\n", output)

    def test_cleanup_removes_only_its_own_runs_objects(self):
        internal = jobs((ROOT / ".github/workflows/desktop-internal-build.yml").read_text())["build-macos"]
        cleanup, token = self.job("cleanup"), "a" * 32
        scratch, check, unlisted = "harness/desktop/.ci/", "harness/desktop/.candidate-check/", "harness/desktop-internal/"
        for job, name, variable, command, own, others in (
                (cleanup, "Remove the scratch manifests", "SCRATCH_PREFIX", "rm -r gs://bucket/{}",
                 (f"{scratch}7-1", f"{scratch}7-12"), (f"{scratch}8-1", f"{scratch}7-1/..", "harness/desktop", "")),
                (cleanup, "Remove failed or consumed candidate packages", "TEST_PREFIX", "rm --recursive gs://bucket/{}/",
                 (f"{check}7-1", f"{check}7-12"), (f"{check}8-1", f"{check}7-1/..", "harness/desktop")),
                (internal, "Remove this test build's disposable objects", "PREFIX", "rm --recursive gs://bucket/{}/",
                 (unlisted + token,), (f"{unlisted}{token}/..", "harness/desktop", ""))):
            step = steps(job)[self.step(job, f"name: {name}")]
            for prefix in own + others:
                with self.subTest(step=name, prefix=prefix), tempfile.TemporaryDirectory() as folder:
                    tool, calls = Path(folder, "gcloud"), Path(folder, "calls")
                    tool.write_text('#!/bin/bash\necho "$*" >> "$CALLS"\n')
                    tool.chmod(0o755)
                    calls.write_text("")
                    given = {"OWN_CANDIDATE": "", "REUSED_CANDIDATE": "", "CANDIDATE_RESULT": "", "PUBLISH_RESULT": "",
                             "METADATA_PATH": "", "BUILD_OUTCOME": "success", variable: prefix}
                    # The second attempt: a rerun of the failed jobs alone keeps the first one's prefix.
                    done, _ = run_step(step, folder, **given, CALLS=str(calls), GCS_BUCKET="bucket", GITHUB_RUN_ID="7",
                                       GITHUB_RUN_ATTEMPT="2", PATH=f"{folder}{os.pathsep}{os.environ['PATH']}")
                    self.assertEqual(done.returncode == 0, prefix in own, done.stderr)
                    self.assertEqual("::error::" in done.stdout, prefix in others)
                    self.assertEqual(calls.read_text(),
                                     f"storage {command.format(prefix)}\n" if prefix in own else "")

    def test_a_signed_build_uses_nothing_an_earlier_run_kept(self):
        # Reuse compares a candidate's source, not what its build restored.
        used = set()
        for workflow, builds in (("release-desktop.yml", 3), ("desktop-internal-build.yml", 1)):
            text = code((ROOT / ".github/workflows" / workflow).read_text())
            self.assertNotIn("actions/cache", text, workflow)
            used.update(re.findall(r"uses: \./\.github/actions/([\w-]+)", text))
            setups = [step for job in jobs(text).values() if "\n    steps:\n" in job for step in steps(job)
                      if "uses: ./.github/actions/desktop-flutter" in step]
            self.assertEqual(len(setups), builds, workflow)
            for step in setups:
                self.assertIn("\n          restore-cache: 'false'", step, workflow)
        self.assertLessEqual({"desktop-flutter", "desktop-flutter-arm64", "windows-signing"}, used)
        for name in used:
            action = code((ROOT / ".github/actions" / name / "action.yml").read_text())
            for step in re.split(r"(?m)^    - ", action):
                with self.subTest(action=name, step=step.split("\n", 1)[0]):
                    if "uses: actions/cache/restore@" in step:
                        self.assertIn("\n      if: inputs.restore-cache == 'true'\n", step)
                    elif "uses: actions/cache/save@" in step:
                        self.assertIn("\n      if: inputs.save-cache == 'true' && ", step)
                    else:
                        self.assertNotIn("actions/cache", step)
                    if "uses: subosito/flutter-action@" in step:
                        self.assertIn("\n        cache: false\n        pub-cache: false\n", step)
                    if "uses: azure/artifact-signing-action@" in step:   # it caches what it signs with, unless told not to
                        self.assertIn("\n        cache-dependencies: false\n", step)

    def test_only_a_release_removes_the_candidate_it_reused(self):
        job = self.job("cleanup")
        # A job it does not wait for would give an empty value.
        self.assertLessEqual({"version", "preflight", "candidate", "publish"}, needs(job))
        step = steps(job)[self.step(job, "name: Remove failed or consumed candidate packages")]
        # Read from the job, as GitHub fills them: a value the step no longer takes is not made up here.
        given = dict(re.findall(r"(?m)^          (\w+): \$\{\{ (\S+) \}\}$", step))
        test = "harness/desktop/.candidate-check/7-1"
        candidate = "harness/desktop-candidates/5-1-" + "a" * 32
        removed = f"-I scripts/desktop-release-candidate.py remove --prefix {candidate}"
        disposable = f"storage rm --recursive gs://bucket/{test}/"
        product = "harness/desktop/metadata.json"
        for name, metadata, prefix, published, expected in (
            ("a release", product, "", "success", [removed]),
            ("a release that stopped", product, "", "failure", []),
            ("a promotion check", f"{test}/metadata.json", test, "success", [disposable]),
            ("a dry run", "harness/desktop/metadata-test.json", "", "success", []),
        ):
            with self.subTest(run=name), tempfile.TemporaryDirectory() as folder:
                tools = Path(folder, "bin")
                tools.mkdir()
                for tool in ("python3", "gcloud"):
                    Path(tools, tool).write_text('#!/bin/bash\necho "$*" >> "$CALLS"\n')
                    Path(tools, tool).chmod(0o755)
                calls = Path(folder, "calls")
                calls.write_text("")
                values = {"needs.version.outputs.candidate_prefix": "",
                          "needs.preflight.outputs.candidate_prefix": candidate,
                          "needs.candidate.result": "skipped", "needs.publish.result": published,
                          "needs.version.outputs.metadata_path": metadata, "needs.version.outputs.test_prefix": prefix}
                done, _ = run_step(step, folder, **{key: values[source] for key, source in given.items()},
                                   PATH=f"{tools}{os.pathsep}{os.environ['PATH']}", CALLS=str(calls),
                                   GCS_BUCKET="bucket", GITHUB_RUN_ID="7", GITHUB_RUN_ATTEMPT="1")
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(calls.read_text().splitlines(), expected)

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
            "preflight", "build-macos", "sign-macos", "upload-macos", "upload-linux", "upload-windows", "cleanup", "candidate", "expire-candidates",
            "publication-test")} | {"desktop-internal-build.yml:build-macos"})


class ManifestWriteCheckoutTests(unittest.TestCase):
    def test_every_job_that_publishes_macos_checks_out_the_manifest_write(self):
        # upload-desktop.sh writes its keys through scripts/gcs_manifest.py (#5421), checks them with it before it
        # uploads, and sources lib/gcs.sh for its hash: a sparse checkout without one fails the macOS publish.
        upload = (ROOT / "desktop/scripts/upload-desktop.sh").read_text()
        self.assertIn('MANIFEST_PY="$APP_DIR/../scripts/gcs_manifest.py"', upload)
        self.assertIn('source "$APP_DIR/../cli/scripts/lib/gcs.sh"', upload)
        for workflow, name in (("release-desktop.yml", "sign-macos"), ("release-desktop.yml", "upload-macos"),
                               ("desktop-internal-build.yml", "build-macos")):
            with self.subTest(workflow=workflow, job=name):
                job = jobs((ROOT / ".github/workflows" / workflow).read_text())[name]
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
