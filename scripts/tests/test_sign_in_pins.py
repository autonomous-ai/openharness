"""The weekly sign-in pin guard (#5412): its verdict script, and the fences codex-hook-trust.yml keeps around it."""
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile
import textwrap
import unittest

from test_cli_e2e_workflow import jobs
from test_pr_e2e_jobs import step

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/sign-in-pins-result.py"
WORKFLOW = ROOT / ".github/workflows/codex-hook-trust.yml"
CONTAINERFILE = ROOT / "cli/e2e/signInPins/Containerfile"
RUN_SH = ROOT / "cli/e2e/signInPins/run.sh"
REPORT = "Open or update the one issue"

CLAUDE_CODE_PAGE = "https://claude.com/cai/oauth/authorize?client_id=9d1c250a&redirect_uri=x"
CLAUDE_LOCAL_PAGE = "https://claude.com/cai/oauth/authorize?client_id=9d1c250a&redirect_uri=y"
CODEX_PAGE = "https://auth.openai.com/oauth/authorize?client_id=app_E&redirect_uri=z"


def checks(**verdicts):
    """result.json's checks, each passing unless named: claude_printed='client' and so on; 'none' has no page."""
    pages = {("claude", "printed"): CLAUDE_CODE_PAGE, ("claude", "browser"): CLAUDE_LOCAL_PAGE,
             ("codex", "printed"): CODEX_PAGE}
    out = []
    for (engine, origin), page in pages.items():
        verdict = verdicts.get(f"{engine}_{origin}", "ok")
        out.append({"engine": engine, "from": origin, "page": None if verdict == "none" else page, "verdict": verdict})
    return out


def workflow_jobs():
    return jobs(WORKFLOW.read_text().split("\njobs:\n", 1)[-1])


def run_script(job, name):
    """A step's `run: |` script, dedented, as the runner's bash gets it."""
    block = step(job, name)
    found = re.search(r"(?m)^        run: \|\n((?:          .*\n|\n)+)", block)
    return textwrap.dedent(found.group(1))


class ResultTests(unittest.TestCase):
    def verdict(self, result, claude="2.1.347", codex="0.177.4"):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        path, output = Path(folder.name) / "result.json", Path(folder.name) / "output"
        if result is not None:
            path.write_text(result if isinstance(result, str) else json.dumps(result))
        run = subprocess.run([sys.executable, "-I", str(SCRIPT), str(path), "--claude", claude, "--codex", codex,
                              "--output", str(output)], capture_output=True, text=True)
        return run.returncode, run.stdout, output.read_text() if output.exists() else ""

    def test_every_page_passing_is_green_and_names_each(self):
        code, summary, output = self.verdict(checks())
        self.assertEqual(code, 0)
        self.assertEqual(output, "failed=\n")
        self.assertIn("| Claude Code | 2.1.347 | printed | passes | `" + CLAUDE_CODE_PAGE + "` |", summary)
        self.assertIn("| Claude Code | 2.1.347 | browser | passes |", summary)
        self.assertIn("| Codex | 0.177.4 | printed | passes |", summary)

    def test_a_changed_pin_is_red_and_named_in_fixed_words(self):
        code, summary, output = self.verdict(checks(claude_printed="client", codex_printed="redirect"))
        self.assertEqual(code, 1)
        self.assertEqual(output, "failed=claude-printed-client,codex-printed-redirect\n")
        self.assertIn("client changed", summary)
        self.assertIn("return address changed", summary)

    def test_an_unconfirmed_page_is_red_and_named(self):
        # Claude Code's opaque printed page with no BROWSER page that passed (#5460): the daemon would refuse it.
        code, summary, output = self.verdict(checks(claude_printed="unconfirmed", claude_browser="none"))
        self.assertEqual((code, output), (1, "failed=claude-printed-unconfirmed,claude-browser-none\n"))
        self.assertIn("| Claude Code | 2.1.347 | printed | unconfirmed: no BROWSER page passed |", summary)

    def test_a_page_that_never_came_is_red(self):
        code, summary, output = self.verdict(checks(claude_browser="none"))
        self.assertEqual((code, output), (1, "failed=claude-browser-none\n"))
        self.assertIn("no page came", summary)

    def test_no_result_or_one_not_as_written_is_red_with_no_verdict(self):
        broken = checks()
        for result in (None, "not json", {}, checks()[:2], checks() + checks()[:1],
                       [dict(broken[0], extra=1)] + broken[1:], [dict(broken[0], verdict="maybe")] + broken[1:],
                       [dict(broken[0], page=None)] + broken[1:], [dict(broken[0], engine="x")] + broken[1:]):
            code, summary, output = self.verdict(result)
            self.assertEqual((code, output), (1, "failed=run-none\n"), result)
            self.assertIn("No result", summary)

    def test_a_page_is_shown_only_as_plain_ascii(self):
        odd = checks()
        odd[0]["page"] = "https://claude.com/`|evil"
        code, summary, _ = self.verdict(odd)
        self.assertEqual(code, 0)
        self.assertIn("| printed | passes | (not shown) |", summary)
        self.assertNotIn("evil", summary)

    def test_a_version_not_x_y_z_is_red(self):
        for version in ("2.1", "2.1.347 extra", "$(id)", ""):
            code, _, _ = self.verdict(checks(), claude=version)
            self.assertEqual(code, 1, version)


class FenceTests(unittest.TestCase):
    def test_the_check_job_is_read_only_with_no_token_kept(self):
        job = workflow_jobs()["sign-in-pins"]
        self.assertIn("    permissions:\n      contents: read\n    outputs:", job)
        self.assertNotIn("write", job)
        self.assertNotIn("secrets.", job)
        self.assertNotIn("github.token", job)
        self.assertIn("          persist-credentials: false\n", job)
        self.assertRegex(job, r"(?m)^    timeout-minutes: \d+$")
        self.assertIn("run: bash cli/e2e/signInPins/run.sh docker", job)

    def test_the_packages_run_no_install_script_and_their_logins_no_network(self):
        containerfile = CONTAINERFILE.read_text()
        installs = re.findall(r"npm install[^\n]*", containerfile)
        self.assertTrue(installs)
        for line in installs:
            self.assertIn("--ignore-scripts", line)
        self.assertNotIn("@anthropic-ai/claude-code@", containerfile)   # its main package's postinstall: never installed
        run_sh = RUN_SH.read_text()
        runs = [line for line in run_sh.splitlines() if re.match(r'^"\$engine" run ', line)]
        self.assertEqual(len(runs), 1)
        self.assertIn("--network none", runs[0])
        self.assertIn(":/repo:ro", runs[0])
        self.assertNotRegex(runs[0], r" -e | --env|--env-file|-v [^ ]*:/[a-z]+ ")   # nothing of the runner's goes in
        self.assertIn("timeout 300", containerfile)

    def test_run_sh_takes_only_a_whole_plain_version(self):
        for version in ("1.2.3\nINJECTED", "1.2", "1.2.3; id", "", "-1.2.3"):
            run = subprocess.run(["sh", str(RUN_SH), "docker", str(ROOT), tempfile.gettempdir(), version, "0.1.2"],
                                 capture_output=True, text=True)
            self.assertEqual(run.returncode, 2, version)

    def test_the_npm_versions_are_checked_whole_before_any_use(self):
        script = run_script(workflow_jobs()["sign-in-pins"], "The latest Claude Code and Codex on npm")
        for answer, ok in (("2.1.347", True), ("2.1.347\nfailed=", False), ("2.1", False), ("$(id)", False)):
            folder = tempfile.TemporaryDirectory()
            self.addCleanup(folder.cleanup)
            npm = Path(folder.name) / "npm"
            npm.write_text("#!/bin/sh\nprintf '%s' " + json.dumps(answer).replace("\\n", "\n") + "\n")
            npm.chmod(0o755)
            output = Path(folder.name) / "output"
            run = subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script], capture_output=True,
                                 text=True, env={"PATH": f"{folder.name}:/usr/bin:/bin", "GITHUB_OUTPUT": str(output)})
            self.assertEqual(run.returncode == 0, ok, answer)
            if not ok:
                self.assertFalse(output.exists() and output.read_text(), answer)

    def test_only_the_report_job_writes_and_only_after_a_failed_scheduled_check(self):
        all_jobs = workflow_jobs()
        writers = [name for name, job in all_jobs.items() if re.search(r"(?m)^      [a-z-]+: write$", job)]
        self.assertEqual(writers, ["sign-in-pins-report"])
        report = all_jobs["sign-in-pins-report"]
        self.assertIn("    permissions:\n      issues: write\n    steps:", report)
        self.assertIn("    needs: sign-in-pins\n", report)
        self.assertIn("    if: ${{ failure() && github.event_name == 'schedule' }}\n", report)
        self.assertNotIn("actions/checkout", report)
        self.assertNotIn("uses:", report)


class ReportTests(unittest.TestCase):
    """The report job's script, run with a gh that writes down what it is asked."""

    def report(self, failed, claude="2.1.347", codex="0.177.4", open_issue=""):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        log = Path(folder.name) / "gh.log"
        gh = Path(folder.name) / "gh"
        gh.write_text(textwrap.dedent(f"""\
            #!/bin/sh
            printf '%s\\0' "$@" >> {log}
            printf '\\036' >> {log}
            if [ "$1 $2" = "issue list" ]; then printf '%s' '{open_issue}'; fi
            """))
        gh.chmod(gh.stat().st_mode | stat.S_IEXEC)
        script = run_script(workflow_jobs()["sign-in-pins-report"], REPORT)
        env = {"PATH": f"{folder.name}:/usr/bin:/bin", "FAILED": failed, "CLAUDE": claude, "CODEX": codex,
               "RUN": "https://github.com/o/r/actions/runs/1", "GITHUB_REPOSITORY": "o/r", "GH_TOKEN": "t"}
        subprocess.run(["bash", "--noprofile", "--norc", "-eo", "pipefail", "-c", script], env=env, check=True,
                       cwd=folder.name)
        return [record.split("\0")[:-1] for record in log.read_text().split("\x1e")[:-1]]

    def test_it_opens_one_issue_in_fixed_words(self):
        calls = self.report("claude-printed-client,codex-printed-redirect")
        self.assertEqual(calls[0][:2], ["issue", "list"])
        create = calls[1]
        self.assertEqual(create[:2], ["issue", "create"])
        body = create[create.index("--body") + 1]
        self.assertEqual(create[create.index("--title") + 1], "Engine sign-in pins changed")
        self.assertIn("Claude Code 2.1.347, Codex 0.177.4", body)
        self.assertIn("Failed: claude-printed-client codex-printed-redirect", body)
        self.assertIn("https://github.com/o/r/actions/runs/1", body)

    def test_an_unconfirmed_page_reaches_the_issue_by_its_word(self):
        calls = self.report("claude-printed-unconfirmed")
        body = calls[1][calls[1].index("--body") + 1]
        self.assertIn("Failed: claude-printed-unconfirmed", body)

    def test_it_comments_on_the_open_one_instead_of_opening_another(self):
        calls = self.report("codex-printed-none", open_issue="42")
        self.assertEqual(calls[1][:3], ["issue", "comment", "42"])
        self.assertEqual(len(calls), 2)

    def test_words_or_versions_not_its_own_never_reach_the_issue(self):
        for failed in ("claude-printed-client,$(touch pwned)", "claude-printed-client\nINJECTED", "x-y-z",
                       "claude-printed-evil", ""):
            calls = self.report(failed, claude="1.2.3\nINJECTED", codex="$(id)")
            body = calls[1][calls[1].index("--body") + 1]
            self.assertIn("Failed: run-none", body, failed)
            self.assertIn("Claude Code unknown, Codex unknown", body)
            self.assertNotIn("INJECTED", body)
            self.assertNotIn("pwned", body)
            self.assertNotIn("$(", body)


if __name__ == "__main__":
    unittest.main()
