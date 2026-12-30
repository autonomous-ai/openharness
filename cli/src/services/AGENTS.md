# Services

A service is a feature the core can run without. It may fail; the core may not. These rules are what
let several people build features at once without touching the core or each other.

## Adding a service

1. **Write `start<Name>(core: CoreApi, ports: CorePorts)` in `src/services/<name>.ts`.** Read the core
   only through `core` (`src/core/api.ts`). If `CoreApi` lacks something you need, add it to `CoreApi`
   in a separate, reviewed change; never import a core module, the registry, `cli.ts` or
   `backendSocket.ts`.
2. **If the apps call it, declare its requests and answer them from start.** Declare the frame types in
   `src/core/api.ts`, `export const <NAME>_REQUESTS = ['<name>_list', …] as const`, re-export them from
   your module, and return their handlers from start: `{ <name>_list: (payload, asker) => reply }`. The
   core routes them from that list alone, so a service in its own process is never loaded into the
   core's to learn them. A handler returns the reply (or a promise of it); the core routes the request
   to it, replies under the asker's request id, and never waits in line for it. Never add a case to
   `backendSocket.ts`'s switch or a slot to `BackendSocket`.
   - Trust `asker`, never the payload: `if (!asker.owner) return { error: 'OWNER_REQUIRED' }`.
   - While the service is off, its requests are answered `SERVICE_UNAVAILABLE`, never `UNSUPPORTED`
     (the apps read that as "update the CLI"). That is why the types are declared up front.
   - A handler that throws or rejects is answered `SERVICE_FAILED` and counts against the service.
   - A route of the daemon's local HTTP door is one such request too: its paths, the request it becomes (one
     `<name>_http` a service), how long it is waited for and what it answers while the service is down go in
     `SERVICE_HTTP_ROUTES` (`src/core/api.ts`); the core hands it on as it came, once the door let it in
     (`core/serviceRoutes.ts`), and the service answers `{ status, body }`, checking everything it carries
     (`lib/autonomous-device/localHttp.ts` shows how). Never a route in `hookServer.ts`. A route only the daemon's own
     socket may ask (`door: 'socket'`) reaches its service with `asker.door`, which no client of the local WebSocket has.
     A window's frame a service answers is one request too (`SERVICE_WS_FRAMES`, one `<name>_ws` a service): asked with
     `{ frame, payload }`, its answer sent back as the frame its route names. Never a frame sniffed in `localWsServer.ts`.
   - Work that belongs to the connection that asked (a limit on how many at once per connection, work to
     stop when the asker goes) is keyed by `asker.connection` and stops on `closed`, the handler's third
     argument: it is aborted when that connection closes, or when the core that routed it goes, wherever
     the service runs (`serviceHost.closeConnection`, `serviceLinks.closeConnection`, `process.ts`). A
     request held while an experiment's process starts is never sent once its connection has closed.
3. **If the core must call the service, give it a port.** Add `<Name>Port` and its fallbacks
   (`<NAME>_FALLBACKS`) to `src/core/api.ts`. A fallback is what the core does while the service is
   off or failing: `undefined` for nothing, a value, or `FAIL` to answer that one request
   `SERVICE_UNAVAILABLE`. The core only ever calls the port, never the service. Most features need no
   port: only the apps call them.
4. **Give it a process of its own** ([Running in its own process](#running-in-its-own-process)): every
   service runs outside the core's, the edge host for a light one. For the debugging switch
   (`HARNESSD_SERVICES=none`) and for Harness OS, which runs the core with no master, it also starts in
   `src/core/main.ts`, through the host, never directly:
   `serviceHost.serve('<name>', start<Name>, coreApi, <NAME>_REQUESTS)` for a service with no port, or
   `serviceHost.start('<name>', start<Name>, coreApi, <NAME>_FALLBACKS, <NAME>_REQUESTS)` for one with a
   port. The host leaves a service off when its start throws, guards every call and request, and
   switches it off after five failures in a minute.
5. **Test it to 100%** with `fakeCore()` (`src/testing/fakeCore.ts`); `npm run test:core` covers this
   folder, and every other file the core loads (`src/architecture.coreFiles.txt`). Prove failure isolation
   end to end with `HARNESSD_TEST_FAULTS=<name>` (its start fails),
   `<name>.<member>` (one port call fails) and `<name>.<request type>` (one request fails); see
   `e2e/services.e2e.ts`. The same names work in a service's own process, where `<name>.<event kind>`
   fails an event; `<name>.crash` and `<name>.leak` exist only there (`src/services/process.ts`).

`store.ts` (the Harness Store: no port, four requests) is the example to copy for a feature;
`search.ts` for a service the core also calls.

## Running in its own process

Every service runs in a process of its own, never in the core's: the core stays small and secure, in the
code and at run time ([Protect the core](../../AGENTS.md#protect-the-core)). One that can crash natively,
hang or leak costs only its process. A process per risk, not per feature (`SERVICE_HOSTS` in
`src/harnessd/services.ts`), so a light pure-JS service joins the edge host:

| Process | Services | Why its own | Started |
|---|---|---|---|
| `engine-claude`, `engine-codex` | history, live parsers, runtime profiles, screens, submission readings, model control, question navigation and Codex's app-server connection (`src/engines/worker/`) | engine behavior outside core; snapshots and revocable model- and question-control grants | on demand |
| `engine-others` | the other fourteen engines' history and last turns (`src/engines/others/`) | their transcript and store readers, `node:sqlite` and Amp's `threads export` out of the core; a read names its engine, and each engine's code loads on its first read | on demand |
| `search` | search | native `node:sqlite`, the index's memory | always |
| `viewers` | viewers, store | the viewer servers, the remote viewer streams and rendered surfaces, minutes-long installs | on demand |
| `edge` | workspaces, usage, monitor, projects, handoff, recaps, windowNames, shell, connectors, sharedMachines, agentCleanup, messages, osDevice, engineProbe, homeBridge, accounts, background | light pure-JS services: isolated from the core, not from each other | always |
| `gateway` | gateway | network, crypto and pure-JS WebRTC: the attack surface | on demand |
| `models` | models | grid's installs, downloads and commands | on demand |
| `devices` | devices, wifi | the dials' serial ports, the fleet's lane, the voice router's worker, the Wi-Fi device | on demand |
| `orchestrator` | orchestrator | an experiment | on demand |
| `sharing` | sharing | an experiment: Share | on demand |
| `memory` | memory | an experiment: Memories across machines | on demand |
| `router` | router | an experiment: where ⌘B sends a task, decided by Jev | on demand |
| `cloud` | cloud | an experiment: cloud agents (Fo, Devin Cloud, Cursor Cloud), harnesses on their makers' servers | on demand |
| `agentBrowser` | agentBrowser | Podman's calls and event stream, image builds, Podman's setup, whose Browser is on (its state file), and each viewer's stream of a browser's screen: its exec into the container, the viewer's VNC bytes, the credit and the pacing (`agentBrowserProcess.ts`, `core/agentBrowserLink.ts`; the core passes a stream on and holds it to the connection that opened it, `core/browserStreams.ts`) | on demand |

A fault in one of the edge host's services can cost the others in it, never the core. Every service in
`KNOWN_SERVICES` runs out of the core's process by default, unless `HARNESSD_SERVICES` names a subset, by
service (`search,usage`) or by process (`edge`). `HARNESSD_SERVICES=none` runs them all inside the core's
process (for debugging or a quick way back). The shell service runs in the edge host too.

The updater is not in `SERVICE_HOSTS`: the core neither routes to it nor runs it, and `HARNESSD_SERVICES` does
not turn it off. The master runs it (`UPDATER_HOST`, `src/services/updaterProcess.ts`) for the installed copy,
with updates on. It stages a new build and tells the master, which has the core hand over. A core under a
master too old to run it starts it beside itself, still in its own process (`src/core/updaterBeside.ts`).

- `src/harnessd/services.ts` runs it (`SERVICE_HOSTS`: each process, the services it hosts and its
  memory budget, one heartbeat for all of them). The core routes the requests it declared (its
  `<NAME>_REQUESTS`) to its process, and the same handlers answer them there.
- `src/serviceProcess.ts` starts it (`SERVICE_RUNNERS`, which must name every service in
  `KNOWN_SERVICES`): a process imports only the runners it is named (`__service workspaces,usage`), and
  a service whose start throws there is left off while the others in its process run. The core's
  in-process starts are in `inline.ts`, which the core loads only when a service runs in its process:
  a service in its own leaves the core's import closure (`src/architecture.spec.ts`). From a release,
  it runs on the lean bundle cli.js carries for the master and the services, built apart from the
  core's own entry (`src/harnessd/leanBundle.ts`, `src/leanCoreEntry.ts`), split so that a service
  loads its own code and nothing else: 61 to 77 MiB resident at idle (20 to 35 MiB physical
  footprint), against 118 to 131 (54 to 90) when each started on cli.js (2026-10-05). It is only an
  optimisation: the master starts a service from cli.js whenever the lean bundle cannot be used
  (`src/harnessd/leanServices.ts`), and the release script refuses one that does not load
  (`scripts/check-lean-bundle.mjs`).
- **What a service imports is what its process costs.** Import from small modules: one schema module
  pulled in for a constant brought zod to search and workspaces, 8 MiB each (`src/dsh/id.ts`). A
  failing import fails the service's start, loudly, and the master parks it. `src/leanEntry.spec.ts`
  holds each process to its own code, and the master, search, the updater and the edge host to no zod.
  It also keeps the native `node:sqlite` binding out of the edge host until a service there reads a store
  that opencode, kilo, hermes or devin keeps a conversation in. `lib/sqliteRead.ts` imports the binding
  (`lib/sqliteBuiltin.ts`) only at the first read, so import `sqliteReadAll` and never the binding itself.
- `src/services/process.ts` is the process's side: `hostServices` beats to the master and stops every
  service before the process exits; `runServiceProcess` is each service's own connection to the core,
  with the master's token, reconnecting after core restarts. `<host>.crash` and `<host>.leak`, or a
  service's own, crash or leak the whole process: it is one process.
- `src/core/serviceLinks.ts` is the core's side: it routes those requests to the process, answers
  `SERVICE_UNAVAILABLE` while it is down, and holds what the service must not miss. The Store's requests and
  the engine probe's (`waitsThroughRestart`) wait for their process to come back instead, bounded as a first
  start's wait is. One already in flight as the process goes is answered `SERVICE_UNAVAILABLE` all the same.
- `src/services/searchProcess.ts` is the example to copy. `e2e/serviceProcesses.e2e.ts` is the proof
  to copy: killed, hung (SIGSTOP), leaking, crashing on every start.
- A port the core calls asynchronously, answered when it is read, can be a request to the process: the
  monitor shows how (`src/services/monitorProcess.ts`, `src/core/monitorLink.ts`). The core asks with
  `serviceLinks.call`, under types only it sends (the port's member names, so a test's fault names the
  same member either way), and reads an answer that does not come as the port's fallbacks. A light
  service that reads the agents asks for them as each request starts (`service_query live` or
  `advertised`, `src/core/agentQueries.ts`; `src/services/processCoreApi.ts`). The change-agent handoff
  asks for each conversation fact as it needs it (`core.conversations`, `src/core/conversationQueries.ts`,
  `src/services/handoffProcess.ts`) and keeps no copy of the registry.
- A port the core calls in line (while it builds a frame, say) cannot wait on another process. The
  viewers show how (`src/services/viewersProcess.ts`, `src/core/viewersLink.ts`): the process tells
  the core its answers whenever they change (a `service_query` kind the core answers), the core keeps
  the last ones and its port answers from them, or from the fallbacks before it has heard any. The
  process asks the core for everything it should hold each time it connects, which a restarted
  process needs anyway. `e2e/viewersProcess.e2e.ts` proves it with a real harness agent's viewer.
- Both at once, and a service that asks the core for what only the core holds: models
  (`src/services/modelsProcess.ts`, `src/core/modelsLink.ts`). What a frame and a keystroke read (an
  agent's grid note, whether its grid sleeps) is told to the core as a glance at every grid whenever it
  changes; grid's set-up and where an agent on a grid model sends its inference are asked when needed, each
  with a wait long enough for what it does (`LONG_ANSWERS` in `src/core/api.ts`: the half minute any other
  answer gets would cut a grid install short). Models asks the core for the sign-in each time it needs it,
  and work that belongs to one connection's request (a Grid harness's command) is keyed by the connection
  and request id the core gives every request (`Asker`). `e2e/serviceProcesses.e2e.ts` proves it: a create
  on a grid model while models is killed answers GRID_UNAVAILABLE, and every agent works on.
- A service that acts on what happens to agents follows them (`CoreApi.agents.follow`, `core/agentLife.ts`; in its own
  process `services/followLink.ts`, which asks `follow_agents` each time it connects): it is told every live agent at
  once, then each look at one (once a run, or every look with `each`, only agents whose row has the fields in `having`),
  its end, a stop a person or an agent made, a purge with every conversation it had, and a new agent in the pane one
  ended in (decision 19). The core names no follower. What one in its own process must not miss while it is down (a stop,
  a purge, a pane taken) is held for it when its process says it hears that kind (`hears` in `SERVICE_HOSTS`); a run and
  an end its catch-up finds again. The viewers' attach and detach, the agent cleanup's stops, search's purges and the
  agent browser all hear agents this way.
- Workspaces (`src/services/workspacesProcess.ts`, `src/core/workspacesLink.ts`) run the git the core runs none of:
  the folder a create asks for (a clone, a worktree, a branch) and a purge's worktree, reviewed and removed. The core
  asks each with a deadline and checks the answer's shape; a process says it makes folders each time it connects
  (`folders`), and until one does, a create that needs git is held and a purge's worktree is unavailable. A removal is
  never held or replayed, and is asked again before the purge's first step that changes anything. Branch naming is a
  command, said again on each pass, so nothing is kept for it. `e2e/workspacesFolders.e2e.ts` and
  `e2e/workspacesProcess.e2e.ts` prove it.
- A service that is transport rather than requests: the gateway (src/gateway/gatewayProcess.ts,
  src/core/gatewayLink.ts) carries every remote client's traffic, so it tells the core without asking
  (`service_notice`) and carries terminal bytes as binary frames on its link. The core drops what would
  pile up on a gateway that reads nothing, and the gateway gone is the relay gone: every remote client
  with it, never a window on this computer. `e2e/gatewayProcess.e2e.ts` proves it, with a phone.
- The shell service (`shellProcess.ts`) owns validation, setup replies and durable creation receipts in
  the edge host. It asks the core to launch literal argv or read live terminal identity through
  `core.terminals` (`core/shellQueries.ts`). A lost launch reply leaves an unconfirmed receipt and is
  never retried as a new launch. `e2e/shell.e2e.ts` keeps an attached terminal working across an edge crash.
- The gateway owns account/backend HTTP and the single writer of `machines.json` (`gateway/accountHttp.ts`), and the
  account's routes of the door: the desk, the usage reports and choice, the Store's ratings and reviews, the phone's sign-in
  code (`gateway/accountRoutes.ts`), and the keys' (`harness pair`, `group`, `devices`, …, `gateway/keyRoutes.ts`).
  The core retains its reported list for stale replies during a restart, bound to the current account.
  The Store prepares bundled harnesses before reporting `prepared`; package agents wait held until
  preparation is available, after the core reports ready. The lean bundle shares one asset file, loaded by the Store and never by the core.
- A service that writes turns into agents (Agent Messages' typed messages, the orchestrator's guidance) delivers
  each under an id of its own through `core.turns.deliver`, hears what became of it through `onDelivery`, and
  takes one back with `cancelDelivery` (core/deliveries.ts). In its own process `services/turnsLink.ts`
  asks the core over its link, in order, and hears only its own deliveries; the core lets a process deliver
  only when `TURN_DELIVERERS` (`src/core/api.ts`) names it: the experiments (below), Agent Messages, the agent
  browser and the devices, for a Needs you card's words to a Harness pane.
- A service that graduates from an experiment keeps the same questions to the core and is answered by a link of its
  own, for what it uses alone, never by the experiments' hooks: Agent Messages in the edge host
  (`src/core/messagesLink.ts`, `MESSAGES_QUERIES` in `src/core/api.ts`) is shown the agents, told how this daemon is
  reached and whether it is signed in, calls the backend only through `MESSAGES_BACKEND_ROUTES` (the account's tabs, and shared tabs' shares, rosters,
  invitations, members and moves), sends the windows its log's change notice and nothing else, and hears
  `desk_changed` and `machines_changed`. It holds no credential: the core signs each backend call, and the gateway signs and seals shared
  tabs' rosters and frames (`core.account.tabKey`, asked as `tab_key`) and holds their sockets (`tab_relay`).
  `account` reads the account signed in here, and `observers` tells the core that a roster changed, which it hands to
  Share, so that a removed member stops watching at once. A core from before `account` answers `UNKNOWN_QUERY`, and
  shared tabs are then unavailable while the rest runs. Between the owner's computers it answers `tab_pub`, `tab_pin`,
  `tab_pin_changed` and `tab_keychange` (`src/messages/service.ts`), only from another computer of the same account.
  It never creates an agent, stops a turn or
  watches a terminal. Off for the account (Settings ▸ Experimental, off by default), or signed out, it runs no
  timer: the core wakes it when its copy of the switch changes (`MessagesPort.settingsChanged`, from
  `createAgentSettingsSync` in `src/core/experiments.ts`), so does a watch on the setting's file when there is one
  (`src/messages/settingWatch.ts`), and so does a core it reconnects to signed in.
- A service that drives hardware: the devices (src/services/devicesProcess.ts, src/core/devicesLink.ts).
  The dial reads a dozen facts in line while it builds each frame, so the process keeps a copy of what it
  reads (this computer's agents, its name, the sign-in, whether a window is there), asked of the core as
  the dial's tick or ⌘K builds a list; the core keeps what the windows said and says it again each time
  the process connects, and a dial attaching is shown the open questions and the working tiles. Inside,
  one device failing is that device's alone: its session's faults and a flood on its port drop it, and
  its port is looked at again later (src/cable/cableFleet.ts). `e2e/devicesProcess.e2e.ts` proves it,
  with fake dials on pseudo-terminals. An app the dial reaches an outside agent through is one adapter file
  under src/cable/hosts/ (`adapter.ts` has the interface), named once in src/services/devices.ts in the order
  its panes are asked for; `observed.ts` and `open.ts` hold no rule about any app. An app's own reads (its
  focused pane, its tab order) live in its adapter's file and are named once in src/services/devices.ts;
  `observed.ts` finds an agent by a pane and names no app. An app that lists its own
  agents is one source file beside its adapter under src/cable/hosts/, named once in src/services/devices.ts;
  a program with no pane to bring forward is a source with no adapter (opencode);
  a hooked copy and a listed copy of one agent are one row (src/cable/hosts/registry.ts). Claude Code's mod and
  `codex queue` are not adapters: they are the source's routes at the agent's own layer, asked before any pane.
  The Wi-Fi device runs beside them on a link of its own
  (src/services/wifiProcess.ts, src/core/wifiLink.ts): its sessions are the gateway's, so the core hands
  their requests on in order and checks where each answer goes, and keeps what it reads in line of the
  service (who said hello, which transcripts and streams it follows, the focus revision) from what the
  service tells it (src/core/wifi.ts). `e2e/wifiDevice.e2e.ts` proves it, with a fake device on the relay.
  Their process runs only once there is a device (`onDemand`, asked for since protocol 4): a dial's port in
  /dev, a paired Wi-Fi device or its session, or a request for them (src/core/devicesWake.ts);
  what a Wi-Fi device sends while it starts is held by the core. `e2e/devicesOnDemand.e2e.ts` proves it.
  The mod's inbox poll reaches the devices as a request with a deadline (src/core/deviceHookCalls.ts).
  The core asks only while a dial watches, so a poll never starts their process. Until one does, the core holds
  the poll itself, 25 s at most, and a dial that starts watching ends it with nothing, so the mod asks again at
  once and that poll reaches the devices; a client that goes first is told as a notice. What a local tool tells
  the devices (first the app in front, from `harness hardware watch`, which also tells `lock` and `unlock`, as the
  Desktop does) goes to their own listener
  (src/services/devicesListener.ts), never through the core: a new message is a handler registered there by its
  type, with its own body and rate limits, beside `front`, `tab`, `wrote`, Harness Device's answer to a spoken text
  or its Enter sent on the `tabs` stream, `thread`, the title of the ChatGPT app's window, the mod's `attach`, the session the Claude app shows, `notice`, an agent's line
  from `harness device notify`, `noticeList` and `noticeDone`, its `--list` and `--done`, which name the caller's own
  cards alone, `notify`,
  the Notifications setting, `orcaFront`, the terminals of the worktree on Orca's screen from Orca's Harness
  Device plugin, taken only while its `dial` stream is open (src/services/devices.ts), and `harness eye`'s `eyeAsk`,
  a stream keyed by the command's id (at most 6) that waits in the Eye's line for its photo or sound, and `eyeShow`, its
  line on the Eye's screen, both the Eye's module's (src/cable/eye/eye.ts), made only where there is a listener, and
  its port opened only once the listener has. What
  the windows on this computer see of the Eye (its state and Activity: who asked, their lab, when, the outcome) is
  `eye` in the dial's status, `dial_status.eye`, from the first hello on; never in the device list
  (`harness_devices_list`, `harness_devices_changed`), which the owner's other computers and the phone read, nor a
  revision of it. The listener runs on every
  platform, on Windows over its pipe. Only where the devices run inside the core with no listener (Harness OS) does
  `harness device notify` answer `no dial` and the dial's status carry no Notifications setting, which nothing could
  change: a known gap. A handler of a second kind holds a stream open,
  one of its type across every connection (a keyed type keeps one per key up to its limit, a new key past it
  answered 409), and is told when the stream can take a line (`onWritable`) and why it
  ended (`StreamEnd`): on `tabs` the devices tell the watch which terminal tab to select and, only on a stream
  opened with `writes` (a watch Harness Device told `{"writes":true}` on its stdin), send a person's words and their
  Enter, each answered by the watch's `wrote`; on `dial` (`dialStream`),
  opened with `standby` so it never takes the stream from another Orca, they tell Orca's Harness Device plugin
  (plugins/harness-device-orca) whether a dial is attached and which agent it shows, and its end drops what
  `orcaFront` set; on `vscode`, keyed by its window and at most 8, they tell Harness's VS Code extension
  (plugins/harness-device-vscode) which terminal to show, scroll and type the dial's words into, and that window reports its terminals' shells in
  a `vscode-state` message (src/cable/hosts/vscodeTerminals.ts). Cursor's windows hold the same `vscode` stream: the
  extension is the same and cannot tell the apps apart, and a terminal is found by its shell's pid, whichever app holds
  it.
  Which path: a route of the core's local door, where the core checks who calls (the account's, the Wi-Fi device's,
  the add-ons'), is a `SERVICE_HTTP_ROUTES` route (above); what a tool on this computer tells the devices alone is a
  message on their listener, which the core never routes or reads.
- A service the core tells what happens and never waits on: the recaps (`src/services/recapsProcess.ts`,
  `src/core/recapsLink.ts`) hear each turn's lifecycle as a notification, and one they miss costs that
  turn its recap, nothing else; what would pile up on a hung process is dropped. What they put in front
  of a person goes back as a notice the core checks the type of (`clients.turnCard`, `turnSummary`), and
  what the core reads back in line it reads from what they last said of each session.
  `e2e/recapsProcess.e2e.ts` proves turns end on time with them killed, hung or slow, and
  `e2e/recapsCompat.e2e.ts` that the dial and the windows hear the same cards and recaps as before.
  The agent cleanup (`src/services/agentCleanupProcess.ts`, `src/core/agentCleanupLink.ts`) is told the same way
  (the person typing into a harness another agent started), hears a harness stopped as it follows agents (above), and
  acts on the core only through what the core lets it: `closeStarted` closes a harness another agent started and refuses any other. One thing the core asks
  it and waits for, ten seconds at most: to erase what a harness being deleted was told (`forgetTold`, the agent
  ledger's lines, which this service reads and locks and the core never does). It is asked before anything of the
  harness is deleted, and a delete it does not answer is refused with nothing deleted.

## On demand

A process with `onDemand: true` in `SERVICE_HOSTS` is not started with the others. The master starts it when
the core asks for one of its services (`harnessd:want`, sent by `coreLink.want`), and then keeps it running
like any other. Named in `HARNESSD_SERVICES`, it starts with the others.

- **What asks.** A request for a service that has not connected yet (`serviceLinks` `onDemand`, in
  `src/core/main.ts`) asks for it and waits for it, within the request's own wait. The service is welcomed
  before its queued requests are delivered. Each experiment with saved state in the data folder is asked for as the
  core starts (`src/core/experiments.ts`). So is Agent Messages, which starts nothing under this build's master (it is
  in the edge host) and starts its own process under a master from before it moved there (`src/core/messagesLink.ts`).
  The devices are asked for once there is a device:
  a dial's port in /dev, a paired Wi-Fi device, or its session (`src/core/devicesWake.ts`). Models is asked
  for as the core starts when grid is in use here: a managed grid, whose pin it follows, saved grid pictures,
  which agents' grid notes are read from, or local models (`src/core/modelsWake.ts`); otherwise its first
  request asks for it. The gateway is asked for as the core starts, before it binds, when this machine is
  signed in or has anything paired or linked directly (`src/core/gatewayWake.ts`), so the relay comes up
  beside the core as before; otherwise by what needs it (`src/core/gatewayLink.ts`): a pairing, a window's
  E2EE request or session to another machine, which wait for its first start, a key or device command, or
  the Wi-Fi device's service. `/api/status` never starts it. The viewers' process (the viewers and the Store)
  is asked for by a harness here, as the core starts or as one is attached (created, forked, restored, found),
  by a request (the Store's, a harness's create or restore, a client's viewer stream or rendered frame, which
  wait for it), and as the core starts when the release's own harnesses are not in the installed index as this
  build ships them (`src/dsh/builtinIds.ts` `bundledRevisions`) or the viewers' ledger names viewer servers an earlier
  process left running (`src/core/viewersWake.ts`). A stream before it has first connected is held, bounded,
  until it does (`src/core/viewersLink.ts`).
- **Older cores.** `askedSince` is the core protocol (`HARNESSD_PROTOCOL`, `src/harnessd/protocol.ts`) from
  which a core asks for this process. A core that speaks an older one never asks, so the master starts the
  process as that core binds (`ServiceSupervisor.unasked`). It is 3 by default, the experiments'; the
  devices, models and the gateway became on demand at protocol 4, which may also ask before it binds; the
  viewers at protocol 5; the agent browser at protocol 7, asked for by a request, as the core starts when its state file
  is there, or by an agent whose row still carries the Browser flag the core kept until 2026-11-15
  (`core/agentBrowserLink.ts`, until 2026-12-18). Making another process on demand needs a protocol bump, and that number in its
  `askedSince`. A newer core under an older master asks for a process that master started with the others,
  which changes nothing.
- **Proof.** `e2e/experiments.e2e.ts`, `e2e/devicesOnDemand.e2e.ts`, `e2e/modelsOnDemand.e2e.ts`,
  `e2e/gatewayOnDemand.e2e.ts` and `e2e/viewersOnDemand.e2e.ts`: off, it has no process; asked for, it starts
  and answers.

## Experiments

An experiment (the orchestrator, Share, memory, the router, cloud agents) is a service that costs nothing until it is
on: its own process, which the master starts only when the core asks for it (`want`), when one of its requests arrives
or, as the core starts, when its saved state is in the data folder. Off, nothing of it runs or is loaded anywhere; one
failing costs its own process and nothing else. `e2e/experiments.e2e.ts` proves it: off, on by request, on by saved
state, killed, hung and crashing on every start.

Agent Messages was one until 2026-10-12: a process of its own on every computer it was on, 62 MiB resident at idle for
a few MiB of messaging. It is a service in the edge host now (above), off costing nothing there.

To add one:

1. Its service, `start<Name>(core, ports)` in `src/services/<name>.ts`, returning its requests' handlers, and
   its process's runner (`src/services/<name>Process.ts`, `run<Name>Service`; copy
   `src/services/orchestratorProcess.ts`). Its `CoreApi` in its process is `processCoreApi` with `ask`, which
   gives it what an experiment acts on the core through (`src/core/experimentQueries.ts`): the agents as the
   apps are shown them, creating an agent, stopping a turn, delivering turns (`services/turnsLink.ts`), a
   change notice for the windows (`<name>_changed`) and how an agent's shell reaches this daemon; Share
   also reads the backend as the account (`core.account.backend`) and has its welcomes signed by the gateway
   (`core.account.observerKey`), so it holds no credential, and watches terminals read-only
   (`core.terminals.watch`, `services/watchLink.ts`).
2. Its entry in `EXPERIMENTS` (`src/core/api.ts`): its requests and its saved state. And its backend routes in
   `EXPERIMENT_BACKEND_ROUTES` beside it, each a method and a whole path, `[]` when it calls none: the core signs a
   call of its process on those and no other, and answers any other `ROUTE_NOT_DECLARED`, said in the core's log. A new backend call is a line
   there in the same pull request; `src/core/experimentQueries.spec.ts` fails on a path, or a method, written in
   the experiment's code that is not declared.
3. Its process in `SERVICE_HOSTS` (`src/harnessd/services.ts`) with `onDemand: true`, and its runner in
   `SERVICE_RUNNERS` (`src/serviceProcess.ts`).
4. Its start for the core's own process, in `services/inline.ts`, and one line in `core/main.ts` that starts
   it there when `HARNESSD_SERVICES` keeps it in (`serviceHost.serve`, or `start` with a port).

Removing one is deleting those. Cloud agents (`src/services/cloud.ts`, `src/cloud/`) show an experiment that owns
agents with no pane: it tells the core its harnesses and their questions through `core.cloud` (asked over its link
out of process, `core/experimentQueries.ts`), and the core lists them, shows their questions and hands a New Harness,
words, an answer, a rename and Stop Harness for one to its port (`core/agents/cloud.ts`, `core/cloudLink.ts`). A port member is
never called `stop`: the service host reads that as stopping the service. A port the core calls in line (the orchestrator's `roleOf`) is answered
from what the process last reported (`src/core/orchestratorLink.ts`), as the viewers' are. Agent Messages
(`src/services/messages.ts`) shows the rest: whether one of its typed deliveries may still be written, which
the core asks as it writes it, is reported for a few seconds at a time, so a process that stops reporting
leaves none writable (`messagesProcess.ts`, `core/messagesLink.ts`).

Graduating one to a service is moving it into a host that is always running (`SERVICE_HOSTS`), taking it out of
`EXPERIMENTS` and answering what it asks with a link of its own, as Agent Messages did. Where it runs is the master's
to say, by service name (`serviceProcessesEnv`), so a core of either build routes it to the one process that runs it
and runs none of it itself; the new core still asks for it as it starts, which starts its old process under a master
from before (`src/harnessd/services.spec.ts`, `e2e/messagesSkew.e2e.ts`).

## Do not

- Do not keep state the core needs. If the core would break without your data, it is not a service.
- Do not hold credentials. Ask `core.account`: a token (`accessToken`, with one forced refresh after a
  401) or, to seal for one of the owner's other machines, the gateway's session with it (`lane`, as the
  fleet's lane does: `src/device/deviceLink.ts`). This machine's E2EE identity is the gateway's alone, and so is
  renewing the sign-in: the core asks the gateway for the token it hands you (`lib/authRefresh.ts`).
- Do not write to tmux, the registry or another service's files. A service never writes to Harness's tmux: no pane or
  session Harness made. One thing is allowed in the person's own tmux (PM, 2026-11-15,
  [the spec](../../../docs/specs/2026-11-15-device-wave1-checks.md)): the devices process may move to the pane a hook
  named, or to the pane the open scan found by the agent's own tty, once it has checked that the pane's process is the
  agent's or one of its parents (`cable/hosts/tmux.ts`). It runs `select-window` and `select-pane` on the pane's own
  session, which every client on that session then shows, and `switch-client` only when it found no app holding a
  client of that session; that names the client it moves. It runs nothing on a session Harness made. It never types,
  creates or closes anything there. Harness's panes and the person's can share one tmux server, so the rule is held per
  pane and session, by the owner tag the hook reads (`hook/notify.mjs` `paneFacts`).

  In the person's herdr the devices process runs `herdr agent focus <pane>` alone, for the pane a hook named in the
  default session, the pane herdr's own list gives the agent's session, or the pane whose shell, as herdr's
  `pane.process_info` names it, is one of the agent's parents (`services/devices.ts` `placeInHerdr`): at a tap; at a rest
  while the app holding that pane's client is in front (`cable/hosts/herdr.ts`); and on herdr's page, at a pick and at a
  rest also when that app is behind, which it brings forward first, while a rest on herdr's own row with no client app
  focuses its pane alone (`cable/cableHost.ts` `pickLanded`, `swipeEnded`). It runs beside the dial's words over herdr's
  socket; a pane found by its session or its shell takes no words. To find that client it reads only process
  names, parents and ttys, the unix sockets of herdr's own processes (on macOS the rows `lsof` gives, on Linux the rows
  of `ss -xn src '*/herdr-client.sock'` and their `/proc/<pid>/fd` socket links) and a tty's access time, on Windows
  only each process's pid, parent, image name and start from the PTY host's table, never another process's environment
  or argv (`cable/hosts/herdrOuter.ts`). It never creates or closes anything there.

  The devices process types into an Orca terminal or a herdr pane only when Orca's terminal host or herdr made the
  agent's terminal (`cable/hosts/scannedApp.ts` `readPtyOwner`); an agent started from one, in VS Code or another
  terminal, has that pane held: a tap alone, after the agent's other panes (VS Code started from an Orca terminal is
  tapped in VS Code), logged `[device] orca · held` or `[device] herdr · held` once a caller (`cable/hosts/orca.ts`,
  `herdr.ts`). On Windows they are as before.
