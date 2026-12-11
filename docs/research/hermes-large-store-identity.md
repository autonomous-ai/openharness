# Large Hermes identity stores: bounded process-isolation proposal

## Problem and reproduction

`readStorePool` rejects the aggregate distinct database, WAL and rollback-journal bytes above 64 MiB before inspecting SQLite. Conversation history in unrelated tables therefore prevents hook admission and directory repair even when the session index is small. This is host-side identity admission, not device RAM or firmware capacity.

The 64 MiB cap was intentional (#1120): response limits did not bound synchronous native work. Removing it, or substituting a read-thread response timeout, is not an equivalent safety policy. A thread cannot interrupt a native SQLite call.

A regression test creates a real private SQLite database with `sessions(id PRIMARY KEY, ...)` and 65 MiB of `zeroblob` history in a separate table. Before this change, the lookup fails with `the native store pool exceeds the 64 MiB read limit`. No owner history, credentials or customer content is needed to reproduce it.

## Design

- Retain the original **aggregate 64 MiB input budget for inline reads**. Charge each distinct store once, including its sidecars. Stores that do not fit the remaining inline budget use an isolated reader for every probe, including schema probes. Small competitors need not each pay three process startups.
- Admit at most **512 MiB aggregate physical store/sidecar input**, and at most **64 MiB aggregate sidecars**, including WAL and rollback journals. These remain deliberate finite refusal boundaries, not promises of arbitrary database size.
- Isolated reads use the shipped Node executable, without a shell or inherited user environment. SQL, paths and parameters travel in at most 64 KiB of stdin, not command arguments.
- At most two children run per process. There is no waiting queue. Identical concurrent reads coalesce and the earliest participating deadline wins. A slot stays charged through actual child `close`, not merely a kill request.
- The parent enforces the remaining shared two-second lookup budget and a bounded stdout buffer. A deadline or overflow kills the child; partial, malformed or late output is unavailable, never evidence of absence. There is no synchronous/read-thread/CLI fallback for an isolated read.
- The child opens read-only, shares the existing idle-WAL detection, disables mmap, requests a small page cache, and iterates with row and UTF-8 reply-byte limits before serializing the next row. A content-free readiness byte makes termination tests distinguish native iteration from process startup.
- Existing schema/control-column checks, primary-key requirements, alias handling, complete competitor enumeration, ambiguity handling and final synchronous database/WAL/journal/directory fences remain in force. No known-home-only shortcut or skipped competitor is introduced.
- No data migration, writes to conversation tables, new setting, device protocol or source/creator policy change.

### Limits and open acceptance

This is **killable, concurrency-bounded isolation**, not an OS-enforced native-memory sandbox. SQLite can materialize a large native value before the serialized reply size is checked. Cache size and disabled mmap are not hard RSS limits. The finite 512 MiB admission ceiling is retained for this reason; hostile-input peak-RSS qualification and Linux/macOS process-lifecycle acceptance remain outstanding.

Several large competitors can still exhaust the shared two-second deadline. That must hold rather than extend the deadline or publish incomplete authority. Persistent per-operation batching could improve that case, but is outside this initial proposal.

Changes during lookup still hold. In explicit read-only live acceptance on an approximately 292 MiB owner pool, the baseline refused the size before SQL. The candidate returned the intended test-session source twice (1,390 ms and 1,378 ms); two other attempts correctly held because the pool changed during lookup. No chat body was printed or exported. This is not a patched-device end-to-end acceptance, and the installed release was not replaced.

## Measurements

Windows x64, Node 24.19.0, base `6967d661c5`. Five private-fixture samples each, measured before the final readiness/protocol test additions. Latency includes schema probes, column validation, final lookup and metadata fences. CPU samples measure the caller only, not child CPU or peak native memory.

| Physical SQLite bytes / layout | Baseline | Candidate lookup latency (ms) |
| --- | --- | --- |
| 1,064,960 / one store | succeeds; warm 2.04–2.42 | succeeds; warm 2.19–2.40 |
| 68,239,360 / one store | size refusal on all five | 772.79–1,115.95, five successes |
| 201,539,584 / one store | not rerun; outside original cap | 694.24–1,045.96, five successes |
| 534,261,760 / one store | not rerun; outside original cap | 669.84–701.31, five successes |
| 298,180,608 / six stores, history MiB `[180,76,25,1,1,1]` | not rerun; outside original cap | 1,335.95–1,439.09, five successes |

Reproduce from `cli/` with a Node runtime that provides `node:sqlite`:

```sh
node --import tsx scripts/large-hermes-identity-bench.ts "$PWD" 65
node --import tsx scripts/large-hermes-identity-bench.ts "$PWD" 180 '[180,76,25,1,1,1]'
```

The script creates and removes only private fixtures. Point its first argument at a pristine checkout's `cli` folder for the baseline.

## Verification status

- Red regression observed before the production change: valid 65 MiB history rejected by the original cap.
- Seven initial isolated-reader tests failed against the pre-change synchronous implementation; the candidate passed them. The final suite also checks readiness before termination, coalesced deadline shortening, a missing child runtime and malformed output.
- Large default/profile/known homes, small competing profiles, duplicates/unreadable competitors, a small live WAL, aggregate sidecar refusal and finite total-input refusal are covered with private fixtures.
- Typecheck and development build pass on Windows. The build has existing warnings from unrelated test files using `require` in ESM.
- The native store suite has four existing Windows failures reproduced in the pristine base: two file-replacement tests hit Windows `EBUSY`, and two Stop-capture fixtures do not establish the expected native process evidence. These are not treated as passing.
- The selected broader architecture/admission slice has the same 40 failing test names on the pristine base and candidate (Windows path separators and open-handle cleanup); the candidate introduced no additional failing names in that comparison. Other selected SQLite/environment/file-id tests passed or carried their existing platform skips.
- The repository-required macOS `cli-core` coverage receipt is unavailable on this Windows host. This proposal is **draft / not merge-ready** until that gate, hostile-input/resource qualification and platform acceptance are completed.
