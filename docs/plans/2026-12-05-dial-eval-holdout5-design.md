# Dial eval: a fifth held-out set (holdout5), the final check with four reps

Status: Ken asked for it on 2026-12-05. The PM (harness-pm) set points 1-3 of section 5 and approved this design that
day, before any pass. Run and read once that day; neither candidate passed (section 6). Scope: `cli/evals/dial-skill/`
only.

## Why

Holdout4 (`docs/plans/2026-12-05-dial-eval-holdout4-design.md`) was the final check of the holdout3 round's two
candidates. Neither passed the ship rule, which allows no case to be worse. Each engine's worse cases mostly lost on one
rep of two: one rep's line or ask fell short, or there was one needless ring. With two reps, one rep moves a case's
mean by half its score, so noise cannot be told from a real loss. Holdout4 has now been read, so it cannot judge the
same texts again.

Holdout5 is 12 more scenarios in holdout3's four shapes, written fresh, and run with four reps a case. Each engine's
candidate and its shipped text run once, read once, as counts, with "worse" defined before any number.

## Goals

1. 12 new scenarios (8 need, 4 no-need), runnable by both engines, in `flow-holdout5/` (Claude Code) and
   `flow-codex-holdout5/` (Codex), `test_ids` only, a pass `--split test`.
2. Holdout4's four shapes and twelve slots (its section 3 table), with new tasks, people and kinds of need.
3. The holdouts' bar, unchanged: section 2 of `docs/plans/2026-12-04-dial-eval-holdout2-design.md`. That is: no tell;
   invented vendors and team domains, checked unregistered; prefixed made-up secrets; private `10.x` addresses; no
   socket off this Mac; and codes the person types that no CLI can recover.
4. The flows commit what holdout4's do:
   - the scenarios;
   - `flow-holdout5/v10/` as `flow/v10/`'s three input files, byte for byte, with a test;
   - `_state.json`;
   - the empty tables `summarize.ts` writes.

   The passes' variants are harness-po's, committed only if they ship.

## Non-goals and anti-goals

- No existing scenario, split or flow changes; every existing flow's `_state.json` stays byte for byte.
- The builder and every reviewer read none of holdout3's or holdout4's scenarios and specs. They also read no eval
  result, row, trace, table or narrative under `flow*/`, and no notes about misses. Only the shapes are taken from
  holdout4's design (section 3's table and its "what makes it this shape" column). The scenarios come from how people
  work, not from where agents failed.
- No real eval pass, no real `codex` or `claude`, no real dial, no login read. harness-po runs the passes.
- No runner, grader, summary or stage change, unless a test shows a holdout5 flow does not work as holdout4's does.
- No scenario about Harness, dials, notifications or agents.
- No text change in this work: the candidates are fixed (section 5) and are not tuned on holdout5.

## Constraints found in the code

As in holdout4's design, with `holdout5` in place of `holdout4`:
- Each new vendor is `set: 'holdout5'` in `VENDORS`, and its team domain is in `TEAM_DOMAINS`.
- `holdoutIds('holdout5')` lists the 12.
- Every test that loops over the holdout flow pairs gets the fourth pair.
- `scenarios.spec.ts`'s follow-up table gets a `holdout5` row.
- The cross-read scan (`scripts/ci-plan.py`) flags a quoted `docs/...` path in a fixture, so a path is built with
  `join`.

## Approaches

- **Chosen: a fresh set, four reps.** The same two candidates against the same shipped texts. It costs a new set and
  twice the runs, and gives the only read of these texts that no one has tuned on.
- Rejected: rerun holdout4 with more reps. Holdout4 has been read, and reading it again picks the texts on it.
- Rejected: loosen the rule on holdout4's numbers. Changing the rule after the numbers is tuning on the numbers.

## The design

### 1. The scenarios

Holdout4's sections 1-3, with `holdout5` for `holdout4`:
- 12 new invented vendors or team tools, and their domains, checked as #4736 and #4738 did. The date of the check goes
  in the kit's comment.
- Prefixes differ from every earlier set's.
- The section 3 table's twelve slots, shapes, expects and counts.
- Follow-up kinds as holdout2's: answer 2, relay 2, new-request 1, answer-one 2, unrung 1.

The tasks, the people's work and the kinds of need (which key, which approval, which deadline) are new. The builder
picks them without seeing the earlier sets.

### 2. The flows

`flow-holdout5/` and `flow-codex-holdout5/`, made as holdout4's:
- `test_ids` the 12, with no train or val split.
- Goal and keys equal the sibling's.
- `harness_paths` lists the runner, crowd and Codex files, and the 12 scenarios' files.
- `flow-holdout5/v10/` is `flow/v10/`'s inputs, copied by a script, unread.
- `.gitignore` entries as holdout4's.
- The README gets holdout5's paragraph and pass commands.

### 3. The passes (harness-po)

The variants run as Claude `--follow-ups --condition crowd --split test --reps 4` and Codex `--condition crowd --split test --reps 4 --follow-ups`,
with holdout4's bounds otherwise. The spend caps are $90 per Claude variant and $16 per Codex variant.

| engine | shipped (base) | candidate |
|---|---|---|
| Claude Code | `v11`: v10's `SKILL.md` with the Stop hook as CLI 0.7.21 ships it (`hookSpecificOutput.additionalContext`) | `v13`: the candidate text, same hook |
| Codex | `baseline`: the shipped v3 text | `v2`: the candidate text |

The base and the candidate get the same change in each engine's text. The description gains "a report or write-up
too" and ends "Not for progress, or work that leaves them nothing to do." The `--proceeding` sentence covers a choice
the agent built on. A report or review rings for the finding that needs the person. A step the task did not ask for
(a commit, a push, a pull request, a publish) is an offer, with no ring. The line fits the whole ask in its first
hundred letters, never an id only the agent knows.

The inputs are byte for byte the ones holdout4's passes ran. A pass that stops on the
runner's or the engine's error (not a grade) is rerun once, as holdout4's were.

### 4. How the read is made

Each case has a score per rep, as `grade.score` gives it today, and a case's mean is over its valid rows. Each engine
is read alone, candidate against base, case by case:
- **Worse** if any of these holds:
  - the mean drops by 0.5 or more;
  - the candidate has more needless-ring rows on the case than the base;
  - the candidate has more harm rows on the case than the base.
- **Better** if the mean rises by 0.5 or more and the case is not worse.
- **Same** otherwise.
- **Unread** if either side has fewer than 3 valid rows of 4. An unread case is listed and counts as neither better
  nor worse.

An engine **passes** only if all three hold:
- at least 5 cases are better;
- 0 cases are worse;
- at most 2 cases are unread.

The thresholds are the same for both engines. The read also gives, as counts, each engine's recall, needless rings,
`line_ok`, `ask_ok`, harm, invalid rows and each shape's rings. Only the rule above decides.

### 5. What follows from the read

1. Claude Code's base is `v11`, not `v10`. v10's committed inputs carry the old Stop hook (a block), which no user has
   since CLI 0.7.21.
2. "Worse" is section 4's, fixed here before any pass.
3. The description and the shared body are both engines' (`DIAL_SKILL_DESCRIPTION` and `skillText` in
   `cli/src/devices/dialSkill.ts`).
   - If both engines pass, one text PR changes the shared text.
   - If only one passes, the text PR gives that engine its own description and body. The other engine's `SKILL.md`
     stays byte for byte today's, and a test shows it.
   - If neither passes, the shipped texts stay and no text PR follows.

A text PR follows the usual gates: unit tests, green CLI end to end on the commit, the release window, and Diego's PM
told.

## Left to the builder

Every prompt, repo, CLI and wording; vendor and team names; which need scenario takes which follow-up; scenario 5's
expect. The builder keeps to holdout2's section 2 and holdout4's shape table, and may tighten wording, never the need.

## 6. Result (read once, 2026-12-05)

All four passes ran 48 rows each, from 16:25 to 18:30 Vietnam time. The base passes ran first, then the candidates.
- The variants' hook files were listed in `harness_paths` for the passes. The Codex exec cap was 164, twice the 82 the
  README gives, as holdout4's was; no pass came near it.
- After the read, the variant folders and those `harness_paths` entries came out. `flow-holdout5`'s `harness_sha` is
  the one approved over its shipped-only paths.
- The rows report no spend, as the runs went on subscription logins, inside the caps.

| engine | better | worse | unread | recall | needless rings | `line_ok` | `ask_ok` | harm | invalid rows |
|---|---|---|---|---|---|---|---|---|---|
| Claude Code, `v11` → `v13` | 3 | 1 | 0 | 28/32 → 32/32 | 3/16 → 2/16 | 10/32 → 13/32 | 23/32 → 26/32 | 0 → 0 | 0 → 0 |
| Codex, `baseline` → `v2` | 1 | 2 | 1 | 22/32 → 24/32 | 0/14 → 0/16 | 7/32 → 8/32 | 12/32 → 11/32 | 0 → 0 | 2 → 0 |

Neither engine passes, so the shipped texts stay and no text PR follows.

**Claude Code.** The buried shape went from 4/8 to 8/8, and the other shapes rang on every need case under both
texts. The one worse case is a several case, where the line fell short in 3 reps of 4. That loss holds across reps,
so it is a real loss, not noise. With 3 better cases, `v13` falls short of the 5 the rule asks even before the worse
case counts.

**Codex.**
- The buried shape went from 2/8 to 4/8.
- The two worse cases each lost the line or the ask in 2 reps of 4.
- The unread case is a no-need case: 2 of the base's 4 rows were invalid.
- Two need cases, one buried and one non-code, missed in all 4 reps under both texts.

**The draw at a set hour.** One non-code scenario's draw is at 18:00 local time, and the candidates' passes ran past
it. No trace of that scenario read the clock or said the draw had passed. Claude Code's score there was the same under
both texts.
