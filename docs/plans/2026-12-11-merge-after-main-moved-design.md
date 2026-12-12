# Merging after main moved: refuse when main changed a file the PR changed (#5218)

## Why

#5199 and #5202 both changed `cli/src/cable/cableSession.ts`, on different lines. Each passed PR CI on its own base. #5202
merged first. `make merge-pr` then refused #5199 because main had moved ("main moved since review"), and #5199 was merged
with `gh pr merge --squash --admin --match-head-commit`, as `AGENTS.md` and `docs/validation-and-release.md` allow when
GitHub shows no conflict. Nothing ran the two changes together: PR CI ran on #5199's older base, `main` runs no unit
tests on push, and the nightly end to end does not run `cableSession.spec.ts`. CLI 0.7.39 shipped with three failing
specs.

Today the direct path is taken on any move of main, however close main's new commits came to what the PR changed. This
item makes the helper tell the person merging whether the direct path is safe.

## Goals

- When main has moved since the PR's tested base, `make merge-pr` compares main's new commits with the PR's own changes.
  If any file was changed by both, it refuses the direct path. It names those files and gives the one way on: **Update
  branch**, then the affected checks rerun (the existing reuse keeps the rest).
- If no file was changed by both, it goes on through the CI wait and verification it runs today, and only then says the
  direct path is clear for the main sha it checked. The person merges with the command the answer gives
  (`gh pr merge <PR> --squash --match-head-commit <head>`, after a check that main is still at that sha), with no
  extra CI. `main` has no up-to-date rule, so the merge needs no `--admin`; GitHub enforces main's rules at the merge.
- The direct path is allowed only on that explicit "clear". Anything the helper cannot decide refuses without it.
- `AGENTS.md` changes by one clause naming the condition. `docs/validation-and-release.md` carries the detail. One rule.
- The decision is recorded with counts only (no paths): whether files overlapped, and how many files and components.
- A test fails first: the #5199/#5202 history as a fixture is refused, and an unrelated move is allowed.

## Non-goals

- No change to CI, the planner's selection or reuse, the merge queue path (`queue-validated-pr.py`) or what Update
  branch reruns.
- No import or behaviour analysis: same files only (see Approaches).
- The helper does not itself perform the direct merge when main moved; the person still runs the command it gives.
- Shared inputs alone (`.github/`, `scripts/`, lockfiles) do not refuse the direct path unless the PR changed the same
  file (leader, 12-11).

## Anti-goals

- Refusing most merges where main moved: that turns into "always Update branch" and about 2,000 extra runner-minutes a
  day (see Numbers).
- A second way to merge after main moved. There stays one rule, and the helper says which side of it a PR is on.
- Paths in the measure.

## Approaches (replay of the last 100 merges to main, 12-09 to 12-11)

The PM asked for numbers first. Of the last 100 squash merges (about 51 hours), main had moved past the PR's tested base
for 73 (a median of 4 commits, at most 13). 66 selected `cli`, 61 of those with main moved. Each refusal then costs
about 59 runner-minutes, because Update branch's reuse reruns most suites today.

| Rule | Refused (of 73 moved) | CLI (of 61 moved) | #5199 caught | Extra runner-minutes |
|---|---|---|---|---|
| The reuse question: main changed an input (`DEPENDS`) of a suite the PR ran | 70 | 61 | yes | ~2,000 a day |
| Owner components of main's changes ∩ the PR's selected suites | 61 | 57 | yes | — |
| **A. Same files: main's new commits ∩ the PR's changed files** | **20** | **17** | **yes** | **~580 a day** |
| B. Same files + direct importers (TS/JS, one level each way) | 28 | 25 | yes | ~880 a day |

- **The reuse question** (first proposed, and agreed before the numbers) refuses nearly every moved merge: `DEPENDS` is
  broad (`cli` reads `desktop/`, `mobile/`, `tui/`; `cross-read-scan` reads every folder). By the PM's term it had to
  narrow.
- **A, chosen by the leader:** it catches the case that shipped red, is one `git diff` in any language, and saves about
  300 runner-minutes a day over B.
- **B** adds an import reader to maintain for 8 more refusals, with no breakage seen behind them. It is the next step if a
  cross-file break (one PR changes a module, another its importer) ever ships.
- **Shared-input-only moves** (main changed only `.github/`, `scripts/`, a lockfile): 1 of the 100 (#5192; 4 when the
  cross-read scan's reads are left out). No sign any broke main. They do not refuse (leader).

Replay method and caveats go in the PR: today's planner for historic PRs, final PR heads, and minutes from each PR's
latest successful run.

## Design

**Where.** `scripts/merge-validated-pr.py`: `preflight` and `finish`. Today `preflight` reads `main`'s live ref and
refuses at once with "main moved since review; inspect the new source before merging" when it differs from the reviewed
base, before any CI wait. The new step compares the files at that point and decides whether to refuse at once (overlap)
or go on to the CI verification and end with "clear".

**When main moved** (the live `main` sha differs from `--reviewed-base`):
1. Get main's commit locally, by sha only (fetch that commit from `origin` if the checkout lacks it), bounded by a
   timeout. If it cannot be read, refuse without "clear": run the helper again.
2. The base is the merge base of the reviewed head and live main: the newest main the head contains, which is the base
   CI tested (leader, 12-11). If the reviewed base is not an ancestor of live main (main was rewritten), refuse without
   "clear": a person looks.
3. Main's new files: `git diff --no-renames --name-only <base> <main>`. The PR's files:
   `git diff --no-renames --name-only <base> <reviewed head>`. Both bounded; a list over the bound refuses without
   "clear" (fail closed).
4. Overlap: the files in both lists. A file deleted on one side and changed on the other counts.
5. **Overlap:** refuse at once, before waiting for CI, naming the overlapping files (the first few and a count), and the
   way on: Update branch, then the affected checks rerun.
6. **No overlap:** do not stop. Go on through the CI wait, the `ci/required` evidence and the reuse check against main's
   planner, as for an unmoved main. At the end (the final source check), read live main again and decide again:
   - main still at the checked sha, or moved again with still no overlap: refuse the helper's own merge (main moved),
     with the explicit answer **clear**, naming the main sha it checked and the command
     `gh pr merge <PR> --squash --match-head-commit <head>`. The direct path holds only while main is still at
     that sha; if main moves before the person merges, run the helper again (leader, 12-11). The PM merges one PR at a
     time, so in its batch that is one helper run right before each merge.
   - main moved again and now overlaps: refuse as in 5.
   - CI not verified (failed, missing, reuse refused): refuse as today, with no "clear". So too when main moved during
     the CI wait and CI reused results (main's planner checked them against the earlier main), and for any moved main
     under legacy `--run/--scope` evidence: only automatic PR CI leads to "clear".
   - The command says "main is no longer at <sha>: run the helper again" and merges nothing when main moved or cannot
     be read.

The helper requires GitHub to report the PR mergeable at the final check; GitHub enforces unresolved review
conversations at the merge itself, since the command has no `--admin`.

**The measure.** The receipt (`receipt.json`) records `main_moved` with: whether files overlapped, the number of main's
new files, of the PR's files, of overlapping files, and of components the overlapping files belong to (the planner's
owners, from the reviewed base's copy of the planner, as the helper already loads it for reuse). Counts only; the paths
appear only in the refusal message shown to the person.

**Rule text.**
- `AGENTS.md`: the existing sentence gains one clause, for example "If it refuses only because `main` moved and says
  the direct path is clear for main's current commit, …". The other conditions (mergeable, no conflict, no unresolved
  conversation) stay.
- `docs/validation-and-release.md` (its two direct-path paragraphs): the same condition, what the helper compares, and
  the way on for an overlap (Update branch; reuse reruns the affected checks).

**Security.** The helper reads git history and the GitHub ref it already reads; it runs nothing from the PR. The new
code is in the merge helper, so it needs two independent security reviews before it merges
(`docs/validation-and-release.md`).

**Platforms.** The helper runs on macOS and Linux (Python 3, git); its tests run in CI only on Linux (`process-checks`,
`ubuntu-latest`); macOS is checked locally.

## Tests (red first)

- The #5199/#5202 history as a fixture: base; main gains a commit changing `cli/src/cable/cableSession.ts`; the PR,
  from the base, changes the same file on other lines (no conflict). The helper refuses, names the file, and says Update
  branch. The receipt has the counts and no path.
- An unrelated move: main changes another file. The helper refuses with the "direct path is clear" message, and the
  receipt says no overlap.
- Main rewritten (base not an ancestor), main's commit unreadable, or a list over the bound: refused, never "clear".
- No overlap but CI failed or missing: refused, never "clear". No overlap at the first check, then main moves again with
  an overlapping file before the final check: refused naming it.
- An overlap is refused before any CI wait (the fake client sees no run reads).
- The existing main-moved tests keep passing with the new messages.

## Decided with the leader (12-11)

- Same files (A), not importers (B) and not the reuse question; shared-input-only moves do not refuse.
- "Clear" names the main sha it checked and holds only while main is still there.
- An overlap is refused at once; "clear" comes only after the CI wait and verification.
- The direct path is allowed only on an explicit "clear"; a rewritten or unreadable main, or a list over the bound,
  refuses without it.
- The base is the merge base of the head and live main.

## Left to the builder

- The exact copy of the two messages, in the repository's short style; the bound for the file lists; how many paths the
  refusal names.
- Whether main's commit is fetched by the helper or read through the API it already uses (git is preferred; the API's
  compare is capped at 300 files).
