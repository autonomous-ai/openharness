"""scripts/desktop-windows-installer.py: when a Desktop release keeps the last signed Tim-install.exe (#6348). Real git in
throwaway repositories; the manifest, the download and Windows' answer about the signature are given to it."""
import contextlib
import hashlib
import importlib.util
import io
import json
import os
from pathlib import Path
import shutil
import sys
import tempfile
import unittest
from unittest.mock import patch

from git_fixture import DROPPED, clone, git, init

ROOT = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("installer", ROOT / "scripts/desktop-windows-installer.py")
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)

PUBLISHER = "AUTONOMOUS INC."
LAST = b"MZ the last signed installer"
ICON = "desktop/windows/runner/resources/app_icon.ico"
CARGO = '[package]\nname = "harness-install"\nversion = "0.1.0"\n'
FILES = {
    "installer/Cargo.toml": CARGO,
    "installer/Cargo.lock": "a crate at 1.0.0\n",
    "installer/build.rs": "the resources\n",
    "installer/src/main.rs": "the program\n",
    "installer/tests/windows.rs": "its tests\n",
    ICON: "the icon\n",
    ".github/workflows/release-desktop.yml": "runs-on: windows-latest\n",
    "desktop/lib/main.dart": "the app\n",
}


def setUpModule():
    global BASE
    # The script's own git, too, reads no config or repository the environment names.
    environment = {name: value for name, value in os.environ.items()
                   if name not in DROPPED and not name.startswith("GIT_CONFIG_")}
    environment.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1")
    patched = patch.dict(os.environ, environment, clear=True)
    patched.start()
    unittest.addModuleCleanup(patched.stop)
    # Every test's repository starts as a copy of this one: 1.5.1 built the live installer.
    folder = tempfile.TemporaryDirectory()
    unittest.addModuleCleanup(folder.cleanup)
    BASE = Path(folder.name)
    source = BASE / "source"
    source.mkdir()
    init(source)
    write(source, FILES)
    git(source, "add", "-A")
    git(source, "commit", "-q", "-m", "1.5.1")
    git(source, "tag", "-a", "-m", "notes", "v1.5.1_desktop")
    clone(source, BASE / "origin.git", "--bare")
    # The runner's checkout is blobless: GitHub filters, so this origin does.
    git(BASE / "origin.git", "config", "uploadpack.allowFilter", "true")


def write(folder, files):
    """files' contents in folder; None takes a file away."""
    for name, content in files.items():
        path = folder / name
        if content is None:
            path.unlink()
        else:
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(content)


def entry(version="1.5.1", data=LAST, **over):
    return {"version": version, "url": f"https://cdn.autonomous.ai/harness/desktop/{version}/Tim-install.exe",
            "sha256": hashlib.sha256(data).hexdigest(), "size": len(data), **over}


class Release(unittest.TestCase):
    """A repository whose 1.5.1 built the live installer, and the release's own checkout of it."""

    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.folder = Path(folder.name)
        self.source, self.origin = self.folder / "source", self.folder / "origin.git"
        shutil.copytree(BASE, self.folder, dirs_exist_ok=True)
        self.runner = None
        self.answers()

    def answers(self):
        """What the outside says: the last file is live, served as it was published, and signed by us."""
        self.live = {installer.KEY: entry(), "tim-windows-x64": {"version": "1.5.1"}}
        self.served = LAST
        self.signed = {"status": "Valid", "signer": PUBLISHER, "timestamped": True, "version": "1.5.1",
                       "name": "harness-install"}
        self.asked = []

    def commit(self, files):
        write(self.source, files)
        git(self.source, "add", "-A")
        git(self.source, "commit", "-q", "--allow-empty", "-m", "change")
        self.runner = None

    def tag(self, version):
        git(self.source, "tag", "-a", "-m", "notes", f"v{version}_desktop")
        self.runner = None

    def checkout(self):
        """The release's checkout as GitHub's runner has it: one commit, no tags, no file contents."""
        if self.runner:
            return self.runner
        git(self.source, "push", "-q", str(self.origin), "main", "--tags")
        self.runner = Path(tempfile.mkdtemp(dir=self.folder)) / "runner"
        clone(f"file://{self.origin}", self.runner, "--depth=1", "--no-tags", "--filter=blob:none", "--no-checkout")
        return self.runner

    def choose(self, *, signing="required", publisher=PUBLISHER, git_command=None):
        runner = self.checkout()
        self.file = self.folder / "Tim-install.exe"

        def live():
            self.asked.append("manifest")
            if isinstance(self.live, Exception):
                raise self.live
            return self.live

        def download(url, size, path):
            self.asked.append(url)
            if isinstance(self.served, Exception):
                raise self.served
            path.write_bytes(self.served)

        def signature(path):
            self.asked.append("signature")
            self.assertEqual(path, self.file)
            return self.signed

        with contextlib.redirect_stdout(io.StringIO()) as said:
            choice = installer.choose(self.file, signing=signing, publisher=publisher, live=live, download=download,
                                      signature=signature,
                                      git=git_command or (lambda *args: installer.run_git(*args, cwd=runner)))
        self.said = said.getvalue()
        return choice

    def assertKept(self, choice, built="1.5.1"):
        self.assertTrue(choice.keep, choice.why)
        self.assertEqual((choice.built, choice.sha256), (built, hashlib.sha256(LAST).hexdigest()))
        self.assertEqual(self.file.read_bytes(), LAST)

    def assertNew(self, choice, why):
        self.assertFalse(choice.keep, choice.why)
        self.assertEqual((choice.built, choice.sha256), ("", ""))
        self.assertIn(why, choice.why)

    def assertStops(self, why):
        with self.assertRaisesRegex(installer.Stop, why):
            self.choose()


class ChoiceTests(Release):
    def test_nothing_changed_keeps_the_last_file(self):
        self.commit({"desktop/lib/main.dart": "the next app\n"})
        self.assertKept(self.choose())
        self.assertIn("https://cdn.autonomous.ai/harness/desktop/1.5.1/Tim-install.exe", self.asked)

    def test_the_comparison_reads_trees_and_no_file_contents(self):
        self.commit({"installer/src/main.rs": "the next program\n"})
        self.assertNew(self.choose(), "installer/src/main.rs")
        kinds = git(self.runner, "cat-file", "--batch-all-objects", "--batch-check=%(objecttype)",
                    env={"GIT_NO_LAZY_FETCH": "1"}).split("\n")
        self.assertIn("tree", kinds)
        self.assertNotIn("blob", kinds)

    def test_a_change_to_anything_in_the_program_makes_a_new_file(self):
        for number, (name, content) in enumerate({
            "installer/src/main.rs": "the next program\n", "installer/Cargo.lock": "a crate at 1.0.1\n",
            ICON: "the next icon\n", "installer/src/added.rs": "a new file\n", "installer/build.rs": None,
            "installer/.cargo/config.toml": "a build flag\n",
        }.items()):
            with self.subTest(name=name):
                self.setUp()
                self.commit({name: content})
                choice = self.choose()
                self.assertNew(choice, name)
                self.assertIn("1.5.1", choice.why)
                # Nothing about the last file matters once a new one is made.
                self.assertEqual(self.asked, ["manifest"])

    def test_a_file_mode_in_the_program_makes_a_new_file(self):
        (self.source / "installer/build.rs").chmod(0o755)
        self.commit({})
        self.assertNew(self.choose(), "installer/build.rs")

    def test_a_long_change_names_the_first_paths_and_counts_the_rest(self):
        self.commit({f"installer/src/part{number}.rs": "new\n" for number in range(5)})
        choice = self.choose()
        self.assertNew(choice, "installer/src/part0.rs, installer/src/part1.rs, installer/src/part2.rs and 2 more")

    def test_the_installers_tests_alone_keep_the_last_file(self):
        self.commit({"installer/tests/windows.rs": "more tests\n", "installer/tests/new.json": "{}\n"})
        self.assertKept(self.choose())

    def test_another_compiler_or_runner_alone_keeps_the_last_file(self):
        # Both come from the runner's image: at most the workflow that names it changes.
        self.commit({".github/workflows/release-desktop.yml": "runs-on: windows-2028\n"})
        self.assertKept(self.choose())

    def test_another_publisher_makes_a_new_file(self):
        self.assertNew(self.choose(publisher="AUTONOMOUS LLC"), "AUTONOMOUS LLC")

    def test_by_hand_raises_the_installers_version(self):
        self.commit({"installer/Cargo.toml": CARGO.replace("0.1.0", "0.1.1")})
        self.assertNew(self.choose(), "installer/Cargo.toml")

    def test_by_hand_gets_past_a_file_that_stops_the_release(self):
        broken = ({"served": b"MZ other bytes of some length"},
                  {"signed": {"status": "HashMismatch", "signer": PUBLISHER, "timestamped": True}})
        for raised in (False, True):
            if raised:
                self.commit({"installer/Cargo.toml": CARGO.replace("0.1.0", "0.1.1")})
            for answers in broken:
                with self.subTest(raised=raised, answers=answers):
                    self.answers()
                    vars(self).update(answers)
                    if raised:
                        self.assertNew(self.choose(), "installer/Cargo.toml")
                    else:
                        self.assertStops("bytes|HashMismatch")

    def test_no_last_file_makes_a_new_one(self):
        self.live = {"tim-windows-x64": {"version": "1.5.1"}}
        self.assertNew(self.choose(), "no Tim-install.exe")

    def test_no_tag_of_the_release_that_built_it_makes_a_new_one_and_warns(self):
        git(self.source, "tag", "-d", "v1.5.1_desktop")
        git(self.origin, "tag", "-d", "v1.5.1_desktop")
        self.assertNew(self.choose(), "v1.5.1_desktop")
        self.assertIn("::warning", self.said)

    def test_a_release_from_before_the_programs_folders_makes_a_new_one(self):
        # Both moved since: every path is new, and by hand could not get past a stop here.
        sources = {name: FILES[name] for name in FILES if name.startswith("installer/") or name == ICON}
        self.commit(dict.fromkeys(sources))
        self.tag("1.5.2")
        self.commit(sources)
        self.live[installer.KEY] = entry("1.5.2")
        self.assertNew(self.choose(), "installer/Cargo.toml")

    def test_a_file_kept_over_releases_is_compared_with_the_release_that_built_it(self):
        for changed in (False, True):
            with self.subTest(changed=changed):
                self.setUp()
                # The change is in 1.5.2's tag already: compared with the last release alone, it would slip by.
                if changed:
                    self.commit({"installer/src/main.rs": "the next program\n"})
                self.commit({"desktop/lib/main.dart": "1.5.2\n"})
                self.tag("1.5.2")
                self.commit({"desktop/lib/main.dart": "1.5.3\n"})
                self.tag("1.5.3")
                self.live[installer.KEY] = entry("1.5.3", built="1.5.1")
                if changed:
                    self.assertNew(self.choose(), "installer/src/main.rs")
                else:
                    self.assertKept(self.choose())
                    self.assertIn("https://cdn.autonomous.ai/harness/desktop/1.5.3/Tim-install.exe", self.asked)

    def test_a_rollback_keeps_the_last_file_only_when_the_older_code_has_the_same_program(self):
        # The older code goes out under a higher version (RELEASE.md, "Rollback"), so it never brings its old file back.
        self.commit({"desktop/lib/main.dart": "a broken app\n"})
        self.tag("1.5.2")
        self.live[installer.KEY] = entry("1.5.2", built="1.5.1")
        self.commit({"desktop/lib/main.dart": "the app\n"})
        self.assertKept(self.choose())
        self.commit({"installer/src/main.rs": "a broken program\n"})
        self.tag("1.5.3")
        self.live[installer.KEY] = entry("1.5.3", b"MZ the broken installer", built="1.5.3")
        self.commit({"installer/src/main.rs": "the program\n"})
        self.assertNew(self.choose(), "installer/src/main.rs")

    def test_an_entry_without_built_was_built_by_its_own_version(self):
        self.commit({"installer/src/main.rs": "the program of 1.5.2\n"})
        self.tag("1.5.2")
        self.live[installer.KEY] = entry("1.5.2")
        self.signed["version"] = "1.5.2"
        self.assertKept(self.choose(), built="1.5.2")

    def test_signing_off_builds_as_before_and_asks_nothing(self):
        for signing in ("", "off"):
            with self.subTest(signing=signing):
                self.answers()
                self.assertNew(self.choose(signing=signing), "signing")
                self.assertEqual(self.asked, [])


class StopTests(Release):
    def test_a_file_that_is_not_the_last_releases_stops(self):
        for served, why in ((LAST[:-1] + b"X", "sha256"), (LAST + b"more", "size|bytes"), (LAST[:-4], "size|bytes"),
                            (b"", "size|bytes")):
            with self.subTest(served=served):
                self.answers()
                self.served = served
                self.assertStops(why)
                self.assertNotIn("signature", self.asked)

    def test_a_file_that_is_no_program_stops(self):
        page = b"<html>not a program</html>"
        self.live[installer.KEY], self.served = entry(data=page), page
        self.assertStops("not a Windows program")

    def test_a_download_that_fails_stops(self):
        self.served = installer.Stop("404")
        self.assertStops("404")

    def test_a_signature_that_does_not_hold_stops(self):
        for change in ({"status": "HashMismatch"}, {"status": "NotSigned", "signer": "", "timestamped": False},
                       {"status": "UnknownError"}, {"timestamped": False}, {"timestamped": None}):
            with self.subTest(change=change):
                self.answers()
                self.signed.update(change)
                self.assertStops("timestamp" if "status" not in change else change["status"])

    def test_a_file_that_names_another_release_or_program_stops(self):
        # Its own properties, which its signature covers, say which release built it.
        for change, why in (({"version": "1.4.99"}, "1.4.99"), ({"version": ""}, "1.5.1"), ({"version": None}, "1.5.1"),
                            ({"name": "Tim"}, "harness-install"), ({"name": None}, "harness-install")):
            with self.subTest(change=change):
                self.answers()
                self.signed.update(change)
                self.assertStops(why)

    def test_a_broken_signature_of_another_publisher_stops_too(self):
        self.signed.update(status="HashMismatch", signer="SOMEBODY ELSE")
        self.assertStops("HashMismatch")

    def test_git_that_cannot_answer_stops_and_is_never_no_tag(self):
        for broken in ("ls-remote", "fetch", "ls-tree"):
            with self.subTest(broken=broken):
                self.answers()

                def git_command(*args):
                    if args[0] == broken:
                        # git's own failure: a repository that is not there.
                        return installer.run_git("ls-remote", "--exit-code", str(self.folder / "nowhere"), cwd=self.folder)
                    return installer.run_git(*args, cwd=self.runner)

                with self.assertRaisesRegex(installer.Stop, f"git {broken}"):
                    self.choose(git_command=git_command)

    def test_an_empty_listing_stops(self):
        # A moved folder would else compare nothing with nothing for ever after.
        for gone in ("both", "installer", "icon"):
            with self.subTest(gone=gone):
                self.setUp()
                if gone != "icon":
                    self.commit({name: None for name in FILES if name.startswith("installer/")})
                if gone != "installer":
                    self.commit({ICON: None})
                self.assertStops("installer|app_icon.ico")

    def test_a_manifest_that_cannot_be_read_stops(self):
        for live in (installer.Stop("no manifest"), [], None, "text"):
            with self.subTest(live=live):
                self.answers()
                self.live = live
                self.assertStops("manifest")

    def test_an_entry_that_is_not_as_a_release_writes_it_stops(self):
        for change in ({"version": None}, {"version": "latest"}, {"built": ""}, {"built": None}, {"built": "1.5"},
                       {"built": "../1.5.1"}, {"size": "549152"}, {"size": True}, {"size": 0}, {"sha256": None}):
            with self.subTest(change=change):
                self.answers()
                self.live[installer.KEY].update(change)
                self.assertStops("version|built|size|sha256")
        self.live[installer.KEY] = "an entry"
        self.assertStops(installer.KEY)

    def test_a_url_anywhere_else_stops_before_any_download(self):
        for url in (None, "https://cdn.autonomous.ai/harness/desktop/1.5.0/Tim-install.exe",
                    "https://cdn.autonomous.ai.example.com/harness/desktop/1.5.1/Tim-install.exe",
                    "http://cdn.autonomous.ai/harness/desktop/1.5.1/Tim-install.exe",
                    "https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/desktop/1.5.1/Tim-install.exe"):
            with self.subTest(url=url):
                self.answers()
                self.live[installer.KEY]["url"] = url
                self.assertStops("url")
                self.assertEqual(self.asked, ["manifest"])


CURL = f"#!{sys.executable} -I\n" + r'''import json, os, shutil, sys
from pathlib import Path
store = Path(os.environ["CURL_STORE"])
args = sys.argv[1:]
with (store / "curl.log").open("a") as log:
    log.write(json.dumps(args) + "\n")
url, output = args[args.index("--url") + 1], args[args.index("--output") + 1]
exits = store / "exits"
left = exits.read_text().split() if exits.exists() else []
if left:
    exits.write_text(" ".join(left[1:]))
    if left[0] != "0":
        print(f"curl: ({left[0]}) said so", file=sys.stderr)
        sys.exit(int(left[0]))
shutil.copyfile(store / url.rsplit("/", 1)[1], output)
'''
PWSH = f"#!{sys.executable} -I\n" + r'''import os, sys
from pathlib import Path
store = Path(os.environ["CURL_STORE"])
(store / "pwsh.log").write_text("\n".join([os.environ["INSTALLER"], *sys.argv[1:]]))
answer = (store / "signature").read_text()
if answer == "fail":
    print("Get-AuthenticodeSignature failed", file=sys.stderr)
    sys.exit(1)
print(answer)
'''


class RunnerTests(Release):
    """What the job runs: main, with curl and PowerShell stood in on the PATH."""

    def setUp(self):
        super().setUp()
        self.store = self.folder / "store"
        self.bin = self.folder / "bin"
        self.store.mkdir()
        self.bin.mkdir()
        for name, text in (("curl", CURL), ("pwsh", PWSH)):
            (self.bin / name).write_text(text)
            (self.bin / name).chmod(0o755)
        (self.store / "metadata.json").write_text(json.dumps(self.live))
        (self.store / "Tim-install.exe").write_bytes(LAST)
        (self.store / "signature").write_text(json.dumps(self.signed))
        for name, value in dict(PATH=f"{self.bin}:{os.environ['PATH']}", CURL_STORE=str(self.store), WINDOWS_SIGNING="required",
                                PUBLISHER=PUBLISHER, GCS_BUCKET="fixture-bucket", GITHUB_OUTPUT=str(self.store / "output"),
                                GITHUB_STEP_SUMMARY=str(self.store / "summary")).items():
            self.enterContext(patch.dict(os.environ, {name: value}))
        self.pauses = self.enterContext(patch.object(installer.time, "sleep"))

    def main(self):
        with contextlib.chdir(self.checkout()), contextlib.redirect_stdout(io.StringIO()), \
                contextlib.redirect_stderr(io.StringIO()) as errors:
            code = installer.main([])
        self.errors = errors.getvalue()
        self.kept = self.runner / "kept-installer/Tim-install.exe"
        return code

    def calls(self):
        return [json.loads(line) for line in (self.store / "curl.log").read_text().splitlines()]

    def outputs(self):
        return dict(line.split("=", 1) for line in (self.store / "output").read_text().splitlines())

    def test_a_kept_file_its_outputs_and_one_line_of_summary(self):
        self.assertEqual(self.main(), 0)
        sha256 = hashlib.sha256(LAST).hexdigest()
        # The sum as sign-windows writes its own, with a dot after each character: the upload reads one form.
        dotted = "".join(f"{character}." for character in sha256)
        self.assertEqual(self.outputs(), {"keep": "true", "built": "1.5.1", "sha256": dotted})
        self.assertEqual(self.kept.read_bytes(), LAST)
        summary = (self.store / "summary").read_text()
        self.assertEqual(summary.count("\n"), 1)
        for word in ("keep", "1.5.1", sha256):
            self.assertIn(word, summary)
        manifest, download = self.calls()
        # Always the live manifest, whatever manifest the run itself writes.
        self.assertIn("https://storage.googleapis.com/fixture-bucket/harness/desktop/metadata.json", manifest)
        self.assertEqual(download[download.index("--max-filesize") + 1], str(len(LAST)))
        for call in (manifest, download):
            self.assertIn("--fail", call)
            self.assertIn("--max-time", call)
            self.assertEqual(call[call.index("--proto") + 1], "=https")
        # The path reaches PowerShell as a value, never as text it runs.
        path, *command = (self.store / "pwsh.log").read_text().split("\n")
        self.assertTrue(path.endswith("Tim-install.exe"), path)
        self.assertNotIn(path, "\n".join(command))

    def test_a_new_file_has_empty_outputs_and_hands_on_nothing(self):
        self.commit({"installer/src/main.rs": "the next program\n"})
        self.assertEqual(self.main(), 0)
        self.assertEqual(self.outputs(), {"keep": "false", "built": "", "sha256": ""})
        self.assertFalse(self.kept.exists())
        summary = (self.store / "summary").read_text()
        self.assertIn("new", summary)
        self.assertIn("installer/src/main.rs", summary)

    def test_another_publishers_file_is_not_handed_on(self):
        (self.store / "signature").write_text(json.dumps(dict(self.signed, signer="SOMEBODY ELSE")))
        self.assertEqual(self.main(), 0)
        self.assertEqual(self.outputs()["keep"], "false")
        self.assertFalse(self.kept.exists())

    def test_a_stop_fails_the_job_and_says_nothing_to_the_next_ones(self):
        (self.store / "Tim-install.exe").write_bytes(LAST[:-1] + b"X")
        self.assertEqual(self.main(), 1)
        self.assertIn("error: ", self.errors)
        self.assertIn("installer/Cargo.toml", self.errors)
        self.assertFalse((self.store / "output").exists())
        self.assertFalse(self.kept.exists())

    def test_powershell_that_fails_or_answers_no_signature_stops(self):
        for answer in ("fail", "", "[]", "{}", "not json"):
            with self.subTest(answer=answer):
                (self.store / "signature").write_text(answer)
                self.assertEqual(self.main(), 1)
                self.assertFalse((self.store / "output").exists())

    def test_a_dropped_connection_is_tried_again_and_an_answer_never(self):
        target = self.folder / "file"
        for exits, tries, works in (("56 18 0", 3, True), ("56 56 56", 3, False), ("22", 1, False), ("28", 1, False),
                                    ("63", 1, False)):
            with self.subTest(exits=exits):
                (self.store / "curl.log").unlink(missing_ok=True)
                (self.store / "exits").write_text(exits)
                if works:
                    installer.fetch("https://example.test/Tim-install.exe", 100, target)
                    self.assertEqual(target.read_bytes(), LAST)
                else:
                    with self.assertRaisesRegex(installer.Stop, r"https://example\.test/Tim-install\.exe.*said so"):
                        installer.fetch("https://example.test/Tim-install.exe", 100, target)
                self.assertEqual(len(self.calls()), tries)

    def test_a_manifest_that_is_missing_or_no_json_stops(self):
        for exits, text in (("22", "{}"), ("", ""), ("", "not json"), ("", "[]")):
            with self.subTest(exits=exits, text=text):
                (self.store / "exits").write_text(exits)
                (self.store / "metadata.json").write_text(text)
                self.assertEqual(self.main(), 1)
                self.assertFalse((self.store / "output").exists())


if __name__ == "__main__":
    unittest.main()
