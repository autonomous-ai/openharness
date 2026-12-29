"""release-device.yml, read from its text as scripts/tests/test_ci_plan.py reads ci.yml: which jobs run for which
platforms, where the secrets and the signing identity are, and the order Windows is signed in. Only the steps that hand
a sum from job to job run, in a temp folder with shims first on PATH."""
import hashlib
import itertools
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import textwrap
import unittest

SCRIPTS = Path(__file__).resolve().parent
WORKFLOWS = SCRIPTS.parents[1] / ".github" / "workflows"
WINDOWS_JOBS = ("tauri-cli-windows", "build-windows", "sign-windows", "check-windows")
MACOS_JOBS = ("tauri-cli-macos", "build-macos", "sign-macos", "check-macos")
# The key the installed apps have, from the commit: never from a file a job downloaded.
COMMITTED_KEY = ("PUBKEY=\"$(python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))[\"plugins\"][\"updater\"]"
                 "[\"pubkey\"])' device-app/src-tauri/tauri.conf.json)\"\n")
UPDATER_KEY = {"TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"}
SIGNING = "uses: ./.github/actions/windows-signing"
# Tauri's object form, so each path is one argument and needs no quoting.
SIGN_COMMAND = ('"signCommand":{"cmd":"pwsh","args":["-NoProfile","-NonInteractive","-ExecutionPolicy","Bypass",'
                '"-File","\'"$script"\'","\'"$folder"\'","%1"]}')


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


def leg_outputs(job, step):
    """What each leg of job's matrix gives as x64 and arm64, whatever its step set: here both names."""
    given = dict(re.findall(r"(?m)^      (x64|arm64): \$\{\{ (.+) \}\}$", header(job)))
    legs = {}
    for leg in ("x64", "arm64"):
        values = {"matrix.arch": leg, **{f"steps.{step}.outputs.{arch}": f"{arch}'s sum" for arch in ("x64", "arm64")}}
        legs[leg] = {name: eval(re.sub(r"\b(?:matrix|steps)(?:\.\w+)+", lambda key: repr(values.get(key[0])), text)
                                .replace("&&", "and").replace("||", "or")) for name, text in given.items()}
    return legs


# Each leg gives its own name only: an empty output is not set, so the legs never write over each other's.
OWN_NAMES = {"x64": {"x64": "x64's sum", "arm64": ""}, "arm64": {"x64": "", "arm64": "arm64's sum"}}


def dotted(sum):
    """A sum as a job output carries it: a dot after each character."""
    return "".join(f"{character}." for character in sum)


# sha256sum as Git Bash has it (binary mark) and as Linux has it; the other tools the steps call.
SHA256SUM = f'''#!{sys.executable}
import hashlib, os, sys
print(hashlib.sha256(sys.stdin.buffer.read()).hexdigest() + os.environ["SUM_MARK"])
'''
SHIMS = {
    "sha256sum": SHA256SUM,
    "cygpath": '#!/bin/sh\nshift\necho "$1"\n',
}
# device-manifest.py: `--out` writes the sums file; `--check`, test_device_manifest.py's to test, refuses REFUSED. Python
# code given as text runs.
SHIMS["python"] = SHIMS["python3"] = (
    f'#!/bin/sh\ncase "$*" in "-c "*) exec "{sys.executable}" "$@" ;; *"--part $REFUSED --check"*) exit 1 ;; '
    '*" --out "*) shift $(($# - 1)); printf %s "$SUMS" > "$1" ;; esac\n')


class ReleaseWorkflowTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.text = (WORKFLOWS / "release-device.yml").read_text()
        cls.jobs = jobs(cls.text)
        cls.desktop = (WORKFLOWS / "release-desktop.yml").read_text()

    def job(self, name):
        if name not in self.jobs:
            self.fail(f"release-device.yml has no {name} job")
        return self.jobs[name]

    def step(self, job, text):
        """The index of the one step of job that holds text."""
        found = [index for index, step in enumerate(steps(job)) if text in step]
        self.assertEqual(len(found), 1, f"steps holding {text!r}: {len(found)}")
        return found[0]

    def run_step(self, job, text, folder, **env):
        """The one step of job that holds text, its script run by bash in folder as the job's runner runs it."""
        step = steps(self.job(job))[self.step(self.job(job), text)]
        script = textwrap.dedent(step.split("\n        run: |\n", 1)[1])
        shims = Path(folder, "shims")
        shims.mkdir(exist_ok=True)
        for name, body in SHIMS.items():
            (shims / name).write_text(body)
            (shims / name).chmod(0o755)
        for name in ("GITHUB_OUTPUT", "GITHUB_PATH"):
            Path(folder, name).write_text("")
            env[name] = str(Path(folder, name))
        return subprocess.run(["bash", "-c", script], cwd=folder, capture_output=True, text=True, timeout=30,
                              env=dict(os.environ, PATH=f"{shims}:{os.environ['PATH']}", **env))

    def refused(self, sum):
        """Every other form of the right sum: plain, dotted by half, cut, longer, upper-case, another sum's."""
        right = dotted(sum)
        return [sum, right[:64] + right[64:].replace(".", ""), sum[:32] + dotted(sum[32:]), right[:-1], right[:-2],
                right + "0.", right.upper(), f" {right}", f"{right} ", f"{right}\n", dotted("0" * 64)]

    def take_for_signing(self, change=lambda folder: None, **env):
        """sign-windows's step that takes the Tauri CLI and the exes, over folders change alters, with right sums but
        env's: how it ended, what it put on PATH, and what it left to sign."""
        files = {"tauri/cargo-tauri.exe": b"the Tauri CLI", "unsigned/device-windows-x64-unsigned/harness-device.exe": b"x64",
                 "unsigned/device-windows-arm64-unsigned/harness-device.exe": b"arm64"}
        sums = [dotted(hashlib.sha256(data).hexdigest()) for data in files.values()]
        with tempfile.TemporaryDirectory() as folder:
            for name, data in files.items():
                Path(folder, name).parent.mkdir(parents=True)
                Path(folder, name).write_bytes(data)
            change(Path(folder))
            done = self.run_step("sign-windows", "TAURI_CLI_SHA256:", folder, SUM_MARK=" *-", **{
                **dict(zip(("TAURI_CLI_SHA256", "X64_SHA256", "ARM64_SHA256"), sums)), **env})
            left = {path.relative_to(folder).as_posix(): path.read_bytes() for path in Path(folder).glob("sign/*/*")}
            return done, Path(folder, "GITHUB_PATH").read_text(), left

    def test_the_exes_are_signed_only_as_build_windows_recorded_them(self):
        done, path, left = self.take_for_signing()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(left, {"sign/x64/harness-device.exe": b"x64", "sign/arm64/harness-device.exe": b"arm64"})
        for arch in ("x64", "arm64"):
            name, artifact = f"{arch.upper()}_SHA256", f"unsigned/device-windows-{arch}-unsigned"
            changes = [dict(change=lambda folder: (folder / artifact / "harness-device.exe").write_bytes(b"another")),
                       dict(change=lambda folder: (folder / artifact / "harness-device.exe").unlink()),
                       # The artifact holds its exe alone.
                       dict(change=lambda folder: (folder / artifact / "another.dll").write_bytes(b""))]
            changes += [{name: sum} for sum in self.refused(hashlib.sha256(arch.encode()).hexdigest())]
            for index, change in enumerate(changes):
                with self.subTest(arch=arch, change=index):
                    done, path, left = self.take_for_signing(**change)
                    self.assertEqual((done.returncode, path, left), (1, "", {}), done.stdout + done.stderr)
                    self.assertIn(f"::error::The {arch} artifact is not the exe build-windows recorded; nothing was signed: "
                                  "Re-run all jobs\n", done.stdout)
            with self.subTest(arch=arch, missing=True):
                done, path, left = self.take_for_signing(**{name: ""})
                self.assertEqual((done.returncode, path, left), (1, "", {}), done.stdout + done.stderr)
                self.assertIn(f"::error::build-windows handed on no sha256 of the {arch} exe; nothing was signed: "
                              "Re-run all jobs\n", done.stdout)

    def test_build_windows_records_each_exe_under_its_architectures_name(self):
        job = self.job("build-windows")
        self.assertEqual(leg_outputs(job, "take"), OWN_NAMES)
        take = steps(job)[self.step(job, "id: take\n")]
        order = [take.index(text) for text in ("Copy-Item ", "Get-FileHash -Algorithm SHA256 -LiteralPath unsigned/",
                                               'Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "${{ matrix.arch }}=$sum"')]
        self.assertEqual(order, sorted(order))
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", take)
        sign = self.job("sign-windows")
        step = steps(sign)[self.step(sign, "TAURI_CLI_SHA256:")]
        for arch in ("x64", "arm64"):
            self.assertIn(f"{arch.upper()}_SHA256: ${{{{ needs.build-windows.outputs.{arch} }}}}\n", step)

    def test_the_tauri_cli_runs_only_with_the_sum_its_job_handed_on(self):
        cli = b"the Tauri CLI"
        right = hashlib.sha256(cli).hexdigest()

        def take(sum, change=lambda folder: None):
            done, path, _ = self.take_for_signing(change, TAURI_CLI_SHA256=sum)
            return done, path

        done, path = take(dotted(right))
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertTrue(path.endswith("/tauri\n"), path)
        for sum, change in [(sum, lambda folder: None) for sum in self.refused(right)] + [
                (dotted(right), lambda folder: (folder / "tauri/cargo-tauri.exe").unlink())]:
            with self.subTest(sum=sum):
                done, path = take(sum, change)
                self.assertEqual((done.returncode, path), (1, ""), done.stdout + done.stderr)
                self.assertIn("::error::The tauri-cli-windows artifact is not the Tauri CLI that job made: Re-run all jobs\n",
                              done.stdout)
        done, path = take("")
        self.assertEqual((done.returncode, path), (1, ""), done.stdout + done.stderr)
        self.assertIn("::error::tauri-cli-windows handed on no sha256 of the Tauri CLI: rerun the job tauri-cli-windows; "
                      "the jobs after it follow\n", done.stdout)

    # Each part, the job that records its sums and the name publish reads them under.
    PARTS = (("macos", "sign-macos", "MACOS_SUMS"), ("windows", "sign-windows", "WINDOWS_SUMS"),
             ("linux-x64", "sign-linux", "LINUX_X64_SUMS"), ("linux-arm64", "sign-linux", "LINUX_ARM64_SUMS"))

    def test_publish_reads_back_the_sums_each_job_wrote(self):
        sums = '{"a file": "its sum"}'
        right = hashlib.sha256(sums.encode()).hexdigest()
        # sign-linux records both of its parts.
        for job, names in (("sign-macos", ["sha256"]), ("sign-windows", ["sha256"]), ("sign-linux", ["x64", "arm64"])):
            with self.subTest(writes=job), tempfile.TemporaryDirectory() as folder:
                for arch in ("x64", "arm64"):
                    Path(folder, "out", arch).mkdir(parents=True)
                done = self.run_step(job, "device-manifest.py sums", folder, SUMS=sums, RUNNER_TEMP=folder, REFUSED="none",
                                     SUM_MARK=" *-" if job == "sign-windows" else "  -")
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(Path(folder, "GITHUB_OUTPUT").read_text(),
                                 "".join(f"{name}={dotted(right)}\n" for name in names))

        def check(**env):
            with tempfile.TemporaryDirectory() as folder:
                self.make_parts(folder, sums)
                done = self.check_parts(folder, dotted(right), **env)
                self.assertEqual(Path(folder, "out").exists(), done.returncode == 0)
                return done

        done = check()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        for part, job, name in self.PARTS:
            for sum in self.refused(right):
                with self.subTest(part=part, sum=sum):
                    done = check(**{name: sum})
                    self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                    self.assertIn(f"::error::The {part} artifact's sums are not the ones {job} recorded: Re-run all jobs\n",
                                  done.stdout)
            with self.subTest(missing=part):
                done = check(**{name: ""})
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn(f"::error::{job} handed on no sha256 of the {part} sums: Re-run all jobs\n", done.stdout)
        # macOS alone needs its own sums and no other.
        others = {name: "" for part, _, name in self.PARTS if part != "macos"}
        self.assertEqual(check(PLATFORMS="macos", **others).returncode, 0)
        self.assertEqual(check(PLATFORMS="macos", MACOS_SUMS="", **others).returncode, 1)

    def make_parts(self, folder, sums):
        """The folder of each part's artifact as publish downloads it: its sums and a file."""
        parts = [Path(folder, f"parts/harness-device-1.2.3{part}") for part in ("", "-windows", "-linux-x64", "-linux-arm64")]
        for part in parts:
            part.mkdir(parents=True)
            (part / "sums.json").write_text(sums)
            (part / f"file-of-{part.name}").write_text("")
        return parts

    def check_parts(self, folder, sum, **env):
        return self.run_step("publish", '--part "$part" --check', folder, VERSION="1.2.3", SUM_MARK="  -", **{
            "PLATFORMS": "all", "REFUSED": "none", **{name: sum for _, _, name in self.PARTS}, **env})

    def test_publish_checks_every_part_before_it_moves_the_first(self):
        sums = "the sums"
        right = dotted(hashlib.sha256(sums.encode()).hexdigest())
        with tempfile.TemporaryDirectory() as folder:
            names = {f"file-of-{part.name}" for part in self.make_parts(folder, sums)}
            done = self.check_parts(folder, right)
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            self.assertEqual({path.name for path in Path(folder, "out").iterdir()}, names)
        for part, job, _ in self.PARTS:
            with self.subTest(refused=part), tempfile.TemporaryDirectory() as folder:
                self.make_parts(folder, sums)
                done = self.check_parts(folder, right, REFUSED=part)
                self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                self.assertIn(f"::error::The {part} artifact's files are not the ones {job} recorded: Re-run all jobs\n",
                              done.stdout)
                self.assertEqual(list(Path(folder).glob("out/*")), [])

    def test_publish_never_moves_a_file_over_another(self):
        sums = "the sums"
        with tempfile.TemporaryDirectory() as folder:
            for part in self.make_parts(folder, sums):
                (part / "one-name").write_text(part.name)
            done = self.check_parts(folder, dotted(hashlib.sha256(sums.encode()).hexdigest()))
            self.assertNotEqual(done.returncode, 0, done.stdout + done.stderr)
            self.assertEqual(Path(folder, "out/one-name").read_text(), "harness-device-1.2.3")

    def test_platforms_is_macos_unless_asked(self):
        found = re.search(r"(?m)^      platforms:\n((?:        .*\n)+)", self.text)
        self.assertIsNotNone(found, "no platforms input")
        self.assertIn("type: choice", found.group(1))
        self.assertIn("options: [macos, all]", found.group(1))
        self.assertIn("default: macos", found.group(1))
        # Said where it is declared: the first Windows and Linux release removes it.
        before = reversed(self.text[:found.start()].splitlines())
        comment = list(itertools.takewhile(lambda line: line.lstrip().startswith("#"), before))
        self.assertTrue(any("temporary" in line.lower() for line in comment), comment)
        # The macOS jobs run whatever the input says, as they did before the input existed.
        for name in MACOS_JOBS:
            with self.subTest(job=name):
                self.assertNotRegex(self.job(name), r"(?m)^    if:")
                self.assertNotIn("platforms", self.job(name))

    def test_windows_and_linux_build_only_for_all(self):
        for name in ("tauri-cli-windows", "build-windows", "build-linux"):
            with self.subTest(job=name):
                self.assertRegex(self.job(name), r"(?m)^    if: inputs\.platforms == 'all'$")
        # Skipped with build-windows: no condition of their own could run them without it.
        self.assertRegex(self.job("sign-windows"), r"(?m)^    needs: \[version, tauri-cli-windows, build-windows\]$")
        self.assertRegex(self.job("check-windows"), r"(?m)^    needs: \[version, sign-windows\]$")
        self.assertRegex(self.job("sign-linux"), r"(?m)^    needs: \[version, build-linux\]$")
        for name in ("sign-windows", "check-windows", "sign-linux"):
            with self.subTest(job=name):
                self.assertNotRegex(self.job(name), r"(?m)^    if:")

    def test_windows_builds_both_archs_on_one_x64_runner(self):
        job = self.job("build-windows")
        self.assertIn("runs-on: windows-latest", job)
        self.assertEqual(re.findall(r"(?m)^          - (\{.+\})$", job),
                         ["{ arch: x64, target: x86_64-pc-windows-msvc }",
                          "{ arch: arm64, target: aarch64-pc-windows-msvc }"])
        self.assertIn("DEVICE_TARGET: ${{ matrix.target }}", header(job))

    def test_the_jobs_that_compile_hold_no_identity_and_no_secret(self):
        for name in ("build-macos", "build-windows", "build-linux"):
            job = self.job(name)
            self.assertIn('release-build.sh compile "$VERSION"', job)
            for text in ("secrets.", "id-token", "environment:", "permissions:", "macos-signing", "sign-update"):
                with self.subTest(job=name, text=text):
                    self.assertNotIn(text, job)
        # Nor from the workflow's own permissions, which every job without its own takes.
        top = re.search(r"(?m)^permissions:\n((?:  .*\n)+)", self.text).group(1)
        self.assertEqual(top, "  contents: read\n")
        # Each other job compiles nothing.
        self.assertEqual({name for name, job in self.jobs.items() if "release-build.sh compile" in job},
                         {"build-macos", "build-windows", "build-linux"})
        job = self.job("build-windows")
        # What it hands on: the unsigned exe alone, for a day. Its Tauri CLI ran beside the build's code.
        upload = steps(job)[self.step(job, "actions/upload-artifact@")]
        self.assertIn("name: device-windows-${{ matrix.arch }}-unsigned", upload)
        self.assertIn("retention-days: 1", upload)
        self.assertIn("harness-device.exe", steps(job)[self.step(job, "Copy-Item")])
        self.assertNotIn("cargo-tauri", job)

    def test_the_tauri_cli_is_made_where_no_app_code_runs(self):
        for name, runner, copy in (("tauri-cli-macos", "macos-15", 'cp "$(command -v cargo-tauri)" tauri/\n'),
                                   ("tauri-cli-windows", "windows-latest", "(Get-Command cargo-tauri).Source")):
            with self.subTest(job=name):
                self.the_tauri_cli_is_made_alone(name, runner, copy)

    def the_tauri_cli_is_made_alone(self, name, runner, copy):
        job = self.job(name)
        self.assertRegex(job, r"(?m)^    needs: version$")
        self.assertIn(f"runs-on: {runner}\n", job)
        self.assertIn("release-setup.sh tauri-cli", job)
        # The app's code is not even checked out: only the release scripts.
        self.assertIn(
            "sparse-checkout: |\n            /device-app/scripts/\n          sparse-checkout-cone-mode: false", job)
        for text in ("secrets.", "id-token", "environment:", "npm", "setup-node", "compile", "release-build.sh",
                     "download-artifact"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        upload = steps(job)[self.step(job, "actions/upload-artifact@")]
        self.assertIn(f"name: {name}\n", upload)
        self.assertIn("path: tauri\n", upload)
        self.assertIn("retention-days: 1", upload)
        self.assertIn(copy, steps(job)[self.step(job, "id: take\n")])

    def test_only_the_signing_job_is_in_the_release_environment_with_an_id_token(self):
        self.job("sign-windows")
        in_environment = {name for name, job in self.jobs.items() if re.search(r"(?m)^    environment:", job)}
        self.assertEqual(in_environment, {"sign-windows"})
        self.assertRegex(self.jobs["sign-windows"], r"(?m)^    environment: release$")
        # sign-windows's token is Azure's signing credential; publish's is GCS's, as before.
        with_token = {name for name, job in self.jobs.items() if "id-token: write" in job}
        self.assertEqual(with_token, {"sign-windows", "publish"})
        self.assertRegex(self.jobs["sign-windows"],
                         r"(?m)^    permissions:\n      contents: read\n      id-token: write\n    \S")

    def test_the_signing_job_compiles_and_installs_nothing(self):
        job = self.job("sign-windows")
        for text in ("cargo install", "cargo build", "npm", "release-setup.sh", "compile", "setup-node",
                     "rust-toolchain", "Install-Module"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        # It runs the Tauri CLI tauri-cli-windows made, from its artifact, and build-windows's exes.
        self.assertIn("pattern: device-windows-*-unsigned", job)
        self.assertIn("actions/download-artifact@", steps(job)[self.step(job, "name: tauri-cli-windows")])
        self.assertIn("cygpath -w \"$PWD/tauri\" >>\"$GITHUB_PATH\"", steps(job)[self.step(job, "GITHUB_PATH")])

    def test_the_signing_job_runs_the_tauri_cli_only_as_its_job_made_it(self):
        # A job that runs the build's code can replace another job's artifact; it cannot set another job's outputs.
        made = self.job("tauri-cli-windows")
        self.assertIn("    outputs:\n      sha256: ${{ steps.take.outputs.sha256 }}\n", header(made))
        take = steps(made)[self.step(made, "Copy-Item")]
        self.assertIn("id: take\n", take)
        self.assertLess(take.index("Copy-Item"), take.index("Get-FileHash -Algorithm SHA256 -LiteralPath tauri/"))
        # A dot after each character of the sum, the one form sign-windows reads.
        self.assertIn(".Hash.ToLowerInvariant() -replace '.', '$0.'\n", take)
        self.assertIn('Add-Content -LiteralPath $env:GITHUB_OUTPUT -Value "sha256=$sum"', take)
        job = self.job("sign-windows")
        path = steps(job)[self.step(job, "GITHUB_PATH")]
        self.assertIn("TAURI_CLI_SHA256: ${{ needs.tauri-cli-windows.outputs.sha256 }}\n", path)
        # The folder holds that CLI alone, checked before it goes on PATH: any other program there would run in place
        # of one a later step names.
        for text in ('"$(ls -A tauri)" != cargo-tauri.exe', '-z "$TAURI_CLI_SHA256"',
                     '''"$(sha256sum <tauri/cargo-tauri.exe | cut -d' ' -f1)" != "${TAURI_CLI_SHA256//./}"'''):
            with self.subTest(text=text):
                self.assertLess(path.index(text), path.rindex("exit 1"))
        self.assertLess(path.rindex("exit 1"), path.index("GITHUB_PATH"))

    def test_publish_takes_the_sums_each_job_recorded(self):
        job = self.job("sign-windows")
        self.assertIn("    outputs:\n      sums: ${{ steps.sums.outputs.sha256 }}\n", header(job))
        sums = steps(job)[self.step(job, "device-manifest.py sums")]
        self.assertIn("id: sums\n", sums)
        self.assertLess(sums.index("device-manifest.py sums"), sums.index('sha256sum <out/sums.json'))
        self.assertIn("    outputs:\n      sums: ${{ steps.sums.outputs.sha256 }}\n", header(self.job("sign-macos")))
        self.assertIn("    outputs:\n      x64: ${{ steps.sums.outputs.x64 }}\n      arm64: ${{ steps.sums.outputs.arm64 }}\n",
                      header(self.job("sign-linux")))
        publish = self.job("publish")
        for name, output in (("MACOS", "sign-macos.outputs.sums"), ("WINDOWS", "sign-windows.outputs.sums"),
                             ("LINUX_X64", "sign-linux.outputs.x64"), ("LINUX_ARM64", "sign-linux.outputs.arm64")):
            self.assertIn(f"      {name}_SUMS: ${{{{ needs.{output} }}}}\n", header(publish) + "\n")
        check = steps(publish)[self.step(publish, '--part "$part" --check')]
        compare = check.index('"$(sha256sum <"$folder/sums.json")" != "${sum//./}  -"')
        self.assertLess(check.index("exit 1", compare), check.index("--check"))

    def test_only_sign_update_holds_the_updater_key_on_windows(self):
        holders = []
        for name in WINDOWS_JOBS:
            job = self.job(name)
            self.assertNotIn("secrets.", header(job))
            holders += [(name, step) for step in steps(job) if "secrets." in step]
        self.assertEqual(len(holders), 1, [name for name, _ in holders])
        name, step = holders[0]
        self.assertEqual(name, "sign-windows")
        self.assertIn('release-build.sh sign-update "$VERSION"', step)
        self.assertEqual(set(re.findall(r"secrets\.(\w+)", step)),
                         {"TAURI_SIGNING_PRIVATE_KEY", "TAURI_SIGNING_PRIVATE_KEY_PASSWORD"})

    def test_the_exes_are_signed_before_the_bundle_and_the_update_signature_last(self):
        job = self.job("sign-windows")
        named = steps(job)
        signing = [index for index, step in enumerate(named) if SIGNING in step]
        self.assertEqual(len(signing), 1)
        bundle = self.step(job, "release-build.sh bundle")
        update = self.step(job, "release-build.sh sign-update")
        # Tauri's sign command signs through the module and the Azure session the signing step leaves in the job.
        self.assertLess(signing[0], bundle)
        self.assertLess(bundle, update)
        # The sums publish trusts are taken here, by the job that made the files, before anything else touches them.
        sums = self.step(job, "device-manifest.py sums")
        self.assertLess(update, sums)
        self.assertLess(sums, self.step(job, "actions/upload-artifact@"))
        # The update signature is made over the installers Tauri's command signed inside the bundle.
        self.assertIn("mv bundle/x64/* bundle/arm64/* out/", named[bundle])
        self.assertIn('sign-update "$VERSION" out', named[update])
        self.assertNotIn("name: Sign the installers\n", job)
        # release-desktop.yml's inputs.
        block = re.search(r"uses: \./\.github/actions/windows-signing\n        with:\n((?:          .*\n)+)",
                          self.desktop).group(1)
        inputs = [line for line in block.splitlines(keepends=True) if not line.lstrip().startswith("path:")]
        self.assertEqual(len(inputs), 7)
        for line in inputs:
            with self.subTest(input=line.strip()):
                self.assertIn(line, named[signing[0]])

    def test_tauri_signs_inside_the_bundle_through_windows_sign(self):
        job = self.job("sign-windows")
        named = steps(job)
        bundle = named[self.step(job, "release-build.sh bundle")]
        # Forward slashes: makensis gets the command as Rust's Debug of it, which doubles backslashes.
        self.assertIn('script="$(cygpath -m "$PWD/device-app/scripts/windows-sign.ps1")"', bundle)
        self.assertIn('folder="$(cygpath -m "$PWD/$release")"', bundle)
        self.assertIn("sign='" + '{"bundle":{"windows":{' + SIGN_COMMAND + "}}}'", bundle)
        self.assertIn('release-build.sh bundle "$VERSION" "bundle/$arch" "$sign"', bundle)
        # The identifiers windows-sign.ps1 reads, none a secret, with the publisher the signing step checks.
        publisher = re.search(r"(?m)^          publisher: (.+)$", named[self.step(job, SIGNING)]).group(1)
        env = re.search(r"(?m)^        env:\n((?:          .*\n)+)", bundle)
        self.assertIsNotNone(env, "the Bundle step has no env")
        env = dict(line.strip().split(": ", 1) for line in env.group(1).splitlines())
        self.assertEqual(env, {"SIGNING_ENDPOINT": "${{ vars.SIGNING_ENDPOINT }}",
                               "SIGNING_ACCOUNT": "${{ vars.SIGNING_ACCOUNT }}",
                               "SIGNING_PROFILE": "${{ vars.SIGNING_PROFILE }}",
                               "WINDOWS_SIGNING_PUBLISHER": publisher})
        self.assertNotIn("secrets.", bundle)
        script = code((SCRIPTS / "windows-sign.ps1").read_text())
        self.assertEqual(set(env), set(re.findall(r"\$env:(\w+)", script)))

    def test_the_sign_command_is_given_only_to_the_release_bundle(self):
        # PR CI's and local bundles have no identity, so they stay unsigned.
        job = self.job("sign-windows")
        self.assertIn("signCommand", steps(job)[self.step(job, "release-build.sh bundle")])
        self.assertEqual(code(self.text).count("signCommand"), 1)
        configs = sorted((SCRIPTS.parent / "src-tauri").glob("tauri*.conf.json"))
        self.assertTrue(configs, "no tauri*.conf.json")
        for config in configs:
            with self.subTest(config=config.name):
                self.assertNotIn("signCommand", config.read_text())

    def test_windows_signing_has_no_switch(self):
        self.assertNotRegex(self.text, r"\bWINDOWS_SIGNING\b")
        self.assertRegex(self.job("check-windows"), r'release-check\.sh out "\$VERSION" "\$PUBKEY" --signed\n')
        # The committed key, as COMMITTED_KEY is.
        self.assertRegex(self.job("check-windows"), r'PUBKEY="\$\(sed -n .+ device-app/src-tauri/tauri\.conf\.json\)"\n')

    def test_check_windows_only_gates(self):
        # It checks sign-windows's artifact, the one publish takes, and hands nothing on: publish trusts no file of its.
        job = self.job("check-windows")
        self.assertIn("name: harness-device-${{ needs.version.outputs.version }}-windows", job)
        self.assertNotIn("upload-artifact", job)
        # Only minisign: no Tauri CLI to build and no npm package to run.
        self.assertIn("release-setup.sh minisign", job)
        self.assertNotIn("setup-node", job)

    def test_linux_builds_on_ubuntu_22_04_for_both_archs(self):
        job = self.job("build-linux")
        self.assertIn("runs-on: ${{ matrix.runner }}", job)
        entries = re.findall(r"(?m)^          - (\{ runner: .+ \})$", job)
        self.assertEqual(entries, ["{ runner: ubuntu-22.04, arch: x64 }", "{ runner: ubuntu-22.04-arm, arch: arm64 }"])
        # Desktop's runners: its Linux build links the oldest glibc it supports.
        for entry in entries:
            self.assertIn(f"          - {entry}\n", jobs(self.desktop)["build-linux"])
        # release-setup.sh installs Tauri's packages through PR CI's apt installer.
        self.assertIn("            /scripts/apt-install.sh\n", job)

    def take_the_appimages(self, change=lambda folder: None, **env):
        """sign-linux's step that takes the AppImages, over a folder change alters: how it ended and what it left."""
        files = {f"Harness-Device-linux-{arch}.AppImage": arch.encode() for arch in ("x64", "arm64")}
        recorded = " ".join(f"{name}={dotted(hashlib.sha256(data).hexdigest())}" for name, data in files.items())
        with tempfile.TemporaryDirectory() as folder:
            Path(folder, "scripts").mkdir()
            shutil.copy(WORKFLOWS.parents[1] / "scripts/check-recorded.sh", Path(folder, "scripts"))
            Path(folder, "unsigned").mkdir()
            for name, data in files.items():
                Path(folder, "unsigned", name).write_bytes(data)
            change(Path(folder, "unsigned"))
            done = self.run_step("sign-linux", "RECORDED:", folder, SUM_MARK="  -", **{"RECORDED": recorded, **env})
            left = {path.relative_to(folder).as_posix(): path.read_bytes() for path in Path(folder).glob("out/*/*")}
            return done, left

    def test_the_appimages_are_signed_only_as_build_linux_recorded_them(self):
        both = {f"out/{arch}/Harness-Device-linux-{arch}.AppImage": arch.encode() for arch in ("x64", "arm64")}
        done, left = self.take_the_appimages()
        self.assertEqual((done.returncode, left), (0, both), done.stdout + done.stderr)
        # A file nobody recorded stays behind: the step that signs never sees it.
        done, left = self.take_the_appimages(lambda folder: (folder / "another.AppImage").write_bytes(b"another"))
        self.assertEqual((done.returncode, left), (0, both), done.stdout + done.stderr)
        for arch in ("x64", "arm64"):
            name = f"Harness-Device-linux-{arch}.AppImage"
            for change in (lambda folder: (folder / name).write_bytes(b"another"), lambda folder: (folder / name).unlink()):
                done, left = self.take_the_appimages(change)
                self.assertEqual((done.returncode, left), (1, {}), done.stdout + done.stderr)
        done, left = self.take_the_appimages(RECORDED=" ")
        self.assertEqual((done.returncode, left), (1, {}), done.stdout + done.stderr)
        self.assertIn("::error::build-linux handed on no sha256 of Harness-Device-linux-x64.AppImage", done.stdout)

    def test_build_linux_records_each_appimage_under_its_architectures_name(self):
        job = self.job("build-linux")
        self.assertEqual(leg_outputs(job, "take"), OWN_NAMES)
        for arch in ("x64", "arm64"):
            name = f"Harness-Device-linux-{arch}.AppImage"
            with self.subTest(arch=arch), tempfile.TemporaryDirectory() as folder:
                Path(folder, "out").mkdir()
                Path(folder, "out", name).write_bytes(b"an AppImage")
                done = self.run_step("build-linux", "id: take\n", folder, RUNNER_TEMP=folder, ARCH=arch, SUM_MARK="  -")
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual(Path(folder, "GITHUB_OUTPUT").read_text(),
                                 f"{arch}={name}={dotted(hashlib.sha256(b'an AppImage').hexdigest())}\n")
        upload = steps(job)[self.step(job, "actions/upload-artifact@")]
        self.assertIn("name: device-linux-${{ matrix.arch }}-unsigned\n", upload)
        self.assertIn("retention-days: 1", upload)
        sign = self.job("sign-linux")
        self.assertIn("RECORDED: ${{ needs.build-linux.outputs.x64 }} ${{ needs.build-linux.outputs.arm64 }}\n",
                      steps(sign)[self.step(sign, "RECORDED:")])

    def test_only_sign_update_holds_the_updater_key_on_linux(self):
        job = self.job("sign-linux")
        self.assertNotIn("secrets.", header(job))
        update = self.step(job, "release-build.sh sign-update")
        self.assertEqual([index for index, step in enumerate(steps(job)) if "secrets." in step], [update])
        self.assertEqual(set(re.findall(r"secrets\.(\w+)", job)), UPDATER_KEY)
        check = steps(job)[self.step(job, "release-check.sh")]
        self.assertIn(COMMITTED_KEY, check)
        self.assertIn('for arch in x64 arm64; do\n            bash device-app/scripts/release-check.sh "out/$arch" '
                      '"$VERSION" "$PUBKEY"\n          done\n', check)
        order = [self.step(job, "release-setup.sh minisign"), self.step(job, "RECORDED:"), update,
                 self.step(job, "release-check.sh"), self.step(job, "device-manifest.py sums")]
        self.assertEqual(order, sorted(order))
        for arch in ("x64", "arm64"):
            self.assertLess(order[-1], self.step(job, f"path: out/{arch}\n"))
        # It builds and installs nothing but the pinned minisign.
        for text in ("cargo", "npm", "setup-node", "release-build.sh bundle", "apt"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)

    def test_only_the_signing_jobs_and_publish_hold_a_secret(self):
        self.assertEqual({name for name, job in self.jobs.items() if "secrets." in job},
                         {"sign-macos", "sign-windows", "sign-linux", "publish"})

    def take_for_macos(self, change=lambda folder: None, **env):
        """sign-macos's step that takes the Tauri CLI and the app, over folders change alters, with right sums but env's:
        how it ended, what it put on PATH, and what it left to bundle with its mode."""
        # An artifact keeps no mode: what comes out of one can't be run.
        files = {"tauri/cargo-tauri": b"the Tauri CLI", "unsigned/harness-device": b"the app"}
        sums = [dotted(hashlib.sha256(data).hexdigest()) for data in files.values()]
        with tempfile.TemporaryDirectory() as folder:
            for name, data in files.items():
                Path(folder, name).parent.mkdir()
                Path(folder, name).write_bytes(data)
                Path(folder, name).chmod(0o644)
            change(Path(folder))
            done = self.run_step("sign-macos", "TAURI_CLI_SHA256:", folder, **{
                **dict(zip(("TAURI_CLI_SHA256", "APP_SHA256"), sums)), **env})
            left = {path.relative_to(folder).as_posix(): (path.read_bytes(), path.stat().st_mode & 0o777)
                    for path in Path(folder).glob("device-app/**/*") if path.is_file()}
            cli = Path(folder, "tauri/cargo-tauri")
            return done, Path(folder, "GITHUB_PATH").read_text(), left, cli.exists() and cli.stat().st_mode & 0o777

    def test_the_macos_app_is_signed_only_as_build_macos_recorded_it(self):
        done, path, left, cli = self.take_for_macos()
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertTrue(path.endswith("/tauri\n"), path)
        # Where Tauri looks for what a build left, and both can run.
        self.assertEqual((left, cli), (
            {"device-app/src-tauri/target/universal-apple-darwin/release/harness-device": (b"the app", 0o755)}, 0o755))
        for name, job, file, data, what in (
                ("TAURI_CLI_SHA256", "tauri-cli-macos", "tauri/cargo-tauri", b"the Tauri CLI", "cargo-tauri"),
                ("APP_SHA256", "build-macos", "unsigned/harness-device", b"the app", "harness-device")):
            changes = [dict(change=lambda folder: (folder / file).write_bytes(b"another")),
                       dict(change=lambda folder: (folder / file).unlink()),
                       # Each artifact holds its one file alone.
                       dict(change=lambda folder: (folder / file).with_name("codesign").write_bytes(b""))]
            changes += [{name: sum} for sum in self.refused(hashlib.sha256(data).hexdigest())]
            for index, change in enumerate(changes):
                with self.subTest(file=file, change=index):
                    done, path, left, _ = self.take_for_macos(**change)
                    self.assertEqual((done.returncode, path, left), (1, "", {}), done.stdout + done.stderr)
                    self.assertIn(f"::error::The {what} is not the one {job} recorded; nothing was signed: Re-run all jobs\n",
                                  done.stdout)
            with self.subTest(file=file, missing=True):
                done, path, left, _ = self.take_for_macos(**{name: ""})
                self.assertEqual((done.returncode, path, left), (1, "", {}), done.stdout + done.stderr)
                self.assertIn(f"::error::{job} handed on no sha256 of the {what}; nothing was signed: Re-run all jobs\n",
                              done.stdout)

    def test_the_macos_jobs_record_what_they_hand_on(self):
        built = "device-app/src-tauri/target/universal-apple-darwin/release/harness-device"
        for job, folder_name, name, data in (("build-macos", "unsigned", "harness-device", b"the app"),
                                             ("tauri-cli-macos", "tauri", "cargo-tauri", b"the Tauri CLI")):
            with self.subTest(job=job), tempfile.TemporaryDirectory() as folder:
                source = Path(folder, built if job == "build-macos" else "shims/cargo-tauri")
                source.parent.mkdir(parents=True)
                source.write_bytes(data)
                source.chmod(0o755)
                done = self.run_step(job, "id: take\n", folder)
                self.assertEqual(done.returncode, 0, done.stderr)
                self.assertEqual([path.name for path in Path(folder, folder_name).iterdir()], [name])
                self.assertEqual(Path(folder, folder_name, name).read_bytes(), data)
                self.assertEqual(Path(folder, "GITHUB_OUTPUT").read_text(),
                                 f"sha256={dotted(hashlib.sha256(data).hexdigest())}\n")
                self.assertIn("    outputs:\n      sha256: ${{ steps.take.outputs.sha256 }}\n", header(self.job(job)) + "\n")
                upload = steps(self.job(job))[self.step(self.job(job), "actions/upload-artifact@")]
                self.assertIn(f"path: {folder_name}\n", upload)
                self.assertIn("retention-days: 1", upload)
        sign = self.job("sign-macos")
        take = steps(sign)[self.step(sign, "TAURI_CLI_SHA256:")]
        self.assertIn("TAURI_CLI_SHA256: ${{ needs.tauri-cli-macos.outputs.sha256 }}\n", take)
        self.assertIn("APP_SHA256: ${{ needs.build-macos.outputs.sha256 }}\n", take)

    def test_the_macos_signing_job_compiles_and_installs_nothing_and_signs_in_order(self):
        job = self.job("sign-macos")
        self.assertRegex(job, r"(?m)^    needs: \[version, tauri-cli-macos, build-macos\]$")
        for text in ("cargo install", "cargo build", "npm", "release-setup.sh", "compile", "setup-node", "brew",
                     "rust-toolchain", "id-token"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)
        order = [self.step(job, text) for text in (
            "TAURI_CLI_SHA256:", "uses: ./.github/actions/macos-signing", "release-build.sh bundle", "notarytool submit",
            "device-manifest.py sums", "actions/upload-artifact@", "security delete-keychain")]
        self.assertEqual(order, sorted(order))
        # No step before the files are checked holds a secret.
        self.assertNotIn("secrets.", header(job))
        self.assertEqual([index for index, step in enumerate(steps(job)) if "secrets." in step], order[1:3])
        self.assertIn("if: always()", steps(job)[order[-1]])
        bundle = steps(job)[order[2]]
        self.assertLessEqual(UPDATER_KEY, set(re.findall(r"secrets\.(\w+)", bundle)))
        self.assertNotIn("TAURI_SIGNING", steps(job)[order[1]])

    def test_the_dmg_goes_on_only_once_apple_accepted_it_and_its_ticket_is_in_it(self):
        def notarize(answer, staple):
            with tempfile.TemporaryDirectory() as folder:
                shims = Path(folder, "shims")
                shims.mkdir()
                for name, body in (("xcrun", 'echo "$*" >> calls\ncase "$*" in "notarytool submit"*) echo "$ANSWER" ;; '
                                             'stapler*) exit "$STAPLE" ;; esac\n'), ("sleep", "exit 0\n")):
                    (shims / name).write_text("#!/bin/sh\n" + body)
                    (shims / name).chmod(0o755)
                done = self.run_step("sign-macos", "notarytool submit", folder, RUNNER_TEMP=folder, REFUSED="none",
                                     ANSWER=answer, STAPLE=str(staple))
                return done, Path(folder, "calls").read_text().count("stapler staple")

        done, staples = notarize('{"id": "1", "status": "Accepted"}', 0)
        self.assertEqual((done.returncode, staples), (0, 1), done.stdout + done.stderr)
        for answer in ('{"id": "1", "status": "Invalid"}', "", "no JSON"):
            with self.subTest(answer=answer):
                done, staples = notarize(answer, 0)
                self.assertEqual((done.returncode, staples), (1, 0), done.stdout + done.stderr)
                self.assertIn("::error::Apple did not accept the dmg", done.stdout)
        done, staples = notarize('{"id": "1", "status": "Accepted"}', 1)
        self.assertEqual((done.returncode, staples), (1, 6), done.stdout + done.stderr)
        self.assertIn("::error::Could not staple the dmg's notarization ticket after 6 tries", done.stdout)

    def test_each_check_job_checks_what_its_signing_job_recorded(self):
        sums = "the sums"
        right = hashlib.sha256(sums.encode()).hexdigest()
        for part, job, signer in (("macos", "check-macos", "sign-macos"), ("windows", "check-windows", "sign-windows")):
            text = self.job(job)
            step = self.step(text, "--check out/sums.json")
            self.assertIn(f"SUMS: ${{{{ needs.{signer}.outputs.sums }}}}\n", steps(text)[step])
            self.assertLess(self.step(text, "actions/download-artifact@"), step)
            self.assertLess(step, self.step(text, "release-check.sh"))

            def check(sum, refused="none"):
                with tempfile.TemporaryDirectory() as folder:
                    Path(folder, "out").mkdir()
                    Path(folder, "out/sums.json").write_text(sums)
                    return self.run_step(job, "--check out/sums.json", folder, SUMS=sum, REFUSED=refused, SUM_MARK=" *-")

            done = check(dotted(right))
            self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
            for given in [(sum,) for sum in ["", *self.refused(right)]] + [(dotted(right), part)]:
                with self.subTest(job=job, given=given):
                    done = check(*given)
                    self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
                    self.assertIn(f"::error::The {part} files are not the ones {signer} recorded: Re-run all jobs\n",
                                  done.stdout)

    def test_check_macos_only_gates(self):
        # It checks sign-macos's artifact, the one publish takes, and hands nothing on.
        job = self.job("check-macos")
        self.assertRegex(job, r"(?m)^    needs: \[version, sign-macos\]$")
        self.assertIn("name: harness-device-${{ needs.version.outputs.version }}\n", job)
        self.assertRegex(job, r'release-check\.sh out "\$VERSION" "\$PUBKEY" --notarized\n')
        self.assertIn(COMMITTED_KEY, job)
        self.assertIn("release-setup.sh minisign", job)
        for text in ("upload-artifact", "secrets.", "setup-node", "id-token"):
            with self.subTest(text=text):
                self.assertNotIn(text, job)

    def test_publish_checks_each_part_then_passes_the_platforms(self):
        job = self.job("publish")
        self.assertRegex(job, r"(?m)^    needs: \[version, sign-macos, check-macos, sign-windows, check-windows, sign-linux\]$")
        condition = re.search(r"(?ms)^    if: (.+?)\n    \S", job).group(1)
        self.assertEqual(" ".join(condition.split()),
                         ">- ${{ !cancelled() && inputs.publish && needs.check-macos.result == 'success' && "
                         "(inputs.platforms == 'macos' || (needs.check-windows.result == 'success' && "
                         "needs.sign-linux.result == 'success')) }}")
        self.assertIn("PLATFORMS: ${{ inputs.platforms }}", header(job))
        # Each signing job hashes its own part, under the artifact name publish looks for.
        version = "${{ needs.version.outputs.version }}"
        for name, artifact, sums in (("sign-macos", f"harness-device-{version}\n", '--out "$RUNNER_TEMP/out/sums.json"'),
                                     ("sign-windows", f"harness-device-{version}-windows\n",
                                      "--part windows --out out/sums.json"),
                                     ("sign-linux", f"harness-device-{version}-linux-x64\n",
                                      '--dir "out/$arch" --part "linux-$arch" --out "out/$arch/sums.json"'),
                                     ("sign-linux", f"harness-device-{version}-linux-arm64\n", "id: sums\n")):
            with self.subTest(job=name):
                self.assertIn(f"name: {artifact}", self.job(name))
                self.assertIn(sums, self.job(name))
        named = steps(job)
        # The macOS artifact by its name: where platforms is macos it is the only one, and the only match of a pattern
        # gets no folder of its own.
        macos, others = (index for index, step in enumerate(named) if step.startswith("uses: actions/download-artifact@"))
        self.assertIn(f"          name: harness-device-{version}\n          path: parts/harness-device-{version}\n", named[macos])
        self.assertIn("        if: inputs.platforms == 'all'\n", named[others])
        self.assertIn(f"          pattern: harness-device-{version}-*\n          path: parts\n", named[others])
        check = self.step(job, '--part "$part" --check')
        for part in ("windows", "linux-x64", "linux-arm64"):
            self.assertIn(part, named[check])
        for command in ("device-manifest.py publish", "device-manifest.py verify"):
            with self.subTest(command=command):
                index = self.step(job, command)
                self.assertLess(check, index)
                self.assertIn('--platforms "$PLATFORMS"', named[index])

    def test_the_one_line_installer_goes_up_only_through_device_manifest_publish(self):
        # publish uploads it after its version checks and before the manifest (test_device_manifest.py). A step of its
        # own would run before those checks: a rerun of an older release's run would roll the live script back.
        job = self.job("publish")
        self.assertIn("            /website/scripts/device-install.sh\n", job)
        self.assertFalse("harness/device/install.sh" in self.text, "the workflow uploads install.sh itself")
        others = "".join(step for step in steps(job) if "sparse-checkout" not in step)
        self.assertFalse("device-install.sh" in others, "a publish step other than the checkout names device-install.sh")
        self.assertLess(self.step(job, "uses: ./.github/actions/setup-gcloud"), self.step(job, "device-manifest.py publish"))
        # The credentials publish had already: no new secret.
        self.assertEqual(set(re.findall(r"secrets\.(\w+)", job)),
                         {"GCP_WORKLOAD_IDENTITY_PROVIDER", "GCP_SERVICE_ACCOUNT"})


if __name__ == "__main__":
    unittest.main()
