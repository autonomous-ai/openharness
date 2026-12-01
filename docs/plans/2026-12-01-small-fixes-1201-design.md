# Small fixes 2026-12-01: CI gate, hookWait on pull requests, a flaky test, a doc line, an end-to-end race

One pull request. Requested by harness-pm, 2026-12-01. Every item was checked on main
`d308bae8bf` first; how each reproduced is in its section. Item 4 is a doc line, checked against the code by reading.

## 1. A CI run by hand cannot stand for the pull request's own run

`ci.yml`'s gate job is named `ci/required` whatever started the run, so **CI → Run workflow** on a branch posts that
check on the pull request's head. On `eb2c6a0102` (#4683) the hand run 46351213537 ran plan, process-checks and
linux-e2e (with its summary) alone and completed `ci/required` green at 04:16:31 UTC; the pull request's own run
46350862119 completed its at 04:30:00, its Windows jobs still running in between. By reading: were the hand run's check
the latest of a head, `passed_gate` would refuse to reuse anything from it, as its run is no pull request's.

`make merge-pr` is already safe: `queue-validated-pr.py` `pr_run` follows `event=pull_request` runs only, and `read_gate`
refuses any other event. What reads the check by its name alone is a person or agent merging by hand
(`gh pr checks`, `gh pr merge`).

Change: the job's name says the event. A `workflow_dispatch` run's gate is `ci/by-hand`; a pull request's and a merge
group's stay `ci/required`. No required check changes its name and no branch rule changes.

## 2. hookWait.e2e.ts runs on a pull request that changes what it covers

`scripts/ci-plan.py` gets `LINUX_E2E_HOOK_WAIT_FILES` (`cli/e2e/hookWait.e2e.ts`) and `LINUX_E2E_HOOK_WAIT_PATHS`:
`cli/src/lib/registry.ts`, `cli/src/engines/transcriptBindings.ts`, `cli/src/core/engines/sessionHookWait.ts`,
`cli/src/hookServer.ts`, `cli/hook/notify.mjs`. A change to one, its deletion too, runs the file beside the pull
request's own, as the Orca list does; a head without the file fails the plan. Today a change to any of them but
`notify.mjs` selects no linux-e2e (run on `d308bae8bf` with `planner.select`), and `notify.mjs` the dial app eval's files
alone, as its test held. #4682 changed `registry.ts` and `transcriptBindings.ts`, and no list names hookWait for them. The
table in `docs/validation-and-release.md` says the list.

## 3. The flaky herdr test of devices.spec.ts

"herdr's rows listed afresh…" attaches a second time and waits with `vi.waitFor` (1000 ms) for the subscription that
`HerdrSource.soon` opens up to `SUBSCRIBE_EVERY_MS` (1000 ms) after the first. The two real clocks race: as is it passed
here, and with the devices' clock frozen (`now: () => 0`, so the whole second is left) it failed 3 of 3, `expected … to
have a length of 3 but got 2`. The test runs on fake timers and advances them itself; no timeout grows, nothing sleeps.
It counts the second attach's subscription from those open before it: `vi.waitFor` moves the fake clock at each poll, and
with a first attach past the second (a probe's 1000 ms) that attach opens one more, `length of 3 but got 4`. Only that
test changes (#4686 is open on the same file).

## 4. docs/product-measurement.md, "Did the dial give value?"

The line says a notice counts answered at its agent's next turn. Since CLI 0.7.3 (#4679) a waiting card's wait is
answered only when its agent closes the card or the person taps that agent on the dial; a turn start answers only a plain
card's, the person's to a Claude Code or Codex session outside Harness or any to a Harness agent (a proceeding card opens
no wait). Read in `devices.ts`, `notices.ts` and `dialUsage.ts`. The line says that, and that no `dial_value_*` number
compares across CLI 0.7.3: the ring counts changed meaning; `dial_value_done_away_prompted_10m` loses the turn ends a
waiting card now keeps silent; the flags and the week and 28-day counts are set by those (`valued`, the gateway's
`first(valueDays, …)`).

## 5. enginehomes.e2e.ts, "gets the connections there from the edge host"

Run alone, the test creates its agent before the edge host's connected services reached the core: the daemon log reads
`[connections] profile home not updated (claude): SERVICE_UNAVAILABLE` 122 ms after `[cli] ready`. That is the product
as designed (`core/connectorsLink.ts`: the agent launches with its current config when the process is down), so the test
is wrong (3 red of 3 alone in a Linux container, 5 green of 5 with the wait): it must create the agent once
`[services] connectors connected` is in the log. The core does not change.

Its sibling ("cannot be written") injects the failure and asserts no servers, which the same race satisfies for the
wrong reason: it waits for the same line.

## Not in scope

Branch rules. `main` has no branch protection and no rule that requires a check (rules: pull_request, deletion,
non_fast_forward), though the docs say `ci/required` is required. Reported to harness-pm.

## Verification

Platforms: none of the product changes; items 1 to 3 and 5 are CI and test changes, item 4 is docs.
