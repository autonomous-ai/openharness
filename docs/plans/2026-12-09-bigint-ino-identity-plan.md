# Exact file identity on Windows (#5007) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: docs/joining.md phase 3 (each task to one implementer in its own
> worktree: the failing test committed, then the code; cherry-picked onto `fix/5007-bigint-ino-identity`). Steps use
> checkbox (`- [ ]`) syntax for tracking.

**Goal:** Every place in `cli/src` that decides "same file" or "not replaced" reads `dev` and `ino` exactly, from a
`{ bigint: true }` stat, so NTFS ids above 2^53 no longer fold two files into one. The hook `cli/hook/notify.mjs`,
outside `cli/src`, gets the same fix by hand.

**Architecture:** #4713's way, place by place: the stat that feeds an identity takes `{ bigint: true }`, its types
follow through (`nativeFileKey` keys, `mtimeNs`/`ctimeNs` stamps, bigint literals for mode, nlink and uid, `Number()`
only for a buffer, arithmetic or a non-bigint API). A new architecture spec walks `cli/src` with the TypeScript checker
and fails on a number-typed `ino`/`inode` outside a short list of held places (B and grid). It is committed red first
and turns green with the last task.

**Tech Stack:** TypeScript on Node 24, vitest, the TypeScript compiler API (already a dev dependency).

**Spec:** `docs/plans/2026-12-09-bigint-ino-identity-design.md` (approved). Base: `main` at `5392cc250`.

## Global Constraints

- Paths below are under `cli/src/` unless they start with `cli/` or `docs/`. Commands run in `cli/`. On this Mac, node
  is not on PATH: prefix commands with `PATH=~/.harness/runtime/node-v24.22.2-darwin-arm64/bin:$PATH`.
- A `dev:ino` key is built only with `nativeFileKey` (`engines/kit/nativePaths.ts`). Times are compared as
  `mtimeNs`/`ctimeNs`; a bigint stat's `mtimeMs`/`ctimeMs` (whole milliseconds, truncated) is never read.
- A size or mode turns into a Number only where it feeds a buffer, arithmetic or a non-bigint API. `<`/`>` against a
  number constant stays as written (exact in JS and accepted by TypeScript); `===` uses a bigint literal (`1n`,
  `0o777n`, `BigInt(uid)`).
- The racy-window rule (#4924): every call site that feeds `listingHeld*` or `outsideRacyWindow` from a bigint stat
  passes `mtimeMsUp(info)` (Task 2), the mtime rounded **up** to the millisecond, never `Number(info.mtimeMs)`. That is
  the places moving to a bigint stat here and the three that truncate today (Task 21): one way.
- One stat per check: never a second bigint stat beside a number stat. No rounding or hashing of ids.
- No wider check: no new refusal, hold or reason text; each place answers what it answered on a Mac.
- No stored, synced or wire format changes. Every stamp changed here is in memory only.
- Red tests use `withIno` / `inoHandle` with `LARGE_INO` (10414574138342295n) and `NEAR_INO` (10414574138342297n)
  from `testing/largeFileId.ts`; both round to the same Number. A spec mock that wraps a stat passes every argument
  through (`...args`), or the code's `{ bigint: true }` is lost.
- Daemon core: the only `core/` line is `core/agents/create.ts:146`. No task changes `architecture.coreFiles.txt` or
  `architecture.coreSpecs.txt`, and no task edits `cli/coverage-baseline.core.json` (V2 does, once, if the gate asks).
- Every task ends with `npm run typecheck` passing (a number stat reaching a bigint type is a type error: that is the
  test for number-stat users). Every commit carries the `Harness-Agent` trailer of the builder identity in the brief.
- The held places keep number stats: Task 1's `HELD` list (B and grid), `codexAppThreads`' `index()` stamp (B, reads
  no id) and `lib/sessionCheckpoint.ts`'s stored `sourceInode`.
- The user's standing word: no task touches the TUI web grid, the TUI, studio, dsh or `os/`. `tui/launcher.ts` and
  `lib/publishedGridConfig.ts` stay as they are, held in Task 1's list; `dsh/preparation.ts` is already bigint and is
  left alone. (`os` in V3 is a CI suite that `cable/serial.ts` selects, not a change under `os/`.)

## The check's red, and CI

Task 1 commits the check failing on today's code. It stays red on the feature branch while the site tasks land, and
turns green with the last of them. **Nothing is pushed in between:** phase 3 never pushes; the first push is phase 4's
draft pull request, after V1 shows the check green, so no CI run ever sees it red. After each cherry-pick the main
session runs `npx vitest run src/architecture.fileIds.spec.ts`: its self-tests pass and its walk case lists exactly
the places of the tasks not yet landed (Task 1, Step 3's table). That red is the plan's, not a task's: it is not
reverted under phase 3's revert rule. Any other red after a cherry-pick is.

## Review Focus

1. **A folder changed in the millisecond before its stamp.** A truncated mtime looks up to 1 ms older and leaves the
   racy window early, so a profile or transcript added in that millisecond is missed (#4924's class). Test: Task 2's
   edge case; Tasks 3, 4, 5, 11 and 21 each end with a grep that no `Number(…mtimeMs)` feeds the window.
2. **Two claims whose times differ inside one millisecond.** A bigint `mtimeMs` is whole milliseconds, so
   `locateProcessSession`'s newest lock would newly read two sessions as tied ("ambiguous") where a Mac picks the newer.
   Test: Task 5's 1 µs case.
3. **NTFS's own stat shape, now bigint.** On Windows every file is `0o100666n`, uid `0n`; the homeCatalog "on Windows"
   cases fake that view, and must fake it on the bigint stat the code now takes or they prove nothing (#4919's class:
   every catalog refused). Test: Task 15's view keeps the stat's type and one case asserts the `{ bigint: true }` call.
4. **A half-converted compare.** One side bigint, the other number: the stamps never match, so a pool is held or a file
   reads "changed" on every poll. Test: stamp and identity helpers take `BigIntStats` only (a number stat is a type
   error); `codexAppThreads`' one shared `stampOf` is guarded by the existing "parsed again only when its size or mtime
   changed" case, run in Task 16.
5. **The fakes must run on Windows.** `sessionLocation.spec.ts` and `codexTurn.spec.ts` run in `windows-e2e`; their new
   cases use `it`, never `posix`/`skipIf(win32)`, since Windows is where the fix matters (V3 checks they ran).
6. **The hook's keys all move together.** In `notify.mjs` every `fileKey` (the `agent`, Cursor and Grok commands, and
   each process image) comes from `executableIdentity`, so one bigint stat there changes them all, and no key is
   compared with one made elsewhere. Test: Task 22's case, and the existing Grok/Cursor `agent` cases beside it.

---

## Tasks at a glance

| Task | Place (spec #) | Depends on | Effort |
|---|---|---|---|
| 1 | The check, and the Windows rule | none | high |
| 2 | `mtimeMsUp` in `identityScan.ts` | none | medium |
| 3 | `identityScan` versions, `nativeHeader`, `exactTranscript` (#12, #13, #2) | 2 | xhigh |
| 4 | `storePool` (#1) | 2 | xhigh |
| 5 | `sessionLocation` (#3) | 2 | xhigh |
| 6 | `sqliteBuiltin` `NATIVE_READER` (#4) | none | high |
| 7 | `terminalRecord` (#5, #24) | none | high |
| 8 | `logBundle` (#6) | none | medium |
| 9 | `codexTurn` (#7) | none | medium |
| 10 | `agentCreationReceipt` (#8) | none | high |
| 11 | `registryPersistence` lock (#9) | 2 | xhigh |
| 12 | `core/agents/create.ts` (#10, core) | none | high |
| 13 | `cli.ts` `isInstalledCli` (#11) | 1 | medium |
| 14 | `resumeRepair` (#14) | none | medium |
| 15 | `homeCatalog` (#15) | none | medium |
| 16 | `codexAppThreads` `readProjects` (#16) | none | medium |
| 17 | `liveStreams` and `transcriptStat` (#17) | none | high |
| 18 | `bridge`, `localSocket`, `devices`, `installedCopy`, `processName` (#18-#22) | none | medium |
| 19 | `cmuxFocus` and `fakeCmux` (#23) | none | medium |
| 20 | `cable/serial.ts` `listDev` (#25) | none | medium |
| 21 | `mtimeMsUp` where #4924 truncates: `nativeFiles`, `engineBin`, `nativeInstall` | 2 | medium |
| 22 | `cli/hook/notify.mjs` `executableIdentity` (#26) | none | high |

No two tasks share a file, but Tasks 2 and 3 (`identityScan.ts`, in order). Tasks 4, 5, 11 and 21 import `mtimeMsUp`
from `identityScan.ts` and do not edit it. Longest chain: two tasks (Task 2 then Task 3, 4, 5, 11 or 21; Task 1 then
Task 13).

---

### Task 1: The check, and the Windows rule

**Files:**
- Create: `architecture.fileIds.spec.ts`
- Modify: `docs/windows-rules.md` (§3 Files, one new rule at the end of the list)

**Interfaces:**
- Produces: the walk case `no file of cli/src reads a file id as a Number`, which Task 13 uses as its red test and
  every task's cherry-pick is checked against. Its `HELD` list is the record of what stays on number stats.

- [ ] **Step 1: Write the two detectors and their self-tests** (as `architecture.processTitle.spec.ts` does: inline
  code, `it.each(…)('finds %s')` and `('passes %s')`). A header comment says what each finds and its limits (an
  `any`-typed read, a `.js` file, a script that destructures `{ ino }`).

`numberFileIds(files: ReadonlyMap<string, string>): string[]` (paths under `cli/src` to text): one `ts.Program` with
`cli/tsconfig.json`'s options over those files, served from memory, every other file from disk. It returns
`<file>:<line>` for each Identifier named `ino` or `inode` whose type, or any union member, has
`ts.TypeFlags.NumberLike`. Declarations count. Build one program for all self-test snippets: a program costs about
1-3 s.

`scriptStats(file: string, text: string): string[]` covers inner scripts (TS source text in, `<file>: script line <n>`
out):
1. A script is every string-like literal under the nearest `VariableDeclaration` or statement holding a literal whose
   text contains `.ino`, joined in order; a template substitution becomes `__`.
2. It is parsed with `ts.createSourceFile(…, ts.ScriptKind.JS)`.
3. Each `.ino` read or `ino` binding has a scope: its innermost function. It is the whole script when the read is on
   one of that function's parameters, or the binding is in a parameter.
4. In each scope, every call of `X.stat`, `X.lstat` or `X.fstat` (or their `Sync` forms) must pass an object literal
   with `bigint: true`. So must a bare call of one of those names that the script does not define itself. A call
   whose result is discarded (an expression statement) is exempt.
5. A stat outside every scope reads no id and stays as it is (the leader's narrower rule): today the rule flags only
   `NATIVE_READER`, and leaves `mcpShimSource`'s `socketState` lstat and `NATIVE_READER`'s `idleWalStore` fstat.

Self-test cases:
- `finds` with `numberFileIds`: `statSync(a).ino === statSync(b).ino`; `const { ino } = lstatSync(p)`;
  `interface Held { dev: number; ino: number }`; `function f(inode: number) { return inode }`;
  `` (s: Stats) => `${s.dev}:${s.ino}` ``; `const x: { ino: number | bigint } = { ino: 1 }`.
- `passes` with `numberFileIds`: `statSync(a, { bigint: true }).ino === statSync(b, { bigint: true }).ino`;
  `const k: { device: bigint; inode: bigint } = { device: 1n, inode: 2n }`; `const text = 'the ino of a file'`;
  `const inode = (value: string) => BigInt(value)`.
- `finds` with `scriptStats`:
  - `` const s = "const s=fs.statSync(p);if(s.ino!==q)throw 0" ``;
  - a `` String.raw`…fs.lstatSync(file)…s.ino…` ``;
  - `const v = ['const id=s=>s.dev+":"+s.ino;', 'const s=fs.statSync(p);id(s)'].join('')`.
- `passes` with `scriptStats`:
  - `fs.statSync(p,{bigint:true}).ino`;
  - `function a(){return fs.lstatSync(p).mode}function b(){return fs.statSync(q,{bigint:true}).ino}`;
  - `try{fs.lstatSync(p+'.x');throw 0}catch{}const s=fs.statSync(q,{bigint:true});s.ino`;
  - `const stat=p=>fs.lstatSync(p,{bigint:true});const s=stat(x);s.ino`.

- [ ] **Step 2: Write the walk** `it('no file of cli/src reads a file id as a Number')`.

`sourceFiles(SRC)` (`testing/sourceFiles.ts`), filtered to `.ts` files that are not `.spec.ts`, `.test.ts` or
`.d.ts`, outside `__fixtures__`, `public` and `testing/`. Of those, the candidates are the ones whose text matches
`/\b(ino|inode)\b/` (83 today). Run `numberFileIds` over them and `scriptStats` over each, then group the findings by
file. A file in `HELD` must have exactly its count, so the list can only shrink. Any other finding fails, with a
message naming the rule and `nativeFileKey`. The test timeout is 120 s; measured on this Mac the walk takes 1,925
program files, a 2.8 s build, a 0.24 s walk and 675 MB of heap.

`HELD` is keyed by file, with an exact count and a reason:

| File | Count | Reason |
|---|---|---|
| `lib/sessionTitle.ts` | 1 | B: one path's change stamp over time |
| `lib/agentTokenUsage.ts` | 2 | B; its stamp is stored in a checkpoint |
| `tui/launcher.ts` | 1 | B; and TUI, held by the user's no-TUI word |
| `cable/dialCodexPluginSetup.ts` | 1 | B |
| `cable/dialHomeSetup.ts` | 1 | B |
| `cable/pets/store.ts` | 1 | B |
| `engines/openclaw/reader.ts` | 1 | B |
| `lib/secureState.ts` | 2 | B |
| `lib/engineHomes.ts` | 1 | B |
| `lib/transcriptActivity.ts` | 1 | B |
| `lib/agentProject.ts` | 3 | B |
| `lib/connectors/elsewhere.ts` | 1 | B |
| `lib/publishedGridConfig.ts` | 1 | held by the user's no-grid word; the item that next touches grid fixes it |

The B reason, said once: rounding is the same every time for one file, and size and mtime beside it catch a change.

- [ ] **Step 3: Run it and watch the walk fail**

Run: `npx vitest run src/architecture.fileIds.spec.ts`
Expected: every `finds`/`passes` case passes; the walk fails listing exactly these files, with their counts, by the
task that clears them:

| Task | Files (count) |
|---|---|
| 3 | `engines/kit/identityScan.ts` (6), `engines/kit/exactTranscript.ts` (1) |
| 4 | `engines/kit/storePool.ts` (2) |
| 5 | `engines/kit/sessionLocation.ts` (4) |
| 6 | `lib/sqliteBuiltin.ts` (1: `NATIVE_READER` script line 34, `fs.statSync(dbPath)`) |
| 7 | `engines/kit/terminalRecord.ts` (3) |
| 8 | `lib/logBundle.ts` (2) |
| 9 | `deviceClaude/codexTurn.ts` (2) |
| 10 | `lib/agentCreationReceipt.ts` (2) |
| 11 | `lib/registryPersistence.ts` (10) |
| 12 | `core/agents/create.ts` (1) |
| 13 | `cli.ts` (2) |
| 14 | `engines/kit/resumeRepair.ts` (2) |
| 15 | `engines/kit/homeCatalog.ts` (1) |
| 16 | `cable/hosts/codexAppThreads.ts` (2) |
| 17 | `engines/worker/liveStreams.ts` (6) |
| 18 | `homeMove/bridge.ts` (2), `lib/localSocket.ts` (2), `services/devices.ts` (1), `lib/installedCopy.ts` (2), `harnessd/processName.ts` (5) |
| 19 | `cable/hosts/cmuxFocus.ts` (11) |
| 20 | `cable/serial.ts` (2) |

- [ ] **Step 4: Add the rule to `docs/windows-rules.md` §3** ("When you find a new one" asks for it in the same
  change). Its words:

  **A file's id can pass 2^53, and a Number rounds it.** An NTFS file id is a 48-bit record number under a 16-bit
  sequence number. Once a reused record's sequence reaches 32 the id is above 2^53, and a JS Number keeps it only to
  the nearest 2, 4 … 2048: on Windows 11, 10414574138342295 read as 10414574138342296 (`cli/src/testing/largeFileId.ts`).
  Two files then read as one: two Hermes profiles' stores folded into one, and 16 of 18 sessions were found (#4924's
  Dell run, #5007). Read `dev` and `ino` from a `{ bigint: true }` stat, build a `dev:ino` key with `nativeFileKey`
  (`cli/src/engines/kit/nativePaths.ts`), and compare times as `mtimeNs`/`ctimeNs`. Test:
  `cli/src/architecture.fileIds.spec.ts`, which fails on a number `ino` or `inode` anywhere in `cli/src`. The hook
  `cli/hook/notify.mjs` is outside it and follows the rule by hand.

- [ ] **Step 5: Run** `npx vitest run src/testing/coreSpecs.spec.ts src/architecture.spec.ts && npm run typecheck`.
  Expected: PASS. The new spec imports no core file, so it joins no core list.
- [ ] **Step 6: Commit** (the task's only commit, red):
  `git add src/architecture.fileIds.spec.ts ../docs/windows-rules.md && git commit -m "test: no file of cli/src reads a file id as a Number (#5007)"`

---

### Task 2: The millisecond the racy window gets

**Files:**
- Modify: `engines/kit/identityScan.ts` (beside `outsideRacyWindow`, :235)
- Test: `engines/kit/identityScan.spec.ts`

**Interfaces:**
- Produces: `export const mtimeMsUp = (info: Pick<BigIntStats, 'mtimeNs'>): number`. Used by Tasks 3, 4, 5, 11 and
  21.

- [ ] **Step 1: Write the failing test**

```ts
it('rounds a bigint mtime up to the millisecond, so a folder never leaves the racy window early (#5007)', () => {
  expect(mtimeMsUp({ mtimeNs: 1_000_000_000n })).toBe(1000)
  expect(mtimeMsUp({ mtimeNs: 1_000_000_001n })).toBe(1001)
  expect(mtimeMsUp({ mtimeNs: 999_999n })).toBe(1)
  expect(mtimeMsUp({ mtimeNs: 0n })).toBe(0)
  expect(mtimeMsUp({ mtimeNs: -1n })).toBe(0)
  expect(mtimeMsUp({ mtimeNs: -1_000_001n })).toBe(-1)
  // 1999.5 ms before the stamp is inside the window; the truncated millisecond would be outside it.
  expect(outsideRacyWindow(mtimeMsUp({ mtimeNs: 1_000_500_000n }), 3000)).toBe(false)
})
```

- [ ] **Step 2: Run** `npx vitest run src/engines/kit/identityScan.spec.ts`. Expected: FAIL, `mtimeMsUp` is not
  exported.
- [ ] **Step 3: Implement** it, with a comment naming #4924's rule and why up. BigInt division truncates toward
  zero, so this body is right for every sign:
  `const ms = info.mtimeNs / 1_000_000n; return Number(info.mtimeNs % 1_000_000n > 0n ? ms + 1n : ms)`.
- [ ] **Step 4: Run** the same spec and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red (the test) then green (the code).

---

### Task 3: Identity versions, the native header, the exact transcript (#12, #13, #2)

**Files:**
- Modify: `engines/kit/identityScan.ts` (`IdentityVersion` :25, `identityBytes` :34-88, `identityLines` :97-158),
  `engines/kit/nativeHeader.ts:65-66`, `engines/kit/exactTranscript.ts`
- Test: `engines/kit/exactTranscript.spec.ts` (red test), `lib/sessionRepair.bounds.spec.ts:479-493` (moved to the
  bigint version)

**Interfaces:**
- Consumes: `mtimeMsUp` (Task 2); `nativeFileKey`.
- Produces: `type IdentityVersion = Pick<BigIntStats, 'dev' | 'ino' | 'size' | 'mtimeNs' | 'ctimeNs'> & { fileKey?:
  { device: bigint; inode: bigint } }`. Its pass-through users (`sessionRecords.readIdentityFirstRecord`,
  `sessionFiles.sessionIdentityMetaOf`, `sessionRepair.ts`'s `accepts` callbacks) need no change.

- [ ] **Step 1: Write the failing test** in `exactTranscript.spec.ts`. It wires `fs.lstat`, `statSync` and `fs.open`
  (already `vi.fn`s there) so that the two transcript paths answer `withIno(real, id)`, and their opened handles
  answer `inoHandle(handle, id)`:

```ts
it('refuses two transcripts whose ids round to one Number as ambiguous (#5007)', async () => {
  const first = claude('first'), second = claude('second')
  fakeIds(new Map([[first, LARGE_INO], [second, NEAR_INO]]))
  await expect(lookup([path('claude', 'projects')], projects))
    .rejects.toThrow('more than one transcript matches the resumed conversation')
})
```

- [ ] **Step 2: Run** `npx vitest run src/engines/kit/exactTranscript.spec.ts -t "#5007"`. Expected: FAIL, it resolves
  to one path (the two fold into one identity).
- [ ] **Step 3: Implement.**
  - `identityBytes` takes one `handle.stat({ bigint: true })` as `before` and checks `fileKey` against it. The
    separate exact stat goes; that is the spec's "the separate `fileKey` stat goes". The version check compares dev,
    ino, size, mtimeNs and ctimeNs.
  - `after` and `now` are bigint, compared as today on ns times; `length = Math.min(Number(before.size), maxBytes)`.
  - No `budget?.step()` is added or removed, and both reason texts stay word for word.
  - `identityLines`: the same three stats are bigint, with `Number(before.size)` in its `Math.min`.
  - `nativeHeader`: `lstat(path, { bigint: true })`.
  - `exactTranscript`: every stat in the file is bigint and the `Stats` import goes.
    - `identity` is `` `${nativeFileKey(info)}:${info.mode}` ``; `signature` adds size, mtimeNs and ctimeNs.
    - The listing's mtime is `mtimeMsUp(info)`.
  - `sessionRepair.bounds.spec.ts`'s "retains lossless descriptor identity" case:
    - its version comes from `actual.stat(path, { bigint: true })` with `dev: 5n, ino: 9007199254740992n` and
      `fileKey: { device: 5n, inode: 9007199254740992n }`;
    - its spy answers one bigint stat, `{ ...original, dev: 5n, ino: 9007199254740993n, isFile: () => true }`;
    - it still expects `'not the file held by the process'`.
- [ ] **Step 4: Run**
  `npx vitest run src/engines/kit/exactTranscript.spec.ts src/engines/kit/identityScan.spec.ts src/engines/kit/nativeHeader.spec.ts src/lib/sessionRepair.bounds.spec.ts src/lib/sessionRepair.spec.ts src/lib/sessionRepair.metadata.spec.ts src/lib/sessionRepair.eager.spec.ts src/lib/nativeConversation.spec.ts`,
  `npm run typecheck`, and `grep -n "Number([^)]*mtimeMs" src/engines/kit/exactTranscript.ts` (no output).
  Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 4: The Hermes store pool (#1)

**Files:**
- Modify: `engines/kit/storePool.ts` (`stamp` :20, `verify`, `inspect`, the key at :119, `bytes`, the listing's mtime)
- Test: `engines/kit/storePool.spec.ts`

**Interfaces:**
- Consumes: `mtimeMsUp` (Task 2); `nativeFileKey`.

- [ ] **Step 1: Write the failing test.**
  - Its mocks of `lstat`, `stat`, `statSync` and `lstatSync` pass every argument through, and `control.frozen` holds
    `Stats | BigIntStats`.
  - A new `control.ids: Map<string, bigint>` makes those four answer `withIno(real, id)` for a listed path. It is
    cleared in `afterEach`.

```ts
it('reads two profiles whose store ids round to one Number as two stores (#5007)', async () => {
  store(home, [])
  const a = store(join(home, 'profiles', 'a'), [id]), b = store(join(home, 'profiles', 'b'), [other])
  control.ids.set(a, LARGE_INO); control.ids.set(b, NEAR_INO)
  expect(await read()).toHaveLength(2)
})
```

- [ ] **Step 2: Run** `npx vitest run src/engines/kit/storePool.spec.ts -t "#5007"`. Expected: FAIL, 1 row (the
  second store folds into the first as an alias).
- [ ] **Step 3: Implement.**
  - Every stat in `storePool.ts` is bigint and the `Stats` import goes.
  - `stamp` is `` `${nativeFileKey(info)}:${mode}:${nlink}:${size}:${mtimeNs}:${ctimeNs}` ``.
  - The store key joins `nativeFileKey` (or `'-'`) over main, wal and journal.
  - `info.nlink !== 1n`; `bytes` adds `Number(…size)`.
  - `listing.mtimeMs` is `profilesInfo ? mtimeMsUp(profilesInfo) : null`.
- [ ] **Step 4: Run**
  `npx vitest run src/engines/kit/storePool.spec.ts src/hookServer.hermes.spec.ts src/engines/hermesIdentity.golden.spec.ts src/engines/identities.hermes.spec.ts`,
  `npm run typecheck`, and `grep -n "Number([^)]*mtimeMs" src/engines/kit/storePool.ts` (no output). Expected: PASS,
  the frozen-folder (#4924) cases included.
- [ ] **Step 5: Commit** red then green.

---

### Task 5: Session location (#3)

**Files:**
- Modify: `engines/kit/sessionLocation.ts` (`inspect` :22, `fileInfo`, `signature`/`fileIdentity`/`stampTime`
  :33-36, the selected check :124, the newest lock :175-176)
- Test: `engines/kit/sessionLocation.spec.ts` (a `windows-e2e` spec)

**Interfaces:**
- Consumes: `mtimeMsUp` (Task 2); `nativeFileKey`.

- [ ] **Step 1: Write the failing test and the 1 µs guard** (Review Focus 2), both with `it` (Review Focus 5).
  `fakeIds` wires `fs.stat` (already a `vi.fn`) to answer `withIno(real, id)` for the listed paths, passing every
  argument through.

```ts
it('refuses two transcripts whose ids round to one Number as ambiguous (#5007)', async () => {
  const p = cursor('p'), q = cursor('q')
  fakeIds(new Map([[p, LARGE_INO], [q, NEAR_INO]]))
  await expect(lookup()).rejects.toThrow('more than one transcript matches the conversation')
})
it('takes the newer of two process locks 1 µs apart within one millisecond', async () => {
  lock(A, 1000.1); lock(B, 1000.101)
  await expect(copilot()).resolves.toBe(B)
})
```

- [ ] **Step 2: Run** `npx vitest run src/engines/kit/sessionLocation.spec.ts -t "#5007|1 µs"`. Expected: the first
  FAILS (resolves to `p`'s path); the second passes today and must stay passing.
- [ ] **Step 3: Implement.**
  - `inspect` takes `stat(path, { bigint: true })`; the types become `BigIntStats`.
  - `signature` is `nativeFileKey` plus size, mtimeNs and ctimeNs; `fileIdentity` is `nativeFileKey`.
  - `stampTime` is `info ? mtimeMsUp(info) : null`.
  - The selected check compares `nativeFileKey`s. The newest lock compares `mtimeNs`, both for `>` and for the tie.
- [ ] **Step 4: Run** the spec whole, `npm run typecheck`, and
  `grep -n "Number([^)]*mtimeMs" src/engines/kit/sessionLocation.ts` (no output). Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 6: The SQLite reader's handle cache (#4)

**Files:**
- Modify: `lib/sqliteBuiltin.ts` (`NATIVE_READER`'s `open()`, :108-118)
- Test: `lib/sqliteRead.spec.ts`

**Interfaces:** none.

- [ ] **Step 1: Write the failing test.**
  - The spec gains a pass-through `vi.mock('node:fs')` with `statSync: vi.fn(actual.statSync)`.
  - `Recording` subclasses `builtinSqlite()!` and records each path it opens.
  - The store is a plain rollback-journal one (not WAL), so the cache is decided by id alone.

```ts
it('opens a store again when its id changed, though both ids round to one Number (#5007)', () => {
  const db = journalStore(dir) // a local helper: a store with one table, made with the real DatabaseSync, not WAL
  const opened: string[] = []
  const Recording = class extends builtinSqlite()! {
    constructor(...args: ConstructorParameters<DatabaseConstructor>) { super(...args); opened.push(String(args[0])) }
  } as DatabaseConstructor
  const ids = [LARGE_INO, NEAR_INO]
  vi.mocked(statSync).mockImplementation(((path, options) => String(path) === db
    ? withIno(actual.statSync(path, options)!, ids.shift() ?? NEAR_INO) : actual.statSync(path, options)) as typeof statSync)
  expect(readBuiltin(Recording, db, 'SELECT 1;', [], 0)).toMatchObject({ ok: true })
  expect(readBuiltin(Recording, db, 'SELECT 1;', [], 0)).toMatchObject({ ok: true })
  expect(opened).toHaveLength(2)
})
```

- [ ] **Step 2: Run** `npx vitest run src/lib/sqliteRead.spec.ts -t "#5007"`. Expected: FAIL, opened once (the cached
  handle on the old file is kept).
- [ ] **Step 3: Implement.** `fs.statSync(dbPath, { bigint: true })`; the stamp is
  `size + ':' + mtimeNs + ':' + ctimeNs`; the cached `dev`/`ino` compare stays as written, now exact.
  `idleWalStore`'s `fstatSync` reads no id and stays.
- [ ] **Step 4: Run** `npx vitest run src/lib/sqliteRead.spec.ts src/lib/sqliteThread.spec.ts src/lib/sqlitePage.spec.ts src/lib/sqliteAvailability.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 7: The Hermes terminal record (#5, #24)

**Files:**
- Modify: `engines/kit/terminalRecord.ts` (`terminalRecordStamp` :43-47, `readOne` :69-77)
- Test: `engines/kit/terminalRecord.spec.ts` (its `node:fs/promises` mock gains `open: vi.fn(real.open)`, reset in
  `afterEach` as `lstat` is)

**Interfaces:** none.

- [ ] **Step 1: Write the failing test** (the record is the one "reads the record of this process" writes):

```ts
it('ignores a record whose opened file is not the one looked at, though the ids round alike (#5007)', async () => {
  write('tty-dev-pts-3', { session_id: ID, cwd: '/work', ts: 1_000 })
  const file = join(dir, 'tty-dev-pts-3')
  // lstat(file) answers withIno(real, LARGE_INO); open(file) answers inoHandle(real handle, NEAR_INO)
  expect(await readTerminalRecord(rule, home, ['tty-dev-pts-3'], 995_000))
    .toEqual({ state: 'ignored', reason: 'not a regular file' })
})
```

- [ ] **Step 2: Run** `npx vitest run src/engines/kit/terminalRecord.spec.ts -t "#5007"`. Expected: FAIL,
  `state: 'record'`.
- [ ] **Step 3: Implement.** In `readOne`, `lstat(file, { bigint: true })` and `handle.stat({ bigint: true })`, the
  check as written; `seen.size > rule.maxBytes` stays. `terminalRecordStamp`: `lstat(…, { bigint: true })` and
  `` `${info.ino}:${info.size}:${info.mtimeNs}` `` (in memory only, read by `core/main.ts`).
- [ ] **Step 4: Run** `npx vitest run src/engines/kit/terminalRecord.spec.ts src/engines/identities.hermes.spec.ts` and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 8: The log bundle's swap guard (#6)

**Files:**
- Modify: `lib/logBundle.ts` (`readLog` :103-110)
- Test: `lib/logBundle.spec.ts` (its `node:fs` mock: a hoisted `race.ids: { lstat?: bigint; fstat?: bigint }`
  applied by `lstatSync` and a new pass-through `fstatSync` with `withIno`; cleared in `afterEach`)

**Interfaces:** none.

- [ ] **Step 1: Write the failing test**

```ts
it('leaves out a log whose opened file is not the one checked, though the ids round alike (#5007)', () => {
  const root = mkdtempSync(join(tmpdir(), 'bundle-')), data = join(root, 'data')
  mkdirSync(data); writeFileSync(join(data, 'harness.log'), 'a log\n')
  race.ids = { lstat: LARGE_INO, fstat: NEAR_INO }
  const { included } = buildLogBundle({ logsDir: join(root, 'logs'), dataDir: data, version: '0',
    home: '/Users/nobody', redact: (t) => t })
  expect(included.filter((name) => name.startsWith('harness.log'))).toEqual([])
})
```

- [ ] **Step 2: Run** `npx vitest run src/lib/logBundle.spec.ts -t "#5007"`. Expected: FAIL, `harness.log` is
  included.
- [ ] **Step 3: Implement.** `lstatSync(path, { bigint: true })`, `fstatSync(fd, { bigint: true })`, the check as
  written; `size = Number(opened.size)`; `mtime` stays the stat's `Date`.
- [ ] **Step 4: Run** the spec whole and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 9: The Codex rollout's swap guard (#7)

**Files:**
- Modify: `deviceClaude/codexTurn.ts` (`openRollout` :50-77)
- Test: `deviceClaude/codexTurn.spec.ts` (a `windows-e2e` spec; gains a pass-through `vi.mock('node:fs')` whose
  `lstatSync`/`fstatSync` apply a hoisted `ids: { lstat?: bigint; fstat?: bigint }`, cleared in `afterEach`)

**Interfaces:** none (`openRollout` still returns `{ fd: number; size: number } | null`).

- [ ] **Step 1: Write the failing test** (with `it`, not `posix`):

```ts
it('a rollout whose opened file is not the one named gives nothing, though the ids round alike (#5007)', () => {
  const fx = codexHome(), rollout = fx.write(HEAD + lines(...FIXTURE))
  ids.lstat = LARGE_INO; ids.fstat = NEAR_INO
  expect(readTurnSetting(rollout, USER_TURN, fx.home)).toBeNull()
})
```

- [ ] **Step 2: Run** `npx vitest run src/deviceClaude/codexTurn.spec.ts -t "#5007"`. Expected: FAIL,
  `{ reviewer: 'user', mode: 'default' }`.
- [ ] **Step 3: Implement.** `named` and `opened` are bigint stats; the check as written;
  `return { fd, size: Number(opened.size) }`.
- [ ] **Step 4: Run** `npx vitest run src/deviceClaude/codexTurn.spec.ts src/deviceClaude/stop.spec.ts src/deviceClaude/codexAsked.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 10: The creation receipts' directory hold (#8)

**Files:**
- Modify: `lib/agentCreationReceipt.ts` (`holdDirectory` :512-530 only; the file's other stats read no id)
- Test: `lib/agentCreationReceipt.spec.ts` (its `node:fs` mock: `openSync` records each fd's path; `fstatSync` and
  `lstatSync` answer `withIno` from hoisted `ids.fstat`/`ids.lstat` maps keyed by path; cleared in `afterEach`)

**Interfaces:** none.

- [ ] **Step 1: Write the failing test**

```ts
it('revokes a deferred callback when its receipt directory answers another id that rounds alike (#5007)', async () => {
  const { directory, receipts } = fixture()
  ids.fstat.set(directory, LARGE_INO); ids.lstat.set(directory, NEAR_INO)
  const effect = vi.fn(async () => created)
  const answer = await receipts.runIntent(id, fingerprint, request, held, async () => effect).catch((error) => error)
  expect(answer).toMatchObject({ code: 'CREATION_STORAGE_FAILED' })
  expect(effect).not.toHaveBeenCalled()
})
```

- [ ] **Step 2: Run** `npx vitest run src/lib/agentCreationReceipt.spec.ts -t "#5007"`. Expected: FAIL, the effect
  runs.
- [ ] **Step 3: Implement.** `fstatSync(fd, { bigint: true })` and `lstatSync(this.directory, { bigint: true })`; the
  check as written.
- [ ] **Step 4: Run** the spec whole and `npm run typecheck`. Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 11: The registry lock's identity (#9)

**Files:**
- Modify: `lib/registryPersistence.ts` (`lockNow` :296-305, `removeLockNow` :307, `registryFileLock`'s `identity`
  :373 and :422, `removeOwned` :383-390, the busy turn :441-460)
- Test: `lib/registryPersistence.spec.ts` (its `node:fs` mock gains a pass-through `lstatSync` that hands a defined
  result to a new `interleave.statSync?(path, value)`; `throwIfNoEntry: false`'s `undefined` passes untouched)

**Interfaces:**
- Consumes: `mtimeMsUp` (Task 2).

- [ ] **Step 1: Write the failing test**

```ts
it('does not reclaim a dead owner\'s lock whose second look answers another id that rounds alike (#5007)', async () => {
  mkdirSync(lock, { mode: 0o700 })
  publish('dead-owner', 2_147_483_647)
  interleave.stat = async (path, value) => path === lock ? withIno(value as Stats | BigIntStats, LARGE_INO) : value
  interleave.statSync = (path, value) => path === lock ? withIno(value, NEAR_INO) : value
  const apply = vi.fn(async () => {})
  expect(await registryFileLock(directory, deadline(500), apply).catch((error) => error)).toBeInstanceOf(Error)
  expect(apply).not.toHaveBeenCalled()
  expect(JSON.parse(readFileSync(owner, 'utf8')).token).toBe('dead-owner')
})
```

- [ ] **Step 2: Run** `npx vitest run src/lib/registryPersistence.spec.ts -t "#5007"`. Expected: FAIL, the lock is
  reclaimed and `apply` runs.
- [ ] **Step 3: Implement.**
  - Every lock-folder stat is bigint: `lockNow`, `identity`, `removeOwned`, and the busy turn's look and recheck.
  - `identity`, `lockIdentity` and `lockNow`'s parameter are typed `Pick<BigIntStats, 'dev' | 'ino'>`.
  - Mode is `(stat.mode & 0o777n) !== 0o700n`; uid is `stat.uid !== BigInt(owner)`.
  - `since = mtimeMsUp(stat)`. It is arithmetic with `Date.now()`, and rounded up the lock never looks older than
    today, so an ownerless lock is never reclaimed earlier.
  - `ownerStat` (no id) and the existence look `lstatSync(lock, { throwIfNoEntry: false })` stay number.
- [ ] **Step 4: Run** the spec whole, `npm run typecheck`, and
  `grep -n "Number([^)]*mtimeMs" src/lib/registryPersistence.ts` (no output). Expected: PASS.
- [ ] **Step 5: Commit** red then green.

---

### Task 12: The workspace identity in the core (#10)

**Files:**
- Modify: `core/agents/create.ts:146` (and its import of `nativeFileKey` from `'../../engines/kit/nativePaths.js'`,
  already a core file)
- Test: `core/agents/create.spec.ts` (its `node:fs` mock gains `statSync: vi.fn(actual.statSync)`)

**Interfaces:** none.

- [ ] **Step 1: Write the failing test.** Add the mode `'replaced workspace, ids alike'` to the it.each list at :194
  and to `expected`'s list of modes with no pre-trust (:225). In its setup, `statSync(cwd, …)` answers
  `withIno(real, LARGE_INO)`, and `withIno(real, NEAR_INO)` once its `native` step set `replaced = true` (no rename:
  only the id differs). The case's own assertions then apply: `result.ok` true, `preTrustCodexProject` not called.
- [ ] **Step 2: Run** `npx vitest run src/core/agents/create.spec.ts -t "ids alike"`. Expected: FAIL,
  `preTrustCodexProject` called once.
- [ ] **Step 3: Implement** the one line:
  `` const workspaceIdentity = () => `${nativeFileKey(statSync(cwd, { bigint: true }))}:${realpathSync(cwd)}` ``.
- [ ] **Step 4: Run** the spec whole and `npm run typecheck`. Expected: PASS; `create.ts` stays fully covered (V2).
- [ ] **Step 5: Commit** red then green.

---

### Task 13: `harness update`'s installed check (#11)

**Files:**
- Modify: `cli.ts` (`isInstalledCli` :1333-1340)

**Interfaces:**
- Consumes: Task 1's walk, this task's red test: `cli.ts` has no export and no spec, and `harness update` run from
  `.ts` returns before it. The walk naming `cli.ts:1338` is its red test, with no new test seam (the leader).

- [ ] **Step 1: Run** `npx vitest run src/architecture.fileIds.spec.ts`. Expected: the walk lists `cli.ts` (2).
- [ ] **Step 2: Implement.** Both stats take `{ bigint: true }`; the compare is as written. Its overlap with
  `isInstalledCopy` goes to the leader separately (spec), not here.
- [ ] **Step 3: Run** the same spec and `npm run typecheck`. Expected: the walk no longer lists `cli.ts`; typecheck
  PASS.
- [ ] **Step 4: Commit** (one commit).

---

### Task 14: The resume repair's same-file check (#14)

**Files:**
- Modify: `engines/kit/resumeRepair.ts` (`sameFile` :123-126, `locateRepairHistory`'s `before` :238-250,
  `repairHistory`'s size uses and `unchanged()` :265-279)

**Interfaces:**
- Produces: `locateRepairHistory(…)` returns `{ file: string; before: BigIntStats } | null`
  (`engines/resumeRepairs.ts` reads only `.file`).

- [ ] **Step 1: Implement.**
  - `sameFile(a: BigIntStats, b: BigIntStats)` compares ino, dev, size, mtimeNs and ctimeNs.
  - `before` is `lstatSync(file, { bigint: true })`, and its uid check is `before.uid !== BigInt(process.getuid())`.
  - `before.size > limits.maxBytes` stays; `scanHistory` gets `Number(before.size)`.
  - `unchanged()` takes one `fstatSync(input, { bigint: true })` and hands it to both `sameFile` and `repairFile`, in
    place of today's two fstats (one stat per check).
- [ ] **Step 2: Run** `npx vitest run src/engines/kit/resumeRepair.spec.ts src/engines/kit/resumeRepair.real.spec.ts src/lib/resumeAgentService.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit; no behaviour changes).

---

### Task 15: The engine-home catalog (#15)

**Files:**
- Modify: `engines/kit/homeCatalog.ts` (`stamp` :14, `inspect` :41-46, `readHomeCatalog` :91-119)
- Test: `engines/kit/homeCatalog.spec.ts` (`ntfs()` :278-282; a `windows-e2e` spec)

**Interfaces:** none (`version` is in memory: `homeAdoption.ts`, `engineHomes.ts`).

- [ ] **Step 1: Implement.**
  - `stamp(s: BigIntStats)` is `` `${nativeFileKey(s)}:${s.mode}:${s.uid}:${s.size}:${s.mtimeNs}:${s.ctimeNs}` ``.
  - `inspect(info: BigIntStats, platform)` checks `info.uid !== BigInt(process.getuid())` and
    `(info.mode & 0o022n) !== 0n`; `info.size > MAX_BYTES` stays.
  - The four stats in `readHomeCatalog` are bigint. `Buffer.alloc(Number(before.size))`.
  - `absent()`'s parent `lstatSync` reads no id and stays.
- [ ] **Step 2: Make `ntfs()` keep the stat's type** (Review Focus 3).
  - It passes `(name, options)` through.
  - On a bigint stat it sets `mode: (info.mode & BigInt(S_IFMT)) | BigInt(bits)` and `uid: 0n`.
  - The first "on Windows" case adds `expect(vi.mocked(fs.lstatSync)).toHaveBeenCalledWith(catalog(), { bigint: true })`.
- [ ] **Step 3: Run** `npx vitest run src/engines/kit/homeCatalog.spec.ts src/engines/kit/homeAdoption.spec.ts src/engines/kit/homeAdoption.process.spec.ts src/lib/engineHomes.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 4: Commit** (one commit).

---

### Task 16: The Codex app's projects file (#16)

**Files:**
- Modify: `cable/hosts/codexAppThreads.ts` (`stampOf` :89, `readProjects` :269-299)

**Interfaces:** none.

- [ ] **Step 1: Implement.**
  - `readProjects`' four stats (`found`, `opened`, `after`, `now`) are bigint, and `now.ino !== opened.ino` is now
    exact. `found.size > MAX_STATE_BYTES` stays.
  - `stampOf(stats: Stats | BigIntStats)` gives size and mtime at the stat's own precision (`mtimeNs` on a bigint
    stat). Its `index()` use keeps its number `lstat` (B).
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/codexAppThreads.spec.ts` (with "the JSON file is parsed again only
  when its size or mtime changed…", Review Focus 4) and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit).

---

### Task 17: The live stream's rewrite boundary (#17)

**Files:**
- Modify: `engines/kit/transcriptOpen.ts` (`regular` :32, `transcriptStat` :90-93), `engines/worker/liveStreams.ts`
  (`Rewrite` :28, `at()` :58-63)
- Test: `engines/kit/transcriptOpen.spec.ts` (one assertion beside the size-4 case at :34)

**Interfaces:**
- Produces:
  - `transcriptStat(path: string, platform?: NodeJS.Platform): Promise<Stats>`, unchanged for its other callers
    (`watcher/watcher.ts`, `engines/claude/subagentStats.ts`);
  - an overload `transcriptStat(path: string, platform: NodeJS.Platform, options: { bigint: true }): Promise<BigIntStats>`,
    Node's own option, so the refusal of Windows shapes (`refuseShape`) stays the one way in;
  - `regular<T extends Stats | BigIntStats>(info: T): T`.

- [ ] **Step 1: Implement.** `Rewrite` holds `device: bigint; inode: bigint` (in memory only).
  `at()` calls `transcriptStat(file, process.platform, { bigint: true })`. `unchangedSince` compares as written. In
  `transcriptOpen.spec.ts` add
  `expect((await transcriptStat(path, process.platform, { bigint: true })).size).toBe(4n)`.
- [ ] **Step 2: Run** `npx vitest run src/engines/kit/transcriptOpen.spec.ts src/engines/kit/transcriptOpen.guard.spec.ts src/engines/worker/liveStreams.rewrite.spec.ts src/engines/worker/liveRequests.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit).

---

### Task 18: Reads where ids stay small (#18-#22)

**Files:**
- Modify:
  - `homeMove/bridge.ts` (`lstatOrNull` :234 returns `BigIntStats | null`; `hardLink` :198-201 compares as written);
  - `lib/localSocket.ts` (`claim` :304-308: both `lstatSync` bigint);
  - `services/devices.ts` (`socketStat` :353 bigint; `socketOwner` returns `Number(uid)` or null; `socketId` is
    `nativeFileKey(stat)`, imported from `'../engines/kit/nativePaths.js'`);
  - `lib/installedCopy.ts:19` (both stats bigint);
  - `harnessd/processName.ts` (`NamedNodeFs.identity` :29 returns `Pick<BigIntStats, 'dev' | 'ino'> | null`;
    `nodeFs.identity` takes `statSync(path, { bigint: true, throwIfNoEntry: false })`; the compare at :87 as written).
- Test: `harnessd/processName.spec.ts:18` (its fake files' ids become bigints)

**Interfaces:** `NamedNodeFs.identity` as above.

- [ ] **Step 1: Implement** as listed.
- [ ] **Step 2: Run** `npx vitest run src/homeMove/bridge.spec.ts src/lib/localSocket.spec.ts src/services/devices.spec.ts src/services/devicesGuard.spec.ts src/services/devicesListener.spec.ts src/services/devicesProcess.spec.ts src/lib/installedCopy.spec.ts src/harnessd/processName.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit).

---

### Task 19: cmux's log reader (#23)

**Files:**
- Modify: `cable/hosts/cmuxFocus.ts`
  - `CmuxLogFiles.fstat` :40 returns `Promise<{ dev: bigint; ino: bigint; size: number }>`;
  - `cmuxLogFiles()` :49-56 takes the fstat with `{ bigint: true }`, and `size` becomes `Number(size)`;
  - `Kept` :86 and `Loaded` :101 hold bigint `dev`/`ino`.
- Modify: `testing/fakeCmux.ts:339` (answers `dev: 1n, ino: BigInt(opened(fd).ino)`)

**Interfaces:** `CmuxLogFiles.fstat` as above.

- [ ] **Step 1: Implement** as listed.
- [ ] **Step 2: Run** `npx vitest run src/cable/hosts/cmuxFocus.spec.ts src/cable/hosts/cmuxCli.spec.ts src/services/devices.spec.ts src/testing/fakeLogs.spec.ts`
  and `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit).

---

### Task 20: The macOS dial finder's device list (#25)

**Files:**
- Modify: `cable/serial.ts:251-254` (`findDarwin`'s `listDev`)

**Interfaces:** none (the fingerprint text `` `${name}:${ino}:${rdev}` `` is unchanged: a bigint prints the same
digits).

- [ ] **Step 1: Implement.** `lstatSync(`/dev/${name}`, { bigint: true })`. A3: macOS devfs ids stay small, so no
  behaviour changes and there is no red test; the walk stops listing `cable/serial.ts`.
- [ ] **Step 2: Run** `npx vitest run src/cable/serial.spec.ts src/cable/serialWindows.spec.ts`,
  `npx vitest run src/cable/serial.real.spec.ts --maxWorkers=1` (the `cli-serial` gate, macOS), and
  `npm run typecheck`. Expected: PASS.
- [ ] **Step 3: Commit** (one commit).

---

### Task 21: The racy window's millisecond where #4924 truncates

**Files:**
- Modify:
  - `engines/kit/nativeFiles.ts:150` (`const mtimeMs = mtimeMsUp(before)`; the import from `'./identityScan.js'`
    gains `mtimeMsUp`);
  - `lib/engineBin.ts:385` (`outsideRacyWindow(mtimeMsUp(before), listedAt)`; its import from
    `'../engines/kit/identityScan.js'` gains `mtimeMsUp`);
  - `engines/kit/nativeInstall.ts:294` (`listingHeldSync(directory, entries, mtimeMsUp(history), stampedAt)`; its
    import from `'./identityScan.js'` gains `mtimeMsUp`).
- No other task touches these three files. Each already imports from `identityScan.ts`, which Task 3 edits; this task
  does not edit it.

**Interfaces:**
- Consumes: `mtimeMsUp` (Task 2). `before` (`nativeFiles.ts:125`, `engineBin.ts:363`) and `history`
  (`nativeInstall.ts:205`) are already bigint stats.

No red test (the leader): the window only gets up to 1 ms longer, so a folder is listed again at least as often as
today, never less. Task 2's test covers the helper.

- [ ] **Step 1: Implement** the three lines as listed. `nativeInstall.ts:49`'s number `lstatSync(…).mtimeMs` is an
  installer's age, not the racy window, and stays.
- [ ] **Step 2: Run**
  `npx vitest run src/engines/kit/nativeFiles.spec.ts src/engines/kit/nativeInstall.spec.ts src/engines/kit/nativeInstallProcess.spec.ts src/lib/engineBin.spec.ts src/lib/engineBin.async.spec.ts src/lib/engineBin.pathEntries.spec.ts`,
  `npm run typecheck`, and
  `grep -n "Number([^)]*mtimeMs" src/engines/kit/nativeFiles.ts src/lib/engineBin.ts src/engines/kit/nativeInstall.ts`
  (no output). Expected: PASS, the #4924 racy-window cases included.
- [ ] **Step 3: Commit** (one commit).

---

### Task 22: The hook's executable identity (#26)

**Files:**
- Modify: `cli/hook/notify.mjs` (`executableIdentity` :1474-1481)
- Test: `cli/src/hookNotify.spec.ts`
  - `RunHookOpts` gains `idsRoundAlike?: boolean`.
  - In `runHook`'s `processEngine === 'grok'` branch (:364-368), when it is set: a separate `cursor-agent-target`
    file (mode 0o755) with a `cursor-agent` link in `binDir`, and one more `--import` preload in `NODE_OPTIONS`, made
    as the spec's other preloads are (`syncBuiltinESMExports()`). The preload wraps `fs.statSync`: for
    `realpathSync(grok-target)` it answers id `${LARGE_INO}n`, for `realpathSync(cursor-agent-target)`
    `${NEAR_INO}n`, as `withIno` does (`typeof s.ino === 'bigint' ? id : Number(id)`, prototype kept). Every
    argument passes through. `LARGE_INO`/`NEAR_INO` come from `./testing/largeFileId.js`.

**Interfaces:** none (the key text `` `${dev}:${ino}` `` keeps its shape; every key compared is made here).

This is a behaviour fix with a red test: on macOS and Linux the preload fakes what Windows answers, two different
binaries whose Number ids round to one, at the hook's own layer (a real hook process, as every case in this spec).

- [ ] **Step 1: Write the failing test** in `describe('hook notify Grok lifecycle')`, beside "writes an offline
  fallback registry entry under the trusted Grok root":

```ts
it('owns a Grok `agent` though a separate cursor-agent\'s file id rounds to the same Number (#5007)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'adapter-hook-grok-ids-'))
  tmpDirs.push(dir)
  const grokHome = join(dir, 'grok'), dataDir = join(dir, 'data'), cwd = '/tmp/grok-ids'
  const sessionId = '5d1c7a52-8f0e-4b8b-9a51-3f6f0c2b7e10'
  const transcript = join(grokHome, 'sessions', encodeURIComponent(cwd), sessionId, 'updates.jsonl')
  mkdirSync(join(transcript, '..'), { recursive: true })
  writeFileSync(transcript, '{}\n')
  await runHook({
    port: 9, tmuxPane: '%47', engine: 'grok', processEngine: 'grok', idsRoundAlike: true,
    processExecutable: 'agent', processArgs: 'agent', grokHome, dataDir,
    input: { hookEventName: 'session_start', sessionId, cwd },
  })
  expect(JSON.parse(readFileSync(join(dataDir, 'registry.json'), 'utf8'))).toMatchObject([{ sessionId, engine: 'grok' }])
}, hookCase(1))
```

- [ ] **Step 2: Run** `npx vitest run src/hookNotify.spec.ts -t "#5007"`. Expected: FAIL, `ENOENT` on
  `registry.json`: Cursor's and Grok's keys are one string, so `hookFileOwner` answers `conflict` and the `agent`
  process is not Grok's.
- [ ] **Step 3: Implement.** `statSync(realPath, { bigint: true })`; `stat.isFile()` and the key text as written
  (`String()` of a bigint prints its exact digits).
- [ ] **Step 4: Run** `npx vitest run src/hookNotify.spec.ts src/hookNotify.question.spec.ts src/hookCaller.windows.real.spec.ts`
  (the last skips off Windows). Expected: PASS, the Grok/Cursor `agent` cases included.
- [ ] **Step 5: Commit** red then green.

---

## Verification

**V1. The branch on macOS** (main session, after the last cherry-pick). In `cli/`:
- `npm run typecheck`.
- Every spec named in Tasks 1-22 in one run, with `src/architecture.spec.ts` and `src/testing/coreSpecs.spec.ts`.

Expected:
- PASS, `architecture.fileIds.spec.ts` walk included.
- `git diff 5392cc250 --name-only -- src/core` names only `core/agents/create.ts` and its spec.
- `git diff 5392cc250 -- src/architecture.coreFiles.txt src/architecture.coreSpecs.txt src/engines/worker/liveProtocol.ts src/lib/transcriptBoundary.ts`
  is empty: no core list or wire format moved.
- Review: every `.mtimeMs`/`.ctimeMs` left in a file moved to bigint stats is a racy-window number from `mtimeMsUp`,
  never a stat's field (Review Focus 1, 2).
- `grep -rn "Number([^)]*mtimeMs" src --include=*.ts | grep -v "spec\.ts"` prints only `lib/sessionCheckpoint.ts:237`,
  a stored checkpoint field from a number stat, not the racy window (Task 21's three are gone).
- `git diff 5392cc250 --name-only -- src/tui src/dsh src/lib/publishedGridConfig.ts ../tui ../os` is empty (the user's
  standing word).

**V2. Local gates** (macOS, once on the final head, receipts in the PR).
`python3 scripts/local-checks.py --list $(git diff --name-only 5392cc250...HEAD)` prints:
- `cli-core`: `npm run test:core`. 17 touched files are in `architecture.coreFiles.txt`, the core line among them and
  Task 21's `nativeFiles.ts`, `engineBin.ts` and `nativeInstall.ts`, and `services/devices.ts` is held at 100% with
  the rest of `services/`. Each file stays within its `coverage-baseline.core.json` counts; `core/agents/create.ts`
  and `lib/installedCopy.ts` stay at 100%. It also runs `hookNotify.spec.ts` (in `architecture.coreSpecs.txt`), so
  Task 22's case runs on macOS here, where the hook reads process images through `lsof`.
- `cli-harnessd`: `npm run test:harnessd` (`processName.ts`).
- `cli-portability`: `npm run test:portability` (`registryPersistence.ts`).
- `cli-resume`: `npm run test:resume` (`sessionRepair.bounds.spec.ts`).
- `cli-serial`: `npx vitest run src/cable/serial.real.spec.ts --maxWorkers=1` (Task 20).

`cli/hook/notify.mjs` adds no gate of its own (`--list cli/hook/notify.mjs` prints `{}`).

A gate failure is the branch's only if the same case passes at the base; `test:core`'s timing cases have failed
before on a loaded Mac. A "has full coverage now: delete its entry" line means deleting that entry from
`cli/coverage-baseline.core.json` in one commit.

**V3. PR CI** (automatic on the draft pull request, no extra run). `scripts/ci-plan.py`'s selection for these paths:
- `cli`, `cross-read-scan`, `pty`, `companions`, `desktop`, `mobile`, `os` and `firmware`.
- `windows-e2e`: `sessionLocation`, `codexTurn`, `homeCatalog`, `create.ts`, `agentCreationReceipt.ts`,
  `localSocket.ts`, `engineBin.ts`, `cli/hook/notify.mjs` and the `cable/` files.
  - Both legs must show `sessionLocation.spec.ts`, `codexTurn.spec.ts` and `homeCatalog.spec.ts` passing on Windows.
  - Task 5's and Task 9's new cases must have run, not been skipped (Review Focus 5).
- `dial-hosts` and `linux-e2e` (`cable/hosts/`, `services/devices.ts`; `cli/hook/notify.mjs` adds `hookWait.e2e.ts`
  and the dial app eval's files).

No change to `scripts/ci-plan.py` or any workflow.

**V4. The Dell** (Windows 11; Builder04 runs it in phase 4 on the final head; the leader gives the turn; access as
the 2026-12-09 windows-folder-signature plan's V4). The builder writes a runbook and two throwaway scripts, posts the
runbook on #5007 and commits neither: `gen.mjs` (plain Node, no repo import) and `probe.ts`. The steps:

1. **Trees.** Make a new folder `<T>` in DELL's temp folder. `git archive` the base `5392cc250` into `<T>\base` and
   the head into `<T>\head`. Use a throwaway profile: `USERPROFILE`, `HOME`, `APPDATA`, `LOCALAPPDATA`, `TEMP` and
   `TMP` under `<T>\home`, and `GIT_CEILING_DIRECTORIES=<T>`. Run `npm ci` in both `cli` folders.
2. **Fixture.** `node gen.mjs --out <T>\fx-<n> --profiles <n>`, for n = 16 and n = 64:
   - **Stage.** Make the 1+n stores in `<T>\stage-<n>` with `node:sqlite`. The table is
     `sessions (id TEXT PRIMARY KEY, source TEXT, cwd TEXT, started_at REAL)`; the default store gets 2 rows and each
     profile 1, as #4924's `resume-hermes-<n>` fixture has: 18 and 66 rows.
   - **Folders.** Make every target folder: `hermes` and `hermes\profiles\profile-<p>`.
   - **Churn.** K = 2×(n+1) placeholder files in `<T>\churn`. Each round creates K and deletes K. Then a probe file's
     `statSync(…, { bigint: true }).ino >> 48n` is its sequence number. Stop at sequence ≥ 33, or at 64 rounds, or
     after 10 minutes.
   - **Place.** `copyFileSync` each staged store to its `state.db`, so the new files take the churned records.
   - **Report.** Print JSON: rounds, seconds, the count of store ids above 2^53, and the Number collisions (pairs
     with the same `dev` and the same `Number(ino)` but different bigint ids). If no id passed 2^53 it says so in
     words: "could not reach 2^53 in <rounds> rounds".
3. **The proof.** `probe.ts`, run with each tree's own `tsx` on the same fixture, base then head. It imports
   `readStorePool` and `HERMES_HOMES` from `<tree>\cli\src` and prints the row count of
   `readStorePool(HERMES_HOMES, <fx>\hermes, { sql: 'SELECT id FROM sessions LIMIT 100;', params: [], maxRows: 100, maxBuffer: 1 << 20, columns: ['id'] })`.
   A person should see:
   - head: 18 and 66;
   - base: fewer whenever the generator reported collisions (#4924's run had 16 and 56).
4. **Specs**, at the head and at the base, with `--maxWorkers=1`:
   - `src/engines/kit/storePool.spec.ts`, `src/engines/kit/identityScan.spec.ts` and the A1 specs:
     `exactTranscript`, `sessionLocation`, `lib/sqliteRead`, `terminalRecord`, `lib/logBundle`,
     `deviceClaude/codexTurn`, `lib/agentCreationReceipt`, `lib/registryPersistence` and `core/agents/create`;
   - plus `src/architecture.fileIds.spec.ts`, at the head only.

   The new cases must pass at the head. An old case failing at the head is the branch's only if it passes at the base
   (`storePool.spec.ts` had about 40 teardown `EPERM` failures at the base in #4924's run).
5. **Clean up.** Remove `<T>` by its exact name.

If ids never passed 2^53, the `LARGE_INO`/`NEAR_INO` red tests stand as the proof, and the PR body says the Dell
could not reproduce.

**V5. Cost on macOS** (one number, idle Mac, same Node, `node -v` recorded). Use the throwaway #4924 script
`/private/tmp/claude-502/-Users-macken-harnesses-openharness/9da61c78-0a3b-4c10-976d-48a53c4baed7/scratchpad/v5-timing.ts`.
If it is gone, rewrite it from #4924's plan V5: 20 warm-up runs, 200 timed, the Hermes fixture dated 60 s back.
1. Run it on a `git archive` tree of `5392cc250` and of the head (`npm ci` in each `cli`):
   `--tree <tree> --work <new folder> --out <tree>.json --only resume-hermes-16`.
2. Then `--compare base.json head.json`.

The PR states `readStorePool`'s median change for 16 profiles as one percentage (a bigint stat is expected to cost what
a number stat costs). Above a few percent, tell the leader before landing.

**What PR CI does not run** ([the list](../validation-and-release.md#what-pr-ci-does-not-run)):
- The CLI per-file coverage gates: V2.
- The serial specs on macOS: V2's `cli-serial` (Task 20).
- macOS process images: the hook reads an `agent` process's image through `lsof` and `executableIdentity` (Task 22).
  `hookNotify.spec.ts` runs on macOS in V2's `cli-core`.
- The full CLI end-to-end suite: once on the branch, **Actions → CLI end to end → Run workflow**. It uses a real
  daemon, private tmux and fake engines, with no account and no production. It is needed because agent creation, the
  registry lock, session lookups and the Hermes pool are user-facing flows.
- Codex hook trust, the guest check, Desktop and Device: none, as their areas are not touched (`dialCodexPluginSetup.ts`
  stays as it is).

**Local gates:** V2's list.

No backend, account or production is involved; no check needs the user.

## Open questions

None. The leader's answers to the draft's five are in the plan: `cable/serial.ts` is A3 (#25, Task 20, `cli-serial`
gate); `cli.ts`'s red test is the check (Task 13); the narrower inner-script rule (Task 1, Step 1); `mtimeMsUp` at
the three places #4924 truncates (Task 21); `cli/hook/notify.mjs` is fixed here by hand with a red test (#26, Task 22).
