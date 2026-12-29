# Merging after main moved (#5218) Implementation Plan

> **Superseded in part:** the clear path has no `--admin`, only a `clean` PR clears, and the planner comes from live
> main. The [design](2026-12-11-merge-after-main-moved-design.md) and
> [docs/validation-and-release.md](../validation-and-release.md) are current.

> **For agentic workers:** execute this plan as [docs/joining/phases.md](../joining/phases.md) phase 3 says. Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** When `main` moved since a PR's tested base, `make merge-pr` refuses at once if main's new commits and the PR
changed a file in common (naming the files, way on: Update branch), and otherwise, after the usual CI verification,
answers that the direct `--admin` path is clear for the `main` commit it checked.

**Architecture:** All code is in `scripts/merge-validated-pr.py`. `preflight` stops refusing on a moved main and returns
live main's sha; a new `compare_with_main` does the same-files comparison with git (merge base, two `--no-renames`
name lists, intersection); `finish` runs it at the first check (overlap or undecided: refuse before any CI read) and
again at the final source check (overlap: refuse; none: the "clear" answer). The receipt gains a `main_moved` entry with
counts only. The rule text changes in `AGENTS.md`, `docs/validation-and-release.md` and `docs/joining/pm.md`.

**Tech Stack:** Python 3 standard library, git; `unittest` with the existing `FakeClient` and git fixture repo.

**Spec:** [docs/plans/2026-12-11-merge-after-main-moved-design.md](2026-12-11-merge-after-main-moved-design.md)

## Global Constraints

- Rule A only: files in `git diff --no-renames --name-only -z <merge base> <live main>` ∩ the same from
  `<merge base>` to the reviewed head; merge base = `git merge-base <reviewed head> <live main>`. No importers, no
  `DEPENDS`; a shared input (`.github/`, `scripts/`, lockfile) refuses only when the PR changed the same file.
- "Clear" only after the CI wait, the `ci/required` evidence and reuse verification, at the final source check, and only
  when that check finds no overlap. Every other path ends without the word "clear" in its message.
- The helper never merges when `main` moved, `--merge` or not; the person runs
  `gh pr merge <PR> --squash --admin --match-head-commit <head>`.
- The `main_moved` receipt entry holds counts and booleans only, never a path.
- Unchanged: `scripts/queue-validated-pr.py`, `scripts/ci-plan.py`, CI workflows, reuse, what Update branch reruns.
- Values decided here (the spec's "Left to the builder"): `FILES_MAX = 5000` files per list (10x the largest of the
  replay's 100 merges: main 433, PR 253); `SHOWN_PATHS = 5` paths named; git fetch of main's commit, not the API
  (capped at 300 files), with `FETCH_SECONDS = 60`.
- CI runs `scripts/tests` only in the `process-checks` job on `ubuntu-latest`, `timeout-minutes: 3` for the whole
  folder: each new test stays a few git commands, no network, no sleeps. macOS runs locally (Verification).
- Every commit carries `Harness-Agent: Builder08 (builder, Claude Code, tab Leader)`.

## Review Focus

1. **Main's commit not in the PM's clone yet** (it fetched `origin/main`, then main moved again): the helper fetches
   that commit by sha from `origin` and decides. Test in Task 3.
2. **A path of odd characters** (space, backtick) changed on both sides: compared exactly (`-z`), named through
   `shown()` so no raw path reaches the terminal or `merge.md`. Test in Task 1.
3. **Delete or rename on one side, change on the other:** an overlap (`--no-renames` makes a rename a delete + add).
   Test in Task 1.
4. **A PR that already merged an earlier main** (Update branch before), with an older `--reviewed-base`: compared
   from the merge base, so main's commits the head already holds cause no false overlap. Test in Task 1.
5. **A malformed main ref from GitHub** (non-hex, option-like, wrong type): refused before git sees it, never clear.
   Test in Task 3.

---

## Shared interfaces (Tasks 1-3)

In `scripts/merge-validated-pr.py`:

- `preflight(client, root, number, head, base, ready=False) -> tuple[dict, str]`: the reviewed source dict as today
  (`head`, `base`, `tree`, `url`) and live main's sha. It no longer raises on a moved main. From Task 2, the
  mergeability check (`ready`) applies only when main equals `base`: on a moved main it is the person's check, as the
  clear answer says.
- `compare_with_main(root: Path, head: str, base: str, main: str) -> tuple[dict, list[str]]`: `base` is the reviewed
  base. Returns `counts = {"overlap": bool, "main_files": int, "pr_files": int, "overlapping_files": int,
  "overlapping_components": int | None}` and the sorted overlapping paths. Raises `ValueError` (message starting
  "main moved since review", without "clear") when it cannot decide (Task 3).
- `overlap_refusal(paths: list[str]) -> str`, `clear_answer(number: int, head: str, main: str) -> str`: the messages.
- `record["main_moved"]`: set to `{"overlap": None, "clear": False}` before each comparison, then updated with
  `counts`; `clear` becomes `True` only with the clear answer. Absent when main never moved.

In `scripts/tests/test_merge_validated_pr.py` (Task 1 adds, Tasks 2-3 use):

- setUp's base commit also holds `cli/src/cable/cableSession.ts` = `"line 1\n" … "line 5\n"`.
- `main_commit(self, files: dict[str, str | None], parent: str | None = None, repo: Path | None = None) -> str`: a
  commit on `parent` (default `self.base`) in `repo` (default `self.root`) writing each file (`None` deletes it),
  made with plumbing (temporary `GIT_INDEX_FILE`, `hash-object -w`, `update-index`, `write-tree`, `commit-tree`) so
  the checkout stays clean at the head.
- `pr_commit(self, files: dict[str, str | None]) -> None`: commits on the checked-out head, then updates `self.head`,
  `self.tree` and `self.client = FakeClient(self)`.
- `owners_planner(self, error=None)`: patches `merger.queue.planner.main_planner` to return a namespace whose
  `owners(path)` is `{"cli"}` for `cli/` paths, else `set()` (or to raise `error`); returns the patch.

---

### Task 1: An overlap is refused at once, naming the files

**Depends on:** none. **Effort:** high.

**Files:**
- Modify: `scripts/merge-validated-pr.py` (`preflight`, new `compare_with_main`, `overlap_refusal`, `finish`)
- Test: `scripts/tests/test_merge_validated_pr.py`

**Interfaces:** Produces everything in "Shared interfaces" except `clear_answer` and Task 3's undecided cases.

- [ ] **Step 1: Write the failing tests** (fixture helpers first; automatic CI, `merge=True`):

```python
def test_main_that_changed_a_file_the_pr_changed_is_refused_before_ci_naming_it(self):
    # #5199/#5202: both changed cableSession.ts on different lines; GitHub saw no conflict.
    loader = self.owners_planner()
    self.pr_commit({"cli/src/cable/cableSession.ts": "line 1\nline 2\nline 3\nline 4\nline 5 (PR)\n"})
    main = self.client.actual_base = self.main_commit({"cli/src/cable/cableSession.ts": "line 1 (main)\nline 2\nline 3\nline 4\nline 5\n"})
    subprocess.run(["git", "merge-tree", "--write-tree", self.head, main], cwd=self.root, check=True, capture_output=True)
    result = self.finish(automatic=True)
    self.assertEqual(result["status"], "not_merged")
    self.assertIn("cli/src/cable/cableSession.ts", result["error"])
    self.assertIn("Update branch", result["error"])
    self.assertNotIn("clear", result["error"])
    self.assertEqual((self.client.run_reads, self.client.run_list_reads, self.client.writes), (0, 0, []))
    self.assertEqual(result["main_moved"], dict(overlap=True, main_files=1, pr_files=2, overlapping_files=1,
                                                overlapping_components=1, clear=False))
    self.assertNotIn("cableSession", json.dumps(result["main_moved"]))
    loader.assert_called_once_with(self.root, self.base)

def test_components_are_unknown_when_mains_planner_cannot_load_and_the_overlap_still_refuses(self):
    # owners_planner(error=ValueError("main's planner cannot verify reused results (X)")); PR and main change source.txt
    # assert: not_merged, "source.txt" in error, main_moved["overlapping_components"] is None, overlap True

def test_a_file_deleted_or_renamed_on_one_side_and_changed_on_the_other_overlaps(self):
    # subTest "main renames": main_commit({"cli/src/cable/cableSession.ts": None, "cli/src/cable/session.ts": "..."}),
    #   PR edits cableSession.ts; subTest "PR deletes": pr_commit({"cli/src/cable/cableSession.ts": None}), main edits it.
    # each: not_merged, "cableSession.ts" in error, main_moved["overlap"] is True, run_list_reads == 0

def test_paths_of_other_characters_are_compared_exactly_and_named_safely(self):
    # both sides change "docs/we`ird name.md" (PR adds it via pr_commit, main adds other content via main_commit)
    # assert: overlapping_files == 1, "a path of other characters" in error, "we`ird" not in error

def test_more_than_five_overlapping_files_are_named_with_a_count(self):
    # both sides write docs/f0.md .. docs/f6.md -> error names docs/f0.md..docs/f4.md, "and 2 more", not docs/f5.md;
    # main_moved["overlapping_files"] == 7

def test_main_is_compared_from_the_newest_main_the_head_contains(self):
    # m1 = main_commit({"docs/m1.md": "1"}); in the checkout `git merge --no-edit -q m1` (head now holds m1; update
    # self.head/self.tree/self.client); m2 = main_commit({"docs/m2.md": "2"}, parent=m1); actual_base = m2;
    # finish with the older self.base -> main_moved["overlap"] is False, main_files == 1, pr_files == 1
```

- [ ] **Step 2: Run the file; the new tests fail, the old pass** (today: "main moved since review; inspect…", no
  `main_moved`).
  Run: `python3 -m unittest discover -s scripts/tests -p 'test_merge_validated_pr.py' -v` from the worktree root.
  Expected: the six new tests FAIL (`KeyError: 'main_moved'` or the path missing from the error).

- [ ] **Step 3: Implement.**
  - `preflight` returns `(source, main)`; a ref whose `ref`/`type` is wrong raises
    `ValueError("main could not be read from GitHub; no direct path. Run the helper again.")`.
  - `compare_with_main`: `merge_base = git(root, "merge-base", head, main)`; both lists with
    `queue.planner.changed_paths(root, merge_base, main)` and `(root, merge_base, head)` (it already runs
    `git diff --no-renames --name-only -z`); overlap = sorted set intersection; components only when there is an
    overlap: `len(set().union(*map(queue.planner.main_planner(root, base).owners, overlap)))`, `None` on `ValueError`.
  - `overlap_refusal(paths)`: names `queue.planner.shown(p)` for the first `SHOWN_PATHS`, then `and N more`. Copy:
    `main moved since review and changed {n} file(s) this PR changed: {names}. Update branch, then CI reruns the affected checks.`
  - `finish`: a nested `checked(ready)` calls `preflight(client, root, number, head, base, ready=ready)` (keyword: an
    existing test patches `preflight` and reads `kwargs["ready"]`); when `main != base` it sets `record["main_moved"]`,
    runs `compare_with_main`, updates the entry and raises `ValueError(overlap_refusal(paths))` on an overlap. The
    `preflight` and `final_source_check` phases call `checked(False)` / `checked(True)`; `record["reviewed_source"]` stays
    the source dict. Until Task 2, a moved main at the final check still raises today's text
    `main moved since review; inspect the new source before merging`.

- [ ] **Step 4: Run the whole file and the queue tests; all pass.**
  Run: `python3 -m unittest discover -s scripts/tests -p 'test_merge_validated_pr.py' -v` and
  `python3 -m unittest discover -s scripts/tests -p 'test_queue_validated_pr.py'` from the worktree root.
  Expected: OK (the two existing main-moved tests still pass: their error begins "main moved").

- [ ] **Step 5: Commit** the red tests first (`Merge helper: refuse a moved main that changed the PR's files (red)`), then
  the code (`… (#5218)`), each with the `Harness-Agent` trailer.

### Task 2: No overlap is "clear" after CI, decided again at the final check

**Depends on:** Task 1. Shares both files with Task 3: never at the same time. **Effort:** high.

**Files:** Modify `scripts/merge-validated-pr.py` (`finish`, new `clear_answer`); Test `scripts/tests/test_merge_validated_pr.py`.

**Interfaces:** Consumes Task 1's `checked`, `compare_with_main`, `record["main_moved"]`. Produces `clear_answer`.

- [ ] **Step 1: Write the failing tests** (automatic CI, `merge=True` unless said):

```python
def test_main_that_changed_other_files_is_clear_after_ci_naming_its_sha(self):
    for state in ["clean", "behind"]:  # GitHub may report a PR behind a moved main; that is the person's check
        # fresh output and FakeClient per subTest; pr_commit not needed (setUp's head changes source.txt)
        main = self.client.actual_base = self.main_commit({"docs/other.md": "x\n"})
        self.client.pr["mergeable_state"] = state
        result = self.finish(automatic=True)
        self.assertEqual(result["status"], "not_merged")
        self.assertEqual(self.client.writes, [])
        self.assertEqual(result["pr_evidence"]["source_sha"], self.head)  # CI was verified first
        self.assertEqual(result["status"], "clear")  # Decided 2 (overrides the not_merged line above)
        self.assertIn(f"clear for main {main}", result["error"])
        self.assertIn(f"gh pr merge 5 --squash --admin --match-head-commit {self.head}", result["error"])
        self.assertEqual(result["main_moved"], dict(overlap=False, main_files=1, pr_files=1, overlapping_files=0,
                                                    overlapping_components=0, clear=True))

def test_no_overlap_but_failed_or_missing_ci_is_refused_without_clear(self):
    # unrelated main; subTests run["conclusion"] = "failure" and gate_jobs = []
    # each: not_merged, "clear" not in error, main_moved["clear"] is False, writes == []

def test_main_moving_onto_an_overlap_before_the_final_check_is_refused_naming_it(self):
    # m1 = main_commit({"docs/other.md": ...}); actual_base = m1; wrap merger.preflight as the existing
    # test_movement_after_ci_verification_is_rechecked_before_write does: on ready=True set
    # actual_base = main_commit({"source.txt": "main\n"}, parent=m1)
    # assert: "source.txt" and "Update branch" in error, "clear" not in it, run_list_reads > 0,
    # main_moved["overlap"] is True, writes == []

def test_main_moving_again_without_overlap_is_clear_for_the_newest_main(self):
    # as above, second main changes docs/third.md -> f"clear for main {m2}" in error, m1 not in error
```

  Update `test_live_main_movement_is_detected_even_when_pr_base_snapshot_is_stale` and
  `test_movement_after_ci_verification_is_rechecked_before_write`: move main with
  `main_commit({"docs/other.md": "x\n"})` instead of to `self.head`, and assert `"clear for main"` beside the existing
  `"main moved"` and `writes == []`.

- [ ] **Step 2: Run the file; the new and updated tests fail** ("inspect the new source", no "clear"; the "behind"
  case fails on GitHub mergeability).
  Run: `python3 -m unittest discover -s scripts/tests -p 'test_merge_validated_pr.py' -v` from the worktree root.

- [ ] **Step 3: Implement.** `preflight`'s mergeability check runs only when `ready` and main equals `base`. At the
  final check, after the source comparison, when main differs from `base`: set
  `record["main_moved"]["clear"] = True` and raise `ValueError(clear_answer(number, head, main))` (the overlap case
  already raised inside `checked(True)`). Copy:
  `main moved since review; the direct path is clear for main {main}: no file changed on both sides, and CI is verified. If GitHub shows the PR mergeable with no conflict and no unresolved review conversation, run gh pr merge {number} --squash --admin --match-head-commit {head}. If main moves first, run the helper again.`

- [ ] **Step 4: Run the whole file and the queue tests; all pass** (commands as Task 1 Step 4).

- [ ] **Step 5: Commit** red, then green, with the trailer.

### Task 3: What the helper cannot decide is refused without "clear"

**Depends on:** Task 1. Shares both files with Task 2: never at the same time. **Effort:** high.

**Files:** Modify `scripts/merge-validated-pr.py` (`preflight`, `compare_with_main`); Test `scripts/tests/test_merge_validated_pr.py`.

**Interfaces:** Consumes `compare_with_main`, `record["main_moved"]`. Produces `FILES_MAX`, `FETCH_SECONDS`.

- [ ] **Step 1: Write the failing tests** (automatic CI; each asserts `status == "not_merged"`, `"clear"` not in the
  error, `run_reads == run_list_reads == 0`, `writes == []`):

```python
def test_a_malformed_main_ref_is_refused_before_git_reads_it(self):
    # subTests: actual_base "--upload-pack=touch pwned", "A" * 40, "abc"; and a new FakeClient.main_type
    # (default "commit", returned as the ref's object type) set to "tag"
    # assert "could not be read" in error, "main_moved" not in result, no file "pwned" in self.root

def test_main_missing_locally_is_fetched_from_origin_by_sha(self):
    # origin = tmp/"origin.git" (git clone --bare -q self.root); m = main_commit({"source.txt": "main\n"}, repo=origin);
    # git -C origin update-ref refs/heads/main m; self.git("remote", "add", "origin", str(origin)); actual_base = m
    # assert: cat-file -e m^{commit} failed before; after finish it succeeds; "source.txt" in error;
    # main_moved["overlap"] is True

def test_main_the_helper_cannot_read_or_that_was_rewritten_is_refused_without_clear(self):
    # subTest "unreadable": actual_base = "d" * 40, no origin remote -> "could not be read" and "Run the helper again"
    # subTest "rewritten": actual_base = self.git("commit-tree", self.tree, "-m", "rewritten") -> "no longer contains"
    # each: main_moved == {"overlap": None, "clear": False}

def test_a_file_list_over_the_bound_is_refused_without_clear(self):
    # patch merger.FILES_MAX to 1; subTest "main": main changes docs/a.md and docs/b.md;
    # subTest "pr": pr_commit({"docs/a.md": ...}) (with source.txt: 2 files), main changes docs/c.md
    # each: "over 1 files" in error, main_moved == {"overlap": None, "clear": False}
```

- [ ] **Step 2: Run the file; the new tests fail** (malformed sha reaches git; missing commit errors with git's text;
  rewritten and over-bound mains compare and go on to CI).
  Run: `python3 -m unittest discover -s scripts/tests -p 'test_merge_validated_pr.py' -v` from the worktree root.

- [ ] **Step 3: Implement.**
  - `preflight`: the ref check also requires `re.fullmatch(r"[0-9a-f]{40}", sha)`, with Task 1's message.
  - `compare_with_main`, in this order, each a `ValueError` beginning "main moved since review" and ending
    "no direct path. …":
    1. `git cat-file -e {main}^{commit}`; if missing,
       `git fetch --quiet --no-tags --no-recurse-submodules --no-auto-maintenance origin {main}` with
       `timeout=FETCH_SECONDS`, then check again. Failure:
       `main moved since review and its commit {main} could not be read; no direct path. Run the helper again.`
    2. `queue.planner.is_ancestor(root, base, main)` false:
       `main moved since review and no longer contains the reviewed main; no direct path. A person looks.`
    3. Either list longer than `FILES_MAX`:
       `main moved since review and the change is over {FILES_MAX} files; no direct path. Update branch, then CI reruns the affected checks.`
    4. Any other git failure in the comparison (`subprocess.SubprocessError`, `OSError`, `UnicodeDecodeError`):
       `main moved since review and could not be compared with this PR; no direct path. Run the helper again.`

- [ ] **Step 4: Run the whole file and the queue tests; all pass** (commands as Task 1 Step 4).

- [ ] **Step 5: Commit** red, then green, with the trailer.

### Task 4: The rule text

**Depends on:** none (runs beside Task 1). No red test (docs only): one commit. **Effort:** medium.

**Files:** Modify `AGENTS.md:77-79`, `docs/validation-and-release.md:41-46` and `:723-733`, `docs/joining/pm.md:63-66`.

- [ ] **Step 1: `AGENTS.md`.** Add one clause; the rest of the sentence stays:
  "If it refuses only because `main` moved **and says the direct path is clear for main's current commit**, and the
  required checks are green …".

- [ ] **Step 2: `docs/validation-and-release.md`, first `--admin` paragraph (the "Merge by hand" bullet).** The same
  clause, then one sentence: "If it names files `main` changed too, **Update branch**: CI reruns the affected checks."

- [ ] **Step 3: `docs/validation-and-release.md`, second `--admin` paragraph** (in "Merge an already-reviewed PR",
  starting "If the helper refuses only because `main` moved"). Replace its first sentence with the detail; keep from
  "On a conflict, integrate `main`…" to the end:
  "If `main` moved since the reviewed base, the helper compares the files main's new commits changed with the files
  the PR changed, both from the newest `main` the head contains (their merge base). A file changed on both sides, a
  deletion on one counting, refuses at once, before the CI wait: the helper names the files, and the way on is
  **Update branch**, whose CI reruns the affected checks and reuses the rest
  ([Reuse after Update branch](#reuse-after-update-branch)). With none, it verifies CI as usual, reads `main` again
  and refuses its own merge with the answer that the direct path is clear for the `main` commit it checked. Then, if
  GitHub shows the PR mergeable with no conflict and no unresolved review conversation, merge with
  `gh pr merge <PR> --squash --admin --match-head-commit <head>`. The answer holds only while `main` is at that
  commit: if it moves first, run the helper again. A rewritten `main`, a `main` commit it cannot read, or over 5,000
  changed files on either side gets no such answer. Only files are compared, not what imports them."
  Wrap lines as the surrounding text does.

- [ ] **Step 4: `docs/joining/pm.md`.** The same clause in "If it refuses only because `main` moved …, merge with
  `gh pr merge …`", and the PM's step on an overlap refusal as the leader answers question 3 (the plan's draft, option
  a): "When it names files `main` changed too: `gh pr update-branch <PR>`, keep `ready-to-merge`, and merge it in a
  later batch once `ci/required` is green on the new head." "No branch update and no CI wait between merges" becomes
  "…between merges otherwise".

- [ ] **Step 5: Check and commit.** `grep -n "main moved" AGENTS.md docs/validation-and-release.md docs/joining/pm.md`
  shows every `--admin` sentence with the new clause. One commit (`Rule text: the direct path after main moved needs the
  helper's "clear" (#5218)`), with the trailer.

---

## Verification

**End to end** (this Mac, macOS; read-only on GitHub; no backend involved):
1. **The real #5199/#5202 history**, after Tasks 1-3 land, in a tester worktree at the feature head:
   `git fetch origin pull/5199/head`; head = `gh pr view 5199 --json headRefOid -q .headRefOid`, main =
   `gh pr view 5202 --json mergeCommit -q .mergeCommit.oid`, base = `git merge-base <head> <main>`; load the helper
   with `importlib` (`python3 -I`) and call `compare_with_main(Path("."), head, base, main)`. Expect `overlap` true
   and `["cli/src/cable/cableSession.ts"]` among the paths.
2. **A preview on this item's own PR**, once it is ready and `ci/required` is green: in a clean worktree at the PR
   head, `python3 scripts/merge-validated-pr.py <PR> --reviewed-head <head> --reviewed-base "$(git merge-base origin/main <head>)" --output <scratch>/preview`
   — **never `--merge`**. Expect `ready` if main has not moved; else an overlap naming files, or, after CI
   verification, the clear answer with live main's sha and the `gh pr merge` command; `main_moved` in the receipt
   with counts only.

**Platforms:** Linux: PR CI's `process-checks` job (`ubuntu-latest`) runs
`python3 -m unittest discover -s scripts/tests -p 'test_*.py' -v`; the planner selects no component suite for these
paths (only `plan`, `process-checks`, `ci/required`). macOS: the tester runs
`python3 -m unittest discover -s scripts/tests -p 'test_merge_validated_pr.py' -v` and the queue tests on this Mac,
plus checks 1-2. Windows: not affected (the helper runs where the PM merges, macOS or Linux).

**What PR CI does not run:** none; no row of the table covers `scripts/` or these docs.

**Local gates:** none. `python3 scripts/local-checks.py --list scripts/merge-validated-pr.py scripts/tests/test_merge_validated_pr.py AGENTS.md docs/validation-and-release.md docs/joining/pm.md`
prints `{}`.

**Two independent security reviews** (required for the merge helper, docs/validation-and-release.md), after the final
review and before the PR is marked ready: two fresh reviewers, briefed separately with the base and head SHAs, the
spec and this plan, neither shown the other's result, searching only `scripts/`, `docs/`, `AGENTS.md` and `.github/`.
Each checks: live main's sha validated before any git argument; git called with argument lists, the fetch by sha only
(`--no-tags --no-recurse-submodules --no-auto-maintenance`, bounded); paths read with `-z` and shown only through
`shown()`; every failure ends without "clear" and nothing merges when main moved; no code from the PR runs that did
not before (main's planner loads from the reviewed base); no path in `main_moved`. Both verdicts go in the PR body.

**PR body** (phase 4): the template's sections; the red-then-green commits; the replay table and method from the
spec's Approaches (100 merges 12-09 to 12-11; today's planner for historic PRs, final PR heads, minutes from each PR's
latest successful run; the replay script stays scratch, not committed); **B** (same files + direct importers, 28 of 73
refused, ~880 runner-minutes a day) named as the next step if a cross-file break ever ships; platforms as above; the
two security reviews; "Local gates: none".

## Decided (leader, 12-11)

1. **Paths:** only the `main_moved` measure is counts-only. The refusal text (the receipt's `error`, `merge.md`,
   stderr) names the overlapping files, as the reuse refusal names a path today.
2. **The clear answer has a status of its own:** `clear`, with its own exit code `4` from `main()` (0 merged/ready,
   3 merged_source_review_required, 1 every other refusal), so the PM's batch checks it in code. The helper still
   makes no write; `main_moved.clear` is `True`. **This overrides the `status == "not_merged"` asserts of Task 2's
   clear test**: it asserts `result["status"] == "clear"` and the exit code through `main()`. Every refusal without
   "clear" keeps `not_merged` and exit 1.
3. **`docs/joining/pm.md`:** the PM's action on an overlap refusal is the PM's answer (asked, the leader recommending
   (a): `gh pr update-branch <PR>` itself, keep `ready-to-merge`, merge in a later batch once `ci/required` is green).
   Task 4's `pm.md` text waits for it; `AGENTS.md` and `docs/validation-and-release.md` do not.
