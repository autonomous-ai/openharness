# The harnesses an agent may start follow the tab's pane cap (#5656)

## Why

An agent may have 8 live harnesses and a computer 40 (`SPAWN_LIMITS`, `cli/src/agentClient/commands.ts`). A person with a
full tab hears "I'm at my 8-agent cap" long before the tab is full. Ken, 2026-12-18: both limits equal the tab's pane cap.

## What changes

- `cli/src/agentClient/commands.ts` gets one constant, `DESK_MAX_PANES = 128`, named as the backend's. `livePerHarness` and
  `livePerMachine` are both that constant.
- `depth` (1) and the start rate (20 in 10 minutes) stay. They are what stops a runaway: 128 harnesses take one agent at
  least an hour to start.
- The refusals, `harness help`, the MCP instructions and `whoami` already print the limits or the counts, so they follow by
  themselves. The comments and test names that say eight and forty change.
- No new setting.

## How the CLI stays equal to the backend

The CLI ships without the backend, so it cannot import the number at run time. A CLI test reads
`export const DESK_MAX_PANES = <n>` from `backend/src/lib/desk.ts` and fails when it differs from the CLI's, or when the line
is not there. #5642 adds the same kind of test for the apps' copies (`mobile/test/desk_write_bound_test.dart`).

A pull request that changes only the backend's cap must run that test. Today it would not run the CLI's suite, so
`backend/src/lib/desk.ts` joins the CLI's inputs in `scripts/ci-plan.py` (`DEPENDS` and `PR_READS`), with its line in
`scripts/tests/test_ci_plan.py`.

## Approaches

- **A constant in the CLI and a test that reads the backend's (chosen).** The way the CLI already holds its engine labels to
  the Desktop's (`engineLabs.spec.ts`) and its device ack to the backend's (`deviceAck.spec.ts`).
- A shared JSON file that each side reads: a new file for four codebases in two languages, for one number.
- The daemon asks the backend for the cap: a request and an offline case for a number that changes about once a year.

## To decide: the core's watch bounds

`cli/src/core/toolWatches.ts` copies both limits. `TOOL_WATCH_MAX_AGENTS = 8` is what one `harness wait` or `watch` may follow
by push, and `TOOL_WATCHES_MAX = 64` is "above the 40". Left alone, an agent waiting on 9 or more harnesses in one command
looks every 3 s instead of being told, and both comments become wrong.

- **My pick: raise them here.** `TOOL_WATCH_MAX_AGENTS = 128` and `TOOL_WATCHES_MAX = 160`, held to `SPAWN_LIMITS` by the same
  test. Two numbers in one core-listed file, so it needs the `cli-core` receipt. Still bounded: at most 160 watches of 128
  harnesses.
- Or leave them, and note it. Nothing breaks: the command polls, as it does today past 8.

## Tests, failing first

1. `SPAWN_LIMITS.livePerHarness` and `livePerMachine` equal the number in `backend/src/lib/desk.ts`; `depth` is 1 and
   `perWindow` 20.
2. An agent with 127 live harnesses may start one more; with 128 it is refused with "You have 128 harnesses running…". The
   computer's limit refuses at 128 the same way.
3. The start rate still refuses the 21st start in ten minutes, now well before the live limit. The existing case assumes the
   rate is above the live limit, so it is rewritten.
4. `test_ci_plan.py`: a change to `backend/src/lib/desk.ts` alone selects the CLI's suite.

## Order and platforms

It merges after #5642, which makes the backend's number 128. Until then test 1 fails on this branch, which is the gate that
keeps the computer's limit from dropping to 20. The same on macOS, Linux and Windows: numbers only. A computer gets it with
its next CLI update.
