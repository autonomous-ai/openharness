# A large repository clones in its own pane, and the Desktop never locks (#5664)

## What and why

Starting a new harness from a large GitHub repository locks the Desktop for 10 to 20 minutes. New Harness clones before
the harness exists and cannot be closed meanwhile, and on this computer the Desktop's own clone is a full clone, killed
at 5 minutes a try, tried again by each way in. Ken's design (approach A, approved by Ken and the PM): Start closes the
dialog at once, and the new pane opens where it was placed, showing the clone's progress and `Cancel`. The rest of the
app stays usable. When the clone ends, the agent starts in that pane. On a failure, the pane says why and offers `Retry`
and `Choose folder`. Several clones run at once, one per pane.

The PM's conditions: the clone lives in the workspaces component, never the core; clones run in bounded numbers;
Cancel kills the whole process group; no credentialed URL in a log; the Desktop's own clone goes in the same PR.

Not in scope: other slow starts that hold the dialog (a worktree from a large repository, an engine install); the
Store's package clones (`cli/src/dsh/install.ts`); the phone's New page (Open question 3). The phone shows a clone tile
that is on the desk (below).

## How it works today (main 3804df09e2)

**The Desktop (this computer's clone)**
- New Harness can't close while it submits: `canPop: !_submitting` (`desktop/lib/widgets/new_agent_dialog.dart:895`).
  `_submit` (`:669`) awaits `notifier.createAgent` (`:760`), then pops (`:823`). The New Harness box
  (`desktop/lib/state/new_harness.dart:4109`, `busy`) waits on the same call.
- `createAgent` (`desktop/lib/state/app_state.dart:15202`) follows the create (`_createFollowingHold`, `:15303`). For
  this computer (`machine.isLocalMachine`, `:15738`) it first prepares the folder itself (`prepareLocalProjectFolder`,
  `:15168`, then `:15754`), then sends `agent_create` with a plain `cwd`.
- `ProjectFolderRequest.prepareLocal` (`desktop/lib/core/project_folder.dart:211`) runs `RepositoryClone.run`
  (`:238-243`).
- `RepositoryClone` (`desktop/lib/core/repository_clone.dart`):
  - a full clone, `git clone -- <url> <staging>` (`:259`), killed at 5 minutes (`:269`);
  - a refusal or an untrusted host key moves to the next way: the pasted address, the other transport, then the SSH
    aliases (`_cloneWithAccess`, `:216-247`), each a whole clone into a new staging;
  - staging `.harness-clone-*` beside the destination, renamed into place (`:181`), removed in `finally` (`:191-194`).
- Its other caller is the Swarm's project dialog (`desktop/lib/widgets/swarm_dialogs.dart:113-128` →
  `clone_repository_dialog.dart`), reachable only from the unmaintained `swarm_screen.dart:6830`.
- The pane is placed only after the agent exists: `assignAgentToPane(null, …, agent.id, split: …)`
  (`app_state.dart:16101`).

**A remote machine (the daemon's clone)**
- The Desktop sends `agent_create` with `projectSource: 'remote'` and `repositoryUrl`
  (`project_folder.dart:184-204`); so does the phone (`mobile/lib/core/project_folder.dart:111`).
- The core answers `pending` after 5 s (`cli/src/lib/agentCreationReceipt.ts:318`) and keeps going.
- Its create asks workspaces for the folder (`cli/src/core/agents/launches.ts:157`, `prepareFolder`,
  `cloneFallback: true` for the person's own start). It waits up to `PREPARE_FOLDER_MS` = 60 min
  (`cli/src/core/workspacesLink.ts:35`, `:119-123`). Until workspaces say they make folders, the create is held up to 10
  min (`launches.ts:96-118`).
- The Desktop polls `agent_create_status` every 2 s (`heldCreationInterval`, `app_state.dart:15272`). It waits at most
  1 min once starting (`startingCreationWait`, `:15281`), and the dialog stays busy all that time.

**The CLI's clone** (`cli/src/lib/gitProjectFolder.ts`, in the workspaces service)
- It is already partial: `git clone --progress --filter=blob:none --single-branch` (`:237`). It runs in its own process
  group (`ownProcessGroup`, `:238`; `lib/windows/noWindow.ts:10`).
- It already has the stall watchdog: stopped after `CLONE_STALL_MS` = 2 min with no stderr and no pack growth (`:201-210`,
  `:241-252`). `stopTree` kills the group (`-pid` SIGKILL, or `taskkill /T /F` on Windows: `lib/gitProject.ts:493`).
- It still clones once per way in (`:118-140`): the same loop as the Desktop's, each refusal a new clone and staging.
- It names each failure by kind (`cloneFailure`, `:307`): access, host key, other. A detail is passed through `plain()`
  (`:292`), which cuts credentials.
- `logAttempt` (`:193`) logs `owner/name` and the alias with each failed way.
- The ways (`githubRepository.ts:100`) are the pasted one, the other transport, and at most 3 SSH aliases
  (`MAX_CLONE_ALIASES`, `:96`; `sshHosts.ts:80`). That is at most 5.

**The workspaces component**
- `services/workspaces.ts` runs in the edge host (`harnessd/services.ts:101`); the core's side is `core/workspacesLink.ts`.
- Today only the core asks it anything (`services/workspacesProcess.ts:145`): `prepareFolder`, `describeWorkspace`,
  `reviewWorktree`, `removeWorktree`. It pushes nothing to the apps.
- The apps reach a service through requests it declares (`cli/src/services/AGENTS.md`, "Adding a service" 2). The core
  routes them, answers `SERVICE_UNAVAILABLE` while the service is down, and gives an answer 30 s unless `LONG_ANSWERS`
  says otherwise (`core/api.ts:791`).
- One service already holds a request until it has news: `machine_addon`, up to 20 s (`api.ts:795`).
- The core offers services no push to every app on every machine. `clients.windows` reaches this computer's windows only
  (`api.ts:342`). Each per-connection stream (`viewerFrame`, `browserFrame`) is a core addition for one component.

**Remote machines and the phone** reach a daemon through this computer's daemon (`app_state.dart:12417`), sealed
end to end. A request type that carries what a person typed must be on the E2EE lists: `cli/src/lib/e2ee/core.ts:374`,
`desktop/lib/e2ee/envelope.dart:59` and `mobile/lib/e2ee/envelope.dart:18`.

**Panes**
- A tile (`desktop/lib/state/terminal_pane.dart:31`) is the intent apart from the session. `agentId == null` means "about
  the machine" (`:102`). No tile stands for a start that has no agent yet.
- The layout survives a restart by `{machineId, agentId}` (`PaneLayoutEntry`, `:175`; `pane_layout_store.dart:21`), and
  an entry with no agent is dropped. The desk syncs `{machineId, agentId}` only (`desk_sync.dart:70-84`).

**Measures**
- A service counts fixed names through `core.count` (`api.ts:234`), from `lib/productUsageContract.ts`, with the backend's
  copy kept identical (`backend/src/lib/productUsage.ts`). `agent_create` is counted as `create` (`productUsageSignals.ts`).
  No clone has its own count.

## Approaches

Ken picked A: the pane comes at once. The code forces these choices:

1. **The clone stays inside `agent_create`.** The core already asks workspaces for the folder and starts the agent after
   it, under a durable creation receipt. So the agent starts in the pane when the clone ends, even with the Desktop
   closed, and a Desktop restart loses nothing. This computer's Desktop moves to the remote path
   (`projectSource: 'remote'`), and its own clone is deleted.
2. **Progress is a held request, not a push frame.** A push to every app on every machine would be a new mechanism in
   the core for one component (cli/AGENTS.md rule 7). `project_clone_watch` is answered when the clone moves, or after
   20 s, as `machine_addon` is.
3. **A clone is keyed by its destination** (projects root + repository name), never by the create's id. The core passes
   workspaces no new field, and two starts of the same repository share one clone.

## Design

### The protocol

Start, result and retry are the requests that exist: `agent_create` (`projectSource: 'remote'`, `repositoryUrl`, a
`creationId`), then `agent_create_status`. Workspaces adds two requests for the apps, `WORKSPACES_REQUESTS` in
`core/api.ts`. Both are owner only (`asker.owner`; a guest gets `OWNER_REQUIRED`), and both are on the three E2EE lists.

- `project_clone_watch {repositoryUrl, after?}` → `{revision, clone}`. It answers at once when the clone's `revision` is
  past `after` (or `after` is absent), else when it next changes, else after 20 s with the same revision. `clone` is
  null when no clone into that destination is running or ended in the last 60 s. Otherwise:
  ```
  { repository: 'owner/name',            // never the URL
    phase: 'waiting' | 'connecting' | 'receiving' | 'resolving' | 'checking_out' | 'done' | 'failed' | 'cancelled',
    ahead?: number,                      // waiting: clones before it
    percent?: number,                    // 0-100, receiving and resolving
    bytes?: number,                      // received so far
    secondsLeft?: number,                // receiving, once known
    failure?: { code, detail } }         // failed: the create's own code and words
  ```
  It answers at most once a second for each clone, and holds at most 16 watches for each connection. A watch is dropped
  when its connection closes (`closed`).
- `project_clone_cancel {repositoryUrl}` → `{cancelled: boolean}`. Workspaces stop the clone (below). The create waiting
  on it is answered `CLONE_CANCELLED`, and its receipt says `failed`. `cancelled` is false when nothing was cloning
  there, the clone ended first, or git could not be stopped (the clone then failed: step 7).
- A malformed `repositoryUrl` → `INVALID_REPOSITORY`. An older CLI answers `UNSUPPORTED`: the pane then shows the
  clone with no numbers and no `Cancel`, and follows `agent_create_status` every 10 s.

### The clone steps (workspaces, `lib/gitProjectFolder.ts`)

1. **Admission.** A registry keyed by destination. A start whose destination is being cloned from the same repository
   joins that clone; one from another repository is refused `PROJECT_EXISTS`. At most 3 clones run at once; up to 16
   more wait in order (`waiting`, with `ahead`); past that, the start is refused `CLONE_BUSY` ("Mac Studio is cloning 19
   repositories. Retry when one ends.").
2. **The way in (`connecting`).** Each way, in `cloneAttempts` order, gets one `git ls-remote --heads -- <url> HEAD`.
   The probe uses the clone's environment (`GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=Never`, ssh `BatchMode=yes`,
   `ConnectTimeout=10`), its own process group, a 15 s deadline, and stdout capped at 64 KB.
   - A refusal or an untrusted host key moves on to the next way. The aliases are read only after the first refusal, as
     today.
   - The first way that answers is the one cloned.
   - A timeout or a network failure ends here (`CLONE_UNREACHABLE`): it would fail every way.
   - Worst case: one 15 s timeout, plus about 1 s for each of at most 4 refusals.
3. **One clone** by that way: the `cloneRepository` of today, partial and single-branch, into a fresh staging
   `<root>/.harness-clone-<random>/checkout`. Before git starts, the staging gets a marker `owner.json`:
   `{pid, startedAt}` of git's group, no URL. On Windows, `-c core.longpaths=true` is added, for the command and kept in
   the project's own config: the agent's git must read the same long paths.
4. **Progress.** Git's stderr is split on `\r` and `\n`:
   - `Receiving objects: 48% (…), 1.30 GiB | 5.00 MiB/s` gives `percent`, `bytes` and the rate.
   - `Resolving deltas: 92%` gives `resolving`.
   - The blob-less checkout's own fetch shows progress only to a terminal, so `checking_out` takes `bytes` from the pack
     look that exists (`CLONE_LOOK_MS`).
   - `secondsLeft = (bytes / (percent / 100) - bytes) / rate`, given once `percent` ≥ 5, rounded to whole minutes
     above 2 minutes.
   - Only the numbers are kept. Git's words stay in the 8 KB diagnostic, as today.
5. **No fixed kill.** Only the stall watchdog stops a clone: 2 min with no stderr and no pack growth (`CLONE_TIMEOUT`,
   as today). The core's backstop `PREPARE_FOLDER_MS` is Open question 1.
6. **Into place.** The staging is renamed to `<root>/<name>`. This is one rename on one volume. On Windows, an `EPERM`
   or `EBUSY` from a scanner holding a file is retried 5 times, 200 ms apart, then fails `CLONE_FAILED`. Its staging is
   then removed, tried for about 3 s: what a file still held leaves goes at a later start (step 8). A destination
   that appeared meanwhile is kept when it holds the repository, as today.
7. **Cancel** (`project_clone_cancel`, or the stop of the service): `stopTree(pid)` kills the whole group (SIGKILL to
   `-pid`; `taskkill /T /F` on Windows). The process's `close` is awaited (bounded 10 s), then the staging is removed.
   Every create waiting on the clone is answered `CLONE_CANCELLED`. A clone still `waiting` leaves the queue with no
   process to stop. A git that has not closed by then (`taskkill` failed or hung, a kill refused) may still be
   downloading, so the clone ends failed, never cancelled: `CLONE_FAILED` with its own words (the failure lines), the
   Cancel answers `cancelled: false`, and it is counted `clone_failed`. Whenever that git ends, its staging is removed
   and nothing is moved into place.
8. **Cleanup after a crash.** When workspaces start, each `<root>/.harness-clone-*` is checked. One with a marker whose
   group is alive and whose start time matches is killed (`stopTree`). Then every staging is removed: no live clone
   exists before the registry has one. Without a marker, a staging older than 1 h is removed (stagings made before this
   build).

### Bounded concurrency

At most **3** clones run at once on a machine, and **16** wait. Clones share one connection: a fourth splits the
bandwidth and adds nothing. Each runs git's `index-pack` on every core, and a large pack's index takes hundreds of MB.
Three keeps a laptop usable and still lets several panes clone. The numbers are constants, checked against the measures
below (Scale).

### The pane

A tile that stands for a start with no agent yet: a terminal tile with `agentId == null` and a `clone` record
`{machineId, creationId, repository (owner/name), attempt}`. The record is the tile's own, so the agent fills the same
tile in place (`assignAgentToPane(pane.id, …)`), with the same id and keys and no reshuffle. A tile with `clone` set is
never read as "about the machine".

`createAgent` with a repository source places this tile at once, where the create would have put its pane: the same
`split`, `placement` and new-tab rules (`app_state.dart:16087-16109`). It sends `agent_create`, and returns `null`. So the
New Harness dialog and the box close as on any success. Their own checks (machine, engine, URL) still come first, in the
dialog.

```
┌ big-repo ────────────────────────────────────┐
│                                              │
│            Cloning owner/big-repo            │
│   ▓▓▓▓▓▓▓▓▓░░░░░░░░░  48% · 1.3 GB · 2m left  │
│                   Cancel                     │
│                                              │
└──────────────────────────────────────────────┘
```

| Phase | Line (body 13) | Under it (metadata 12, tabular figures) | Buttons |
| --- | --- | --- | --- |
| waiting | `Waiting to clone owner/big-repo` | `2 ahead` | Cancel |
| connecting | `Cloning owner/big-repo` | indeterminate bar | Cancel |
| receiving | `Cloning owner/big-repo` | bar, `48% · 1.3 GB · 2m left` | Cancel |
| resolving | `Cloning owner/big-repo` | bar, `Resolving · 92%` | Cancel |
| checking_out | `Cloning owner/big-repo` | indeterminate bar, `Checking out · 1.4 GB` | Cancel |
| done | `Starting Claude Code` | spinner | none |
| failed | the failure line (below) | none | Retry (blue), Choose folder |

- The tile's header shows the repository's name (`big-repo`) and the machine, as any tile's does. The bar repaints only
  on a new answer.
- `Cancel` sends `project_clone_cancel` and closes the tile once the create answers. The tile's × does the same. When
  the machine is offline, or never answers the Cancel (30 s), the tile just closes (By hand, below). A git that could
  not be stopped keeps the tile, with its failure line.
- `Retry` sends a new `agent_create` (a new `creationId`) with the same choices, in the same tile, on the Desktop that
  pressed Start. A tile that came from the desk (another Desktop, or after a restart) has the repository and the agent
  alone, never the task or the model: there Retry opens New Harness on those two, so the person sees what will start and
  can type the task again. When another Desktop retried this window's own start, this window still holds its form, and
  Retry opens New Harness on all of it. Its Start puts the new start in the failed tile's place; closed without a
  start, the tile stays.
  The files and the task of a start are in its window's memory alone: after a Desktop restart mid-clone they are gone.
- `Choose folder` opens New Harness with Existing folder chosen and everything else as the person left it: machine,
  agent, mode, model, profile, task and attached files. Its Start puts the agent in the tile's place and hands it the
  files and the task, once; closed without a start, the tile stays with all of it. A Finder start opens on its chat's
  agent, for that form has no Finder.

Failure lines, by code (two short sentences at most; `Mac Studio` is the machine's name):

| Code | Line |
| --- | --- |
| access denied (`access: 'denied'`) | `No access to owner/big-repo on Mac Studio.` |
| host key | `Mac Studio doesn't trust GitHub's SSH key. Run ssh -T git@github.com there, then retry.` |
| `CLONE_UNREACHABLE` | `Could not reach GitHub from Mac Studio. Check the connection, then retry.` |
| `CLONE_TIMEOUT` | `Cloning stopped making progress. Check the connection, then retry.` |
| `GIT_UNAVAILABLE` | `Git isn't installed on Mac Studio. Install it, then retry.` |
| `PROJECT_EXISTS` | `big-repo already exists in your projects. Choose it as a folder.` |
| `CLONE_DISK_FULL` (git's "No space left on device") | `Mac Studio's disk is full. Free some space, then retry.` |
| `CLONE_BUSY` | `Mac Studio is cloning 19 repositories. Retry when one ends.` |
| `SERVICE_UNAVAILABLE` (workspaces restarted) | `Harness restarted while cloning. Retry.` |
| `CLONE_FAILED`, a Cancel that could not stop git (the CLI's detail) | `Could not stop git on the selected machine. It may still be running.` |
| other `CLONE_FAILED` | the CLI's detail, as today (`git said: …`) |
| status `missing` (the machine has no record of the start) | `This start is no longer on Mac Studio.` |
| status `unconfirmed`, its clone over (the machine cannot say how the start went) | `Lost track of this start on Mac Studio. It may be running there.` |

### How the agent starts

The core's create goes on by itself once `prepareFolder` answers (`launches.ts:157-207`). When the watch says `done`,
`failed` or `cancelled`, or answers `clone: null`, the tile asks `agent_create_status` once:
- `created`: the agent goes into this tile (`assignAgentToPane(pane.id, …)`), and `Cloned via <alias>` is announced as
  today.
- `failed`: the failure line.
- `pending`: it watches again.
- `missing`: its line, with Retry (the phone: Close). Not final from a status asked while the create was still out: that
  one may have arrived first, so it is asked again (0.5, 1, 2, 4 s, then every 10 s) until the create answers.
- `unconfirmed`: a core that restarted during the start never learns how it went. While `project_clone_watch` shows the
  clone running, the tile keeps its numbers and Cancel. Once the clone is over, or unknown there, the follow ends with
  its line, with Retry (the phone: Close), and asks nothing more. A clone that ended cancelled closes the tile:
  nothing started from it.
- No answer (offline, a timeout, an error) changes nothing; it is asked again after 10 s. Until the machine has said it
  holds the start, the Desktop that pressed Start asks at the gaps above instead, beside the watch: a clone seen running
  does not say it.

**What follows the start.** The form is gone before the agent exists, so it hands its tile what it does once there is
one: remember the agent, mode and worktree choice for the next New Harness, send the attached files and then the task,
open the Finder beside its chat. The window that pressed Start runs it once, with the choices made then, when the
machine names the agent of that start; a Retry in the tile keeps it, and a cancelled or failed clone runs nothing. When
another Desktop or the phone fills the tile first, or the tile has gone, that window asks `agent_create_status` on
without a tile: the desk does not say which start an agent came from, and the files must not reach another's.

`unconfirmed` never turns into `created`. The core writes a start's result once, against a claim only the process that
made it can complete, and never runs a claimed start again; the old core has exited before the next one starts
(`agentCreationReceipt.ts` `intentStatus`, `updateHandoff.ts`). An agent may still be running: the core can have
stopped after the engine was launched and before the result was written, or the launch itself answered that it cannot
tell (`SPAWN_FAILED`, `REGISTRATION_FAILED`). Such an agent shows in its machine's list as any agent does. The tile never
holds it, so it is shown once, and closing the tile leaves it alone.

**Retry after `unconfirmed`** can meet the folder the finished clone left. A checkout of the same repository is started
in, not cloned again; a clone still running is joined. Anything else of that name there is `PROJECT_EXISTS`: `big-repo
already exists in your projects. Choose it as a folder.`, beside Choose folder.

### The desk entry: every computer and the phone

The clone tile is the tab's own entry on the desk (backend `lib/desk.ts`, one document per account in MongoDB (`desks`),
read and written through each daemon's `/api/desk` proxy; no core change). A tab gains a list beside its panes:

```
{ id, name, nameIsCustom?, panes: [{machineId, agentId}], layout?,
  clones?: [{ machineId, creationId, repository: 'owner/name', engine, index }] }
```

- `index` is the tile's place among the tab's tiles, agents and clones together, as the window that placed it laid
  them out. A reader puts the agents in order, then each clone at its `index` (lowest first, clamped to the end).
  `panes` stays agents only, so every reader of `panes` today is untouched (Compatibility).
- Three ops, each idempotent, and on a tab that is gone they change nothing, as every desk op:
  - `clone.add {tabId, machineId, creationId, repository, engine, index}` places the entry; one already there stays as
    it is.
  - `clone.move {tabId, machineId, creationId, index}` moves it. Once the entry is gone it changes nothing, so a move
    that lands after the agent filled the tile brings no clone back.
  - `clone.remove {tabId, machineId, creationId}` takes it off.
- **Order.** A window writes a move only when the order the desk would show differs from its own. When the desk's order
  moved from the one the window last believed, the window moves its tiles, agents and clones, to it and writes nothing:
  one move is one write, and every other Desktop follows it. Two moves at once settle on the desk's last.
- **Start** (the Desktop that pressed it): its tile is placed and focused as today. The projection writes `clone.add`
  only once the machine has said it holds the start: any answer to the create, or to the status asked right beside it,
  that names a state other than `missing`. So whoever sees an entry and asks gets a true answer, and an older answer
  can't end a new entry. Neither answered (the connection dropped, or a busy machine), the status is asked until it
  says so, so the tile is on every screen once the machine is back. Until then, and for a start that never reached the
  machine or that it refused, the tile is this window's alone, with its line and Retry. Only this Desktop opens the tile and brings it to front.
- **No client writes `clone.add` otherwise.** The phone never does. A Desktop that joins the desk again leaves out of
  its seed a tile the desk held before: the entry left meanwhile, so the tile goes too.
- **Every other Desktop** gets the entry with the desk's next document (`desk_changed`): the tile arrives in the tab
  at its place, without opening the tab, coming to front or taking focus, as an agent placed on another computer
  arrives. It follows the clone with `project_clone_watch {repositoryUrl: 'owner/name'}` and `agent_create_status
  {creationId}`, as a restored tile did. Its Cancel and × send `project_clone_cancel`; Retry opens New Harness on the
  repository and the agent (The tile, above).
- **The agent fills the tile everywhere.** The first screen that learns the start made its agent (its follow's
  `created`) puts the agent in the tile and writes `clone.remove` then `pane.add` at the tile's place, one write. Every
  other Desktop that has the tile: a clone leaving as an agent of its machine arrives in its tab is that agent, filled
  in the same tile, same id and place. Several screens writing the same fill is the same op twice. A tab that shows
  the agent already never gets it twice: the clone tile goes instead.
  - The fill reads the desk first (5 s at most): a screen that slept may hear `created` after another filled the tile
    and the person moved the agent or closed it. Then it writes nothing. A desk that does not answer holds up no agent:
    the tile is filled, and written once the desk is back. × pressed meanwhile (the phone: Cancel) takes the tile away
    for good: there is no clone left to stop, and the agent stays in its machine's list, as when any pane closes.
- **Retry** changes the entry's `creationId`: `clone.remove` of the old, `clone.add` of the new at the same place, in
  one write, once the machine holds the new start. Until then the old entry keeps its place. Closed elsewhere meanwhile,
  it is not put back, and the new start is added once it is held.
  Another Desktop keeps its tile and follows the new start (a clone leaving as a clone of the same machine and
  repository arrives is the same tile), as a start made elsewhere, even on the Desktop that made the first.
- **A tile the desk does not take** (the write refused, or the tab at its 128 tiles) stays this window's for the run,
  with its Cancel, and is not written again. A tile goes with the desk only when the desk held it before. One read as
  not taken while its add was still out, and then on the desk after all, is the desk's again.
- **The queue of writes.** The ops a write carried leave the queue by identity once it is answered, never as many from
  the front: a read meanwhile may have taken some of them out, and what queued behind them is still to be sent. A clone
  whose own removal is queued is not one the desk dropped.
- **Cancel, ×, a closed tab:** the tile leaves the desk (`clone.remove`, or `tab.close`), so it leaves every screen.
  Only the screen that pressed sends `project_clone_cancel`; the others just let the tile go.
- **A tab closes with its last tile only where someone pressed** Cancel, × or Close on a Desktop. Every other window, and
  the phone, takes the tile alone off the desk (`clone.remove`), however its start ended: what it last read of the tab
  may be old, and `tab.close` would take the agents that joined the tab since off every computer. So a Cancel on the
  phone leaves a tab that held nothing else empty.
- **A closed tab with a tile the desk never took** (below, or not held by its machine yet): the window that has the tile
  stops its clone, since the one that closed the tab did not know of it.
- **An entry leaves by itself** only when its machine says the start is finished (its agent fills the tile, or the tab
  shows it already) or cancelled. A start that failed, is `missing` or is `unconfirmed` keeps its entry, with its line
  on every screen, until someone presses Retry or Close. The server keeps no tombstone and no timer.
- **By hand**, for a machine that never comes back: × (or Cancel) on any Desktop takes the tile off the desk when the
  machine is offline, at once, or never answers the Cancel, after its 30 s. The phone's row then offers `Close`, which
  does the same. A machine that answers with a refusal keeps the tile, to press again, as does a connection that drops
  before the answer while the machine is not known to be offline: the Cancel may never have arrived. A Desktop's Cancel
  still goes out if the machine is back within 30 s. Later than that, its clone simply goes on and the agent shows in its
  list, not in a tile.
- **A restart** restores the tile from the desk: the join applies the desk's document, and the tile asks
  `agent_create_status` and goes on as in How the agent starts. `clone_panes_v1` and its code are gone.
  A restart before the `clone.add` is written loses the tile (normally under a second after Start; longer while the
  machine has not answered that it holds the start): the clone goes on, its agent shows in its machine's list, and a start
  in a new tab leaves that tab empty.
- **Bound per screen:** a screen follows at most **19** clone tiles at once (3 running and 16 waiting is the most one
  machine takes). A tile past it shows `Cloning owner/name` with no numbers, and its Cancel still works; it is followed
  as soon as another tile ends.

**The phone** shows the same entry in the tab, in its own style: in Find, with the tab's chip picked, a row at the
tile's place among the tab's harnesses. Line 1 is the tile's line (`Cloning owner/big-repo`, `Waiting to clone …`,
`Starting Claude Code`), line 2 the numbers (`48% · 1.3 GB · 2m left`) over a thin bar, and `Cancel` at the end of line
1. It follows the clone only while the row is drawn, the watch's hold and rate as on a Desktop, at most 19 at once: a
row past them shows its line alone, its Cancel still works, and it is followed once one of the 19 ends.
Cancel sends `project_clone_cancel` and the row goes once the start says cancelled (`clone.remove`). Once its agent
exists the row is that agent's row, at the same place (the phone writes the fill if it learns it first). A failed
start shows its line whole, on up to 3 lines, with `Close`, which takes the entry off the desk; `missing` and
`unconfirmed` are such lines. While its machine is offline, or has not answered a Cancel, the row offers `Close` in place
of `Cancel`. An agent made and then gone, or one the phone cannot place, is such a line too: `This harness started but is no longer available.`

**No Retry and no Choose folder on the phone.** A start on the phone is its New page, with its own form and receipt
(`AgentCreationAttempt`); a Retry from the row would be a second way to start a harness there, with none of that form's
checks. The failure line says what to do, Retry is on every Desktop, and New on the phone starts it again. Choose folder
opens the Desktop's New Harness on a folder, which the phone's New page has no place for.

**On the person's other computers (AGENTS.md 14).** The tile is the same on every computer that shows the tab, and the
phone: its line, its numbers and Cancel, and the agent in its place once made. Each screen keeps its own view: only the
screen that pressed Start opens the tile and brings it to front, and focus never moves elsewhere. What cannot be the
same:
- **Choose folder** is on the Desktop only (the phone has no folder step).
- **Retry** is on Desktops only (above).
- **Without the desk** (signed out, or a daemon or backend too old for it) the tile is this window's for the run: the
  clone and the start go on, and after a restart the agent shows in the machine's list, not in a tile.
- **A computer that is off** cannot show it; it gets the tile, or the agent in its place, when it next reads the desk.
  When it is the one that clones, the tile stays on the others with its last numbers, until it answers or the tile is
  closed by hand (above).

### Removing the Desktop's own clone

In the same PR:
- Delete `desktop/lib/core/repository_clone.dart` and its test.
- Delete `widgets/clone_repository_dialog.dart` and its test, and the Swarm project dialog's Clone button
  (`swarm_dialogs.dart:113-128`, `:198`): the Swarm is unmaintained, and this is the change its build needs.
- Remove `prepareLocal`'s repository branch with its `createClone` and `onClonedVia` (`project_folder.dart:213-243`).
- Remove from `app_state.dart` `rememberClonedVia`, `_clonedViaFolders` and the local clone in
  `_createAgentWithReceipt` (`:15736-15812`). A repository source now goes to this computer's daemon as
  `projectSource: 'remote'`; a new or worktree source keeps its local preparation.
- `RepositoryCloneException`, used by worktrees and folders too, moves to `project_folder.dart` as
  `ProjectFolderException`, and `github_repository.dart` is imported where the re-export served. `SshHosts` stays: New
  Harness reads pasted aliases with it (`new_harness.dart:3622`).

## Bounds (docs/feature-design-rules.md, tech limits)

| What | Bound |
| --- | --- |
| Ways probed | ≤ 5 (2 + `MAX_CLONE_ALIASES` 3), 15 s each; a timeout ends the probe |
| Clones at once / waiting, per machine | 3 / 16; past that `CLONE_BUSY` |
| Stall | 2 min with no stderr and no pack growth (unchanged) |
| Watch | held ≤ 20 s; ≤ 1 answer/s per clone; ≤ 16 watches per connection; an answer < 512 B |
| Diagnostic kept | 8 KB of stderr per clone (unchanged); probe stdout ≤ 64 KB, discarded |
| Ended clone kept for watchers | 60 s |
| Cancel | kill and `close` waited ≤ 10 s, then the run's end ≤ 10 s; the staging removed by that end |
| Clone tiles | on the desk, within its 128 tiles per tab (`deskMaxPanes`), agents and clones together |
| Clone tiles followed per screen | ≤ 19 (a Desktop or the phone); past that a tile shows its line with no numbers |
| A desk clone entry | `creationId` 16-96 of `[A-Za-z0-9_-]`, `repository` `owner/name` (≤ 140), `engine` ≤ 64, about 300 B |

- Hot paths: none. No terminal I/O, connection or rendering path changes. The bar repaints only on a new answer (≤ 1/s).
- An idle daemon does no work: no timer runs with no clone. A running clone keeps today's one pack look every 5 s.
- Desktop at rest: unchanged. A tile that is waiting or done draws nothing that animates.

## Design (docs/feature-design-rules.md)

1. **Growth.** Records and what deletes each:

   | Record | Created | Updated | Ends | Lost (crash) | Deleted |
   | --- | --- | --- | --- | --- | --- |
   | Workspaces clone record (memory) | first `prepareFolder` for a destination | each progress line, ≤ 1/s | done, failed, cancelled | edge host restart (the create fails `SERVICE_UNAVAILABLE`) | 60 s after it ends |
   | Staging folder + `owner.json` | clone start | git writes it | renamed into place, or removed | left on disk | the next workspaces start (step 8) |
   | Desk clone entry (`tab.clones`) | its machine holds the start (`clone.add`) | Retry (new `creationId`), a move (`clone.move`) | the agent fills it (`clone.remove` + `pane.add`), Cancel, ×, Choose folder, phone's Close | kept on the desk; every screen follows it again | `clone.remove`, or with its tab (`tab.close`) |
   | Creation receipt (exists) | `agent_create` | as today | as today | as today | as today |

2. **Concurrency.** The registry is keyed by destination, so one clone runs per destination. Only workspaces write it,
   in one process. Joining, cancel and the rename run in one turn of the registry. A create that joins and one that
   cancels: cancel wins, and both are answered `CLONE_CANCELLED`. Retry is a new `creationId`, so the receipt never
   runs one start twice. A double `Cancel` finds no clone and answers `cancelled: false`.
3. **Read cost.**
   - A watch answer is < 512 B, at most 1/s per clone.
   - At the bound (19 clones, 16 watches per connection) one window receives ≤ 16 answers/s, about 8 KB/s.
   - Nothing is read from a database.
   - A clone's end reaches its watchers as `done`, `failed` or `cancelled`. After 60 s, `clone: null` sends them to
     `agent_create_status`.
   - Tests assert the rate and the size.
   - Beside each create, `agent_create_status` is asked until the machine holds the start: usually once, at most 6 times
     in the create's 20 s.
   - The desk: an entry is about 300 B. Start is one write, once its machine holds it, each Retry one, each move one (and
     at most one more to settle moves made on two screens at once), and its end at most one per screen following it. Each write that changes
     the desk is a `desk_changed` and one read per window, as any tab change; a window that only follows the desk writes
     nothing. At the bound (128 tiles a tab, all clones) a tab is
     about 38 KB, within the 2 MiB write bound (`deskWriteMaxBytes`). Each screen's follows are its own: 19 at most.
4. **Scale.** At 10x (30 tiles cloning at once on one machine), 3 run and 16 wait; the rest are refused in words.
   - Warned first by the counts `clone_waited` and `clone_busy` (Measures), and by the 5-minute duration buckets.
   - Measured on a thin slice: three clones of lampOS (576 MB pack) at once on the Mac Studio. Record each clone's time
     and the edge host's RSS, against one clone alone.
5. **Compatibility.**
   - A new Desktop with an older CLI: the create works. The watch answers `UNSUPPORTED`, and the tile shows the clone
     with no numbers and no Cancel, following `agent_create_status` every 10 s.
   - This computer's CLI may be older than its Desktop too: its daemon already takes `projectSource: 'remote'`
     (launches.ts), so the create works there the same way, with no numbers and no Cancel until the CLI updates.
   - An older Desktop with a new CLI: nothing changes for it. It sends no watch, and its local clone is its own.
   - An older phone: unchanged.
   - **The desk's new `clones` list**, every reader from a search of `/api/desk`, `parseTabs` and `DeskTab`:
     - backend `routes/desk.ts` (served, written) and `lib/agentMessages.ts` (`parseTabs`, reads `panes` only):
       clones served and kept; Agent Messages unchanged.
     - the daemon's `lib/openTabProtection.ts` (reads `panes` only; a clone tile has no session to protect):
       unchanged, no core change.
     - the daemon's gateway (`gateway/accountRoutes.ts`) forwards the desk whole: unchanged.
     - an older Desktop or phone: `DeskTab.fromJson` reads the fields it knows and ignores `clones`. It never writes a
       tab whole (a `seed` is only for tabs the desk lacks), so it keeps the entry and the tab. It shows no tile; its
       `pane.add` index counts agents, as `panes` still does. Held by a test on the backend's ops.
     - this Desktop and phone: `DeskTab.clones`, read and written.
     - `tui/` (unmaintained) reads the desk with serde and ignores unknown fields.
   - Readers of the new codes (`CLONE_CANCELLED`, `CLONE_UNREACHABLE`, `CLONE_BUSY`, `CLONE_DISK_FULL`), found by a
     search of `CLONE_FAILED` and `CLONE_TIMEOUT`:
     - `app_state.dart` `refusedBeforeLaunch` (`:15886`) and `_creationFailureMessage` (`:15490`);
     - `mobile/lib/state/app_state.dart:7370` creation failures;
     - `productUsageSignals.ts`'s `LAUNCH_ERROR_CODES` (`harness new` prints the detail, and reads no code);
     - the backend's copy of the contract.

     An unknown code reads as `other`, as today.
6. **Migration and rollback.** The desk's document (`desks.tabs`, a JSON field) gains an optional `clones` list on a tab: no
   database migration, no existing row changes. A rolled-back CLI answers the watch `UNSUPPORTED` (as 5).
   - Order: the backend first (it must take `clone.add` and serve `clones`), then the CLI, then the Desktop and phone.
     A new Desktop on an older backend: its write with `clone.add` (or a `seed` whose tab holds a clone) is refused 400
     (the schema is strict). Every clone op leaves the queue, `clone.move` and `clone.remove` too, and the clones of a
     seeded tab (`_deskQueueWithoutClones`), so the ops beside them go through in the next write. The tile stays this
     window's for the run, as without the desk. `clone.move` ships with `clone.add`, so no backend has one without the
     other.
   - Rolling the backend back: an older backend reads a stored tab with `clones` as a tab it cannot read whole
     (`UnreadTab`): it serves it to no app and keeps it as stored through every write, as it does for any later
     backend's field today. So for that time the tab is hidden, never lost; rolled forward, it is back with its
     panes. A clone tile lives minutes, so few tabs hold one at any moment.
   - Rolling the Desktop or phone back: they ignore `clones` (5), and the tile shows on newer screens only.
   - No production data is read or changed; the anomaly check is a count of desks whose tabs hold `clones`, after
     the deploy (read-only).
7. **Audience.**
   - The watch and cancel are owner only, enforced by the daemon (`asker.owner`). They are sealed over the relay (E2EE
     lists).
   - The watch carries `owner/name` and numbers, never the URL, an alias or git's words. A failure's detail is the
     create's own, through `plain()`.
   - The desk entry holds `owner/name`, the engine and the start's id, never the URL, an alias or the task. The desk
     already holds names of this kind (tab names, which a window derives from projects and agents); it is the
     account's own document, served only to its owner (`req.user.sub`), as every tab is. The desk's log line stays
     counts only (`desk write dropped what is over the cap`: a clone over the cap counts as a pane).
   - A guest's start is no desk entry of the owner's: the desk is the account's, and the tile of a start on another
     person's shared machine is on the starting account's desk only.
   - Logs and measures: below. Nothing reaches an agent's terminal.
   - Shares: a guest gets `OWNER_REQUIRED`.
   - A rolled-back release shows nothing new.
8. **Identity.**
   - The clone runs as the daemon's user, with that computer's git credentials and SSH keys: the machine owner's own
     start, as today (`cloneFallback`).
   - A guest's start keeps `cloneFallback: false` (one way, no alias), and its tile gets no progress.
   - When no credential works, the failure is `No access`. There is no fallback to another account but the owner's own
     aliases.
9. **Failure.** Each failure's line is in the table above; the person sees it in the tile, with Retry and Choose
   folder.
   - Workspaces restart mid-clone: the create fails `SERVICE_UNAVAILABLE`; the staging is removed at the next start.
   - The machine goes offline: the tile keeps its last numbers under the machine's offline header, and watches again
     when it is back. × and the phone's Close take it off the desk.
   - The core restarts mid-clone (an update does): the clone runs on in workspaces, and the start is `unconfirmed` for
     good. The tile shows the clone to its end, then `Lost track of this start on Mac Studio. It may be running there.`
     with Retry (the phone: Close).
   - The machine has no record of the start: `This start is no longer on Mac Studio.`, the same way.
   - The Desktop quits: the clone and the start go on (receipt); the tile is restored.
   - Every failure is counted by kind.
10. **Platforms.** macOS, Linux and Windows; see Platforms.

## Measures

Fixed names in `lib/productUsageContract.ts` and the backend's copy, counted by workspaces through `core.count`. The
workspaces process wires `count` as `agentBrowserProcess.ts:99` does. There is no URL, repository, alias, path or git
text in any of them.

- `clone_started`, `clone_ok`, `clone_failed`, `clone_cancelled`
- `clone_ok_under_1m`, `clone_ok_1m_to_5m`, `clone_ok_5m_to_15m`, `clone_ok_over_15m`
- `clone_failed_<kind>`: `access`, `host_key`, `unreachable`, `stalled`, `git_missing`, `exists`, `disk_full`, `busy`,
  `other`
- `clone_via_https`, `clone_via_ssh`, `clone_via_alias` (the way that answered)
- `clone_waited` (it queued), `clone_joined` (it shared another start's clone)

Logs:
- One line per clone end: `[project] clone ok over ssh in 3m` / `clone failed: ProjectFolderError CLONE_TIMEOUT`. The
  error's kind only (`errorKind`), never its words.
- `logAttempt` drops `owner/name` and the alias's name. It keeps `over https|ssh|ssh alias`.

## Platforms

- **macOS, Linux:** a group is `detached: true`, killed by `-pid` SIGKILL. The marker's start time is read from `ps -o
  lstart= -p <pid>`. Paths are POSIX.
- **Windows:** no process groups. The tree is killed with `taskkill /pid <pid> /T /F` (`stopTree`), so git's
  `remote-https` and `index-pack` children go with it. Cleanup after a crash checks the pid's image is `git.exe` and its
  start time matches before `taskkill`: a reused pid is never killed. `core.longpaths=true`. The rename is retried on
  `EPERM` and `EBUSY` (step 6). The projects root may be on another drive than `%TEMP%`; the staging is inside the root,
  so the rename never crosses volumes.
- Tested where it runs: the daemon specs on all three in PR CI, with `.real` specs for the kill per platform. The
  Flutter click-through on macOS, Linux and Windows. A real large clone on macOS (Mac Studio) and Windows (Dell, or the
  UTM VM).

## Tests

- **The red test** (committed, `desktop/test/clone_pane_test.dart`): a machine that holds the clone's `agent_create`.
  Start must close New Harness at once and open a tile with `Cloning owner/big-repo` and `Cancel`, and the other pane
  must take a click and a key meanwhile. On main the dialog stays, its Start disabled.
- **The Flutter click-through**, extending that file, on a remote machine and this computer:
  - Use another tab while the clone runs.
  - Watch the numbers move; `Cancel` stops it and the tile closes.
  - A refusal shows its line; `Retry` sends a new `agent_create` and fills the same tile. On a Desktop without the
    start's choices it opens New Harness on the repository and agent.
  - `Choose folder` opens New Harness on Local folder.
  - `done` puts the agent in the same tile id.
  - A restart restores the tile from the desk.
  - An `UNSUPPORTED` watch shows no numbers and no Cancel.
- **The daemon** (`gitProjectFolder.spec.ts`, `workspaces.spec.ts`, `workspacesProcess.spec.ts`), with a fake `git`
  script:
  - progress lines become phases, numbers and `secondsLeft`;
  - a stall stops at the window (small `stallMs`);
  - the probe: a refusal moves on, a hang stops at its deadline with `CLONE_UNREACHABLE`, at most 5 ways, one clone;
  - Cancel kills a fake git that spawned a child, both gone (`.real` spec per platform), and the staging is removed;
  - the 4th clone waits and the 20th is refused;
  - two starts share one clone;
  - crash cleanup kills a live marked group and removes stagings;
  - owner-only and malformed requests;
  - the watch's hold, rate and size;
  - no URL in any log line or count.
- **End to end** (`cli/e2e/`, real daemon, a fake `git` on `PATH` that clones slowly): `agent_create` from a repository,
  `project_clone_watch` moves, `project_clone_cancel` kills the group, and the edge host killed mid-clone fails the
  create and leaves no staging after restart.
- **The desk** (backend `routes/desk.test.ts`; Desktop and phone `desk_clones_test.dart`): `clone.add`,
  `clone.move` and `clone.remove`, idempotent, a move of a clone that is gone included; the 128-tile cap counts clones; an older app's tab parse keeps the tab and ignores
  `clones`; a stored tab with `clones` read whole; a seed with them.
- **Two Desktops on one desk** (`desktop/test/clone_pane_desk_test.dart`, a fake machine and the test desk): A starts;
  B shows the tile in that tab without focus; B cancels and A's tile goes. Then a clone that finishes: both get the
  agent in the same tile. A move, of the clone or an agent beside it, shows on both and the writes stop; so do moves
  made on both at once. A tile the desk refuses or drops stays, written once. No `clone.add` before the machine holds
  the start, then exactly one; an answer asked before it ends nothing; a start that never arrived keeps its line and
  Retry; a Retry is one write; `missing` keeps the entry until it is closed; no answer changes nothing; a Desktop that
  joins again puts no old tile back; × with the machine offline, or never answering, takes the tile off both; a
  connection that drops during a Cancel leaves it; × while the agent waits for the desk takes the tile, not the agent. A
  Desktop that wakes and hears the start's end before it reads the desk closes no tab and puts no moved agent back; an
  agent added while a clone's write is out is sent once, on an older backend too.
- **Desktops and the phone at random** (`desktop/test/clone_pane_desk_random_test.dart`): two and three Desktops and the
  phone's writes on one desk, every request, read and write answered in a random order, some lost, on fixed seeds (those
  that failed before included). Then the writes stop, every Desktop shows the desk in its order, no agent is lost or
  doubled, and no window closed a tab nobody closed there.
- **The follow** (`desktop/test/clone_pane_follow_test.dart`): the status beside the create and its gaps, and beside the
  watch when neither was answered; `unconfirmed` while the clone runs, at each of its ends, and with none.
- **The phone** (`mobile/test/clone_row_test.dart`): the tab in Find shows the clone's row with its numbers; Cancel
  stops it; the row becomes the agent's once made, and an agent moved meanwhile is not put back. A failed row's whole line at 390 points, with Close; 21 clones, 19
  followed, Cancel on the others. `missing` and `unconfirmed` end in their lines and stay until Close; Close while the
  machine is offline, unknown to the phone, or silent after a Cancel; Cancel again after a dropped connection.
- **Gallery:** a `clone-pane` section in `test/elements_gallery_test.dart` (receiving, waiting and failed, light and
  dark), and the design doc's section in the same PR.

## Open questions for the leader

1. **The core's 60-minute backstop** (`PREPARE_FOLDER_MS`, `workspacesLink.ts:35`) cuts a clone that is still making
   progress after an hour. A queued clone's wait counts too. Raising it is one constant in the core. *Default:* raise it
   to 4 h, a backstop only; the stall watchdog stays the real limit.
2. **The tile's ×** while cloning. *Default:* × is Cancel, with no confirmation. A tile hidden while its clone goes on
   would start an agent nobody sees.
3. **The phone's New page** in this PR, or a follow-up item. *Default:* a follow-up item. The protocol and the E2EE
   entries land here, so the phone needs no CLI change. (The phone shows a tile that is on the desk in this PR: the
   leader's approval of rule 14's fix.)
4. **3 running and 16 waiting** per machine. *Default:* as written, revisited with `clone_waited` and `clone_busy`
   after a week.
