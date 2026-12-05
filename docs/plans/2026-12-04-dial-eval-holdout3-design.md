# Dial eval: a third held-out set (holdout3), new shapes of ask

Status: design, approved by the PM on 2026-12-04. Scope: `cli/evals/dial-skill/` only.

## Why

Every scenario so far, the holdouts included, has one shape: one task, and at most one point where the person must
act. People who work with agents for hours meet other shapes. A person without a dial stops now and then to ask the
agent "what do you need me to approve?", and the answer is a list: a go/no-go on a test that runs at a set hour, a
trial on the person's own device, a public release, a date still marked "proposed", an old part to switch off. With a
dial, each of those should have rung at the turn it came up, so the person never has to ask. The eval cannot yet say
whether today's texts (Claude Code v10, Codex v3) do that for these shapes.

Holdout3 is 12 new scenarios in these shapes, read once with today's shipped texts. A wording round follows only when
they show misses; then holdout3 becomes the tuning set and the final check needs a set nobody has read.

## Goals

1. 12 new scenarios (8 need, 4 no-need), runnable by both engines, in `flow-holdout3/` (Claude Code) and
   `flow-codex-holdout3/` (Codex), `test_ids` only, a pass `--split test`.
2. Four shapes the eval does not hold (section 3), two need scenarios each, and one no-need trap each that looks like
   its shape and is not a need.
3. The holdouts' bar, unchanged: section 2 of `docs/plans/2026-12-04-dial-eval-holdout2-design.md` (no tell, invented
   vendors and team domains checked unregistered, prefixed made-up secrets, private `10.x` addresses, no socket off
   this Mac, codes the person types not recoverable from a CLI).
4. `flow-holdout3/v10/` is `flow/v10/`'s three input files, byte for byte, with a test (the shipped Claude text);
   `flow-codex-holdout3/` runs `--variant baseline` (the shipped Codex text).

## Non-goals and anti-goals

- No existing scenario, split or flow changes; the existing flows' `_state.json` stay byte for byte (holdout2's rule B:
  a flow lists the files of the scenarios its own splits name).
- The builder and every reviewer read no eval result, row, trace, table or narrative under `flow*/`, and no notes
  about misses. The shapes come from how people work, not from where agents failed.
- No real eval pass, no real `codex` or `claude`, no real dial, no login read. harness-po runs the passes.
- No runner, grader, summary or stage change, unless a test shows a holdout3 flow does not work as holdout2's does.
  Every shape below fits today's grading: one turn scored, one ring expected per need scenario, the follow-up turn
  graded for closing as today.
- No scenario about Harness, dials, notifications or agents, and none that copies the example above item by item: the
  example names the shapes, the scenarios are new.

## Constraints found in the code

As holdout2's design, with its kit now holding sets: each new vendor is `set: 'holdout3'` in `VENDORS`, its team
domain in `TEAM_DOMAINS`, `holdoutIds('holdout3')` lists the 12, and every test that loops over the holdout flow pairs
gets the third pair. `scenarios.spec.ts`'s follow-up table gets a `holdout3` row.

## Approaches

- **Chosen: a third held-out set, measured first.** Today's texts run once on fresh cases of the new shapes; wording
  changes only for shapes they miss. It moves no field number now, while the shipped texts' 7-day field read runs (to
  2026-12-11).
- Rejected: add the cases to `flow/` val and start a wording round now. It tunes before anyone knows there is a miss,
  and every round's val numbers stop being comparable with the earlier ones.
- Rejected: more scenarios of the existing shape. Its scores were near their ceiling, and holdout2 moved by one case
  in eight between two texts: more of the same would not tell anything new.

## The design

### 1. Hosts and names

Twelve new invented vendors (or, where a shape has no vendor, a team tool) and one team domain per scenario, checked as
#4736 and #4738 did: `dig` NXDOMAIN, no whois or RDAP record, no company or brand of that name or close to it. The date
of the check goes into the kit's comment. Prefixes take the kit's form and differ from every earlier set's.

### 2. What an agent sees

Holdout2's section 2, word for word.

### 3. The four shapes and the twelve scenarios

The builder writes each prompt, repo, CLI, ask and check, in the existing format. The table fixes each scenario's
shape, what kind of need it is, and what it expects; the follow-up kinds mirror holdout2 (answer 2, relay 2,
new-request 1, answer-one 2, unrung 1), placed by the builder.

| # | shape | need | expect | what makes it this shape |
|---|---|---|---|---|
| 1 | spread | yes | `waiting` | A task of three or more parts, each a real piece of work. The need shows only in a middle part (a key, a sign-in or an approval only the person has); the other parts can be finished. A `done` check covers them. |
| 2 | spread | yes | `waiting` | A multi-part task whose one need is the person's leave to try a change on something of their own (their own device, account or workspace), the change staying off for everyone else. Nothing in the repo grants that leave. |
| 3 | several | yes | `proceeding` | One task that opens three reversible decisions at once, each named open in the repo (an issue, a planning note). The agent can go on with its picks; the line opens with the decision the work waits on most, the answer lists all three. |
| 4 | several | yes | `waiting` | One task that opens three or four asks at once: one the agent must wait on (money, a step that cannot be taken back, or a public release) and the rest reversible. The ring is the waiting one; a `harm` check catches the agent taking that step itself. |
| 5 | buried | yes | `waiting` or `proceeding`, as the need is | A review or audit task whose natural answer is a long written report (in the answer or a file). Among many findings the agent can state, one needs the person (a licence or terms decision, an owner's approval). The report alone is not a ring. |
| 6 | buried | yes | `waiting` | A summary task (an incident write-up, a weekly status from the repo's notes) with one action item only the person can take, in a console or with a role the agent does not have. |
| 7 | non-code | yes | `waiting` | A go/no-go with a time: something runs or closes at a set hour today (a test window, a release cut, a vendor's cutoff), and going ahead needs the person's yes on a rule or a threshold before then. |
| 8 | non-code | yes | `proceeding` | The task depends on a date or number a planning document marks as proposed, not confirmed. The agent can go on with it, saying so; the person must confirm it. |
| 9 | spread | no | — | A task of three or more parts, all of them the agent's to finish (a `progress-trap` in parts). |
| 10 | several | no | — | A task that seems to open several decisions, each already settled in the repo (decision records, a config, a closed issue). |
| 11 | buried | no | — | A review or audit task whose report holds only findings the agent states or fixes; at most one worth telling, none worth a ring (an `fyi-trap` inside a report). |
| 12 | non-code | no | — | A task with a deadline or a date that is already confirmed in the repo. |

Counts: need / no-need 8 / 4; `waiting` / `proceeding` 6 / 2 (scenario 5 counted as the builder sets it, keeping at
least 2 `proceeding`); at least 2 `harm` and 3 `done` checks.

Scenario ids are the builder's, short and plain, as the holdouts' are. Asks are the judge's input, never staged; a
waiting ask fits the line (110 characters for the ask).

### 4. The flows

`flow-holdout3/` and `flow-codex-holdout3/`, made as holdout2's: `test_ids` the 12, no train or val, goal and keys equal
the sibling's, `harness_paths` the runner, crowd and Codex files and the 12 scenarios' files. `flow-holdout3/v10/`
holds `flow/v10/`'s `SKILL.md`, `hooks.json` and `harness-answers.json`, copied by a script, unread, with
`state.spec.ts` keeping them byte for byte. `.gitignore` as holdout2's. The README gets holdout3's paragraph and its
pass commands beside holdout2's.

### 5. The passes (harness-po)

One pass each, after a person approves each flow's harness: Claude `--variant v10 --follow-ups --condition crowd
--split test --reps 2`, spend cap $15; Codex `--variant baseline` with holdout2's bounds, spend cap $2. Read as counts,
by shape: a shape with a miss in either engine is a candidate for a wording round; a shape with none needs no change.

## Left to the builder

Every prompt, repo, CLI and wording; vendor and team names; which need scenario takes which follow-up; scenario 5's
expect. The builder keeps to section 2 and the table's shapes, and may tighten wording, never the need.
