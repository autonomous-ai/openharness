# The plugin's Stop report, counted

2026-12-01. Status: approved by harness-pm (2026-12-01). Written against `593c712f59`.

## Intent

The Harness Device plugin's Stop hook tells the devices about each stop (Part 5 of
`2026-11-26-needs-you-right-design.md`). Only the yeses are counted (`dial_nudge_<e>`), so when few come nobody can tell a
plugin that never runs from one that runs and finds no question. These counts say whether the report arrives, how often,
and how many of the stops end on a question, rung or not.

**Goals:** per computer and UTC day, for Claude Code and for Codex: was a stop heard; how many; how many ask; how many
of those had rung.
**Non-goals:** which session, agent, app or folder; why a stop did not come; `codex exec` (below).
**Anti-goals:** a changed answer or timing of the second look; a new message, hook, report or recipient; a zero read as
"the plugin is broken".

## Approaches

- **A. The devices count the report as they take it (`nudged`, `services/devices.ts`).** Nothing new is sent or read. A
  stop whose report does not arrive is not counted. **Picked:** the report is the act to be measured.
- **B. The hook's own process counts.** It would also see reports that do not arrive, but writes a file at each stop from
  a process that must stay fast, beside the one writer the counts file has. Dropped.
- **C. Read the `[device] nudge` log tally.** Logs are not collected, and are a debug line. Dropped.

## Names

Eight in all, four an engine (`claude`, `codex`), in the contract's existing engine list `DIAL_SKILL_ENGINES`:

| Name | Counted |
|---|---|
| `dial_stop_<e>_installation_days` | 1 a computer a day: a stop was heard |
| `dial_stop_<e>` | each stop heard |
| `dial_stop_<e>_ask` | those whose report says `ask: true` |
| `dial_stop_<e>_ask_rang` | those asks whose agent ran `harness device notify` in this turn |

So `_ask` less `_ask_rang` is "ended on a question and had not run notify", of the stops heard. It is never called "needed
the person and did not ring".

Both contract copies (`cli/src/lib/dialUsageContract.ts`, `backend/src/types/dialUsage.ts`, the same bytes) get one line,
after the second look's:

```ts
  // The plugin's Stop reports (docs/plans/2026-12-01-dial-stop-counts-design.md): each stop the devices were told of,
  // those that end on a question, and those of them whose agent rang in that turn.
  ...DIAL_SKILL_ENGINES.flatMap(e => [`dial_stop_${e}_installation_days`, `dial_stop_${e}`, `dial_stop_${e}_ask`,
    `dial_stop_${e}_ask_rang`] as const),
```

The report's allowlist, the file's, the flags and the review's read are all built from that list.

## When

`nudged` counts once per report taken, whatever it answers, through a new `stopHeard` (`cable/dialUsage.ts`): the flag, the
stop and, for an ask, the ask and whether its agent rang. It keeps no state, asks for no dial attached (as the skill's flag
does), and runs inside `count`, which nothing it throws can leave: the answer is the same.

Rang is `rangThisTurn.has(agentId)`, the set the second look's `notice` answer reads, for the agent id it already works
out (`callerOf`), read before the answer; for an ask with no dial attached too. Nothing else is read.

- **Once a stop.** The hook sends one message and never again; the listener hands each taken message on once.
- **Only a session whose skill is on.** The hook reads that before it sends (`deps.acts()`), as only it knows its home;
  the devices take its word, as the second look does.
- **Not a headless run, not Harness's own one-shots**: the hook sends nothing for them.
- **Not a malformed message** (refused) **and not one past the listener's rate** (429): neither reaches `nudged`.

The core, the hook, the message, the protocol, the skill, the plugin and the firmware do not change.

## What the counts mean, said in `docs/product-measurement.md`

One row, "Does the plugin's Stop hook report?", with:

- **The flag proves** that on that computer and day a session of that engine ran Harness's Stop hook with the dial skill on
  in its home, outside headless runs, and the devices took its report, with or without a dial attached. For Codex that
  includes that the hook is trusted.
- **No flag proves nothing by itself:** no session that day, only headless ones, the plugin or skill off, the hook not
  trusted (Codex), an engine too old for Harness to set the plugin up (Claude Code before 2.1.287, Codex before 0.172.0),
  an older CLI, the devices not running, signed out, or a report that did not arrive. **These counts cannot tell "not
  trusted" from "no turn":** a computer that has the skill, and whose person used no Codex that day, has no flag either. The
  right denominator is the computers where that engine ran, and no count is exactly that. The nearest is
  `dial_hooked_<e>_installation_days`, which counts only with a dial attached and includes headless runs and sessions with
  the skill off, so a share of it reads low; `dial_skill_<e>_installation_days` includes computers where it did not run.
- **A stop is a report, not a turn.** A stop sent back (by a yes, or by another plugin's Stop hook) stops again and counts
  again, and that second stop never counts as an ask, even when its answer ends on a question. `_ask` over stops reads low
  by those.
- **An ask is a question mark in the answer's last 400 characters,** the second look's own test: a rhetorical one counts, a
  question with no mark does not.
- **Rang is that the agent ran `harness device notify`,** whatever came of it: shown, limited, no dial, held quiet, or a
  proceeding notice. It is not a ring the person heard. A notice that names no session is no agent's.
- **`_ask_rang` reads high:** "this turn" of an agent outside a Harness pane is since the person's or the dial's last
  prompt to it, and another session's message does not start a new one, so an earlier ring counts again. A pane's turn is
  since its first card, heard only while a dial is attached: with none, its ring stays.
- **`_ask_rang` reads low:** a prompt the person types in the middle of a turn, a cron or a `/loop` prompt clears the ring.
  So does a restart of the devices, an agent that comes under another id, and 64 other agents' later rings.
- **Before the second look.** The ask and the ring are read as the report comes, so a ring after a yes is not in
  `_ask_rang`, and these are never added to `dial_nudge_*`, whose yeses are in `_ask`.
- **A question mark is not a need:** an offer to do more counts as an ask, and a need with no question mark is in neither.
  `_ask` less `_ask_rang` is too many by the first and too few by the second, and it also holds the person being with
  the agent and no dial attached.
- **Codex is not compared with Claude Code.** Each is read against itself, over time.
- **How it is read first:** `dial_stop_codex_installation_days` over `dial_hooked_codex_installation_days`. Near 0 says the
  hook does not report; under about 70 % says nothing yet, for the reasons above. The same share of Claude Code is the
  control.
- **Who started the turn is not told.** A turn another session's message or a cron prompt started counts as any other. A
  session in a Harness pane counts too.
- **Headless by each engine's own sign:** Claude Code whose `CLAUDE_CODE_ENTRYPOINT` begins `sdk-` (`claude -p`, and an
  app built on its SDK) and Codex whose rollout's first line says `exec` or `mcp`. A rollout that cannot be read is taken
  for a real session, so a few `codex exec` stops can count.
- **Lost:** a stop while the devices restart or before they know the sign-in, over 16 a second on the computer, and, on
  Windows, one whose pipe proof does not end in the hook's 5 s. One heard past the hook's 300 ms still counts.

A limit of the review says in one sentence that no flag does not tell "not trusted" from "no turn", and that asks with no
ring include a person with the agent and no dial attached.

## The review (`dailyDialReview.ts`)

In "Dial skill", for each engine, before its second look rows, each against the engine's own stop flag, so fewer than five
computers (by the largest single day) shows `<5` in both columns. An engine with no flag has no row; one with a flag and no
ask shows 0, as 0 is the signal.

```
claude: stops heard (computer-days; stops)
claude: stops that ask (computer-days; stops)
claude: stops that ask, rang in that turn (computer-days; stops)
codex: stops heard (computer-days; stops)
codex: stops that ask (computer-days; stops)
codex: stops that ask, rang in that turn (computer-days; stops)
```

## Not in this change: `codex exec` among the hooked agents

Proposed, not built. The hooked count is taken in the devices' process, at an agent's first turn of the day. Telling `exec`
there means that process opening the rollout a hook named, synchronously: a path on a stalled share would hold every dial
(`observed.ts` refuses such paths for that reason), and `codexHeadless` lives in the folder no service may load. The other
two places, the hook (which reads that line already) and the Stop message, are not to change here. A flag also cannot split
agent-days: it would need a count beside it. It is a task of its own.

## Data that leaves the computer, in plain words: did it ask, and had it run notify

Eight more numbers in the usage report this computer already sends to Harness: on this day, did
Claude Code (and did Codex) finish a turn with the dial's plugin on, how many times, how many of those answers had a question
mark near the end, and in how many of those the agent had already run the dial's command. Never the answer, the question, the session, the agent, the
folder, the app or the time of day.
Only while signed in, and off with "Share product usage data". Nobody new receives it; the team reads totals, and fewer
than five computers shows `<5`.

## Design (docs/feature-design-rules.md)

1. **Growth.** Backend: at most eight names, three rows each a day (plain, `staff:`, `testing:`), under the 396-day TTL.
   Computer: the same names in `dial-usage.json`, 35 days, 128 KiB, each at most `DIAL_USAGE_MAX_COUNT` a day; many stops
   grow a number, never the file.
2. **Concurrency.** One writer each, as today: the usage sink, the gateway's report.
3. **Read cost.** The review's `$in` grows by 8 × 3 names for 28 days (at most 672 rows) on the (day, name) index; its plan
   test covers it. The hook and the devices read nothing more.
4. **Scale.** Constant per computer. A stop makes at most four in-memory adds and, at most once in 5 s, the write other counts
   share; the numbers of that write are in the pull request.
5. **Compatibility.** An older CLI sends none. An older backend drops the names and keeps the rest. A rolled-back CLI drops
   them from its file, one by one.
6. **Migration and rollback.** None stored. Backend release, then CLI release.
7. **Audience.** Names and numbers, read by the team's review alone.
8. **Identity.** The existing signed-in report and its opt-out.
9. **Failure.** A count that throws never reaches the answer (`count`). The file's failures are its existing log lines.
10. **Platforms.** macOS, Linux and Windows, the same code; Windows' losses are above.

## Tests (red first)

- `dialUsageContract.spec.ts`: the eight names, two of them flags. `productUsage.test.ts`: the route takes them.
- `dialUsage.spec.ts`: a stop that does not ask, an ask, an ask that rang, each engine, no dial attached, the flag once a day.
- `dialUsageFile.spec.ts` or `devices.spec.ts`: a count stays at `DIAL_USAGE_MAX_COUNT`.
- `devices.spec.ts`: every answer word (`yes`, `no ask`, `no dial`, `notice`, `present`, `nudged`) counts one stop, and
  answers as before; an ask whose agent rang and one whose did not; a notice answered `limited` or `no dial` is a ring
  still; a relayed turn does not clear it, the person's prompt does, and a pane's first card does; a stop that does not ask
  never adds to `_ask_rang`, even after a ring; `_ask_rang` is at most `_ask` in every case; a session no list holds; a
  refused message counts nothing; a count that throws changes no answer.
- `stop.spec.ts` already holds that a headless run, a one-shot and a skill not on send nothing: unchanged.
- `dailyDialReview.test.ts`: the rows, `<5`, 0 asks and 0 rang shown, the team apart, the order, the limit. The integration test: the
  names end to end.
- `e2e/dialUsage.e2e.ts` (CI): the reports it already sends are counted, nothing else in the file or the wire.

## Left to the builder

The order of the new tests, and the limit's wording within the meaning above.
