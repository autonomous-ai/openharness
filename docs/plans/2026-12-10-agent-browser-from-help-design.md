# Agent browser from its help: an agent readies and starts its own browser (#5080)

## Intent

An agent gets its browser running from `harness browser` alone. Its help, and every reply while the browser is not
ready, say what the browser needs and the exact commands that fix what is missing. No agent reads Harness's code to get
a browser, and no person presses a Start that says nothing.

Seen on 2026-12-10 on the Mac Studio (CLI 0.7.33). The person pressed Start on an agent's Browser and nothing showed.
An agent had to read `cli/src/services/agentBrowser/` to find the causes:
- Podman's machine had its default 2 GiB, and the browser needs 3 GiB (`podman_memory`).
- The help covers only a browser that is already on.
- The not-ready line gives no command.
- After the fix, the daemon kept answering `podman_memory` for up to 60 s (the cached availability).
- No log line told whether the Start had reached the daemon.

## Goals

- **The agent's own path.** An agent on macOS or Linux, with Podman at its 2 GB default, gets a running browser from
  `harness browser --help` and the replies alone.
- **Every not-ready reply names its fix,** as commands the agent can run.
- **A start or retry measures Podman again**, never reusing an answer cached before the fix.
- **The Desktop shows it.** Start shows Starting at once, and each refusal says its own reason.
- **Seen.** Each Start, Stop and refusal is logged by kind, and the image build's start, end and duration are logged.

## Non-goals

- Harness installs Podman or changes a Podman machine's settings. The agent does it from the help, and asks its person
  when a step needs an admin password. The Desktop's Install stays as it is: it is the person's path.
- Harness makes a Podman machine of its own for the agent's path. Podman runs one machine at a time, so it would stop
  the person's. The `harness` machine that today's setup makes when the person's own machine won't start
  (`setup.ts`) stays as it is; the fix lines name it where the browser runs on it (below).
- Windows. The browser does not run there yet, and the refusal stays as it is.

## Anti-goals (a failure even if it works)

- An agent stops or starts another agent's browser.
- The person's Stop is undone by the agent's next command.
- A command waits on an image build, or an agent's loop rebuilds the image again and again.
- The core gains a rule, a list or a request for this.
- A log line or a counter carries content, an address, a path, or an id beyond the agent's.

## Decided

1. **(Ken, the item)** The agent does it all, with no switch to turn on first: it may start and stop **its own**
   browser. This replaces decision 4 of `docs/superpowers/specs/2026-11-11-browser-from-chat-design.md` ("Only the
   person starts and stops the browser"). That decision, the help and the usage line change in this pull request, with
   Ken's word quoted.
2. **(Ken, the item)** Harness does not install Podman and does not change a Podman machine's settings.
3. **(Ken, the item)** The help and the replies carry what an agent needs.
4. **(PM)** The daemon decides which agent a command comes from (its pane), never an argument from the client.
5. **(PM)** The help tells the agent to run `podman ps` first, and to ask its person before `podman machine stop` when
   anything runs, since that stops their containers. A step that needs an admin password goes to the person.
6. **(PM)** `browser_limit` still caps the number of browsers. A command while the browser is being readied returns at
   once.
7. **(PM)** No new rule, list or request in `cli/src/core/`.
8. **(Leader01) The person's Stop holds.** After the person's Stop, the agent's commands do not start the browser
   until the person presses Start. The agent's own `harness browser stop` turns the browser off and holds nothing: its
   next command starts it again.
9. **(Leader01) Copy.** 3 GB is the minimum and 4 GB is advised (the check is 3 GiB, `MIN_MEMORY_BYTES`).
10. **(Leader01) Only fixable states retry.** A command on a failed browser retries, with a fresh measure, only for the
    states the agent can fix from the printed commands. The others wait for the person's Retry or Start, so a build
    never loops.
11. **(main, Leader01 agreed)** The agent's start and stop go through `agent_browser_run`. No new request name.
12. **(main, Leader01 agreed)** The ready line is typed for every start, the agent's too.
13. **(main, Leader01 agreed)** On macOS a stopped Podman machine is still started, as today. Its settings are never
    changed.
14. **(main, Leader01 agreed)** There are two new counters, `agent_browser_agent_started` and
    `agent_browser_agent_stopped`. The backend's list (`backend/src/types/productUsage.ts`) gains them in this same
    pull request; the CLI's copy matches it byte for byte. The release goes backend first, then the CLI.
15. **(Leader01, plan questions)**
    - The frame's `browser` gains `platform` too, sent to the person's own Desktops only.
    - On Linux, `podman_memory` has no command to give.
    - The agent's own stop answers its other running commands `STOPPED_BY_AGENT`.
    - `state_unreadable` and `podman_install_failed` have their own rows.
    - "No Podman" is proved in the service and Podman specs, not in the e2e.

## Approaches

- **Chosen: through `agent_browser_run`.** Any tool command on an off browser starts it, and `harness browser stop` is
  a `run` the service takes as a stop. The service proves the agent from its pane with the core's `agent_of_pane`, as
  every command does today. The core routes `agent_browser_run` already, so `cli/src/core/` does not change.
- **Not taken: new `agent_browser_agent_start` and `_stop` requests.** Two more names in the core's routing list
  (`AGENT_BROWSER_REQUESTS`, `core/api.ts`). The PM said such a change comes back to them first.
- **Not taken: `agent_browser_start` carrying a pane.** That request is the person's: sealed, relayed from another
  computer, and checked by `mayOpenBrowser`. A pane path on it would widen a remote request into an agent's path.

## What exists today (read 2026-12-10)

- **The CLI** (`cli/src/agentClient/browser.ts`) sends `agent_browser_run {pane, ancestors, command, args}` over the
  local socket. `start` and `stop` are usage errors (`START_STOP_USAGE`, `browserArgs.ts`). Not-ready states print one
  line from `NOT_READY` and refusals print one line from `REFUSED`; neither names a command.
- **The service** (`cli/src/services/agentBrowser.ts`) handles `run` this way:
  - It refuses a non-local asker.
  - It proves the pane (`paneAgent` → `core.agents.ofPane`) and refuses a guest's agent.
  - It answers `OFF` when there is no browser, and `NOT_READY` with the state when the browser is not ready.
  - It never starts one.
- **The person's Start** (`agent_browser_start {agentId}`):
  - It checks `mayOpenBrowser` and waits for catch-up (`followed`, up to 10 s).
  - It needs a live agent that is not a guest's.
  - It sets `on[agentId]` in `agent-browser.json` (`setOn`), counts `agent_browser_started`, then calls `startFor`.
  - A Start on a failed browser retries.
- **Availability.** `podman.available()` caches its answer for `AVAILABLE_CACHE_MS` (60 s). A retry and
  `agent_browser_available` both read the cache. Only `startMachine` and `useConnection` clear it, and a launch right
  after setup skips it.
- **The image.** `ensureImage` uses the current tag, or an older image while the new one builds. With no image at all,
  the start waits for the build, which has a 15 min bound. `launch` shows `setup/building` after 1 s. Only a failed
  build or prune is logged.
- **Logs.** Nothing is logged for an accepted Start, a Stop, or any refusal.
- **The Desktop** (`desktop/lib/browser/browser_panel.dart`):
  - Start has no Starting state of its own, so the panel shows off until the frame carries `browser` (up to ~10 s).
  - Every refusal but `UNSUPPORTED`, `NOT_ON_WINDOWS` and `NOT_OWNER` reads "Browser isn't available on <machine> right
    now".
- **The e2e fake Podman** (`cli/e2e/agentBrowser.e2e.ts` `writeFakePodman`) always answers healthy.

## Design

### On, off, and the person's hold

- **One `on` flag, as today.** The agent's start or the person's Start sets it. While it is set, the browser comes back
  whenever its agent runs.
- **A new `held` map in `agent-browser.json`.**
  - The person's Stop sets `held[agentId]`. The person's Start, and the agent's purge, clear it.
  - The agent's own stop clears `on` and leaves `held` as it is.
  - The map is read only on an agent's command while its browser is off.
- **The hold moves with the pane (main's call).** A move (decision 19 of the browser-from-chat design,
  `browsers.ts` `move`) takes `held` to the new agent with `on` and the entry, and clears it from the previous agent.
  Otherwise the new agent's first command would start the profile the person had just stopped.
- **Before this change.** No browser is held at the update: an agent whose person stopped it before then starts it with
  its next command. This is accepted; holds count from the first Stop after the update.

### The agent's commands (`agent_browser_run`)

In order:

1. A non-local asker, no proven pane, a guest's agent: as today (`LOCAL_ONLY`, `NO_AGENT`, `NOT_ALLOWED`). The agent is
   always the one the pane names. A test shows that an `agentId` in the payload is ignored, and that an agent cannot
   start or stop another agent's browser.
2. **`stop`.** The service turns the agent's browser off:
   - It clears `on`, ends the tool server and stops the container, the same way as the person's Stop.
   - It keeps the profile and the settings, leaves `held` as it is, and types no stop line.
   - It counts `agent_browser_agent_stopped` when it changed something, and answers `{ok: true}` even when the browser
     was off.
3. **Off and held.** It answers `{error: 'HELD'}`.
4. **Off and not held.** The service starts the browser:
   - The start is the person's Start with the agent's own checks: catch-up, the agent live here, not a guest's.
   - It sets `on`, counts `agent_browser_agent_started`, then calls `startFor`.
   - It answers with the measure's outcome (below): a failed state with its fix, or `starting`. The command waits for
     the measure only, never for the machine's start, the image build or the container.
5. **Failed, with a state the agent can fix.** The service retries with a fresh measure and answers the new state, as
   in 4: `needs_setup`, `podman_manual`, `podman_install_failed`, `podman_old`, `podman_memory`, `podman_down`,
   `browser_limit`. An agent's retry never runs setup, so it never installs Podman or makes a machine.
6. **Failed, with any other state.** It answers the state, and does not retry: `image_failed`, `profile_unwritable`,
   `proxy_failed`, `device_failed`, `state_unreadable`, `browser_stopped`.
7. **Ready.** The tool runs, as today.

A command while the browser is `starting` or `setup` answers its state and step, as today, at once.

### A start or retry measures again

`podman.available({fresh: true})` drops the cached answer. These use it:
- every start that follows a failure: the person's Retry, the person's Start on a failed browser, and the agent's
  retry above;
- the agent's start when the cached answer is a failure.

A first start with a cached `ready` answer keeps the cache, as today. Two starts at once still share one measure, since
the cache holds the promise.

**(Leader01) The agent's command waits for the measure, and only the measure.** The measure is `podman info`, and on
macOS when that fails, `podman machine list`. When Podman is ready, the measure also covers what the browser limit needs
(`podman ps` and the memory read), so a command over the limit reads `browser_limit` in one call (found by the e2e,
final review). It never covers the machine's start, the image build or the container. The command waits for it for up
to **10 s** (`MEASURE_WAIT_MS`):
- **The measure ends in time.** The command answers its outcome: a failed state with its fix in one call, or
  `starting` when Podman is ready, or when the machine is stopped and the start goes on to start it.
- **It does not end in time.** The command answers the step `checking Podman` and `Run this command again.` The
  measure goes on, and the next command reads its answer.

The command never hangs.
- **Typical: 0.2-0.4 s.** Measured on the Mac Studio, 2026-12-10, load 13, the machine running, 5 runs each:
  `podman info` took 0.14-0.34 s and `podman machine list` took 0.03-0.04 s.
- **Worst: about 35 s of measuring.** That is `podman info`'s 5 s limit (`INFO_TIMEOUT_MS`), then `machine list`'s 30 s
  (`RUN_TIMEOUT_MS`). The command stops waiting at 10 s.
- **Not measured: a stopped machine and a missing Podman.** They need a stopped machine, which is never done to the
  person's Podman. The fake Podman's specs cover them, including a measure that passes the 10 s.
- **The CLI's wait** for any command that may start the browser grows to `MEASURE_WAIT_MS` plus the service's margin
  (`DEFAULT_WAIT_MS` today: 35 s, which already covers it).

### What the agent reads (CLI)

**Help.** `harness browser --help` gains "Before the first start" and changes its first line. Lines starting `- ` show
only for that platform. Roughly:

```
Your browser: a Chrome your person can also see and use. Any command starts it when it is off;
harness browser stop turns it off. If your person stopped it, ask them to start it.
Before the first start:
  Podman 4.6 or newer.
- macOS: install it with `brew install podman` (or the installer from podman.io), then
  `podman machine init --memory 4096` and `podman machine start`.
- macOS: its machine needs 3 GB of memory, 4 GB advised. To give it more, run `podman ps` first: if anything runs,
  ask your person, since stopping the machine stops it. Then
  `podman machine stop && podman machine set --memory 4096 && podman machine start`.
- Linux: this needs an admin password: ask your person to run `sudo apt install podman` (or `sudo dnf install
  podman`) in their own terminal. Never ask for their password. If it gives no 4.6 or newer, ask your person.
  The first start builds the browser's image: about 3 minutes.
  harness browser navigate <url>   ...
```

**While it readies.** A command returns at once with the step, then `Run this command again.`:
- `starting Podman`
- `building the image (first time, about 3 min)`
- `starting`

**Not ready: each state's line and fix** (exit 1; the agent runs the fix, then the command again):

| State | Line |
|---|---|
| `podman_memory` | Podman's machine has less than 3 GB of memory; the browser needs 3 GB (4 GB advised). Run `podman ps`: if anything runs, ask your person first. Then: `podman machine stop && podman machine set --memory 4096 && podman machine start`, and run this again. |
| `needs_setup` (no Podman) | Podman isn't installed. macOS: `brew install podman && podman machine init --memory 4096 && podman machine start`. Linux: ask your person to run `sudo apt install podman` (or `dnf`) in their own terminal; never ask for their password. Then run this again. |
| `needs_setup` (no machine, macOS) | Podman has no machine. Run `podman machine init --memory 4096 && podman machine start`, then run this again. |
| `needs_setup` (machine won't start) | Podman's machine won't start. Run `podman machine start` and read its error; ask your person if it needs them. |
| `podman_manual` | Install Podman yourself: macOS `brew install podman`; Linux as `needs_setup` (the person runs `sudo`). Then run this again. |
| `podman_old` | Podman is older than 4.6. macOS: `brew upgrade podman` if Homebrew installed it, otherwise ask your person to install the newer one from podman.io. Linux: as `needs_setup`; if it gives no 4.6 or newer, ask your person. Then run this again. |
| `podman_down` | macOS: Podman's machine runs but isn't answering. Restarting it stops what runs on it: run `podman ps`; if anything runs, ask your person first. Then `podman machine stop <m> && podman machine start <m>` (a start on a running machine fails). Linux: `podman info` shows why. Then run this again. |
| `podman_memory` (Linux) | This computer has less than 3 GB for Podman; the browser can't run here. Ask your person. (no command) |
| `podman_install_failed` | As `podman_manual`. It retries like the fixable states, with a fresh measure, and an agent's retry never runs setup. |
| `state_unreadable` | Harness can't read its browser data. Ask your person. |
| `browser_limit` | Too many browsers run on this computer for its memory. Ask your person to stop one, then run this again. |
| `image_failed` | The browser's image didn't build. Ask your person to press Retry or Start in your Browser. |
| `profile_unwritable`, `proxy_failed`, `device_failed`, `browser_stopped` | Today's line, then "Ask your person to press Retry or Start in your Browser." The agent's own stop keeps such a failure until the person's Start, so a stop and a command never build again. |

**The machine the browser runs on (main's call).** On macOS, the service's `NOT_READY` reply carries `machine`, the name
of the Podman machine the browser uses. That is the person's default, or the `harness` machine today's setup made. Every
machine command names it (`podman machine set --memory 4096 <machine>`), so the agent never changes the wrong machine.
Changing Harness's own `harness` machine is the agent's to do, as the person's is: Harness itself still changes none.

The words above set the meaning. The exact copy and every command are checked on a real macOS and Linux Podman (Left
to the builder). The `needs_setup` cases come from the state's existing detail: no path, no machine, or a machine
that won't start.

**Refusals.**
- `HELD` reads "Your person stopped your browser. Ask them to start it: Browser in your chat." (exit 4).
- `OFF` is no longer answered to a command. The CLI keeps its line for an older daemon.
- `harness browser stop` prints `Browser stopped.` (exit 0). Its other commands that were running or waiting answer
  `STOPPED_BY_AGENT`, printed `Browser stopped.` (exit 4).
- `harness browser start` is a usage line: `Any command starts your browser: harness browser --help`.

### The Desktop

- **Start shows Starting at once.** A `_starting` flag, as Stop has `_stopping`, holds until the frame carries
  `browser` or the request fails.
- **Each refusal has its own line**, in the panel's refused line:
  - `NOT_RUNNING`: "<agent> isn't running"
  - `SERVICE_UNAVAILABLE`: "Browser didn't answer. Try again."
  - `NOT_ALLOWED`: "Browser isn't available for this agent"
  - `UNSUPPORTED`, `NOT_ON_WINDOWS` and `NOT_OWNER`: as today
  - a code it does not know: today's line
- **Steps and failures (main's call).** The panel has its own copy, written for the person, with the same facts and
  the same commands as the CLI (`podman ps` is said in words there). Each command is a `CommandRow` (mono, with copy),
  followed by "or ask the agent to do it" unless a command needs `sudo`, which an agent can't run. On Linux the panel
  shows the `sudo` install commands for the person. Install stays the button on that computer.
  - For a browser on another computer, an `On <computer>` line comes above its commands, so nobody pastes them into
    their own Podman; with no fix to show (an older daemon), it reads `Set up Browser on <computer> first`.
  - A refused line clears once the browser comes on.
  - The frame's `browser` gains three optional fields, read by the panel only: `cause`, for `needs_setup`'s three
    causes, `machine`, and `platform` (`darwin` or `linux`), which picks the commands.
  - The copy lives twice, in TypeScript and Dart. One vectors file
    (`cli/src/agentClient/__fixtures__/browser-fix-vectors.json`) pins the commands of both sides alike.
- **The design doc** (`desktop/design/desktop-design-system.md`, Agent Browser) and its gallery (`browser-pane`) gain
  the Starting state, a refused line, and a failed state with its fix, with their goldens.

### Seen: logs and measures

**Log lines** (`agent browser <agentId>: ...`, kinds only):
- `start by agent` / `start by person`
- `stop by agent` / `stop by person`
- `start refused <CODE>`
- `held`
- `retry by agent (<state>)`
- `image build started`, `image built in <s> s`, `image build failed after <s> s · <kind>`

The image tag is not logged.

**Counters** (the backend's list first):
- `agent_browser_agent_started`
- `agent_browser_agent_stopped`

The person's `agent_browser_started` and `agent_browser_stopped` stay as they are. Counters carry no id.

## Data (standard 5)

- **Stored.** `held: Record<agentId, true>` in `agent-browser.json`, beside `on`.
  - Written by the person's Stop and Start and by a purge; read on an agent's command while its browser is off.
  - The person's Stop decides "here" from the state file itself (an id it already holds) or the agent running here,
    never from a core answer: any other id writes nothing, and no answer never drops a hold.
  - Bounded by the agents of this computer.
  - It holds nothing but ids the file already holds and agents running here.
- **Concurrency.** The service's per-agent queue and the state file's update, as `on` today. An agent's start and the
  person's Stop at the same moment: whichever the queue takes last wins, and both read the same frame.
- **Compatibility.** An older daemon ignores `held` (the file is parsed as `Partial`). A rolled-back daemon lets the
  agent's commands answer `OFF` again, as today.
- **Exposed.** The frame's `browser` gains `cause` (one of three fixed words), `machine` (the Podman machine's name,
  which is the person's own name for it) and `platform`. The machine name never goes out through
  `agent_browser_available`, which answers any asker. It goes only to the person's own Desktops, as the frame does today. An older
  Desktop ignores all three.

## Security

- **Own browser only.** The agent is the pane's (`agent_of_pane` with the command's parents). `run` takes no agent id.
- **Guests' agents are refused** before anything starts.
- **The person keeps the last word.** Their Stop holds, and their Start lifts the hold.
- **The person's Podman stays theirs.** Harness never runs `podman machine set`, `init`, `rm` or an install from an
  agent's command. On macOS it starts a stopped machine, as today. The help sends anything that stops the machine, or
  needs a password, to the person.
- **Bounded.**
  - `browser_limit`, as today.
  - One start at a time per agent, through the queue.
  - A command returns at once while the browser readies.
  - Only fixable states retry, so an image build runs at most once per Start or Retry. The agent's own stop keeps a
    failure it can't fix until the person's Start, and a failed background build is not built again by an agent's
    start.
  - A loop of the agent's `stop` queues one removal.
- **Outside this item (noted).** Any process of the same user on this computer can send the person's own start and stop
  over the local socket, and the pane proof's parent pids come from the client. Such a process can run `podman`
  itself, so this item adds no reach; a fix takes the caller's pid from the socket, a core change.

## Failures

| Failure | Named | Who sees what |
|---|---|---|
| A command while the person's Stop holds | `HELD` | The agent: exit 4, ask your person |
| The state file can't be written at the agent's start or stop | its `PodmanError` name, as Start | The agent: exit 1, the state's line |
| The agent's start before catch-up | `SERVICE_UNAVAILABLE` | The agent: exit 1, `Browser didn't answer. Try again.` |
| Each not-ready state | its name | The agent: exit 1 and its fix. The person: the same in the panel |

## Testing

Red first, at the layer where each behavior lives:
- **CLI** (`cli/src/agentClient/browser.spec.ts`, `browserArgs.spec.ts`):
  - each state's fix line;
  - the readying steps with "Run this command again.";
  - `HELD`, and `stop` with its answer;
  - the help's "Before the first start" on macOS and Linux;
  - `start` as a usage line.
- **Service** (`cli/src/services/agentBrowser.spec.ts`):
  - the agent's start and stop, and its counters;
  - the hold: a person's Stop holds, a person's Start lifts it, the agent's stop doesn't hold;
  - another agent's browser is never touched, and a payload `agentId` is ignored;
  - a guest's agent is refused;
  - only fixable states retry;
  - a command never waits on the start, and waits for the measure at most 10 s, then answers `checking Podman`;
  - the log lines.
- **Podman** (`podman.spec.ts`): a fresh measure ignores the cache, and two at once share one.
- **Image** (`image.spec.ts`): the build's start, end and duration lines.
- **e2e** (`cli/e2e/agentBrowser.e2e.ts`):
  - The fake script gains modes for each not-ready state: memory 2 GiB, no machine, old, down, a failed build, the
    limit. "No Podman" is proved in the service and Podman specs only: without the fake on PATH, the daemon would find
    a real Podman. `podman machine set --memory` switches the memory mode, as the real fix would.
  - An agent runs only `harness browser --help`, the fix each reply names, and the command again, until it has a ready
    browser and a snapshot.
  - It never touches a real Podman.
- **Desktop** (`desktop/test/browser/browser_panel_test.dart`, a click-through): Start, then Starting at once, then
  each step, then ready; a refusal's own line; a failed state with its fix. The gallery's goldens change with it.
- **The real-Podman e2e** (`agentBrowserPodman.e2e.ts`, opt-in) updates its usage and help lines. Never run against the
  person's Podman machine.

## Platforms

macOS and Linux. Windows keeps its refusal; the CLI's Windows line does not change.

## What changes outside the feature

- `docs/superpowers/specs/2026-11-11-browser-from-chat-design.md`: decision 4, and the sections that say only the
  person starts and stops, now point here, with Ken's word quoted.
- `browserArgs.ts` (`START_STOP_USAGE`), its spec, and `agentBrowserPodman.e2e.ts`'s lines.
- `agentBrowser.ts`'s header comment ("A command never starts or stops a browser").
- `lib/productUsageContract.ts`: the two counters.

## Left to the builder

- The exact copy of each fix line, checked by running each command on real Podman, never on the person's machine.
  - Linux: on the Ubuntu VM, through Leader01 (one VM at a time).
  - macOS: on the MacBook Pro's `harness` machine, only if Ken says yes. Until then the fake e2e is the macOS proof.
- Telling apart `needs_setup`'s three causes. `podman.ts` knows them (`no path`, `no machine`, `ownMachine`).
- Where `fresh` is threaded: an argument on `available`, or a separate `measureNow`.
