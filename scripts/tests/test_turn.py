"""Turns on a shared thing of the team tabs (docs/joining.md) with scripts/turn.py: one holder at a time, the rest in
order, kept as comments on one GitHub issue per thing, so nobody sends a message for a turn."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
SCRIPT = ROOT / "scripts/turn.py"

# A small GitHub behind `gh api -i`: $STATE/github.json holds the issues and their comments, and "later": comments that
# land after a given number of calls (another agent acting meanwhile); "down": every call fails. Each call is recorded.
FAKE_GH = f"""#!{sys.executable} -I
import json, os, sys
state = os.environ["STATE"]
path = os.path.join(state, "github.json")
github = json.load(open(path))
args = sys.argv[2:]
with open(os.path.join(state, "calls"), "a") as calls:
    calls.write(json.dumps(args) + "\\n")
github["calls"] = github.get("calls", 0) + 1
if github.get("down"):
    json.dump(github, open(path, "w"))
    sys.stderr.write("error connecting to api.github.com\\n")
    sys.exit(1)
for later in [one for one in github.get("later", []) if one["after"] <= github["calls"]]:
    github["later"].remove(later)
    issue = next(found for found in github["issues"] if found["title"] == later["title"])
    issue["comments"].append(later["comment"])
method, route, fields, etag = "GET", None, {{}}, None
i = 0
while i < len(args):
    if args[i] == "-X":
        method = args[i + 1]; i += 2
    elif args[i] == "-f":
        key, _, value = args[i + 1].partition("="); fields[key] = value; i += 2
    elif args[i] == "-H":
        etag = args[i + 1].split(": ", 1)[1]; i += 2
    elif args[i] == "-i":
        i += 1
    else:
        route = args[i]; i += 1
parts = route.split("/")
status, body = 200, None
if parts[-1] == "issues" and method == "GET":
    body = [{{"number": found["number"], "title": found["title"]}} for found in github["issues"]]
elif parts[-1] == "issues":
    number = max([found["number"] for found in github["issues"]] + [99]) + 1
    github["issues"].append({{"number": number, "title": fields["title"], "comments": []}})
    status, body = 201, {{"number": number}}
else:
    issue = next(found for found in github["issues"] if found["number"] == int(parts[4]))
    if parts[-1] == "comments" and method == "POST":
        issue["comments"].append({{"author_association": "MEMBER", "body": fields["body"]}})
        status, body = 201, {{}}
    elif parts[-1] == "comments":
        page, size = int(fields["page"]), int(fields["per_page"])
        body = issue["comments"][(page - 1) * size:page * size]
    else:
        tag = '"v%d"' % len(issue["comments"])
        status, body = (304, None) if etag == tag else (200, {{"number": issue["number"]}})
json.dump(github, open(path, "w"))
sys.stdout.write("HTTP/2.0 %d X\\r\\n" % status)
if len(parts) == 5 and parts[3] == "issues" and not parts[-1] in ("comments",) and status in (200, 304):
    sys.stdout.write('Etag: "v%d"\\r\\n' % len(issue["comments"]))
sys.stdout.write("\\r\\n" + ("" if body is None else json.dumps(body)))
sys.exit(0 if status < 300 else 1)
"""


def entry(what, name, until=None, association="MEMBER"):
    marker = f"<!-- turn:{what} name:{name}" + (f" until:{until}" if until else "") + " -->"
    return {"author_association": association, "body": f"{marker}\n**{name}** ..."}


def thing(title="Turn: MacbookPro", comments=(), number=100):
    return {"number": number, "title": title, "comments": list(comments)}


class TurnTests(unittest.TestCase):
    def turn(self, github, *args):
        """Runs turn.py with [args] against the fake GitHub [github]; returns its run, the calls and GitHub after."""
        with tempfile.TemporaryDirectory() as state:
            state = Path(state)
            bin_dir = state / "bin"
            bin_dir.mkdir()
            (bin_dir / "gh").write_text(FAKE_GH)
            (bin_dir / "gh").chmod(0o755)
            (state / "github.json").write_text(json.dumps(github))
            env = {**os.environ, "PATH": f"{bin_dir}:{os.environ['PATH']}", "STATE": str(state)}
            done = subprocess.run([sys.executable, "-I", str(SCRIPT), *args, "--every", "0"], env=env,
                                  stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=30)
            calls = [json.loads(text) for text in (state / "calls").read_text().splitlines()] \
                if (state / "calls").exists() else []
            return done, calls, json.loads((state / "github.json").read_text())

    def test_take_on_a_free_thing_makes_its_issue_joins_and_is_yours_at_once(self):
        done, _, github = self.turn({"issues": []}, "take", "MacbookPro", "--as", "Builder03", "--for", "#6187 run")
        self.assertEqual((done.returncode, done.stdout), (0, "yours\tMacbookPro\n"), done.stderr)
        self.assertEqual(github["issues"][0]["title"], "Turn: MacbookPro")
        self.assertTrue(github["issues"][0]["comments"][0]["body"].startswith(
            "<!-- turn:take name:Builder03 -->\n**Builder03** waits for the turn on MacbookPro: #6187 run"))

    def test_take_waits_behind_the_holder_until_it_gives_and_asks_with_an_etag(self):
        github = {"issues": [thing(comments=[entry("take", "Tester01")])],
                  "later": [{"after": 8, "title": "Turn: MacbookPro", "comment": entry("give", "Tester01")}]}
        done, calls, _ = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual((done.returncode, done.stdout), (0, "yours\tMacbookPro\n"), done.stderr)
        polls = [call for call in calls if call[-1].startswith("If-None-Match")]
        self.assertTrue(polls, calls)

    def test_take_again_after_a_restart_does_not_join_twice(self):
        github = {"issues": [thing(comments=[entry("take", "Builder05")])]}
        done, _, after = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertEqual(len(after["issues"][0]["comments"]), 1)

    def test_a_hold_keeps_the_next_out_until_its_holder_gives(self):
        github = {"issues": [thing(comments=[entry("hold", "Leader01", "2099-01-01T00:00:00Z")])],
                  "later": [{"after": 9, "title": "Turn: MacbookPro", "comment": entry("give", "Leader01")}]}
        done, calls, _ = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual((done.returncode, done.stdout), (0, "yours\tMacbookPro\n"), done.stderr)
        self.assertGreater(len(calls), 8)

    def test_a_hold_past_its_time_keeps_no_one_out(self):
        github = {"issues": [thing(comments=[entry("hold", "Leader01", "2020-01-01T00:00:00Z")])]}
        done, _, _ = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual((done.returncode, done.stdout), (0, "yours\tMacbookPro\n"), done.stderr)

    def test_an_outsiders_comment_counts_for_nothing(self):
        github = {"issues": [thing(comments=[entry("take", "Stranger", association="NONE"),
                                             entry("hold", "Stranger", "2099-01-01T00:00:00Z", "CONTRIBUTOR")])]}
        done, _, _ = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual((done.returncode, done.stdout), (0, "yours\tMacbookPro\n"), done.stderr)

    def test_a_waiter_given_for_by_someone_else_stops_waiting(self):
        github = {"issues": [thing(comments=[entry("take", "Tester01")])],
                  "later": [{"after": 7, "title": "Turn: MacbookPro", "comment": entry("give", "Builder05")}]}
        done, _, _ = self.turn(github, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual(done.returncode, 1)
        self.assertIn("Builder05 is no longer in the queue", done.stderr)

    def test_give_hold_and_show(self):
        github = {"issues": [thing(comments=[entry("take", "Tester01"), entry("take", "Builder05"),
                                             entry("take", "Builder13")])]}
        done, _, _ = self.turn(github, "show", "MacbookPro")
        self.assertEqual(done.stdout, "holder\tTester01\nwaiting\tBuilder05,Builder13\n")
        done, _, after = self.turn(github, "give", "MacbookPro", "--as", "Tester01")
        self.assertEqual(done.returncode, 0, done.stderr)
        self.assertTrue(after["issues"][0]["comments"][-1]["body"].startswith("<!-- turn:give name:Tester01 -->"))
        done, _, _ = self.turn(after, "show", "MacbookPro")
        self.assertEqual(done.stdout, "holder\tBuilder05\nwaiting\tBuilder13\n")
        done, _, after = self.turn(after, "hold", "MacbookPro", "--as", "Leader01", "--until", "2099-01-01T10:30:00Z",
                                   "--for", "the person needs it")
        self.assertEqual(done.returncode, 0, done.stderr)
        done, _, _ = self.turn(after, "show", "MacbookPro")
        self.assertEqual(done.stdout,
                         "holder\t-\nwaiting\tBuilder05,Builder13\nhold\tLeader01\tuntil 2099-01-01T10:30:00Z\n")

    def test_show_of_a_thing_never_taken(self):
        done, _, after = self.turn({"issues": []}, "show", "Pixel")
        self.assertEqual(done.stdout, "holder\t-\nwaiting\t-\n")
        self.assertEqual(after["issues"], [])

    def test_two_issues_made_at_once_the_oldest_is_the_record(self):
        github = {"issues": [thing(comments=[entry("take", "Tester01")], number=7), thing(number=9)]}
        done, _, _ = self.turn(github, "show", "MacbookPro")
        self.assertEqual(done.stdout, "holder\tTester01\nwaiting\t-\n")

    def test_a_queue_longer_than_a_page_is_read_whole(self):
        comments = [entry("take", f"Builder{n}") for n in range(150)] + [entry("give", "Builder0")]
        done, _, _ = self.turn({"issues": [thing(comments=comments)]}, "show", "MacbookPro")
        self.assertTrue(done.stdout.startswith("holder\tBuilder1\n"), done.stdout[:60])

    def test_give_before_any_issue_says_so(self):
        done, _, _ = self.turn({"issues": []}, "give", "MacbookPro", "--as", "Builder05")
        self.assertEqual(done.returncode, 1)
        self.assertIn("no open issue for it yet", done.stderr)

    def test_usage_errors(self):
        for args in (["take", "MacbookPro"], ["hold", "MacbookPro", "--as", "Leader01"],
                     ["give", "MacbookPro", "--as", "two words"], ["wait", "MacbookPro"]):
            done, calls, _ = self.turn({"issues": []}, *args)
            self.assertEqual(done.returncode, 2, args)
            self.assertEqual(calls, [], args)

    def test_github_down_names_it_and_exits_1(self):
        done, _, _ = self.turn({"issues": [], "down": True}, "take", "MacbookPro", "--as", "Builder05")
        self.assertEqual(done.returncode, 1)
        self.assertEqual(done.stderr, "turn: MacbookPro: error connecting to api.github.com\n")


if __name__ == "__main__":
    unittest.main()
