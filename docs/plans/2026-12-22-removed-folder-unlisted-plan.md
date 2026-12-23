# A removed account's folder leaves the lists and can't be launched: Implementation Plan

> **For agentic workers:** carry this plan out by docs/joining/phases.md phase 3, task by task. Steps use checkbox
> (`- [ ]`) syntax for tracking.

**Goal:** Remove of a folder Harness made signs it out, unlinks every link in it without following any, deletes it and
takes it off its engine's list. A folder of the person's leaves the lists too, losing only Harness's links. After that,
neither the lists nor the core take it as a home, and a create that names an unlisted home starts on System default.

**Architecture:**
- One walk, in its own file in the accounts service (`cli/src/accounts/folderRemoval.ts`), serves Remove, `takeAway` and
  the old removals finished at start. A second, top-level only (`cli/src/accounts/harnessLinks.ts`), takes Harness's
  links out of a folder of the person's.
- The two list files get one writer, an in-process queue in the accounts service (`cli/src/accounts/profileLists.ts`).
  It also answers the four profile requests, which leave the models service, and the two new unlink requests. The list
  and link functions it calls look at folders asynchronously.
- The core loses the prefix rule as a way to list, keeps it only to refuse an old Desktop's create into an unlisted
  Harness folder, and gains `listedHomeOr` (shared with #5895). A create falls back through it to System default, and a
  restart refuses through it.

**Tech Stack:**
- TypeScript (Node 24, vitest) for the CLI daemon, accounts service and core.
- Flutter for the Desktop confirm, the gallery and the click-through test.

**Spec:** `docs/plans/2026-12-22-removed-folder-unlisted-design.md`

## Global Constraints

- **Log lines.** None names a path or a person.
  - `[accounts] <engine> folder removed · unlinked N · kept M`
  - `[accounts] <engine> folder not removed · <errorKind>`
  - `[accounts] <engine> old removals finished · N · kept M`
  - `[accounts] <engine> folder of the person's · off the list` (today's line, kept), and on a failure
    `[accounts] <engine> folder of the person's · still on the list · <errorKind>`
  - `[launch] claude home not listed · System default`
  - For Codex, the same shape:
    - `[launch] codex home not listed · System default`;
    - the owner's app naming a folder that isn't there: `[launch] codex home not there · System default`.
- **What stays** in a made folder:
  - Claude: a `CLAUDE_HISTORY_FOLDERS` entry that is not a link;
  - every `<name>.harness-merge[-N][.offset]` and `<name>.harness-replaced[-N]`;
  - `history.jsonl`, unless it is a link or has System default's `history.jsonl` identity (`${dev}:${ino}`, bigint
    `lstat`);
  - Codex: `sessions` and `archived_sessions`.
- **Deleted only when all hold:**
  - `made` is true;
  - the real folder's parent is the real `<engine>-profiles`;
  - it is not System default's (by identity, as `isOne`);
  - `account.home` itself is a real directory.
- **A Harness link** in a folder of the person's: an entry at the folder's top that `lstat` calls a symbolic link (a
  junction too), whose `readlink` text, with a leading `\\?\` taken off on win32 and made absolute against the folder,
  equals `resolve(systemDefault, name)` (letter case ignored on win32). `systemDefault` is the folder as named
  (`defaultFolder(engine, launch)` in `folders.ts`), as the history and the setup wrote their links. Any other link,
  and every file, is untouched. Nothing of System default is read.
- **Requests:**
  - Names: `claude_profiles_list`, `claude_profile_link`, `codex_profiles_list`, `codex_profile_link` (same payloads
    and answers), plus the new `claude_profile_unlink` and `codex_profile_unlink`.
  - All six keep the models service's `asker.owner` check: a guest gets `{ error: 'OWNER_REQUIRED' }`.
  - Unlink answers `{ ok: true }` whether or not the path was listed.
  - Both unlinks are sealed in `MACHINE_REQUESTS` (`lib/e2ee/applicationFrames.ts`); `lib/e2ee/core.ts`, the Desktop
    and the phone don't change.
  - Remove's new refusal is `{ error: 'FOLDER_NOT_REMOVED' }`.
- **No synchronous look in the accounts service's process.** The list functions and link's look at its folder use
  `node:fs/promises`, each look through `answered` (`accounts/answered.ts`). The list file's own read and write stay as
  today (Harness's data folder). The core's `claudeHomeListed` stays synchronous.
- **Create, Claude:** malformed → dropped to System default (as today); another engine or a grid → refused (as
  today); listed → used; unlisted, under Harness's `claude-profiles` and there → `INVALID_CLAUDE_HOME`, detail as today
  (`claudeHome is not a Claude profile of this machine`); any other unlisted → System default, with the log line.
- **Create, Codex:** anyone but the owner's app: malformed or on a drive that doesn't answer → refused as today;
  unlisted → System default. The owner's app: a folder that isn't a directory → System default; a drive that doesn't
  answer → launched as today.
- **Copy:** `Its folder and sign-in are deleted. Its conversations stay.`
- **Tests:**
  - Throwaway folders only, made by the test under the OS temp folder. Never the real `~/.claude`, `~/.codex` or
    `~/.harness`. No keychain.
  - Every test that removes or unlinks counts the files behind each link itself, before and after; the code counts
    nothing.
  - Run each one from `cli/` with `/Users/macken/harnesses/node-v24.22.3-darwin-arm64/bin` first on `PATH`:
    `env -u TMUX -u TMUX_PANE node node_modules/vitest/vitest.mjs run <file>`.
- **The core's files:**
  - Touched: `lib/claudeHomes.ts`, `core/agents/launches.ts`, `core/api.ts` and `core/main.ts` (wiring).
  - They need Builder12's core review and `npm run test:core`'s 100%.
  - The core gains no record. The prefix rule no longer lists; it only refuses.
- **#5895** (Builder10) changes `folders.ts` `remove` (rows as a function, `rowsOn`), moves a removed account's agents
  to System default first, and may add `listedHomeOr` first. Rebase on whichever lands first, and keep its signatures.

## Review Focus

The spec implies these, but none of its tests exercises them. Each has its test in the task named.

1. **A folder swapped for a link during the walk** (a setup's `replaceFolder`, or anyone). The walk stops with `MOVED`
   and touches nothing behind the link. Tasks 1 and 2.
2. **System default named by another path since** (the person set `CLAUDE_CONFIG_DIR` after an earlier release linked
   their folder). A link to the old System default's `projects` is not a Harness link now, and stays. Task 2.
3. **The entry bound reached.** The walk stops with `TOO_MANY_ENTRIES`, Remove answers `FOLDER_NOT_REMOVED`, the account
   stays listed, and a second Remove goes on. Tasks 1 and 7.
4. **A make while a Remove deletes `claude-profiles/1`.** The make waits its turn and gets a fresh record, never the
   removed one's. Task 7.
5. **A folder of the person's an agent runs in, at a start.** Its links stay, and it stays listed until a start finds
   no agent there. Task 8.

---

### Task 1: The walk, which never follows a link (xhigh)

**Files:**
- Create: `cli/src/accounts/folderRemoval.ts`, `cli/src/accounts/folderRemoval.spec.ts`.
- Test (unchanged, must stay green): `cli/src/accounts/files.guard.spec.ts`. Only `node:fs/promises` and `answered`, with
  no `*Sync`.

**Depends on:** none.

**Interfaces:**
- Consumes: `answered` (`accounts/answered.ts`), `onceFree` (`accounts/files.ts`), `CLAUDE_HISTORY_FOLDERS` and
  `MERGING` (`accounts/claudeHistory.ts`), `ADDING` (`lib/addingAccount.ts`) and the Codex `sessionStore.sessions`
  folder names.
- Produces:

```ts
export const REMOVAL_LIMITS: { entries: number }          // 100_000; mutable for tests, as HISTORY_LIMITS is
export interface Removal { unlinked: number; kept: number }
export interface RemovalIo { lstat; readdir; unlink; rmdir } // node:fs/promises shapes; tests swap one
/** The folder's real path when it is one Harness made to delete (Global Constraints), else null. Touches nothing. */
export function ownFolder(account: { engine: AccountEngine; home: string; made: boolean },
  places: { profiles: string; systemDefault: string | null }): Promise<string | null>
/** Unlinks every link under [folder] without following, keeps what stays, deletes the rest bottom-up, [folder] last
 *  when empty. Throws code MOVED, TOO_MANY_ENTRIES or the system's. */
export function removeFolder(engine: AccountEngine, folder: string, systemDefault: string | null,
  io?: RemovalIo): Promise<Removal>
```

**The rules, at each entry, by `lstat` alone:**
1. A merge or replaced name (`/\.harness-(merge|replaced)(-\d+)?(\.offset)?$/`) stays. It is neither walked nor
   followed.
2. A symbolic link (a junction too) is unlinked. On win32, `EPERM` falls back to `rmdir`. Both go through `onceFree`.
3. At the top only, the history rules of Global Constraints apply. `history.jsonl.harness-link` goes.
4. A directory is walked, then `rmdir`ed.
5. Anything else is unlinked.
6. The top folder's `.harness-adding` goes last, so a `takeAway` cut short still finds an account being added.
7. Before each unlink in a folder, and before its `rmdir`, that folder's identity is `lstat`ed again: another identity,
   or no directory, throws `MOVED`.
8. Past `REMOVAL_LIMITS.entries`, it throws `TOO_MANY_ENTRIES`.
9. `kept` counts the top-level entries that stay. `unlinked` counts the links removed.

- [ ] **Write the failing tests.** Each builds a throwaway "System default" and an account folder under a temp
  `claude-profiles`, and counts the files behind every link itself, independently of the walk.
  - `never follows a link: the folder goes, and every file behind each link is still there`:
    - a directory link to `sd/projects` (3 files in 2 folders);
    - a file link to `sd/settings.json`;
    - `history.jsonl` hard-linked to `sd/history.jsonl` (`fs.link`);
    - assertions: the folder is gone; the counts are equal before and after; `sd/history.jsonl`'s bytes are
      unchanged; the answer is `{ unlinked: 2, kept: 0 }`.
  - `a history kept apart stays, counted`: a real `projects` with 2 files, plus `projects.harness-merge` and
    `history.jsonl.harness-replaced`. All stay byte-equal, the rest goes, and the answer is `kept: 3`. The folder stays
    and holds only those.
  - `a history.jsonl that is the account's own stays`: a plain file. Also a hard link whose System default copy was
    replaced (different identity). Both stay.
  - `Codex keeps sessions and archived_sessions`: both stay, with their files, and `kept: 2`.
  - `ownFolder refuses what Harness didn't make, and touches nothing` (spec test 3). It answers `null`, and every file
    is byte-equal, for:
    - `made: false`;
    - a home that is a link to a folder elsewhere ("a link put in its place");
    - a folder two levels down;
    - System default's own folder placed under `claude-profiles`.
    - A made folder right under it answers its real path.
  - `a folder swapped for a link during the walk stops with MOVED` (Review Focus 1). An `io.readdir` wrapper swaps
    `sub/` for a link to `sd/` after reading it. The answer rejects with code `MOVED`, and the files behind the link are
    counted equal.
  - `the entry bound stops the walk, and a second walk goes on` (Review Focus 3): `REMOVAL_LIMITS.entries = 5` and 8
    files. The first walk rejects `TOO_MANY_ENTRIES`. With the bound restored, the folder goes.
  - `a takeAway cut short is still one being added`: `io.unlink` throws once on the second entry. `.harness-adding` is
    still there.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/folderRemoval.spec.ts`.
  Expected: FAIL, with `Failed to resolve import "./folderRemoval.js"`.
- [ ] **Implement** `folderRemoval.ts` to the interfaces and rules above. Use an explicit stack, not recursion, and a
  counter checked against the bound.
- [ ] **Run them and see them pass,** with `files.guard.spec.ts` as well. Expected: PASS.
- [ ] **Commit** (the implementer, in phase 3): `accounts: one walk deletes a made folder and never follows a link (#5896)`.

### Task 2: A folder of the person's loses Harness's links, and nothing else (xhigh)

**Files:**
- Create: `cli/src/accounts/harnessLinks.ts`, `cli/src/accounts/harnessLinks.spec.ts`.
- Test (unchanged, must stay green): `cli/src/accounts/files.guard.spec.ts`.

**Depends on:** none.

**Interfaces:**
- Consumes: `answered` (`accounts/answered.ts`), `onceFree` (`accounts/files.ts`).
- Produces:

```ts
export const HARNESS_LINKS_LIMITS: { entries: number }    // 10_000 top-level entries; mutable for tests
export interface HarnessLinksIo { lstat; readdir; readlink; realpath; unlink; rmdir } // node:fs/promises shapes
/** Unlinks the Harness links at the top of [folder]'s real folder (Global Constraints), following none. Throws code
 *  SYSTEM_DEFAULT when that real folder is [systemDefault]'s, MOVED, TOO_MANY_ENTRIES or the system's. */
export function unlinkHarnessLinks(folder: string, systemDefault: string, io?: HarnessLinksIo):
  Promise<{ unlinked: number }>
```

**The rules:**
1. The folder's real path is taken once (`realpath` of the folder itself, through `answered`). Equal to System
   default's real path: `SYSTEM_DEFAULT`, nothing touched.
2. Top level only: `readdir`, then `lstat` of each entry. Nothing is walked.
3. A Harness link is unlinked (on win32, `EPERM` falls back to `rmdir`; both through `onceFree`). Every other entry
   stays, the merge and replaced names among them.
3a. (The leader, on #5896.) A plain-file `history.jsonl` whose file id is System default's `history.jsonl`'s (`${dev}:${ino}`
   from `lstat` with bigint, as `sharePrompts` compares them; never by name or content) is Harness's hard link (Windows):
   its name is unlinked, and `history.jsonl.harness-link` beside it goes with it. Any other `history.jsonl`, and the
   record when the file stays, stay untouched. System default's file is never touched.
4. Before each unlink, the real folder's identity is `lstat`ed again: another identity, or no directory, throws `MOVED`.
5. Past `HARNESS_LINKS_LIMITS.entries`, it throws `TOO_MANY_ENTRIES` before it unlinks anything.

- [ ] **Write the failing tests.** Each builds a throwaway "System default" (`sd/projects` with 3 files in 2 folders,
  `sd/history.jsonl`, `sd/plugins` with 2 files) and a person's folder `mine/` outside any `claude-profiles`, and counts
  the files behind every link itself.
  - `a person's folder loses its Harness links, and the files behind them are counted equal` (spec test 3):
    - `mine/projects` → `sd/projects`, `mine/history.jsonl` → `sd/history.jsonl` and `mine/plugins` → `sd/plugins`
      (on win32, junctions for the folders);
    - after: the three are gone; the counts behind them are equal; `sd/history.jsonl` is byte-equal; the answer is
      `{ unlinked: 3 }`.
  - `its own link and every file stay byte-equal`: `mine/notes` → a folder `elsewhere/` with 2 files, a link
    `mine/todos` → `sd/projects` (another name), `mine/.claude.json`, `mine/history.jsonl.harness-link` and
    `mine/projects.harness-merge/a.jsonl`. All are there after, byte-equal and with the same link texts; the answer is
    `{ unlinked: 0 }`.
  - `a hard-linked history.jsonl with System default's file id goes, with its record`: `fs.link(sd/history.jsonl,
    mine/history.jsonl)` and `mine/history.jsonl.harness-link`. After: both names are gone; `sd/history.jsonl` is
    byte-equal with the same file id. A plain `mine/history.jsonl` copy with the same bytes but another file id stays,
    and so does its record.
  - `a link to System default named by another path stays` (Review Focus 2): `mine/projects` → `old-sd/projects`, with
    `systemDefault` `sd`. It stays.
  - `a relative link text is made absolute against the folder`: `mine/projects` → `../sd/projects`. It goes.
  - `System default's own folder is refused, and nothing is touched`: `unlinkHarnessLinks(sd, sd)` rejects
    `SYSTEM_DEFAULT`; also through a link to `sd`.
  - `a folder swapped during the walk stops with MOVED` (Review Focus 1): an `io.readdir` wrapper swaps `mine/` for a
    link to `sd/` after reading it. It rejects `MOVED`, and the counts behind every link are equal.
  - `the entry bound stops before any unlink`: `HARNESS_LINKS_LIMITS.entries = 2` and 3 entries. It rejects
    `TOO_MANY_ENTRIES`, and every link is still there.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/harnessLinks.spec.ts`.
  Expected: FAIL, with `Failed to resolve import "./harnessLinks.js"`.
- [ ] **Implement** `harnessLinks.ts` to the interface and rules above.
- [ ] **Run them and see them pass,** with `files.guard.spec.ts` as well. Expected: PASS.
- [ ] **Commit:** `accounts: a person's folder loses Harness's links and nothing else (#5896)`.

### Task 3: Link and unlink, each with an async look (high)

**Files:**
- Modify: `cli/src/lib/claudeProfiles.ts`, `cli/src/lib/codexProfiles.ts`.
- Test: `cli/src/lib/claudeProfiles.test.ts`, `cli/src/lib/codexProfiles.test.ts`.

**Depends on:** none.

**Interfaces:**
- Produces:
  - `linkClaudeProfile(path: string, machineId: string): Promise<{ profile: ClaudeProfile } | ClaudeProfileError>`. Its
    look at the folder (`stat`, `realpath`) goes through `answered`; the text checks are `resolveFolder`'s, shared.
    A folder that doesn't answer is `NOT_FOUND`.
  - `linkCodexProfile(path: string): Promise<CodexProfile | CodexHomeError>`, the same way.
  - `unlinkClaudeProfile(path: string): Promise<{ unlinked: boolean }>` drops the entry equal to `path` through
    `writeLinkedPaths`.
  - `unlinkCodexProfile(path: string): Promise<{ unlinked: boolean }>` does the same through its
    `atomicWriteJson(..., 'trust')`.
  - With no such entry, neither unlink writes anything.

- [ ] **Write the failing tests.**
  - `unlinkClaudeProfile drops the path as given, and writes nothing when it is not listed`:
    - link A and B, then unlink A: `readLinkedPaths()` is `{B}`;
    - unlink C: the file's `ino` and `mtimeMs` are unchanged, and the answer is `{ unlinked: false }`.
  - `unlinkCodexProfile drops the entry equal to path; with none, nothing is written`: the same assertions on
    `codex-profiles.json`.
  - `linkClaudeProfile looks through answered: a folder that doesn't answer is NOT_FOUND, and nothing is written`.
    `vi.doMock('../accounts/answered.js')` rejects `ETIMEDOUT` for that path. The same for `linkCodexProfile`.
  - The existing link tests `await` the answer.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/lib/claudeProfiles.test.ts src/lib/codexProfiles.test.ts`.
  Expected: FAIL, with `unlinkClaudeProfile is not a function`, and the folder that doesn't answer linked.
- [ ] **Implement** both unlinks beside the link functions, with the same writers, and the links' async looks.
- [ ] **Run them and see them pass.** Expected: PASS.
- [ ] **Commit:** `lib: a profile list drops a path as it adds one, and looks without waiting (#5896)`.

### Task 4: The lists answer without a synchronous look (high)

**Files:**
- Modify:
  - `cli/src/lib/claudeHomes.ts` (core): `listClaudeProfiles` leaves. The discovery's name rules (the inherited
    `CLAUDE_CONFIG_DIR`, `~/.claude-*`, Orca's `<id>/home`) are exported once, for `claudeHomeListed` and the list
    both; only their looks differ.
  - `cli/src/lib/claudeProfiles.ts`: `listClaudeProfiles` comes here, async; `profileHome` awaits it.
  - `cli/src/lib/codexProfiles.ts`: `listCodexProfiles`'s look at each candidate (`profileAt`) goes async; the list
    file's read stays.
  - `cli/src/services/models.ts`: its import moves (the handler itself leaves in Task 5).
- Test: `cli/src/lib/claudeProfiles.test.ts`, `cli/src/lib/codexProfiles.test.ts`, `cli/src/services/usage.spec.ts`
  (`profileHome`), `cli/src/lib/connectors/agents.spec.ts` (only if a mock names the moved function).

**Depends on:** none.

**Interfaces:**
- `listClaudeProfiles(observedPaths?: readonly string[], options: { home?: string; environment?: NodeJS.ProcessEnv; machineId: string }): Promise<ClaudeProfile[]>`,
  in `lib/claudeProfiles.ts`. Each look (`stat`, `realpath`, `readdir`, `holdsProfile`'s) through `answered`.
- `listCodexProfiles` keeps its signature; `profileAt` becomes `Promise<CodexProfile | CodexHomeError>`, with its looks
  through `answered`. `resolveCodexHome` (`codexHomes.ts`, the core's) is unchanged.
- A folder that doesn't answer is left out this time.

- [ ] **Write the failing tests** (spec test 11):
  - `listClaudeProfiles leaves out a linked folder that doesn't answer, and lists the rest`. Two linked folders;
    `vi.doMock('../accounts/answered.js')` rejects `ETIMEDOUT` for one. The answer lists the other alone, within 2 s.
  - `listCodexProfiles leaves out a linked folder that doesn't answer, and lists the rest`: the same.
  - The existing list tests `await` the answer.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/lib/claudeProfiles.test.ts src/lib/codexProfiles.test.ts`.
  Expected: FAIL: the folder that doesn't answer is listed.
- [ ] **Implement.**
- [ ] **Run them and see them pass,** with `src/services/usage.spec.ts` and `src/lib/connectors/agents.spec.ts`.
  Expected: PASS, and `npm run test:core` at 100% for `claudeHomes.ts`.
- [ ] **Commit:** `lib: the profile lists look at their folders without waiting (#5896)`.

### Task 5: One writer of the lists, in the accounts service (xhigh)

**Files:**
- Create: `cli/src/accounts/profileLists.ts`, `cli/src/accounts/profileLists.spec.ts`.
- Modify:
  - `cli/src/services/accounts.ts`: make the lists, serve their six requests and pass `lists` to `createFolders`.
  - `cli/src/services/models.ts`: the four handlers and their imports leave `launchTargetRequests`; `api_connections`
    stays.
  - `cli/src/core/api.ts`: the four names leave `MODELS_REQUESTS` and join `ACCOUNTS_REQUESTS`, with both unlinks. Its
    comment changes too.
  - `cli/src/lib/e2ee/applicationFrames.ts`: both unlinks join `MACHINE_REQUESTS`.
  - `cli/src/accounts/folders.ts`: `FoldersDeps.lists` replaces `door.link` in `makeOne`.
  - `cli/src/accounts/coreDoor.ts`: `link` leaves `CoreDoor`.
  - `docs/`: wherever the models service is named as the profiles' owner.
- Test:
  - `cli/src/accounts/profileLists.spec.ts`
  - `cli/src/services/accounts.spec.ts`
  - `cli/src/services/models.spec.ts` (its tests at about lines 859–905 move out)
  - `cli/src/lib/apiConnectionsRpc.spec.ts` (its list of names)
  - `cli/src/lib/e2ee/applicationFrames.spec.ts`
  - `cli/src/accounts/coreDoor.spec.ts`
  - `cli/src/accounts/folders.spec.ts` (fake lists for the fake door's link)
  - `cli/e2e/services.e2e.ts`
  - `cli/e2e/modelsOnDemand.e2e.ts` (it wakes models with `api_connections`)

**Depends on:** Tasks 3 and 4.

**Interfaces:**

```ts
export interface ProfileListFunctions {   // Tasks 3 and 4's, as they are; tests wrap one
  linkClaude; unlinkClaude; listClaude; linkCodex; unlinkCodex; listCodex
}
export interface ProfileLists {
  link(engine: AccountEngine, path: string): Promise<{ path: string } | { error: 'INVALID_PATH' | 'NOT_FOUND' }>
  unlink(engine: AccountEngine, path: string): Promise<void>
  /** The six requests, with the models service's answers and `asker.owner` checks as they were. */
  requests: ServiceRequests
}
export function createProfileLists(deps: { machineId: () => string; lib?: ProfileListFunctions }): ProfileLists
```

- Every link and unlink, its look included, runs in turn on one promise chain.
- The Codex list marks the default by its real path, found with `answered` + `realpath`, not `defaultCodexHome`, which
  `files.guard.spec.ts` forbids.

- [ ] **Write the failing tests.**
  - `profileLists.spec.ts`:
    - `an unlink asked while a link of the same path looks leaves it off the list`. `lib.linkClaude` is wrapped to wait
      on a deferred; `unlink` is asked, then the link is released, and `readLinkedPaths()` lacks the path.
    - `claude_profile_unlink drops the path, is idempotent, and refuses a guest`, and `the same for Codex`
      (spec test 6). The answers are `{ ok: true }` twice, the list lacks the path, and `owner: false` gets
      `{ error: 'OWNER_REQUIRED' }`.
    - `only profileLists.ts writes the list files` (the writers test). It scans `cli/src` code, not specs, for calls of
      `linkClaudeProfile`, `unlinkClaudeProfile`, `linkCodexProfile` and `unlinkCodexProfile`, and expects
      `['accounts/profileLists.ts']`. `homeMove/rewriteInside.ts` is named as the data-folder move's rewrite, which runs
      with the daemon stopped.
  - `accounts.spec.ts`: `answers the four profile requests as the models service did` (spec test 8). Same payloads,
    same answers (`{ profiles }`, `{ profile }`, `CLAUDE_PROFILES_FAILED`, `CODEX_PROFILES_FAILED`), with a throwaway
    data folder.
  - `models.spec.ts`: `answers none of the profile requests`.
  - `applicationFrames.spec.ts`: both unlinks and their results are sealed.
  - `services.e2e.ts`: the two Codex names leave the models list. `with models failing, an old Desktop's
    claude_profile_link still links` a throwaway folder.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/profileLists.spec.ts src/services/accounts.spec.ts src/services/models.spec.ts src/lib/e2ee/applicationFrames.spec.ts`.
  Expected: FAIL, with an unresolved import, then `answers X without declaring it`.
- [ ] **Implement:**
  - Move the handlers.
  - Wire `createProfileLists({ machineId: () => core.daemon.machineId() })` in `startAccounts`.
  - Swap `door.link` for `lists.link` in `makeOne`, and drop `link` from `CoreDoor`.
  - Fix what the `docs/` grep finds.
- [ ] **Run them and see them pass:** the files above, plus `src/lib/apiConnectionsRpc.spec.ts`,
  `src/accounts/coreDoor.spec.ts`, `src/accounts/folders.spec.ts` and `src/accounts/files.guard.spec.ts`.
  Expected: PASS.
- [ ] **Commit:** `accounts: the profile lists' one writer, out of the models service (#5896)`.

### Task 6: The store forgets a removed folder and never revives one (xhigh)

**Files:**
- Modify: `cli/src/accounts/store.ts`.
- Test: `cli/src/accounts/store.spec.ts`.

**Depends on:** none.

**Interfaces:**
- `forget(id)` drops the folder record in any state, where today it drops only `adding` records. The account row (name,
  number, by login) stays.
- `add(engine, home)` at a path whose record is `removed` starts a fresh record: `adding`, with no key, account or own
  row. It no longer deletes `removed` and reuses the record.
- New: `removedFolders(): readonly { id: string; engine: AccountEngine; home: string; made: boolean; linked: boolean }[]`.
  `linked` is the record's own flag: whether its path was on the list at the last `look`.

- [ ] **Write the failing tests.**
  - `forget drops a removed record, and its account row stays`.
  - `add at a removed record's path is a new account: adding, no key, no login` (spec test 5, at the store). It holds
    after a restart of the store too.
  - `removedFolders lists the records marked removed, and only those, with made and linked`. A removed person's folder
    still on the list is `linked: true`; after its path leaves the list and a `look`, `linked: false`.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/store.spec.ts`. Expected:
  FAIL. The record is still there, `account` is the old login, and `removedFolders is not a function`.
- [ ] **Implement.**
- [ ] **Run them and see them pass.** Expected: PASS.
- [ ] **Commit:** `accounts: a removed folder's record is forgotten, never revived (#5896)`.

### Task 7: Remove deletes a made folder, and takes a person's off the lists (xhigh)

**Files:**
- Modify:
  - `cli/src/accounts/folders.ts`: `removeOne`, `takeAway`, `whyKept` (it uses `ownFolder`), and
    `FoldersDeps.removeFolder?` and `FoldersDeps.unlinkHarnessLinks?` (default to Tasks 1 and 2's; tests swap them).
  - `cli/src/services/accounts.ts`, only if its answer type names Remove's errors.
  - `docs/cli.md`: "It deletes no folder." becomes what goes and what stays, for a made folder and a person's.
- Test:
  - `cli/src/accounts/folders.spec.ts`
  - `cli/e2e/accountSignIn.e2e.ts` (about lines 246–258)
  - `cli/e2e/accountsWindows.e2e.ts` (about lines 95–98; windows-e2e)

**Depends on:** Tasks 1, 2, 5 and 6.

**Interfaces:**
- `Folders.remove(...)` answers `{ ok: true } | { error: 'IN_USE'; agents } | { error: 'NOT_FOUND' | 'SIGN_OUT_FAILED' | 'FOLDER_NOT_REMOVED' }`.
  The Desktop and the phone say the last as "Couldn't delete Work's folder. Close any program using it, then try again."
- Produces, for Task 8: `leaveLists(account: Added): Promise<void>`, inside `createFolders`: a person's folder's steps
  (below). It throws on a failure, and each caller logs its own line.

**A made folder** (spec Design steps 1–5):
1. The checks, as today.
2. `ownFolder`, before any sign-out, so that a link put in its place is never signed out.
3. The sign-out, for an own folder only.
4. Then, `inTurn` with makes:
   1. `removeFolder`;
   2. `lists.unlink(engine, account.home)`;
   3. `store.forget(id)` when the folder is gone, else `store.remove(id)`;
   4. `forgetSetup`;
   5. the log line.
- A made account whose folder is another folder: no sign-out and no walk. It goes off the list and is marked removed.
- `takeAway` becomes `removeFolder`, so there is one way to delete a folder.

**A person's folder** (`made: false`), `leaveLists`:
1. The checks, as today. No sign-out.
2. `shellAnswers()`, then `defaultFolder(engine, await env())` for System default; a shell not read throws
   `SHELL_NOT_READ`.
3. `unlinkHarnessLinks(account.home, systemDefault)`. A folder that is gone skips this.
4. `lists.unlink(engine, account.home)`.
5. `store.remove(id)` (marked `removed`), then `forgetSetup`.
6. `[accounts] <engine> folder of the person's · off the list`.

A throw at any step logs `folder not removed · <errorKind>` and answers `FOLDER_NOT_REMOVED`, with the list and the
record as they were.

- [ ] **Write the failing tests** (`folders.spec.ts`, real temp folders, fake sign-out; each counts the files behind
  every link itself):
  - `Remove signs out, deletes a made folder, takes it off the list and forgets it`:
    - the sign-out comes before the walk;
    - the folder is gone and the files behind its links are counted equal;
    - the list lacks the path, and the store lacks the record;
    - the log is `[accounts] claude folder removed · unlinked 2 · kept 0`.
  - `a kept history leaves the folder holding only it`. The record is marked removed, the path is off the list, and the
    log says `kept 1`.
  - `a failure stops there, and a second Remove finishes it` (spec test 4). The swapped `removeFolder` throws `EBUSY`
    once:
    - the answer is `FOLDER_NOT_REMOVED`;
    - the folder, the list entry and the record are as they were;
    - the log is `folder not removed · EBUSY`;
    - the second Remove answers `ok`.
  - `the next account made at claude-profiles/1 is a new one` (spec test 5). Its `adding` is true, with no key and no
    login.
  - `a made account whose folder is a link elsewhere is neither signed out nor touched` (spec test 3): the files behind
    the link are counted equal, the sign-out isn't called, the path is off the list and the record is marked removed.
  - `Remove of a person's folder takes Harness's links and its path, and nothing else` (spec test 3), for each engine.
    The folder (`theirs(...)`) holds links to the throwaway System default's `projects` and `history.jsonl`, its own link
    to `elsewhere/`, and files:
    - the Harness links are gone, and the files behind them are counted equal;
    - its own link and every file are byte-equal;
    - the sign-out isn't called; the path is off the list; the record is marked removed;
    - the log is `[accounts] claude folder of the person's · off the list`.
  - `a make while a Remove deletes folder 1 waits its turn` (Review Focus 4). The walk is held; the make is not done
    until it is released; then it gets a fresh record.
  - `Remove asked twice at once walks once`. One `removeFolder` call, and both answers are `ok`.
  - `the entry bound answers FOLDER_NOT_REMOVED, and the account stays listed` (Review Focus 3).
  - `takeUnused`'s tests stay as they are and pass through the walk.
  - e2e:
    - `accountSignIn.e2e.ts`: after Remove, the folder is gone, along with `a-file-of-theirs`, and the path is off
      `claude-profiles.json`.
    - `accountsWindows.e2e.ts`, before Add:
      - put 3 files under System default's `.claude/projects/<x>/`;
      - after Remove: the folder is gone; the files behind the junctions and the hard-linked `history.jsonl` are
        counted equal; System default's `history.jsonl` is byte-equal and its fake sign-in is unchanged.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/folders.spec.ts`.
  Expected: FAIL, because the folder is still there, no walk was called, and the person's links and path are still
  there.
- [ ] **Implement.**
- [ ] **Run them and see them pass.** Expected: PASS. Then run the e2e files in PR CI (Verification).
- [ ] **Commit:** `accounts: Remove deletes a made folder and takes a person's off the lists (#5896)`.

### Task 8: At the start, old removals and the person's folders are finished (xhigh)

**Files:**
- Modify:
  - `cli/src/accounts/folders.ts`: `finishRemovals`, and `setUpAll`, whose `folder of the person's · off the list` step
    moves into it; `setUpAll`'s setup loop skips `made: false`.
  - `cli/src/services/accounts.ts`: calls `finishRemovals(eachOnce(await rows()))` after `await connected`.
- Test:
  - `cli/src/accounts/folders.spec.ts` (the test at about lines 326–340 flips)
  - `cli/src/services/accounts.spec.ts`
  - `cli/e2e/accountsWindows.e2e.ts` (windows-e2e)

**Depends on:** Task 7.

**Interfaces:** `Folders.finishRemovals(rows: readonly AgentView[]): Promise<void>`. Never rejects. Any folder an
agent of [rows] uses is left for the next start, and logged with `IN_USE`. For each engine:
1. Each listed account with `made: false`: `leaveLists`. A failure logs
   `[accounts] <engine> folder of the person's · still on the list · <errorKind>`.
2. Each of `store.removedFolders()`:
   - made, its own folder still there (`ownFolder`): Task 7's steps from `removeFolder` on, with no sign-out;
   - made, its folder gone: `lists.unlink`, `store.forget`;
   - made, another folder now: `lists.unlink`; nothing walked; the record stays removed;
   - `made: false` and `linked`: `unlinkHarnessLinks`, then `lists.unlink`; the record stays removed;
   - `made: false` and not `linked`: nothing.
3. One `old removals finished` line per engine, and only when it finished at least one of step 2.

- [ ] **Write the failing tests:**
  - `an old removal is finished at start, and a second start does nothing` (spec test 9). A removed made record whose
    folder links to a throwaway System default:
    - the folder is gone and the counts are equal;
    - the list lacks the path, and the record is dropped;
    - the log is `[accounts] claude old removals finished · 1 · kept 0`;
    - the second call writes nothing and logs nothing.
  - `a folder of the person's still on the list loses Harness's links and leaves the list, once` (flips today's
    `leaves the list at a start, once, with nothing in it touched`), for each engine:
    - its Harness links are gone, and the files behind them are counted equal; its own link and every file are
      byte-equal; it is still signed in;
    - `linkedFolders(engine).has(home)` is false, and for Claude `claudeHomeListed(home, { home })` is false;
    - the log is `folder of the person's · off the list` once over two calls.
  - `a removed person's folder still listed loses Harness's links and leaves the list`; one no longer listed is not
    looked at (`io.readdir` isn't called).
  - `a folder an agent uses is left for the next start` (Review Focus 5), for a made removal and a person's folder: its
    links are there, and it is still listed; with no agent, the next call finishes it.
  - `a removed record whose folder is gone leaves the list and the store`.
  - `setUpAll brings no setup to a folder of the person's`.
  - `accounts.spec.ts`: `old removals run once the core answers, with its rows`.
  - `accountsWindows.e2e.ts`: before the daemon starts, a person's folder outside the data folder with a junction to
    System default's `projects` (3 files), a junction of its own to `elsewhere/` (2 files) and a file, on
    `claude-profiles.json`. Once the log says `folder of the person's · off the list`: the Harness junction is gone and
    the 3 files are there; its own junction, the 2 files and the file are byte-equal; the path is off the list.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/accounts/folders.spec.ts src/services/accounts.spec.ts`.
  Expected: FAIL, with `finishRemovals is not a function`.
- [ ] **Implement.**
- [ ] **Run them and see them pass.** Expected: PASS.
- [ ] **Commit:** `accounts: removals and person's folders an earlier release left are finished at start (#5896)`.

### Task 9: `listedHomeOr`, the one fallback (medium)

**Files:**
- Modify: `cli/src/lib/claudeHomes.ts` (core).
- Test: `cli/src/lib/claudeProfiles.test.ts`, which is in the core's spec list.

**Depends on:** none. Whichever of #5895 and #5896 lands first adds this.

**Interfaces:**
`listedHomeOr(engine: 'claude' | 'codex', home: string, options?: { home?: string; environment?: NodeJS.ProcessEnv }): string | null`
- Claude: `claudeHomeListed(home, options) ? home : null`.
- Codex: `listedCodexHome(home)`.

- [ ] **Write the failing test:** `listedHomeOr answers the home while it is listed and null when it is not`:
  - Claude linked → the path as given; not linked → `null`;
  - Codex linked → its real path; Codex's default → its real path; not linked → `null`.
- [ ] **Run it and see it fail.** Run `node node_modules/vitest/vitest.mjs run src/lib/claudeProfiles.test.ts`. Expected:
  FAIL, with `listedHomeOr is not a function`.
- [ ] **Implement.**
- [ ] **Run it and see it pass.** Expected: PASS.
- [ ] **Commit:** `lib: listedHomeOr, the one rule for a home no longer listed (#5895, #5896)`.

### Task 10: The core lists by list only (xhigh)

**Files:**
- Modify: `cli/src/lib/claudeHomes.ts` (core).
  - The prefix rule leaves `claudeHomeListed`.
  - The name rules no longer name `entries(harnessPath('claude-profiles', home))`.
  - New: `unlistedHarnessFolder`.
- Test: `cli/src/lib/claudeProfiles.test.ts` (the tests at about lines 225–239 and 299–316 flip) and
  `cli/src/accounts/folders.spec.ts`.

**Depends on:** Tasks 4 and 5. Task 4 moves the list whose test flips here; the guard below makes a folder through
Task 5's in-process lists.

**Interfaces:**
- `unlistedHarnessFolder(claudeHome: string, options?: { home?: string; environment?: NodeJS.ProcessEnv }): boolean`.
  True when all hold:
  - `resolve(claudeHome) === claudeHome` and it starts with Harness's `claude-profiles` and a separator (the prefix
    rule's text test);
  - `!claudeHomeListed(claudeHome, options)`;
  - `lstatSync(claudeHome, { throwIfNoEntry: false })` finds something.
- `folderLabel` keeps `Claude N` for a linked one.

- [ ] **Write the failing tests:**
  - `claudeHomeListed refuses a folder under Harness's claude-profiles that is not on the list` (spec test 7). It turns
    `true` to `false` for `join(own, 'new-one')`.
  - `listClaudeProfiles lists a claude-profiles folder only when it is linked`. An unlinked
    `claude-profiles/2/.claude.json` is not listed; a linked one is, with the label `Claude 2`.
  - `unlistedHarnessFolder is true only for an unlisted Harness folder that is there`: there and unlisted → true;
    gone → false; linked → false; a folder elsewhere → false; `claude-profiles/../x` → false.
  - `folders.spec.ts`: `a made folder is on the list before make answers`, the make → link → launch path (spec test 7).
    After `make` resolves, `claudeHomeListed(account.home, { home })` and `listedHomeOr` are true. This one is a guard:
    it passes before too, through the prefix rule, and proves the order once the rule has gone.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/lib/claudeProfiles.test.ts`.
  Expected: FAIL on the two flipped tests and with `unlistedHarnessFolder is not a function`.
- [ ] **Implement.** A resume of a record whose home left the list is #5895's (`restartHome.ts`, untouched here).
  Folders an old Desktop made and never linked leave every picker; they are not adopted. Note in the pull request what
  happens to an agent on one before #5895 lands.
- [ ] **Run them and see them pass.** Expected: PASS, with `npm run test:core` at 100% for `claudeHomes.ts`.
- [ ] **Commit:** `core: a Claude home is listed by the list alone (#5896)`.

### Task 11: A create into an unlisted home starts on System default (xhigh)

**Files:**
- Modify:
  - `cli/src/core/agents/launches.ts` (core). `LaunchRequestDeps.listedHomeOr?` and `unlistedHarnessFolder?` replace
    `claudeHomeListed?` and `listedCodexHome?`; the create falls back or refuses, and the relaunch still refuses.
  - `cli/src/core/main.ts`: its wiring, at about lines 61–62 and 3244–3245.
- Test: `cli/src/core/agents/launches.spec.ts` (about lines 285–343) and `cli/e2e/restartHome.e2e.ts` (about lines
  330–341).

**Depends on:** Tasks 9 and 10.

**Interfaces:**
- `listedHomeOr?: (engine: 'claude' | 'codex', home: string) => string | null`. Absent, any home is taken, as today.
- `unlistedHarnessFolder?: (claudeHome: string) => boolean`. Absent, none is.

**The create** follows Global Constraints' Create rules. The owner's app's Codex look is `stat` from `node:fs/promises`,
after `folderNotAnswering` says the drive answers; a drive that doesn't answer skips the look and launches as today.

- [ ] **Write the failing tests** (spec test 10):
  - `an unlisted folder under Harness's claude-profiles that is there is refused INVALID_CLAUDE_HOME`. `create` isn't
    called. With the deps wired as `core/main.ts` wires them, on a throwaway `claude-profiles/3`; this fails first
    through the prefix rule.
  - `one under claude-profiles that is gone starts on System default, with the log line`. `create` is called without
    `claudeHome`, and `console.log` gets `[launch] claude home not listed · System default`.
  - `any other unlisted claudeHome starts on System default, with the log line`.
  - `a malformed claudeHome is dropped to System default`.
  - `an unlisted codexHome from anyone but the owner's app starts on System default`, with its line.
  - `the owner's app's codexHome that isn't there starts on System default; one that is there is used`.
  - These stay green:
    - `a restart that asks for an unlisted home is still refused INVALID_HOME`;
    - the engine and grid refusals;
    - a malformed Codex home from anyone but the owner's app is refused;
    - the not-answering drive: refused for anyone but the owner's app, launched for it.
  - `restartHome.e2e.ts`:
    - `a create into a folder that is not listed starts on System default, and nothing is written there`;
    - `a create into an unlisted claude-profiles folder that is there is refused, and one that is gone starts on
      System default`;
    - the restart is still `INVALID_HOME`.
- [ ] **Run them and see them fail.** Run `node node_modules/vitest/vitest.mjs run src/core/agents/launches.spec.ts`.
  Expected: FAIL, with `INVALID_CLAUDE_HOME` received for the fallbacks, and the create called for the Harness folder.
- [ ] **Implement.**
- [ ] **Run them and see them pass.** Expected: PASS, with `npm run test:core` at 100%.
- [ ] **Commit:** `core: a create names an unlisted home and starts on System default (#5896)`.

### Task 12: Remove's confirm says what goes and what stays, R7 (high)

**Files:**
- Modify:
  - `desktop/lib/accounts/account_lines.dart`: `kRemoveLine` is the copy in Global Constraints.
  - `desktop/lib/settings/sections/accounts/account_menu.dart`: `_Confirm` becomes `AccountConfirm`, so that the
    gallery can draw it.
  - `desktop/design/desktop-design-system.md`: the accounts entry at about line 1289 says what Remove's confirm says,
    and the gallery's section list gains `account-remove`.
- Test:
  - `desktop/test/accounts_actions_test.dart`: the click-through at about lines 1085–1144.
  - `desktop/test/elements_gallery_test.dart`: a new section, `account-remove`.
  - `desktop/test/goldens/elements/account-remove-{light,dark}.png`.

**Depends on:** none.

- [ ] **Write the failing tests:**
  - In `Remove… asks, removes, and says what stood in the way`, `said` becomes `Its folder and sign-in are deleted.
    Its conversations stay.`
  - The refusals gain `({'error': 'FOLDER_NOT_REMOVED'}, "Couldn't delete Work's folder. Close any program using it, then try again.")`,
    and the row stays.
  - The gallery gains the section `account-remove` ("Remove an account: the confirm, in red").
- [ ] **Run them and see them fail.** Run `cd desktop && flutter test --no-pub test/accounts_actions_test.dart`.
  Expected: FAIL, because the text isn't found.
- [ ] **Implement.** Write the images with `flutter test --no-pub --update-goldens test/elements_gallery_test.dart`.
- [ ] **Run them and see them pass:** both files, without `--update-goldens`. Expected: PASS.
- [ ] **Commit:** `desktop: Remove says its folder and sign-in go and its conversations stay (#5896)`.

## Dependency graph

- T3 → T5, T4 → T5
- T5 → T7, T1 → T7, T2 → T7, T6 → T7
- T7 → T8
- T4 → T10, T5 → T10
- T9 → T11, T10 → T11
- T12 alone
- Longest chains (4 tasks): T3 (or T4) → T5 → T7 → T8, and T3 (or T4) → T5 → T10 → T11.

## Verification

**End to end.** All against isolated daemons the e2e harness makes, with throwaway homes, fake engines and test
accounts only. Never production.
- **PR CI `linux-e2e`** runs the pull request's own e2e files:
  - `accountSignIn.e2e.ts`: Remove deletes the folder and takes it off the list.
  - `restartHome.e2e.ts`: a create into an unlisted folder runs on System default and writes nothing there; an unlisted
    `claude-profiles` folder that is there is refused, one that is gone runs on System default.
  - `services.e2e.ts`: the profile requests are the accounts service's.
  - `modelsOnDemand.e2e.ts`.
- **PR CI `windows-e2e`** (x64), selected by the change to `accountsWindows.e2e.ts`. These are the Windows junction
  tests:
  - Remove unlinks a made folder's junctions and hard-linked `history.jsonl` without following them, deletes the folder,
    and System default's files are counted equal.
  - At a start, a person's folder loses its Harness junction alone: the files behind every junction are counted equal,
    and its own junction and files are byte-equal.
- **The full CLI e2e suite on the branch, once:** Actions → **CLI end to end** → Run workflow. It covers the account
  flows beyond the changed files (`accounts`, `accountsEdge`, `accountSwitch*`, `accountScreen`).
- **The Desktop dialog, on a Mac. This needs the user: a test Claude account, never their own.**
  - Run the Desktop against an isolated local daemon ([docs/development.md](../development.md#isolated-end-to-end-testing):
    its own `ADAPTER_DATA_DIR`, `HARNESS_AUTH_DIR`, `ADAPTER_COMPUTER_ID_FILE` and port).
  - Add the account, then Settings → Accounts → ⋯ → `Remove…`. A person sees "Its folder and sign-in are deleted. Its
    conversations stay."; after `Remove`, the row is gone.
  - That data folder's `claude-profiles/<n>` is gone, and System default's `projects` are as they were.
  - The screenshot goes in the pull request.

**What PR CI does not run** (docs/validation-and-release.md):
- **CLI coverage gates:** `npm run test:core`, because core files and `src/services/` change. On the Mac Studio, run it
  through `/private/tmp/leader-core-run.sh` with `HARNESS_TEST_WORKERS=4`.
- **The full CLI e2e suite:** the one run above.
- **A guest's harness against an owner's** (`npm run test:guest-real`): the create's home rule changes for every asker
  but the owner's app, guests included. **This needs the user:** a Mac with guest access on and a guest user.
- **Desktop tests on macOS:** none. No macOS-specific Desktop code changes.
- **The rest** (serial, Codex hook trust, Device app, VS Code, TUI, OS): none. Their areas aren't touched.

**Local gates:**
- `python3 scripts/local-checks.py --list` over the branch's paths prints one gate: `cli-core`, which runs
  `npm run test:core` in `cli`, on macOS.
- Before marking Ready, run `python3 scripts/local-checks.py --run` from a clean tree, and put its fence in the pull
  request body.

**Reviews:**
- Builder12's core review: `lib/claudeHomes.ts`, `core/agents/launches.ts`, `core/api.ts`, `core/main.ts`.
- The security review at the pull request: the two walks, the writer move, the async looks and the fallback.

## Open questions

None. (1, the hard-linked `history.jsonl`, was answered by the leader: rule 3a of Task 2.)
