# Exact file identity on Windows (#5007)

## Intent

On Windows, every place in `cli/src` that decides "same file" from a stat's `ino` read as a JS number can be wrong
once an NTFS file ID passes 2^53. An NTFS file ID is a 48-bit record number with a 16-bit sequence number on top. Once
a reused record's sequence number reaches 32, the ID is above 2^53, and a Number keeps it only to the nearest 2, 4 …
2048. Two neighbouring files then read as one file. `testing/largeFileId.ts` records a real case from Windows 11:
10414574138342295 read as 10414574138342296.

What a person sees:
- A Hermes session that exists is not found, because two profiles' stores fold into one (#4924's Dell rerun: 16 of 18
  rows, then 56 of 66).
- Two transcripts for one resume id are merged instead of refused as ambiguous.
- A file swapped in during a read passes a check meant to refuse it.

That breaks "Windows looks and works as on a Mac" (AGENTS.md, Code standards 10). #4713 fixed the same cause for
transcripts, close boundaries and worktree reviews. This item fixes every other case in `cli/src`.

## Goals

- Every comparison in `cli/src` that decides two stats are the same file, or that a file was not replaced, reads `dev`
  and `ino` exactly. That means a `BigIntStats` from `{ bigint: true }`, as #4713 did.
- A red test first for each place where the wrong answer is reachable: an `ino` above 2^53 that rounds to its
  neighbour's number, the `LARGE_INO` / `NEAR_INO` pair.
- A Dell run that shows the Hermes rows come back.

## Non-goals

- **B, one path's change stamps over time.** These keep number stats:
  - `lib/sessionTitle.ts:111`, `lib/agentTokenUsage.ts:368,407`, `cable/hosts/codexAppThreads.ts:89`;
  - `tui/launcher.ts:21` (also TUI, held by the user's no-TUI word), `cable/dialCodexPluginSetup.ts:635`, `cable/dialHomeSetup.ts:210`, `cable/pets/store.ts:250`;
  - `engines/openclaw/reader.ts:116`, `lib/secureState.ts:514`, `lib/engineHomes.ts:78`, `lib/transcriptActivity.ts:107`;
  - `lib/agentProject.ts:261,268`, `lib/connectors/elsewhere.ts:222`.

  Rounding is the same every time for one file, and the size and mtime beside the id still catch any change. A miss
  needs a different file with a rounding-equal id and the same size and sub-millisecond mtime. Its cost would be a
  stale cache or one skipped poll, never a wrong identity. `agentTokenUsage` also stores its stamp in a checkpoint, so
  changing it would touch stored data for no reachable gain.
- **`lib/publishedGridConfig.ts:49-54` (`syncDirectory`):** one case of this cause, held out by the user's standing
  word: no work on the TUI web grid, studio, dsh or `os/`. The sweep found no other site in those areas
  (`dsh/preparation.ts` is already bigint). The item that next touches grid fixes it. Its flush does nothing on Windows today.
- No stored data, synced data or wire format changes. #4713 already moved the live and stream protocols.
- `lib/sessionCheckpoint.ts:238` `sourceInode`: a stored, rounded field that nothing reads. Removing it would change a
  stored format; it stays.

## Anti-goals

- A second bigint stat taken beside a number stat just for identity. Identity and stamp would come from two stats
  taken at different times, the lesson of #4924. One stat per check, as today.
- A cheaper path that rounds or hashes the id. Anything short of the exact id keeps collisions possible.
- A wider check than today anywhere: no new refusal, hold or reason text. Each place answers what it answered on a
  Mac.

## Constraints

- **Daemon core:** `core/agents/create.ts:146` is one line in the core. It is a fix, so it is in.
  `npm run test:core` and the `cli-core` local gate go in the PR body.
- **Hot paths:** session lookups, the Hermes pool, transcript resume and SQLite reads run every poll. A bigint stat
  costs what a number stat costs, so no timing pass is needed. The plan's verification checks it with one before-and-after
  median of `readStorePool`, so this stays a statement with a number.
- **One way:** a `dev:ino` key is built only with `nativeFileKey` (`engines/kit/nativePaths.ts`). Times are compared as
  `mtimeNs`/`ctimeNs`. A size or mode turns into a Number only where it feeds a buffer, arithmetic or a non-bigint API.
- **The racy-window rule from #4924:**
  - `listingHeld*` takes the folder's mtime as a Number of milliseconds.
  - A bigint stat's `mtimeMs` is whole milliseconds, truncated. Truncating makes the folder look up to 1 ms older, so
    it can leave the window by up to 1 ms early.
  - Every call site that feeds the window from a bigint stat passes the mtime rounded **up** to the millisecond,
    through one helper (`mtimeMsUp`). Rounding up makes the folder look newer, so it is listed again at least as often
    as today, never less.
  - These are the places moving to a bigint stat here (`sessionLocation`, `storePool`, `exactTranscript`), and the
    three #4924 places that already truncate (`nativeFiles.ts:150`, `engineBin.ts:385`, `nativeInstall.ts:294`). One
    way (the leader).

## Approach

**Chosen: #4713's way, place by place.** Give the stat that feeds the identity `{ bigint: true }`, then follow its
types through:
- `dev:ino` keys through `nativeFileKey`;
- `mtimeNs`/`ctimeNs` in signatures and stamps;
- bigint literals for mode, nlink and uid checks (`0o777n`, `1n`, `BigInt(uid)`);
- `Number(size)` where a size feeds `Buffer.alloc` or arithmetic.

Tests use `withIno` / `inoHandle` with `LARGE_INO` / `NEAR_INO` from `testing/largeFileId.ts`.

Considered and dropped:
- **A second bigint stat only for identity:** fewer edits, but two stats per check and a gap between them (anti-goals).
- **A per-site exception list for places where it "cannot matter":** leaves two ways, the opposite of what #4713
  started.

## What changes

### A1: a wrong answer is reachable (red test first for each)

| # | Place | What goes wrong today on Windows |
|---|---|---|
| 1 | `engines/kit/storePool.ts`: the store key (`identity`, main/wal/journal) and `stamp`; stats from `inspect` and `verify` | Two profiles' stores fold into one alias. The second store's rows are never read. |
| 2 | `engines/kit/exactTranscript.ts`: `identity`/`signature` and their stats (`readable`, the walk, `selected`, `visited`) | Two transcripts for one id merge, and the ambiguity refusal is skipped. A second directory is skipped as already visited. |
| 3 | `engines/kit/sessionLocation.ts`: `signature`, `fileIdentity`, `inspect`/`fileInfo` | Two transcripts in two project groups count as one, so the first is picked with no ambiguity error. The "replaced during lookup" checks look at the id alone. |
| 4 | `lib/sqliteBuiltin.ts` (`NATIVE_READER` script; runs in the core's read threads) | A cached handle is kept for a rebuilt store whose id rounds equal. The stamp becomes `size:mtimeNs:ctimeNs`. |
| 5 | `engines/kit/terminalRecord.ts:71-77` | The "opened the file I looked at" check is by id only. Windows has no `O_NOFOLLOW`, so this is its one guard. |
| 6 | `lib/logBundle.ts:104-110` | The same guard: a swapped file could go into a log bundle the person shares. |
| 7 | `deviceClaude/codexTurn.ts:55-75` | The same guard on the Codex rollout. |
| 8 | `lib/agentCreationReceipt.ts:516-521` | A replaced receipt directory passes. |
| 9 | `lib/registryPersistence.ts`: lock identity (`:296-307`, `:373-386`, `:441-459`) | A recreated lock whose id rounds equal reads as ours. Owner-token and age checks catch it in practice. |
| 10 | `core/agents/create.ts:146` (**daemon core**) | `workspaceIdentity`: another folder swapped in during preparation would be trusted. |
| 11 | `cli.ts:1336-1338` `isInstalledCli` | Two different files compare equal. (A bigint stat only. It overlaps `lib/installedCopy.ts` `isInstalledCopy`, which decides by path on Windows. Merging the two would change Windows behaviour, so that is proposed to the leader separately, not done here.) |

### A2: the same checks, also backed by size and 100 ns times (no behaviour change; one way)

| # | Place |
|---|---|
| 12 | `engines/kit/identityScan.ts:25,40-154`: `IdentityVersion` becomes `BigIntStats`-shaped, and the separate `fileKey` stat goes |
| 13 | `engines/kit/nativeHeader.ts:65`: its expected version, passed into #12 |
| 14 | `engines/kit/resumeRepair.ts:123,239-274`: `sameFile` |
| 15 | `engines/kit/homeCatalog.ts:14,41-46,91-119`: `stamp` and `inspect` |
| 16 | `cable/hosts/codexAppThreads.ts:272-295`: the id check beside `stampOf` |
| 17 | `engines/worker/liveStreams.ts:28,60,68` |

A wrong answer at an A2 place needs a rounding-equal id plus the same size and the same 100 ns times: unreachable in
practice. These change with no red test (Code standards 3 asks for one where behaviour changes; none does here). A
test of a shared type, such as #12's, covers them where one exists.

### A3: the same reads, where ids stay small or the code does not run on Windows (no behaviour change; one way)

The list of exceptions names only B and grid (the leader). So these change too, the same way, with no red test.
Their ids come from APFS or ext4, which stay far below 2^53, or the code returns before Windows reaches it.

| # | Place |
|---|---|
| 18 | `homeMove/bridge.ts:198-201` `hardLink` (Linux only) |
| 19 | `lib/localSocket.ts:305-308` `claim` (Unix socket) |
| 20 | `services/devices.ts:368-370` `socketId` (kitty socket) |
| 21 | `lib/installedCopy.ts:19`: its non-Windows branch |
| 22 | `harnessd/processName.ts:36-41,87`: `identity` (returns early on win32) |
| 23 | `cable/hosts/cmuxFocus.ts:40,54-56,86,101`: its own `fstat` type (macOS) |
| 24 | `engines/kit/terminalRecord.ts:45` `terminalRecordStamp`: the same file as #5, so it changes with it rather than joining B |
| 25 | `cable/serial.ts:252-253`: the macOS `listDev` fingerprint (the leader: devices matter most; adds the `cli-serial` gate) |
| 26 | `cli/hook/notify.mjs:1474-1478`: tells the Cursor, Grok and `agent` binaries apart by a key from a number `statSync`. The same bigint stat. It is outside `cli/src`, so the check does not cover it; it is fixed by hand (the leader). |

## Tests

- **A1:** for each place, one test that fails first.
  - It fakes two files whose ids are `LARGE_INO` and `NEAR_INO` (or one file replaced by the other), with `withIno` /
    `inoHandle`, at the layer where the place lives.
  - It shows today's wrong answer: rows folded, ambiguity skipped, the swap let through.
  - With the fix it shows the Mac answer.
- **Number-stat users:** a type error at the boundary is the test (`npm run typecheck`).
- **Local gates:** `npm run test:core` for the core line and for the files the core spec list covers.
- **Dell:** a throwaway script (not committed) in a runbook posted on #5007. Builder04 runs it; the leader gives the
  turn.
  - **Fixture:** a Windows fixture generator. In a throwaway folder it creates and deletes files until new files' ids
    (read with a bigint stat) pass 2^53. Then it builds the Hermes fixture there, with 16 and 64 profiles, as the #4924
    V5 script's `resume-hermes-*` cases do.
  - **Report:** it reports how many store ids are above 2^53, and how many pairs collide when read as Numbers, so the
    run shows the fixture really has the cause.
  - **The proof:** `readStorePool` at the base and at the head, one after the other, on that same fixture. The head
    gives every row (18 and 66); the base gives fewer whenever ids collide.
  - **Also on the Dell:** `storePool.spec.ts` and the new A1 specs.
  - **If the generator cannot push ids past 2^53** in a bounded number of rounds (a fresh volume), it says so. The red
    tests with `LARGE_INO`/`NEAR_INO` then stand as the proof, and the PR body says the Dell could not reproduce.

## Calls made in the spec (the builder's)

- A3 (#18-24) changes the same way rather than joining the exception list, because the leader's list names only B and
  grid.
- The check counts number-typed `ino`/`inode` properties and bindings, not only `Stats` access, plus a text rule for
  inner scripts. Without that, #4, #9, #17 and #23 would be invisible to it.
- The Dell proof generates its own high-id fixture rather than hoping for reused records. A run that cannot reach
  2^53 says so.
- #11 gets a bigint stat only. Its overlap with `isInstalledCopy` is held by the leader, because `hn` is the TUI and
  the user's word is no TUI work. The final report names it.

## Left to the builder

- The order of the tasks. #12 and #13 go together, and #2 shares `identityScan` types with them.
- Whether a red test for #4 (inside a script string) runs the script with a faked `fs`, or tests the cache decision it
  builds.
- The exact type names for the knock-on changes.

### The check that keeps it (Code standards 13; the leader: yes)

- **Where:** a check with the other architecture checks (`cli/src/architecture.spec.ts` or a sibling spec it already
  runs).
- **What it does:** walks `cli/src` with the TypeScript checker. It fails on any read of a property or binding named
  `ino` or `inode` whose type is `number`, outside a short list. That covers `.ino` on a number `Stats`, a destructured
  `{ ino }`, and a hand-written `{ ino: number }` type such as `registryPersistence`'s or `cmuxFocus`'s.
- **Inner scripts:** code kept in strings, run by another Node process, is invisible to the type checker
  (`sqliteBuiltin`'s `NATIVE_READER`, `nativeLaunchGuard`, `nativeInstall`'s worker, `mcpShimSource`). A text rule
  covers them. A stat must be `bigint: true` when it is in the function that reads `.ino`, or anywhere in the script
  when the read goes through a parameter. A stat that reads no id stays as it is (the leader).
- **Reach:** `cli/src` only. `cli/hook/notify.mjs` (#26) is outside it and is fixed by hand.
- **What the list is:** each B site above, with its reason, and `publishedGridConfig` as held by the user's no-grid
  word. So the list itself records what is left. Nothing else is listed.
- **Red first:** the check is committed failing on today's code. It names the A1, A2 and A3 places, and it passes once
  they are fixed. For #11 (`cli.ts`), which no test can reach, the check naming `cli.ts:1338` is its red test, with no
  new test seam (the leader).
- **A new number `.ino` read anywhere else fails it.** Specs, `__fixtures__` and `testing/` are out of its walk.
