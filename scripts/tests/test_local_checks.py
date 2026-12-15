import contextlib
import html
import importlib.util
import io
from fnmatch import fnmatchcase
import http.server
import json
import os
from pathlib import Path
import random
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import unittest
from unittest import mock

SCRIPTS = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("local_receipt_planner", SCRIPTS / "ci-plan.py")
planner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(planner)
checks = planner.local_checks
CLI_SRC = SCRIPTS.parent / "cli/src"
CORE_LISTS = ("architecture.coreFiles.txt", "architecture.coreSpecs.txt")
ENGINES = ">=22.15.0 <27"  # the --run tests' engines.node, in place of cli/package.json's (FakeNode)


def listed(name):
    """The entries of a list in cli/src, read here so the mapping is checked against what the tests see in the file."""
    return [line for line in (CLI_SRC / name).read_text(encoding="utf-8").splitlines() if line and not line.startswith("#")]


def with_core(path, names):
    """A path's checks plus cli-core when the core's lists name it: lists change, and these cases are about the others."""
    core = path.startswith("cli/src/") and any(path[len("cli/src/"):] in listed(name) for name in CORE_LISTS)
    return sorted(set(names) | ({"cli-core"} if core else set()))


def receipt(check="cli-core", **changes):
    return dict(dict(check=check, command="npm run test:core", cwd="cli", head="a" * 40,
                     passed=12, status="passed", platform="macos"), **changes)


def plan(paths=("cli/src/core/agents/create.ts",), **changes):
    return dict(dict(schema=1, kind="ci-plan", event="pull_request", draft=False, head="a" * 40,
                     tree="b" * 40, base="c" * 40, paths=list(paths), suites=["cli"], reused={},
                     required_jobs=["cli-tests", "cli-typecheck", "process-checks"], local_checks=["cli-core"]), **changes)


# GitHub's pulls API with Accept: application/vnd.github.full+json answers body_html beside body. It gave #5222's
# receipt as below: each prose paragraph with dir="auto", the fence's text in this code block (#5226).
SNIPPET = ('<div class="snippet-clipboard-content notranslate position-relative overflow-auto" '
           'data-snippet-clipboard-copy-content="{copy}"><pre lang="harness-local-checks" class="notranslate">'
           '<code class="notranslate">{text}</code></pre></div>')


def page(body):
    """body_html, in SNIPPET's form, for a body of prose lines and harness-local-checks fences at column 0: GitHub ends
    lines at "\\r\\n", "\\r" and "\\n" and gives each fenced line, "\\n"-ended, in the code block."""
    parts, block = [], None
    for line in re.sub(r"\r\n?", "\n", body).split("\n"):
        if block is None and line.rstrip(" \t") == "```harness-local-checks":
            block = []
        elif block is not None and line.rstrip(" \t") == "```":
            text = "".join(fenced + "\n" for fenced in block)
            parts.append(SNIPPET.format(copy=html.escape(text[:-1]), text=html.escape(text, quote=False)))
            block = None
        elif block is not None:
            block.append(line)
        elif line:
            parts.append(f'<p dir="auto">{html.escape(line, quote=False)}</p>')
    return "\n".join(parts)


# Bodies and the HTML GitHub renders for each, captured once with gh api /markdown (gfm) for #5226: the page a person
# reads. GitHub renders every fenced receipt in this element.
PRE = '<pre lang="harness-local-checks" class="notranslate"><code class="notranslate">'
SHOWN = json.dumps([receipt()])
FENCED = "```harness-local-checks\n" + SHOWN + "\n```\n"
FAILED = json.dumps([receipt(status="failed", passed=0)])
OTHER_HEAD = json.dumps([receipt(head="e" * 40)])
# A receipt the page does not show.
UNSHOWN = [
    ("Prose\n\n<!--\n" + FENCED + "-->\n", "<p>Prose</p>\n"),
    ("Prose\n\n<?x\n" + FENCED + "?>\n", "<p>Prose</p>\n"),
    ("Prose\n\n<!X\n" + FENCED + ">\n", "<p>Prose</p>\n"),
    ("Prose\n\n<![CDATA[\n" + FENCED + "]]>\n", "<p>Prose</p>\n"),
    ("- <!--\n" + FENCED + "-->\n", "<ul>\n<li>\n</li></ul>"),
    ("> <!--\n" + FENCED + "-->\n", "<blockquote>\n</blockquote>"),
    ("Prose\n\n<div title='\n" + FENCED + "'>x</div>\n",
     '<p>Prose</p>\n<div title="\n' + FENCED.replace('"', "&quot;") + '">x</div>'),
]
# A receipt the page shows differently, or beside another.
CAMO = ("https://camo.githubusercontent.com/f8f6be93d84a7a6dcef2eb3b374fe013f2d4002214ef4014441c3424cb09f32a/"
        "68747470733a2f2f6578616d706c652e636f6d2f782e706e67")
DIFFERENT = [
    ("Prose\n\n ```harness-local-checks\n" + FAILED + "\n ```\n\n<!--\n" + FENCED + "-->\n",
     "<p>Prose</p>\n" + PRE + FAILED + "\n</code></pre>\n"),
    ("Prose\n~~~harness-local-checks\n[]\n~~~\n<!--\n" + FENCED + "-->\n", "<p>Prose</p>\n" + PRE + "[]\n</code></pre>\n"),
    ("Prose\n~~~harness-local-checks\n" + OTHER_HEAD + "\n~~~\n<!--\n" + FENCED + "-->\n",
     "<p>Prose</p>\n" + PRE + OTHER_HEAD + "\n</code></pre>\n"),
    ("Prose\n" + FENCED + "\n~~~harness-local-checks\n" + FAILED + "\n~~~\n",
     "<p>Prose</p>\n" + PRE + SHOWN + "\n</code></pre>\n" + PRE + FAILED + "\n</code></pre>"),
    ('Prose\n\n<pre lang="harness-local-checks"><code>' + SHOWN.replace('"', "&quot;")
     + '\n<img src="https://example.com/x.png"></code></pre>\n\n<!--\n' + FENCED + "-->\n",
     "<p>Prose</p>\n" + PRE + SHOWN + f'\n<a target="_blank" rel="noopener noreferrer nofollow" href="{CAMO}">'
     f'<img src="{CAMO}" data-canonical-src="https://example.com/x.png" style="max-width: 100%;"></a></code></pre>\n'),
]
NOT_SHOWN_REASON = "The receipt does not match the one the PR page shows"
SHOWN_AS = NOT_SHOWN_REASON + "."
TOP_LEVEL = NOT_SHOWN_REASON + ": put the receipt at the top level of the PR body."
DETAILS = NOT_SHOWN_REASON + ": put the receipt at the top level, not inside <details>."


def fenced(text):
    """A body of prose and one receipt fence holding text, and the HTML GitHub renders for it."""
    return "Prose\n```harness-local-checks\n" + text + "\n```\n", "<p>Prose</p>\n" + PRE + text + "\n</code></pre>"


# The page must show the receipt CI reads, plainly and once, as --run prints it. Each case's body, the HTML GitHub
# renders for it, and how its refusal ends: validate_receipts' copy alone (None), or that copy and this reason.
FIELDS = '[{"check": "cli-core", "command": "npm run test:core", "cwd": "cli", "head": "' + "a" * 40 + '",'
PAGE_CASES = {
    1: (*fenced(FIELDS + ' "status": "failed", "passed": 0, "platform": "macos",' + " " * 3000
                + '"status": "passed", "passed": 12}]'), None),
    2: (*fenced(SHOWN.replace('"command"', '"note": "‮", "command"')), None),
    3: (*fenced(SHOWN[:-2] + ', "he​ad": "' + "d" * 40 + '"}]'), None),
    4: (*fenced(FIELDS + ' "status ": "failed", "passed ": 0, "platform": "macos",' + " " * 3000
                + '"status": "passed", "passed": 12}]'), None),
    5: (*fenced(FIELDS + ' "Status": "failed", "status": "passed", "passed": 12, "platform": "macos"}]'), None),
    6: (*fenced(FIELDS + ' "result": {"status": "failed", "passed": 0}, "status": "passed", "passed": 12, '
                '"platform": "macos"}]'), None),
    7: (*fenced(json.dumps([dict(receipt(), result="failed")])), None),
    8: ("Prose\n```Harness-local-checks\n" + OTHER_HEAD + "\n```\n\n" + FENCED,
        "<p>Prose</p>\n" + PRE.replace('"harness', '"Harness') + OTHER_HEAD + "\n</code></pre>\n" + PRE + SHOWN
        + "\n</code></pre>", SHOWN_AS),
    9: ("Prose\n```json\n" + FAILED + "\n```\n\n" + FENCED,
        '<p>Prose</p>\n<div class="highlight highlight-source-json"><pre class="notranslate">[{<span class="pl-ent">'
        '"check"</span>: <span class="pl-s"><span class="pl-pds">"</span>cli-core<span class="pl-pds">"</span></span>, '
        '<span class="pl-ent">"command"</span>: <span class="pl-s"><span class="pl-pds">"</span>npm run test:core'
        '<span class="pl-pds">"</span></span>, <span class="pl-ent">"cwd"</span>: <span class="pl-s">'
        '<span class="pl-pds">"</span>cli<span class="pl-pds">"</span></span>, <span class="pl-ent">"head"</span>: '
        '<span class="pl-s"><span class="pl-pds">"</span>' + "a" * 40 + '<span class="pl-pds">"</span></span>, '
        '<span class="pl-ent">"passed"</span>: <span class="pl-c1">0</span>, <span class="pl-ent">"status"</span>: '
        '<span class="pl-s"><span class="pl-pds">"</span>failed<span class="pl-pds">"</span></span>, '
        '<span class="pl-ent">"platform"</span>: <span class="pl-s"><span class="pl-pds">"</span>macos'
        '<span class="pl-pds">"</span></span>}]</pre></div>\n' + PRE + SHOWN + "\n</code></pre>", SHOWN_AS),
    10: ("Prose\n```\n" + FAILED + "\n```\n\n" + FENCED,
         '<p>Prose</p>\n<pre class="notranslate"><code class="notranslate">' + FAILED + "\n</code></pre>\n" + PRE + SHOWN
         + "\n</code></pre>", SHOWN_AS),
    11: ("Prose\n```harness-local-checks{.x}\n" + OTHER_HEAD + "\n```\n\n" + FENCED,
         "<p>Prose</p>\n" + PRE.replace('checks"', 'checks{.x}"') + OTHER_HEAD + "\n</code></pre>\n" + PRE + SHOWN
         + "\n</code></pre>", SHOWN_AS),
    12: ("Prose\n```harness-local-checks\xa0\n" + FAILED + "\n```\n\n" + FENCED,
         "<p>Prose</p>\n" + PRE.replace('checks"', 'checks\xa0"') + FAILED + "\n</code></pre>\n" + PRE + SHOWN
         + "\n</code></pre>", SHOWN_AS),
    13: ("Prose\n\n<del>\n\n" + FENCED + "\n</del>\n", "<p>Prose</p>\n<del>\n" + PRE + SHOWN + "\n</code></pre>\n</del>",
         TOP_LEVEL),
    14: ("Prose\n\n<details>\n\n" + FENCED + "\n</details>\n",
         "<p>Prose</p>\n<details><summary>Details</summary>\n" + PRE + SHOWN + "\n</code></pre>\n</details>", DETAILS),
    15: ("Prose\n\n<sub>\n\n<sub>\n\n" + FENCED + "\n</sub>\n\n</sub>\n",
         "<p>Prose</p>\n<sub>\n<sub>\n" + PRE + SHOWN + "\n</code></pre>\n</sub>\n</sub>", TOP_LEVEL),
    16: (*fenced(SHOWN.replace("a" * 40, "\\u0061" * 40)), None),
    17: (*fenced(SHOWN.replace('"status": "passed"', '"status": "p\\u0061ssed"')), None),
    18: (*fenced(" " * 4000 + SHOWN), None),
    19: (*fenced("\n" * 300 + SHOWN), None),
    20: (*fenced(FIELDS + " " * 3000 + '"status": "passed", "passed": 12, "platform": "macos"}]'), None),
    21: ("Prose\n\n  ```harness-local-checks\n  " + SHOWN + "\n  ```\n", "<p>Prose</p>\n" + PRE + SHOWN + "\n</code></pre>",
         SHOWN_AS),
    22: (*fenced(FIELDS + ' "status": "failed", "passed": 0, "platform": "macos", "status": "passed", "passed": 12}]'),
         None),
}
# What --run prints, pasted, with "\n", "\r\n" or "\r" line ends: GitHub renders all three alike.
RUN = "What changed\n\n```harness-local-checks\n" + json.dumps([receipt()], indent=2) + "\n```\n"
RUN_PAGE = "<p>What changed</p>\n" + PRE + json.dumps([receipt()], indent=2) + "\n</code></pre>"
RUNS = [(RUN, RUN_PAGE), (RUN.replace("\n", "\r\n"), RUN_PAGE), (RUN.replace("\n", "\r"), RUN_PAGE)]
# Two receipts merged by hand, each spaced its own way.
HARNESSD = receipt("cli-harnessd", command="npm run test:harnessd", passed=7, platform="linux")
MERGED = "[\n" + SHOWN[1:-1] + ",\n\t" + json.dumps(HARNESSD, indent="\t").replace("\n", "\n\t") + "\n]"
MERGED_RUNS = ("What changed\n\n```harness-local-checks\n" + MERGED + "\n```\n",
               "<p>What changed</p>\n" + PRE + MERGED + "\n</code></pre>")
# What --run prints for the checks whose commands hold quotes, and the page GitHub renders for it.
QUOTED = [receipt("cli-pty", command=checks.CHECKS["cli-pty"]["command"]),
          receipt("desktop-macos", command=checks.run_command("desktop-macos"), cwd=".")]
QUOTED_RUN = "What changed\n\n```harness-local-checks\n" + json.dumps(QUOTED, indent=2) + "\n```\n"
QUOTED_PAGE = "<p>What changed</p>\n" + PRE + json.dumps(QUOTED, indent=2).replace("&", "&amp;") + "\n</code></pre>"


def needs(receipts=None):
    result = {name: dict(result="success") for name in ("plan", "process-checks", "cli-tests", "cli-typecheck")}
    if receipts is not None:
        result["process-checks"]["outputs"] = dict(local_receipts=json.dumps(receipts))
    return result


# What the fake checks print and do, in the throwaway repository's cli/: Vitest's summary without a suite.
FAKE = r"""
import pathlib, signal, subprocess, sys, time

def summary(n):
    print(f"\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m{n} passed\x1b[39m\x1b[22m\x1b[90m ({n})\x1b[39m", flush=True)

mode = sys.argv[1]
if mode == "pass":
    summary(sys.argv[2])
elif mode == "mark":
    pathlib.Path(sys.argv[2]).write_text("ran\n")
    summary(1)
elif mode == "fail":
    print("      Tests  1 failed | 2 passed (3)")
    sys.exit(1)
elif mode == "bound":
    import os
    pathlib.Path(sys.argv[2]).write_text(os.environ.get("HARNESS_TEST_WORKERS", "unset"))
    summary(1)
elif mode == "nocount":
    print("ok")
elif mode == "skipped":
    print("      Tests  2 skipped (2)")
elif mode == "long":
    summary(4)
    sys.stdout.buffer.write(b"\xff src/file.ts | 100 | 100 | 100 | 100 |\n" * 6000)
elif mode == "move":
    subprocess.run(["git", "commit", "-q", "--allow-empty", "-m", "moved"], check=True)
    summary(1)
elif mode == "litter":
    pathlib.Path("left-behind.txt").write_text("left\n")
    summary(1)
elif mode == "hang":
    # Passed, not inherited, so the child holds the pipe on Windows too.
    subprocess.Popen([sys.executable, "-c", "import time; time.sleep(600)"], stdout=sys.stdout)
    print("started", flush=True)
    time.sleep(600)
elif mode == "nest":
    # As test-desktop.py runs Flutter: a child in a session of its own, out of the group's reach, which this stops on
    # Ctrl+C (whatever Ctrl+C the test run itself was started with). It holds the pipe, so the output ends with it.
    signal.signal(signal.SIGINT, signal.default_int_handler)
    child = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], stdout=sys.stdout,
                             start_new_session=True)
    try:
        print("started", flush=True)
        time.sleep(600)
    finally:
        child.kill()
elif mode == "deaf":
    # A check that ignores Ctrl+C, and a child that inherits it: only the kill after the grace ends them.
    signal.signal(signal.SIGINT, signal.SIG_IGN)
    subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"], stdout=sys.stdout)
    print("started", flush=True)
    time.sleep(60)
"""


# cli-pty's tools, on PATH in the throwaway repository: cargo builds a host, or fails as a broken build does.
PTY_CARGO = r"""
import os, pathlib, sys
args = sys.argv[1:]
if os.environ["PTY_BUILD"] != "ok" or args[0] != "build" or "--locked" not in args:
    sys.exit(101)
host = pathlib.Path(args[args.index("--target-dir") + 1]) / "debug" / "harness-pty"
host.parent.mkdir(parents=True, exist_ok=True)
host.write_text("host\n")
host.chmod(0o755)
"""
# The contract runs both halves only on a host HARNESS_PTY_BIN names by an absolute path, as the real one spawns it.
PTY_NPM = r"""
import os, sys
host = os.environ.get("HARNESS_PTY_BIN", "")
assert sys.argv[1:] == ["run", "test:terminal-contract"]
if os.path.isabs(host) and os.path.isfile(host) and os.access(host, os.X_OK):
    print("      Tests  8 passed (8)")
else:
    print("      Tests  6 passed | 2 skipped (8)")
"""


def fake(mode, platform=None, area="a"):
    return dict(command=f'"{sys.executable}" fake.py {mode}', cwd="cli", platform=platform, paths=(f"area/{area}/*",))


class StopsOnStart(io.StringIO):
    """A stderr that calls stop() as a check says it started: Ctrl+C or a SIGTERM in the middle of a check."""
    def __init__(self, stop):
        super().__init__()
        self.stop = stop

    def write(self, text):
        if "started" in text:
            self.stop()
        return super().write(text)


class LocalGateTests(unittest.TestCase):
    def test_shell_environment_and_quoting_changes_require_native_startup_evidence(self):
        for name in ("loginShellEnv", "userShell", "shellQuote"):
            with self.subTest(name=name):
                path = f"cli/src/lib/{name}.ts"
                self.assertEqual(planner.local_checks.required_checks([path]), with_core(path, ["cli-shell"]))

    def test_the_core_check_takes_only_a_macos_receipt(self):
        self.assertEqual(checks.CHECKS["cli-core"]["platform"], "macos")
        with self.assertRaisesRegex(ValueError, "cli-core"):
            planner.verify(plan(), needs([receipt(platform="linux")]), "a" * 40)

    def test_a_mapped_pr_cannot_pass_ci_required_without_local_evidence(self):
        with self.assertRaisesRegex(ValueError, "cli-core"):
            planner.verify(plan(), needs(), "a" * 40)

    def test_a_passing_receipt_is_retained_in_the_ci_required_artifact(self):
        result = planner.verify(plan(), needs([receipt()]), "a" * 40)
        self.assertEqual(result.get("local_receipts"), [receipt()])

    def test_bad_evidence_never_satisfies_the_gate(self):
        for change in [dict(head="d" * 40), dict(head="a" * 7), dict(passed=0), dict(passed=-1),
                       dict(passed=True), dict(passed="12"), dict(status="failed"), dict(status="skipped"),
                       dict(command="npm run test:core -- --testNamePattern one"), dict(cwd="backend"),
                       dict(platform="unknown")]:
            with self.subTest(change=change), self.assertRaisesRegex(ValueError, "cli-core"):
                planner.verify(plan(), needs([receipt(**change)]), "a" * 40)

    def test_a_missing_requirement_cannot_be_removed_from_the_plan(self):
        with self.assertRaisesRegex(ValueError, "local check"):
            planner.verify(plan(local_checks=[]), needs([]), "a" * 40)

    def test_the_required_macos_check_cannot_use_a_linux_receipt(self):
        p = plan(["desktop/test/macos_microphone_permission_test.dart"], local_checks=["desktop-macos"])
        r = receipt("desktop-macos", command="make desktop-test", cwd=".", platform="linux")
        with self.assertRaisesRegex(ValueError, "desktop-macos"):
            planner.verify(p, needs([r]), "a" * 40)

    def test_the_desktop_suite_may_set_its_budget_and_workers_but_never_narrow_its_tests(self):
        p = plan(["desktop/test/macos_microphone_permission_test.dart"], local_checks=["desktop-macos"])

        def desktop(command):
            return receipt("desktop-macos", command=command, cwd=".", platform="macos")

        for command in ['make desktop-test', 'make desktop-test ARGS="--timeout 3600"',
                        'make desktop-test ARGS="--workers 4"',
                        'make desktop-test ARGS="--workers 4 --timeout 3600"']:
            with self.subTest(command=command):
                self.assertEqual(planner.verify(p, needs([desktop(command)]), "a" * 40)["local_receipts"],
                                 [desktop(command)])
        for command in ['make desktop-test ARGS="test/one_test.dart"',
                        'make desktop-test ARGS="--timeout 3600 test/one_test.dart"',
                        'make desktop-test ARGS="--timeout 3600 --timeout 60"',
                        'make desktop-test ARGS="--workers 0"', 'make desktop-test ARGS="--timeout -1"',
                        'make desktop-test ARGS="--timeout 1e9"', 'make desktop-test ARGS="--timeout  3600"',
                        'make desktop-test ARGS=""', 'make desktop-test ARGS="--plain-name x"',
                        'make desktop-test ARGS="--workers 4"; touch x', "make desktop-test ARGS='--workers 4'",
                        'make desktop-test ARGS="--workers 999"', 'make desktop-test ARGS="--timeout 1"',
                        'make desktop-test ARGS="--workers=4"', 'make desktop-test -- --maxWorkers=2']:
            with self.subTest(command=command), self.assertRaisesRegex(ValueError, "desktop-macos"):
                planner.verify(p, needs([desktop(command)]), "a" * 40)
        with self.assertRaisesRegex(ValueError, "cli-core"):
            planner.verify(plan(), needs([receipt(command='npm run test:core ARGS="--workers 4"')]), "a" * 40)

    def test_multiple_checks_need_all_receipts(self):
        p = plan(["cli/src/core/api.ts", "cli/src/harnessd/main.ts"], local_checks=["cli-core", "cli-harnessd"])
        with self.assertRaisesRegex(ValueError, "cli-harnessd"):
            planner.verify(p, needs([receipt()]), "a" * 40)

    def test_a_refused_body_says_how_to_make_the_receipts(self):
        with self.assertRaisesRegex(ValueError, r"receipts: cli-core \(missing\)\. Run python3 scripts/local-checks\.py --run "):
            planner.verify(plan(), needs(), "a" * 40)

    def test_unmapped_manual_and_merge_group_runs_keep_their_contract(self):
        for p in [plan(["README.md"], local_checks=[]), plan(event="merge_group", local_checks=[]),
                  plan(event="workflow_dispatch", local_checks=[])]:
            with self.subTest(event=p["event"]):
                self.assertEqual(planner.verify(p, needs(), "a" * 40)["status"], "passed")


class LivePulls(http.server.ThreadingHTTPServer):
    """GitHub's pulls endpoint on 127.0.0.1: it answers every GET with status and payload, after delay seconds and with
    location as its Location header when set, and keeps each request's path and headers."""
    def __init__(self):
        super().__init__(("127.0.0.1", 0), LivePullsHandler)
        self.status, self.payload, self.requests, self.location, self.delay = 200, b"{}", [], None, 0


class LivePullsHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        self.server.requests.append(dict(path=self.path, authorization=self.headers.get("Authorization"),
                                         accept=self.headers.get("Accept"),
                                         version=self.headers.get("X-GitHub-Api-Version")))
        time.sleep(self.server.delay)
        try:
            self.send_response(self.server.status)
            if self.server.location:
                self.send_header("Location", self.server.location)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(self.server.payload)))
            self.end_headers()
            self.wfile.write(self.server.payload)
        except OSError:
            pass  # the reader hung up: at its size limit, or at its timeout before the answer

    def log_message(self, *args):
        pass


TOKEN = "live-pr-token-do-not-echo"
EVENT_BODY = object()  # run_check's live body: the event's own


class LocalProcessTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.pulls = LivePulls()
        self.addCleanup(self.pulls.server_close)
        threading.Thread(target=self.pulls.serve_forever, daemon=True).start()
        self.addCleanup(self.pulls.shutdown)

    def run_check(self, body, p=None, event_head=None, live=EVENT_BODY, number=7, shown=None, **env_changes):
        """Runs the CI mode with body in the event and live (bytes: the raw answer) as the PR's body on the live
        server, with shown as its body_html (by default page(live), and null for no body); an env_changes value of None
        removes that variable."""
        p = p or plan()
        event = self.root / "event.json"
        output = self.root / "output"
        output.write_text("")
        event.write_text(json.dumps(dict(pull_request=dict(number=number, head=dict(sha=event_head or p["head"]),
                                                           body=body))))
        (self.root / "ci-plan.json").write_text(json.dumps(p))
        live = body if live is EVENT_BODY else live
        if shown is None and live and not isinstance(live, bytes):
            shown = page(live)
        self.pulls.payload = (live if isinstance(live, bytes)
                              else json.dumps(dict(number=7, body=live, body_html=shown)).encode())
        env = dict(os.environ, CI_PLAN_PATH=str(self.root / "ci-plan.json"), CI_SOURCE_SHA=p["head"],
                   GITHUB_EVENT_PATH=str(event), GITHUB_EVENT_NAME=p["event"], GITHUB_OUTPUT=str(output),
                   GITHUB_API_URL=f"http://127.0.0.1:{self.pulls.server_port}", GITHUB_REPOSITORY="owner/repo",
                   GITHUB_TOKEN=TOKEN, no_proxy="*", NO_PROXY="*")
        env.update(env_changes)
        env = {name: value for name, value in env.items() if value is not None}
        result = subprocess.run([sys.executable, "-I", str(SCRIPTS / "local-checks.py")], env=env,
                                cwd=self.root, text=True, capture_output=True, timeout=10)
        return result, output.read_text()

    def assertUnreadable(self, result, output):
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("local check live PR body unreadable: "), result.stderr)
        self.assertEqual(output, "")
        self.assertNotIn(TOKEN, result.stdout + result.stderr)

    # #5187: a receipt pasted after the event passes a rerun of process-checks, with no close and reopen.
    def test_a_receipt_added_after_the_event_is_read_from_the_live_body(self):
        result, output = self.run_check("Opened without a receipt", live=self.body([receipt()]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])
        # The live body is the only one: a receipt the event carried but the PR no longer holds is none.
        result, output = self.run_check(self.body([receipt()]), live="Receipt removed")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("cli-core", result.stderr)
        self.assertEqual(output, "")

    def test_the_token_goes_to_the_pull_s_own_path_and_is_never_printed(self):
        result, _ = self.run_check(self.body([receipt()]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(self.pulls.requests, [dict(path="/repos/owner/repo/pulls/7", authorization=f"Bearer {TOKEN}",
                                                    accept="application/vnd.github.full+json", version="2022-11-28")])
        self.assertNotIn(TOKEN, result.stdout + result.stderr)

    def test_a_live_receipt_must_name_the_planned_head(self):
        result, output = self.run_check(self.body([receipt()]), live=self.body([receipt(head="d" * 40)]))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("cli-core", result.stderr)
        self.assertEqual(output, "")

    # #5194: GitHub keeps a body edited on the web with CRLF line ends; #5221: it renders a lone CR as a line end too.
    def test_a_live_body_with_crlf_or_cr_line_ends_holds_its_receipt(self):
        crlf = self.body([receipt()]).replace("\n", "\r\n")
        result, output = self.run_check("Opened without a receipt", live=crlf)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])
        result, output = self.run_check("Opened without a receipt",
                                        live=self.body([receipt(head="d" * 40)]).replace("\n", "\r\n"))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"), result.stderr)
        self.assertEqual(output, "")
        # The 64 KiB bound is on the body as read: CRLF prose under it only once normalized is still too long.
        long = "x\r\n" * 22000 + crlf
        self.assertGreater(len(long), 65536)
        self.assertLessEqual(len(long.replace("\r\n", "\n")), 65536)
        result, output = self.run_check("Opened without a receipt", live=long)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"), result.stderr)
        self.assertEqual(output, "")
        # A lone "\r" ends a line on GitHub, so a body with "\r" line ends holds the receipt a person sees there.
        result, output = self.run_check("Opened without a receipt", live=self.body([receipt()]).replace("\n", "\r"))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])

    def test_a_receipt_with_mixed_line_ends_is_read_and_a_forged_one_refused(self):
        def mixed(receipts):
            # The fences and the JSON between them break at "\r\n", a lone "\r" and "\n" in turn.
            lines = json.dumps(receipts, indent=2).split("\n")
            text = "".join(line + ("\r\n", "\r", "\n")[i % 3] for i, line in enumerate(lines))
            return "Unrelated PR prose\r\n```harness-local-checks\r" + text + "\r```\r\n"

        result, output = self.run_check("Opened without a receipt", live=mixed([receipt()]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])
        result, output = self.run_check("Opened without a receipt", live=mixed([receipt(head="d" * 40)]))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"), result.stderr)
        self.assertEqual(output, "")

    def test_a_second_fence_with_cr_line_ends_makes_two_fences_and_no_receipt(self):
        live = self.body([receipt()]) + self.body([receipt()]).replace("\n", "\r")
        result, output = self.run_check("Opened without a receipt", live=live)
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"), result.stderr)
        self.assertEqual(output, "")

    def test_line_ends_github_does_not_break_on_hold_no_receipt(self):
        for end in ("\u2028", "\x85", "\f", "\v", "\x1c", "\x1d", "\x1e", "\u2029"):
            with self.subTest(end=end):
                result, output = self.run_check("Opened without a receipt", live=self.body([receipt()]).replace("\n", end))
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"),
                                result.stderr)
                self.assertEqual(output, "")
                self.assertEqual(checks.github_lines(f"a{end}b"), f"a{end}b")

    # The process-checks job has three minutes: an opening fence then lone CRs, each a "\n" once read, is refused at once.
    def test_an_opening_fence_then_many_line_ends_is_refused_quickly(self):
        live = "```harness-local-checks" + "\r" * 65000
        self.assertLessEqual(len(live), 65536)
        event = dict(pull_request=dict(head=dict(sha="a" * 40)))
        start = time.monotonic()
        with self.assertRaisesRegex(ValueError, "cli-core"):
            checks.check(plan(), event, lambda: (live, page(live)))
        self.assertLess(time.monotonic() - start, 2)

    # CommonMark trims only spaces and tabs after an info string; GitHub renders "harness-local-checks\xa0" as another.
    def test_an_info_string_ends_at_spaces_and_tabs_only(self):
        event = dict(pull_request=dict(head=dict(sha="a" * 40)))
        for after in (" ", "\t", " \t "):
            with self.subTest(after=after):
                live = self.body([receipt()]).replace("checks\n", f"checks{after}\n")
                self.assertEqual(checks.check(plan(), event, lambda: (live, page(live))), [receipt()])
        for after in ("\xa0", "\u3000", "\f", "\v", "\x85"):
            with self.subTest(after=after), self.assertRaisesRegex(ValueError, "cli-core"):
                live = self.body([receipt()]).replace("checks\n", f"checks{after}\n")
                checks.check(plan(), event, lambda: (live, page(live)))

    def test_github_lines_ends_a_line_at_each_crlf_cr_and_lf(self):
        self.assertEqual(checks.github_lines("a\n\rb"), "a\n\nb")
        self.assertEqual(checks.github_lines("a\r\r\nb"), "a\n\nb")
        self.assertEqual(checks.github_lines("a\r\nb\rc\nd"), "a\nb\nc\nd")

    def test_an_unreadable_live_body_fails_closed_without_the_event_s(self):
        secret = "private-pr-text-do-not-echo"
        good = self.body([receipt()])
        for status, live in ((500, good), (404, good), (204, good), (301, good), (200, b"not json " + secret.encode()),
                             (200, json.dumps(dict(body=good + "x" * (1 << 20))).encode()),
                             (200, json.dumps([good]).encode()), (200, json.dumps(dict(number=7)).encode()),
                             (200, json.dumps(dict(body=12)).encode())):
            with self.subTest(status=status, live=live[:40]):
                self.pulls.status = status
                self.assertUnreadable(*self.run_check(good, live=live))
        self.pulls.status = 200
        with socket.socket() as closed:
            closed.bind(("127.0.0.1", 0))
            port = closed.getsockname()[1]
        for changes in (dict(GITHUB_API_URL=f"http://127.0.0.1:{port}"), dict(GITHUB_TOKEN=None), dict(GITHUB_TOKEN=""),
                        dict(GITHUB_API_URL=None), dict(GITHUB_API_URL="http://example.com"),
                        dict(GITHUB_API_URL="ftp://127.0.0.1"), dict(GITHUB_REPOSITORY=None),
                        dict(GITHUB_REPOSITORY="owner"), dict(GITHUB_REPOSITORY="owner/repo/pulls"),
                        dict(GITHUB_REPOSITORY="../.."), dict(GITHUB_REPOSITORY="owner/re po"),
                        dict(number=0), dict(number=-7), dict(number="7"), dict(number=True), dict(number=None)):
            with self.subTest(changes=changes):
                self.assertUnreadable(*self.run_check(good, **changes))

    def test_a_redirect_is_an_error_never_followed_with_the_token(self):
        # urllib's own redirect handler sends every header, the token's too, wherever a Location points.
        self.pulls.location = f"http://127.0.0.1:{self.pulls.server_port}/elsewhere"
        for status in (301, 302, 303, 307, 308):
            with self.subTest(status=status):
                self.pulls.status, self.pulls.requests = status, []
                self.assertUnreadable(*self.run_check(self.body([receipt()])))
                self.assertEqual([request["path"] for request in self.pulls.requests], ["/repos/owner/repo/pulls/7"])

    def test_an_answer_slower_than_the_timeout_fails_closed(self):
        self.pulls.payload, self.pulls.delay = json.dumps(dict(body=self.body([receipt()]))).encode(), 1
        env = dict(GITHUB_API_URL=f"http://127.0.0.1:{self.pulls.server_port}", GITHUB_REPOSITORY="owner/repo",
                   GITHUB_TOKEN=TOKEN)
        started = time.monotonic()
        # In this process urllib takes its proxies from os.environ.
        with mock.patch.object(checks, "PR_SECONDS", 0.2), mock.patch.dict(os.environ, no_proxy="*", NO_PROXY="*"), \
                self.assertRaisesRegex(ValueError, "^local check live PR body unreadable: GitHub could not be reached$"):
            checks.live_pr_body(dict(pull_request=dict(number=7)), env)
        self.assertLess(time.monotonic() - started, 0.9)
        self.assertEqual(len(self.pulls.requests), 1)

    # GitHub answers null for a PR with no body: that is an empty body, which holds no receipt.
    def test_a_null_live_body_holds_no_receipt(self):
        for live in (None, ""):
            with self.subTest(live=live):
                result, output = self.run_check(self.body([receipt()]), live=live)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"),
                                result.stderr)
                self.assertNotIn(NOT_SHOWN_REASON, result.stderr)
                self.assertEqual(output, "")

    def test_a_body_without_its_rendered_page_fails_closed(self):
        good = self.body([receipt()])
        for answer in (dict(number=7, body=good), dict(number=7, body=good, body_html=None),
                       dict(number=7, body=good, body_html=12)):
            with self.subTest(answer=list(answer)):
                result, output = self.run_check(good, live=json.dumps(answer).encode())
                self.assertUnreadable(result, output)
                self.assertEqual(result.stderr, "local check live PR body unreadable: the answer has no rendered body\n")

    def assertNoReceipt(self, result, output, reason):
        """Refused with validate_receipts' copy, and then reason when it is set."""
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertTrue(result.stderr.startswith("Missing or invalid local check receipts: cli-core"), result.stderr)
        if reason:
            self.assertTrue(result.stderr.endswith(f" {reason}\n"), result.stderr)
        else:
            self.assertNotIn(NOT_SHOWN_REASON, result.stderr)
        self.assertEqual(output, "")

    # #5226: a person reads the page GitHub renders from the body, so the receipt must match the one that page shows.
    def test_a_receipt_the_page_does_not_show_is_none(self):
        for i, (live, shown) in enumerate(UNSHOWN):
            with self.subTest(i=i):
                self.assertNoReceipt(*self.run_check("Opened without a receipt", live=live, shown=shown), SHOWN_AS)

    def test_a_receipt_the_page_shows_differently_or_beside_another_is_none(self):
        for i, (live, shown) in enumerate(DIFFERENT):
            with self.subTest(i=i):
                self.assertNoReceipt(*self.run_check("Opened without a receipt", live=live, shown=shown), SHOWN_AS)

    # The page's end closes every element still open, as a browser does: a block left open there is still shown.
    def test_a_block_open_at_the_end_of_the_page_counts(self):
        live, shown = fenced(SHOWN)
        self.assertNoReceipt(*self.run_check("Opened without a receipt", live=live,
                                             shown=shown + "\n<pre><code>" + FAILED + "\n"), SHOWN_AS)

    def test_page_cases_are_refused(self):
        for case, (live, shown, reason) in PAGE_CASES.items():
            with self.subTest(case=case):
                self.assertNoReceipt(*self.run_check("Opened without a receipt", live=live, shown=shown), reason)

    # make merge-pr reads a PR's answer and its receipts with these two too (queue-validated-pr.py check_pr_run): a
    # receipt CI accepts, it accepts, and one CI refuses, it refuses in CI's words.
    def test_a_pr_answer_and_the_receipts_its_page_shows_are_read_by_one_path(self):
        answer = json.dumps(dict(number=7, body=RUN, body_html=RUN_PAGE)).encode()
        self.assertEqual(checks.body_receipts("a" * 40, ["cli-core"], *checks.pr_answer(answer)), [receipt()])
        # A page that shows another receipt refuses it as not shown; a fence the page shows that is not as --run
        # prints it, as malformed.
        refusal = {why: str(checks.missing({"cli-core": why})) for why in ("malformed", "not shown")}
        for case, (live, shown, reason) in PAGE_CASES.items():
            with self.subTest(case=case):
                with self.assertRaises(ValueError) as raised:
                    checks.body_receipts("a" * 40, ["cli-core"], live, shown)
                if reason:
                    self.assertEqual(str(raised.exception), f"{refusal['not shown']} {reason}")
                else:
                    self.assertEqual(str(raised.exception), refusal["malformed"])
        for data, reason in ((b" " * checks.PR_BYTES + b"{}", "the answer is over 1 MiB"),
                             (b"not json", "the answer is not JSON"), (json.dumps([RUN]).encode(), "the answer has no body"),
                             (json.dumps(dict(body=12)).encode(), "the answer has no body"),
                             (json.dumps(dict(body=RUN)).encode(), "the answer has no rendered body")):
            with self.subTest(reason=reason), \
                    self.assertRaisesRegex(ValueError, f"^local check live PR body unreadable: {reason}$"):
                checks.pr_answer(data)
        for body in (None, ""):
            self.assertEqual(checks.pr_answer(json.dumps(dict(number=7, body=body)).encode()), ("", ""))

    # GitHub's pulls API puts each block in its snippet div (page); /markdown does not.
    def test_a_run_receipt_with_quoted_commands_passes_with_or_without_the_snippet_div(self):
        p = plan(["pty/src/main.rs", "desktop/test/macos_microphone_permission_test.dart"],
                 local_checks=["cli-pty", "desktop-macos"])
        for snippet, shown in ((False, QUOTED_PAGE), (True, page(QUOTED_RUN))):
            with self.subTest(snippet=snippet):
                result, output = self.run_check("Opened without a receipt", p, live=QUOTED_RUN, shown=shown)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(output.removeprefix("local_receipts=")), QUOTED)

    def test_a_run_receipt_passes_with_the_page_github_renders_for_each_line_end(self):
        for i, (live, shown) in enumerate(RUNS):
            with self.subTest(i=i):
                result, output = self.run_check("Opened without a receipt", live=live, shown=shown)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])

    def test_a_receipt_merged_by_hand_passes(self):
        p = plan(["cli/src/core/api.ts", "cli/src/harnessd/main.ts"], local_checks=["cli-core", "cli-harnessd"])
        live, shown = MERGED_RUNS
        result, output = self.run_check("Opened without a receipt", p, live=live, shown=shown)
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt(), HARNESSD])

    def test_a_run_that_needs_no_receipt_reads_no_live_body(self):
        # A draft, a PR whose paths need no local check, and a merge candidate (merge_group; workflow_dispatch alike).
        for p in (plan(draft=True), plan(["README.md"], local_checks=[]), plan(event="merge_group", local_checks=[])):
            with self.subTest(event=p["event"], paths=p["paths"], draft=p["draft"]):
                result, output = self.run_check("", p, GITHUB_TOKEN=None)
                self.assertEqual(result.returncode, 0, result.stderr)
                self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [])
        self.assertEqual(self.pulls.requests, [])

    @staticmethod
    def body(receipts):
        return "Unrelated PR prose\n```harness-local-checks\n" + json.dumps(receipts) + "\n```\n"

    def test_the_process_check_fails_with_a_missing_list_and_passes_with_the_receipt(self):
        result, output = self.run_check("Tests pass, trust me")
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("cli-core", result.stdout + result.stderr)
        self.assertEqual(output, "")
        result, output = self.run_check(self.body([receipt()]))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [receipt()])

    def test_a_body_with_only_an_unknown_receipt_fails_naming_the_required_check(self):
        result, output = self.run_check(self.body([receipt("cli-future")]))
        self.assertEqual(result.returncode, 1, result.stderr)
        self.assertIn("receipt for unknown check cli-future ignored\n", result.stderr)
        self.assertIn("Missing or invalid local check receipts: cli-core (missing). ", result.stderr)
        self.assertEqual(output, "")

    def test_receipt_text_is_data_never_a_command_or_error_payload(self):
        marker = self.root / "must-not-exist"
        secret = "private-content-do-not-echo"
        bad = receipt(command=f"touch {marker}; echo {secret}")
        result, _ = self.run_check(self.body([bad]))
        self.assertEqual(result.returncode, 1)
        self.assertFalse(marker.exists())
        self.assertNotIn(secret, result.stdout + result.stderr)

    def test_malformed_duplicate_overlarge_and_ambiguous_evidence_is_rejected(self):
        for body in ["```harness-local-checks\nnot json\n```", self.body([receipt(), receipt()]),
                     self.body([receipt()]) * 2, self.body([receipt()] * 33), "x" * 65537,
                     self.body({"not": "a list"}), self.body([None]), self.body([dict(head="a" * 40)])]:
            with self.subTest(length=len(body)):
                result, output = self.run_check(body)
                self.assertEqual(result.returncode, 1, result.stderr)
                self.assertEqual(output, "")

    def test_event_source_mismatch_fails_and_drafts_do_not_need_receipts(self):
        result, _ = self.run_check(self.body([receipt()]), event_head="f" * 40)
        self.assertEqual(result.returncode, 1)
        result, output = self.run_check("", plan(draft=True))
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertEqual(json.loads(output.removeprefix("local_receipts=")), [])
        self.assertEqual(self.pulls.requests, [])  # a head the plan does not name is refused before any read


class GitFixture:
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        self.git("init", "-q")
        self.git("config", "user.name", "Fixture")
        self.git("config", "user.email", "fixture@example.test")
        self.git("config", "maintenance.auto", "false")
        self.write("README.md")
        self.base = self.commit()

    def git(self, *args):
        return subprocess.check_output(["git", *args], cwd=self.root, text=True, stderr=subprocess.PIPE).strip()

    def write(self, path, text="fixture\n"):
        target = self.root / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text)

    def commit(self):
        self.git("add", ".")
        self.git("commit", "-qm", "fixture")
        return self.git("rev-parse", "HEAD")


class FakeNode:
    """--run refuses the CLI's checks on a Node outside cli/package.json's engines: a run gets a fake Node 24, not the
    machine's, and the fixture range ENGINES, not the file's: process-checks' sparse checkout has no cli/package.json
    (#5198). test_ci_plan.CliNodeRangeTests ties the guard to the real file on a full checkout."""
    def put_node_first(self, folder):
        self.node_bin = folder
        self.node("v24.22.2")
        path = mock.patch.dict(os.environ, PATH=f"{folder}{os.pathsep}{os.environ['PATH']}")
        path.start()
        self.addCleanup(path.stop)
        engines = mock.patch.object(checks, "cli_engines", return_value=ENGINES)
        engines.start()
        self.addCleanup(engines.stop)

    def node(self, version):
        """Makes the fake node on PATH report version."""
        self.node_bin.mkdir(exist_ok=True)
        (self.node_bin / "node").write_text(f"#!{sys.executable} -I\nprint({version!r})\n")
        (self.node_bin / "node").chmod(0o755)


class LocalMappingTests(GitFixture, unittest.TestCase):
    def select(self, ref="pip/1"):
        head = self.git("rev-parse", "HEAD")
        event = dict(pull_request=dict(head=dict(sha=head, ref=ref), base=dict(sha=self.base)))
        return planner.make_plan(self.root, "pull_request", event, source=head)

    def test_each_local_area_is_selected_from_real_git_paths(self):
        cases = {
            "cli/src/core/agents/create.ts": ["cli-core"], "cli/src/services/edge.ts": ["cli-core"],
            "cli/src/harnessd/start.spec.ts": ["cli-harnessd"], "cli/src/lib/resumeStoppedAgent.ts": ["cli-resume"],
            "cli/src/orchestrator/main.ts": ["cli-orchestrator"], "cli/src/sharing/permissions.ts": ["cli-sharing"],
            "cli/src/lib/viewerForwarder.ts": ["cli-remote-viewers"], "cli/src/dsh/materialize.ts": ["cli-portability"],
            "cli/src/lib/localModels.ts": ["cli-local-models"], "cli/src/cable/serial.real.spec.ts": ["cli-serial"],
            "cli/src/lib/tmuxBackend.ts": ["cli-pty"], "cli/src/lib/ptyHost/stream.ts": ["cli-pty"],
            "pty/src/lib.rs": ["cli-pty"], "term/src/grid.rs": ["cli-pty"],
            "cli/src/lib/engineLaunch.ts": ["cli-shell"],
            "desktop/macos/Runner/MainFlutterWindow.swift": ["desktop-macos", "desktop-macos-native"],
            "desktop/tool/window_zoom_checks.swift": ["desktop-macos-native"],
            "desktop/tool/check_native_window.sh": ["desktop-macos-native"],
            "desktop/tool/check_keymap_native.sh": ["desktop-macos-native"],
            "desktop/tool/devices_preview.dart": [],
            "desktop/lib/shortcuts/keymap_commands.dart": ["desktop-macos-native"],
            "desktop/test/keymap_native_test.dart": ["desktop-macos-native"],
            "desktop/test/workspace_status_test.dart": ["desktop-macos-native"],
            "desktop/assets/daemon-art/styles.json": ["desktop-macos-native"],
            "desktop/lib/widgets/daemon_panel.dart": [],
            "desktop/test/macos_microphone_permission_test.dart": ["desktop-macos"],
            "desktop/lib/core/mac_responsibility_probe_native.dart": ["desktop-macos"],
            "cli/vitest.core.config.ts": ["cli-core"], "cli/vitest.viewer.config.ts": ["cli-remote-viewers"],
            "docs/guide.md": [], "cli/src/superTabs/cards.ts": [], "desktop/windows/runner/main.cpp": [],
            "cli/src/lib/viewerForwarderNote.md": [], "cli/src/coreish/other.ts": [],
        }
        for path, expected in cases.items():
            with self.subTest(path=path):
                self.git("reset", "--hard", self.base)
                self.write(path)
                self.commit()
                self.assertEqual(self.select().get("local_checks"), with_core(path, expected))

    def test_a_file_the_core_list_names_needs_the_core_check(self):
        self.write(CoreListTests.outside_core("architecture.coreFiles.txt"))
        self.commit()
        self.assertEqual(self.select().get("local_checks"), ["cli-core"])

    def test_dependency_and_shared_test_setup_changes_require_every_cli_check(self):
        for path in ("cli/package-lock.json", "cli/src/__fixtures__/vitestRun.ts"):
            with self.subTest(path=path):
                self.git("reset", "--hard", self.base)
                self.write(path)
                self.commit()
                self.assertEqual(self.select().get("local_checks"), ["cli-core", "cli-harnessd", "cli-local-models",
                                 "cli-orchestrator", "cli-portability", "cli-pty", "cli-remote-viewers", "cli-resume",
                                 "cli-serial", "cli-sharing", "cli-shell"])

    def test_deletes_and_renames_cannot_drop_the_old_area_even_when_sparse(self):
        self.write("cli/src/core/old.ts")
        self.base = self.commit()
        (self.root / "cli/src/core/old.ts").unlink()
        self.write("cli/src/harnessd/moved.ts")
        self.commit()
        self.git("sparse-checkout", "set", "scripts")
        self.assertEqual(self.select().get("local_checks"), ["cli-core", "cli-harnessd"])


class CoreListTests(unittest.TestCase):
    """cli-core guards every file the core's list names and every spec that guards one (#4903)."""

    @staticmethod
    def outside_core(name):
        """The first entry of a list that no folder pattern maps: outside core/ and services/, and no other check's."""
        others = [p for check_name, check in checks.CHECKS.items() for p in check["paths"] if check_name != "cli-core"]
        return next(f"cli/src/{path}" for path in listed(name) if not path.startswith(("core/", "services/"))
                    and not any(fnmatchcase(f"cli/src/{path}", p) for p in others))

    def test_the_lists_their_entries_and_the_gate_s_own_files_need_the_core_check(self):
        for path in (*(self.outside_core(name) for name in CORE_LISTS), *(f"cli/src/{name}" for name in CORE_LISTS),
                     "cli/coverage-baseline.core.json", "cli/src/testing/coreGate.ts", "cli/vitest.core.config.ts"):
            with self.subTest(path=path):
                self.assertEqual(checks.required_checks([path]), ["cli-core"])

    def test_a_file_the_lists_do_not_name_needs_nothing(self):
        self.assertNotIn("superTabs/cards.ts", listed("architecture.coreFiles.txt") + listed("architecture.coreSpecs.txt"))
        self.assertEqual(checks.required_checks(["cli/src/superTabs/cards.ts"]), [])

    def test_a_list_reads_as_its_typescript_reader_reads_it(self):
        self.assertEqual(checks.path_entries("# c\n\nlib/a.ts\r\ncore/b.ts\n"), ("lib/a.ts", "core/b.ts"))

    # merge-pr hands main's mapping the head's lists as text: both lists, each read as its file reads.
    def test_the_core_lists_given_as_text_give_their_paths_in_cli_src(self):
        first, second = checks.CORE_LISTS
        self.assertEqual(checks.core_paths({first: "# c\n\nlib/a.ts\r\n", second: "core/b.ts\n"}),
                         frozenset({"cli/src/lib/a.ts", "cli/src/core/b.ts"}))

    @staticmethod
    def alone(folder):
        """A copy of local-checks.py loaded alone in [folder], as make merge-pr loads main's."""
        copy = Path(folder) / "local-checks.py"
        copy.write_bytes((SCRIPTS / "local-checks.py").read_bytes())
        loaded = importlib.util.spec_from_file_location("local_checks_alone", copy)
        module = importlib.util.module_from_spec(loaded)
        loaded.loader.exec_module(module)
        return module

    # make merge-pr loads main's scripts alone in a temporary folder: loading must not read the lists, which are not
    # beside that copy.
    def test_the_script_loads_without_the_lists_beside_it(self):
        with tempfile.TemporaryDirectory() as folder:
            self.assertTrue(callable(self.alone(folder).core_files))

    # merge-pr maps the head's paths with main's mapping and the head's lists, read from git: none beside the copy.
    def test_required_checks_maps_with_the_core_lists_it_is_given_and_reads_none_beside_them(self):
        with tempfile.TemporaryDirectory() as folder:
            module = self.alone(folder)
            first, second = module.CORE_LISTS
            core = module.core_paths({first: "x/y.ts\n", second: ""})
            self.assertEqual(module.required_checks(["cli/src/x/y.ts"], core=core), ["cli-core"])
            self.assertEqual(module.required_checks(["cli/src/x/y.ts"], core=frozenset()), [])

    # Every CI job that imports local-checks.py and maps paths holds both lists, or every PR's gate fails there.
    def test_the_three_ci_checkouts_that_map_paths_hold_both_lists(self):
        workflow = (SCRIPTS.parent / ".github/workflows/ci.yml").read_text(encoding="utf-8")
        lists = {f"/cli/src/{name}" for name in CORE_LISTS}
        expected = {"plan": {"/.github/", "/scripts/", *lists}, "required": {"/scripts/", *lists},
                    "process-checks": {"/" + path for path in planner.ci.SOURCE_INPUTS["process"]}}
        for name, patterns in expected.items():
            with self.subTest(job=name):
                job = re.search(rf"(?ms)^  {name}:\n(.*?)(?=^  [\w-]+:\n|\Z)", workflow).group(1)
                if name == "process-checks":
                    # It checks out what the head's own SOURCE_INPUTS["process"] declares (#5424).
                    self.assertIn("          sparse-checkout: ${{ steps.declared.outputs.paths }}\n", job)
                    continue
                listed_patterns = re.search(r"(?m)^          sparse-checkout: \|\n((?:            .+\n)+)", job).group(1)
                self.assertEqual({line.strip() for line in listed_patterns.splitlines()}, patterns)
                self.assertIn("          sparse-checkout-cone-mode: false\n", job)
        self.assertLessEqual({f"cli/src/{name}" for name in CORE_LISTS}, set(planner.ci.SOURCE_INPUTS["process"]))


class LocalRunRuleTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.root = Path(temp.name)

    def test_the_platform_is_the_running_os(self):
        for name, expected in (("darwin", "macos"), ("linux", "linux"), ("win32", "windows"), ("freebsd14", None)):
            with mock.patch.object(checks.sys, "platform", name):
                self.assertEqual(checks.host_platform(), expected)

    # Every Vitest suite sizes its own workers to half the machine's cores (cli/src/testing/suiteWorkers.ts). A --maxWorkers
    # from here would override that.
    def test_run_adds_only_the_desktop_budget(self):
        with mock.patch.object(checks.os, "cpu_count", return_value=8):
            for name, contract in checks.CHECKS.items():
                budget = ' ARGS="--timeout 3600"' if name == "desktop-macos" else ""
                self.assertEqual(checks.run_command(name), contract["command"] + budget)

    # The Desktop suite's own budget ends it with a receipt that names what it never reached. --run's limit starts
    # earlier, so it must leave the suite that budget and the time to stop Flutter and write its receipt.
    def test_the_run_limit_leaves_the_desktop_suite_its_own_budget(self):
        budget = int(re.search(r"--timeout (\d+)", checks.run_command("desktop-macos"))[1])
        self.assertGreaterEqual(checks.RUN_SECONDS - budget, 300)

    # One range, from one place: the guard reads engines.node from the cli/package.json beside its scripts/ folder, and
    # anything it cannot read there is no range (refused at --run). A copy beside a fixture file, so the test holds in
    # process-checks' sparse checkout, which has no cli/package.json.
    def test_the_guard_reads_engines_node_from_the_cli_package_beside_it(self):
        package = self.root / "cli/package.json"
        package.parent.mkdir()
        copy = self.root / "scripts/local-checks.py"
        copy.parent.mkdir()
        copy.write_bytes((SCRIPTS / "local-checks.py").read_bytes())

        def engines():
            loaded = importlib.util.spec_from_file_location("local_checks_beside_a_package", copy)
            module = importlib.util.module_from_spec(loaded)
            loaded.loader.exec_module(module)
            return module.cli_engines()

        self.assertIsNone(engines())                                          # no file
        package.write_text(json.dumps(dict(name="fixture", engines=dict(node=ENGINES))), encoding="utf-8")
        self.assertEqual(engines(), ENGINES)
        for text in ("not json", "[]", "{}", '{"engines": "22"}', '{"engines": {}}', '{"engines": ["node"]}'):
            with self.subTest(text=text):
                package.write_text(text, encoding="utf-8")
                self.assertIsNone(engines())

    # The guard holds a Node to all of an engines range, the minor and patch of its floor included, not only its majors.
    def test_the_guard_admits_exactly_the_engines_range(self):
        for version in ("v22.15.0", "v22.15.1", "v22.16.0", "v22.23.5", "v23.0.0", "v24.22.2", "v26.8.1", "v26.99.99"):
            with self.subTest(version=version):
                self.assertTrue(checks.node_in_range(version, ">=22.15.0 <27"))
        for version in ("v22.14.0", "v22.14.99", "v22.0.0", "v21.7.3", "v27.0.0", "v28.1.0", "v26.0.0-rc.1", "v24",
                        "24.22.2", "", "v24.22.2\n", "v２４.22.2"):
            with self.subTest(version=version):
                self.assertFalse(checks.node_in_range(version, ">=22.15.0 <27"))
        self.assertTrue(checks.node_in_range("v24.0.0", ">=24.0.0 <25"))
        self.assertFalse(checks.node_in_range("v25.0.0", ">=24.0.0 <25"))

    # Only the plain ">=A.B.C <N" form is read; anything else fails closed rather than guessing a range.
    def test_an_engines_range_of_another_form_is_refused(self):
        for engines in (None, 22, "", ">=22.15.0", "<27", ">=22 <27", ">=22.15 <27", "^22.15.0", ">=22.15.0 <=26",
                        ">=22.15.0 <27 || >=28.0.0", " >=22.15.0 <27", ">=22.15.0  <27", ">=22.15.0 <27\n",
                        ">=22.15.0 <22", ">=22.15.0 <21", ">=v22.15.0 <27", ">=22.15.0 <27.0.0", ">=２２.15.0 <27"):
            with self.subTest(engines=engines):
                with self.assertRaisesRegex(ValueError, "engines.node"):
                    checks.node_in_range("v24.22.2", engines)

    def validated(self, names, receipts):
        """validate_receipts' answer at a's head, and what it wrote to stderr."""
        err = io.StringIO()
        with contextlib.redirect_stderr(err):
            return checks.validate_receipts("a" * 40, names, receipts), err.getvalue()

    def refusal(self, names, receipts):
        """validate_receipts' refusal at a's head, and what it wrote to stderr."""
        err = io.StringIO()
        with contextlib.redirect_stderr(err), self.assertRaises(ValueError) as raised:
            checks.validate_receipts("a" * 40, names, receipts)
        return str(raised.exception), err.getvalue()

    # A PR that adds a local check carries its receipt, and main's merge validates it before main knows the check
    # (#5394): the receipt is ignored, in one line, and never fills a check main requires.
    def test_a_receipt_for_a_check_main_does_not_know_is_ignored_in_one_line(self):
        future = receipt("desktop-future", command="bash desktop/tool/check_future.sh", cwd=".")
        self.assertEqual(self.validated(["cli-core"], [receipt(), future]),
                         ([receipt()], "receipt for unknown check desktop-future ignored\n"))
        self.assertEqual(self.validated(["cli-core"], [future, receipt()])[0], [receipt()])

    def test_an_unknown_receipt_alone_still_fails_naming_the_required_check(self):
        message, err = self.refusal(["cli-core"], [receipt("cli-future")])
        self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-core (missing). Run "), message)
        self.assertEqual(err, "receipt for unknown check cli-future ignored\n")
        # Named like a check main knows, but for another check, it still fills nothing.
        message, _ = self.refusal(["cli-core", "cli-harnessd"], [receipt(), receipt("cli-harnessd-2")])
        self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-harnessd (missing). "), message)

    def test_an_unknown_name_is_printed_only_when_it_is_plain(self):
        for name in ("Desktop", "a b", "x" * 65, "cli-core\nok", "", "../x", "naïve"):
            with self.subTest(name=name):
                self.assertEqual(self.validated(["cli-core"], [receipt(), receipt(name)]),
                                 ([receipt()], "receipt for an unknown check ignored\n"))

    def test_a_refusal_names_each_checks_real_reason(self):
        cases = {
            "missing": [],
            "for another head": [receipt(head="b" * 40)],
            "malformed": [receipt(status="failed")],
            "duplicate": [receipt(), receipt()],
        }
        for reason, receipts in cases.items():
            with self.subTest(reason=reason):
                message, _ = self.refusal(["cli-core"], receipts)
                self.assertTrue(message.startswith(f"Missing or invalid local check receipts: cli-core ({reason}). Run "),
                                message)
        harnessd = receipt("cli-harnessd", command="npm run test:harnessd", head="b" * 40)
        message, _ = self.refusal(["cli-core", "cli-harnessd", "cli-resume"], [receipt(), harnessd])
        self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-harnessd (for another head), "
                                           "cli-resume (missing). Run "), message)
        # What names no check at all refuses every required one; a receipt for cli-core with an extra key is cli-core's.
        for item in (None, "cli-core", dict(check=7), dict(receipt(), extra=1)):
            with self.subTest(item=item):
                message, _ = self.refusal(["cli-core"], [item])
                self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-core (malformed). "),
                                message)

    # A refused receipt stays refused: a valid one after it for the same check is a duplicate, never its fill.
    def test_a_valid_receipt_after_a_refused_one_is_a_duplicate(self):
        for first in (receipt(head="b" * 40), receipt(status="failed")):
            with self.subTest(first=first):
                message, _ = self.refusal(["cli-core"], [first, receipt()])
                self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-core (duplicate). "),
                                message)

    # Every receipt for a check main knows must be valid, required or not, as before #5394.
    def test_a_bad_receipt_for_a_known_check_that_is_not_required_still_refuses(self):
        other = receipt("desktop-macos", command="make desktop-test", cwd=".")
        for bad, reason in ((dict(other, head="b" * 40), "for another head"), (dict(other, passed=0), "malformed")):
            with self.subTest(reason=reason):
                message, _ = self.refusal(["cli-core"], [receipt(), bad])
                self.assertTrue(message.startswith(f"Missing or invalid local check receipts: desktop-macos ({reason}). "),
                                message)

    # Unknown receipts count toward the cap, so a body holds at most 32 lines' worth of them.
    def test_unknown_receipts_count_toward_the_receipt_cap(self):
        message, err = self.refusal(["cli-core"], [receipt()] + [receipt(f"future-{n}") for n in range(32)])
        self.assertTrue(message.startswith("Missing or invalid local check receipts: cli-core (malformed). "), message)
        self.assertEqual(err, "")

    def test_every_command_run_makes_a_receipt_validation_accepts(self):
        for name, contract in checks.CHECKS.items():
            r = receipt(name, command=checks.run_command(name), cwd=contract["cwd"],
                        platform=contract["platform"] or "linux")
            self.assertEqual(checks.validate_receipts("a" * 40, [name], [r]), [r])

    def test_the_count_is_the_last_vitest_summary_without_colour(self):
        for output, count in [
                (" Test Files  2 passed (2)\n      Tests  12 passed (12)\n", 12),
                ("\x1b[2m      Tests \x1b[22m \x1b[1m\x1b[32m7 passed\x1b[39m\x1b[22m\x1b[90m (7)\x1b[39m\n", 7),
                ("      Tests  1 failed | 5 passed (6)\n", 5), ("      Tests  3 passed | 2 skipped (5)\r\n", 3),
                ("      Tests  999 passed (999)\nlater\n      Tests  4 passed (4)\n", 4),
                ("      Tests  2 skipped (2)\n", 0), (" Test Files  2 passed (2)\n", 0), ("12 passed\n", 0), ("", 0)]:
            self.assertEqual(checks.passed_count("cli-core", output), count)

    # The native window checks print one total for their check files, in Vitest's summary form (#5386).
    def test_the_native_window_count_is_its_total_line(self):
        output = "AppKit window zoom: 15 checks passed; no windows displayed.\nTests 4818 passed\n"
        self.assertEqual(checks.passed_count("desktop-macos-native", output), 4818)
        self.assertEqual(checks.passed_count("desktop-macos-native", "AppKit window zoom: 15 checks passed\n"), 0)

    def test_the_desktop_count_comes_from_the_receipt_its_output_names(self):
        path = self.root / "receipt.json"
        path.write_text(json.dumps(dict(status="passed", coverage=dict(files=3, passed=41, skipped=1))))
        self.assertEqual(checks.passed_count("desktop-macos", f"desktop-vm: 41 passed\npassed: {path}\n"), 41)
        self.assertEqual(checks.passed_count("desktop-macos", f"passed_after_startup_retry: {path}\n"), 41)
        for output in (f"failed: {path}\n", "passed: /nowhere/receipt.json\n", "      Tests  12 passed (12)\n", ""):
            self.assertEqual(checks.passed_count("desktop-macos", output), 0)
        for bad in ("not json", "[]", '{"coverage": {"passed": "41"}}', '{"coverage": {"passed": true}}',
                    '{"coverage": {"passed": -3}}'):
            path.write_text(bad)
            self.assertEqual(checks.passed_count("desktop-macos", f"passed: {path}\n"), 0)


class LocalRunTests(GitFixture, FakeNode, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.write("cli/fake.py", FAKE)
        self.base = self.commit()
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        self.marker = Path(outside.name) / "marker"
        self.put_node_first(Path(outside.name) / "node-bin")

    def change(self, *areas):
        for area in areas:
            self.write(f"area/{area}/1")
        return self.commit()

    def run_checks(self, table, base=None, err=None):
        out, err = io.StringIO(), err or io.StringIO()
        with mock.patch.dict(checks.CHECKS, table, clear=True):
            code = checks.run(self.root, base or self.base, out, err)
        return code, out.getvalue(), err.getvalue()

    def main_run(self, table, stdout, stderr):
        """main() with --run in the repository, as the command line runs it: its exit code."""
        self.addCleanup(os.chdir, os.getcwd())
        os.chdir(self.root)
        for name in ("SIGTERM", "SIGHUP"):                             # main() takes them for the run
            if hasattr(signal, name):
                self.addCleanup(signal.signal, getattr(signal, name), signal.getsignal(getattr(signal, name)))
        with mock.patch.dict(checks.CHECKS, table, clear=True), \
                mock.patch.object(sys, "argv", ["local-checks.py", "--run", "--base", self.base]), \
                mock.patch.object(sys, "stdout", stdout), mock.patch.object(sys, "stderr", stderr), \
                self.assertRaises(SystemExit) as done:
            checks.main()
        return done.exception.code

    def held_outputs(self):
        """A copy of each check's output pipe, which reads to its end only once every process holding it is dead."""
        copies = []

        class Spy(subprocess.Popen):
            def __init__(self, *args, **kwargs):
                super().__init__(*args, **kwargs)
                if kwargs.get("shell"):
                    copies.append(os.dup(self.stdout.fileno()))

        patcher = mock.patch.object(subprocess, "Popen", Spy)
        patcher.start()
        self.addCleanup(patcher.stop)
        return copies

    def assertAllDead(self, copies):
        for copy in copies:
            ended = threading.Event()

            def drain(copy=copy):
                with open(copy, "rb") as pipe:
                    pipe.read()
                ended.set()

            threading.Thread(target=drain, daemon=True).start()
            self.assertTrue(ended.wait(20), "a process of the check outlived --run")

    def cli(self, *args, cwd=None):
        return subprocess.run([sys.executable, "-I", SCRIPTS / "local-checks.py", *args], cwd=cwd or self.root,
                              text=True, capture_output=True, timeout=60)

    def test_the_printed_fence_is_what_ci_accepts_at_this_head(self):
        self.write(".gitignore", "ignored/\n")
        head = self.change("a", "b")
        self.write("ignored/log")                                    # an ignored file leaves the tree clean
        table = {"fake-b": fake("pass 5", area="b"), "fake-a": fake("pass 3", area="a")}
        code, out, err = self.run_checks(table)
        receipts = [dict(check=name, command=table[name]["command"], cwd="cli", head=head, status="passed",
                         passed=passed, platform=checks.host_platform()) for name, passed in (("fake-a", 3), ("fake-b", 5))]
        self.assertEqual(code, 0, err)
        self.assertEqual(out, "```harness-local-checks\n" + json.dumps(receipts, indent=2) + "\n```\n")
        self.assertIn("3 passed", err)                               # a check's output streams to stderr
        event = dict(pull_request=dict(head=dict(sha=head)))
        body = "What changed\n\n" + out
        with mock.patch.dict(checks.CHECKS, table, clear=True):
            self.assertEqual(checks.check(plan(["area/a/1", "area/b/1"], head=head, local_checks=["fake-a", "fake-b"]),
                                          event, lambda: (body, page(body))), receipts)

    def test_a_dirty_tree_is_refused_before_anything_runs(self):
        self.change("a")
        for dirty in ("staged", "unstaged", "untracked"):
            with self.subTest(dirty=dirty):
                self.git("reset", "-q", "--hard"), self.git("clean", "-qfd")
                (self.root / ("new.txt" if dirty == "untracked" else "README.md")).write_text("changed\n")
                if dirty == "staged":
                    self.git("add", "README.md")
                code, out, err = self.run_checks({"fake-a": fake(f'mark "{self.marker}"')})
                self.assertEqual((code, out, err), (1, "", "Local checks not run: the tree has uncommitted changes.\n"))
                self.assertFalse(self.marker.exists())

    def test_the_checks_are_the_ones_the_paths_since_the_base_need(self):
        first = self.change("a")
        (self.root / "area/a/1").unlink(), self.write("area/c/1"), self.write("area/b/1"), self.commit()
        table = {f"fake-{area}": fake("pass 1", area=area) for area in "abcd"}
        names = lambda result: [r["check"] for r in json.loads(checks.fence_blocks(result[1])[0])]
        self.assertEqual(names(self.run_checks(table, base=first)), ["fake-a", "fake-b", "fake-c"])  # a move counts twice
        self.assertEqual(names(self.run_checks(table)), ["fake-b", "fake-c"])

    def test_no_required_check_prints_nothing_and_passes(self):
        self.write("docs/guide.md"), self.commit()
        self.assertEqual(self.run_checks({"fake-a": fake("fail")}), (0, "", "No local check is required.\n"))

    def test_every_failed_check_is_named_and_no_fence_is_printed(self):
        self.change("a", "b", "c", "d")
        code, out, err = self.run_checks({"fake-a": fake("fail", area="a"), "fake-b": fake(f'mark "{self.marker}"', area="b"),
                                          "fake-c": fake("nocount", area="c"), "fake-d": fake("skipped", area="d")})
        self.assertEqual((code, out), (1, ""))
        self.assertTrue(self.marker.exists())                        # a later check runs after one fails
        self.assertTrue(err.endswith("fake-a failed: exit 1\nfake-c failed: no passed count\nfake-d failed: no passed count\n"))

    def test_a_check_for_another_platform_is_refused_before_anything_runs(self):
        self.change("a", "b")
        host = checks.host_platform()
        other = "linux" if host == "macos" else "macos"
        table = {"fake-a": fake(f'mark "{self.marker}"', area="a"), "fake-b": fake("pass 1", platform=other, area="b")}
        self.assertEqual(self.run_checks(table), (1, "", f"Local checks not run: fake-b needs {other}; this is {host}.\n"))
        with mock.patch.object(checks, "host_platform", return_value=None):
            self.assertEqual(self.run_checks(table), (1, "", "Local checks not run: this is not macOS, Linux or Windows.\n"))
        self.assertFalse(self.marker.exists())

    def test_the_core_check_is_refused_on_linux_before_anything_runs(self):
        self.write("cli/src/core/api.ts"), self.commit()
        with mock.patch.object(checks, "host_platform", return_value="linux"):
            out, err = io.StringIO(), io.StringIO()
            code = checks.run(self.root, self.base, out, err)
        self.assertEqual((code, out.getvalue(), err.getvalue()),
                         (1, "", "Local checks not run: cli-core needs macos; this is linux.\n"))

    # A Node first on PATH outside the CLI's engines range ran test:core, where specs fail on every run (#5170, #5188).
    def test_the_cli_checks_are_refused_on_a_node_they_do_not_run_on(self):
        self.change("a")
        node = self.node_bin / "node"
        refusal = ("Local checks not run: node {} at {} is not Node >=22.15.0 <27 (cli/package.json engines.node),"
                   " which the CLI's checks run on; put the pinned Node's bin first on PATH.\n")
        for printed, named in (("v27.0.0", "v27.0.0"), ("v22.14.0", "v22.14.0"), ("v21.7.3", "v21.7.3"),
                               ("v20.19.6", "v20.19.6"), ("", "with no version"), ("v24", "v24"),
                               ("v24.22.2-rc.1", "v24.22.2-rc.1")):
            with self.subTest(printed=printed):
                self.node(printed)
                self.assertEqual(self.run_checks({"fake-a": fake(f'mark "{self.marker}"')}),
                                 (1, "", refusal.format(named, node)))
        self.assertFalse(self.marker.exists())
        for version in ("v22.15.0", "v22.23.5", "v24.22.2", "v26.8.1"):
            with self.subTest(version=version):
                self.node(version)
                code, out, err = self.run_checks({"fake-a": fake("pass 2")})
                self.assertEqual((code, json.loads(checks.fence_blocks(out)[0])[0]["passed"]), (0, 2), err)

    # A Node that prints bytes which are not UTF-8 is refused like any other junk, not a traceback.
    def test_a_node_printing_bytes_that_are_not_utf8_is_refused(self):
        self.change("a")
        node = self.node_bin / "node"
        node.write_text(f"#!{sys.executable} -I\nimport sys\nsys.stdout.buffer.write(b'v24.22.2\\xff\\n')\n")
        self.assertEqual(self.run_checks({"fake-a": fake(f'mark "{self.marker}"')}),
                         (1, "", f"Local checks not run: node v24.22.2� at {node} is not Node >=22.15.0 <27"
                                 " (cli/package.json engines.node), which the CLI's checks run on; put the pinned"
                                 " Node's bin first on PATH.\n"))
        self.assertFalse(self.marker.exists())

    # An engines range the guard cannot read refuses the CLI's checks before anything runs: it never guesses a Node.
    def test_the_cli_checks_are_refused_when_the_engines_range_cannot_be_read(self):
        self.change("a")
        with mock.patch.object(checks, "cli_engines", return_value=">=22.15.0"):
            self.assertEqual(self.run_checks({"fake-a": fake(f'mark "{self.marker}"')}),
                             (1, "", "Local checks not run: cli/package.json engines.node '>=22.15.0' is not of the form"
                                     " '>=A.B.C <N'.\n"))
        self.assertFalse(self.marker.exists())

    def test_the_cli_checks_are_refused_without_node(self):
        self.change("a")
        tools = self.marker.parent / "git-only"
        tools.mkdir()
        (tools / "git").symlink_to(shutil.which("git"))
        with mock.patch.dict(os.environ, PATH=str(tools)):
            self.assertEqual(self.run_checks({"fake-a": fake(f'mark "{self.marker}"')}),
                             (1, "", "Local checks not run: the CLI's checks need node on PATH; put the pinned Node's"
                                     " bin first on PATH.\n"))
        self.assertFalse(self.marker.exists())

    def test_a_check_outside_the_cli_runs_on_any_node(self):
        self.change("a")
        self.node("v26.8.1")
        outside = dict(fake("pass 3"), command=f'"{sys.executable}" cli/fake.py pass 3', cwd=".")
        code, out, err = self.run_checks({"fake-a": outside})
        self.assertEqual((code, json.loads(checks.fence_blocks(out)[0])[0]["passed"]), (0, 3), err)

    def test_a_run_that_moves_head_or_dirties_the_tree_is_void(self):
        self.change("a")
        for mode in ("move", "litter"):
            with self.subTest(mode=mode):
                code, out, err = self.run_checks({"fake-a": fake(mode)})
                self.assertEqual((code, out), (1, ""))
                self.assertTrue(err.endswith("Local checks void: HEAD or the tree changed during the run.\n"))
                self.git("clean", "-qfd")

    # The child holds the check's stdout, so run() returns only once the whole group is dead. Asking the process table
    # instead would be flaky: a killed orphan stays a zombie until init reaps it.
    # fake-b stands for the Desktop suite, whose Flutter run is in a session of its own: only a Ctrl+C first lets it stop
    # that run, which holds the pipe here, before the group is killed.
    # fake-c ignores Ctrl+C: the kill after the grace ends it.
    def test_a_check_past_its_limit_is_killed_with_its_children_and_named(self):
        self.change("a", "b", "c", "d")
        started = time.monotonic()
        with mock.patch.object(checks, "RUN_SECONDS", 3), mock.patch.object(checks, "STOP_SECONDS", 1):
            code, out, err = self.run_checks({"fake-a": fake("hang", area="a"), "fake-b": fake("nest", area="b"),
                                              "fake-c": fake("deaf", area="c"),
                                              "fake-d": fake(f'mark "{self.marker}"', area="d")})
        self.assertEqual((code, out), (1, ""))
        self.assertTrue(err.endswith("fake-a failed: timed out\nfake-b failed: timed out\nfake-c failed: timed out\n"))
        self.assertTrue(self.marker.exists())
        self.assertLess(time.monotonic() - started, 40)

    # A check runs in a group of its own, out of the terminal's reach, so --run stops it when it is stopped itself. Ctrl+C
    # left the check running and Python waiting out the hour's timer before it exited.
    def test_an_interrupted_run_stops_its_check_and_leaves_no_timer(self):
        self.change("a")
        held = self.held_outputs()

        def interrupt():
            raise KeyboardInterrupt

        with mock.patch.object(checks, "RUN_SECONDS", 30), self.assertRaises(KeyboardInterrupt):
            self.run_checks({"fake-a": fake("nest")}, err=StopsOnStart(interrupt))
        self.assertEqual([t for t in threading.enumerate() if isinstance(t, threading.Timer)], [])
        self.assertEqual(len(held), 1)
        self.assertAllDead(held)

    # A second Ctrl+C while the check has its grace to stop is what a person waiting does. It skipped the kill, so a
    # check that ignores Ctrl+C ran on alone.
    def test_a_second_interrupt_during_the_grace_still_kills_the_check(self):
        self.change("a")
        held = self.held_outputs()
        stopping = threading.Event()
        wait = subprocess.Popen.wait

        def impatient(process, timeout=None):
            if stopping.is_set() and timeout is not None and "fake.py" in str(process.args):
                raise KeyboardInterrupt
            return wait(process, timeout)

        def interrupt():
            stopping.set()
            raise KeyboardInterrupt

        with mock.patch.object(subprocess.Popen, "wait", impatient), mock.patch.object(checks, "RUN_SECONDS", 30), \
                mock.patch.object(checks, "STOP_SECONDS", 30), self.assertRaises(KeyboardInterrupt):
            self.run_checks({"fake-a": fake("deaf")}, err=StopsOnStart(interrupt))
        self.assertEqual(len(held), 1)
        self.assertAllDead(held)

    # A SIGTERM (or a closed terminal's SIGHUP) killed --run at once and left its check running, with no limit.
    def test_a_terminated_run_stops_its_check(self):
        self.change("a")
        held = self.held_outputs()

        def default(signum, frame):
            raise AssertionError("SIGTERM kills --run and leaves its check running")

        self.addCleanup(signal.signal, signal.SIGTERM, signal.signal(signal.SIGTERM, default))
        stdout = io.TextIOWrapper(io.BytesIO(), encoding="utf-8")
        with mock.patch.object(checks, "RUN_SECONDS", 30):
            code = self.main_run({"fake-a": fake("hang")}, stdout,
                                 StopsOnStart(lambda: signal.raise_signal(signal.SIGTERM)))
        self.assertEqual(code, 128 + signal.SIGTERM)
        self.assertEqual([t for t in threading.enumerate() if isinstance(t, threading.Timer)], [])
        self.assertEqual(len(held), 1)
        self.assertAllDead(held)

    # A shared machine's bound (docs/joining.md, Limits) reaches every check --run starts, as its PATH does: the suites
    # read it where they choose their workers (cli/src/testing/suiteWorkers.ts, scripts/test-desktop.py), and the
    # receipt keeps the check's own command, the bound changing only how many workers run it.
    def test_run_hands_every_check_the_shared_machines_bound(self):
        self.change("a", "b")
        a, b = self.marker.with_name("a"), self.marker.with_name("b")
        table = {"fake-a": fake(f'bound "{a}"', area="a"), "fake-b": fake(f'bound "{b}"', area="b")}
        with mock.patch.dict(os.environ, {"HARNESS_TEST_WORKERS": "4"}):
            code, out, _ = self.run_checks(table)
        self.assertEqual((code, a.read_text(), b.read_text()), (0, "4", "4"))
        self.assertEqual([r["command"] for r in json.loads(checks.fence_blocks(out)[0])],
                         [table["fake-a"]["command"], table["fake-b"]["command"]])

    def test_the_count_survives_a_long_report_after_the_summary(self):
        self.change("a")
        code, out, err = self.run_checks({"fake-a": fake("long")})
        self.assertEqual((code, json.loads(checks.fence_blocks(out)[0])[0]["passed"]), (0, 4))
        self.assertGreater(len(err), 200000)                         # all of it streamed

    def test_a_command_validation_would_refuse_never_becomes_a_fence(self):
        self.change("a")
        out = io.StringIO()
        narrowed = lambda name: checks.CHECKS[name]["command"] + " -t one"
        with mock.patch.dict(checks.CHECKS, {"fake-a": fake("pass 3")}, clear=True), \
                mock.patch.object(checks, "run_command", narrowed), self.assertRaisesRegex(ValueError, "receipts: fake-a"):
            checks.run(self.root, self.base, out, io.StringIO())
        self.assertEqual(out.getvalue(), "")

    # Windows writes "\n" on a text stdout as "\r\n", so main() sets the line end itself: the fence ends its lines in
    # "\n", as fence_blocks reads them, on every platform. This stream does on every platform what a Windows stdout does.
    def test_the_fence_on_stdout_ends_its_lines_as_ci_reads_them(self):
        self.change("a")
        raw = io.BytesIO()
        stdout = io.TextIOWrapper(raw, encoding="utf-8", newline="\r\n")
        self.assertEqual(self.main_run({"fake-a": fake("pass 3")}, stdout, io.StringIO()), 0)
        stdout.flush()
        self.assertNotIn(b"\r", raw.getvalue())
        self.assertEqual(len(checks.fence_blocks(raw.getvalue().decode())), 1)

    # The pty host's half of test:terminal-contract skips itself unless HARNESS_PTY_BIN names a host, and the tmux half
    # passes alone: cli-pty builds this head's host and names it, and a failed build is a failed check. The fakes do what
    # cargo and the contract do: cargo puts the host in --target-dir, and the contract runs on it or skips its half.
    def test_the_pty_check_runs_the_contract_on_the_host_it_builds_from_this_head(self):
        tools = self.marker.parent / "bin"
        tools.mkdir()
        for name, body in (("cargo", PTY_CARGO), ("npm", PTY_NPM)):
            (tools / name).write_text(f"#!{sys.executable} -I\n{body}")
            (tools / name).chmod(0o755)
        self.write(".gitignore", "target/\n")
        self.write("pty/Cargo.toml")
        head = self.commit()
        for build, expected in (("ok", 0), ("broken", 1)):
            with self.subTest(build=build), mock.patch.object(checks, "host_platform", return_value="macos"), \
                    mock.patch.dict(os.environ, PATH=f"{tools}{os.pathsep}{os.environ['PATH']}", PTY_BUILD=build):
                os.environ.pop("HARNESS_PTY_BIN", None)
                out, err = io.StringIO(), io.StringIO()
                code = checks.run(self.root, self.base, out, err)
                self.assertEqual(code, expected, err.getvalue())
                if build == "ok":
                    self.assertEqual([(r["check"], r["head"], r["passed"]) for r in json.loads(checks.fence_blocks(
                        out.getvalue())[0])], [("cli-pty", head, 8)])
                else:
                    self.assertEqual(out.getvalue(), "")
                    self.assertIn("cli-pty failed: exit 101", err.getvalue())

    def test_the_command_line_runs_from_any_folder_and_refuses_what_git_cannot_compare(self):
        self.write("docs/guide.md"), self.commit()
        result = self.cli("--run", "--base", self.base, cwd=self.root / "docs")
        self.assertEqual((result.returncode, result.stdout, result.stderr), (0, "", "No local check is required.\n"))
        refused = "Local checks not run: git cannot compare the base with HEAD; fetch it or pass --base REF.\n"
        for args in (["--base=no-such-ref"], ["--base=--output=leak"], []):   # [] is origin/main, which is not here
            result = self.cli("--run", *args)
            self.assertEqual((result.returncode, result.stdout, result.stderr), (1, "", refused))
        self.assertEqual(list(self.root.glob("leak*")), [])
        result = self.cli("--run", cwd=self.marker.parent)
        self.assertEqual((result.returncode, result.stdout, result.stderr),
                         (1, "", "Local checks not run: this is not a git repository.\n"))
        self.assertEqual(self.cli("--run", "--list", "x").returncode, 2)
        self.assertEqual(json.loads(self.cli("--list", "cli/src/core/api.ts").stdout),
                         {"cli-core": dict(command="npm run test:core", cwd="cli", platform="macos")})


BASELINE = "cli/coverage-baseline.core.json"
GAP = dict(statements=2, branches=2, functions=1, lines=2)


def baseline(entries):
    """A baseline file as the repository keeps it: one entry a line, keys sorted."""
    return "{\n" + ",\n".join(f"  {json.dumps(key)}: {json.dumps(gap)}" for key, gap in sorted(entries.items())) + "\n}\n"


# The baseline holds uncovered counts and only shrinks: --run compares HEAD's with the base's before any check runs.
class BaselineGrowthTests(GitFixture, FakeNode, unittest.TestCase):
    def setUp(self):
        super().setUp()
        self.write("cli/fake.py", FAKE)
        self.write(BASELINE, baseline({"lib/a.ts": GAP, "lib/c.ts": GAP}))
        self.base = self.commit()
        outside = tempfile.TemporaryDirectory()
        self.addCleanup(outside.cleanup)
        self.marker = Path(outside.name) / "marker"
        self.put_node_first(Path(outside.name) / "node-bin")
        self.table = {"cli-core": dict(fake(f'mark "{self.marker}"'), paths=(BASELINE,))}

    def run_with(self, entries=None, text=None, base=None):
        self.write(BASELINE, text if text is not None else baseline(entries))
        self.commit()
        out, err = io.StringIO(), io.StringIO()
        with mock.patch.dict(checks.CHECKS, self.table, clear=True):
            code = checks.run(self.root, base or self.base, out, err)
        return code, out.getvalue(), err.getvalue()

    def assertRefused(self, result, items):
        self.assertEqual(result, (1, "", f"Local checks not run: {BASELINE} grew against {self.base}: {items};"
                                         " the baseline only shrinks.\n"))
        self.assertFalse(self.marker.exists())

    def test_the_script_names_the_baseline_cli_core_maps(self):
        self.assertEqual(checks.BASELINE, BASELINE)
        self.assertEqual(checks.required_checks([BASELINE]), ["cli-core"])

    def test_a_new_key_is_refused_and_nothing_runs(self):
        self.assertRefused(self.run_with({"lib/a.ts": GAP, "lib/b.ts": GAP, "lib/c.ts": GAP}), "lib/b.ts is new")

    def test_a_renamed_key_is_a_new_key(self):
        self.assertRefused(self.run_with({"lib/c.ts": GAP, "lib/z.ts": GAP}), "lib/z.ts is new")

    def test_a_raised_count_is_refused_even_when_another_is_lowered(self):
        self.assertRefused(self.run_with({"lib/a.ts": dict(GAP, statements=1, lines=3), "lib/c.ts": GAP}),
                           "lib/a.ts lines 2 → 3")

    def test_every_growth_is_named(self):
        self.assertRefused(self.run_with({"lib/a.ts": dict(GAP, branches=3, functions=4), "lib/b.ts": GAP,
                                          "lib/c.ts": GAP}),
                           "lib/a.ts branches 2 → 3, lib/a.ts functions 1 → 4, lib/b.ts is new")

    def test_a_deleted_key_and_a_lowered_count_run_the_check(self):
        code, out, err = self.run_with({"lib/a.ts": dict(GAP, lines=0)})
        self.assertEqual(code, 0, err)
        self.assertTrue(self.marker.exists())
        self.assertEqual(len(checks.fence_blocks(out)), 1)

    def test_a_base_without_the_file_notes_it_and_runs(self):
        self.git("rm", "-q", BASELINE)
        self.base = self.commit()
        code, out, err = self.run_with({"lib/a.ts": GAP})
        self.assertEqual(code, 0, err)
        self.assertTrue(err.startswith(f"{BASELINE} is new against {self.base}.\n"))
        self.assertTrue(self.marker.exists())

    def test_head_without_the_file_has_nothing_to_compare(self):
        self.git("rm", "-q", BASELINE)
        self.commit()
        self.assertEqual(checks.baseline_growth(self.root, self.base), [])

    def test_the_growth_is_measured_from_where_the_branch_left_the_base(self):
        # The base lowers an entry after the branch left it: the branch did not raise it, so nothing grew.
        self.git("checkout", "-qb", "base")
        self.write(BASELINE, baseline({"lib/a.ts": dict(GAP, lines=1), "lib/c.ts": GAP}))
        self.commit()
        self.git("checkout", "-q", "-")
        self.write("cli/other.txt")
        self.commit()
        self.assertEqual(checks.baseline_growth(self.root, "base"), [])

    def test_a_base_git_cannot_reach_is_refused_with_the_fetch_sentence(self):
        code, out, err = self.run_with({"lib/a.ts": GAP, "lib/b.ts": GAP}, base="no-such-ref")
        self.assertEqual((code, out, err), (1, "", "Local checks not run: git cannot compare the base with HEAD;"
                                                   " fetch it or pass --base REF.\n"))
        self.assertFalse(self.marker.exists())
        for base in ("no-such-ref", "--output=leak"):
            with self.subTest(base=base), self.assertRaisesRegex(ValueError, "^git cannot compare the base with HEAD;"
                                                                              " fetch it or pass --base REF$"):
                checks.baseline_growth(self.root, base)
        self.assertEqual(list(self.root.glob("leak*")), [])

    def test_a_file_that_is_not_an_object_of_counts_is_refused_with_a_sentence(self):
        bad = ("not json", "[]", '{"lib/a.ts": []}', '{"lib/a.ts": {"statements": 2, "branches": 2, "functions": 1}}',
               '{"lib/a.ts": {"statements": 2, "branches": 2, "functions": 1, "lines": 2, "extra": 0}}',
               '{"lib/a.ts": {"statements": -1, "branches": 2, "functions": 1, "lines": 2}}',
               '{"lib/a.ts": {"statements": 1.5, "branches": 2, "functions": 1, "lines": 2}}',
               '{"lib/a.ts": {"statements": true, "branches": 2, "functions": 1, "lines": 2}}', "[" * 100000)
        for text in bad:
            with self.subTest(text=text[:40]):
                self.git("reset", "-q", "--hard", self.base)
                code, out, err = self.run_with(text=text)
                self.assertEqual((code, out, err), (1, "", f"Local checks not run: {BASELINE} at HEAD is not"
                                                           " an object of uncovered counts.\n"))
                self.assertFalse(self.marker.exists())
        # The base's file is read the same way.
        self.git("reset", "-q", "--hard", self.base)
        self.write(BASELINE, "not json")
        broken = self.commit()
        self.assertEqual(self.run_with({"lib/a.ts": GAP}, base=broken),
                         (1, "", f"Local checks not run: {BASELINE} at {broken} is not an object of uncovered"
                                 " counts.\n"))
        with self.assertRaisesRegex(ValueError, f"^{re.escape(BASELINE)} at {broken} is not an object of"
                                                " uncovered counts$"):
            checks.baseline_growth(self.root, broken)

    def test_the_command_line_refuses_a_broken_file_without_a_traceback(self):
        self.write(BASELINE, "not json")
        self.commit()
        result = subprocess.run([sys.executable, "-I", SCRIPTS / "local-checks.py", "--run", "--base", self.base],
                                cwd=self.root, text=True, capture_output=True, timeout=60)
        self.assertEqual((result.returncode, result.stdout, result.stderr),
                         (1, "", f"Local checks not run: {BASELINE} at HEAD is not an object of uncovered"
                                 " counts.\n"))


class PullRequestTemplateTests(unittest.TestCase):
    # A body opened from the template and given --run's output must hold one fence: two are refused.
    def test_the_template_names_run_and_carries_no_fence_of_its_own(self):
        template = (SCRIPTS.parent / ".github/pull_request_template.md").read_text(encoding="utf-8")
        self.assertIn("`python3 scripts/local-checks.py --run`", template)
        self.assertNotIn("--list", template)
        self.assertEqual(checks.fence_blocks(template), [])


class ReceiptFenceTests(unittest.TestCase):
    # The rule fence_blocks keeps: the receipt pattern fence_blocks replaced, its info string at column 0, its lines
    # "\n"-ended.
    REFERENCE = re.compile(r"^```harness-local-checks[ \t]*\n(.*?)^```[ \t]*$", re.MULTILINE | re.DOTALL)
    OPEN = "```harness-local-checks"
    EDGES = ("", OPEN, OPEN + "\n", "x\n" + OPEN, OPEN + "\n```", OPEN + "\n```\n", OPEN + "\nx\n```",
             OPEN + "\n``` \t", OPEN + "\n``` \t\nx", OPEN + "\n``` x\n", OPEN + "\n````\n", OPEN + "\n```x\n```",
             OPEN + " \t\nx\n```\n", OPEN + "\n\n\nx\n\n```\n", OPEN + "\f\nx\n```\n", OPEN + "\v\nx\n```\n",
             OPEN + "\r\nx\n```\n", OPEN + "\xa0\nx\n```\n", OPEN + " \nx\n```\n",
             OPEN + "\nx\n" + OPEN + "\ny\n```\nz\n```\n", OPEN + "\n" + OPEN + "\n```\n```\n",
             OPEN + "\na\n```\nb\n" + OPEN + "\nc\n```", OPEN + "\na\n```\n" + OPEN + "\nb\n",
             OPEN + "\r\nx\r\n```\r\n", OPEN + "\rx\r```\r", "x\r" + OPEN + "\nx\n```\r\n```\n", OPEN + "\nx\n```\r",
             "`" + OPEN + "\nx\n```\n", OPEN + "\nx\n````\n```\n", " " + OPEN + "\nx\n```\n", OPEN + "\nx\n ```\n",
             OPEN + "X\nx\n```\n", OPEN + "{}\nx\n```\n", "\n" + OPEN + "\n```", "\n\n", OPEN + "\n```\n```\n",
             OPEN.upper() + "\nx\n```\n")

    def test_receipt_fences_are_the_ones_the_fence_rule_names(self):
        for text in self.EDGES:
            self.assertEqual(checks.fence_blocks(text), self.REFERENCE.findall(text), repr(text))
        rng = random.Random(5243)
        parts = ("```", self.OPEN, " ", "\t", "\n", "\n", "\r", "x", "{}", "\f", "\v", "\xa0", " ", "`", self.OPEN.upper())
        for _ in range(2000):
            text = "".join(rng.choice(parts) for _ in range(rng.randrange(40)))
            self.assertEqual(checks.fence_blocks(text), self.REFERENCE.findall(text), repr(text))

    # The process-checks job has three minutes: receipt fences are found in one pass, in time proportional to the body.
    def test_receipt_fences_are_found_in_time_proportional_to_the_body(self):
        event = dict(pull_request=dict(head=dict(sha="a" * 40)))
        shapes = (self.OPEN + "\n", self.OPEN + " \t\n", self.OPEN + "\r\n", self.OPEN + "\n``` x\n")

        def seconds(live):
            shown = page(live)
            start = time.perf_counter()
            with self.assertRaisesRegex(ValueError, "Missing or invalid local check receipts"):
                checks.check(plan(), event, lambda: (live, shown))
            return time.perf_counter() - start

        bodies = [(unit, unit * (65536 // len(unit))) for unit in shapes]
        bodies.append(("lines", self.OPEN + "\n" + "x\n" * ((65536 - len(self.OPEN) - 1) // 2)))
        bodies.append(("ends", "\r" * 65536))
        for name, body in bodies:
            with self.subTest(shape=name):
                self.assertLessEqual(len(body), 65536)
                halves, fulls = [], []
                # Alternated, so a slow moment on the machine falls on both sizes alike.
                for _ in range(3):
                    halves.append(seconds(body[:len(body) // 2]))
                    fulls.append(seconds(body))
                half, full = min(halves), min(fulls)
                self.assertLess(full, 0.13)
                # Below 0.02 s the clock is too coarse for a ratio.
                if half >= 0.02:
                    self.assertLess(full / half, 3)


if __name__ == "__main__":
    unittest.main()
