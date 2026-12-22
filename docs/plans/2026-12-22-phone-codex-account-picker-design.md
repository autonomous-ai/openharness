# Phone new agent: one Account picker for Codex (#5952)

**Why.** With #5929, a new Codex agent on the Desktop gets one Account picker: accounts by name, no folders. The phone's New agent
still offers the old "profile" picker of folders, each row showing its path (`mobile/lib/phone/new_agent_page.dart`, `_chooseProfile`,
`_loadCodexProfiles`). One person on one computer must see the same accounts on both apps (AGENTS.md 14). PM conditions: one way (the
old picker goes, nothing left behind); one source (the daemon's account list, as #5929 reads it); no paths on the phone's screen or in its
logs; a tap-through test for each case, red first.

## What a person sees

New agent ▸ Codex ▸ Options ▸ **Account** (the row was "profile"):

- **The row's value:** the account picked, by name; with no pick, the account Settings ▸ Accounts sets for new agents on that computer, or
  `System default`.
- **The chooser** (`showNewAgentChooser`, title `Account`, search `Search accounts`):
  - `System default` first;
  - then that computer's Codex accounts by name (`accountName`), in the Accounts page's order;
  - an account nobody can use is greyed with why, `Not signed in` or `Folder not found`, and a tap does nothing.
  - No row shows a folder.
- **A pick that went bad:** an account picked, then signed out or removed while the page is open (here or from another computer), shows
  `Not signed in. Choose an account.` (or `This account is unavailable. Choose an account.`) under the row, and Start is blocked.
- **An older CLI:** where the computer's CLI lists no accounts or starts none in an account's folder, the row offers `System default`
  alone and says `Update Harness CLI on <computer> to choose an account.`
- **Folders that didn't load:** `Could not load accounts.` with `Try again`.
- **An account added while the page is open** appears in the chooser.

## How

The same rule as #5929, in the phone's own code (the two apps share no Dart):

- **Accounts:** `AccountsController.of(machineId)`, the list Settings ▸ Accounts shows, read from the daemon's `accounts_list`.
- **Each account's folder:** the daemon's `codex_profiles_list`, which names each folder's account `id` (as the Desktop reads it). It is
  matched by id (`accountFolders`). A folder with no account is not offered, nor an account with no folder. This is the computer's own
  list, never a scan on the phone.
- **Start:** sends the picked account's folder as `codexHome`, as today. It is held in memory only: the log already writes `codexHome` as
  `<redacted>` (`redact.dart`), and the screen never shows it.
- **Lines:** `pickedAccountLine`, `unusableLine` (`kNotSignedIn`, `kFolderNotFound`) and `pickUpdateLine` join the phone's
  `account_lines.dart`, worded as the Desktop's.
- **Removed:**
  - the folder rows and their path subtitles, `_ProfileChoice`, and the single-folder auto-pick;
  - the `profile` label;
  - `AppNotifier.linkCodexProfile` (nothing calls it) and its tests.
  - `LocalCodexProfile` stays as the folder record, with `id` and `why` added, as on the Desktop.

## Approaches

- **#5929's rule, ported** (picked): the same source and the same match as the Desktop, and the phone's existing chooser.
- Ask the daemon to start by account id: no folder on the phone at all, but a new daemon field and a second way next to `codexHome`, which
  the Desktop and the CLI already use.
- Pick on the Accounts page instead: a second place to choose, and it changes what new agents use everywhere.

## Not here

- Claude Code's account at New agent: it is not offered on the phone today, and #5952 is Codex only.
- The draft (`new_agent_draft.dart`) keeps a pick as it does today, and Start checks it as above.

Platforms: the phone app (iOS, Android). No daemon or Desktop change.
