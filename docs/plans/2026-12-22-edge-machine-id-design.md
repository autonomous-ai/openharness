# One account id on every computer (#5962)

## Why

An engine account's id (a "profile id") is `sha256("<machineId>:<engine>:<path or 'default'>")`, cut to 16 hex
characters. Three places compute it, with different machine ids:

| Where | Machine id it hashes |
|---|---|
| The accounts, usage and models services on macOS and Linux, which run outside the core's process | `''`: they get no daemon address (`DAEMON_UNKNOWN`) |
| The same services on Windows, or in a daemon with no master, which run in the core's process | the core's: the backend's machine id once signed in, the computer id before |
| The Desktop (`swarmProfileId`) and the phone (`accounts_models.dart`, `account_lines.dart`) | the machine id they know the computer by, which is the backend's |

So on macOS and Linux the apps' ids never match the daemon's. A person with two or more accounts on a Mac sees, in the
Desktop (reproduced, below):
- System default's usage blank in the change-agent (`&`) menu's account rows: the Desktop sends `usage_read` with its
  own id, and the daemon answers `PROFILE_UNKNOWN`;
- the agent's own account not marked current in that menu;
- an agent's account named "System default" in the rows that name it (`agentAccountLabel`), and on the phone's.

The Models menu on an agent's pane is right: it asks the daemon which account the agent is on.

A related miss with a different cause: a Codex agent on System default reports its folder (`CODEX_HOME`), which the
apps hash as a path, while System default's id hashes `default`. It isn't marked current on any platform. Since it
is the same mistake (the apps naming an account differently from the daemon), this item fixes it too.

On Windows they match, so one person sees different things on different computers (AGENTS.md 14).

Reproduced on this Mac: see "Reproduction".

## Goals

- One way to make an id, the same in the daemon, the Desktop and the phone, on every platform.
- The three effects above gone on macOS and Linux; nothing changes for the person on Windows.
- Nothing a person chose is lost when an id changes.

## Non-goals

- No change to what crosses between computers. Ids never do: accounts sync and limits are keyed by account key and
  machine (`cli/src/accounts/exchange.ts`).
- No core change, and no new field in any frame.

## Approaches

**B (chosen): the id leaves the machine id out, everywhere.** `id = sha256(":<engine>:<path or 'default'>")[0:16]`:
exactly today's macOS and Linux ids.
- One formula, with no machine id to get right. The edge host needs none, so the core gives it nothing new.
- An id is already scoped by its computer wherever it is used: every lookup is keyed by machine first (`of(machineId)`,
  `(machineId, engine, id)` caches), and no id leaves its computer.
- The machine id added no privacy: macOS and Linux have hashed `''` since the accounts service moved out of the core
  (`e8d1a218a5`, CLI 0.7.75).
- Ids stop changing when the machine id does. Today Windows ids change at every sign-in, sign-out or sign-in as
  another person, because the core's machine id does.

**A: keep the machine id; the edge host reads it from the `connected` frame**, which the core already sends every
service (`localWsServer.ts`, `machineId: backend.machineId`) and `services/process.ts` drops today.
- No app change.
- But every stored id on macOS and Linux changes once, and on every platform ids keep changing at each sign-in or
  sign-out. That makes the re-key below a path that runs again and again, where B runs it once.
- The accounts service must wait for `connected` before its first look, and look again when the id changes.

**A′: the computer id** (`options.machineId`, which every service process already has). It doesn't change at
sign-in, but the apps never learn another computer's computer id, so they could not make the id for an agent on
another computer.

B is the smallest, and the only one whose ids never change again.

## Design

**One formula.**
- CLI: `profileId(engine, pathOrDefault)` in `cli/src/lib/claudeHomes.ts` drops its `machineId` parameter.
  - Every caller changes with it: `accounts/store.ts`, `lib/claudeProfiles.ts`, `services/usage.ts` and
    `services/models.ts`.
  - The `machineId` they pass only for this goes too. That includes `deps.machineId` in the accounts store, if
    nothing else uses it.
- Desktop and phone: one function each, `accountId(engine, pathOrDefault)`, replacing `swarmProfileId` and the
  phone's copies. Both are pinned to the CLI's bytes by a shared test vector (`usage_account_key_test.dart` and
  `accountUsage.spec.ts` already pin one).
- Where the daemon already sends an id, the apps use it and compute nothing: System default's row uses the row's
  own `id` (`app_state.dart`, the `claude_profiles_list`/`codex_profiles_list` reply). The apps compute an id only
  from a folder an agent reports: the current mark in the `&` menu, `_isPaneOwn`'s fallback, and the rows naming an
  agent's account.
- An agent's folder that is the engine's default folder, as the daemon's own list gives System default's `path`,
  names System default (`default`), as in the daemon.

**Stored ids (Windows, and any daemon whose services ran in the core's process).** Only the daemon stores ids. The
Desktop and the phone keep none (`launch_setup.dart` keeps no account).
- `accounts.json` `folders[].id`: recomputed at each look, so they rewrite themselves at the first start.
- `accounts-setup/<id>.json`: the one record that must follow its account. Without it, Harness stops carrying the
  person's System default setup into that account (every file reads as the account's own). At the look where a
  folder's id changes, its record is renamed to the new id, unless one already exists there.
- `accounts-state.json`:
  - a switch in progress (`switches`, 24 hours at most) and the recent `events` name accounts by id. Their `from` and
    `to` are mapped to the new ids in the same write.
- An agent's chosen account is its folder path, never an id, so no choice depends on an id.
- Names, order, Pause, limits and what other computers said are keyed by account key: an id change never touches them.
- A step that fails (a record that isn't UTF-8 or is over 8 MB, a file that can't be read, written or removed) is
  logged with its error kind and left, and the ids move all the same: a look that failed would fail at every look
  after it, and the accounts would have no list. A record left behind is the safe side above, and one that wasn't
  copied is never dropped. A switch under way whose ids weren't moved is refused, as one to an account that is gone
  (`switcher.ts`), and the events age out (24 hours, 64 at most).

So nothing a person chose is lost. On macOS and Linux no stored id changes at all.

**Mixed versions.**
- A new Desktop next to a Windows daemon not yet updated sees today's Mac effect on that one computer until it
  updates (the Desktop updates its CLI).
- An old Desktop next to a new Windows daemon sees the same.
- No second formula is kept for either.

## Tests (red first)

- **CLI:**
  - `profileId` gives the pinned vector for `claude` and `codex`, path and default, with no machine id.
  - The accounts store, usage and models answer the same id for one folder whatever machine id the core has, in
    the core's process or outside it.
  - `usage_read` with the app's System default id answers usage, not `PROFILE_UNKNOWN`. That is the meeting point of
    the reproduction.
- **Re-key:**
  - a store written with machine-id ids is read back with new ids;
  - its `accounts-setup/<old>.json` is now `<new>.json`;
  - a switch in progress still finds its target;
  - an existing `<new>.json` is kept.
- **Desktop:**
  - with ids made as macOS makes them, System default's usage is read with the row's id;
  - the agent's account is marked current in the `&` menu (`SwarmSearchController`, `setQuery('&')`), a Codex agent
    on System default included;
  - a row names the agent's account.

  The same tests pass with ids made as Windows made them before (a widget test, clicking through the menu).
- **Phone:** the same row-naming test.
- **Parity:** one vector file read by the CLI, Desktop and phone tests.

Platforms: macOS, Linux and Windows (CLI); the Desktop on macOS, Windows and Linux; the phone.

## Reproduction

On this Mac, at `eb24791f32`. The setup: a real local backend, one signed-in daemon under its master (services in
their own processes), fake engines, and two Claude accounts added with `accounts_add`.

- **Daemon.** The core's machine id is the backend's (`/api/status`). `claude_profiles_list` and `accounts_list` answer
  ids hashed with `''`.
- **Usage.** `usage_read` with the Desktop's ids answers `PROFILE_UNKNOWN`: for System default, `c866…` against the
  daemon's `94f4…`, and the same for account 1. With the daemon's own ids it answers usage.
- **App.** A debug build of the Desktop with its own app id, against the same stack. I read its state through its
  VM service (the screen was locked):
  - in the `&` menu, System default's row has `usedPercent=null`, while accounts 1 and 2 show 10%;
  - a Codex agent on account 1 has no row marked current: `currentId` `5cf8…` against the row's `65dd…`;
  - the row naming a Claude agent in account 1's folder says "System default".
- **Unaffected:** the pane's Models menu marks the right account, and the bottom bar's usage is right.

## Left to the builder

- The exact name of the Dart function, and where the shared test vector lives.
- Whether the rename of a setup record happens inside the store's look or just after it, as long as it is one step
  with the id change.
