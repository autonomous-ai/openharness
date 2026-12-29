// The dial eval's contract: the catalog, the drivers, the runner, the grader and the report all speak these types
// (docs/plans/2026-11-21-dial-app-eval-design.md, docs/plans/2026-11-22-dial-eval-vscode-cursor-design.md,
// docs/plans/2026-11-22-dial-eval-orca-design.md, docs/plans/2026-11-22-dial-eval-iterm2-design.md).
import { observedAgentId } from '../../cable/hosts/observed.js'
import type { Nest } from '../../cable/hosts/types.js'
import type { ProSimFirmware } from './proSim.js'

export type App = 'claude' | 'chatgpt' | 'vscode' | 'cursor' | 'orca' | 'iterm'
/** A page of the dial's Apps screen: an app's, or tmux's or herdr's, which count their agents across every terminal app
 *  (docs/plans/2026-11-23-dial-tmux-herdr-apps-design.md, decision 1), or Harness's, its own agents' with no window open
 *  (cable/hosts/harness.ts). */
export type Page = App | Nest | 'harness'
export type Editor = Extract<App, 'vscode' | 'cursor'>
/** The apps whose rows open by a link of their scheme: all but Orca and iTerm2. */
export type LinkedApp = Exclude<App, 'orca' | 'iterm'>
/** The P dimensions are the Pro's alone: P1 navigation, P2 Home and connection, P3 Needs you
 *  (docs/plans/2026-12-07-pro-app-eval-design.md, Q3). */
export type Dimension = 'D1' | 'D2' | 'D3' | 'D4' | 'D5' | 'D6' | 'D7' | 'D8' | 'P1' | 'P2' | 'P3'
export type Platform = 'darwin' | 'win32' | 'linux'
/** `a`: replay in process; `b`: scripted end to end on the real daemon, fake apps. */
export type Tier = 'a' | 'b'
/** The dial graded: the round dial, or the Harness Pro through its firmware built for the host (the Pro sim). */
export type Device = 'round' | 'pro'
export type SessionKey = string
export type Label = string

export const DEVICES: readonly Device[] = ['round', 'pro']
/** Each device's columns: no round check is a P check (deviceGap), so the round's scores stay exactly today's. */
export const DIMENSIONS_OF: Readonly<Record<Device, readonly Dimension[]>> = {
  round: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8'],
  pro: ['D1', 'D2', 'D3', 'D4', 'D5', 'D6', 'D7', 'D8', 'P1', 'P2', 'P3'],
}
/** The apps scored, in the order the grader and the report list them. */
export const APPS: readonly App[] = ['claude', 'chatgpt', 'vscode', 'cursor', 'orca', 'iterm']
export const EDITORS: readonly Editor[] = ['vscode', 'cursor']
/** The wire's name for an app's page, which is its app id on the host too (hostDetect.ts): the ChatGPT app's threads are Codex's. */
export const PAGE: Readonly<Record<App, string>> = { claude: 'claude', chatgpt: 'codex', vscode: 'vscode', cursor: 'cursor', orca: 'orca',
  iterm: 'iterm' }
/** The wire's name for a page: tmux's, herdr's and Harness's are their own, an app's is PAGE's. */
export const pageId = (page: Page): string => page === 'tmux' || page === 'herdr' || page === 'harness' ? page : PAGE[page]
/** The maker of a held Orca pane's terminal, in both tiers: a program that is not Orca's terminal host. */
export const HELD_MAKER = 'eval-terminal'
/** How long after a switch Orca tells the focus it moved, in both tiers: inside the devices' 2 s echo window
 *  (services/devices.ts TAB_ECHO_MS), and after a turn of the dial a second past the switch, which its echo could
 *  bounce (O4). */
export const ORCA_ECHO_MS = 1_500
/**
 * The app in front as each OS names it, as Harness Device tells it: a bundle id on macOS, the window's process on Linux,
 * its program on Windows; `other` is an app the dial follows none of. Orca's are its own names on each (its bundle id,
 * src/testing/recordedOrca.ts's executable, orca.exe), whether or not the product tells Orca by them, so a platform it
 * cannot is graded as the person sees it. iTerm2 runs on macOS alone, so it has no name on the others.
 */
export const FRONT_NAMES: Readonly<Record<Platform, Readonly<Partial<Record<App | 'other', string>>>>> = {
  darwin: { claude: 'com.anthropic.claudefordesktop', chatgpt: 'com.openai.codex', vscode: 'com.microsoft.VSCode',
    cursor: 'com.todesktop.230313mzl4w4u92', orca: 'com.stablyai.orca', iterm: 'com.googlecode.iterm2', other: 'com.apple.Safari' },
  linux: { claude: 'claude-desktop', chatgpt: 'ChatGPT', vscode: 'code', cursor: 'cursor', orca: 'orca-ide', other: 'firefox' },
  win32: { claude: 'Claude.exe', chatgpt: 'ChatGPT.exe', vscode: 'Code.exe', cursor: 'Cursor.exe', orca: 'orca.exe', other: 'firefox.exe' },
}

/** The app's front name on the platform; an app with none there throws, as no scenario of it runs there. */
export function frontName(platform: Platform, app: App | 'other'): string {
  const name = FRONT_NAMES[platform][app]
  if (name === undefined) throw new Error(`${app} has no front name on ${platform}`)
  return name
}
/** The agent a session runs, which names its observed source. */
export type Engine = 'claude' | 'codex' | 'cursor'
/** Where an editor session runs: a terminal of its window, the Claude Code panel, or Cursor's own agent. */
export type Place = 'terminal' | 'panel' | 'agent'
/** Where an iTerm2 session runs: a tab or split of its own, or a pane of tmux or herdr whose client runs in a tab. */
export type ItermPlace = 'tab' | 'tmux' | 'herdr'
const ITERM_PLACES: readonly ItermPlace[] = ['tab', 'tmux', 'herdr']
const isItermPlace = (place: Place | ItermPlace | undefined): place is ItermPlace => (ITERM_PLACES as readonly unknown[]).includes(place)
/** What the devices log when a stroke scrolls nothing, followed by why. */
export const SKIPPED_SCROLL = '[device] scroll · skipped · '

/** Each dimension's weight in an app's score: voice send counts most, since a wrong-session send is the worst failure. */
export const WEIGHTS: Readonly<Record<Dimension, number>> = {
  D1: 15, D2: 15, D3: 15, D4: 10, D5: 25, D6: 5, D7: 10, D8: 5, P1: 10, P2: 5, P3: 5,
}

/** [full, half], inclusive: at or under the first scores 1, at or under the second 0.5, else 0. */
export const THRESHOLDS: {
  follow: [1000, 3000]; open: [1000, 3000]; working: [1000, 3000]; needsYou: [1000, 3000]
  done: [2500, 5000]; ringChange: [2000, 5000]; loopP99Ms: [50, 200]; cpuPercent: [10, 25]
} = {
  follow: [1000, 3000],
  open: [1000, 3000],
  working: [1000, 3000],
  needsYou: [1000, 3000],
  // The 1.5 s answer grace is by design, so done gets more room.
  done: [2500, 5000],
  ringChange: [2000, 5000],
  loopP99Ms: [50, 200],
  cpuPercent: [10, 25],
}

export interface SessionDef {
  key: SessionKey; app: App
  /** Claude Code's cliSessionId, or the Codex thread id: a fixed made-up UUID. */
  id: string
  /** Claude only: `local_<uuid>`, its store file and its link's session. */
  localId?: string
  /** The app's title (Claude) / Codex's thread name (ChatGPT): starts with "Eval ". */
  title: string
  /** Under /work/eval-. */
  cwd: string
  /** Last active this long before the step that writes it. */
  ageMs: number
  /** ChatGPT: its sidebar project. */
  project?: string
  /** The fake app starts it when its link runs. */
  resumable?: true
  /** A Codex CLI session in a terminal, not the ChatGPT app's (X10). */
  cli?: true
  /** Never written or started: only probes name it. */
  ghost?: true
  /** The editors: `terminal` when unset. iTerm2: `tab` when unset. */
  place?: Place | ItermPlace
  /** `claude` when unset, but the ChatGPT app's threads are Codex's and Cursor's `agent` is Cursor's own. */
  engine?: Engine
  /** The editor window that holds its terminal; iTerm2's window that holds its tab. */
  window?: string
  /** A Codex whose `CODEX_HOME` is a folder of its own. */
  codexHome?: 'own'
  /** Cursor's agent's workspace folders, under /work/eval-. */
  folders?: string[]
  /** Claude Code run in the person's tmux, whose client runs in its terminal (V12, O11). Not iTerm2's: there tmux is a
   *  place. Orca's sessions under tmux in one worktree and tab are panes of one tmux session, whose one client runs in
   *  that tab's one Orca terminal (docs/plans/2026-11-27-orca-tmux-follow-focus-design.md, "Tier A's model change"). */
  tmux?: true
  /** Orca only: the key of its Orca worktree. */
  worktree?: string
  /**
   * Orca: where its pane sits in the layout, its worktree's tab and that tab's split; under tmux, the tab whose terminal
   * runs its tmux, the lowest split's handle that terminal's, and its pane's order in that tmux's window. iTerm2: its tab
   * and split; for a tmux or herdr session, the tab its multiplexer's first client runs in and its pane's order in that
   * multiplexer's window.
   */
  tab?: number
  split?: number
  /** iTerm2's herdr only: herdr's row gives no session id (IH4). */
  herdrSession?: false
  /** Orca only: its terminal's fixed made-up `term_<uuid>`; `none`: its hooks name none. */
  handle?: string
  /** Orca only: its terminal's maker is another program than Orca's terminal host (HELD_MAKER). */
  held?: true
  /**
   * Orca only: a chat of Orca's in its worktree, which `orca agent list` lists and no terminal holds
   * (docs/plans/2026-11-23-dial-orca-chats-design.md): no layout has a pane of it, and its hooks name its Orca session and
   * no handle. `resting`: no process runs it, so no hook ever names it and its row is Orca's alone, by its Orca session id.
   */
  chat?: 'live' | 'resting'
  /**
   * A Harness agent: tier A's core lists it (agents.advertised), its `id` is its agent id, its page is Harness's, and its
   * turns are the core's cards (`harness.turn`). `app` and `engine` say only what it runs.
   */
  harness?: true
}

export const STEP_KINDS = ['claude.write', 'codex.write', 'hook', 'front', 'thread', 'attach', 'tap', 'swipe',
  'voice', 'quit', 'relaunch', 'unplug', 'replug', 'pick', 'wait',
  'editor.window', 'editor.focus', 'editor.closeTerminal', 'editor.reload', 'editor.close', 'stroke',
  'orca.layout', 'orca.focus', 'orca.front', 'orca.plugin', 'orca.close',
  'iterm.tab', 'iterm.split', 'iterm.closeTab', 'iterm.select', 'iterm.relaunch', 'tmux.detach', 'tmux.attach', 'tmux.selectPane',
  'herdr.focus', 'herdr.restart', 'devices.restart', 'devices.stop', 'devices.start', 'look', 'home', 'harness.turn', 'lose'] as const
export type StepKind = (typeof STEP_KINDS)[number]
// One member per kind, so StepOf<K> narrows.
export type Step = { label?: Label } & (
  | { kind: 'claude.write'; sessions: SessionKey[]; archived?: true }
  | { kind: 'codex.write'; sessions: SessionKey[]; projects?: string[]; names?: Record<SessionKey, string>;
      archived?: SessionKey[]; ages?: Record<SessionKey, number>; walBusy?: true }
  | { kind: 'hook'; session: SessionKey; event: 'start' | 'turn-start' | 'needs-input' | 'turn-stop' | 'end';
      asks?: 'permission' | 'question'; lastAnswer?: string }
  | { kind: 'front'; app: App | 'other' }
  | { kind: 'thread'; title: string }
  | { kind: 'attach'; session: SessionKey }
  | { kind: 'tap'; session: SessionKey }
  | { kind: 'swipe'; session: SessionKey }
  | { kind: 'voice'; transcript: string; target: SessionKey }
  | { kind: 'quit'; app: App }
  | { kind: 'relaunch'; app: App }
  | { kind: 'unplug' }
  | { kind: 'replug' }
  /** The person picks a page on the dial's Apps screen (ui_habitat.c app_pick). */
  | { kind: 'pick'; page: Page }
  /** A window opens its stream and reports its shells: by default the live terminal sessions whose `window` is it. */
  | { kind: 'editor.window'; window: string; active: SessionKey | null; focused: boolean; terminals?: SessionKey[] }
  /** A terminal becomes its window's active one, and the window is focused. */
  | { kind: 'editor.focus'; session: SessionKey }
  | { kind: 'editor.closeTerminal'; session: SessionKey }
  | { kind: 'editor.reload'; window: string }
  | { kind: 'editor.close'; window: string }
  /** The person strokes the dial on the face's row. */
  | { kind: 'stroke' }
  /** Orca's worktrees, in this order, as `terminal list` answers from now on; `renamed`: a tab the person renamed, by
   *  one of its panes' sessions. */
  | { kind: 'orca.layout'; worktrees: string[]; renamed?: Record<SessionKey, string> }
  /** A watch-focus line for the session's pane. */
  | { kind: 'orca.focus'; session: SessionKey }
  /** The plugin's `orcaFront` for the worktree: its terminals. */
  | { kind: 'orca.front'; worktree: string }
  /** The plugin's `dial` stream opens or closes. */
  | { kind: 'orca.plugin'; open: boolean }
  /** The session's pane closes: its agent and shell end with no hook. */
  | { kind: 'orca.close'; session: SessionKey }
  /** iTerm2 opens a tab, or a split of one, with an empty shell; a session's start opens its own when none is. */
  | { kind: 'iterm.tab'; window: string; tab: number }
  | { kind: 'iterm.split'; window: string; tab: number; split: number }
  /** The tab closes: its shells and all under them end with no hook, while an agent in a multiplexer runs on under its
   *  server. */
  | { kind: 'iterm.closeTab'; window: string; tab: number }
  /** The watch reports the tab, or one of its splits, as selected. */
  | { kind: 'iterm.select'; window: string; tab: number; split?: number }
  /** iTerm2's process ends and none starts: its server goes to launchd, and every session runs on. */
  | { kind: 'iterm.relaunch' }
  /** Every client of the session's tmux session ends. */
  | { kind: 'tmux.detach'; session: SessionKey }
  /** A client of the session's tmux session starts in the tab, used now. */
  | { kind: 'tmux.attach'; session: SessionKey; window: string; tab: number }
  /** The person's own pane moves, which the devices run no command for. */
  | { kind: 'tmux.selectPane'; session: SessionKey }
  | { kind: 'herdr.focus'; session: SessionKey }
  /** herdr's server, its clients and agents end with no hook; then a new client in the same tab, a new server, and each
   *  herdr session started again on a new pane, with its start hook and herdr's report. */
  | { kind: 'herdr.restart' }
  /** The devices stop and start again on the same root, sessions and dial. */
  | { kind: 'devices.restart' }
  /** Tier A only: the devices stop, and the port closes while the dial stays plugged in, as when the desktop app quits. */
  | { kind: 'devices.stop' }
  /** Tier A only: the devices start again on the same root, sessions and dial, after a `devices.stop`. */
  | { kind: 'devices.start' }
  /** Tier A only: a moment the checks name by its label; nothing happens at it. */
  | { kind: 'look' }
  /** Tier A, the Pro only: the person swipes up from the bottom until Home is on the glass. The round has no Home. */
  | { kind: 'home' }
  /** Tier A only: a Harness agent's turn starts, ends with its last answer, or fails, as the core's cards tell the devices. */
  | { kind: 'harness.turn'; session: SessionKey; event: 'start' | 'end' | 'error'; lastAnswer?: string }
  /** Tier A only: the next `count` frames of kind `t` the daemon writes to the dial never reach it, as bytes lost on the
   *  Pro's USB link. One when `count` is unset. */
  | { kind: 'lose'; t: string; count?: number }
  /**
   * With `until`, the wait ends once it holds and `ms` is only its limit: one that reaches it is a failing result.
   * Without, `ms` is the person's own timing.
   */
  | { kind: 'wait'; ms: number; until?: Until }
)
/** What a wait ends on. `ring`: what the dial has received from the scenario's start, as a ring check reads it, its
 *  `apart` too, so a wait ends only once the other pages count theirs. `apps`: the Apps screen alone, as a person reads
 *  it before a pick: an apps frame since the last step shows that page and counts exactly these pages' agents, so a
 *  screen left from before a restart is not the devices' count. */
export type Until =
  | { kind: 'ring'; page: Page; expect: SessionKey[]; apart?: SessionKey[] }
  | { kind: 'apps'; shown: Page; counts: Partial<Record<Page, number>> }
export type StepOf<K extends StepKind> = Extract<Step, { kind: K }>

export const CHECK_KINDS = ['ring', 'focus', 'still', 'open', 'state', 'voice', 'refused', 'recap', 'cost', 'scroll', 'logged', 'face',
  'screen', 'text', 'steady', 'opensIn'] as const
export type CheckKind = (typeof CHECK_KINDS)[number]
export type Check = { id: string; dim: Dimension; after?: Label; at?: Label } & (
  /**
   * apart: sessions on other pages (a terminal's), each counted there as a row of its own. The dial is sent no list of a
   * page it has not picked, so they are read from the `apps` frame's counts: one merged into this page's rows is missing there.
   */
  | { kind: 'ring'; page: Page; expect: SessionKey[]; timed?: true; apart?: SessionKey[] }
  | { kind: 'focus'; session: SessionKey; noBounce?: true }
  | { kind: 'still'; ms: number }
  /** tab: iTerm2 only, the label a select must name when the session's client moved to another tab (I13, IH2).
   *  brings: iTerm2 only, a rest on tmux's or herdr's page with the agent's app behind brings it, as a tap does, and is
   *  graded as one (Diego 2026-11-26, docs/plans/2026-11-26-dial-mux-host-pages-design.md §4). */
  | { kind: 'open'; session: SessionKey; link: boolean; tab?: string; brings?: true }
  /** failed: the agent's last turn ended in an error, as the device shows it (the round's turn.error, the Pro's flag). */
  | { kind: 'state'; session: SessionKey; state: 'working' | 'needs-you' | 'done' | 'idle' | 'failed' }
  /** path: the words must reach the session by it; one by another path does not reach it, and counts against once. */
  | { kind: 'voice'; session: SessionKey; text: string; path?: Delivery['path'] }
  /** Words to the session on the dial's face, whose row takes no voice: the dial refuses them itself, as both firmwares
   *  do, showing `text`, their own words; it sends no voice.begin, and the words reach no session. */
  | { kind: 'refused'; session: SessionKey; text: string }
  | { kind: 'recap'; session: SessionKey; text: string }
  | { kind: 'cost' }
  /** The window that holds the session's shell ran scroll lines for that shell while it was active. */
  | { kind: 'scroll'; session: SessionKey }
  /** The devices logged SKIPPED_SCROLL and a reason: pass/fail. */
  | { kind: 'logged' }
  /** From its `after` on, the carousel refused no tile and never held tiles with none on the face: pass/fail. */
  | { kind: 'face' }
  /** The Pro's top frame at the window's end: each field given matches (tabId: the page of an app's ring). */
  | { kind: 'screen'; view?: ProView; tab?: ProTabKind; tabId?: Page; agent?: SessionKey }
  /** The Pro's screen at the window's end: `shows` is among its texts and `hides` is not. */
  | { kind: 'text'; shows?: string; hides?: string }
  /** From its `at` (else its `after`) on for `ms`, no run of the Pro's scene changes: a still screen, not an animation. */
  | { kind: 'steady'; ms: number }
  /** Every `agent.open` the Pro sent from its `after` on names an agent of that page. */
  | { kind: 'opensIn'; page: Page }
)

export interface Scenario {
  id: string; app: App; title: string; dims: Dimension[]; platforms: Platform[]; tiers: Tier[]; heldOut: boolean
  sessions: SessionDef[]
  /** front defaults to `app`. accessibility false: Harness Device is not granted it, so no window title is read. */
  world?: { front?: App | 'other'; chatgptInstalled?: false; linkFails?: LinkedApp[]; accessibility?: false
    /** The editor was started from Terminal (`code .`, `cursor .`). */
    launchedFrom?: 'terminal-app'
    /** The Harness extension is not installed, so no window opens a stream (V13). */
    extension?: false
    /** watchFocus false: Orca's CLI has no `terminal watch-focus`. plugin false: the Harness plugin is not installed in
     *  Orca, so no `dial` stream opens (O13). noIdentity: the worktrees Orca gives no identity, which its plugin names by
     *  their id (2 of the 14 on Tony's Mac, docs/plans/2026-11-23-dial-orca-chats-design.md, Task 0). */
    orca?: { watchFocus?: false; plugin?: false; noIdentity?: string[] }
    /** Harness's `CODEX_HOME` is the ChatGPT app's Codex home, as on a computer that never set it. Tier A only. */
    codexHome?: 'app' }
  steps: Step[]; checks: Check[]
  /** Checks that name a ghost session, so they must fail: they prove a check can fail with its evidence. Never scored. */
  probes: Check[]
  /** Tier B: on a daemon of its own. */
  fresh?: true
  /** Unset: both, as parity is the rule. A round-only scenario says why in a comment. */
  devices?: Device[]
}

/** Every delivery path, with its target: the Claude mod's inbox, the core's turns.send, the Codex queue, typed words. */
export interface Delivery { at: number; path: 'mod' | 'turns' | 'codex' | 'typed'; target: SessionKey | null; text: string }
/** A frame of the Pro's nav stack (pod_nav.h pod_view_t), as the sim names it. */
export type ProView = 'tabs' | 'tab' | 'agent' | 'recap' | 'talk' | 'inbox'
/** A frame's tab: POD_TAB_RECENT, POD_TAB_APP, else a swarm's. */
export type ProTabKind = 'recent' | 'app' | 'swarm'
/** The Pro sim's `screen` answer: what the person sees (docs/plans/2026-12-07-pro-app-eval-design.md, "Screen"). */
export interface ProScreen {
  /** Bottom first: the last frame is on the glass. tabId: the app id of an app's ring, a swarm's id, absent for Recent. */
  stack: Array<{ view: ProView; tab?: ProTabKind; tabId?: string; agent?: string }>
  /** The Needs you card screen, drawn over the stack; rows: its rows' ids, in order. */
  card: { up: boolean; rows: string[] }
  /** The app whose ring the daemon sends (`app_shown`), '' for none. */
  appShown: string
  /** The last `apps` frame's list, each app's agents as the model lists them for its room (pod_app_agents). failed: its
   *  last turn failed (pod_agent_t failed), which the Pro draws while the agent is idle or Done (ph_room_scene). */
  apps: Array<{ id: string; count: number;
    agents: Array<{ id: string; name: string; state: 'idle' | 'working' | 'asking' | 'done' | 'offline'; failed: boolean }> }>
  /** The frame's hit list. action: the pod_action_t name, lower case, without POD_A_ (`pick_app`, `next`). */
  hits: Array<{ action: string; x: number; y: number; w: number; h: number; arg: number; id: string }>
  /** The scene's runs in order. text: on text runs alone, display-converted, one wrapped line each, at most 128 bytes. */
  runs: Array<{ kind: number; x: number; y: number; w: number; h: number; colour: number; text?: string }>
}
/** What a driver observed. `at`: ms since the scenario's start (virtual in tier A, wall in tier B). */
export interface Seen {
  frames: Array<{ at: number; message: Record<string, unknown> }>
  /** refused: the carousel model's refused tiles so far (dialCarousel.ts); hint: the round's line under its face while it
   *  shows (ui_habitat.c `s.hint`). The Pro's: page is the app of its room shown, `recent`, `home` or `tabs`; active the
   *  top agent frame's agent; refused always 0; and its screen. */
  faces: Array<{ at: number; page: string; tiles: string[]; active: string | null; refused: number; hint?: string; screen?: ProScreen }>
  /** The frames the dial wrote to the daemon; tier A's alone. */
  sent?: Array<{ at: number; message: Record<string, unknown> }>
  /** ok: the command succeeded. */
  commands: Array<{ at: number; argv: string[]; ok: boolean }>
  deliveries: Delivery[]
  steps: Array<{ at: number; index: number; kind: StepKind; label?: Label }>
  cost?: { cpuPercent: number; loopP99Ms: number; leftovers: number }
  /** Each message on an editor window's stream, both ways, and on the watch's tabs stream (window `tabs`). */
  streams?: Array<{ at: number; window: string; line: Record<string, unknown> }>
  /** Each devices log line; absent: the driver saw none. */
  logs?: Array<{ at: number; line: string }>
}
// `device` is optional wherever it sits: absent is the round, so a results file from tier B or from before the Pro reads
// as the round's, and the files nobody may read typecheck unchanged.
export interface CheckResult {
  tier: Tier; platform: Platform; scenario: string; device?: Device
  /** `<id>.<part>`, or `<id>` for a D7 check. */
  check: string
  app: App; dim: Dimension; heldOut: boolean
  /** 0..1. */
  score: number
  /** Latency or cost threshold: reported, never asserted in tier B, since it depends on the runner. */
  timed: boolean
  ms?: number | null
  /** What was observed, one line each; empty when nothing was. */
  evidence: string[]
}
/** A voice prompt delivered to a session other than the step's target: it fails the whole run. */
export interface WrongSend { tier: Tier; platform: Platform; scenario: string; device?: Device; target: SessionKey;
  got: SessionKey | null; path: Delivery['path']; at: number }
/** A scenario × platform the injected platform cannot drive, or the catalog leaves out: out of the scores, neither pass nor fail.
 *  check: set, the gap is that check's alone (one the Pro has not, as `face`), and the run's other results stand. */
export interface CoverageGap { tier: Tier; platform: Platform; scenario: string; device?: Device; app: App; heldOut: boolean;
  reason: string; check?: string }
/** The prefix of the gap reason every Pro run gets when the Pro sim did not build. */
export const SIM_BUILD_GAP = 'the Pro sim did not build: '
/** The Pro sim died or gave no answer in time at a step: it fails the whole run, as a wrong-session send does. */
export interface SimFault { tier: Tier; platform: Platform; scenario: string; device: 'pro'; step: string; stderr: string }
/** The scenario and step of a held-out run's sim fault in the report, whose stderr is empty: it names nothing of the run. */
export const HELD_OUT_RUN = 'held out'
export interface RunResults { schema: 1; results: CheckResult[]; wrongSends: WrongSend[]; gaps: CoverageGap[]; simFaults?: SimFault[] }
/**
 * checks: keyed by resultKey. apps: each subset's app scores, keyed `a` (tier A, every platform at once, as it runs them
 * all by injection) or `b/<platform>`, so a run is compared only with the subsets it drove.
 */
export interface Baseline { schema: 1; checks: Record<string, number>
  /** One written before an app joined the eval has no entry of it. */
  apps: Record<string, Partial<Record<App, number | null>>> }
export interface AppScores {
  score: number | null; dims: Record<Dimension, number | null>
  /** That app's tier × platform × scenario runs left out for a gap. */
  leftOut: number
}
export interface Group { device?: Device; app: App; dim: Dimension; scenario: string; pointsLost: number; checks: string[] }
/** A device's four tables. byPlatform's key: `<tier>/<platform>`. */
export interface DeviceScores {
  apps: Record<App, AppScores>; heldOut: Record<App, AppScores>
  byTier: Record<Tier, Record<App, AppScores>>; byPlatform: Record<string, Record<App, AppScores>>
}
/** The round's tables are the report's own fields, as before the Pro; the Pro's sit in `pro`. */
export interface Report extends DeviceScores {
  schema: 1
  gate: { passed: boolean; wrongSends: WrongSend[]; simFaults?: SimFault[] }
  pro?: DeviceScores & { heldOutChanged: number; heldOutGaps: HeldOutGap[] }
  /** The firmware the Pro sim was built from, never its folder (a path under the home names the person); reason: why it
   *  was not built. */
  proSim?: { firmware: ProSimFirmware; commit: string | null; reason?: string }
  /** groups ranked, most points lost first. */
  failing: Array<CheckResult & { pointsLost: number }>; groups: Group[]
  /** The main set's: a held-out gap counts in its table's left out, and only its reason is given, in heldOutGaps. */
  gaps: CoverageGap[]
  /** The round's held-out runs left out; the Pro's are in `pro`. */
  heldOutGaps: HeldOutGap[]
  /** Each tier the eval command did not run, and why. */
  skipped?: Array<{ tier: Tier; reason: string }>
  /**
   * apps: keyed by subset, as the baseline's, for each subset this run drove and graded. checks: the main set's; the
   * held-out ones that changed are only counted, so the report shows nothing of them to fix by. notGraded: each subset
   * this run drove whose every run was left out whole, as the Pro's when its sim did not build.
   */
  delta: { apps: Record<string, Record<App, { before: number | null; after: number | null }>>;
           checks: Array<{ key: string; before: number | null; after: number | null }>; heldOutChanged: number
           notGraded?: string[] }
}
/** The held-out runs left out for one reason, with their tiers and platforms and how many: no scenario is named, so
 *  whoever fixes the main set learns none of them. */
export interface HeldOutGap { reason: string; tiers: Tier[]; platforms: Platform[]; runs: number }
export interface Verdict { ok: boolean; message: string }
export interface EvalDriver {
  readonly tier: Tier
  /** Absent: the round. */
  readonly device?: Device
  /** Time 0: devices up, dial welcomed, page and front set. */
  start(scenario: Scenario, platform: Platform): Promise<void>
  step(step: Exclude<Step, { kind: 'wait' }>): Promise<void>
  /** Let the world run up to ms, or until `until` holds. */
  settle(ms: number, until?: () => boolean): Promise<void>
  /** Still read after stop(). */
  seen(): Seen
  gaps(): string[]
  /** The Pro sim's deaths and silences so far, each with the step and the sim's stderr. Still read after stop(). */
  faults?(): Array<{ step: string; stderr: string }>
  stop(): Promise<void>
}

/**
 * The session as defined, refused when it runs in a place its app has not: only Cursor has an agent of its own, iTerm2's
 * places are its alone and it has none of the editors', and an iTerm2 session's tmux is its place, not `tmux: true`.
 */
function owned<S extends Pick<SessionDef, 'app' | 'place'> & Pick<Partial<SessionDef>, 'tmux'>>(s: S): S {
  if (s.place === 'agent' && s.app !== 'cursor') throw new Error(`${s.app} has no agent of its own: only Cursor's sessions run in place 'agent'`)
  if (s.app !== 'iterm' && isItermPlace(s.place)) {
    throw new Error(`${s.app} has no ${s.place} place: only iTerm2's sessions run in a tab, tmux or herdr`)
  }
  if (s.app === 'iterm' && s.place !== undefined && !isItermPlace(s.place)) {
    throw new Error(`iTerm2 has no ${s.place} place: its sessions run in a tab, tmux or herdr`)
  }
  if (s.app === 'iterm' && s.tmux) throw new Error("an iTerm2 session's tmux is its place: tmux: true is refused")
  return s
}

export function engineOf(s: Pick<SessionDef, 'app' | 'engine' | 'place'>): Engine {
  return owned(s).engine ?? (s.app === 'chatgpt' ? 'codex' : s.app === 'cursor' && s.place === 'agent' ? 'cursor' : 'claude')
}

/** An editor session's place; undefined for every other app. */
export function placeOf(s: Pick<SessionDef, 'app' | 'place'>): Place | undefined {
  // owned refuses an iTerm2 place on an editor's session.
  return (EDITORS as readonly App[]).includes(owned(s).app) ? s.place as Place | undefined ?? 'terminal' : undefined
}

/** An iTerm2 session's place, `tab` when unset; undefined for every other app. */
export function itermPlaceOf(s: Pick<SessionDef, 'app' | 'place'> & Pick<Partial<SessionDef>, 'tmux'>): ItermPlace | undefined {
  // owned refuses an editor's place on an iTerm2 session.
  return owned(s).app === 'iterm' ? s.place as ItermPlace | undefined ?? 'tab' : undefined
}

/**
 * The wire's names for the pages the session's row is on: its app's, and for an agent in tmux or herdr (an iTerm2
 * session in that place, or a Claude Code in the person's tmux in an editor's terminal or an Orca pane) that
 * multiplexer's too, as one tmux page and one herdr page count their agents across every terminal app (Diego's
 * 2026-11-26 rule, docs/plans/2026-11-26-dial-mux-host-pages-design.md, §1).
 */
export function sessionPages(s: SessionDef): string[] {
  if (s.harness) return ['harness']
  const place = itermPlaceOf(s)
  const nest = place === 'tmux' || place === 'herdr' ? place : s.tmux ? 'tmux' : undefined
  return nest === undefined ? [PAGE[s.app]] : [PAGE[s.app], nest]
}

/** The agent id the daemon's observed sources give this session: its engine's. No hook names a resting Orca chat, so its
 *  row is Orca's own, by its Orca session (cable/hosts/orcaChatSource.ts rowOf). A Harness agent's is the core's, its id. */
export function agentIdOf(s: Pick<SessionDef, 'app' | 'id' | 'engine' | 'place' | 'chat' | 'harness'> & { key?: SessionKey }): string {
  if (s.harness) return s.id
  if (s.chat !== 'resting') return observedAgentId(engineOf(s), s.id)
  if (s.key === undefined) throw new Error('a resting Orca chat is named by its key')
  return observedAgentId('orca', orcaAgentSessionId(s.key))
}

/** The handle of the terminal Orca first lays the session out in: a fixed made-up one from the key's bytes. */
export function orcaTerminalHandle(key: SessionKey): string {
  const bytes = Buffer.from(key).toString('hex')
  if (bytes.length > 12) throw new Error(`session key ${key} is longer than 6 bytes`)
  return `term_00000000-0000-4000-8d00-${bytes.padStart(12, '0')}`
}

/** The handle of the terminal Orca lays the session out in at Orca's nth launch (0: its first), one count per world in
 *  both tiers and the checks. A relaunched Orca gives each pane a new terminal, a session first started after it too,
 *  so a check that reads an old handle grades a pane that is gone. */
export function orcaPaneHandle(s: Pick<SessionDef, 'key' | 'handle'>, launch: number): string {
  const first = s.handle === undefined || s.handle === 'none' ? orcaTerminalHandle(s.key) : s.handle
  if (launch === 0) return first
  if (!Number.isInteger(launch) || launch < 0 || launch > 9 || !first.includes('-8d00-')) {
    throw new Error(`${s.key} has no handle at launch ${launch}`)
  }
  return first.replace('-8d00-', `-8d0${launch}-`)
}

/** The handle its hooks name at that launch: none for `handle: 'none'`, nor for a chat, which no terminal holds. */
export function hookHandle(s: Pick<SessionDef, 'key' | 'handle' | 'chat'>, launch: number): string | undefined {
  return s.handle === 'none' || s.chat !== undefined ? undefined : orcaPaneHandle(s, launch)
}

/** Orca's id of the worktree, as `terminal list` prints it, in both tiers. */
export function orcaWorktreeId(worktree: string): string {
  return `eval-repo::/work/eval-${worktree}`
}

/** The Orca session of the session's agent, as its hooks name it (ORCA_AGENT_SESSION_ID) in both tiers: a chat's
 *  `orcaSessionId` in `orca agent list`. */
export function orcaAgentSessionId(key: SessionKey): string {
  return `eval-orca-${key}`
}

/** A run's name: the scenario's id for the round, so its baseline keys stay as they were, and `pro:<id>` for the Pro. */
export function scenarioKey(device: Device | undefined, id: string): string {
  return device === 'pro' ? `pro:${id}` : id
}

/** A result's key in the baseline: tier/platform/scenario/check, the scenario named by scenarioKey. */
export function resultKey(r: Pick<CheckResult, 'tier' | 'platform' | 'scenario' | 'check' | 'device'>): string {
  return `${r.tier}/${r.platform}/${scenarioKey(r.device, r.scenario)}/${r.check}`
}
