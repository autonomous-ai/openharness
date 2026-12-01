# Claude Code's lists are never ended by Harness, and a renewal of up to about 12 s is saved: design

One pull request (2a-2), on #4689's `cli/src/lib/engineProcess.ts`. Requested by harness-pm, who chose the light option below.

## Intent

Harness asks Claude Code for its `/model` and `/` command lists (`engines/claude/lists.ts`) with `claude -p`, and ended it with
SIGKILL after every answer and at 15 s, and with the process that asked (the tie, Windows' job). Claude Code renews a login that is
due beside its answer, so Harness could cut that renewal; and a killed `claude -p` leaves its session record behind.

**Goals.** No signal from Harness ends it. A renewal that takes up to about 12 s is saved. The lists people see come when they do
today. Its session record goes, because it ends by itself. One that never ends is said and bounded.

**Promised, and not.** Promised: Harness does not cut it. Not promised: a renewal slower than about 12 s. Claude Code ends by itself
about 2 s after its input ends and cuts what is under way; that is its own.

**Not here.** Sign-in status (2a-1). One-shots, the provider move, `codex queue`, sign-in, the other engines (2b). Plugin commands and
`claude mcp list` (plugin-no-kill). Agents' panes.

## What is known

Measured in a Podman container with no network, Claude Code 2.1.332, Linux arm64, a dummy login in a file, a local stub. **No real
login has been seen lost by any of this**; the stub is not the vendor's server. Runs in brackets. Not measured: macOS, Windows, other
versions.

| Case | Result |
|---|---|
| Login due, input closed 10 s after the start, renewal of 3 s, 8 s, 11 s | saved, 15 of 15; exit at 10.0, 10.0 and 11.1 s |
| The same, renewal of 15 s | cut, 5 of 5; exit at 12.0 s |
| Input closed at the answer, renewal of 20 s | cut, 6 of 6; exit 2 s after |
| A second one in the same home 1 s after a first that is renewing (8 s), its input closed at its answer | it asks for no renewal, answers at 1.7 s, ends at once; the first one's renewal is saved, 5 of 5 |
| The same, both held 75 s, renewal of 25 s | the second asks for none, the first's is saved, 5 of 5 |
| Input closed 40 ms after the start, before the answer | the answer still comes, at 0.2 s, 5 of 5 |
| Its session record files, in the Claude home | gone when it ends by itself, 5 of 5; left when killed, 5 of 5, and not removed by the next run in about 2 s |
| Four started together in one home, renewal of 8 s, three closed at their answer, the first started held | one renewal in 3 of 5; in 2 of 5 a second one was started and one of the two was cut: the one held is not always the one renewing |
| The process that asked goes (input and output pipes both break), before the answer or after it | Claude Code ends by itself with code 0, about 2 s later, and its record files go, 30 of 30. A renewal of 1.5 s is saved, 10 of 10; one of 8 s is cut, 10 of 10 |
| Real memory (proportional) while it waits | one 168 MB; four at once 456 to 459 MB; eight at once 826 to 839 MB (3 each) |

The first two rows closed the input 10 s after the **start**; the decision below counts 10 s from the **answer**. The answer came 0.2
to 1.7 s after the start in these runs (0.5 to 1.5 s with eight at once), so the decision's mark is that much later than the one measured.

Read: two processes ask, the Claude engine worker (models; its caller waits 1 s and the read goes on to fill the cache) and the models
service (commands; up to 15 s). On Windows both are the core's process. Each keeps an answer 30 minutes per home, folder and version,
and that does not change (the model list depends on the project's settings files, measured). No reader of the records in this
repository is misled by one left behind.

## Approaches

- **A, chosen: close the input 10 s after the answer, untied, no signal, no holder.** Saves a renewal of about 12 s or a little more.
- **B: hold it 75 s**, past Claude Code's two attempts of 30 s. Saves more, for a 170 MB process per list for 75 s, a holder process
  (the worker exits within that time), a folder that Windows cannot delete meanwhile, and a cap that phones meet. Too much for the case.
- **C: close at the answer.** Cuts every renewal longer than about 2 s. That is what the measurements say Harness would be doing.

## Decided (`engines/claude/lists.ts`)

- **Start:** `startEngine`, input and output pipes, stderr dropped, the same arguments, environment and folder as today. Untied. A
  throw (ENOENT and the rest) is null, as today.
- **Answer:** the first answer or refusal settles the read at once; its output is then read and dropped. 15 s with none: null, as
  today, and a late answer still fills the cache.
- **End:** its input closes 10 s after its answer, or 25 s after its start when it has not answered. Counted from the answer, not
  the start, because a slow computer answers late. Nothing signals it. All its timers but the 15 s count awake time, as Codex's
  3 minutes now do: on macOS and Windows a sleep would spend plain ones, and the input would close at the wake.
- **Output:** past 8 MiB with no answer it is read and dropped. That ends nothing: null at 15 s, the input closed at 25 s.
- **Waiting:** at most 4 processes of one Harness process wait (have answered, their input open). A fifth closes its input at its
  answer, with no signal; a renewal it is making then has Claude Code's own 2 s. Nothing is queued: no list comes later than today.
- **Bound:** one that still runs 10 s after its input was closed is *left*: one log line
  (`[lists] claude left running · pid N`, `… ended · pid N`; no path, output or account). With 4 left in a home, a new ask in that home
  is answered from the cache whatever its age, else null, as when Claude Code did not answer. Another home is not touched by it.
- The rest (the cache, `LISTED_WAIT_MS`, one read in flight per key, the parsers) is untouched.

## Limits, not fixed here

A renewal slower than about 12 s. The fifth waiting process of a burst: what it is renewing then can be cut (seen in 2 of 5 bursts of four where
three closed early). With its input open 10 s more, Claude Code has time for background work of its own that the kill used to cut;
not measured. A worker, or the daemon, that goes while one waits: its end
closes the input and breaks the output pipe: Claude Code ends by itself about 2 s later, and cuts a renewal that is longer.
A sleep: what was left of a timer, less at most 2 s, is what is left at the wake, so on a computer asleep in the ninth second
the input closes about 1 s after the wake. What Claude Code itself starts (an `apiKeyHelper`)
outlives it; it used to be ended with the group. Windows: the folder stays in use until it ends, and a worktree deleted in that time
can be refused, as that is tried once; one hidden Node more per list. Files an earlier version left in a Claude home are Claude
Code's and are not touched.

## Constraints

Two product files change: `engines/claude/lists.ts`, and `lib/codexRateLimits.ts` for its 3 minutes alone. Core untouched (none of
these files is in `architecture.coreFiles.txt`; on Windows they run in the core's process). macOS, Linux and Windows. No new
setting. No string names a login file (`src/loginReads.spec.ts`). Fake engines only. The text is plain.

## Tests that must fail first

A fake `claude` that records each signal and the end of its input. No signal after the answer, at 15 s, at 10 s, when its starter is
killed (it goes by itself); the input is open until 10 s after the answer, closed then, and at 25 s when unanswered; a late answer fills
the cache; the fifth waiting one closes at its answer; the 4 left of a home, the cache whatever its age, one ended frees
its place, the log lines; a home's read and another's apart; timers unref'd, no process kept alive by them. The existing list specs keep what they pin
(caching, parsing, 1 s wait), with the injected start changed. A real-process spec off Windows and a Windows real spec.

Before and after, with a fake `claude`: time to the answer, processes and memory while one waits (Linux; macOS not measured).

## Design (docs/feature-design-rules.md)

Stores and syncs nothing. 1 growth: at most 4 waiting processes, and a home with 4 left starts none (those already
running can still become left), in memory. 2: one set and one map, in one process. 3: unchanged. 4: above. 5 to 8: none, and
the person's own account. 9: sections above. 10: above.
