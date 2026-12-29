"""release-device.sh against a temp repository and a bare origin beside it, with a fake curl and a fake gh first on
PATH. Nothing reaches GitHub, a bucket or the network, and no workflow starts."""
import json
import os
from pathlib import Path
import pty
import select
import shutil
import subprocess
import tempfile
import time
import unittest

SCRIPTS = Path(__file__).resolve().parent
# Written out here so a change to the script's URL fails a test.
MANIFEST_URL = "https://storage.googleapis.com/s3-autonomous-upgrade-3/harness/device/metadata.json"
SETTINGS = {"user.name": "Fixture", "user.email": "fixture@example.test", "maintenance.auto": "false"}
GIT = ["git", *(arg for key, value in SETTINGS.items() for arg in ("-c", f"{key}={value}"))]
DISPATCH = ["workflow", "run", "release-device.yml"]
# What a release's notes file holds unless a test writes its own.
NOTES = "Harness Device\n\n- Dial: the end of a voice message is no longer lost.\n"

# The live manifest: prints the file FAKE_MANIFEST names when asked for the manifest's URL, else exits 22 as curl -f
# does on an HTTP error.
CURL = rf'''#!/usr/bin/env python3
import os, sys
from pathlib import Path

manifest = Path(os.environ["FAKE_MANIFEST"])
if "{MANIFEST_URL}" not in sys.argv[1:] or not manifest.exists():
    sys.exit(22)
sys.stdout.write(manifest.read_text())
'''

# Appends its arguments to FAKE_GH_LOG as a JSON line, exits 1 when FAKE_GH_FAIL is set, and lists an older run, its
# clock ahead, and, once a run was started, the new one, its clock 10 s behind: --wait must follow the new one by its
# id, not by a clock.
GH = r'''#!/usr/bin/env python3
from datetime import datetime, timedelta, timezone
import json, os, sys

args = sys.argv[1:]
with open(os.environ["FAKE_GH_LOG"], "a+") as log:
    log.seek(0)
    started = any(json.loads(line)[:2] == ["workflow", "run"] for line in log)
    log.write(json.dumps(args) + "\n")
if os.environ.get("FAKE_GH_FAIL"):
    sys.exit("HTTP 401: Bad credentials")
if args[:2] == ["run", "list"]:
    runs = [{"databaseId": 1111, "createdAt": "2999-01-01T00:00:00Z"}]
    if started:
        behind = datetime.now(timezone.utc) - timedelta(seconds=10)
        runs.append({"databaseId": 4242, "createdAt": behind.strftime("%Y-%m-%dT%H:%M:%SZ")})
    print(json.dumps(runs))
'''


class ReleaseDeviceTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)
        self.repo, self.origin, bin_dir = self.root / "repo", self.root / "origin.git", self.root / "bin"
        self.gh_log, self.manifest = self.root / "gh.jsonl", self.root / "metadata.json"
        self.repo.mkdir()
        bin_dir.mkdir()
        for name, body in (("curl", CURL), ("gh", GH)):
            (bin_dir / name).write_text(body)
            (bin_dir / name).chmod(0o755)
        # No Git setting of this machine's (signing, hooks), and the fixture's settings for the script's own Git calls,
        # which take no -c.
        self.env = {key: value for key, value in os.environ.items() if not key.startswith("GIT_")}
        self.env.update(PATH=f"{bin_dir}{os.pathsep}{os.environ['PATH']}", FAKE_GH_LOG=str(self.gh_log),
                        FAKE_MANIFEST=str(self.manifest), PYTHONDONTWRITEBYTECODE="1", GIT_CONFIG_GLOBAL=os.devnull,
                        GIT_CONFIG_NOSYSTEM="1", GIT_CONFIG_COUNT=str(len(SETTINGS)))
        for index, (key, value) in enumerate(SETTINGS.items()):
            self.env.update({f"GIT_CONFIG_KEY_{index}": key, f"GIT_CONFIG_VALUE_{index}": value})
        self.git("init", "-q", "-b", "main")
        shutil.copytree(SCRIPTS, self.repo / "device-app" / "scripts", ignore=shutil.ignore_patterns("__pycache__"))
        self.git("add", ".")
        self.git("commit", "-qm", "first change")
        self.git("tag", "-a", "v0.1.0_device", "-m", "Harness Device 0.1.0")
        self.commit("device-app/change.txt", "newer change")
        self.git("init", "-q", "--bare", str(self.origin))
        self.git("remote", "add", "origin", str(self.origin))
        self.git("push", "-q", "origin", "main", "--tags")
        self.live("0.1.0")
        # Outside the repository, so the tree stays clean.
        self.notes = self.root / "notes.md"
        self.notes.write_text(NOTES)

    def git(self, *args):
        return subprocess.check_output([*GIT, *args], cwd=self.repo, env=self.env, stderr=subprocess.PIPE, text=True,
                                       timeout=30).strip()

    def commit(self, path, message):
        """A commit that changes path: the notes list only the commits that change device-app."""
        (self.repo / path).parent.mkdir(parents=True, exist_ok=True)
        (self.repo / path).write_text(message)
        self.git("add", path)
        self.git("commit", "-qm", message)

    def live(self, version):
        self.manifest.write_text(json.dumps({"version": version}))

    def run_script(self, *args, fail_gh=False, notes=True):
        """The script, with the notes file a release needs unless notes is False."""
        if notes and not {"--dry-run", "--prepare", "--notes-file"} & set(args):
            args = ("--notes-file", str(self.notes), *args)
        env = dict(self.env, FAKE_GH_FAIL="1") if fail_gh else self.env
        return subprocess.run(["bash", str(self.repo / "device-app" / "scripts" / "release-device.sh"), *args],
                              cwd=self.repo, env=env, capture_output=True, text=True, timeout=60)

    def run_in_terminal(self, *args):
        """The script with a terminal as its output: its exit code and what the terminal shows."""
        terminal, output = pty.openpty()
        self.addCleanup(os.close, terminal)
        # Open here until the test ends: the last lines stay readable after the script's end, on macOS as on Linux.
        self.addCleanup(os.close, output)
        script = str(self.repo / "device-app" / "scripts" / "release-device.sh")
        shown, deadline = b"", time.monotonic() + 60
        with subprocess.Popen(["bash", script, *args], cwd=self.repo, env=self.env, stdin=subprocess.DEVNULL,
                              stdout=output, stderr=output) as process:
            while True:
                ended = process.poll() is not None
                if select.select([terminal], [], [], 0.1)[0]:
                    shown += os.read(terminal, 65536)
                elif ended:
                    break
                if time.monotonic() > deadline:
                    process.kill()
                    self.fail(f"the script did not end in 60 s: {shown.decode(errors='replace')}")
        return process.returncode, shown.decode().replace("\r\n", "\n")

    def gh_calls(self):
        return [json.loads(line) for line in self.gh_log.read_text().splitlines()] if self.gh_log.exists() else []

    def tags(self, repo):
        return self.git("-C", str(repo), "tag", "-l").split()

    def message(self, tag):
        return self.git("-C", str(self.origin), "tag", "-l", "--format=%(contents)", tag)

    def test_a_release_tags_pushes_and_starts_the_run_on_the_tag(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.git("-C", str(self.origin), "cat-file", "-t", "v0.1.1_device"), "tag")
        self.assertEqual(self.git("-C", str(self.origin), "rev-parse", "v0.1.1_device^{commit}"),
                         self.git("rev-parse", "HEAD"))
        self.assertEqual(self.message("v0.1.1_device"), NOTES.strip())
        self.assertEqual(self.gh_calls(), [[*DISPATCH, "--ref", "v0.1.1_device", "-f", "version=0.1.1",
                                            "-f", "publish=true", "-f", "platforms=macos"]])

    def test_a_signing_setting_puts_no_signature_in_the_notes(self):
        # Signs anything: a signature block on stdout, gpg's status line on the status fd Git passes (2).
        gpg = self.root / "gpg"
        gpg.write_text("#!/bin/sh\ncat >/dev/null\nprintf -- '-----BEGIN PGP SIGNATURE-----\\nZmFrZQ==\\n"
                       "-----END PGP SIGNATURE-----\\n'\nprintf '\\n[GNUPG:] SIG_CREATED D 1 8 00 0 FAKE\\n' >&2\n")
        gpg.chmod(0o755)
        count = len(SETTINGS)
        for index, (key, value) in enumerate((("tag.gpgSign", "true"), ("gpg.program", str(gpg))), count):
            self.env.update({f"GIT_CONFIG_KEY_{index}": key, f"GIT_CONFIG_VALUE_{index}": value})
        self.env["GIT_CONFIG_COUNT"] = str(count + 2)
        # The fake signs: a tag cut with these settings carries its block.
        self.git("tag", "-a", "signed", "-m", "signed")
        self.assertIn("BEGIN PGP SIGNATURE", self.git("tag", "-l", "--format=%(contents)", "signed"))
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertNotIn("PGP SIGNATURE", self.message("v0.1.1_device"))

    def assert_nothing_released(self):
        self.assertEqual(self.tags(self.repo), ["v0.1.0_device"])
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
        self.assertFalse(self.gh_log.exists())

    def assert_refused(self, why, *lines):
        """Each line, alone among good ones, is refused for why, and nothing is released."""
        self.notes.write_text("\n".join(["Harness Device 0.1.1", "", *lines, "- Mac: Esc works."]) + "\n")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertEqual(result.stderr.splitlines()[1:],
                         [f"  line {number}: {why}: {line.strip()}" for number, line in enumerate(lines, 3)])
        self.assertTrue(result.stderr.startswith("ERROR "), result.stderr)
        self.assert_nothing_released()

    def test_a_release_without_a_notes_file_stops(self):
        for args in ([], ["--minor"], ["--wait"]):
            with self.subTest(args=args):
                result = self.run_script(*args, notes=False)
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertRegex(result.stderr, r"\AERROR .*--notes-file.*\n\Z")
                self.assert_nothing_released()

    def test_refuses_an_issue_or_pull_request_number(self):
        self.assert_refused(
            "an issue or pull request number",
            "- An installed Harness becomes Tim in place: the bridge release and the move (#5407, PR 2) (#5499)",
            "* The menu opens again, see #5342.",
            "- Faster: https://github.com/autonomous-ai/openharness/issues/5444",
            "- Faster: https://github.com/autonomous-ai/openharness/pull/5566/files")

    def test_refuses_a_conventional_commit_title(self):
        self.assert_refused("a commit title's form", "- feat(dial): follow the thread opened in the ChatGPT app",
                            "* fix: the menu opens", "- chore!: new keys", "Docs: the release steps",
                            "- REFACTOR(ui)!: one window")

    def test_refuses_a_revert_or_merge_title(self):
        self.assert_refused("a commit title's form",
                            '- Revert "Device app: the menu has no Open Harness; its opener and install check go"',
                            "- Merge pull request from autonomous-ai/fix", "* Merge branch 'main' into fix")

    def test_refuses_a_title_behind_any_list_or_quote_mark(self):
        self.assert_refused("a commit title's form", "1. fix: the menu", "2) fix: the menu", "• fix: the menu",
                            "– fix: the menu", "— fix: the menu", "`fix: the menu`", "> - 1. fix: the menu")
        self.assert_refused("the title of a commit in this release", "> newer change", "1. newer change",
                            "• newer change")

    def test_refuses_the_apps_own_name_as_the_area(self):
        self.assert_refused("the app's own name as the area",
                            "- Device app: the menu has no Open Harness; its opener and install check go",
                            "- Device app on Windows: an update never hangs on a held harness-device.exe",
                            "- Harness Device on Windows and Linux: the first release",
                            "- Device app Linux e2e: a raise waits for openbox to adopt the window",
                            "- Device app tests: a slow sink's test no longer needs a big pipe or a FIFO's end",
                            "* harness device: Sound on/off in the menu")

    def test_refuses_the_title_of_a_commit_it_ships(self):
        # Every commit since the last tag counts, not only those that touch device-app.
        self.commit("another-app/change.txt", "Inbox mode leaves every board (#5339) (#5379)")
        self.git("push", "-q", "origin", "main")
        self.assert_refused("the title of a commit in this release", "- newer change",
                            "*   inbox mode leaves every BOARD  ")

    def test_one_run_names_every_refused_line_and_every_reason(self):
        # CRLF line ends, and the byte order mark a Windows editor adds.
        self.notes.write_bytes(b"\xef\xbb\xbffix: the menu opens\r\n\r\n- Mac: Esc works.\r\n"
                               b"- Device app: quieter (#12)\r\n- newer change\r\n")
        expected = ["  line 1: a commit title's form: fix: the menu opens",
                    "  line 4: an issue or pull request number, the app's own name as the area: "
                    "- Device app: quieter (#12)",
                    "  line 5: the title of a commit in this release: - newer change"]
        for args in ([], ["--dry-run"], ["--prepare"]):
            with self.subTest(args=args):
                result = self.run_script(*args, "--notes-file", str(self.notes))
                self.assertEqual(result.returncode, 1, result.stdout)
                self.assertEqual(result.stderr.splitlines()[1:], expected)
                self.assert_nothing_released()

    def test_lines_written_for_people_pass(self):
        # Titles are data: neither is read as a pattern or an option.
        self.commit("device-app/change.txt", "- Mac: .*")
        self.commit("device-app/change.txt", "--help [")
        # Lines below hold these after a number that is part of the sentence, not a list's.
        self.commit("device-app/change.txt", "new voices")
        self.commit("device-app/change.txt", "5 times faster")
        self.git("push", "-q", "origin", "main")
        notes = ("Harness Device 0.1.1\n\n# Highlights\n"
                 "- Dial: the end of a voice message is no longer lost.\n"
                 "- Mac: when Esc drops a paste, the pane says so.\n"
                 "* Fixed: the app starts again after an update.\n"
                 "- Harness Device starts faster on Windows.\n"
                 "- Merge two tabs from the menu.\n"
                 "3 new voices\n- 1.5 times faster\n")
        self.notes.write_text(notes)
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.message("v0.1.1_device"), notes.strip())

    def test_the_dry_run_lists_only_the_device_apps_commits(self):
        self.commit("another-app/change.txt", "another app's change")
        self.git("push", "-q", "origin", "main")
        result = self.run_script("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("- newer change", result.stdout)
        self.assertNotIn("another app's change", result.stdout)
        # As commits, never as the notes.
        self.assertIn("  commits to write the notes from", result.stdout)
        self.assertNotIn("  notes\n", result.stdout)
        # The first release, with no tag to start from.
        self.git("tag", "-d", "v0.1.0_device")
        self.git("push", "-q", "origin", ":refs/tags/v0.1.0_device")
        self.manifest.unlink()
        result = self.run_script("--dry-run", "0.1.0", "--allow-no-manifest")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("- first change", result.stdout)
        self.assertNotIn("another app's change", result.stdout)

    def test_a_dry_run_in_a_terminal_opens_no_pager(self):
        pager, opened = self.root / "pager", self.root / "pager-opened"
        pager.write_text(f"#!/bin/sh\n: > '{opened}'\ncat\n")
        pager.chmod(0o755)
        self.env["GIT_PAGER"] = str(pager)

        def dry_run(title, *args):
            code, shown = self.run_in_terminal("--dry-run", *args)
            self.assertEqual(code, 0, shown)
            self.assertIn(f"    - {title}\n", shown)
            self.assertIn("  runs\n    git tag -a", shown)
            self.assertIn("    gh workflow run release-device.yml", shown)
            self.assertFalse(opened.exists(), "Git opened its pager")

        with self.subTest("since the last tag"):
            dry_run("newer change")
        opened.unlink(missing_ok=True)
        with self.subTest("the first release"):
            self.git("tag", "-d", "v0.1.0_device")
            self.git("push", "-q", "origin", ":refs/tags/v0.1.0_device")
            self.manifest.unlink()
            dry_run("first change", "0.1.0", "--allow-no-manifest")

    def test_a_dry_run_tags_pushes_and_starts_nothing(self):
        result = self.run_script("--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("0.1.1", result.stdout)
        self.assertIn("- newer change", result.stdout)
        self.assertIn("gh workflow run release-device.yml --ref v0.1.1_device -f version=0.1.1 -f publish=true "
                      "-f platforms=macos",
                      result.stdout)
        self.assertEqual(self.tags(self.repo), ["v0.1.0_device"])
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
        self.assertFalse(self.gh_log.exists())

    def test_prepare_starts_main_without_a_tag(self):
        result = self.run_script("--prepare")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.gh_calls(), [[*DISPATCH, "--ref", "main", "-f", "version=0.1.1", "-f", "publish=false",
                                            "-f", "platforms=macos"]])
        self.assertEqual(self.tags(self.repo), ["v0.1.0_device"])
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
        # It publishes nothing, so it needs no notes and shows no commit list as if it were them.
        self.assertNotIn("newer change", result.stdout)

    def test_prepare_runs_only_at_origin_mains_tip(self):
        self.git("checkout", "-q", "--detach", "HEAD~1")
        result = self.run_script("--prepare")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("origin/main's tip", result.stderr)
        self.git("checkout", "-q", "-b", "feature", "main")
        self.git("commit", "--allow-empty", "-qm", "unreviewed change")
        self.git("push", "-q", "origin", "feature")
        result = self.run_script("--prepare")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("not on origin/main", result.stderr)
        self.assertFalse(self.gh_log.exists())

    def test_refuses_dirty_unpushed_and_existing(self):
        (self.repo / "untracked.txt").write_text("not committed")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("dirty", result.stderr)
        (self.repo / "untracked.txt").unlink()
        self.git("commit", "--allow-empty", "-qm", "not pushed")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("not on origin/main", result.stderr)
        self.git("reset", "-q", "--hard", "HEAD~1")
        # Above the live version, so only the existing tag refuses it.
        self.live("0.0.9")
        result = self.run_script("0.1.0")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("v0.1.0_device exists", result.stderr)
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
        self.assertFalse(self.gh_log.exists())

    def test_refuses_code_older_than_the_last_release(self):
        # The last tag was cut on the newer commit; this checkout is one behind it, still on origin/main, and holds
        # the live version's tag.
        self.git("tag", "-a", "v0.1.1_device", "-m", "Harness Device 0.1.1")
        self.git("push", "-q", "origin", "v0.1.1_device")
        self.git("reset", "-q", "--hard", "HEAD~1")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("does not contain v0.1.1_device", result.stderr)
        result = self.run_script("--allow-older", "--dry-run")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("0.1.2", result.stdout)
        # Now 0.1.1 is live, and the highest tag, held here, never went live.
        self.live("0.1.1")
        self.git("tag", "-a", "v0.1.2_device", "-m", "Harness Device 0.1.2")
        self.git("push", "-q", "origin", "v0.1.2_device")
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("does not contain v0.1.1_device", result.stderr)
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device", "v0.1.1_device", "v0.1.2_device"])
        self.assertFalse(self.gh_log.exists())

    def test_an_unreadable_manifest_stops_unless_it_is_the_first_release(self):
        self.manifest.unlink()
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn(MANIFEST_URL, result.stderr)
        # The first release: no tag anywhere yet.
        self.git("tag", "-d", "v0.1.0_device")
        self.git("push", "-q", "origin", ":refs/tags/v0.1.0_device")
        result = self.run_script("--prepare", "0.1.0", "--allow-no-manifest")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.gh_calls(), [[*DISPATCH, "--ref", "main", "-f", "version=0.1.0", "-f", "publish=false",
                                            "-f", "platforms=macos"]])
        self.assertEqual(self.tags(self.repo) + self.tags(self.origin), [])
        result = self.run_script("0.1.0", "--allow-no-manifest")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
        self.assertEqual(self.gh_calls()[-1], [*DISPATCH, "--ref", "v0.1.0_device", "-f", "version=0.1.0",
                                               "-f", "publish=true", "-f", "platforms=macos"])
        result = self.run_script("0.1.1", "--allow-no-manifest")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("v0.1.0_device", result.stderr)
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])

    def test_a_refused_push_leaves_no_tag_and_a_rerun_releases(self):
        hook = self.origin / "hooks" / "pre-receive"
        hook.write_text("#!/bin/sh\nexit 1\n")
        hook.chmod(0o755)
        result = self.run_script()
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("could not push v0.1.1_device", result.stderr)
        self.assertEqual(self.tags(self.repo), ["v0.1.0_device"])
        self.assertFalse(self.gh_log.exists())
        hook.unlink()
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.tags(self.origin), ["v0.1.0_device", "v0.1.1_device"])

    def test_a_dispatch_that_fails_after_the_push_says_what_to_run(self):
        result = self.run_script(fail_gh=True)
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("gh workflow run release-device.yml --ref v0.1.1_device -f version=0.1.1 -f publish=true "
                      "-f platforms=macos",
                      result.stderr)
        self.assertIn("v0.1.1_device", self.tags(self.origin))
        self.assertIn("v0.1.1_device", self.tags(self.repo))
        # The other way out the message names: a second run releases the next version.
        self.assertIn("or run make release-device again to release the next version", result.stderr)
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.gh_calls()[-1], [*DISPATCH, "--ref", "v0.1.2_device", "-f", "version=0.1.2",
                                               "-f", "publish=true", "-f", "platforms=macos"])

    def test_wait_follows_the_run_it_started(self):
        head = self.git("rev-parse", "HEAD")
        for args, dispatch, run_filter in (
                (["--wait"],
                 ["--ref", "v0.1.1_device", "-f", "version=0.1.1", "-f", "publish=true", "-f", "platforms=macos"],
                 ["--commit", head]),
                (["--prepare", "--wait"],
                 ["--ref", "main", "-f", "version=0.1.2", "-f", "publish=false", "-f", "platforms=macos"],
                 ["--branch", "main"])):
            with self.subTest(args=args):
                self.gh_log.unlink(missing_ok=True)
                result = self.run_script(*args)
                self.assertEqual(result.returncode, 0, result.stderr)
                # The runs listed before the start, then the one that was not listed.
                runs = ["run", "list", "--workflow", "release-device.yml", "--event", "workflow_dispatch",
                        "--json", "databaseId", *run_filter]
                self.assertEqual(self.gh_calls(), [runs, [*DISPATCH, *dispatch], runs,
                                                   ["run", "watch", "4242", "--exit-status"]])

    def test_the_notes_file_is_the_tag_message(self):
        # Outside the repository, so the tree stays clean; a "#" line stays, as the tag is written verbatim.
        notes = self.root / "notes.md"
        notes.write_text("Harness Device 0.1.1\n\n# Highlights\n- Hand-written.\n")
        result = self.run_script("--notes-file", str(notes))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.message("v0.1.1_device"), "Harness Device 0.1.1\n\n# Highlights\n- Hand-written.")
        notes.write_text("\n \n")
        result = self.run_script("--notes-file", str(notes))
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("notes", result.stderr)
        self.assertNotIn("v0.1.2_device", self.tags(self.origin))

    def test_a_release_is_macos_only_unless_asked(self):
        result = self.run_script()
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("  platforms  macos\n", result.stdout)
        self.assertEqual(self.gh_calls(), [[*DISPATCH, "--ref", "v0.1.1_device", "-f", "version=0.1.1",
                                            "-f", "publish=true", "-f", "platforms=macos"]])

    def test_platforms_all_reaches_the_run(self):
        result = self.run_script("--platforms", "all")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("  platforms  all\n", result.stdout)
        self.assertEqual(self.gh_calls(), [[*DISPATCH, "--ref", "v0.1.1_device", "-f", "version=0.1.1",
                                            "-f", "publish=true", "-f", "platforms=all"]])
        result = self.run_script("--prepare", "--platforms", "all")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.gh_calls()[-1], [*DISPATCH, "--ref", "main", "-f", "version=0.1.2",
                                               "-f", "publish=false", "-f", "platforms=all"])

    def test_another_platforms_value_stops_before_the_tag(self):
        for args in (["--platforms", "windows"], ["--platforms"]):
            with self.subTest(args=args):
                result = self.run_script(*args)
                self.assertEqual(result.returncode, 1, result.stdout)
                # Not the unknown-flag refusal: it names what --platforms takes.
                self.assertIn("--platforms takes macos or all", result.stderr)
                self.assertEqual(self.tags(self.repo), ["v0.1.0_device"])
                self.assertEqual(self.tags(self.origin), ["v0.1.0_device"])
                self.assertFalse(self.gh_log.exists())

    def test_an_unknown_flag_stops(self):
        result = self.run_script("--publish")
        self.assertEqual(result.returncode, 1, result.stdout)
        self.assertIn("--publish", result.stderr)
        self.assertFalse(self.gh_log.exists())


if __name__ == "__main__":
    unittest.main()
