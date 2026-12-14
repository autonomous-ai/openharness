#!/usr/bin/env python3
"""Require bounded, exact-head local validation attestations in a PR body.

Before pushing the tested commit or marking Ready, run --run from a clean tree
and paste its output, one harness-local-checks JSON fence, into the PR body;
it must match the one the rendered PR page shows. Each entry names check,
command, cwd, head, status (passed), passed (positive test count), and
platform (macos, linux or windows). Validation treats commands as data and
never runs them; --run runs only the CHECKS commands the branch's paths need,
locally, and prints the fence. --list PATH... prints the required checks and
their commands.
"""
import argparse
import codecs
from fnmatch import fnmatchcase
from functools import cache
import html.parser
import http.client
import json
import os
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import threading
import urllib.error
import urllib.parse
import urllib.request


def cli_gate(name, *paths):
    return dict(command=f"npm run test:{name}", cwd="cli", platform=None,
                paths=paths + (f"cli/vitest.{name}.config.ts",))


# What a receipt's command may add to its check's: resource caps change the budget or parallelism, never which
# tests run or their coverage, so narrowed or disabled runs are still refused. Vitest takes a worker cap; the
# Desktop suite takes its total budget in seconds and its worker count (scripts/test-desktop.py).
MAX_WORKERS = r"(?: -- --maxWorkers(?:=| )[1-9][0-9]?)?"
_TIMEOUT, _WORKERS = r"--timeout [1-9][0-9]{2,4}", r"--workers [1-9][0-9]?"
DESKTOP_RESOURCES = rf'(?: ARGS="(?:{_TIMEOUT}(?: {_WORKERS})?|{_WORKERS}(?: {_TIMEOUT})?)")?'


# The core's list and the specs that guard its files: test:core runs and measures what they name, so a change to either
# list or to a path in one needs cli-core (core_files).
CORE_LISTS = ("cli/src/architecture.coreFiles.txt", "cli/src/architecture.coreSpecs.txt")
# The uncovered counts test:core lets each listed file under 100% keep. It only shrinks (baseline_growth).
BASELINE = "cli/coverage-baseline.core.json"
METRICS = ("statements", "branches", "functions", "lines")


# Keep coverage inputs aligned with cli/package.json and the coverage include
# lists in cli/vitest.*.config.ts. Directory patterns also cover new files/tests;
# cli-core also takes every path the core's lists name (required_checks). Its
# baseline is measured on macOS, so it takes a macOS receipt only.
CHECKS = {
    "cli-core": dict(cli_gate("core", "cli/src/core/*", "cli/src/services/*", *CORE_LISTS,
                              BASELINE, "cli/src/testing/coreGate*"), platform="macos"),
    "cli-harnessd": cli_gate("harnessd", "cli/src/harnessd/*"),
    "cli-orchestrator": cli_gate("orchestrator", "cli/src/orchestrator/*"),
    "cli-sharing": cli_gate("sharing", "cli/src/sharing/*"),
    "cli-resume": cli_gate("resume", *(f"cli/src/lib/{name}*.ts" for name in (
        "conversationIdentity", "captureResumeIdentity", "resumeStoppedAgent", "resumeAgentService",
        "stoppedAgents", "stopAgentService", "controlTranscript", "sessionRepair"))),
    "cli-remote-viewers": cli_gate("remote-viewers", "cli/vitest.viewer.config.ts",
        *(f"cli/src/lib/{name}*.ts" for name in ("viewerFrames", "viewerWire", "viewerForwarder",
                                               "remoteViewerProxy", "remoteViewerRelay"))),
    "cli-portability": cli_gate("portability", "cli/src/dsh/*.ts", "cli/src/backendSocket.dsh.spec.ts",
        "cli/src/backendSocket.models.spec.ts", *(f"cli/src/lib/{name}*.ts" for name in (
            "newAgentModel", "launchOverrides", "createAgentPane", "registry"))),
    "cli-local-models": cli_gate("local-models", "cli/src/dsh/builtins*.ts", "cli/src/lib/localModels*.ts",
                                 "cli/src/lib/gridFleetRpc*.ts"),
    "cli-serial": dict(command="npx vitest run src/cable/serial.real.spec.ts --maxWorkers=1", cwd="cli", platform="macos",
                       paths=("cli/src/cable/serial*.ts", "cli/src/cable/windowsSerial*.ts", "cli/src/cable/__fixtures__/serial*")),
    # The pty host's half of the contract runs only on a host HARNESS_PTY_BIN names: this head's, built here.
    "cli-pty": dict(command="cargo build --locked --manifest-path ../pty/Cargo.toml --target-dir ../pty/target"
                            ' && HARNESS_PTY_BIN="$PWD/../pty/target/debug/harness-pty" npm run test:terminal-contract',
                    cwd="cli", platform="macos",
                    paths=("cli/src/lib/ptyHost*", "cli/src/lib/tmuxBackend*", "cli/src/lib/terminalBackend*",
                           "pty/*", "term/*", "tui/vendor/*")),
    "cli-shell": dict(command="RUN_REAL_TMUX_DISCOVERY=1 npx vitest run src/lib/engineShellStartup.spec.ts --maxWorkers=1",
                      cwd="cli", platform="macos", paths=("cli/src/lib/engineLaunch*.ts", "cli/src/lib/engineShellStartup*.ts",
                                                         "cli/src/lib/engineShell*.ts", "cli/src/lib/zsh*.ts",
                                                         "cli/src/lib/loginShellEnv*.ts", "cli/src/lib/userShell*.ts",
                                                         "cli/src/lib/shellQuote*.ts")),
    "desktop-macos": dict(command="make desktop-test", cwd=".", platform="macos", resources=DESKTOP_RESOURCES,
                          paths=("desktop/macos/*", "desktop/lib/*/mac_*.dart", "desktop/lib/*/macos*.dart",
                                 "desktop/test/macos*.dart", "desktop/pubspec.yaml", "desktop/pubspec.lock")),
    # The app's real AppKit window code, built with its native check files (desktop/tool/check_native_window.sh). No
    # gate ran them, so they stopped compiling unseen (#5386). Its inputs count too: the assets the title bar draws,
    # and the Dart keymap and status fixtures the checks read (a Dart shortcut change outdated one unseen).
    "desktop-macos-native": dict(command="bash desktop/tool/check_native_window.sh", cwd=".", platform="macos",
                                 paths=("desktop/macos/*", "desktop/tool/*.swift", "desktop/tool/check_native_window.sh",
                                        "desktop/tool/check_keymap_native.sh", "desktop/assets/*",
                                        "desktop/lib/shortcuts/*", "desktop/test/keymap_native_test.dart",
                                        "desktop/test/workspace_status_test.dart")),
}
CLI_SHARED = ("cli/package.json", "cli/package-lock.json", "cli/vitest.config.ts", "cli/vitest.setup.ts",
              "cli/vitest.tmpdir.ts", "cli/src/__fixtures__/vitestRun.ts", "cli/tsconfig*.json", "cli/.node-version", "cli/.nvmrc")


def fence_blocks(text):
    """The text of each harness-local-checks fence in text, found in one pass, in time proportional to the text. A
    fence opens on a line of "```" and RECEIPT_LANG and a "\\n", and closes at the next line of "```"; the text between
    keeps each line's "\\n". Only "\\n" ends a line here (github_lines makes the others "\\n"), and CommonMark trims
    only spaces and tabs after a fence's backticks or info string: GitHub reads another space, as "\\xa0", as part of
    the line."""
    opener, lines = "```" + RECEIPT_LANG, text.split("\n")
    blocks, start = [], None
    for index, line in enumerate(lines):
        if start is None:
            # The last line has no "\n" after it, so it opens nothing.
            if index < len(lines) - 1 and line.startswith(opener) and not line[len(opener):].strip(" \t"):
                start = index + 1
        elif line.startswith("```") and not line[3:].strip(" \t"):
            blocks.append("".join(inner + "\n" for inner in lines[start:index]))
            start = None
    return blocks


# --run gives each check 65 minutes: the Desktop suite's own hour (run_command), which starts later, and five minutes
# to stop Flutter and write its receipt naming what it never reached. A check it stops gets STOP_SECONDS to end after
# its Ctrl+C before it is killed. Vitest prints its coverage table after its summary (about 30 KB for test:core), so
# the tail kept for the count is far longer than that report.
RUN_SECONDS = 3900
STOP_SECONDS = 10
TAIL_BYTES = 1 << 20
ANSI = re.compile(r"\x1b\[[0-9;]*m")
# The CLI's Node range is cli/package.json's engines.node, the one place it is declared (#5188): the CLI's checks run on
# any release inside it, and a Node outside it is refused (#5170: one there failed test:core specs CI passes). CI tests
# one Node of the range (ci.yml CLI_NODE_VERSION), not all of it. The released CLI's launcher runs the pinned managed
# runtime, so it needs no range check of its own; the installers check a Node they take from PATH against this range.
# [0-9], not \d, which also matches other scripts' digits.
ENGINES = "cli/package.json"
ENGINES_RANGE = re.compile(r">=([0-9]+)\.([0-9]+)\.([0-9]+) <([0-9]+)")
NODE_RELEASE = re.compile(r"v([0-9]+)\.([0-9]+)\.([0-9]+)")


def engines_range(engines):
    """The lowest release and the first major refused of an engines.node range of the plain ">=A.B.C <N" form. A range
    of any other form fails closed: a ValueError, never a guess."""
    match = ENGINES_RANGE.fullmatch(engines) if isinstance(engines, str) else None
    if not match or int(match[4]) <= int(match[1]):
        raise ValueError(f"{ENGINES} engines.node {engines!r} is not of the form '>=A.B.C <N'")
    return tuple(map(int, match.groups()[:3])), int(match[4])


def node_in_range(version, engines):
    """Whether `node --version` printed a plain release inside engines (engines_range), its floor's minor and patch
    included."""
    lowest, below = engines_range(engines)
    release = NODE_RELEASE.fullmatch(version)
    return bool(release) and tuple(map(int, release.groups())) >= lowest and int(release[1]) < below


@cache
def cli_engines():
    """cli/package.json's engines.node, or None. Read beside this script on first use, never at import (core_files)."""
    try:
        engines = json.loads((Path(__file__).resolve().parents[1] / ENGINES).read_text(encoding="utf-8"))["engines"]
        return engines["node"] if isinstance(engines, dict) else None
    except (OSError, ValueError, KeyError, TypeError):
        return None


def path_entries(text):
    """A path list's entries, as cli/src/testing/coreGate.ts's readPathList reads them: every non-empty line that is
    not a "#" comment, in file order. splitlines drops the "\\r" a Windows checkout adds."""
    return tuple(line for line in text.splitlines() if line and not line.startswith("#"))


def core_paths(texts):
    """cli/src/<path> for every entry of both core lists, given as {CORE_LISTS name: text}."""
    return frozenset(f"cli/src/{path}" for name in CORE_LISTS for path in path_entries(texts[name]))


@cache
def core_files():
    """The core lists beside this script, read on first use, never at import: make merge-pr loads main's copy alone in
    a temporary folder and passes required_checks the head's lists instead."""
    root = Path(__file__).resolve().parents[1]
    return core_paths({name: (root / name).read_text(encoding="utf-8") for name in CORE_LISTS})


def required_checks(paths, core=None):
    """The checks [paths] need. [core] is the core lists' paths (core_paths); by default the lists beside this
    script."""
    selected = set()
    for path in paths:
        if not isinstance(path, str) or not path or path.startswith("/") or ".." in path.split("/"):
            raise ValueError("invalid local check input path")
        selected.update(name for name, check in CHECKS.items() if any(fnmatchcase(path, p) for p in check["paths"]))
        # A set lookup: the lists name literal paths, and a diff can hold thousands.
        if path in (core_files() if core is None else core):
            selected.add("cli-core")
        if any(fnmatchcase(path, p) for p in CLI_SHARED):
            selected.update(name for name in CHECKS if name.startswith("cli-"))
    return sorted(selected)


def planned_checks(plan):
    required = required_checks(plan.get("paths", [])) if plan.get("event") == "pull_request" else []
    if plan.get("local_checks", []) != required:
        raise ValueError("CI plan has incomplete local check coverage")
    return required


def missing(reasons):
    """The refusal for {check: reason}. Only known check names and fixed reasons are printed, never arbitrary PR
    content."""
    return ValueError("Missing or invalid local check receipts: "
                      + ", ".join(f"{name} ({reason})" for name, reason in reasons.items())
                      + ". Run python3 scripts/local-checks.py --run on the tested commit and paste its output"
                      + " into the PR body.")


# An unknown check's name is PR text: a refusal never names it, and its one line does only when it is plain.
PLAIN_CHECK = re.compile(r"[a-z0-9-]{1,64}")


# What --run prints for each check, and all a receipt may hold.
RECEIPT_KEYS = ("check", "command", "cwd", "head", "status", "passed", "platform")


def validate_receipts(head, names, receipts):
    """The receipts for every check in [names] at [head], in that order."""
    if not names:
        return []
    if not (isinstance(head, str) and re.fullmatch(r"[0-9a-f]{40}", head)):
        raise ValueError("invalid local check head")
    required = sorted(set(names))
    if receipts is None:
        raise missing(dict.fromkeys(required, "missing"))
    if not isinstance(receipts, list) or len(receipts) > 32:
        raise missing(dict.fromkeys(required, "malformed"))
    found, refused = {}, {}
    for item in receipts:
        if not isinstance(item, dict) or not isinstance(item.get("check"), str):
            raise missing(dict.fromkeys(required, "malformed"))
        name = item["check"]
        # A PR that adds a check carries its receipt before main knows the check (#5394). Ignored, it fills nothing.
        if name not in CHECKS:
            named = f"unknown check {name}" if PLAIN_CHECK.fullmatch(name) else "an unknown check"
            print(f"receipt for {named} ignored", file=sys.stderr)
            continue
        if name in found or name in refused:
            found.pop(name, None)
            refused[name] = "duplicate"
            continue
        if set(item) != set(RECEIPT_KEYS) or not isinstance(item["head"], str):
            refused[name] = "malformed"
            continue
        if item["head"] != head:
            refused[name] = "for another head"
            continue
        contract = CHECKS[name]
        command = item.get("command")
        command_ok = isinstance(command, str) and re.fullmatch(
            re.escape(contract["command"]) + contract.get("resources", MAX_WORKERS), command)
        if (item.get("status") != "passed"
                or type(item.get("passed")) is not int or item["passed"] <= 0
                or not command_ok or item.get("cwd") != contract["cwd"]
                or item.get("platform") not in ("macos", "linux", "windows")
                or (contract["platform"] and item["platform"] != contract["platform"])):
            refused[name] = "malformed"
            continue
        found[name] = {key: item[key] for key in RECEIPT_KEYS}
    reasons = {name: refused.get(name, "missing") for name in sorted(set(required) | set(refused)) if name not in found}
    if reasons:
        raise missing(reasons)
    return [found[name] for name in names]


REPOSITORY = re.compile(r"[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+")
PR_BYTES = 1 << 20
PR_SECONDS = 20
# How a PR is read, here and by make merge-pr: the full media type answers body_html, the page a person reads, beside
# body.
PR_HEADERS = {"Accept": "application/vnd.github.full+json", "X-GitHub-Api-Version": "2022-11-28"}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args):
        return None  # the token goes to the URL live_pr_body builds and nowhere else: a redirect is an error


def unreadable(reason):
    return ValueError(f"local check live PR body unreadable: {reason}")


def live_pr_body(event, env):
    """The PR's body as GitHub holds it now, not as the event carried it, and the page GitHub renders from it
    (pr_answer): a receipt pasted after the event passes a rerun of the job. Anything else fails closed with a fixed
    reason: no PR text, no token, and never the event's body instead."""
    number = event.get("pull_request", {}).get("number")
    if type(number) is not int or number <= 0:
        raise unreadable("no pull request number")
    repository, token = env.get("GITHUB_REPOSITORY", ""), env.get("GITHUB_TOKEN", "")
    if not REPOSITORY.fullmatch(repository) or {".", ".."} & set(repository.split("/")):
        raise unreadable("invalid repository")
    if not token:
        raise unreadable("no token")
    api = urllib.parse.urlsplit(env.get("GITHUB_API_URL", ""))
    local = api.scheme == "http" and api.hostname in ("127.0.0.1", "localhost")  # the tests' server, on this machine
    if not (api.scheme == "https" and api.hostname or local) or api.username or api.password or api.query or api.fragment:
        raise unreadable("invalid API URL")
    request = urllib.request.Request(f"{api.geturl().rstrip('/')}/repos/{repository}/pulls/{number}",
                                     headers={"Authorization": f"Bearer {token}", **PR_HEADERS})
    try:
        with urllib.request.build_opener(NoRedirect).open(request, timeout=PR_SECONDS) as response:
            status, data = response.status, response.read(PR_BYTES + 1)
    except urllib.error.HTTPError:
        raise unreadable("GitHub answered with an error") from None
    except (OSError, ValueError, http.client.HTTPException):  # ValueError: http.client's InvalidURL, a bad port
        raise unreadable("GitHub could not be reached") from None
    if status != 200:
        raise unreadable("GitHub answered with an error")
    return pr_answer(data)


def pr_answer(data):
    """The body and rendered page in GitHub's answer (bytes) for a PR read with PR_HEADERS. GitHub's null for a PR with
    no body is "", with no page. Anything else fails closed with a fixed reason, never PR text."""
    if len(data) > PR_BYTES:
        raise unreadable("the answer is over 1 MiB")
    try:
        pull = json.loads(data)
    except (ValueError, RecursionError):
        raise unreadable("the answer is not JSON") from None
    if not isinstance(pull, dict) or not isinstance(pull.get("body", 0), (str, type(None))):
        raise unreadable("the answer has no body")
    if not pull["body"]:
        return "", ""
    if not isinstance(pull.get("body_html"), str):
        raise unreadable("the answer has no rendered body")
    return pull["body"], pull["body_html"]


def github_lines(text):
    """text with each "\\r\\n" and lone "\\r" made "\\n": CommonMark's line endings, the ones GitHub breaks lines on.
    Not splitlines, which also breaks on "\\v", "\\f", "\\x1c" to "\\x1e", "\\x85", U+2028 and U+2029."""
    return re.sub(r"\r\n?", "\n", text)


RECEIPT_LANG = "harness-local-checks"
# HTML's void elements: they hold nothing and have no end tag.
VOID = frozenset(("area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"))
NOT_SHOWN = "The receipt does not match the one the PR page shows"
TOP_LEVEL = {"details": "put the receipt at the top level, not inside <details>",
             "nested": "put the receipt at the top level of the PR body"}


def receipt_like(text):
    """Whether text is JSON a person takes for a receipt: an object with a "check" key, or a list holding one."""
    try:
        value = json.loads(text)
    except (ValueError, RecursionError):
        return False
    return any(isinstance(item, dict) and "check" in item for item in (value if isinstance(value, list) else [value]))


class ShownReceipts(html.parser.HTMLParser):
    """Each receipt-like block a rendered page shows: every <pre> whose lang names a receipt or whose text is
    receipt_like, as (exact, text, place). exact: its lang is RECEIPT_LANG. text: what a person reads there, None unless
    the pre holds only its text, in one <code>, as GitHub renders a receipt's fence. place: None at the page's top
    level, alone or in the snippet div GitHub's pulls API puts around a block; "details" inside a <details>; "nested"
    inside anything else."""

    def __init__(self):
        super().__init__(convert_charrefs=True)
        # open: (tag, kind) for each open element, kind a <pre>'s record, "snippet" or None; opened: how many of each
        # tag are open.
        self.shown, self.open, self.opened, self.pres = [], [], {}, []

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if self.pres:
            pre = self.pres[-1]
            pre["codes"] += tag == "code"
            if tag != "code" or pre["codes"] > 1:
                pre["plain"] = False
        if tag in VOID:
            return
        kind = None
        if tag == "pre":
            top = not self.open or len(self.open) == 1 and self.open[0][1] == "snippet"
            kind = dict(lang=attrs.get("lang") or "", chunks=[], codes=0, plain=True,
                        place=None if top else "details" if self.opened.get("details") else "nested")
            self.pres.append(kind)
        elif tag == "div" and "snippet-clipboard-content" in (attrs.get("class") or "").split():
            kind = "snippet"
        self.open.append((tag, kind))
        self.opened[tag] = self.opened.get(tag, 0) + 1

    def handle_endtag(self, tag):
        # GitHub's page closes each element it opens: an end tag closes its element and any left open inside it.
        while self.opened.get(tag):
            name, kind = self.open.pop()
            self.opened[name] -= 1
            if isinstance(kind, dict):
                self.pres.pop()
                text = "".join(kind["chunks"])
                if kind["lang"].lower().strip().startswith(RECEIPT_LANG) or receipt_like(text):
                    self.shown.append((kind["lang"] == RECEIPT_LANG, text if kind["plain"] else None, kind["place"]))
            if name == tag:
                return

    def handle_data(self, data):
        if self.pres:
            self.pres[-1]["chunks"].append(data)

    def close(self):
        # The page's end closes every element still open, as a browser closes it.
        super().close()
        while self.open:
            self.handle_endtag(self.open[-1][0])


def shown_receipts(page):
    parser = ShownReceipts()
    parser.feed(page)
    parser.close()
    return parser.shown


def unique_keys(pairs):
    """A JSON object's pairs as a dict, refused unless each key comes once, as --run prints it."""
    if len({key for key, _ in pairs}) != len(pairs):
        raise ValueError("each key once")
    return dict(pairs)


JSON_STRING = re.compile(r'"(?:[^"\\]|\\.)*"')
# --run indents with at most 4 spaces, a receipt merged by hand with tabs, and neither leaves an empty line before the
# last line of the JSON.
LAYOUT = re.compile(r"[ \t]{9,}|^[ \t]*\n", re.MULTILINE)


def as_printed(block):
    """block's JSON when it reads as --run prints it: no run of more than 8 spaces or tabs, no empty line before its
    end, each key once and each string as json.dumps writes it. None otherwise."""
    if LAYOUT.search(block.rstrip("\n")):
        return None
    try:
        value = json.loads(block, object_pairs_hook=unique_keys)
    except (ValueError, RecursionError):
        return None
    # In JSON that parses, each '"' outside a string starts one, so JSON_STRING finds every string, and only those.
    return value if all(json.dumps(json.loads(token)) == token for token in JSON_STRING.findall(block)) else None


def check(plan, event, read_body):
    """The receipts the plan requires, from the body and its rendered page read_body() gives; it is called only when
    one is required."""
    required = planned_checks(plan)
    if plan.get("event") != "pull_request":
        return []
    pr = event.get("pull_request", {})
    if pr.get("head", {}).get("sha") != plan.get("head"):
        raise ValueError("local check event differs from planned head")
    if plan.get("draft") is True or not required:
        return []
    return body_receipts(plan["head"], required, *read_body())


def body_receipts(head, required, body, page):
    """The receipts for every check in required at head, from a PR's body and the page GitHub renders from it
    (pr_answer). CI's process checks and make merge-pr read a PR's receipts here alike."""
    # Anything but one fence of JSON in a bounded body is no receipt: validate_receipts names what is missing.
    bounded = isinstance(body, str) and len(body) <= 65536
    # GitHub keeps a body edited on the web with CRLF line ends, and may hold lone CRs; fence_blocks reads only "\n".
    blocks = fence_blocks(github_lines(body)) if bounded else []
    # A person reads the page GitHub renders from the body, not the body: the receipt counts only as that page shows
    # it, plainly and once. It must be the page's only receipt-like block, at its top level, and equal to the fence's
    # text to the character; GitHub ends each line of that block's text with "\n", as fence_blocks does.
    shown = shown_receipts(page) if bounded else []
    if len(blocks) == 1 and [record[:2] for record in shown] == [(True, blocks[0])]:
        if shown[0][2]:
            raise ValueError(f"{missing(dict.fromkeys(required, 'not shown'))} {NOT_SHOWN}: {TOP_LEVEL[shown[0][2]]}.")
    elif len(blocks) == 1 or (shown and not blocks):
        raise ValueError(f"{missing(dict.fromkeys(required, 'not shown'))} {NOT_SHOWN}.")
    if len(blocks) != 1:
        return validate_receipts(head, required, None)
    receipts = as_printed(blocks[0])
    if receipts is None:  # a receipt fence, but not JSON as --run prints it
        raise missing(dict.fromkeys(sorted(set(required)), "malformed"))
    return validate_receipts(head, required, receipts)


def host_platform():
    return {"darwin": "macos", "linux": "linux", "win32": "windows"}.get(sys.platform)


def run_command(name):
    """The command --run runs for CHECKS[name]: its own, and for the Desktop suite the budget the docs give a slower
    Mac. Each suite sizes its own workers (cli/src/testing/suiteWorkers.ts, scripts/test-desktop.py), which a
    --maxWorkers would override; a shared machine's HARNESS_TEST_WORKERS reaches them from --run's environment and only
    lowers that count, so the receipt keeps this command."""
    command = CHECKS[name]["command"]
    return command + ' ARGS="--timeout 3600"' if "resources" in CHECKS[name] else command


def passed_count(name, output):
    """The passed tests in a check's output, 0 when it names none."""
    output = ANSI.sub("", output)
    if "resources" in CHECKS[name]:  # the Desktop suite names the receipt.json that holds its count
        paths = re.findall(r"^(?:passed|passed_after_startup_retry): (.+receipt\.json)\s*$", output, re.MULTILINE)
        try:
            passed = json.loads(Path(paths[-1]).read_text(encoding="utf-8"))["coverage"]["passed"]
        except (IndexError, OSError, ValueError, KeyError, TypeError):
            return 0
        return passed if type(passed) is int and passed > 0 else 0
    # The last summary: a test may print a line like it before Vitest's own.
    counts = re.findall(r"^\s*Tests\s+(?:\d+ failed \| )?(\d+) passed", output, re.MULTILINE)
    return int(counts[-1]) if counts else 0


def git(root, *args):
    """git's output in root, or None when it fails or times out; git's own messages are never printed."""
    try:
        result = subprocess.run(["git", *args], cwd=root, stdin=subprocess.DEVNULL, capture_output=True, timeout=120)
    except (OSError, subprocess.TimeoutExpired):
        return None
    return result.stdout.decode(errors="replace") if result.returncode == 0 else None


NO_BASE = "git cannot compare the base with HEAD; fetch it or pass --base REF"


def baseline_at(root, ref):
    """The baseline at ref, None when ref has no such file. Raises ValueError with a fixed sentence when git fails or
    the file is not an object of whole non-negative uncovered counts: its text is the branch's, never printed."""
    listed = git(root, "ls-tree", "--name-only", ref, "--", BASELINE)
    if listed is None:
        raise ValueError(NO_BASE)
    if not listed:
        return None
    text = git(root, "show", f"{ref}:{BASELINE}")
    try:
        baseline = json.loads(text) if text is not None else None
    except (ValueError, RecursionError):
        baseline = None
    if not (isinstance(baseline, dict) and all(
            isinstance(gap, dict) and sorted(gap) == sorted(METRICS)
            and all(type(count) is int and count >= 0 for count in gap.values()) for gap in baseline.values())):
        raise ValueError(f"{BASELINE} at {ref} is not an object of uncovered counts")
    return baseline


def baseline_growth(root, base):
    """What HEAD's baseline adds to the base's: each new key, and each count above the base's. Counts, never
    percentages: a file can take in uncovered code while its percentage holds. [] when HEAD has no baseline, None when
    the base has none (the change that brings it in). The base side is where HEAD left base, as the paths are: an entry
    base lowered since is not one this branch raised."""
    fork = None if base.startswith("-") else git(root, "merge-base", base, "HEAD")
    if fork is None:
        raise ValueError(NO_BASE)
    head = baseline_at(root, "HEAD")
    if head is None:
        return []
    before = baseline_at(root, fork.strip())
    if before is None:
        return None
    grown = []
    for key in sorted(head):
        if key not in before:
            grown.append(f"{key} is new")
            continue
        grown += [f"{key} {metric} {before[key][metric]} → {head[key][metric]}"
                  for metric in METRICS if head[key][metric] > before[key][metric]]
    return grown


def refuse(err, reason):
    err.write(f"Local checks not run: {reason}.\n")
    return 1


def attempt(command, cwd, err):
    """Runs one command through the shell in its own process group, its output streamed to err: its exit code, or
    None when it ran past RUN_SECONDS, and the last TAIL_BYTES of its output."""
    group = (dict(creationflags=subprocess.CREATE_NEW_PROCESS_GROUP) if os.name == "nt"
             else dict(start_new_session=True))
    process = subprocess.Popen(command, shell=True, cwd=cwd, stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.STDOUT, **group)
    expired = threading.Event()

    def stop():
        # The whole group: a child the shell started holds the pipe, and reading waits for every holder. Ctrl+C first,
        # as a terminal would send it, so the check stops what it started in a session of its own (test-desktop.py's
        # Flutter run); then a kill for whatever is left. Windows has no Ctrl+C for another group: the tree goes at once.
        try:
            if os.name == "nt":
                subprocess.run(["taskkill", "/T", "/F", "/PID", str(process.pid)], stdin=subprocess.DEVNULL,
                               capture_output=True, timeout=60)
            else:
                os.killpg(process.pid, signal.SIGINT)
                try:
                    process.wait(STOP_SECONDS)
                except subprocess.TimeoutExpired:
                    pass
                finally:  # a second Ctrl+C or SIGTERM during the grace still ends in the kill
                    os.killpg(process.pid, signal.SIGKILL)
        except (OSError, subprocess.TimeoutExpired):
            pass  # every member left already: macOS refuses a group that is only the unreaped shell

    def expire():
        expired.set()
        stop()

    timer = threading.Timer(RUN_SECONDS, expire)
    timer.start()
    decoder = codecs.getincrementaldecoder("utf-8")(errors="replace")
    tail = bytearray()
    with process.stdout:
        try:
            for chunk in iter(lambda: process.stdout.read1(1 << 16), b""):
                err.write(decoder.decode(chunk))
                tail += chunk
                del tail[:-TAIL_BYTES]
        except BaseException:
            # --run itself is stopping: Ctrl+C, or a SIGTERM main() turns into an exit. The terminal's signals never
            # reach the check's group, so it is stopped here, and so is the timer, which Python would wait out first.
            timer.cancel()
            timer.join()
            stop()
            process.wait()
            raise
    timer.cancel()
    timer.join()  # a stop under way ends before the shell is reaped here
    code = process.wait()
    return None if expired.is_set() else code, tail.decode(errors="replace")


def run(root, base, out, err):
    """--run for the repository at root: runs the checks its paths since base need and writes their fence to out, or
    writes why not to err. The exit code."""
    # --untracked-files=normal: a config that hides untracked files must not hide a check's litter.
    status = git(root, "status", "--porcelain", "--untracked-files=normal")
    if status:
        return refuse(err, "the tree has uncommitted changes")
    head = git(root, "rev-parse", "HEAD") if status == "" else None
    if head is None:
        return refuse(err, "this is not a git repository")
    head = head.strip()
    # A base that starts with "-" would reach git as an option.
    diff = None if base.startswith("-") else git(root, "diff", "--no-renames", "--name-only", "-z",
                                                 f"{base}...HEAD", "--")
    if diff is None:
        return refuse(err, NO_BASE)
    names = required_checks([path for path in diff.split("\0") if path])
    if not names:
        err.write("No local check is required.\n")
        return 0
    if "cli-core" in names:
        try:
            grown = baseline_growth(root, base)
        except ValueError as error:
            return refuse(err, str(error))
        if grown is None:
            err.write(f"{BASELINE} is new against {base}.\n")
        elif grown:
            return refuse(err, f"{BASELINE} grew against {base}: {', '.join(grown)}; the baseline only shrinks")
    host = host_platform()
    if host is None:
        return refuse(err, "this is not macOS, Linux or Windows")
    elsewhere = [name for name in names if CHECKS[name]["platform"] not in (None, host)]
    for name in elsewhere:
        refuse(err, f"{name} needs {CHECKS[name]['platform']}; this is {host}")
    if elsewhere:
        return 1
    if any(CHECKS[name]["cwd"] == "cli" for name in names):
        engines = cli_engines()
        try:
            engines_range(engines)  # an unreadable range refuses before any Node is looked at
        except ValueError as error:
            return refuse(err, str(error))
        node = shutil.which("node")  # the PATH the checks inherit
        if node is None:
            return refuse(err, "the CLI's checks need node on PATH; put the pinned Node's bin first on PATH")
        try:  # bytes that are not UTF-8 are junk to refuse, not an error to raise
            version = subprocess.run([node, "--version"], cwd=root / "cli", stdin=subprocess.DEVNULL,
                                     capture_output=True, encoding="utf-8", errors="replace",
                                     timeout=60).stdout.strip()
        except (OSError, subprocess.TimeoutExpired):
            version = ""
        if not node_in_range(version, engines):
            return refuse(err, f"node {version[:40] or 'with no version'} at {node} is not Node {engines}"
                               f" ({ENGINES} engines.node), which the CLI's checks run on; put the pinned Node's bin"
                               " first on PATH")
    failures, receipts = [], []
    for name in names:
        command, cwd = run_command(name), CHECKS[name]["cwd"]
        code, output = attempt(command, root / cwd, err)
        passed = passed_count(name, output)
        if code is None:
            failures.append(f"{name} failed: timed out\n")
        elif code:
            failures.append(f"{name} failed: exit {code}\n")
        elif not passed:
            failures.append(f"{name} failed: no passed count\n")
        else:
            receipts.append(dict(check=name, command=command, cwd=cwd, head=head, status="passed", passed=passed,
                                 platform=host))
    moved = ((git(root, "rev-parse", "HEAD") or "").strip() != head
             or git(root, "status", "--porcelain", "--untracked-files=normal") != "")
    err.writelines(failures)
    if moved:
        err.write("Local checks void: HEAD or the tree changed during the run.\n")
    if failures or moved:
        return 1
    receipts = validate_receipts(head, names, receipts)
    out.write("```harness-local-checks\n" + json.dumps(receipts, indent=2) + "\n```\n")
    return 0


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    mode = parser.add_mutually_exclusive_group()
    mode.add_argument("--list", nargs="+", metavar="PATH")
    mode.add_argument("--run", action="store_true")
    parser.add_argument("--base", default="origin/main", metavar="REF")
    args = parser.parse_args()
    if args.list:
        print(json.dumps({name: {k: v for k, v in CHECKS[name].items() if k != "paths"}
                          for name in required_checks(args.list)}, indent=2))
        return
    if args.run:
        # A Windows text stdout writes "\n" as "\r\n": the fence keeps "\n", the line end fence_blocks reads, everywhere.
        sys.stdout.reconfigure(newline="\n")
        # A SIGTERM, or a closed terminal's SIGHUP, ends --run as an exit, as Ctrl+C does as KeyboardInterrupt, so the
        # check under way is stopped with it (attempt) instead of running on alone.
        for name in ("SIGTERM", "SIGHUP"):
            if hasattr(signal, name):
                signal.signal(getattr(signal, name), lambda signum, frame: sys.exit(128 + signum))
        top = git(".", "rev-parse", "--show-toplevel")
        if top is None:
            sys.exit(refuse(sys.stderr, "this is not a git repository"))
        sys.exit(run(Path(top.strip()), args.base, sys.stdout, sys.stderr))
    plan = json.loads(Path(os.environ["CI_PLAN_PATH"]).read_text())
    if plan.get("head") != os.environ["CI_SOURCE_SHA"] or plan.get("event") != os.environ["GITHUB_EVENT_NAME"]:
        raise ValueError("local check source differs from CI plan")
    event = json.loads(Path(os.environ["GITHUB_EVENT_PATH"]).read_text())
    records = check(plan, event, lambda: live_pr_body(event, os.environ))
    with open(os.environ["GITHUB_OUTPUT"], "a") as output:
        output.write("local_receipts=" + json.dumps(records, separators=(",", ":")) + "\n")
    print(f"Local check receipts verified: {len(records)}")


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError, OSError):
        # The validation errors contain only fixed copy/known check ids. JSON and
        # IO errors can contain PR text or paths, so do not print their payloads.
        error = sys.exc_info()[1]
        message = str(error)
        if not message.startswith(("Missing or invalid local check receipts:", "CI plan has incomplete local check",
                                   "local check ", "invalid local check")):
            message = "Invalid local check input; no receipt accepted."
        print(message, file=sys.stderr)
        sys.exit(1)
