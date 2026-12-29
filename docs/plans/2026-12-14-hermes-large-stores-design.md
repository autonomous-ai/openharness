# Hermes sessions on large native stores (#5291)

Item #5291; input: outside PR #5216 (Tonbaumeister), credited, closed in favour of this one. Leader02 stood in for the
user; decisions quoted from issuecomment-7685743087 and issuecomment-7685829758.

## Intent

Hermes sessions vanish from Harness once the Hermes stores of one machine (`state.db` with its `-wal` and `-journal`,
in the default home and every profile) total more than 64 MiB. `readStorePool` (`cli/src/engines/kit/storePool.ts`)
refuses the pool on file size before any SQL runs, so hook admission (`hookServer.ts` `inspectHermesKind`,
`hermesCreationPane`) and session repair (`lib/sessionRepair.ts`) hold. Hermes keeps its whole conversation history in
the same file, so any heavy user passes 64 MiB; PR #5216 reproduced it on Windows with ~292 MiB across profiles.

The fix makes those sessions show again on macOS, Windows and Linux, with no new risk to the core.

## Why the 64 MiB cap exists, and what it really bounds

The cap came with #1120 (2026-10-09), before the core read SQLite on threads of its own (#1906, `lib/sqliteThread.ts`).
It stood in for "a native read does bounded work". Measured on macOS arm64, Node 24.22.2, SQLite 3.53.4 (test stores
only, one fresh process per read):

| Store | Today's pool queries | Peak RSS |
|---|---|---|
| 64 MiB / 512 MiB / 2 GiB, history in another table | ~1 ms (probes + 8,193-row scan + point read) | 46 MiB (Node alone: 43) |
| 256 MiB value in a selected column (`cwd` / `source`) | 90-112 ms | 304 / 557 MiB |
| same, guarded with `octet_length(x) <= n` | ~47 ms | 48 MiB |
| 8,193 sessions × 30 KB stored before `cwd` (256 MiB table) | 67 ms | 57 MiB |
| worst walk, 8,193 rows × 64 KB / 128 KB stored before the selected columns (512 MiB / 1 GiB) | 103 / 195 ms | 57 MiB |
| 256 MiB primary key beside the one looked up (point read) | 64 ms | 302 MiB |

So the file size is a proxy. What costs memory is a large value SQLite materializes: a selected column, or a key the
index seek compares. What costs time is the bytes the bounded queries walk (overflow chains of the rows before the
selected columns), which can reach the store's size.

## Decisions (Leader02, user's stand-in)

- Fix only, in the core: no new record, setting or feature there. No child process: the reads stay on the core's read
  threads (#1906), the one way the core reads SQLite. A read there cannot be killed, only given up on at the deadline;
  that bounded-but-unkillable cost is accepted, as it already is for a Devin read on a 36 GB store.
- `octet_length` guards on every selected column, so a large value is never loaded.
- The WAL and journal cap stays.
- A finite whole-pool ceiling stays, raised from 64 MiB only as far as the measurements support: at the new ceiling,
  the worst sessions-table walk that can be built (large values stored before the selected columns, 8,193 rows) must
  finish well inside the 2 s lookup deadline on the slowest platform measured, Windows included. That number, its time
  and its peak RSS go in the PR.
- A refused pool is seen: a log line with a name and the reason, no paths or content, as today.
- Same cause: other engines' store reads with the same file-size cap get the same treatment if they share this code.
- Every existing fence stays: schema and primary-key checks, file evidence and its final verification, row and reply
  ceilings, the 2 s deadline. Red test first. macOS `cli-core` receipt, plus Windows (Dell) and Linux runs.

## Goals, non-goals, anti-goals

- **Goal.** A Hermes pool over 64 MiB, up to the new ceiling, is read: its sessions admit and repair as on a small pool.
- **Goal.** Memory per read stays flat whatever a selected value's size; time per lookup stays bounded by the ceiling.
- **Non-goal.** Reading pools of any size. Past the ceiling the pool is refused, named, as today.
- **Non-goal.** Changing how other engines read their stores (opencode, kilo, Devin, OpenClaw) beyond the shared
  reader change below.
- **Anti-goal.** A process, a second read path, a setting or a new stored record in the core. A raised ceiling with no
  measured worst case behind it.

## Design

1. **Guards on what is selected.** Every column a pool query selects is read through `octet_length(x) <= n` (SQLite
   reads the stored length, not the value), replacing today's `length(CAST(x AS BLOB))`, which loads it:
   - `HERMES_ID_SQL`, `HERMES_SOURCE_SQL`, `HERMES_CREATED_SOURCE_SQL` (`engines/hermes/contract.ts`), same limits as
     today (128 bytes; NUL check kept);
   - session repair's `cwd` (4,096 bytes) in `lib/sessionRepair.ts`;
   - `HERMES_SESSION_PANE`: `s.id` through the id guard, `m.value` guarded before `json_extract` (1 MiB, its reply cap);
   - the pool's own schema probe (`sqlite_schema.sql`, 16,384 bytes) in `storePool.ts`.
   Semantics stay: an oversized value reads as NULL, which each caller already treats as invalid or absent.
2. **A hard value limit on the pool's reads (my call).** `readStorePool` asks each of its reads for a value limit equal
   to that read's reply cap; the native reader (`lib/sqliteBuiltin.ts` `NATIVE_READER`, in-thread and on the read
   threads) sets the connection's `limits.length` to it before the statement runs, and back to SQLite's default
   (1,000,000,000) for every read that asks none, since handles are cached and shared with the other engines. SQLite
   then refuses, with "string or blob too big" and without loading it, any value over the limit that a pool query
   loads unguarded (selected, or passed to `length`, `substr`, `json_extract`, `CAST`, `LIKE`): measured, an unguarded
   256 MiB `cwd` fails at 48 MiB RSS instead of reaching 304 MiB; `typeof`, `octet_length` and skipping a large column
   still work under the limit. A refused read is `transient`, so the lookup holds, as on any unreadable store. This is
   the code that enforces item 1 (code over prompts). **Pool reads only:** other engines' queries call `json_extract`
   on values larger than their reply caps (Devin's `chat_message`, OpenClaw's filter, opencode's turn lookup), so a
   limit there would fail reads that succeed today. Where the binding has no `limits` (a Node older than the shipped
   24.22) or the read goes to the `sqlite3` CLI, item 1 bounds every guarded column. A column declared REAL cannot
   be guarded (`typeof` and `octet_length` load its value whole), Hermes's own `started_at` included: on the shipped
   Node the value limit fails such a read as `transient`; without `limits`, or on the CLI, only the ceiling bounds it
   (Leader02, plan question 1).
3. **The ceiling.** `MAX_POOL_BYTES` (aggregate of DB + WAL + journal of the distinct stores, as today) is raised to the
   value the measurement supports. A separate aggregate cap on WAL + journal bytes stays at 64 MiB (opening a store
   reads its WAL). The refusal reasons name the limit (`the native store pool exceeds the <N> MiB read limit`,
   `the native store journals exceed the 64 MiB read limit`) and reach the existing hold and log lines unchanged.
4. **The measurement.** A bench script (in `cli/scripts/`, adapted from #5216's `large-hermes-identity-bench.ts`) builds
   test stores and times `readStorePool` end to end, in a fresh process, with peak RSS: (a) one store at the
   candidate ceiling with history in another table; (b) the worst walk at the candidate ceiling (8,193 rows, large values
   stored before the selected columns); (c) six stores totalling the ceiling; (d) the largest primary key the ceiling
   allows beside the one looked up. Run on macOS (Mac Studio), Windows (Dell) and Linux (the Podman machine on the
   Mac Studio, store on the VM's own disk). Each case: five fresh-process samples from a warm file cache, plus on Linux
   five samples after dropping the VM's page cache (the one platform where a cold read can be forced without the
   user's password); macOS and Windows cold reads are not forced and the PR says so. **Rule (proposed, Q2 and Q3
   below):** the ceiling is the largest of 256 MiB, 512 MiB, 1 GiB whose worst warm sample of (b) and (c) on the
   slowest platform is at most 500 ms (a quarter of the deadline), whose worst cold Linux sample is under 2 s, and
   whose (d) peak RSS is at most 1 GiB (one read; two read threads can hold two). On macOS (b) at 1 GiB is 195 ms.
5. **Same cause.** `readStorePool` is the only store read with a file-size cap, and Hermes is its only user
   (`hookServer.ts` ×2, `lib/sessionRepair.ts`). The other store engines (opencode, kilo, Devin, OpenClaw) read through
   `sqliteReadAll` with no file cap; they gain only item 2. Nothing else shares this cause.

## Change after the measurement (Leader02, option A, #5291)

T6 measured the candidates (head 79054c62ee). macOS and Linux would pick 512 MiB. On Windows (Dell, i5-1345U,
Defender on), the worst walk of (b) and (c) took 1,192 ms at 256 MiB, 1,902 ms at 512 MiB and hit the 2 s deadline at
1 GiB, so no candidate passed. Windows reads overflow pages at about 4 ms per MiB walked, 10 to 15 times slower than
macOS. Case (a), history in another table, took about 160 ms at every size, almost all of it startup.

The worst walk is Hermes's real layout, not a crafted one. Schema 17 stores `system_prompt` before `started_at` and
`cwd` (`cli/src/lib/sessionSearch/externals/hermes.spec.ts`). So the repair scan (`lib/sessionRepair.ts`), which
selects them, walks every session's prompt. Hook admission reads `source` and the pane by id; both come before the
prompt, so they stay cheap at any size. What costs time is therefore the bytes of the session rows the scan reads, not
the file size. Decided:

- **Walk budget.** Before the repair scan runs, the pool sums the stored bytes of the rows that scan would read. The
  sum is header-only: `octet_length` of each non-hidden column that is not REAL-affinity, over the same 8,193-row
  prefix. It took 3 ms on the 1 GiB worst-walk store on macOS, against 195 ms for the walk itself. REAL columns are
  left out, because reading them loads their value. A scan whose rows exceed **32 MiB** is refused under its own
  named reason. The log line has no paths or content, and the lookup holds as on any refusal. The budget was first
  64 MiB, estimated at about 260 ms of walk on the Dell. T10 measured it there: 340 to 390 ms of walk at 64 MiB (about
  5.5 to 6 ms per MiB), plus about 150 ms fixed per lookup, so case (e)'s worst lookup took 491 to 548 ms, past the
  500 ms rule. Leader02 kept the rule and lowered the budget to 48 MiB. Remeasured on the Dell, case (e) at 48 MiB
  took 588 to 620 ms worst with background load (Windows Search indexing, a running daemon) and 394 to 561 ms
  quieter: load moves it by about 150 ms or more. Leader02 lowered the budget to 32 MiB: about 190 ms of walk plus
  about 150 ms fixed, near 340 ms quiet, keeps the worst under 500 ms with room on a loaded machine. The
  budget is summed across the pool's stores, since they are read one after another in one lookup. Point reads (hook
  admission, the pane) have no budget.
- **Ceiling.** 512 MiB, set by memory: case (d) peaked at 613 MiB at 512 and at 1,057 MiB at 1 GiB, against Q3's
  1 GiB. The journal cap stays at 64 MiB. The time rule now applies to the walk under the budget, not to the file
  size.
- **Trade-off, in one line in the PR:** on a store with more than about 32 MiB of session rows (about 1,000 sessions
  with 30 KB prompts), hook admission still works, but repairing a lost binding holds.
- **Tests:** a red test for the walk-budget refusal, and one where hook admission succeeds on a store whose repair scan
  is refused.
- **The `sqlite3` CLI.** A daemon without `node:sqlite` reads through the `sqlite3` CLI, which may be older than
  `octet_length` (3.43). Every guard and the walk's sum size a value through `utf8Bytes` (`lib/sqlitePage.ts`):
  `octet_length` with the binding, `length(CAST(… AS BLOB))` on the CLI, where the value is loaded, bounded by the
  ceiling, as before. Hermes's SQL is built at each read, with the sizer passed in (`kit/storeSource.ts` `SqlBytes`):
  the contract stays data and loads no reader.
- **Re-measure on the Dell:** (a) at 512 MiB, (b) with the walk at the budget (32 MiB of session rows in a 512 MiB
  store), and (d) at 512 MiB. Report the Windows numbers. The macOS and Linux numbers from T6 stand, plus (b) under
  the budget on macOS.

This replaces item 4's rule and the provisional 1 GiB. Where earlier lines of this spec say the ceiling bounds the
time, the walk budget now does.

## Residual bound (stated in the PR)

An index seek loads a large key it compares into memory, and no length limit stops it: a 256 MiB primary key beside the
one looked up peaked at 302 MiB. Only the ceiling bounds it: a hostile store at the new ceiling can raise the core's
RSS by about the ceiling for one read. Hermes writes its own ids (`YYYYMMDD_HHMMSS_<hex>`, `local-<sha256>`); only a
process that can write the user's `~/.hermes` can build such a key. The bench's case (d) gives the number. The core
has two read threads, and a hook read and a repair read can run at once, so the worst is two such reads.

A lookup that misses the deadline on a cold first read is `transient`: the pool holds that poll, and the next poll
reads from a warm cache. That is a delay, not the permanent vanishing this item fixes.

## Open questions for Leader02 (with the builder's proposal)

- **Q1 (settled as my call, item 2):** the hard value limit applies to the pool's reads only, not every native read.
- **Q2:** the time rule is on warm reads on all three platforms, plus forced-cold reads on Linux under 2 s. Proposed:
  yes; a cold first read that misses only delays a poll.
- **Q3:** memory also caps the ceiling: a hostile primary key's peak (case d) at most 1 GiB per read, which in practice
  means at most 1 GiB, likely 512 MiB. Proposed: yes, since only a writer of `~/.hermes` can build that key but the
  core is the process every agent depends on. The number goes in the PR either way.

## Tests (red first)

- `storePool.spec.ts`: a real store with 65 MiB of history in another table and a valid session reads (red today:
  "64 MiB read limit"); a pool past the new ceiling and journals past 64 MiB are refused with their reasons; the
  existing cap test moves to the new ceiling.
- A store whose selected columns (id, source, created_source, cwd, `state_meta.value`) hold values past their guards
  reads them as NULL with the existing outcome (held, ignored or invalid), for the hook and repair queries.
- `sqliteBuiltin` / `sqliteThread` specs: a read that asks a value limit and loads a larger value fails as `transient`
  with the length-limit error, in-thread and on a read thread; the next read on the same store that asks none (another
  engine's) runs with SQLite's default and reads the large value as today.
- Large fixtures (hundreds of MiB) only in the bench, never in unit tests.

## Platforms and checks

macOS: `cli-core` receipt (`npm run test:core`) and the bench. Windows (Dell, SSH or the help flow): the touched
specs and the bench. Linux (a Podman container on the Mac Studio, or the Ubuntu VM through Leader01): the touched specs
and the bench. Desktop, mobile and backend are not touched.

## Left to the builder

Task split and order; the bench's exact fixture shapes within item 4; wording of the refusal reasons; whether the
`octet_length` bounds live as named constants beside today's.
