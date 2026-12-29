# One adapter per app for the agents outside Harness (Diego, 2026-11-15)

Device integration, wave 0 (foundation), the last three items: one adapter interface per agent source, de-duplication,
and a dial that shows only what the host can do. Roadmap: `2026-11-13-device-integration-priority.md` section 3 and
`2026-11-13-device-integration-roadmap.md` 1.2 (Diego's Downloads). Built on #4290, #4289, #4296, #4309 and the three in
review when this was written: #4311 (Orca pane follow), #4326 (Claude app follow), #4331 (Terminal, iTerm2, Ghostty tab
follow). It is coded only once all three are on `main`.

## Why

Wave 1 adds Orca's CLI, herdr, Codex and a full tmux check. Each should cost one adapter file. Today each app the dial
reaches is spread over five places:

- a member of the `ShownPane` union in `cable/hosts/observed.ts`;
- a branch of `shownPane`, and a case of `showPane` or `focus`, in the same file;
- members of `ObservedActions`;
- a case of `paneOf` and `focus` in `cable/hosts/open.ts`;
- the wiring in `services/devices.ts`.

#4326 and #4331 say so in their own comment: "a later kind is one member here, one line in shownPane, one case in
showPane and its ObservedActions members". Those two pull requests also conflict in exactly these lines.

## What exists (checked on `main` 978cb61 and the three branches, 2026-11-15)

| Item | State | Evidence |
|---|---|---|
| Source interface | `HostSource`: `list`, `capabilities`, `send?`, `focus?`, `markSeen?`; `hasPane?`, `showPane?` from #4311 | `cable/hosts/types.ts:57-68` |
| Sources | `HarnessSource` (Harness agents, tmux and pty panes included: a pane's hook registers with the core, `hook/notify.mjs` paneless branch) and `ObservedSource` (every agent outside a pane, from its hooks and the open-session scan) | `hosts/harness.ts:28`, `hosts/observed.ts:106`, `services/devices.ts:352` |
| Apps inside `ObservedSource` | Orca terminal (type, switch), Claude app session (link), terminal tab by tty (watch select), WezTerm and herdr pane (focus), any app by bundle id (`open -b`), Claude Code mod (words) | `observed.ts:148-201`, `open.ts:34-110`, `orca.ts`, #4326 `claudeShow`, #4331 `tabs.ts` |
| De-duplication | Merged list keyed by engine + session id, else by caller pid; Harness beats a host adapter beats observed. A Harness agent carries its bound session id, and the scan skips Harness's own sessions. Now Harness, then observed, then a listing source ([herdr](2026-11-16-device-herdr.md#one-agent-one-row-the-merge-key-4341-left-to-this-pull-request), cmux, opencode, the Claude app's store, the ChatGPT app's threads), each copy also folding another source's that shares a pane key (`HostAgent.paneKeys`); an ended hooked copy takes no key and gives its row to another source's live copy of its session id or one of its pane keys ([Claude app](../plans/2026-11-19-dial-claude-app-sessions-design.md)) | `hosts/registry.ts` (`strength`, `HostRegistry.entries`) and its spec; `cableHost.ts:690-698`; `observed.ts:386` |
| Capabilities to the dial | Per agent, not through `cable_features`: `caps` letters `svfa` on each machine-view row. The daemon refuses what an agent lacks; firmware parses them and hides or refuses voice and focus | `types.ts:70`, `cableHost.ts:562,698`, `cableSession.ts:1431,1470,1616`, firmware `cable_client.c:951,993`, `ui_habitat.c:1188,1400,2347,2625,3045` |
| Answer on the dial | Firmware never reads `CABLE_CAP_A`. A shown-only prompt of an outside agent offers [choices], "In Orca", [send]; the daemon then refuses with "Answer it in Orca." | `ui_habitat.c:1400-1418,2232`; `cableSession.ts:1616-1623`; `services/devices.ts` `showWaits` |

## Decided (PM for Diego, 2026-11-15)

- Scope A: reshape what exists so that each app is one adapter. No change a person can see, except the answer button
  below. Nothing goes into the core.
- The firmware honours `CABLE_CAP_A` in this pull request. Flashing a dial needs its own go: Diego is using his.
- Keep only what wave 1 needs. No option, no setting, no member that nobody calls yet.

## Design

### Two layers, as the roadmap names them

- **Sources** (`HostSource`, unchanged): who lists agents. Today these are `HarnessSource` and `ObservedSource`.
- **Adapters** (`HostAdapter`, new): the apps an outside agent runs in. Each one finds its own pane of an agent from
  the agent's latest event, and acts on that pane. `ObservedSource` holds the agents and every rule about their state;
  the adapters hold every rule about their app.

The roadmap's `list/events/send/focus/capabilities` maps like this:

| Roadmap | Where |
|---|---|
| `list` / `events` | the source: `HostSource.list`, `ObservedSource.onChange` |
| `send` | the source decides whether the agent may take words now (live, not waiting, not busy); the adapter types them (`type`); the Claude Code mod and `codex queue` stay the source's agent-layer routes |
| `focus` | the adapter's `focus`, then the app by bundle id (`open.ts`) |
| `capabilities` | the source from its adapters: `canType`, `canFocus`, `canShow` |

A wave 1 app that lists its own agents (Orca `worktree ps`, herdr `agent.list`) adds `list` and events to its adapter
in that wave's pull request. Here it would be a member nobody calls.

### The interface (`cli/src/cable/hosts/adapter.ts`)

```ts
/** Where an outside agent runs, from its latest hook event and what was learnt of its process. */
export interface Place {
  host: string                                  // detectHost
  app: string                                   // detectApp
  hints: Readonly<Record<string, string>>       // that event's host hints, as the core checked them
  tty?: string                                  // its process's tty, read for a tab app (observed.ts learnTty)
}

/** One adapter's own handle on one agent: an Orca terminal, a Claude app session, a tab's tty, a pane id. */
export interface Pane {
  adapter: string
  id: string
}

/** One app the dial reaches an outside agent through. */
export interface HostAdapter {
  readonly id: string
  /** Its pane of the agent at that place, every value checked against its own form; none when the agent is not in it. */
  paneOf(place: Place): Pane | undefined
  /** Whether a tap can bring that pane forward on this computer. */
  canFocus(pane: Pane): boolean
  focus(pane: Pane): Promise<boolean>
  /** The process whose window holds the pane, as its last `focus` found it; asked once after a `focus` that answered
   *  true, and forgotten then. Absent, or none: the agent's window as the observed source knows it (windowOf). */
  windowPid?(pane: Pane): number | undefined
  /** Whether a rest can show the pane inside its app now (the app in front, a watch open): asked at each look. */
  canShow?(pane: Pane): boolean
  show?(pane: Pane, agentId: string): Promise<PaneSwitch>
  /** Types a line at the agent's prompt and submits it. The source decides that the agent is free; an adapter that can
   *  read the prompt checks it again before it types (cmux's: an idle, empty prompt). A `TypeResult` is `true` when sent,
   *  `false` when it failed, `'busy'` or `'waiting'` as the app says now, or `{ refused }` with a fixed sentence the
   *  dial shows. */
  type?(pane: Pane, text: string): Promise<TypeResult>
  /** A tap's order with the app's own `open -b`: the pane first (Orca, WezTerm, herdr), the pane alone (the Claude
   *  app's link and Herdr's focus bring the app themselves), or the app first (a tab is selected once its app is in
   *  front). */
  readonly tap: 'before' | 'instead' | 'after'
}
```

`windowPid` is for Linux's raise ([dial on Linux](../plans/2026-11-19-dial-linux-design.md#22-which-window)): tmux's
answers the client its `switch-client` moved, so the window raised is that client's terminal.

The adapter id is the name today's log lines use (`[device] open · claude · fallback`), so the Claude app's is `claude`
(PM, 2026-11-15).

`ObservedSource` keeps every pane an adapter recognises for an entry, in a fixed order (`adapters` in
`services/devices.ts`): herdr, Zellij, tmux, Herdr (`herdr-app`), cmux, CTerm, kitty, WezTerm, Orca, the Claude app, the
Codex app, VS Code, Cursor, Cursor's folder window, then a tab by tty. The nearest host first: a multiplexer keeps the
environment it started in, and Herdr and cmux tell their programs they run in Ghostty, whose tabs hold none of them.
Zellij is a multiplexer as tmux is, and kitty a terminal as WezTerm is.

Each verb uses the first pane in that order whose adapter can do it:
- words: the first whose adapter types and whose `canType` says yes;
- a rest: the first whose `canShow` says yes;
- a tap: the pane of the host that made the agent's pseudo-terminal, else the first whose `canFocus` says yes.

A WezTerm, kitty or Zellij pane is the agent's own, and takes words, only when that host made the agent's
pseudo-terminal: a terminal, an editor or a multiplexer started from its pane keeps the pane's variables, and words
typed there run at its shell. The observed source reads it once per hook's caller from the process table (`Place.ptyOwner`,
[dial on Linux § 1.5](../plans/2026-11-19-dial-linux-design.md#15-wezterm-types)); until then, and for any other
maker, the pane takes a tap alone.

So an agent seen by two hosts keeps every route its hosts give it. Three examples:
- an agent in an Orca terminal, with WezTerm's variables from the pane Orca was started in, takes words and rests
  through Orca; in a WezTerm pane, with an Orca terminal's handle, through WezTerm;
- herdr inside an Orca terminal takes words over herdr's socket on macOS and Linux
  ([herdr](2026-11-16-device-herdr.md#the-herdr-adapter-hostsherdrts)), and no rest: a multiplexer's agent has no Orca
  pane ([wave 1 checks](2026-11-15-device-wave1-checks.md));
- herdr inside Terminal, iTerm2 or Ghostty writes no tab select: its tty is herdr's pane's, which no tab holds (the same
  spec).

Every event computes the panes afresh, as `handle` and `opens` are today, so a session resumed elsewhere never keeps a
pane it left (PM, 2026-11-15).

### The adapters

| Adapter | File | `paneOf` | `type` | `focus` | `show` |
|---|---|---|---|---|---|
| `orca` | `hosts/orca.ts` (the Orca adapter) | `ORCA_TERMINAL_HANDLE` matching `ORCA_HANDLE` | `orca terminal send` | `orca terminal switch` | `orca terminal switch` |
| `claude` | `hosts/claudeApp.ts` (new, from `open.ts` and #4326) | the Claude app's bundle id (on Linux, which has none, the scan's app `claude`) and a `local_…` session | none | the `claude://code/continue` link through `hosts/appLink.ts`: on macOS to the Claude app alone (`open -b com.anthropic.claudefordesktop <url>`), on Windows by `harness-pty open-link` (`hosts/windowsRaise.ts`), on Linux by `xdg-open` once `xdg-mime` names an app for `claude` | the link through `hosts/appLink.ts`, while the Claude app is in front |
| `codex` | `hosts/codexApp.ts` | the app `codex`, the engine `codex` and a thread id (`CODEX_THREAD`); no hint read | none | the `codex://threads/<id>` link through `hosts/appLink.ts`: on macOS to the Codex app alone (`open -b com.openai.codex <url>`), on Windows by `harness-pty open-link` (`hosts/windowsRaise.ts`), on Linux by `xdg-open` once `xdg-mime` names an app for `codex`; when the link fails, `open -b com.openai.codex` on macOS and Windows' raise of the app on Windows | the link through `hosts/appLink.ts`, while the Codex app is in front |
| `vscode` | `hosts/vscode.ts` | the engine `claude`, `CLAUDE_CODE_ENTRYPOINT=claude-vscode`, VS Code's bundle id and a UUID session | none | the `vscode://anthropic.claude-code/open?session=<id>` link to VS Code alone (`open -b com.microsoft.VSCode <url>`) through `hosts/appLink.ts`, macOS only | the link through `hosts/appLink.ts`, while VS Code is in front |
| `tabs` | `hosts/tabs.ts` (#4331's file) | a tab app and a learnt tty | none | the watch's select with raise | the watch's select, while a watch is open |
| `wezterm` | `hosts/wezterm.ts` (new, from `open.ts`) | `WEZTERM_PANE`; its own when WezTerm made the agent's terminal | `wezterm cli send-text --no-paste`, then Enter on its own ([dial on Linux](../plans/2026-11-19-dial-linux-design.md#15-wezterm-types)) | `wezterm cli activate-pane` | none |
| `zellij` | `hosts/zellij.ts` | `ZELLIJ_PANE_ID` and `ZELLIJ_SESSION_NAME`; its own when Zellij's server made the agent's terminal; macOS and Linux | `zellij --session <s> action write-chars`, then `send-keys Enter`, once `list-panes --json` shows the pane a terminal whose program has not exited | `zellij --session <s> action focus-pane-id` | none ([dial on Linux](../plans/2026-11-19-dial-linux-design.md#32-zellij-044)) |
| `kitty` | `hosts/kitty.ts` | `KITTY_WINDOW_ID` and `KITTY_LISTEN_ON` (remote control on); its own when kitty made the agent's terminal; macOS and Linux | `kitten @ --to <socket> send-text`, then `send-text` `\r` (Enter), to a socket at a path alone | `kitten @ --to <socket> focus-window` | none ([dial on Linux](../plans/2026-11-19-dial-linux-design.md#33-kitty)) |
| `herdr` | `hosts/herdr.ts` (new, from `open.ts`) | `HERDR_PANE_ID` | none | `herdr agent focus` | none |
| `herdr-app` | `hosts/herdrApp.ts` | `HC_TERMINAL_ID` | Herdr Core's `terminal.send` | `open -b dev.herdr.app`, then `herdr-app do agent.focus`, macOS only | `herdr-app do agent.focus`, while Herdr is in front |
| `cmux` | `hosts/cmuxApp.ts` | `CMUX_SURFACE_ID` and `CMUX_WORKSPACE_ID` in a cmux terminal | `cmux paste --submit`, only with Automation mode, an idle empty prompt and the same agent | the `cmux://workspace/<w>/surface/<s>` link to cmux alone (`open -b com.cmuxterm.app <url>`) through `hosts/appLink.ts`, macOS only | the link, while cmux is in front |
| `cterm` | `hosts/ctermApp.ts` | `CTERM_SESSION`, a whole UUID, in a CTerm terminal; macOS only | none | the `cterm://session/<id>` link to CTerm alone (`open -b net.doubletapsoftware.cterm <url>`) through `hosts/appLink.ts`; when the link fails, or with no session (before CTerm 1.4.6), CTerm comes forward | the link, while CTerm is in front |

herdr's adapter now types, over herdr's socket, and its focus is still `herdr agent focus` ([herdr](2026-11-16-device-herdr.md#the-herdr-adapter-hostsherdrts)).

`herdr-app` is the Herdr app over Herdr Core, a different program from herdr 0.8.0; its tap brings Herdr itself, as the Claude app's link does ([Herdr Core](../plans/2026-11-16-herdr-app-design.md#the-herdr-adapter-herdrappts)).

cmux needs nothing set for the list, the state, a tap or a rest: `cmux sessions list` and the link use no socket. Only
the dial's words need Automation mode, as they go over cmux's socket ([cmux](../plans/2026-11-17-dial-cmux-design.md)).

To turn it on, in cmux: Settings ▸ Automation ▸ Socket Control Mode ▸ Automation mode.
Only the dial's words need it; Harness never changes it.

opencode's sessions come from a listing source alone, with no adapter ([opencode](../plans/2026-11-17-dial-opencode-design.md)).

The Claude app's sessions with no process come from a listing source of the app's store, folded with the hooked copy
by session id or by the adapter's pane key `claude-app:<local id>` ([Claude app](../plans/2026-11-19-dial-claude-app-sessions-design.md)).
On macOS, Windows and Linux, from each store root the OS has: on Windows the Store app's private copy first, then
`%APPDATA%\Claude`; on Linux `$XDG_CONFIG_HOME/Claude`, else `~/.config/Claude` (`hosts/appPlaces.ts`,
[Windows and Linux](../plans/2026-11-20-dial-app-sessions-win-linux-design.md)).

The ChatGPT app's Codex threads with no process come from a listing source of the app's metadata (`codex-app`),
folded with the hooked copy by session id, the thread id, and ranked in the app's sidebar order
([ChatGPT app](../plans/2026-11-19-dial-chatgpt-ring-and-follow-design.md)). On macOS, Windows and Linux, once the
ChatGPT app is installed: `ChatGPT.app` on macOS, the Store's package `OpenAI.Codex` on Windows
(`lib/windows/storePackage.ts`), `/usr/lib/chatgpt/ChatGPT` on Linux (`hosts/appPlaces.ts`,
[Windows and Linux](../plans/2026-11-20-dial-app-sessions-win-linux-design.md)).

`open.ts` keeps only what every app shares:

- the bundle id a tap brings forward (`openTarget`'s bundle part);
- `open -b`;
- the one tap at a time per agent;
- the fallback line when a pane's own focus fails.

`ObservedActions` shrinks to the adapters, the mod's two members, the Codex queue's, the bundle opener and `count`. The `ShownPane` union,
`paneHandle`/`shownPane` and the per-app `switch` statements go.

Every command line, argument, timeout, one-at-a-time guard, refusal sentence and log line stays byte for byte as it is.
The existing specs (`observed.spec.ts`, `open.spec.ts`, `orca.spec.ts`, `tabs.spec.ts`) and the e2e suites
(`deviceClaudeOrca`, `deviceWithoutApp`, `dialPaneFollow`, `dialClaudeAppFollow`, `dialTerminalFollow`,
`dialAppFilter*`) are the guard. A test that has to change in what it expects means the reshaping changed behaviour,
and that is a finding.

### De-duplication

The rule stays as it is (`registry.ts`):

- one agent per engine and session id, else per caller pid;
- Harness first, then an adapter's own list, then observed.

The herdr spec reverses the last two: the hook's copy wins ([one agent, one row](2026-11-16-device-herdr.md#one-agent-one-row-the-merge-key-4341-left-to-this-pull-request)).

Before herdr ([2026-11-16 spec](2026-11-16-device-herdr.md)), no agent could reach the merged list twice:

- a pane's hook goes to the core, and only a paneless hook reaches the devices;
- the open scan skips Harness's own sessions;
- a Harness agent carries its bound session id.

`registry.spec.ts` covers the merge, and `observed.spec.ts` covers a scanned session that a hook then names. One test is
added to `observed.spec.ts` for the other order, the path the roadmap names: a Claude Code session in Orca that its hook
told of first, then the open scan found, is listed once and keeps its Orca pane.

The first wave 1 adapter that lists its own agents joins a sighting to an observed agent by session id when the app
reports one, else by its pane (`Pane.adapter` + `Pane.id`, the same key its `paneOf` gives a hooked agent). It adds
that key to the merge in its own pull request, with its recorded data.

### The dial: answer only where the host can

Firmware, `devices/harness-device` (the round dial). For an agent whose row lacks `CABLE_CAP_A`:

- the question screen shows the prompt and [later] only: no [choices], [say] or [next];
- `A_QUESTION_CHOICES`, `A_CHOICE`, `A_QUESTION_REVIEW` and `A_ANSWER` for it do nothing.

The prompt's own line already ends "· answer in <app>" (`observed.ts` `askedLine`). Rows with all four letters, and
rows without `caps` (a window's tiles, an older daemon), stay as they are. Voice on a question keeps its `CABLE_CAP_V`
check. The daemon's refusal in `cableSession.ts` stays, for dials not flashed yet. The Harness Pro firmware does not
read `caps` and is out of scope.

### Added from #4331's review (PM, 2026-11-15)

These two changes are behaviour fixes. They are coded after #4331 is on `main`.

**F2. One record of what the dial just showed, for every kind of pane.**

On `main` with #4326, and on #4331, each app keeps its own record of the dial's own moves, in
`services/devices.ts`:
- the Claude app side: `dialLinks`, `noteLink` and `linkedByDial`, for a continue link;
- the tab side: `written` and `selects`, for a tab select.

A settle checks only its own app's record. So a rest or a tap the dial made on another kind of pane, inside the settle
of the app in front, is not seen, and the settle turns the dial back. Two cases:
- Terminal has just come to the front and its tab report waits for the settle. The person swipes to an Orca agent: the
  dial rests and Orca switches. The settle then follows the Terminal tab and pulls the dial back.
- The same happens with the Claude app's settle and a tab select or an Orca switch.

The fix is one record in the devices process: "the dial just moved". It is noted as each move of the dial starts:
- a hand's turn to any agent (the cable session's dial `focus`, never a follow's echo);
- a tap, before `open -b`;
- every adapter's `show` and `focus` (Orca switch, Claude link, tab select, a tap's raise), which a rest runs 400 ms after
  its turn and a tab's raise runs after `open -b`.

- A settle is set aside after a dial move of any kind of pane:
  - a tab app's settle, when the dial moved since the tab report it waits on came;
  - the Claude app's settle, while the dial's latest move is younger than `ATTACH_ECHO_MS`. Its report is the app's
    last attach, which can be minutes old after a Cmd-Tab away and back; this is today's rule for a link, widened to
    every kind of pane.
- An app's own echo of the dial's move (a tab report for the tty the dial selected, an attach for the session the dial
  linked) is still matched per agent and per tty, as today, within the same echo windows: `ATTACH_ECHO_MS` and
  `ECHO_MS`.

Red tests in `devices.spec.ts`, one for each case above: today they fail, because the dial is turned back.

**F3. One form for the follow log lines.**

The tab's skip lines take the form the prompt, attach and settle lines already use, `[device] <cause> · skipped ·
<why>`:

| Today | After |
|---|---|
| `[device] tab · no-tile` | `[device] tab · skipped · no tile` |
| `[device] tab · echo` | `[device] tab · skipped · echo` |
| `[device] tab · no-agent` | `[device] tab · skipped · unknown agent` |
| `[device] tab · not-in-front` | `[device] tab · skipped · not in front` |

`[device] tab · moved` stays. The terminal-follow spec (`docs/specs/2026-11-15-dial-terminal-follow.md`), the unit
specs and the e2e that read these lines change with them. This is the one exception to "every log line stays byte for
byte" above.

### Core, platforms, measures

- **Core:** nothing in `src/core/` changes; every file is in the devices process or the firmware.
  `architecture.coreFiles.txt` is unchanged.
- **Platforms:**
  - macOS, where every adapter runs;
  - Linux, where a pane's own command focuses (Orca, WezTerm, herdr, tmux, Zellij, kitty), the app links open by
    `xdg-open` where an app registered their scheme, and the raise brings the window forward in place of `open -b`
    ([dial on Linux](../plans/2026-11-19-dial-linux-design.md));
  - Windows, where only a pane's own command focuses (Orca, WezTerm, herdr) and the app links and bundle opener are
    off;
  - the round dial's firmware.
- **Measures:** no new path, so no new measure. The `[device] open · <app> · fallback` and `[observed]` lines stay as
  they are.
- **Data:** nothing is stored, synced or exposed that was not before.

## Out of scope

- Any wave 1 adapter: Orca `worktree ps` listing, herdr's socket, `codex://`, the tmux check.
- An agent-route interface. `codex queue` (#4334, merged while this was built) is the second agent-layer route beside
  the Claude Code mod. Both stay checks inside `ObservedSource`, asked before any pane, as `main` has them. The
  interface comes with a third route, or when another source needs them (PM, 2026-11-15).
- `cable_features`: capabilities stay per agent.
- Harness Pro firmware; flashing any dial; a release.
- The tmux pane a person opened outside Harness, which the core does not adopt: its hooks reach neither the core's
  agents nor the devices. It is wave 1's "tmux, check it all with the app closed".

## Done when

1. `hosts/adapter.ts` holds `Place`, `Pane` and `HostAdapter`. Orca, the Claude app, tabs, WezTerm and herdr each
   implement it in their own file, each with a contract test on recorded hint sets:
   - its `paneOf` accepts the real hints and refuses forged ones;
   - its commands run with the same arguments as before.
2. `observed.ts` has no app-specific branch: no `ShownPane`, no per-app `switch`. It asks its adapters. `open.ts` has
   no per-app case.
3. Every spec and e2e named under the adapters table passes with its expectations unchanged.
4. The `observed.spec.ts` test for one Orca session told of by its hook, then found by the scan, passes.
5. Firmware: `test_touch_ui.py` shows an agent with `caps` `s` (and with `sv`) on a shown-only prompt with no [choices],
   and the answer actions ignored. Rows with `svfa`, and rows without `caps`, render as before. The firmware build passes.
6. F2: a settle, the Claude app's or a tab app's, no longer turns the dial back after the dial showed another kind of
   pane within it. A red-then-green test covers each case.
7. F3: every tab skip line reads `[device] tab · skipped · <why>`, in code, specs, e2e and the terminal-follow spec.
8. `npm run test:core` is green (100% per file under `src/services/`), and the PR records it.
