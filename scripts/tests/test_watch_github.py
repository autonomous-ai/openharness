"""The PM, a leader or a builder of a team tab (docs/joining.md) waits on GitHub with scripts/watch-github.py: it asks
GitHub for the issues and pull requests of its labels changed since a time, with ETags so an unchanged answer (304)
costs nothing, and exits at the first change, printing it and the time to start again from."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/watch-github.py"

# `gh api -i ...` as gh answers it: records its arguments, then gives the next answer of $STATE/answers.json (a list):
# {"status", "etag", "date", "body"} prints the status line, headers, a blank line and the body, and exits 0 on 200
# and 1 otherwise, as gh does (a 304 included); {"fail": "<words>"} prints nothing and says the words on stderr.
FAKE_GH = f"""#!{sys.executable} -I
import json, os, sys
state = os.environ["STATE"]
with open(os.path.join(state, "calls"), "a") as calls:
    calls.write(json.dumps(sys.argv[1:]) + "\\n")
answers = json.load(open(os.path.join(state, "answers.json")))
count_path = os.path.join(state, "count")
count = int(open(count_path).read()) if os.path.exists(count_path) else 0
open(count_path, "w").write(str(count + 1))
answer = answers[min(count, len(answers) - 1)]
if "fail" in answer:
    sys.stderr.write(answer["fail"] + "\\n")
    sys.exit(1)
sys.stdout.write("HTTP/2.0 %d X\\r\\n" % answer["status"])
sys.stdout.write("Date: %s\\r\\n" % answer.get("date", "Thu, 10 Dec 2026 10:00:00 GMT"))
if answer.get("etag"):
    sys.stdout.write("Etag: %s\\r\\n" % answer["etag"])
sys.stdout.write("\\r\\n" + answer.get("body", ""))
sys.exit(0 if answer["status"] == 200 else 1)
"""


def item(number, updated, labels, pr=False):
    found = {"number": number, "updated_at": updated, "labels": [{"name": name} for name in labels]}
    if pr:
        found["pull_request"] = {"url": "x"}
    return found


def ok(items, etag='"e1"', date="Thu, 10 Dec 2026 10:00:00 GMT"):
    return {"status": 200, "etag": etag, "date": date, "body": json.dumps(items)}


class WatchGithubTests(unittest.TestCase):
    def watch(self, answers, *args):
        """Runs the watcher with [args] against a fake gh giving [answers]; returns its run and gh's calls."""
        with tempfile.TemporaryDirectory() as state:
            state = Path(state)
            bin_dir = state / "bin"
            bin_dir.mkdir()
            (bin_dir / "gh").write_text(FAKE_GH)
            (bin_dir / "gh").chmod(0o755)
            (state / "answers.json").write_text(json.dumps(answers))
            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": str(state)}
            done = subprocess.run([sys.executable, "-I", str(SCRIPT), "--every", "0", *args], env=env,
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            calls = [json.loads(text) for text in (state / "calls").read_text().splitlines()] \
                if (state / "calls").exists() else []
            return done, calls

    def test_a_change_prints_each_item_and_the_time_to_start_again_from(self):
        done, calls = self.watch(
            [ok([item(5035, "2026-12-10T09:59:00Z", ["proposal", "tab:x"]),
                 item(5093, "2026-12-10T09:58:00Z", ["ready-to-merge"], pr=True)],
                date="Thu, 10 Dec 2026 10:00:05 GMT")],
            "--since", "2026-12-10T09:00:00Z", "proposal")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(done.stdout,
                         "#5035\tissue\t2026-12-10T09:59:00Z\tproposal,tab:x\n"
                         "#5093\tpr\t2026-12-10T09:58:00Z\tready-to-merge\n"
                         "since\t2026-12-10T10:00:00Z\n")
        self.assertIn("since=2026-12-10T09:00:00Z", calls[0])

    def test_a_304_is_no_change_and_the_etag_goes_with_the_next_ask(self):
        done, calls = self.watch(
            [ok([], etag='W/"a"'), {"status": 304, "etag": 'W/"a"'},
             ok([item(7, "2026-12-10T10:01:00Z", ["waiting:pm"])], etag='W/"b"')],
            "waiting:pm")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(done.stdout.startswith("#7\tissue\t"), done.stdout)
        self.assertEqual(len(calls), 3)
        self.assertNotIn("If-None-Match: W/\"a\"", calls[0])
        self.assertIn("If-None-Match: W/\"a\"", calls[1])
        self.assertIn("If-None-Match: W/\"a\"", calls[2])

    def test_three_failures_in_a_row_name_the_last_and_exit_1(self):
        done, calls = self.watch([{"fail": "error connecting to api.github.com"}], "proposal")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(done.stdout, "")
        self.assertEqual(done.stderr, "watch-github: proposal: error connecting to api.github.com\n")
        self.assertEqual(len(calls), 3)

    def test_an_answer_between_failures_starts_the_count_again(self):
        done, calls = self.watch(
            [{"fail": "timeout"}, {"fail": "timeout"}, {"status": 304}, {"fail": "timeout"}, {"fail": "timeout"},
             {"status": 403, "body": "{\"message\":\"API rate limit exceeded\"}"}],
            "proposal")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(done.stderr, "watch-github: proposal: HTTP 403\n")
        self.assertEqual(len(calls), 6)

    def test_each_label_is_asked_on_its_own_as_given(self):
        done, calls = self.watch(
            [ok([]), ok([item(9, "2026-12-10T10:02:00Z", ["builder:8d84c1/Builder03"])])],
            "waiting:pm", "builder:8d84c1/Builder03")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertIn("labels=waiting:pm", calls[0])
        self.assertIn("labels=builder:8d84c1/Builder03", calls[1])
        self.assertTrue(done.stdout.startswith("#9\tissue\t"), done.stdout)

    def test_an_item_two_labels_find_is_printed_once(self):
        found = item(11, "2026-12-10T10:03:00Z", ["proposal", "waiting:pm"])
        done, _ = self.watch([ok([found]), ok([found])], "proposal", "waiting:pm")
        self.assertEqual(done.stdout.count("#11\t"), 1, done.stdout)

    def test_no_label_is_a_usage_error(self):
        done, calls = self.watch([ok([])])
        self.assertEqual(done.returncode, 2)
        self.assertEqual(calls, [])

    def test_a_label_that_failed_this_round_keeps_since_at_its_last_answer(self):
        done, _ = self.watch(
            [ok([], date="Thu, 10 Dec 2026 10:00:00 GMT"), ok([], date="Thu, 10 Dec 2026 10:00:01 GMT"),
             {"fail": "timeout"}, ok([item(3, "2026-12-10T10:01:00Z", ["b"])], date="Thu, 10 Dec 2026 10:01:05 GMT")],
            "a", "b")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(done.stdout.endswith("since\t2026-12-10T09:59:55Z\n"), done.stdout)

    def test_a_full_page_keeps_since_at_its_last_item(self):
        page = [item(n, "2026-12-10T09:%02d:00Z" % (n % 60), ["a"]) for n in range(100)]
        page.sort(key=lambda found: found["updated_at"])
        done, calls = self.watch([ok(page, date="Thu, 10 Dec 2026 10:30:00 GMT")], "a")
        self.assertTrue(done.stdout.endswith("since\t%s\n" % page[-1]["updated_at"]), done.stdout[-80:])
        self.assertIn("sort=updated", calls[0])
        self.assertIn("direction=asc", calls[0])

    def test_an_item_with_a_skipped_label_wakes_no_one(self):
        done, _ = self.watch(
            [ok([item(1, "2026-12-10T10:00:00Z", ["proposal", "approved"])]),
             ok([item(2, "2026-12-10T10:00:30Z", ["proposal"])])],
            "--skip", "approved", "proposal")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(done.stdout.startswith("#2\tissue\t"), done.stdout)
        self.assertNotIn("#1\t", done.stdout)

    def test_an_answer_that_is_not_json_counts_as_a_failure(self):
        done, calls = self.watch([{"status": 200, "body": "<html>unicorn</html>"}], "a")
        self.assertEqual((done.returncode, done.stderr), (1, "watch-github: a: not JSON\n"))
        self.assertEqual(len(calls), 3)

    def test_without_gh_it_says_so(self):
        with tempfile.TemporaryDirectory() as empty:
            done = subprocess.run([sys.executable, "-I", str(SCRIPT), "a"], env={**os.environ, "PATH": empty},
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
        self.assertEqual((done.returncode, done.stderr), (1, "watch-github: gh is not installed\n"))

    def test_a_since_that_is_not_a_time_is_a_usage_error(self):
        done, calls = self.watch([ok([])], "--since", "yesterday", "a")
        self.assertEqual(done.returncode, 2)
        self.assertEqual(calls, [])


if __name__ == "__main__":
    unittest.main()
