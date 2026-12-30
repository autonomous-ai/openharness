"""How the release workflows fetch the files their build jobs uploaded: the one version of actions/download-artifact
they use, and the folder each job finds each artifact in. Read from the workflows' text; nothing runs."""
import fnmatch
import json
from pathlib import Path
import re
import unittest

from test_desktop_release_workflow import header, jobs, needed, steps

ROOT = Path(__file__).resolve().parents[2]
WORKFLOWS = ROOT / ".github/workflows"
# One version, because landed() below decides folders as this one does.
DOWNLOAD = "actions/download-artifact@9000827ccba6bdab643e8b6fd33ac0654aef8333 # v8.0.2"
# Every workflow that signs in to the bucket.
RELEASES = sorted(path for path in WORKFLOWS.glob("*.y*ml") if "google-github-actions/auth@" in path.read_text())
VALUES = {"needs.version.outputs.version": "1.2.3", "inputs.tmux_version": "3.7c", "runner.temp": "/tmp",
          "github.run_attempt": "1"}
# Where each job finds each artifact it fetches, and how its later steps name what is in there.
LANDS = {
    ("release-desktop.yml", "sign-macos"): (
        {"desktop-macos-unsigned": "desktop/build/macos-unsigned"},
        ["build-macos signed build/macos-unsigned Harness.app.tar"]),
    ("release-desktop.yml", "upload-macos"): (
        {"desktop-macos-signed": "desktop/build/macos-variants"},
        ['"$PWD/desktop/build/macos-variants/${pair%%:*}/tim/Tim-macos-$VERSION.$kind"']),
    ("release-desktop.yml", "sign-linux"): (
        {"desktop-linux-x64": "linux-release", "desktop-linux-arm64": "linux-release"},
        ['sign-desktop-linux.sh "$VERSION" linux-release']),
    ("release-desktop.yml", "upload-linux"): (
        {"desktop-linux-x64": "linux-release", "desktop-linux-arm64": "linux-release",
         "desktop-linux-signatures": "linux-release"},
        ['upload-desktop-linux.sh "$VERSION" linux-release']),
    ("release-desktop.yml", "sign-windows"): (
        {"desktop-windows-x64": "windows-release/desktop-windows-x64",
         "desktop-windows-arm64": "windows-release/desktop-windows-arm64"},
        ['"windows-release/desktop-windows-$arch/Tim-windows-$arch.zip"']),
    ("release-desktop.yml", "upload-windows"): (
        {"desktop-windows-x64": "windows-release", "desktop-windows-arm64": "windows-release",
         "kept-windows-installer": "windows-release"},
        ['upload-desktop-windows.sh "$VERSION" windows-release']),
    ("release-device.yml", "sign-macos"): (
        {"tauri-cli-macos": "tauri", "device-macos-unsigned": "unsigned"},
        ["tauri/cargo-tauri", 'mv unsigned/harness-device "$release/"']),
    ("release-device.yml", "check-macos"): ({"harness-device-1.2.3": "out"}, ['release-check.sh out "$VERSION"']),
    ("release-device.yml", "sign-linux"): (
        {"device-linux-x64-unsigned": "unsigned", "device-linux-arm64-unsigned": "unsigned"},
        ["check-recorded.sh build-linux signed unsigned Harness-Device-linux-x64.AppImage"]),
    ("release-device.yml", "sign-windows"): (
        {"device-windows-x64-unsigned": "unsigned/device-windows-x64-unsigned",
         "device-windows-arm64-unsigned": "unsigned/device-windows-arm64-unsigned", "tauri-cli-windows": "tauri"},
        ['"unsigned/device-windows-$arch-unsigned/harness-device.exe"', "tauri/cargo-tauri.exe"]),
    ("release-device.yml", "check-windows"): ({"harness-device-1.2.3-windows": "out"}, ['release-check.sh out "$VERSION"']),
    ("release-device.yml", "publish"): (
        {"harness-device-1.2.3": "parts/harness-device-1.2.3",
         "harness-device-1.2.3-windows": "parts/harness-device-1.2.3-windows",
         "harness-device-1.2.3-linux-x64": "parts/harness-device-1.2.3-linux-x64",
         "harness-device-1.2.3-linux-arm64": "parts/harness-device-1.2.3-linux-arm64"},
        ['folder="parts/harness-device-$VERSION"', 'folder+="-$part"']),
    ("release.yml", "build-cli"): ({"process-images": ".process-images"}, []),
    ("release.yml", "publish"): ({"cli-bundle": "cli/dist"}, ["check-recorded.sh build-cli uploaded cli/dist cli.js"]),
    ("release.yml", "pty-sign"): (
        {"harness-pty-windows-x64": ".pty/harness-pty-windows-x64",
         "harness-pty-windows-arm64": ".pty/harness-pty-windows-arm64"},
        ["path: .pty/harness-pty-windows-x64/", "path: .pty/harness-pty-windows-arm64/"]),
    ("release.yml", "windows-staging"): (
        {"harness-pty-windows-x64": ".pty/harness-pty-windows-x64",
         "harness-pty-windows-arm64": ".pty/harness-pty-windows-arm64"},
        [".pty/harness-pty-windows-x64"]),
    ("release-tmux-runtime.yml", "publish"): (
        {"tmux-3.7c-darwin-arm64": "dist", "tmux-3.7c-darwin-x64": "dist"},
        ['publish-managed-tmux-runtime.sh "${{ inputs.tmux_version }}" dist']),
    ("windows-desktop.yml", "release-staging"): (
        {"harness-desktop-zip-windows-x64": ".zips", "harness-desktop-zip-windows-arm64": ".zips",
         "harness-install-staging": ".zips"},
        ['".zips/harness-desktop-$VERSION-windows-x64.zip" ".zips/harness-desktop-$VERSION-windows-arm64.zip" '
         ".zips/harness-install.exe"]),
    ("windows.yml", "install"): (
        {"harness-pty-windows-x64": "/tmp/pty-payload", "harness-pty-windows-arm64": "/tmp/pty-payload"},
        [r'"$env:RUNNER_TEMP\pty-payload"']),
}


def called(path):
    """path and each workflow and local action it uses, near and far."""
    found, waiting = [], [path]
    while waiting:
        path = waiting.pop()
        if path in found:
            continue
        found.append(path)
        for used in re.findall(r"(?m)^\s+(?:- )?uses: \./(\S+)", path.read_text()):
            waiting.append(ROOT / used if used.endswith(".yml") else ROOT / used / "action.yml")
    return found


def filled(text, values):
    return re.sub(r"\$\{\{ (\S+) \}\}", lambda name: values[name[1]], text)


def legs(text, job):
    """The matrix values of each run of a job; one run without a matrix."""
    found = re.findall(r"(?m)^          - (\w+: .+\n(?:            \w+: .+\n)*|\{ .+ \}$)", header(job) + "\n")
    if found:
        listed = [dict(re.findall(r"(\w+): ([^\s,]+)", leg)) for leg in found]
    elif "fromJSON(needs.legs.outputs.include)" in header(job):
        listed = [json.loads(leg) for leg in re.findall(r"""(?m)^          \w+='(\{.+\})'$""", text)]
    elif one := re.search(r"(?m)^        (\w+): \[(.+)\]$", header(job).partition("matrix:\n")[2]):
        listed = [{one[1]: value} for value in one[2].split(", ")]
    else:
        listed = [{}]
    return [{**VALUES, **{f"matrix.{key}": str(value) for key, value in leg.items()}} for leg in listed]


def before(listed, name):
    """The jobs that ran before job name."""
    return {far for near in needed(listed[name]) for far in {near} | before(listed, near)}


def runs(listed, name, platforms):
    """Whether a job runs in a Harness Device release for these platforms; every other release runs all its jobs."""
    return ((platforms == "all" or "    if: inputs.platforms == 'all'\n" not in listed[name])
            and all(runs(listed, need, platforms) for need in needed(listed[name])))


def using(step, action):
    """What an action's step is given; None for another step."""
    if not re.search(rf"(?m)^(?:        )?uses: {action}@", step):
        return None
    return dict(re.findall(r"(?m)^          ([\w-]+): (.+)$", step))


def uploaded(path, name, platforms):
    """The artifacts there are when job name of a workflow starts, those of the workflows it calls included."""
    text, artifacts = path.read_text(), set()
    listed = jobs(text)
    for earlier in before(listed, name):
        if not runs(listed, earlier, platforms):
            continue
        if call := re.search(r"(?m)^    uses: \./(\S+)$", listed[earlier]):
            inner = ROOT / call[1]
            artifacts |= {artifact for each in jobs(inner.read_text())
                          for artifact in made(inner.read_text(), jobs(inner.read_text())[each])}
        else:
            artifacts |= made(text, listed[earlier])
    return artifacts


def made(text, job):
    if "\n    steps:\n" not in job:
        return set()
    given = [using(step, "actions/upload-artifact") for step in steps(job) if "        if: failure()\n" not in step]
    return {filled(upload["name"], leg) for upload in given if upload for leg in legs(text, job)}


def landed(path, name, platforms="all"):
    """The folder each artifact's files land in, as v8 decides it: one artifact, by its name or as the only one a
    pattern matches, in `path` itself; of several, each in its own folder there unless they are merged."""
    text, folders = path.read_text(), {}
    job, artifacts = jobs(text)[name], uploaded(path, name, platforms)
    for step in steps(job):
        given = using(step, "actions/download-artifact")
        if given is None or (platforms != "all" and "        if: inputs.platforms == 'all'\n" in step):
            continue
        for leg in legs(text, job):
            wanted = filled(given.get("name") or given["pattern"], leg)
            found = {wanted} & artifacts if "name" in given else set(fnmatch.filter(artifacts, wanted))
            assert found, f"{name} fetches {wanted}, which no job before it uploads: {sorted(artifacts)}"
            own = len(found) > 1 and given.get("merge-multiple") != "true"
            for artifact in found:
                folder = filled(given["path"], leg)
                folders[artifact] = f"{folder}/{artifact}" if own else folder
    return folders


class ReleaseDownloadTests(unittest.TestCase):
    def fetching(self):
        """Each workflow of a release, near and far, with its jobs that fetch an artifact."""
        found = {}
        for path in {path for release in RELEASES for path in called(release)}:
            if path.parent == WORKFLOWS:
                for name, job in jobs(path.read_text()).items():
                    if "actions/download-artifact" in job:
                        found[path.name, name] = path
        return found

    def test_every_release_job_fetches_with_the_one_pinned_version(self):
        for path in sorted({path for release in RELEASES for path in called(release)}):
            for used in re.findall(r"(?m)^\s+(?:- )?uses: (actions/download-artifact\b.*)$", path.read_text()):
                with self.subTest(file=str(path.relative_to(ROOT))):
                    self.assertEqual(used, DOWNLOAD)

    def test_each_job_finds_the_artifacts_it_fetches_where_it_reads_them(self):
        fetching = self.fetching()
        self.assertEqual(set(fetching), set(LANDS))
        for (workflow, name), (folders, reads) in LANDS.items():
            with self.subTest(workflow=workflow, job=name):
                self.assertEqual(landed(fetching[workflow, name], name), folders)
                job = jobs(fetching[workflow, name].read_text())[name]
                later = job[job.rindex("actions/download-artifact@"):]
                for text in reads:
                    self.assertIn(text, later)
        # The one job that reads its folder from the job's own environment.
        self.assertIn("      HARNESS_PROCESS_IMAGES_ARTIFACT: ${{ github.workspace }}/.process-images/process-images.json",
                      header(jobs((WORKFLOWS / "release.yml").read_text())["build-cli"]).splitlines())

    def test_a_macos_only_harness_device_release_finds_its_one_artifact_in_the_same_folder(self):
        self.assertEqual(landed(WORKFLOWS / "release-device.yml", "publish", "macos"),
                         {"harness-device-1.2.3": "parts/harness-device-1.2.3"})


if __name__ == "__main__":
    unittest.main()
