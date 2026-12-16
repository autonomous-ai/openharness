# Passing states and Codex's failed turns on the dial: counts, then one fix (#5547)

## Why

Ken approved #5547 through the PO (2026-12-16), one of four "Needs you" gaps: a state that clears itself in seconds
should stay quiet, and a Codex capacity stop should ring as a failed turn. The PM's terms: count first, from what
exists, then change only what the counts show.

Step 1 found nothing to count from (issue comment 7759306445): no dial count says how often a failed turn or a wait rang,
of what kind, or how soon its state cleared. Reading the code showed that a passing state rings at once, with no wait to
see that it holds, and that a Codex turn outside a Harness pane that fails (on capacity or on its usage limit) reads as an
ordinary turn end, which rings nothing under Needs you.

The leader decided (issue comment of 04:32 UTC, 2026-12-16):
- **Part 1, one pull request: counts.** Fixed-name day counts for both kinds, with no content or ids, in the next CLI.
- **Part 2, a second pull request: the outside Codex failed turn rings as a failed turn,** with capacity counted apart. A
  missing ring is a plain bug and needs no before-counts. It starts with one real Codex run to see whether Codex runs its
  Stop hook on such a turn, and lines up with #5545 (Builder03, a turn that stops with no end).
- **Not now:** the 5 s wait for passing states. It comes only after 7 days of Part 1's counts, as a later item.

## Goals

- Part 1: the dial's day counts say, per computer and day, how many waits and failed turns rang, from which source, of
  which kind, and how many of them cleared within 5 s of the ring.
- Part 2: an outside Codex turn that ends on an error (capacity, a usage limit, any other) rings as a failed turn, and a
  usage limit as a quota stop, as in a Harness pane.

## Non-goals

- No change to what rings, what is silent or how a row looks in Part 1.
- No wait before a ring (a later item, on Part 1's data).
- No change to the dial skill's text or its evals; no reading of terminal titles; no row that leaves Needs you after a
  time with no news (the issue's "not wanted").
- No count of what the person did after the ring: the existing value counts (`dial_value_*`) do that.

## Anti-goals

- A count that carries text, an id, a model name or an account (the contract's rule: fixed names and numbers only).
- A count that changes the ring path's order or timing: counting reads what the path already decided.

## Approaches

1. **Counts in the devices, at the ring and at the clear (chosen, the leader's A).** The devices service already decides
   every ring and hears every clear; it adds to the day counts in `dial-usage.json` the gateway reports. Small, no new
   store, the same path every dial count takes.
2. **Counts in the hook or the core.** The hook does not know whether a dial rang, and the core grows nothing for the
   dial (AGENTS.md, the daemon core). Rejected.
3. **Logs.** `[cable] … rule:failed` lines exist, but logs stay on the computer and are not counted. Rejected.

## Part 1: the counts

### What counts as a ring, a source, a kind and a clear

A **ring** is a wait or a failed turn the devices tell a dial that is attached (`cable.isConnected`), loud, not quiet
(a quiet ask, a quiet quota row under the notify limits, a summary lowered to silent: none of them rang):
- a **wait**: a question the devices ask a dial: an outside agent's prompt waiting on the person, from its hook's
  `needs-input` (`showWaits`, an ask that is not `quiet` and not covered by the window's tab); a Harness pane's question
  (`rule:question`), and a dialog a Harness pane waits on, as a pane question rings it (#5513); a question of another machine's or a cloud agent's that this dial rings;
- a **failed turn**, at each place one rings: a `turn.error` (`rule:failed` in the error branch); a summary that carries
  `failed: true` and rings (its tier not silent, decided here or upstream); a quota stop that rings through
  `quotaStopped` (Claude Code's from the plugin's report, and Part 2's outside Codex).

**One ring a turn.** A failed turn that rings twice (its error, then its quota report within 30 s, #5343) is one ring:
the second adds nothing but its kind (below).

Its **source**, the one place the state came from:
- `harness`: a Harness pane (the core's turn error, failed summary or pane question);
- `hook`: an outside agent's hook (`needs-input`; `turn-error` from `StopFailure` and the engines that copy it; the
  plugin's quota report);
- `herdr_core`: Herdr Core's listing (`hcSource.ts`, its `error` state);
- `listing`: any other host's listing that says `error`;
- `remote`: a cloud agent's or another machine's agent (the fleet's events).

A wait rings today from `harness`, `hook` and `remote` alone; the names say so.

Its **kind**, failed turns only, decided once the turn's ring settles (30 s after the ring, or at the agent's next turn
start, or its leaving, whichever comes first), so a quota report that comes after the turn's error still names it:
- `quota`: a quota stop rang for that turn (`event.quota`, `quotaStopped`, or `quotaStop()` reads the ring's text);
- `capacity`: the ring's text holds Codex's "Selected model is at capacity" (codex-rs `error.rs`, the #5343 fixture row);
- `other`: anything else. An outside agent's error carries no text today, so its kind is `other` unless a quota stop
  came for it.

A **clear within 5 s**: the state that rang is gone within 5 s of the ring **on its own**, with nothing of the person's
in between:
- a wait: its question closes because its source said so (the hook's wait ends, the pane question closes, the remote
  question closes);
- a failed turn: the same agent's next turn starts, or its listed state leaves `error`.

Not a clear on its own, so not counted as cleared: an answer or Reply from the dial, the dial's voice to that agent, a
tap on it, a prompt the person typed to it (`promptSource` `person` or `dial`; for a Harness agent, here, in the cloud or
on another computer, which the devices hear no prompt or window answer of, a turn start or its question's close while its tile is on the window in front, or a turn
start after the dial or a window sent it words since the ring), the window coming to cover the question (`heldOnTab`), and any ring while the person is
with the agent (`outsidePresent`, a Harness agent's tile on the window in front). A wait whose line changed and is asked
again (`showWaits` closes and asks with a new id) is the same ring, neither cleared nor counted twice. An agent that
leaves before its state cleared counts that ring, never cleared, a wait its leaving closed too; a failed turn whose listed
state left `error` within 5 s, before the agent left, keeps that clear.

The 5 s are the issue's "within a few seconds". Each ring's
record (its source, its kind so far, its time, whether the person acted) is kept in memory per agent until its turn
settles (30 s at most), then counted and dropped; at most 64 agents, as the devices' other per-agent records, the oldest
counted and dropped first.

### The names

Fixed names, in `cli/src/lib/dialUsageContract.ts` and its byte-identical backend copy:

| Name | Counts |
|---|---|
| `dial_ring_wait_<source>` | each wait that rang, `<source>` in `harness`, `hook`, `remote` |
| `dial_ring_wait_<source>_cleared_5s` | of those, each whose question closed on its own within 5 s |
| `dial_ring_failed_<source>` | each failed turn that rang, `<source>` in `harness`, `hook`, `herdr_core`, `listing`, `remote` |
| `dial_ring_failed_<source>_cleared_5s` | of those, each whose agent's next turn started, or whose state left `error`, on its own within 5 s |
| `dial_ring_failed_kind_<kind>` | each failed turn that rang, by `<kind>` in `quota`, `capacity`, `other` |
| `dial_ring_installation_days` | a computer that rang a wait or a failed turn that day (a flag, the contract's rule) |

That is 3 + 3 + 5 + 5 + 3 + 1 = 20 names. Each ring's counts are added once its record settles, on that day.

### Where they are read

The daily dial review (`backend/src/analytics/dailyDialReview.ts`) gets one block, "Rings and passing states (7 days)",
with each source's rings, how many cleared within 5 s, and the kinds. The decision on the 5 s wait reads it after 7 days.

### Tests (red first)

- The devices' spec: a hook wait that rings and closes 2 s later counts `dial_ring_wait_hook` and its `_cleared_5s`; one
  that closes 6 s later counts only the first; one the dial answered, the person prompted or the tab covered within 5 s
  counts only the first; one whose line changed counts once; a quiet one and one with no dial attached count none.
- A Harness pane question that rings and closes within 5 s counts `dial_ring_wait_harness` and its `_cleared_5s`.
- A failed turn of each source counts its name and its kind (a quota text `quota`, the capacity text `capacity`, another
  `other`); a hook error followed within 30 s by the plugin's quota report is one ring of kind `quota`; a failed summary
  that rings counts, a silent one does not; the same agent's turn start 3 s later counts `_cleared_5s`, at 6 s does not,
  nor one the person's prompt started.
- 65 agents ringing at once keep at most 64 records; the oldest is counted as it is dropped.
- The contract spec: the new names are in `DIAL_DEVICE_METRICS`, the backend copy is the same bytes, and the backend
  takes them (its report route test).
- The review's spec: the new block reads the names.

## Part 2: the outside Codex failed turn

### What the real run showed (`P1 probe codex-stop`, Codex 0.175.0, 2026-12-16)

A throwaway home, a fake key, a local mock; the TUI with `--no-daemon` in a private tmux server, and `codex exec`:
- **Codex runs no Stop hook on a turn that fails**, in the TUI and in `exec` alike: on capacity (the mock's
  `response.failed` with `server_is_overloaded`, or HTTP 503, retried 4 times in about 3 s) and on a usage limit (HTTP 429
  `usage_limit_reached`). A normal turn runs SessionStart, UserPromptSubmit and Stop.
- **The rollout ends such a turn with `task_complete`** carrying `last_agent_message: null` and
  `error: {message, codex_error_info}`: `"Selected model is at capacity. Please try a different model."` with
  `server_overloaded`; the usage limit's text with `usage_limit_exceeded`. No `error` event, `turn_aborted` or
  `stream_error` comes before it.
- The TUI shows `■ Selected model is at capacity. Please try a different model.` and waits for the next prompt.

So outside a Harness pane (the `harness-device` plugin's hooks; a session Codex's daemon serves runs the same hooks),
the devices never hear such a turn's end from a hook; the observed source finds it by reading the rollout, as an
ordinary end (below), so neither a capacity stop nor a usage-limit stop rings under Needs you. In a Harness pane the core
reads the same `task_complete.error` and rings (`engines/codex/live.ts` `codexTaskError`).

### After #5545 (`main` at `069ce953cc`)

Checked against `main` once #5545 merged (#5560):
- **`checkOnce` is as below.** The owner's read (`openSessions.busy`, the engine kit's `turnOpen` on Codex's rollout)
  gives a yes or no alone: the error is not in hand there, so "no double read" does not hold.
- **#5545's reader says whether a turn is open, not why it ended.** It added `readTurnOpen` (`cable/hosts/lastAnswer.ts`)
  and `codexTurnMark` (`engines/codex/normalizer.ts`): one walk back from a transcript's end to its newest turn mark,
  within 4 MiB and 1 s, read once when a process died (`tick`). Part 2 takes that walk as it is for a second reader,
  `readCodexFailure`: the rollout's newest task boundary (`codexTaskBoundary`) and its error by the core's own
  `codexTaskError`. So Part 2 adds one read, once per outside Codex turn its owner reads over.
- **One ring a turn holds against #5545's Stopped row.** Its tick tells a stop only for an agent that is working or
  waiting (`diedMidTurn`), and its last read takes `task_complete` as the turn's end. A failed turn read as `error` is
  neither, so quitting Codex at its prompt afterwards makes no Stopped row. Part 2 also clears `turnUnderWay` at the
  rollout's error, as `turn-error` does.
- **One ring a failure.** The next turn's start may come before Codex writes its own `task_started` past the 2 s settle,
  so the owner reads idle on the last turn's failed end: `readCodexFailure` gives that end's turn (`task_complete`'s
  `turn_id`, else its byte offset), the source keeps the last one it told per agent in memory, and the same one read
  again ends the turn as before Part 2 (idle after a Stop, else done), with no ring and no failure kept.
- **Accepted:** a Codex that exits before the 3 s check reads its failure (`codex exec`, or a quit within those
  seconds) rings neither, as today: its process is gone before its end is read.

### The change

Today such a turn does end, but as an ordinary one: every 3 s the observed source's `checkWorking`
(`cable/hosts/observed.ts` `checkOnce`) takes a Codex agent still Working with no Stop held, reads its process's rollout
(`openSessions.busy`, `codexTurnOpen`), and, seeing `task_complete`, makes it `idle` (if its session ever sent a Stop) or
`done` with its last answer. Under Needs you a done draws a tile and rings nothing; an idle says nothing at all.

- **Where:** in that same place, one read more. When the owner reads idle, `readCodexFailure` reads the rollout its hooks
  named (`transcriptPath`). When its newest task boundary is a `task_complete` that carries `error.message`, the agent
  becomes `error`, not `idle` or `done`. That message is kept on its entry as its failure until its next turn start, its
  leaving or its session's end. It is masked whole (`maskSecrets`), as a pane's error card is, then kept whole up to
  `QUOTA_TEXT_MAX` (400 characters); a longer one is cut to 400 and marked `…` (`cutMasked`: by character, never inside a
  `[secret]`), as a key the cut fell in would match no shape after it. The mark keeps it past the bound, so it reads as the
  whole text would: neither a quota stop nor capacity.
  - A read that cannot tell ends the turn as today and logs `[observed] turn failure · not read · outside|unread|late`.
  - A start heard during the reads leaves the turn to that start.
  - No watch is added.
- **To the devices:** the source gives the failure by agent (`failureOf`).
  - The outside error the devices tell (`outsideTurn`, `kind: 'error'`) carries it, marked `rollout` as its source, where
    today it carries none.
  - The devices run `quotaStop()` on it. A quota stop goes through `quotaStopped`, as the plugin's report does for Claude
    Code, and takes Needs you's quota row. `quotaStopped` takes the ring's source from its caller: `rollout` here,
    `harness` or `hook` as before.
  - Any other failure rings as a failed turn with its words in the row, as a Harness pane's failure shows its words.
- **A Stop after the error:** Codex runs none on such a turn (the run above). Should one come for the same turn (no
  `turn-start` since the error, so the failure is still kept), it is ignored: a guard of its own, since no `StopFailure`
  guard exists to reuse.
- **One read more, not a double read** (After #5545): the busy read gives no error, so the failure is read once, after
  it, only for a Codex turn its owner reads over. It uses #5545's walk.

The message is the agent's own error text, kept in memory only, never logged or counted; the dial shows it as it shows a
Harness pane's.

### The count

Part 2 adds one source to Part 1's failed-turn names: `rollout`, an outside Codex turn whose end came from its rollout
(`dial_ring_failed_rollout`, `dial_ring_failed_rollout_cleared_5s`). Its kinds are Part 1's `quota`, `capacity`, `other`.
The review's rows follow the list, labelled "an outside Codex's rollout".

### Tests (red first)

- The reader's spec (`lastAnswer.spec.ts`), with temp rollouts: the capacity error and the usage-limit error on the newest
  `task_complete` give their text; a clean end, an abort or a newer start give none; doubt says why.
- The observed source's spec, with that read faked: a Codex turn whose owner reads idle and whose rollout ends on the
  capacity error becomes `error` with its text; with the usage-limit error, the same. A `task_complete` with no error
  still becomes `done` (or `idle`) as today. A Stop after the error is ignored, and the failure goes at the next turn
  start. A start during the read wins. A long text is cut and marked. Such a Codex quit at its prompt then, its place
  alive, tells no stop (#5545).
- The devices' spec: the usage-limit text becomes a quota stop row; the capacity text a failed turn with its words.
- The devices' spec: an outside Codex capacity turn rings as a failed turn and counts `dial_ring_failed_rollout` and
  `dial_ring_failed_kind_capacity`.
- An end-to-end check with the fake Codex engine. It can write such a rollout: its `!fail` writes `task_complete` with
  `error` and runs no Stop. It gains `!fail capacity` and `!fail usage` with Codex's own texts. One case in
  `e2e/dialStopped.e2e.ts` covers a failed turn's one ring, and no Stopped row when Codex is quit at its prompt after it.

## Design (docs/feature-design-rules.md)

Parts 1 and 2. Part 2 adds 2 names, `dial_ring_failed_rollout` and `dial_ring_failed_rollout_cleared_5s` (the backend
deploys first again, as for Part 1), and one failure text per outside Codex agent, in memory.

1. **Growth.** Backend: 20 names (Part 2: 22), three rows each a day (plain, `staff:`, `testing:`), under the 396-day TTL
   (`product_usage_expiry`). Computer: the same names in `dial-usage.json`, 35 days, 128 KiB, each at most
   `DIAL_USAGE_MAX_COUNT` a day; more rings grow a number, never the file. The ring records are in memory, 64 at most, each
   counted and gone when it settles: a wait at 5 s at most, a failed turn at 30 s at most (its kind waits for a quota
   report). Part 2's failure text: one per outside Codex agent, 400 characters and a `…` at most, gone at its next turn
   start, its leaving or its session's end.
2. **Concurrency.** One writer each, as today: the usage sink, the gateway's report. The 5 s records live in the devices'
   one event loop.
3. **Read cost.** The review's `$in` grows by 20 × 3 names for 28 days (at most 1,680 rows; Part 2: 22 × 3, 1,848) on the (day, name) index; its
   plan test covers it. The ring path reads nothing more: one map lookup at a ring and at a clear. Part 2 adds one read
   per outside Codex turn its owner reads over, never per 3 s check: back from the rollout's end to its newest task
   boundary (most often its last record), within 4 MiB and 1 s, as #5545's last read.
4. **Scale.** Constant per computer: a ring adds at most four in-memory counts and a record; the write is the one other
   counts share, at most once in 5 s.
5. **Compatibility.** An older CLI sends none. An older backend drops unknown names when the report also holds known ones,
   and refuses (400) a report of new names alone, which the gateway then drops whole: the backend deploys first. A rolled-back CLI drops them from its file, one by one.
   Part 2's two names follow the same order: the backend that takes them first, then the CLI that sends them.
6. **Migration and rollback.** Nothing stored but counts. Backend release, then CLI release.
7. **Audience.** Names and numbers, read by the team's review alone.
8. **Identity.** The existing signed-in report and its opt-out.
9. **Failure.** A count that throws never reaches the ring (`count`). The file's failures are its existing log lines.
   Part 2: a failure read that cannot tell ends the turn as today, logged in fixed words (`[observed] turn failure · not
   read · <why>`), never the path or the text.
10. **Platforms.** macOS, Linux and Windows, the same code in the devices service (on Windows inside the core's process,
    as the devices run there today).

## Left to the builder

- Where each count sits in `services/devices.ts`, as long as it reads the decision the ring path already made.
- The review block's wording.
