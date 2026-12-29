"""The CLI's Linux e2e jobs set up through one action, and the dial hosts are one workflow nightly and PR CI both call."""
import importlib.util
from pathlib import Path
import re
import unittest

from workflow_text import plain

ROOT = Path(__file__).resolve().parents[2]
ACTION = ROOT / ".github/actions/cli-e2e-setup/action.yml"
CLI_E2E = ROOT / ".github/workflows/cli-e2e.yml"
DIAL_HOSTS = ROOT / ".github/workflows/cli-e2e-dial-hosts.yml"
CI = ROOT / ".github/workflows/ci.yml"
SETUP = "uses: ./.github/actions/cli-e2e-setup"


def read(path):
    return path.read_text() if path.exists() else ""


def jobs(text):
    return dict(re.findall(r"(?m)^  ([\w-]+):\n((?:(?:    .*)?\n)+)", plain(text)))


def steps(text):
    return re.split(r"(?m)^ *- (?=\S)", text.split("steps:\n", 1)[-1])[1:]


class CliE2eWorkflowTests(unittest.TestCase):
    def test_every_linux_e2e_job_sets_up_through_the_one_action(self):
        nightly = jobs(read(CLI_E2E))
        for job in (nightly.get("e2e", ""), nightly.get("agent-browser-podman", ""), jobs(read(DIAL_HOSTS)).get("dial-hosts", "")):
            self.assertIn(SETUP, job)
        for path in (CLI_E2E, DIAL_HOSTS, CI):
            with self.subTest(path=path.name):
                self.assertNotIn("compaudit", read(path))
                self.assertNotIn("fs.inotify", read(path))
        action = read(ACTION)
        # One copy of each fix: the compaudit repair and the inotify limits.
        self.assertEqual(len(re.findall(r"(?m)^.*insecure=\$\(zsh -fc 'autoload -U compaudit && compaudit'.*$", action)), 1)
        self.assertEqual(len(re.findall(r"(?m)^.*sysctl -w fs\.inotify.*$", action)), 1)

    def test_the_shards_set_up_their_shells_and_the_real_backend(self):
        e2e = jobs(read(CLI_E2E)).get("e2e", "")
        self.assertRegex(e2e, r"packages: tcsh dash\n")
        self.assertIn("real-backend: 'true'", e2e)
        action = read(ACTION)
        for text in ("using: composite", "redis-server", "mongodb-memory-server@10 redis-memory-server@0.12",
                     "HARNESS_E2E_SERVICES_DIR", "if: inputs.real-backend == 'true'"):
            self.assertIn(text, action)
        runs = [step for step in steps(action) if re.search(r"(?m)^ *run: ", step)]
        self.assertTrue(runs)
        for step in runs:
            self.assertRegex(step, r"(?m)^ *shell: bash$")

    def test_the_real_backends_mongod_comes_from_a_cache_main_fills(self):
        backend = [step for step in steps(read(ACTION)) if "if: inputs.real-backend == 'true'" in step]
        found = [step for step in backend if re.search(r"(?m)^ *id: ", step)
                 and "mongodb-memory-server/package.json').version" in step and '>> "$GITHUB_OUTPUT"' in step
                 and 'echo "MONGOMS_DOWNLOAD_DIR=${{ runner.temp }}/mongodb-binaries" >> "$GITHUB_ENV"' in step]
        self.assertEqual(len(found), 1)
        # CI's npm does not run the package's postinstall: this only guards against one that would download mongod
        # before the cache is looked at.
        self.assertIn("MONGOMS_DISABLE_POSTINSTALL=1 ", found[0])
        output = re.search(r'echo "([\w-]+)=\$\(node -p "require\(\'mongodb-memory-server/package\.json\'\)\.version"\)" >> "\$GITHUB_OUTPUT"', found[0])
        self.assertTrue(output)
        version = "${{ steps.%s.outputs.%s }}" % (re.search(r"(?m)^ *id: ([\w-]+)$", found[0])[1], output[1])

        def cache(action):
            step = next((step for step in backend if f"uses: actions/cache/{action}@v4" in step), "")
            self.assertIn("path: ${{ runner.temp }}/mongodb-binaries\n", step)
            key = re.search(r"(?m)^ *key: (.*)$", step)
            self.assertTrue(key)
            for part in (version, "${{ runner.os }}", "${{ runner.arch }}"):
                self.assertIn(part, key[1])
            return step, key[1]

        restore, key = cache("restore")
        cache_id = re.search(r"(?m)^ *id: ([\w-]+)$", restore)
        self.assertTrue(cache_id)
        miss = f"steps.{cache_id[1]}.outputs.cache-hit != 'true'"
        download = [step for step in backend if miss in step and "MongoBinary.getPath()" in step
                    and "require('mongodb-memory-server')" in step]
        self.assertEqual(len(download), 1)
        # mongodb-memory-server retries only 416, 429, 500 and 503: a 504 must not fail every shard at setup, where
        # only the real-backend specs need mongod. A bounded retry, each attempt logged, then a warning and on.
        download_id = re.search(r"(?m)^ *id: ([\w-]+)$", download[0])
        self.assertTrue(download_id)
        self.assertRegex(download[0], r"(?m)^ *continue-on-error: true$")
        self.assertRegex(download[0], r"ATTEMPTS=3\b")
        self.assertRegex(download[0], r"\btimeout \d+ node -e ")
        self.assertIn("sleep ", download[0])
        self.assertIn("::warning", download[0])
        save, saved_key = cache("save")
        self.assertEqual(saved_key, key)
        self.assertIn(f"steps.{download_id[1]}.outcome == 'success'", save)
        self.assertIn("github.ref == 'refs/heads/main'", save)

    def test_every_npm_install_is_cached_bounded_and_retried(self):
        # The backend's install hung 29 minutes on one shard (run 47017827062), uncached and unbounded.
        action = read(ACTION)
        self.assertIn("cache-dependency-path: |\n          cli/package-lock.json\n          backend/package-lock.json\n",
                      action)
        self.assertNotRegex(action, r"(?m)^[^#]*\bnpm (ci|install)\b")
        self.assertRegex(action, r"(?m)^ *run: bash scripts/npm-bounded\.sh cli \d+ ci --no-audit --no-fund$")
        self.assertRegex(action, r"(?m)^ *bash \.\./scripts/npm-bounded\.sh \.\./backend \d+ ci --no-audit --no-fund$")
        self.assertRegex(action, r'(?m)^ *MONGOMS_DISABLE_POSTINSTALL=1 REDISMS_DISABLE_POSTINSTALL=1 bash '
                         r'"\$GITHUB_WORKSPACE/scripts/npm-bounded\.sh" \. \d+ install --no-audit --no-fund '
                         r'mongodb-memory-server@10 redis-memory-server@0\.12$')

    def test_the_summary_warns_when_most_files_have_no_timing_hint(self):
        summary = jobs(read(CLI_E2E)).get("e2e-summary", "")
        self.assertIn("          sparse-checkout: |\n            scripts/verify-cli-test-shards.py\n"
                      "            cli/ci-e2e-durations.json\n", summary)
        self.assertIn('--hints "$GITHUB_WORKSPACE/cli/ci-e2e-durations.json"', summary)

    def test_the_nightly_runs_as_many_shards_as_a_full_pull_request_run(self):
        # 261 files, about 300 minutes measured (runs 51488366265, 51482700388, 51505801001): sixteen shards keep the
        # slowest near 22 minutes of tests (#6106). A pull request's full run (ci-plan.py) runs the nightly's shards.
        spec = importlib.util.spec_from_file_location("ci_plan", ROOT / "scripts/ci-plan.py")
        planner = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(planner)
        shards = planner.LINUX_E2E_FULL_SHARDS
        self.assertEqual(shards, 16)
        nightly = jobs(read(CLI_E2E))
        self.assertIn(f"        shard: {list(range(1, shards + 1))}\n", nightly.get("e2e", ""))
        self.assertIn(f"--shard=${{{{ matrix.shard }}}}/{shards}\n", nightly.get("e2e", ""))
        self.assertIn(f"--shards {shards} ", nightly.get("e2e-summary", ""))

    def test_the_dial_hosts_job_is_one_reusable_workflow(self):
        job = jobs(read(CLI_E2E)).get("dial-hosts", "")
        self.assertIn("uses: ./.github/workflows/cli-e2e-dial-hosts.yml", job)
        self.assertIn("if: ${{ !inputs.agent_browser_podman }}", job)
        self.assertNotIn("steps:", job)
        hosts = read(DIAL_HOSTS)
        self.assertRegex(hosts, r"(?m)^on:\n  workflow_call:\n(?! )")
        for text in ("contents: read", "runs-on: ubuntu-24.04", "timeout-minutes: 30",
                     "ref: ${{ github.event.pull_request.head.sha || github.sha }}", "E2E_DIAL_HOSTS: '1'",
                     "HERDR_VERSION: 0.9.5", "ZELLIJ_VERSION: 0.44.3", "WEZTERM_VERSION: 20240203-110809-5046fc22",
                     "name: Require every case to pass without skipping",
                     "HERDR_SHA256: 14d9e8bc8b4a9e0118d77c32266f76d461f09b40342eb23752960bd89f59929d",
                     "ZELLIJ_SHA256: 0f7c346788627f506c0a28296517768633cff24fc822a739f8264b640ecad751",
                     "WEZTERM_SHA256: 86358dab5794a4fb63f7c91dd68d4fdc3da58faad648a58fc77d2bd51c7b0686"):
            self.assertIn(text, hosts)


if __name__ == "__main__":
    unittest.main()
