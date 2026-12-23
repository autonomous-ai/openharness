# A removed account's folder leaves the lists and can't be launched (#5896)

## Why

Remove today only marks the account `removed` (`cli/src/accounts/store.ts`, `remove`). The folder stays on disk, signed
out, still in `claude-profiles.json` (or `codex-profiles.json`), with its links into System default's folder. The core
still takes it as a home: `claudeHomeListed` (`cli/src/lib/claudeHomes.ts`) accepts any path under Harness's
`claude-profiles`, and `named()` lists those folders again once they hold `.claude.json`. So an agent can still be
created or resumed there, signed out. This is part of finishing the accounts model (Ken, 2026-12-22: complete and
coherent).

## Goals

- Remove of a folder Harness made signs out, unlinks every link in it without following any, deletes the folder, and
  takes it off its engine's list. Then neither the lists nor the core take it as a home.
- A folder Harness didn't make also leaves the lists, and is never deleted nor signed out. Only Harness's links in it go
  (see A folder Harness didn't make); its path leaves its engine's list and its record is marked `removed`. The same
  holds where such an account is taken off today without the person asking: at a start, and for one an earlier release
  took off. #5895 (Builder10) moves its agents to System default first, so nothing here relies on the list keeping the
  path for a resume.
- A create that names a Claude home no longer listed starts on System default, with a log line that names no folder
  (Ken's rule; the same rule as #5895's). The one exception is an old Desktop's "Add Claude account" (see The core).
- Remove's confirm says what goes and what stays (R7).

## Non-goals

- **The resume, restart and restore side** (an agent whose record names the removed home): that is #5895 (Builder10).
  This item shares #5895's one rule for falling back to System default and adds no second one.
- **Which agents block Remove, and switching running agents first:** #5895.
- **Sharing Codex's history** (R6): until then, a Codex folder's `sessions` and `archived_sessions` stay, and its
  `harness-kept` also after.
- **The phone** (R8).
- **Folders an old Desktop made under `claude-profiles` and never linked** (before #5722). They are not adopted: they
  leave every picker, and an agent on one falls back by #5895's rule.

## Anti-goals

- A delete that follows a link or junction into System default's folder, or anywhere else.
- Deleting a folder Harness didn't make, signing it out, or touching any file in it or any link of the person's own.
- Reading System default's folders to remove an account: the tests count what is behind each link, Remove doesn't.
- Losing a conversation: a history folder that isn't shared (`keptApart`) is never deleted.
- A second fallback rule beside #5895's.

## Decisions (the leader, standing in for the user, on #5896)

- **A:** a Harness-made folder is deleted after every link in it is unlinked, signed out first. A history that isn't
  shared stays, counted in the log.
- **One writer per list, in the accounts service.** Writing `claude-profiles.json` and `codex-profiles.json`, with link
  and unlink, moves out of the models service, which is no longer maintained, into the accounts service, which owns
  accounts. The models service keeps nothing of it. The old request names keep working for Desktops already out there.
  Unlink is idempotent: unlinking a path that isn't on the list is ok. The lists name the person's folders, and a
  link or an unlink changes their accounts: all six requests are the person's alone, gated as `accounts_list` and
  `accounts_remove` are (`owner && (local || accountOwner)`). Another account this computer is shared with is an owner
  here too, and gets `OWNER_REQUIRED`; the Desktop and the phone ask as the person and pass. An unlink refuses a path an
  account record holds (`ACCOUNT_FOLDER`), which leaves its list only by Remove or the start's walk.
- **A folder number is never given again.** An account's id is made from its folder's path, and on macOS Claude Code
  keeps its login by that path too. A new account at a removed one's path would get its id: a late remove, update or
  switch naming that id would reach the new account, which could also start signed in as the removed login.
- **No synchronous look in the accounts service.** Both list functions, and link's look at its folder, become async,
  each look bounded. The core's `claudeHomeListed` stays synchronous.
- **One fallback rule, shared with #5895:** `listedHomeOr(engine, home)` in `cli/src/lib/claudeHomes.ts`, beside
  `claudeHomeListed`. It answers the home while it is listed, and `null` (System default) when it isn't. Whichever of
  #5895 and #5896 lands first adds it, and the other rebases on it.
- **Removals already done** on existing installs are finished once, at the accounts service's start, by the same walk.
  A made folder is walked and deleted; a folder of the person's still listed has its Harness links unlinked and leaves
  the list. Idempotent; counted in the log, with no path.
- **A folder Harness didn't make leaves the lists too.** Only its Harness links go: a link at the folder's top whose
  target is System default's entry of the same name (the history folders, `history.jsonl`, and the setup's shared-folder
  links). Any other link, and every file, stays untouched. Its path leaves the list, its record is marked `removed`;
  nothing is deleted and it is not signed out. A made account whose folder became a link elsewhere is neither signed out
  nor walked: it leaves the list and is marked `removed`.
- **The core lists by list only.** The path-prefix rule in `claudeHomeListed` goes, and `named()` no longer discovers
  Harness's own `claude-profiles` folders. A made folder is on the list before anything launches in it; a test proves
  it.
- **The order:**
  1. sign out;
  2. unlink every link, following none and reading nothing of System default (the tests count the files behind each
     link before and after, on every platform);
  3. delete;
  4. mark the record `removed`, then take it off the list (a Remove cut short there is one a start finishes);
  5. drop the record once the folder is gone, or keep it `removed` while something stays (see The record).

  A failure stops there. The account stays listed, the log says why with no path, and Remove may be asked again.
  The Desktop and the phone say "Couldn't delete Work's folder. Close any program using it, then try again."
- **A create into an unlisted Claude home** starts on System default and is not refused, but for an unlisted path
  under Harness's `claude-profiles`, there or not: that is refused as today (`INVALID_CLAUDE_HOME`), as only an old
  Desktop's "Add Claude account" names one, before Claude Code makes the folder at its `/login`.
- **R7 is in this item:** the confirm's words, the design doc, the gallery and a click-through test.
- **Only this computer's folder goes.**

## Design

### Remove, in the accounts service (`cli/src/accounts/folders.ts`)

`removeOne` keeps its checks (#5895 changes which agents count) and its sign-out. After the sign-out, for an account
whose folder is there:

0. **Move it aside.** Once `ownFolder` has proved it is the folder Harness made, it is renamed, in its own
   `<engine>-profiles` folder, to a private name that carries its own, `.removing-<name>-<random>` (`.removing-3-ab12…`),
   and steps 1–3 work there. Every other writer
   knows the account by its path and finds nothing at it: a setup step at the same time (`setup.ts` `replaceFolder`, the
   switcher's `prepareSetup`) can no longer put a link to System default's folder on the walk's way between its look
   and its delete. The files to keep for agents left on the account are looked for before the move and named under the
   new name.
   - What stays (step 2) is moved back to the account's path once the walk is over, where those agents have it, so the
     record stays as below. A walk that stops part way moves it back too, so a second Remove finds it.
   - A rename the system refuses (`EPERM` on Windows, `EXDEV`) stops before anything goes: `FOLDER_NOT_REMOVED`.
   - A service that goes during the walk leaves the `.removing-*` folder, and the files to keep, which were in memory,
     with it. The next start looks at it first, in turn with the walks and the makes, at the path it had,
     `<engine>-profiles/<name>`:
     - while an account record or any agent's row (its Claude Code or Codex home, its launch's, its conversation) names
       that path, and nothing is there, it goes back to it. Then the start finishes it as Remove does: its stopped agents
       are moved first, and the files of those that stay are kept. A walk that stopped during a Remove leaves the
       account as it was, listed, for a second Remove.
     - with something at that path, it is left as it is: `[accounts] <engine> old removals left · path taken N`.
     - with nothing naming it, it is walked where it is, by `ownFolder`'s checks, so one that is a link is not followed.
     - with no answer from the core, none is walked.
     - a `.removing-` name no walk gives is not Harness's, and is not touched.
   - `prepareSetup` does nothing for an account a Remove is taking off (`isLeaving`).
1. **Unlink.** Walk the folder with `lstat` at every entry, never `stat` and never following.
   - A link (a symbolic link, or a junction on Windows, which `lstat` reports as a link) is removed: `unlink`, falling
     back to `rmdir` on Windows where a directory link refuses `unlink`.
   - The walk goes into real folders only.
   - It reads nothing behind a link. The tests count the files behind each link before and after (see Tests).
   - On Windows, `history.jsonl` is a hard link to System default's. It is a file, not a link: deleting it takes this
     name away and leaves the other.
2. **Keep what isn't shared.**
   - For Claude, a history folder (`CLAUDE_HISTORY_FOLDERS`) that is still a real folder (the folder's history was
     `keptApart`, or never linked) stays.
   - Every `<name>.harness-merge` and `.harness-replaced` entry stays, also beside a link: it holds a clash or
     entries still to move, which are conversations (`claudeHistory.ts`).
   - `history.jsonl` stays unless it is a link, or a file with another name (`nlink` over 1): then nothing is lost with
     this one, wherever System default is by now. Of accounts that share a file, the last one keeps it. With one name, or
     on a disk that gives no count, it stays. Harness itself leaves no second name of it in what the walk deletes: one
     moved aside beside it (`.harness-merge`, `.harness-replaced`) stays.
   - For Codex, `sessions` and `archived_sessions` stay, and `harness-kept`: the conversations #5930's history step keeps
     apart, as System default has others of their names. They are nowhere else.
   - What stays is counted in the log line.
3. **Delete.** Bottom-up, by the same walk, of what is left.
   - Only for an account whose `made` is true, and whose real folder is right under Harness's `<engine>-profiles` and
     is not System default's. That is the check `takeUnused`'s `whyKept` makes; the two share it.
   - The folder itself goes once it is empty. With something kept, it stays, holding only that.
   - On Windows a file just closed may be held a moment: bounded retries, as `takeAway` has.
4. **The list.** Every text the folder is listed by leaves its list: its own path, the same with a separator at its end,
   and a link to it. The store keeps them from each look (`listedAs`), and they are read before anything of the folder
   goes, as a link to a folder that is gone leads nowhere. Of a folder that was already gone, the texts that name its
   path. One text left would list the folder still.
5. **The record.** Once the folder is gone, its record is dropped, not marked `removed`. The shared account row (name,
   number, by login) is a separate record and stays as today. While the folder stays (something kept), the record is
   marked `removed` as today, and the path stays taken. Then `forgetSetup`.
   - **The number is never given again.** The accounts store keeps, for each engine, the highest number a folder
     Harness made has had (`lastNumbers` in `accounts.json`), raised in the same write that keeps a folder's record,
     and kept once that record is dropped. A file an older release wrote has none: the highest number of its records is
     read as it, at its first read. `newFolder` starts above it, skipping a folder that is there and a path a record
     holds. So the next account made has a new path and a new id, and a late request naming the removed one's id finds
     no account (`NOT_FOUND`).
   - From the moment a Remove finds its account until it is over, no folder is made at its path either.

A made account whose folder is another folder now (a link put in its place, or System default's): no sign-out and no
walk. It leaves the list and is marked `removed`.

`takeAway` (an account added but never signed in to) uses the same unlink-then-delete walk, so there is one way to delete
an account folder.

A launch's connections sync (`lib/connectors/agents.ts` `syncProfileHome`) no longer makes a profile home that is not
there, as it did for an old Desktop's "Add Claude account", which a create now refuses. A Remove may have just deleted
the folder, and made again it would be the folder of no account. It looks at the folder last, right before its write,
writes nothing, and says so with the engine alone.

**Log lines.** No path and no name:
- `[accounts] <engine> folder removed · unlinked N · kept M`;
- or `[accounts] <engine> folder not removed · <errorKind>`.

### A folder Harness didn't make (`made` false)

Remove, and the two steps at a start that take one off (see Old removals and the person's folders, at the start), do
the same:

1. **No sign-out**, as today.
2. **Unlink its Harness links.** Only at the folder's top, by `lstat`: a symbolic link (a junction on Windows) whose
   target, read with `readlink` and made absolute, is System default's entry of the same name, as the history and the
   setup wrote it. That covers the history folders, `history.jsonl` and the setup's shared-folder links. Any other link,
   and every file, stays untouched. Nothing is followed and nothing of System default is read but one `lstat`, below.
   - On Windows, Harness's `history.jsonl` is a hard link (a file). One whose file id is System default's
     `history.jsonl`'s (device and inode by `lstat`, never its name or bytes) is Harness's: its name goes, with
     `history.jsonl.harness-link` beside it. Any other `history.jsonl` stays (the leader, on #5896).
3. **The list.** Its path leaves its engine's list.
4. **The record** is marked `removed`. Nothing is deleted.

A failure stops there, as for a made folder: the account stays listed, and the log says why with no path.

### The list's writer moves to the accounts service

**Requests.** `claude_profiles_list`, `claude_profile_link`, `codex_profiles_list` and `codex_profile_link` leave
`MODELS_REQUESTS` and their handlers in `cli/src/services/models.ts`. They join `ACCOUNTS_REQUESTS` (`core/api.ts`) with
the same names and payloads, so a Desktop or phone already out there keeps working. Their answers stay the same for the
person; another account this computer is shared with now gets `OWNER_REQUIRED` (see the Decisions).
- **Bounds.** `observedPaths` is what the asker sends: each list takes as many as a list holds (256, `MAX_LINKED`)
  before anything is looked at. The Codex list looks at each folder in turn, each look bounded, and ends within 10 s,
  inside the core's 30 s wait for a service's answer.
- The new `claude_profile_unlink` and `codex_profile_unlink` join them. They are the person's alone, gated as
  `accounts_remove` is, refuse an account's path (`ACCOUNT_FOLDER`), and are sealed both ways in `MACHINE_REQUESTS`
  (`lib/e2ee/applicationFrames.ts`), with no change to the Desktop or the phone.
- The lists move with link: the models service keeps nothing of the profiles.

**Functions.** `unlinkClaudeProfile(path)` and `unlinkCodexProfile(path)` sit beside the link functions
(`lib/claudeProfiles.ts`, `lib/codexProfiles.ts`) and use the same atomic write. Each drops the entry equal to `path`;
with no such entry, nothing is written.

**No synchronous look.** In the accounts service's process nothing waits on a folder. `listClaudeProfiles` and
`listCodexProfiles`, and link's look at the folder it links, ask with `node:fs/promises`, each look bounded as the
accounts' other looks are (`accounts/answered.ts`). A folder that doesn't answer is not listed this time. The Claude
list leaves `lib/claudeHomes.ts`, which the core loads, for `lib/claudeProfiles.ts`; the name rules of the discovery
stay one, in `claudeHomes.ts`. The core's `claudeHomeListed` stays synchronous.

**One writer.**
- In the accounts service every write to a list file goes through one queue, so a link and an unlink at once don't lose
  each other.
- The accounts service's own make and remove call the functions in process. `door.link` stops asking the core, so the
  folders service no longer reaches the models service.
- No other process writes the files. A test lists the writers.

### Old removals and the person's folders, at the start

Once the core answers, with its agents' rows, the accounts service finishes what an earlier release left. A folder an
agent uses is left for the next start.
- **A folder of the person's still on the list** (today `setUpAll`'s `folder of the person's · off the list` step,
  which moves here so it can see the agents): steps 2–4 of A folder Harness didn't make. Its log line stays
  `[accounts] <engine> folder of the person's · off the list`. While any agent stays on it (#5895's `stays`, for any
  reason), it stays listed and its record as it is, logged `still on the list · agents stay N`, and is tried again at
  the next start: else that agent would resume on System default without its conversation. The person's own Remove
  never waits for this. Only a folder on the list as the service starts is taken: one linked since, also during the first
  look, stays until the next start. `setUpAll` keeps the setups, and brings none to a folder
  Harness didn't make, nor to an account a Remove takes off or took off since.
- **A record marked `removed`**, unless the person linked its folder again by hand (see below):
  - a made folder that is still there and its own: the Remove walk from step 1 on, under the same checks (the sign-out
    was done when it was removed); its path leaves the list and its record is dropped once the folder is gone;
  - a made folder that is gone: its path leaves the list and its record is dropped;
  - a made folder that is another folder now: its path leaves the list, nothing is walked;
  - a folder of the person's whose path is still listed: its Harness links are unlinked and its path leaves the list.
- **Only the folder that was removed.** A mark keeps which folder it was (`removedFolder` in `accounts.json`, on a marked
  record alone): its inode and its birth time. Not its device, whose number may change as the computer starts. A start
  finishes that folder only.
  - Another folder at the path, or one there where there was none as the start began, is the person's: it is left whole,
    signed in and on its list, its agents where they are, and the mark goes
    (`[accounts] <engine> old removal dropped · another folder may be at its path`).
  - The same where the disk can't say (an inode of 0, as some Windows drives give, or no birth time): nothing is deleted,
    and the folder is an account again, which the person can remove.
  - So a removed folder that was restored or moved back (a new inode or birth time) comes back as a listed account, and is
    never deleted for the old Remove.
  - **A mark an earlier release made** has no such word, but the record of an account somebody had signed in to has the time
    of its removal, or of a sign-out before it (`keySince`). A folder at the path born after that is another, and is left
    the same way.
  - **What this leaves:** such a mark with no `keySince` (nobody ever signed in), or on a disk that gives no birth time, is
    finished by its path as before: a person who put another folder there before this release's first start, and did not
    link it since, loses it to that start. So does one who moved there a folder older than the removal, or put their own
    files in the removed one. An older CLI ignores the word, and drops it when it writes the file.
- **Linked again by hand, it is the person's** (`claude_profile_link`, `codex_profile_link`; not Harness's own link of a
  folder it makes). They want it: nothing in it is deleted for a removal from before, in this start or a later one. It is
  a new account: nobody's sign-in, name or number, and no setup record, from before. A folder of the person's keeps its own
  rule above, from the next start on: it leaves the list then, its files as they were.
  - **One turn.** The look at the folder, the drop of its marks and the write of the list are one step, on the chain the
    makes, the walks and a Remove's last step wait on. A link asked during a Remove is refused; a
    Remove asked during a link takes that link's text off the list too.
  - **By the folder itself:** every mark on it goes, of either engine, by whatever path its record has it, also while it is
    System default. The link is written once no mark is left. The mark of an account being added goes too, in its
    folder and in its record, so it is not taken away when nobody signs in, or as a login another account has.
  - Linked as the other engine, a folder still on the first engine's list is a new account there too.
  - **Order:** the marks are dropped and saved, then the list is written, then the link is answered. A stop between the
    two leaves a folder that is no account and is not marked. A drop that can't be saved, or records that can't be read,
    fail the link.
  - **A start's walk under way:** the sign-out has a turn, and the unlinks and the delete the next one; each asks first
    that the record is still marked. A link that comes during the sign-out comes between them, so the folder is signed out
    and nothing in it goes. One that comes during the delete waits for its end, and links what is there then.
  - **Refused, `NOT_FOUND`, for a folder that goes:** one a Remove takes off now; one whose logout still runs, also after
    it was given up on (it is never ended, and the next Remove may run beside it); one under a walk's private name; one
    inside either, or inside a made one marked removed, so also inside what a Remove kept.
  - A link waits 15 s at most for its turn, inside the core's 30 s, then fails and does nothing later. That holds for any
    folder linked by hand behind a long walk.
  - What stays of a walk never goes back over a folder put at the path meanwhile, also an empty one: it stays under its
    private name.
- **A make asked again** with the creation id of a removed account makes a new one.
- **Ids an earlier release stored with a machine id** (#5962): the look before the removals gives each folder it finds
  its id now, a removed record's too, with its setup record. One whose folder isn't found keeps the stored id, and its
  record and setup record go by it. The highest number is kept through both.
- Idempotent: a second start finds nothing to do.
- One log line per engine for the removals: `[accounts] <engine> old removals finished · N · kept M`.

### The core (`cli/src/lib/claudeHomes.ts`, `cli/src/core/agents/launches.ts`)

- `claudeHomeListed`: a home is listed only by the linked list, or by discovery of the person's own folders (the
  inherited `CLAUDE_CONFIG_DIR`, `~/.claude-*` and the other app's homes). The prefix rule goes. `named()` stops
  listing Harness's `claude-profiles` entries; `folderLabel` keeps its `Claude N` label for a linked one.
- **Create** (`launches.ts`, the `claudeHome` check): an unlisted `claudeHome` no longer replies `INVALID_CLAUDE_HOME`.
  The create goes on with no `claudeHome` (System default), through `listedHomeOr`; the create logs
  `[launch] claude home not listed · System default`.
  - **An old Desktop's "Add Claude account"** (before #5722) names `claude-profiles/<n>`, creates an agent there and
    tells the person to run `/login`, and Claude Code makes the folder at that `/login`; on System default it would
    replace System default's sign-in. So an unlisted `claudeHome` under Harness's `claude-profiles` is refused as today
    (`INVALID_CLAUDE_HOME`), there or not. `underHarnessProfiles` in `lib/claudeHomes.ts` says which, by the path's text
    alone, resolved, and on Windows without case: a Desktop there names `C:\Users\u/.harness/claude-profiles/1`.
  - **A held create** (waiting for a model, an install or its project folder) asks for its homes again as it launches,
    by these same rules: Remove may have taken one off its list meanwhile, and a core from before saved creates the
    prefix rule took. A saved create carries `ownerApp` for Codex's rule; one saved without it is anyone's.
  - A malformed `claudeHome` is dropped to System default, as today. One for another engine or with a grid is still
    refused, and so is one on a drive that doesn't answer, as Codex's is: the list's look is synchronous, so its drive
    is asked first.
  - Codex keeps today's rules but for the fallback. For an asker whose home must be listed (anyone but the owner's
    app): an unlisted `codexHome` on a drive that answers starts on System default by the same `listedHomeOr`, not
    `INVALID_CODEX_HOME`; a malformed one, or one on a drive that doesn't answer, is still refused.
  - The owner's app may still name any Codex folder that is there (R10 removes that picker). One that isn't there
    starts on System default (`[launch] codex home not there · System default`). One on a drive that doesn't answer
    launches as today.
- **A restart that asks for a home** (`agent_restart`'s `home`, a switch) still refuses an unlisted one. A switch names
  its target, and landing elsewhere would be a wrong switch. Resume and restore of a record's own home are #5895's.

Core files touched: `lib/claudeHomes.ts` (with `listedHomeOr` and `underHarnessProfiles`; `listClaudeProfiles`
leaves it), `core/agents/launches.ts`, `core/main.ts` (wiring), `core/api.ts` (the request lists). Core review by
Builder12. The core gains no record; a saved create gains its asker's `ownerApp`. The prefix rule no longer lists a
folder: it only refuses a create into one of Harness's own folders that is unlisted.

### Remove's confirm (Desktop, R7)

`kRemoveLine` (`desktop/lib/accounts/account_lines.dart`) becomes what goes and what stays. Proposed:

> Its folder and sign-in are deleted. Its conversations stay.

The dialog already names the computer. "Its conversations stay" holds in every case: shared Claude history lives in
System default's folder, and history kept apart, or Codex's `sessions` and `harness-kept`, stays in the
account's folder. A folder of the person's can be listed a while (until a start takes it off): for it the confirm says
"Its files stay." instead, as nothing of it is deleted or signed out.

- The design doc's accounts entry and the gallery (`test/elements_gallery_test.dart`) change in the same PR.
- `test/accounts_actions_test.dart`'s Remove click-through asserts the new words.
- The PR shows a screenshot of the dialog.

### Other computers (AGENTS.md 14)

A folder is one computer's own. Remove on one computer deletes only that computer's folder. The shared account record
(name, number, limits) changes as today. The other computers keep their own folders for that account and are told
nothing new. Remove for another computer, from this Desktop, runs on that computer, as today.

## Tests (each fails first)

1. **Unlink never follows** (accounts, real file system). The account folder holds a link to a System default folder
   with files, a link to a file, and on Windows a junction and a hard-linked `history.jsonl`.
   - Remove deletes the account folder.
   - The test counts every file behind each link before and after, and the counts are equal.
   - It runs on macOS and Linux (symbolic links) and on Windows (junctions) in CI.
2. **History that isn't shared stays.** A real `projects` folder (`keptApart`) and its files are kept, and the log
   counts it. For Codex, `sessions` and `harness-kept` are kept.
3. **A folder Harness didn't make is never deleted.** The walk's check refuses one whose `made` is false, and one whose
   real folder is not right under Harness's `<engine>-profiles` (a link put in its place): nothing in it is touched.
   - **Its Harness links go, and the rest stays.** A person's folder holds links to System default's `projects` and
     `history.jsonl` and a shared-folder link, a link of its own to a folder elsewhere, and files. After Remove, and
     after the start's step: the Harness links are gone and the files behind them are counted equal; its own link and
     every file are byte-equal; its path is off the list; it was not signed out.
   - A made account whose folder became a link elsewhere: not signed out, nothing behind the link touched, off the
     list, marked `removed`.
4. **A failure stops there.** A delete that fails (a file that can't be removed) leaves the account listed and in the
   list file, and a second Remove finishes it.
5. **The record.** After a Remove that deleted `claude-profiles/1` and dropped its record, the next account made is in
   `claude-profiles/2`, with a new id, `adding`, with no old login, also after a restart; a Remove of the old id answers
   `NOT_FOUND` and leaves the new folder. An older `accounts.json` with no number is read as its records' highest.
   - A setup step that swaps a folder on the walk's way for a link to System default's, right after the walk's look,
     deletes nothing of System default's. A rename the system refuses removes nothing.
   - A folder left under its private name, its name in it: one a removed record names goes back to its path, its stopped
     agent is given to be moved before anything goes, and its conversation is kept; one only an agent names goes back
     and nothing of it goes; one whose path is taken is left, and so is what is at the path; with no answer from the
     core it is left. One nothing names is walked; one that is a link is not touched, nor a name no walk gives.
   - A folder listed by its path, with a separator at its end and by a link: after Remove, none of them is listed.
   - A launch's sync (`lib/connectors/agents.ts` `syncProfileHome`) makes no profile home that is not there, also one
     deleted while its Codex listing was read, and logs it with the engine alone.
6. **The list.** `claude_profile_unlink` drops the path, is idempotent, refuses a guest and another account this
   computer is shared with, and refuses an account's path. The same for Codex. The lists and links refuse that shared
   account too, and answer the person at this computer and at another of theirs. Each list takes 256 observed folders
   at most, and the Codex list is given its 10 s.
7. **The core.**
   - `claudeHomeListed` refuses a folder under Harness's `claude-profiles` that is not on the list.
   - A made folder is on the list before its first launch (the make → link → launch path).
8. **The move.** Each moved request answers as before through the accounts service, the models service answers none of
   them, and an old Desktop's `claude_profile_link` still links.
9. **Old removals.** A record marked `removed` whose made folder is still there and still listed is finished at start:
   unlinked without following, deleted, and off the list. A removed person's folder still listed has its Harness links
   unlinked and leaves the list, the rest untouched. A folder an agent uses is left. A second start does nothing.
   - **Linked again by hand:** what a removal kept, a Remove cut short, and one with an agent to move later, with new files
     put in: the same byte for byte over this start and the next two, for Claude and Codex. Also linked as the walk is
     about to begin or during its sign-out; with a stop between the drop and the list; by a link and by other spellings;
     beside a folder under its private name; as the other engine; while it is System default; and an account being added.
     A drop that can't be saved, a turn that doesn't come, a link during a Remove or its late sign-out, and a folder that
     goes itself are refused, with the list as it was. A Remove asked while the list is written takes the new text off.
   - **Another folder at a removed one's path** is left whole and on its list, its mark gone, and so is one that can't be
     told from it. A mark of an earlier release leaves a folder born since the removal; an older one, or one with no time
     to tell by, is finished as before.
10. **Create into an unlisted home**, three cases for Claude:
    - an unlisted folder under Harness's `claude-profiles` is refused `INVALID_CLAUDE_HOME`, there or not, in any
      letters and with either separator on Windows;
    - any other unlisted home starts on System default with the log line;
    - a held create whose home left the list meanwhile launches by the same two rules.

    For Codex (non-owner), an unlisted home starts on System default; for the owner's app, a folder that isn't there
    does.
11. **No synchronous look.** A list asked while one listed folder doesn't answer answers in its bound, without that
    folder.
12. **Desktop:** the confirm shows the new words, in the click-through test.

## Left to the builder

- Where the shared walk lives (`accounts/files.ts` or its own file) and its entry bound.
- The confirm's final words, within Dee's rules, as the PO passes them.
