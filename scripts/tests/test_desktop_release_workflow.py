"""release-desktop.yml, read from its text as device-app/scripts/test_release_workflow.py reads release-device.yml:
which jobs run build code, which one holds the Tauri key and which ones hold the bucket. Nothing runs."""
import fnmatch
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


def expression(text, values):
    """A workflow expression's value, as GitHub works it out: values holds each context name, a missing one is null."""
    parts = re.split(r"('[^']*')", text)
    for index in range(0, len(parts), 2):
        part = re.sub(r"\b(?:github|inputs|needs|vars)(?:\.[\w-]+)+", lambda name: f"values.get({name[0]!r})", parts[index])
        parts[index] = re.sub(r"!(?!=)", " not ", part).replace("&&", " and ").replace("||", " or ")
    return eval("".join(parts).strip(), {"values": values, "always": lambda: True, "cancelled": lambda: False,
                                         "startsWith": lambda text, start: (text or "").startswith(start),
                                         "format": lambda text, *args: text.format(*args)})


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
        # The versioned files are already uploaded by then: a failed job would cost the version, a rerun's new bytes
        # being refused at the same path (gcs_put_once.py).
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
        # Moved in, moved back, and recorded.
        self.assertEqual(len(moves), 3)
        for move, does in zip(moves, (r"Move-Item", r"Move-Item", r"\$files \+=")):
            self.assertRegex(move, rf"^if \(\$env:INSTALLER_KEPT -ne 'true'\) \{{ {does} .+ \}}$")
        for index in (index for index, step in enumerate(steps(sign)) if "Tim-install.exe" in step):
            self.assertIn("INSTALLER_KEPT: ${{ needs.windows-installer.outputs.keep }}\n", steps(sign)[index])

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
        release = {"version", "preflight", "windows-installer", "build-macos", "build-linux", "sign-linux", "upload-linux",
                   "build-windows", "sign-windows", "upload-windows", "publish", "github-release", "cleanup"}
        self.assertEqual(ran(self.jobs, self.RELEASE), release)
        self.assertEqual(ran(self.jobs, dict(self.RELEASE, **{"vars.WINDOWS_SIGNING": None})), release - {"sign-windows"})
        self.assertEqual(ran(self.jobs, self.dispatch(prepare_only=True)),
                         release - {"publish", "github-release"} | {"candidate"})
        self.assertEqual(ran(self.jobs, dict(self.RELEASE, **{"needs.preflight.outputs.reused": "true"})),
                         {"version", "preflight", "windows-installer", "publish", "github-release", "cleanup"})
        self.assertEqual(ran(self.jobs, self.dispatch(test_publication=True)), {"publication-test"})
        self.assertEqual(ran(self.jobs, {"github.event_name": "schedule"}), {"expire-candidates"})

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
        ran = {f"desktop/scripts/{name}" for name in re.findall(r'"\$REPO/desktop/scripts/([\w.-]+)"', upload)}
        self.assertEqual(ran, {"desktop/scripts/check-windows-zip.py"})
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
