"""A passing outage of a runner's Ubuntu mirrors costs a wait; a lasting one fails, naming apt (#4186). A retry fetches
from archive.ubuntu.com, as a regional mirror may be up but crawling (run 45331534043). The runner's unused Microsoft
source goes before apt reads it, as its 403 failed apt-get update before any test ran (run 48802939168, #5286), but
only on a GitHub-hosted runner and only from a file whose every source apt reads is Microsoft's."""
import os
from pathlib import Path
import re
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/apt-install.sh"

# apt-get as a runner's mirrors answer it: an update whose indexes cannot be fetched still exits 0 ("ignored, or old
# ones used instead", run 43039005877), and the download after it fails. FAIL_UPDATES and FAIL_DOWNLOADS fail the
# first calls of each; an update that fails is one `timeout` stopped (124), after apt's error for an index. A download
# that fails prints FETCH_ERROR, apt's lines for the packages it could not fetch. Each update keeps a copy of the
# sources it read, so a test sees which mirrors each attempt used, and every call notes the language apt would speak.
# FAIL_INSTALL is the exit code of the install from what was downloaded.
FAKE_APT = """#!/bin/sh
echo "apt-get $*" >> "$STATE/calls"
echo "${LC_ALL-unset}" >> "$STATE/languages"
case "$*" in
  *" update") kind=updates; fail=${FAIL_UPDATES:-0}; code=124
    error="E: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease  Could not connect" ;;
  *--download-only*) kind=downloads; fail=${FAIL_DOWNLOADS:-0}; code=100; error=${FETCH_ERROR:-} ;;
  *) exit "${FAIL_INSTALL:-0}" ;;
esac
n=$(($(cat "$STATE/$kind" 2>/dev/null || echo 0) + 1))
echo "$n" > "$STATE/$kind"
[ "$kind" = updates ] && cp -R "$STATE/apt" "$STATE/apt-at-update-$n"
if [ "$n" -le "$fail" ]; then
  [ -n "$error" ] && printf '%s\\n' "$error" >&2
  exit "$code"
fi
exit 0
"""
# apt-config as apt answers `apt-config shell NAME KEY...`, with apt's source files in the test's own directory.
FAKE_APT_CONFIG = """#!/bin/sh
[ "$1" = shell ] || exit 100
shift
while [ "$#" -ge 2 ]; do
  case "$2" in
    Dir::Etc::sourcelist/f) echo "$1='$STATE/apt/sources.list'" ;;
    Dir::Etc::sourceparts/d) echo "$1='$STATE/apt/sources.list.d/'" ;;
  esac
  shift 2
done
"""
FAKE_TIMEOUT = """#!/bin/sh
echo "timeout $1" >> "$STATE/calls"
shift
exec "$@"
"""
# Never a real wait: the test reads how long the script would have waited.
FAKE_SLEEP = """#!/bin/sh
echo "sleep $1" >> "$STATE/calls"
"""

APT = "apt-get -q -o Acquire::Retries=3"
UPDATE = f"{APT} update"
DOWNLOAD = f"{APT} install -y --no-install-recommends --download-only tmux zsh"
INSTALL = f"{APT} install -y --no-install-recommends tmux zsh"

# apt's sources as a GitHub ubuntu-24.04 runner has them: a deb822 file reading its mirrors from a mirror list whose
# first mirror is regional, a security stanza, and one-line sources, two of them on regional mirrors. {state} is the
# test's directory.
SOURCES = {
    "sources.list": "deb http://azure.archive.ubuntu.com/ubuntu/ noble-backports main\n",
    "sources.list.d/ubuntu.sources": (
        "Types: deb\nURIs: mirror+file:{state}/apt/apt-mirrors.txt\nSuites: noble noble-updates\nComponents: main\n\n"
        "Types: deb\nURIs: http://security.ubuntu.com/ubuntu/\nSuites: noble-security\nComponents: main\n"
    ),
    "sources.list.d/extra.list": (
        "deb https://eu-west-1.ec2.archive.ubuntu.com/ubuntu noble universe\n"
        "deb https://ppa.launchpadcontent.net/git-core/ppa/ubuntu noble main\n"
    ),
    "apt-mirrors.txt": (
        "http://us-east-2.ec2.archive.ubuntu.com/ubuntu/\tpriority:1\n"
        "https://archive.ubuntu.com/ubuntu/\tpriority:2\n"
        "https://security.ubuntu.com/ubuntu/\tpriority:3\n"
    ),
}
# apt's error when it could not fetch tmux's package, as a mirror outage prints it.
TMUX_FETCH_ERROR = (
    "E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/t/tmux/tmux_3.4-1build1_amd64.deb"
    "  Could not connect to archive.ubuntu.com:80 (185.125.190.81), connection timed out"
)
# apt's errors for a package whose name is no Debian package name, which the error must not repeat, then tmux's.
ODD_NAME_FETCH_ERROR = (
    "E: Failed to fetch http://archive.ubuntu.com/ubuntu/pool/main/x/x/::warning::Odd%20Name_1.0_amd64.deb  404\n"
    + TMUX_FETCH_ERROR
)
# The Microsoft source a GitHub ubuntu-24.04 runner has, which answered 403 "no longer signed" (run 48802939168), in
# apt's one-line form and in deb822 form.
MICROSOFT_LIST = (
    "# Microsoft's packages\n"
    "deb [arch=amd64,arm64,armhf] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n"
)
MICROSOFT_SOURCES = (
    "Types: deb\nURIs: https://packages.microsoft.com/ubuntu/24.04/prod\nSuites: noble\nComponents: main\n"
    "Signed-By: /usr/share/keyrings/microsoft-prod.gpg\n"
)
# A source that names Microsoft and another host, which some job may install from.
MIXED_LIST = (
    "deb https://packages.microsoft.com/ubuntu/24.04/prod noble main\n"
    "deb https://ppa.launchpadcontent.net/git-core/ppa/ubuntu noble main\n"
)
# Files that name Microsoft and another host as apt reads them, or that the script cannot be sure of: each stays.
KEPT_SOURCES = {
    "two URIs in one field": (
        "Types: deb\nURIs: https://packages.microsoft.com/x http://archive.ubuntu.com/ubuntu\nSuites: noble\n"
        "Components: main\n"
    ),
    "a second URI on a continuation line": (
        "Types: deb\nURIs: https://packages.microsoft.com/x\n http://archive.ubuntu.com/ubuntu\nSuites: noble\n"
        "Components: main\n"
    ),
    "a look-alike host": (
        "Types: deb\nURIs: https://packages.microsoft.com.evil.example/x\nSuites: noble\nComponents: main\n\n"
        "Types: deb\nURIs: https://packages.microsoft.commerce/x\nSuites: noble\nComponents: main\n"
    ),
    "a field name with no space after its colon": (
        MICROSOFT_SOURCES + "\nTypes: deb\nURIs:http://other.example/ubuntu\nSuites: noble\nComponents: main\n"
    ),
    "a field name in another case": (
        MICROSOFT_SOURCES + "\nTypes: deb\nuris: http://other.example/ubuntu\nSuites: noble\nComponents: main\n"
    ),
    # Only an empty line ends a stanza: a line of spaces does not end the field before it.
    "a line of spaces inside a field": (
        "Types: deb\nURIs: https://packages.microsoft.com/x\n   \n https://other.example/ubuntu\nSuites: noble\n"
        "Components: main\n"
    ),
    "another scheme": "Types: deb\nURIs: mirror+https://packages.microsoft.com/x\nSuites: noble\nComponents: main\n",
}
KEPT_LISTS = {
    "a look-alike host": (
        "deb https://packages.microsoft.com.evil.example/x noble main\n"
        "deb https://packages.microsoft.commerce/x noble main\n"
    ),
    "an indented deb line, which apt reads": MICROSOFT_LIST + "  deb http://ppa.example/ubuntu noble main\n",
    "a line that is not a deb line": MICROSOFT_LIST + "Types: deb\n",
    # Only the options right after `deb` are options: brackets later on are part of the URI.
    "brackets in the URI": "deb https://packages.microsoft.com[.evil]/x noble main\n",
    "another scheme": "deb mirror+https://packages.microsoft.com/ubuntu/24.04/prod noble main\n",
}
# One-line Microsoft sources as runners have them, and with spaces inside the options, which apt reads too.
DROPPED_LISTS = {
    "ubuntu-22.04's": "deb [arch=amd64,arm64,armhf] https://packages.microsoft.com/ubuntu/22.04/prod jammy main\n",
    "spaced options": (
        "deb [ arch=amd64 signed-by=/usr/share/keyrings/microsoft.gpg ] http://packages.microsoft.com/x noble main\n"
    ),
}
# The same sources with every regional mirror swapped for archive.ubuntu.com.
MAIN_ARCHIVE_SOURCES = {
    "sources.list": "deb http://archive.ubuntu.com/ubuntu/ noble-backports main\n",
    "sources.list.d/ubuntu.sources": SOURCES["sources.list.d/ubuntu.sources"],
    "sources.list.d/extra.list": (
        "deb https://archive.ubuntu.com/ubuntu noble universe\n"
        "deb https://ppa.launchpadcontent.net/git-core/ppa/ubuntu noble main\n"
    ),
    "apt-mirrors.txt": (
        "http://archive.ubuntu.com/ubuntu/\tpriority:1\n"
        "https://archive.ubuntu.com/ubuntu/\tpriority:2\n"
        "https://security.ubuntu.com/ubuntu/\tpriority:3\n"
    ),
}
# apt's sources as a GitHub ubuntu-22.04-arm runner has them: every mirror on ports.ubuntu.com, none on
# archive.ubuntu.com but a line commented out, which apt never reads.
PORTS_SOURCES = {
    "sources.list": (
        "# deb http://archive.ubuntu.com/ubuntu/ jammy main\n"
        "deb http://ports.ubuntu.com/ubuntu-ports/ jammy main\n"
        "deb http://ports.ubuntu.com/ubuntu-ports/ jammy-security main\n"
    ),
}


def read_sources(apt_dir, state):
    """Every file under apt_dir, the test's directory written back as {state}."""
    return {
        str(path.relative_to(apt_dir)): path.read_text().replace(state, "{state}")
        for path in sorted(apt_dir.rglob("*")) if path.is_file()
    }


class AptInstallTests(unittest.TestCase):
    def install(
        self, *packages, fail_updates=0, fail_downloads=0, fail_install=0, fetch_error="", sources=SOURCES,
        runner_environment=None, extra_env=None,
    ):
        with tempfile.TemporaryDirectory() as state:
            bin_dir = Path(state) / "bin"
            bin_dir.mkdir()
            fakes = (("apt-get", FAKE_APT), ("apt-config", FAKE_APT_CONFIG), ("timeout", FAKE_TIMEOUT), ("sleep", FAKE_SLEEP))
            for name, body in fakes:
                (bin_dir / name).write_text(body)
                (bin_dir / name).chmod(0o755)
            (Path(state) / "apt" / "sources.list.d").mkdir(parents=True)
            for name, text in sources.items():
                path = Path(state) / "apt" / name
                path.parent.mkdir(parents=True, exist_ok=True)
                path.write_text(text.replace("{state}", state))
            temp_dir = Path(state) / "tmp"
            temp_dir.mkdir()
            env = {
                **os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": state, "TMPDIR": str(temp_dir),
                "FAIL_UPDATES": str(fail_updates), "FAIL_DOWNLOADS": str(fail_downloads),
                "FAIL_INSTALL": str(fail_install), "FETCH_ERROR": fetch_error, **(extra_env or {}),
            }
            # The test may itself run on a GitHub-hosted runner: each test says which runner the script is on.
            env.pop("RUNNER_ENVIRONMENT", None)
            if runner_environment is not None:
                env["RUNNER_ENVIRONMENT"] = runner_environment
            # A step's input may stay open and silent: a command that read it would wait there for good.
            silent_input, held_open = os.pipe()
            try:
                done = subprocess.run(
                    ["bash", str(SCRIPT), *packages], env=env, stdin=silent_input, capture_output=True, text=True,
                    timeout=30,
                )
            finally:
                os.close(silent_input)
                os.close(held_open)
            calls_file = Path(state) / "calls"
            calls = calls_file.read_text().splitlines() if calls_file.exists() else []
            # The sources each update read, in order, then the sources the run left.
            self.sources_seen = [
                read_sources(Path(state) / f"apt-at-update-{n}", state) for n in range(1, calls.count(UPDATE) + 1)
            ]
            self.sources_left = read_sources(Path(state) / "apt", state)
            self.temp_left = sorted(path.name for path in temp_dir.iterdir())
            languages_file = Path(state) / "languages"
            self.languages = set(languages_file.read_text().split()) if languages_file.exists() else set()
            return done, calls

    def test_a_reachable_mirror_downloads_then_installs_once_with_every_network_call_bounded(self):
        done, calls = self.install("tmux", "zsh")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, ["timeout 180", UPDATE, "timeout 180", DOWNLOAD, INSTALL])

    def test_an_install_that_fails_fails_the_script_with_its_code_and_leaves_no_temporary_file(self):
        done, calls = self.install("tmux", "zsh", fail_install=100)
        self.assertEqual(done.returncode, 100, done.stdout + done.stderr)
        self.assertEqual(calls.count(INSTALL), 1)
        self.assertEqual(calls[-1], INSTALL)
        self.assertEqual(self.temp_left, [])

    def test_every_apt_call_speaks_english_so_its_fetch_errors_can_be_read(self):
        done, _ = self.install(
            "tmux", "zsh", fail_downloads=1, fetch_error=TMUX_FETCH_ERROR, extra_env={"LC_ALL": "de_DE.UTF-8"}
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.languages, {"C"})

    def test_a_first_attempt_that_downloads_leaves_the_sources_as_they_were(self):
        done, _ = self.install("tmux", "zsh")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [SOURCES])
        self.assertEqual(self.sources_left, SOURCES)

    def test_a_passing_blip_costs_one_wait(self):
        done, calls = self.install("tmux", "zsh", fail_downloads=1)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, [
            "timeout 180", UPDATE, "timeout 180", DOWNLOAD, "sleep 30",
            "timeout 180", UPDATE, "timeout 180", DOWNLOAD, INSTALL,
        ])
        self.assertIn("apt: attempt 1 of 3 could not download; trying again in 30s from archive.ubuntu.com", done.stdout)

    def test_a_retry_fetches_from_archive_ubuntu_com_as_a_regional_mirror_may_be_up_but_crawling(self):
        done, _ = self.install("tmux", "zsh", fail_downloads=2)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [SOURCES, MAIN_ARCHIVE_SOURCES, MAIN_ARCHIVE_SOURCES])
        self.assertEqual(self.sources_left, MAIN_ARCHIVE_SOURCES)
        self.assertIn("apt: attempt 2 of 3 could not download; trying again in 60s from archive.ubuntu.com", done.stdout)

    def test_an_update_that_fails_or_runs_out_of_time_is_tried_again_before_any_download(self):
        done, calls = self.install("tmux", "zsh", fail_updates=2)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(calls, [
            "timeout 180", UPDATE, "sleep 30", "timeout 180", UPDATE, "sleep 60",
            "timeout 180", UPDATE, "timeout 180", DOWNLOAD, INSTALL,
        ])

    def test_a_lasting_outage_fails_after_three_attempts_naming_apt_and_installs_nothing(self):
        done, calls = self.install("tmux", "zsh", fail_downloads=99)
        self.assertEqual(done.returncode, 1)
        self.assertEqual([call for call in calls if call.startswith("sleep")], ["sleep 30", "sleep 60"])
        self.assertEqual(calls.count(DOWNLOAD), 3)
        self.assertNotIn(INSTALL, calls)
        self.assertIn(
            "::error title=apt::apt could not download tmux zsh from the runner's apt sources and archive.ubuntu.com"
            " after 3 attempts",
            done.stdout,
        )

    def test_a_runner_on_ports_ubuntu_com_keeps_its_sources_and_never_claims_archive_ubuntu_com(self):
        done, _ = self.install("tmux", "zsh", fail_downloads=99, sources=PORTS_SOURCES)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [PORTS_SOURCES] * 3)
        self.assertEqual(self.sources_left, PORTS_SOURCES)
        self.assertNotIn("archive.ubuntu.com", done.stdout)
        self.assertIn("apt: attempt 1 of 3 could not download; trying again in 30s\n", done.stdout)
        self.assertIn(
            "::error title=apt::apt could not download tmux zsh from the runner's apt sources after 3 attempts",
            done.stdout,
        )

    def test_a_runner_with_no_sources_still_fails_in_bounded_time_naming_apt(self):
        done, calls = self.install("tmux", "zsh", fail_downloads=99, sources={})
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertEqual(calls.count(DOWNLOAD), 3)
        self.assertIn("::error title=apt::", done.stdout)

    def test_the_runners_microsoft_source_is_dropped_before_the_first_update_and_named(self):
        done, _ = self.install(
            "tmux", "zsh", sources={**SOURCES, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST},
            runner_environment="github-hosted",
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [SOURCES])
        self.assertEqual(self.sources_left, SOURCES)
        dropped = [line for line in done.stdout.splitlines() if line.startswith("apt: dropped ")]
        self.assertEqual(len(dropped), 1, done.stdout)
        self.assertTrue(
            dropped[0].endswith("/apt/sources.list.d/microsoft-prod.list: packages.microsoft.com, which no job installs from"),
            dropped[0],
        )

    def test_a_microsoft_source_in_deb822_form_is_dropped(self):
        done, _ = self.install(
            "tmux", "zsh", sources={**SOURCES, "sources.list.d/microsoft.sources": MICROSOFT_SOURCES},
            runner_environment="github-hosted",
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [SOURCES])
        self.assertIn("/apt/sources.list.d/microsoft.sources: packages.microsoft.com", done.stdout)

    def test_a_microsoft_deb_src_source_is_dropped(self):
        deb_src = "deb-src [arch=amd64] https://packages.microsoft.com/ubuntu/24.04/prod noble main\n"
        done, _ = self.install(
            "tmux", "zsh", sources={**SOURCES, "sources.list.d/microsoft-src.list": deb_src},
            runner_environment="github-hosted",
        )
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [SOURCES])
        self.assertIn("/apt/sources.list.d/microsoft-src.list: packages.microsoft.com", done.stdout)

    def test_each_one_line_shape_of_a_microsoft_only_source_is_dropped(self):
        for name, text in DROPPED_LISTS.items():
            with self.subTest(case=name):
                done, _ = self.install(
                    "tmux", "zsh", sources={**SOURCES, "sources.list.d/microsoft.list": text},
                    runner_environment="github-hosted",
                )
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertEqual(self.sources_left, SOURCES)
                self.assertIn("/apt/sources.list.d/microsoft.list: packages.microsoft.com", done.stdout)

    def test_off_a_github_hosted_runner_a_persons_own_microsoft_source_stays(self):
        sources = {**SOURCES, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST}
        for runner_environment in (None, "self-hosted"):
            with self.subTest(runner_environment=runner_environment):
                done, _ = self.install("tmux", "zsh", sources=sources, runner_environment=runner_environment)
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertEqual(self.sources_left, sources)
                self.assertNotIn("apt: dropped", done.stdout)

    def test_run_as_root_without_being_told_it_is_on_a_github_hosted_runner_it_says_the_sources_stay(self):
        # sudo resets the environment: a caller that does not pass RUNNER_ENVIRONMENT through is seen in the log.
        sources = {**SOURCES, "sources.list.d/microsoft-prod.list": MICROSOFT_LIST}
        done, _ = self.install("tmux", "zsh", sources=sources, extra_env={"SUDO_USER": "runner"})
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_left, sources)
        notices = [line for line in done.stdout.splitlines() if "GitHub-hosted" in line]
        self.assertEqual(notices, [NOT_HOSTED_NOTICE], done.stdout)

    def test_on_a_github_hosted_runner_it_says_nothing_of_where_it_runs(self):
        done, _ = self.install("tmux", "zsh", runner_environment="github-hosted", extra_env={"SUDO_USER": "runner"})
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertNotIn(NOT_HOSTED_NOTICE, done.stdout)

    def test_a_file_apt_reads_another_host_from_or_that_is_unclear_stays(self):
        cases = [("sources.list.d/kept.sources", name, text) for name, text in KEPT_SOURCES.items()]
        cases += [("sources.list.d/kept.list", name, text) for name, text in KEPT_LISTS.items()]
        for path, name, text in cases:
            with self.subTest(path=path, case=name):
                sources = {**SOURCES, path: text}
                done, _ = self.install("tmux", "zsh", sources=sources, runner_environment="github-hosted")
                self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
                self.assertEqual(self.sources_left, sources)
                self.assertNotIn("apt: dropped", done.stdout)

    def test_a_source_that_names_another_host_and_the_main_sources_list_are_kept(self):
        sources = {**SOURCES, "sources.list.d/mixed.list": MIXED_LIST, "sources.list": MICROSOFT_LIST}
        done, _ = self.install("tmux", "zsh", sources=sources, runner_environment="github-hosted")
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual(self.sources_seen, [sources])
        self.assertEqual(self.sources_left, sources)
        self.assertNotIn("apt: dropped", done.stdout)

    def test_a_mirror_that_cannot_serve_a_package_fails_after_three_attempts_naming_the_package(self):
        done, calls = self.install("tmux", "zsh", fail_downloads=99, fetch_error=TMUX_FETCH_ERROR)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertEqual(calls.count(UPDATE), 3)
        self.assertEqual(calls.count(DOWNLOAD), 3)
        self.assertNotIn(INSTALL, calls)
        # apt's own words stay in the log.
        self.assertIn(TMUX_FETCH_ERROR, done.stdout + done.stderr)
        self.assertIn(
            "::error title=apt::apt could not fetch tmux from the runner's apt sources and archive.ubuntu.com"
            " after 3 attempts\n",
            done.stdout,
        )

    def test_the_error_names_only_what_reads_as_a_package_name(self):
        done, _ = self.install("tmux", "zsh", fail_downloads=99, fetch_error=ODD_NAME_FETCH_ERROR)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertIn(
            "::error title=apt::apt could not fetch tmux from the runner's apt sources and archive.ubuntu.com"
            " after 3 attempts\n",
            done.stdout,
        )

    def test_an_index_that_cannot_be_fetched_fails_naming_the_packages_asked_for_and_the_update(self):
        done, calls = self.install("tmux", "zsh", fail_updates=99)
        self.assertEqual(done.returncode, 1, done.stdout + done.stderr)
        self.assertEqual(calls.count(UPDATE), 3)
        self.assertNotIn(DOWNLOAD, calls)
        self.assertIn(
            "E: Failed to fetch http://archive.ubuntu.com/ubuntu/dists/noble/InRelease", done.stdout + done.stderr
        )
        self.assertIn(
            "::error title=apt::apt could not download tmux zsh from the runner's apt sources and archive.ubuntu.com"
            " after 3 attempts: the last one's update failed\n",
            done.stdout,
        )

    def test_a_blip_that_could_not_fetch_a_package_costs_one_wait(self):
        done, calls = self.install("tmux", "zsh", fail_downloads=1, fetch_error=TMUX_FETCH_ERROR)
        self.assertEqual(done.returncode, 0, done.stdout + done.stderr)
        self.assertEqual([call for call in calls if call.startswith("sleep")], ["sleep 30"])
        self.assertEqual(calls[-1], INSTALL)
        self.assertNotIn("::error", done.stdout)

    def test_no_package_is_a_usage_error(self):
        done, calls = self.install()
        self.assertEqual(done.returncode, 2)
        self.assertIn("usage: apt-install.sh PACKAGE...", done.stderr)
        self.assertEqual(calls, [])


# What the script says when it was not told it runs on a GitHub-hosted runner, and so drops no source.
NOT_HOSTED_NOTICE = (
    "apt: the sources stay as they are: RUNNER_ENVIRONMENT does not say this is a GitHub-hosted runner"
)
# A line that runs apt-install.sh, and the one way to run it: sudo resets the environment, so the caller passes
# RUNNER_ENVIRONMENT through, empty where it is unset (`set -u` scripts).
RUNS_APT_INSTALL = re.compile(r"\b(sudo|bash)\b.*apt-install\.sh")
PASSES_RUNNER_ENVIRONMENT = re.compile(
    r'\bsudo RUNNER_ENVIRONMENT="\$\{RUNNER_ENVIRONMENT:-\}" bash .*apt-install\.sh\b'
)
# A line that runs apt itself: apt-get or apt, after any flags, then a command that reads or changes sources or
# packages; or add-apt-repository.
INLINE_APT = re.compile(
    r"\b(apt-get|apt)(\s+(-o\s+\S+|-\S+))*\s+(update|install|upgrade|full-upgrade|dist-upgrade|remove|purge)\b"
    r"|\badd-apt-repository\b"
)


def maintained_workflows_and_actions():
    """Every workflow and action but Harness OS's (os.yml, os-*.yml, vm-tools), which is no longer maintained."""
    workflows = [
        path for path in sorted((ROOT / ".github/workflows").glob("*.y*ml"))
        if path.suffix in (".yml", ".yaml") and not path.name.startswith("os")
    ]
    actions = [
        path for path in sorted((ROOT / ".github/actions").glob("*/action.y*ml"))
        if path.suffix in (".yml", ".yaml") and path.parent.name != "vm-tools"
    ]
    return workflows + actions


class OneInstallScriptTests(unittest.TestCase):
    """Every maintained workflow and action installs from apt one way: apt-install.sh's retries and dropped sources hold
    for each."""

    def test_every_maintained_workflow_and_action_installs_from_apt_only_through_apt_install_sh(self):
        files = maintained_workflows_and_actions()
        read = {str(path.relative_to(ROOT)) for path in files}
        self.assertIn(".github/workflows/ci.yml", read)
        self.assertIn(".github/actions/cli-e2e-setup/action.yml", read)
        self.assertNotIn(".github/workflows/os.yml", read)
        self.assertNotIn(".github/actions/vm-tools/action.yml", read)
        own_apt = [
            f"{path.relative_to(ROOT)}:{number}: {line.strip()}"
            for path in files
            for number, line in enumerate(path.read_text().splitlines(), 1)
            if not line.strip().startswith("#") and INLINE_APT.search(line)
        ]
        self.assertEqual(own_apt, [])

    def test_every_caller_tells_apt_install_sh_it_runs_on_a_github_hosted_runner(self):
        files = maintained_workflows_and_actions()
        files += sorted((ROOT / "device-app/scripts").glob("*.sh"))
        files += sorted((ROOT / "device-app/scripts/e2e").glob("*.sh"))
        runs = [
            (path, number, line.strip())
            for path in files
            for number, line in enumerate(path.read_text().splitlines(), 1)
            if not line.strip().startswith("#") and RUNS_APT_INSTALL.search(line)
        ]
        callers = {str(path.relative_to(ROOT)) for path, _, _ in runs}
        self.assertIn(".github/workflows/ci.yml", callers)
        self.assertIn("device-app/scripts/release-setup.sh", callers)
        self.assertIn("device-app/scripts/e2e/linux-install.sh", callers)
        not_passed = [
            f"{path.relative_to(ROOT)}:{number}: {line}"
            for path, number, line in runs if not PASSES_RUNNER_ENVIRONMENT.search(line)
        ]
        self.assertEqual(not_passed, [])

    def test_the_scan_sees_each_way_a_line_runs_apt(self):
        runs = [
            "sudo apt-get update -qq", "sudo apt-get -y install tmux", "sudo apt install -y zsh",
            "sudo apt-get -o Acquire::Retries=3 install tmux", "apt-get dist-upgrade", "sudo apt purge x",
            "sudo add-apt-repository ppa:x/y",
        ]
        for line in runs:
            self.assertTrue(INLINE_APT.search(line), line)
        others = ("sudo bash scripts/apt-install.sh tmux zsh", "apt brings the libraries it needs", "cargo test --test raise")
        for line in others:
            self.assertFalse(INLINE_APT.search(line), line)


if __name__ == "__main__":
    unittest.main()
