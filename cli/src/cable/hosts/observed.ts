import { createHash } from 'node:crypto'
import { basename, dirname, join, resolve } from 'node:path'
// Types only: the devices process must not load core code.
import type { ObservedAsked, ObservedEvent, ObservedHookEvent } from '../../core/observedHook.js'
import { RunningSubagents, SUBAGENT_TIMEOUT_MS, SUBAGENTS_MAX } from '../../engines/kit/runningSubagents.js'
import { windowsShape } from '../../engines/kit/transcriptOpen.js'
import type { TrustedCodexHome } from '../../lib/codexProfiles.js'
import { truncateUtf8 } from '../../lib/deviceRecentTrim.js'
import type { DialOtherApp, DialWaitCleared } from '../../lib/dialUsageContract.js'
import { agentCommandOwnershipSnapshot, type AgentCommandOwnershipSnapshot } from '../../lib/engineBin.js'
import { externalEvidence } from '../../lib/sessionSearch/evidence.js'
import type { OpenSessions, SessionOwner, SessionRows } from '../../lib/sessionSearch/external.js'
import { type fileStamp, within } from '../../lib/sessionSearch/externals/support.js'
import type { ExternalEngine, RunningProcess } from '../../lib/sessionSearch/externals/types.js'
import { errorKind } from '../../lib/log.js'
import { maskSecrets } from '../../lib/secretMask.js'
import { cutMasked, maskCut } from '../../lib/secretMaskCut.js'
import { clarifies } from '../noticeRules.js'
import { QUOTA_TEXT_MAX } from '../quotaStop.js'
import { roundDrawable } from '../roundGlyphs.js'
import type { HostAdapter, Outer, Pane, Place } from './adapter.js'
import { approves, hasCapturedForm, wholeSummary } from './approvedCommand.js'
import { homeOf } from './claudeRenderer.js'
import { type ClarifySent, ClarifyTurns, isClarifyStart } from './clarifyTurn.js'
import { CODEX_THREAD, type CodexQueue, type CodexQueueFailure, type CodexRan } from './codexQueue.js'
import type { Served, ServedAsk, ServedClient } from './codexServed.js'
import { enginePlace, type Place as RanIn, type PlaceRow, underPlace } from './enginePlace.js'
import { agentPlaceName, APP_BUNDLES, detectApp, detectHost, EXTENSION_TAB, inOrca, otherProduct, ownHints, UNKNOWN_APP } from './hostDetect.js'
import type { Delivery } from './inbox.js'
import type { KeptPlaces, Starts } from './keptPlaces.js'
import { answerEngine, type AnswerEngine, type CodexFailure, type TurnUnread } from './lastAnswer.js'
import { MUSE_CONSOLE } from './museConsole.js'
import { MAX_TITLE } from './observedTitle.js'
import { bundleOf, type OpenTarget } from './open.js'
import { MAX_TEXT } from './orca.js'
import { FRESH_WITHIN_MS, type Nested, type NestedLookup, type NestedPlace, type OuterLookup } from './outer.js'
import type { SessionRecord } from './record.js'
import { parentChain, type ProcessName, scanLearnsApps } from './scannedApp.js'
import { isTabApp, type TabTty } from './tabs.js'
import { type Caps, type HostAgent, type HostAgentState, type HostSource, isAdapterRefusal, isTabsReason, type Nest, type PaneSwitch,
  type SendKind, type PaneTell, type SendResult, type TabsReason, type TypeResult } from './types.js'

export { detectHost, hostDisplayName } from './hostDetect.js'

const NAMESPACE = '6f1d0c3e-5b7a-4c92-8e41-3a9d7b2f60c8'
const MAX_SESSIONS = 50
/** How often a Muse Code's log is asked whether the turn its Stop was heard of is over. */
const MUSE_CHECK_MS = 1_000
/** Muse Code conversations whose look is kept: the newest. */
const MAX_MUSE_LOOKS = 200
/** How long a look's process table stands for the next while every process judged runs: just under a minute, as looks come
 *  every 30 s and with each open scan, once a minute. */
const TABLE_FRESH_MS = 59_000
const END_DELAY_MS = 10_000
const NO_GENERATION_TTL_MS = 12 * 60 * 60 * 1000
/** The dial's card is small; keep what it can show. */
const ANSWER_CHARS = 300
/** How much of an answer is masked for its card: a transcript's answer runs to 256 KB and opencode's to 1 MB, 5-30 ms of
 *  masking on the devices' event loop for 300 characters shown. */
const MASKED_CHARS = 4096
/** The core's Stop grace (STOP_HOOK_GRACE_MS, core/turns/turnHooks.ts, which this process must not load): Claude's
 *  transcript can lag its Stop hook, and an answer read at once is the last turn's or none. A turn is told done only
 *  once it passed with no word of the turn going on: a Stop another Stop hook keeps going is followed at once by a
 *  prompt or a next turn, and the dial would sound for a turn that never ended. */
const ANSWER_GRACE_MS = 1_500
/** How long a stop of a session whose Stop hook reports waits for its report: the plugin's hook times out at 5 s, and
 *  a report not here a second later is not coming (Part 5, decision 18). */
export const REPORT_WAIT_MS = 6_000
/** A turn a yes keeps going is told done once it was quiet this long, or this long after the yes at most (Part 5,
 *  decision 12). */
export const CONTINUE_QUIET_MS = 10_000
export const CONTINUE_MAX_MS = 120_000
/** A turn's hook runs before the engine marks the turn begun in its record: a turn younger than this may still read idle. */
const TURN_SETTLE_MS = 2_000
/** The tool call's line reaches the transcript just after its permission hook ran, and nobody answers a prompt sooner than
 *  this: a write that soon after the prompt is the asking's own, not the app's answer. */
const ASK_SETTLE_MS = 1_000
/** How long a turn pass waits for its transcripts' stamps in all: a stat can hang on a stalled network share, and the
 *  pass runs every 3 s. And a Clarify for its agent's record, in all. */
const STAMP_WAIT_MS = 1_000
/** Codex runs its PermissionRequest hook before it reads the session's "don't ask again" answers, and nothing it sends
 *  says the person gave one: the same tool and line asked again in the session rings no dial that opened no dialog
 *  (harness-pm, 2026-11-27). At most this many a session, the oldest forgotten first. */
const CODEX_ASKS_KEPT = 64
/** The tool Codex queues a question with and works on past (deviceClaude/codexAsked.ts, #5621): its rollout grows while
 *  the question waits, so only its turn's own end closes the wait. */
const QUEUED_ASK = 'request_user_input_async'
/** The tools that ask the person a question; any other's prompt asks for leave to run it. */
const QUESTION_TOOLS: ReadonlySet<string> = new Set(['AskUserQuestion', 'request_user_input', QUEUED_ASK])
/** The outside agents kept unlisted for their stop mid-turn, so a tap on its row reaches their place: past it, the oldest
 *  goes, as Needs you keeps at most as many stopped rows (FAILED_KEPT, #5545). */
export const STOPS_KEPT = 64
/** The firmware's activity line, `activity[100]` (ui_habitat.c), less its terminating zero: it cuts a longer one there. */
const LINE_BYTES = 99
/** A tty read that failed (`ps` timed out under load, or did not run) is tried again on a later event, no sooner than this:
 *  a busy machine is not handed one more `ps` per hook. */
const TTY_RETRY_MS = 10_000
/** How long a tap or a rest on an agent nested in a multiplexer waits for its client's place, read afresh, before it acts
 *  on what it holds: the open keeps 300 ms of the eval's full-score 1 s (PM, 2026-11-24). tmux's fresh lookup took
 *  p95 156 ms on macOS (docs/plans/2026-11-24-dial-iterm2-tab-and-restart-plan.md, Measured). */
export const OUTER_FRESH_WAIT_MS = 700

/** Voice at a Claude Code session no route reaches, while Harness's plugin is not on in the session's own home. It fits
 *  the Pro dial's 600 px line, which cuts a longer one. */
/** Those whose hooks tell that a turn is over (engines/<name>/contract.ts). Claude Code's, Codex's and Muse Code's idle is known (idleKnown). */
const TELLS_END: ReadonlySet<string> = new Set(['cursor', 'agy', 'commandcode', 'copilot', 'devin'])
export const CLAUDE_PLUGIN_OFF = 'For voice, run: harness device claude enable'
/** The same with the plugin on: the session's mod does not poll, as in a session started before the plugin was. */
export const CLAUDE_RESTART = 'Restart Claude Code for voice.'
/** How long a card's press waits for a mod that may still poll (routeSoon), as words wait for its next poll (inbox.ts). */
const MOD_WAIT_MS = 5_000
/** Harness's plugin in a Claude Code home's settings (claudePluginState). */
type PluginState = 'on' | 'off' | 'unknown'

/** What a turn's start was: a prompt a person typed, one another session sent or the engine submitted itself, the dial's
 *  own words, or its Clarify, which is not the person there and answers nothing (Diego, 2026-11-30): each start that takes a
 *  Clarify's record, sure to be its own or not (promptSource). */
export type PromptSource = 'person' | 'relayed' | 'dial' | 'clarify'
/** The mod holds the dial's words until a long turn is over: a turn that starts later than this is not theirs. */
const DIAL_PROMPT_TTL_MS = 600_000
/** The dial's words a session holds before a turn starts for them: one that never starts a turn holds no more. */
const MAX_DIAL_PROMPTS = 8
/** The dial's words are on their way to a session until it rested this long after them (wordsOut). */
export const WORDS_SETTLE_MS = 5_000
/** The agents whose words on their way are kept: past it, the one sent to longest ago is forgotten. */
const WORDS_KEPT = 64
/** Why a tab's words were not sent, where they may have been typed (tabsType.ts): a write that was not answered, whose
 *  stream ended under it, or whose script failed in Harness Device, its event sent. The same reasons are said of what
 *  stopped before the write: not told apart here, and nothing closes a card on a guess. */
const MAYBE_TYPED: readonly TabsReason[] = ['no-answer', 'no-stream', 'no-session']

/**
 * The dial's line for a prompt that waits: what it asks, and the app to answer it in. What the round dial cannot draw is a
 * `?`, and the summary is cut, never the app: the line is all that tells the person where the prompt is answered.
 */
export function askedLine(summary: string, host: string): string {
  const where = ` · answer in ${host}`
  const room = LINE_BYTES - Buffer.byteLength(where)
  const shown = roundDrawable(summary)
  return `${Buffer.byteLength(shown) <= room ? shown : `${truncateUtf8(shown, room - Buffer.byteLength('…'))}…`}${where}`
}

/** A name-based UUID (v5 layout, SHA-1) of engine + sessionId, so the same session always gets the same id. */
export function observedAgentId(engine: string, sessionId: string): string {
  const ns = Buffer.from(NAMESPACE.replace(/-/g, ''), 'hex')
  const h = createHash('sha1').update(ns).update(`${engine}\0${sessionId}`).digest()
  h[6] = (h[6] & 0x0f) | 0x50
  h[8] = (h[8] & 0x3f) | 0x80
  const x = h.subarray(0, 16).toString('hex')
  return `${x.slice(0, 8)}-${x.slice(8, 12)}-${x.slice(12, 16)}-${x.slice(16, 20)}-${x.slice(20, 32)}`
}

/** An outside agent's answer as the dial's card keeps it, opencode's and Orca's chats' too: masked before the cut, as a
 *  key cut first would leave a part no shape matches any more, then cut by code point, never through a mask. A text [cut]
 *  at its end by its maker (Orca's preview), or here past its first 4 KB, drops the run at that cut and ends in `…`; a
 *  private key in what is masked runs to its end. */
export function cutAnswer(text: string, cut = false): string {
  if (!cut && text.length <= MASKED_CHARS) return cutMasked(maskSecrets(text).text, ANSWER_CHARS, '…')
  const kept = maskCut(text.slice(0, MASKED_CHARS), { tail: true }).text
  return cutMasked(kept.endsWith('…') ? kept : `${kept}…`, ANSWER_CHARS, '…')
}

/** The name of an agent with no title: its folder's, else its engine (a folder such as `/` has no name). */
function folderName(cwd: string | undefined, engine: string): string {
  return (cwd && basename(cwd)) || engine
}

/** The engines whose place is noted: a stop mid-turn is told of these alone (#5545). */
const placed = (engine: string): engine is 'claude' | 'codex' => engine === 'claude' || engine === 'codex'

export interface ObservedDeps {
  now(): number
  /** Only macOS gives a process an inherited bundle id (__CFBundleIdentifier): elsewhere the hook works it out (ownHints). */
  platform: NodeJS.Platform
  /** The machine's processes, read once for every session (externals/support.ts listProcesses); none when unreadable. Each
   *  one's parent and command line tell the place an engine ran in (enginePlace.ts), never kept or logged. The 3 s check
   *  reads their parents, command lines (on Windows the PTY host's argv of each) and starts too, only while an agent waits
   *  on a shell prompt its own hook told of (clearByProcess). */
  processes(): Promise<readonly (PlaceRow & Pick<RunningProcess, 'started'> & { nativeArgv?: readonly string[] })[]>
  /** Which files each engine's commands are (externals/support.ts engineFiles), read in line when absent. */
  ownership?(): Promise<AgentCommandOwnershipSnapshot>
  /** Whether a transcript shows its last turn under way (lastAnswer.ts readTurnOpen), read once for a Claude Code or Codex
   *  whose process died mid-turn by its hooks, or why it could not tell. Absent, no stop is told. */
  turnOpen?(engine: 'claude' | 'codex', path: string): Promise<boolean | TurnUnread>
  /** Codex's failure on its rollout's newest task end (lastAnswer.ts readCodexFailure), or why it could not tell: read once
   *  as its owner reads a Codex turn over, as Codex runs no Stop for a turn that fails (#5547). Absent, no failure is read. */
  turnFailure?(path: string): Promise<CodexFailure | null | TurnUnread>
  /** That agent died mid-turn, its place alive, and is listed no more (#5545): told once, after the read. */
  stopped?(agent: HostAgent): void
  /** A stop kept for that agent is over: its place closed, or a session started under it (`place`); or it was the oldest
   *  past STOPS_KEPT (`kept`). */
  stopClosed?(agentId: string, why: 'place' | 'kept'): void
  /** Whether a pid is running: for a session whose process has no generation to read (a start the table could not give), and
   *  for a session's process when a hook other than its session-start comes from another (ingest). */
  alive(pid: number): boolean
  openSessions: Pick<OpenSessions, 'owners' | 'ownersNow' | 'owner' | 'busy'>
  sessionRows: Pick<SessionRows, 'find'>
  /** The last answer in a transcript (lastAnswer.ts), asked only for the engines answerEngine names. */
  lastAnswer(engine: AnswerEngine, path: string): Promise<string | undefined>
  /** A Muse Code session's log (museOpen.ts), which its hooks do not name and which is not there before its first prompt.
   *  Absent, its answer is not read. */
  museLog?(sessionId: string): Promise<string | null>
  /** Whether a Muse Code session's last turn is over by its log (museOpen.ts museOver). */
  museOver?(sessionId: string): Promise<boolean>
  /** A hook of a Muse Code's came from process [pid] (museOpen.ts MuseTold): what the look finds it by where Muse keeps no
   *  record of its open sessions. Whether a dial shows the list now, so one not on it is worth a look. */
  museTold?(sessionId: string, pid: number, at: number): boolean
  /** A transcript's last change (externals/support.ts fileStamp): one that grew while its agent waited was answered. */
  fileStamp: typeof fileStamp
  /** When any of these subagents of a Claude Code session last wrote to its transcript (engines/kit/runningSubagents.ts
   *  newestWrite). Absent, one heard nothing of for 10 minutes runs no more. */
  subagentsWroteAt?(transcriptPath: string, ids: string[]): Promise<number | undefined>
  /** Folders whose sessions are Harness's own (its data folder), as the external sessions are given them: never observed. */
  excluded: readonly string[]
  log(line: string): void
  /** The routes for the dial's voice and tap; absent, an agent is status only. */
  actions?: ObservedActions
  /** The machine's processes by name (scannedApp.ts readProcessNames), read once a look for its walk, its makers and its
   *  nested lookups; rejects when unreadable. Absent, the walk reads its own and no maker is read. */
  table?(): Promise<readonly ProcessName[]>
  /** The app each of these processes runs in, where its parents name one (scannedApp.ts), walked over [rows] when given
   *  (the look's table); absent, nothing is learned. [others] is filled with the product of a pid they name no app for
   *  (ScannedAppDeps.others). */
  apps?(pids: readonly number[], rows?: readonly ProcessName[], others?: Map<number, DialOtherApp>): Promise<ReadonlyMap<number, string>>
  /** For each of these processes on a terminal a multiplexer with a lookup by process made, that host, its maker and
   *  the process's own tty (scannedApp.ts readMadeBy), over the look's table. Absent, the scan asks no nested lookup. */
  madeBy?(pids: readonly number[], rows: readonly ProcessName[]): Promise<ReadonlyMap<number, Omit<Nested, 'pid' | 'rows'>>>
  /** Where the person sees a process the scan found nested, by the process alone (outer.ts NestedLookup), as devices.ts
   *  sends each host to its multiplexer's lookup. Absent, the scan asks no nested lookup. */
  nested?: NestedLookup
  /** What a Claude Code session's own process record gives (record.ts): the name the person gave it, and the Claude
   *  app's id of it; one that rejects gives nothing. Absent, the scan names by folder and places by its app alone. */
  record?(owner: Pick<SessionOwner, 'pid' | 'record'> & { sessionId: string }): Promise<SessionRecord>
  /** Claude Code's own projects folders, the devices' and each Orca account home's by the name Orca gives it, asked at a
   *  voice start alone: a hook's transcript path names a session's home only when its projects folder is one. Absent,
   *  none does. */
  claudeRoots?(): readonly string[]
  /** The tty of a process in a tab app and that process's start (tabs.ts readTabTty), rejecting when `ps` could not be
   *  read; absent (off macOS), no agent has a tab. */
  tty?(pid: number): Promise<TabTty | undefined>
  /** The terminal one process runs on (scannedApp.ts readTtyName), rejecting when it could not be read: for the counts
   *  alone (learnTerminal). Absent on Windows, which names none. */
  terminal?(pid: number): Promise<string | undefined>
  /** The host that made the pseudo-terminal a process runs on (scannedApp.ts readPtyOwner, on Windows
   *  readWindowsPtyOwner), rejecting when the process table could not be read. Absent, no terminal's or multiplexer's
   *  pane is any agent's own. */
  ptyOwner?(pid: number): Promise<string | undefined>
  /** Every owner a scan read, before any is listed. Absent, nothing is told. */
  scanned?(owners: ReadonlyMap<string, SessionOwner>): void
  /** The hc terminal whose foreground is that pid, when exactly one is (hcSource.ts terminalOf). Absent, nothing is
   *  paired. */
  herdrTerminal?(pid: number): string | undefined
  /** For each ask, whether its pid is the TUIs' Codex daemon, and where the person sees the session it runs
   *  (codexServed.ts): none for a pid that is not (no server, any other, or an app's own), whose hook its hints place;
   *  else its client's app, tab and process, when known. One reading of the machine for every ask. Absent, every Codex
   *  hook is placed by its hints. */
  served?(asks: readonly ServedAsk[]): Promise<readonly (Served | undefined)[]>
  /** The place of an agent nested in a multiplexer whose own pty is no tab (outer.ts firstOuter of herdrOuter.ts's,
   *  tmux.ts's and zellij.ts's lookups), by its event's hints and caller: undefined at once when it is not nested; else
   *  the app holding that multiplexer's client, the client's tty and its process, `{}` when none was found, never
   *  rejected; the multiplexer is told first, once the maker's read confirms it. Absent, nothing is learned. */
  outer?: OuterLookup
  /** The hints kept over a restart of each agent's very process (keptPlaces.ts). Absent, none are. */
  kept?: KeptPlaces
  /** When each process of the scan's last look started, from the list that look read. Absent, no kept hints are used. */
  starts?(): Promise<Starts>
}

/** The hints of the panes that take words only on the terminal their host made (Place.ptyOwner): no other caller's
 *  terminal is read. */
const PTY_HINTS = ['WEZTERM_PANE', 'KITTY_WINDOW_ID', 'ZELLIJ_PANE_ID', 'HERDR_PANE_ID', 'ORCA_TERMINAL_HANDLE', 'REX_BLOCK']

/** The variable each multiplexer gives its panes, which a hook's hints carry while it runs in one (askOuter). Not
 *  detectHost: it says herdr for a tmux inside herdr, whose hints carry both. */
const NEST_VARIABLE: Readonly<Record<Nest, string>> = { tmux: 'TMUX_PANE', herdr: 'HERDR_PANE_ID' }

/** Whether a caller's app is learnt from its parents: its hints name none, or name VS Code by TERM_PROGRAM alone, which
 *  Cursor's terminal says too. Only a bundle id tells the two apart: Linux has none, and an editor started from another
 *  app has none once the one it inherited is dropped (hostDetect.ts ownHints). So for Orca by TERM_PROGRAM alone, which
 *  every program started from an Orca terminal keeps unless it sets its own (kitty, the ChatGPT app): Orca stands when
 *  the parents name none. Not on Windows (scannedApp.ts scanLearnsApps): there the hook itself names an app started
 *  from an Orca terminal (notify.mjs lookUpWindowsApp), so a walk would only hold the agent on Other's page until it
 *  answered. */
function walked(hints: Readonly<Record<string, string>>, platform: NodeJS.Platform): boolean {
  const named = detectApp(hints)
  return named === UNKNOWN_APP || (named === 'vscode' && !hints.__CFBundleIdentifier) || (inOrca(hints) && scanLearnsApps(platform))
}

/** Whether an outer answer's client's process is one a raise can bring forward. */
function clientPid(pid: number | undefined): boolean {
  return Number.isSafeInteger(pid) && pid! > 0
}

/** Whether two events' hints are the same, key for key. */
function sameHints(a: Readonly<Record<string, string>>, b: Readonly<Record<string, string>>): boolean {
  const keys = Object.keys(a)
  return keys.length === Object.keys(b).length && keys.every((key) => Object.hasOwn(b, key) && a[key] === b[key])
}

export interface ObservedActions {
  /** The apps an agent may run in, in the order its panes are kept: each verb uses the first pane whose adapter can do it. */
  adapters: readonly HostAdapter[]
  /** The session's mod has a poll open, or closed one moments ago, or the Claude app's wake waits for its first. */
  modReady(sessionId: string): boolean
  /** Whether the session's mod polls within [ms], at once while it is ready (hosts/inbox.ts `polled`). */
  modPolled(sessionId: string, ms: number): Promise<boolean>
  toMod(sessionId: string, text: string): Promise<Delivery>
  /** Whether a tap can open the target here (open.ts can): a pane its adapter brings forward, its app by bundle on macOS
   *  and Windows, or on Linux the agent's window, found by [agentId] (windowOf), as a target names no window. */
  canOpen(agentId: string, target: OpenTarget): boolean
  /** A tap: the agent's pane and its app, in the order the pane's adapter keeps (open.ts). */
  open(agentId: string, target: OpenTarget): Promise<boolean>
  /** Codex's own queue (codexQueue.ts): a thread runs its words as its next turn, and no terminal is typed into. */
  codexQueue: Pick<CodexQueue, 'can' | 'send'>
  /** The Codex homes Harness trusts, asked at each look, deepest first (lib/codexProfiles.ts trustedCodexHomes): its own
   *  (env.CODEX_HOME), the ones it adopted and the profiles the person linked, those a start took off their list too
   *  (accounts/store.ts readFormerCodexHomes). `codex queue` loads a home's config, so a
   *  hook's path never names one: it only picks among these. `orca` marks an Orca account's home, which Orca's own
   *  `orca account list` names (devices/orcaHomes.ts): queued under only where no pane types the session (queueHome). */
  codexHomes(): readonly (TrustedCodexHome & { orca?: boolean })[]
  /** dirname(CLAUDE_PROJECTS_DIR): the home of a session whose transcript path names none in Claude Code's own folders. */
  claudeHome: string
  /** devices/dialSkill.ts claudePluginState: read only at a voice start, never for caps. */
  claudePluginState(settingsPath: string): PluginState
  /** The route (`codex`, `mod`, or the adapter that typed, said by its fixed id) or the refusal, the adapter that
   *  refused in its own sentence or did not send for a reason of the list, and a failed queue's reason and which
   *  `codex` ran. Fixed words or an adapter only: a string from a hook, a pane's id, a binary's path, cannot reach the
   *  log line. */
  count(what: 'mod' | 'waiting' | 'busy' | 'pending' | 'too-long' | 'no-answer' | 'codex' | 'codex-timeout'
    | 'codex-failed (refused)' | `codex-failed (${Exclude<CodexQueueFailure, 'refused'>} · ${CodexRan})`
    | HostAdapter | { refused: HostAdapter } | { notSent: HostAdapter; reason: TabsReason }): void
}

/** What a count says in the log: a fixed word, the adapter that typed by its id, `refused (<its id>)`, or
 *  `refused (<its id> · <reason>)`. */
export function countWord(what: Parameters<ObservedActions['count']>[0]): string {
  if (typeof what === 'string') return what
  if ('notSent' in what) return `refused (${what.notSent.id} · ${what.reason})`
  return 'refused' in what ? `refused (${what.refused.id})` : what.id
}

/** A Codex hook's served ask (Entry.served), which always holds the hook that asked. */
type ServedState = { pid: number; is?: boolean | null; hook: ObservedHookEvent }

/** One of an agent's panes, beside the adapter whose it is. */
interface Located {
  adapter: HostAdapter
  pane: Pane
}

// A held pane (Pane.held) shows the terminal, editor or multiplexer the agent was started from, and whatever is in front
// there: words typed into it would run at another's prompt, and a rest would show something else.
/** The dial's words go to the first pane whose app types now (typing). */
const types = (adapter: HostAdapter, pane: Pane): boolean => !pane.held && !!adapter.type && (adapter.canType?.(pane) ?? true)
/** A rest shows the first pane its app can show now, without coming forward. */
const rest = (adapter: HostAdapter, pane: Pane): boolean => !pane.held && !!adapter.show && (adapter.canShow?.(pane) ?? true)
/** A tap hands the opener the first pane its app brings forward here, before or instead of the app: one after it is
 *  raised once the app came. */
const tapped = (adapter: HostAdapter, pane: Pane): boolean => adapter.tap !== 'after' && adapter.canFocus(pane)

/** A turn a yes keeps going (Part 5, decision 12): `awaited` while the stop the yes blocks is still to come, `heard`
 *  once it came; since the yes, and the latest activity seen. */
interface Continuing {
  phase: 'heard' | 'awaited'
  since: number
  lastActive: number
  /** Its yes may still count a notice rung as its ring (rangInHold). */
  counts: boolean
}

/** Part 5's second look at a stop, on its entry: what the plugin's Stop hook reported (devices.ts `nudge`), and the stop
 *  held for it. Only stopReported and the methods beside it (stopHeard to dropStop) change it. */
interface SecondLook {
  /** Its hook reported a stop: each next stop waits for its own report. */
  reported?: true
  /** A turn-stop heard at `at`, waiting for its report. */
  stopWait?: { at: number }
  /** When a no came before its turn-stop: that stop's report, if the stop comes within REPORT_WAIT_MS. */
  earlyReport?: number
  continuing?: Continuing
}

interface Entry {
  agent: HostAgent
  /** When its state began (a turn's start renews it): how long a turn has run, and since when an agent waits. */
  since: number
  transcriptPath?: string
  /** The folder of its first event that named one, a hook's or the scan's row: where its session started, whose
   *  project settings Claude Code reads, while `agent.cwd` follows each hook. */
  startedIn?: string
  pid: number
  /** Its latest event's host hints: none for a session the scan found, until its first. */
  hints: Readonly<Record<string, string>>
  /** What its latest event's hints name for the dial's counts of the Other page (otherProduct): never the hint itself. None for
   *  a session the scan found, until its first. */
  otherApp?: DialOtherApp
  /** The process its latest event came from: none for a session the scan found, until its first. */
  caller?: number
  /** The Codex home its latest hook said it runs under, null for the default: none for a session the scan found, nor one an
   *  older hook told of (queueHome). */
  codexHome?: string | null
  /** The hc terminal a session the scan found runs in, until its first hook, and the app and multiplexer the scan gave
   *  it, which a pairing that no longer holds puts back. No hook's hints: only locate() reads it. */
  paired?: { address: string; app: string; appPending?: true; nest?: Nest }
  /** The Claude app's id of a session the scan found, from its record, until its first hook: only locate() reads it. */
  hostSession?: string
  /** Every pane an adapter knows it by, from its latest event and its tty, in the adapters' order. */
  panes: readonly Located[]
  /** The process its tty was read for, its latest in a tab app, and that tty once read, with that process's start from
   *  the same read: a tty another way gave (its multiplexer client's) has none. */
  ttyPid?: number
  tty?: string
  ttyStart?: string
  /** The read of ttyPid answered, a tty or none: until then, and once it failed, the agent may be on any tty of its
   *  app's tabs (othersOnTty). */
  ttyRead?: true
  /** When the read of ttyPid began, once that read failed. */
  ttyFailedAt?: number
  /** The caller the host that made its terminal was read for, that host once read (null: none the dial types into), and
   *  when that read began, once it failed (learnPtyOwner). */
  ptyPid?: number
  ptyOwner?: string | null
  ptyFailedAt?: number
  /** The caller and hints its outer place was last asked for (ObservedDeps.outer), while it runs nested: only that ask's
   *  answer lands. `landed` once the client's place did (landOuter). */
  outerAsk?: { pid: number; hints: Readonly<Record<string, string>>; landed?: true }
  /** Its client's place read afresh for a tap or a rest (askAfresh): landing, or landed at `settledAt` (deps.now()). */
  fresh?: { landing: Promise<void>; settledAt?: number }
  /** The app and tab it is seen in, from that answer, while its caller and hints are those it was asked for; for a
   *  session the scan found nested, from the scan's lookup (placeNested) until its first hook's own answer lands. */
  outer?: Outer
  /** Its outer place is the scan's (placeNested), or its multiplexer is (HostAgent.nest from the scan's maker read), and
   *  no hook has come since: the first hook keeps them while that hook's own ask runs (askOuter). */
  scanPlaced?: true
  /** What the scan asked its lookup by process (placeNested), when that lookup had an answer to give, until its first
   *  hook: a tap's or a rest's fresh ask asks it again (askAfresh), over a table read then. The look's table is not
   *  kept: it holds no client started since. */
  scanNested?: Omit<Nested, 'rows'>
  /** The multiplexer's pane the scan's lookup placed a session found nested at, until its first hook: a rest and a tap
   *  show it (placeIn), and it is never one of its panes, so no words reach it before a hook names the pane. */
  placed?: Pane
  /** The panes the hints kept of its very process name (keptPlaces.ts), for a session the scan found, until its first
   *  hook: a rest and a tap show them (placeIn), and they are never its panes, so no words reach them. */
  kept?: readonly Pane[]
  /** Its parents below the server of the multiplexer that made its terminal, from the scan's table: its pane's shell is
   *  one (foundNested). Read only until its first hook. */
  nestParents?: readonly number[]
  /** The client's process from an answer that named no app (a client in a terminal with no page): the raise's alone,
   *  never a page, a tab or a pane, while its caller and hints are those it was asked for. */
  outerPid?: number
  /** The process whose parents were walked for its app, a caller whose hints named none, and the app they named: none
   *  while the walk runs, or when they named no listed app. */
  appPid?: number
  callerApp?: string
  /** The product of the dial's counts those parents named instead (ObservedDeps.apps), for appPid alone; `unknown` when
   *  they could not be read. */
  callerOther?: DialOtherApp
  /** The caller whose terminal was read for the dial's counts (learnTerminal), and what that said: none while it runs, or
   *  once it failed. */
  terminalPid?: number
  terminal?: DialOtherApp
  /** Its place's lookups that run (placing). */
  lookups?: Promise<void>
  /** A walk of appPid's parents runs: one at a time. */
  appWalking?: boolean
  /** The app a tap brings forward, from its last event: none for a session the scan found, until its first. */
  bundle?: string
  /** The caller its latest Codex hook's served lookup was asked for (askServed), or the process the scan found holding it,
   *  what it said (`is`: none while its first ask runs, null when that ask could not read the machine, false for no
   *  daemon, true for one), and the latest hook of that caller, placed by its hints should the lookup say no daemon (none
   *  for the scan's). While `is` is not false, no hint, tty or process of that caller places it. */
  served?: { pid: number; is?: boolean | null; hook?: ObservedHookEvent }
  /** The TUIs that may be a Codex server's session's client (Served.clients): several all in one app that placed it at
   *  that app with no tab, the one in a multiplexer, those found with no app, or those still running when one exited.
   *  Placed at an app by them, the tick takes it off that app once one of them exits, as that one may have been its
   *  client; the dialog look reads none of them (listedPids). */
  servedClients?: readonly ServedClient[]
  /** Whether that session has a TUI is not known: its latest ask runs, failed, or could not tell (Served.unread). */
  servedUnread?: true
  /** The multiplexer's pane a Codex server's answer placed its TUI at (Served.pane): a daemon answered is not asked
   *  again, while each hook clears the place a rest and a tap show (ingest), so it is put back from here (askServed). */
  servedPane?: Pane
  /** What the permission prompt it waits on asks, from its hook (deviceClaude/asked.ts): '' when it names nothing. */
  asked?: string
  /** The tool of that prompt, from its hook: only a `Bash` prompt's approved command runs as a process that can say the
   *  person answered it (clearByProcess). */
  askedTool?: string
  /** That prompt was asked while an earlier one still waited (parallel subagents): the person may answer either first,
   *  so a process cannot be told for this one (clearByProcess). */
  askedOverOpen?: true
  /** The line of the first question Codex queued in this wait's turn (#5621): an ask over it takes the row, and once the
   *  3 s check ends that ask, this is the row again, as Codex holds the question until its turn ends. */
  queued?: string
  /** Which of its prompts that question was. */
  queuedNth?: number
  /** How the 3 s check ended its last wait, until the devices take it to count (takeCleared): never set by a hook's end. */
  cleared?: DialWaitCleared
  /** Each permission ask Codex hooked in this session, by its tool and line, oldest first (CODEX_ASKS_KEPT). */
  codexAsks?: Set<string>
  /** The name the session gives itself, from its session-start or turn-start, or, for a session the scan found, the one
   *  the person gave it in its own process record until then. Only Claude Code's event with none clears it: its hook
   *  says the name on each of these while the session has one, while Command Code's turn-start is every tool call and
   *  says none. */
  title?: string
  generation?: string
  /** The place its process ran in (enginePlace.ts), for Claude Code and Codex: read with that process's generation, at the
   *  first look that saw one, as each read looks the engines up on PATH. Whether it outlived the process tells a stop. */
  place?: RanIn
  /** By its hooks a turn is under way: a turn-start heard, and no turn-stop, turn-error, turn-aborted or session-end since. */
  turnUnderWay?: true
  /** The error its Codex rollout ended its turn on (checkOnce), masked, then cut to QUOTA_TEXT_MAX characters and `…`, in
   *  memory only, until its next turn-start or session-end: never logged, counted or put on the agent. */
  failure?: string
  /** The turn of the last failure its rollout told (CodexFailure.turn), in memory, gone with the entry: the same failed
   *  end read again, as the next turn's start comes before Codex writes its own, is no new failure to ring (#5547). */
  toldFailure?: string | number
  endAt?: number
  /** Its Stop, waiting out the grace before it is told as done and its answer is read, or waiting for its report, or
   *  held for the turn a yes keeps going (secondLook). */
  heldStop?: ReturnType<typeof setTimeout>
  /** What the plugin's Stop hook reported of its stops (stopReported), in memory only: it goes with the entry. */
  secondLook: SecondLook
  /** Which of Claude Code's subagents run for it, the lead: its Stop while one runs does not end its turn. */
  subagents: RunningSubagents
  /** It sent a Stop in this run: its Finished comes from that, so its owner reading idle with none is a turn stopped. */
  sentStop?: boolean
  /** The dial's words that reached it, oldest first, each until a turn starts for it. */
  dialPrompts: DialPrompt[]
  /** A session-start was heard and no turn-start since: where cursor-agent's idle is read (idleKnown). Never the scan's. */
  startedAtPrompt?: true
  /** When its latest start was heard, a session's or a turn's, in the order of all of the source's (replaced). None heard
   *  yet is before every one. */
  begun: number
  /** `begun` at its latest session-start: a kept stop's place is taken again by a session started there after it. */
  startSeq?: number
  /** The starts heard (ObservedSource.begins) by the latest look that saw its process run with its generation: a session
   *  started under its place after them came after its stop, should it die before the next look. */
  seenSeq?: number
  /** What was heard of it, counted: each hook, each prompt it asked and each yes to a stop of it. */
  heard: number
  /** The prompts its hook asked (asked), the same one again too: a new one brings back a wait the dial's ✕ hid. Not
   *  heard, which also counts Claude Code's Notification about 6 s after each prompt and would bring it back at once. */
  prompts: number
  /** When a stop of it was last heard, or its state last told; 0 before both. */
  movedAt: number
  /** The prompt it waits on was asked in Clarify's turn. */
  askedQuiet?: true
}

/** When the dial's words reached a session, and what they are; for Clarify's, what tells their start from any other. */
interface DialPrompt {
  readonly at: number
  readonly what: SendKind
  clarify?: ClarifySent
}

/** One send of the dial's words (wordsOut). */
interface Sending {
  readonly what: SendKind
  readonly at: number
  /** A start that may be its turn's was heard. */
  started?: true
}

/** The dial's words on their way to one agent (wordsOut). */
interface WordsOut {
  /** The sends not answered yet. */
  readonly open: Set<Sending>
  /** When the latest answered one was answered, the refused left out; none before the first. */
  answeredAt?: number
  /** When the latest of those that is a card's was sent. */
  cardAt?: number
  /** When the latest of those with no record in line (Entry.dialPrompts) was sent, until a start that may be theirs is
   *  heard. */
  unstartedAt?: number
}

/** A pane's name as its app shows it, and whether the person set it. */
export interface PaneName {
  title: string
  renamed: boolean
}

/** A Codex TUI, or the place an engine ran in, still runs while the table holds its pid with the start it had then:
 *  Windows gives a freed pid to a later process soon. A start the table could not read this time tells nothing, as the
 *  session's own does not (tick). */
function running({ pid, generation }: ServedClient | RanIn, table: ReadonlyMap<number, PlaceRow>): boolean {
  if (!table.has(pid)) return false
  const now = table.get(pid)!.generation
  return generation === undefined || now === undefined || now === generation
}

/** An outside agent kept unlisted for its stop mid-turn, the place that outlived it, and the starts heard by the last
 *  look that saw it run (Entry.seenSeq). */
interface Stop {
  entry: Entry
  place: RanIn
  seq: number
  /** Its row closed (forgetStop): watched no more, and gone at the next look. */
  forgotten?: true
}

export class ObservedSource implements HostSource {
  readonly id = 'observed'
  private readonly entries = new Map<string, Entry>()
  /** The rows of Muses never prompted that their first conversation joined (museOpen.ts unpromptedId): that conversation's
   *  agent id, and the row's, kept for the row. At most one a row. */
  private readonly joined = new Map<string, string>()
  /** When `tick` last read the machine's processes. */
  private tableAt = -Infinity
  /** The agents that died mid-turn, unlisted, by agent id, oldest first: kept until their place closes or a session
   *  starts under it, at most STOPS_KEPT (#5545). */
  private readonly stops = new Map<string, Stop>()
  private readonly listeners = new Set<() => void>()
  /** Each adapter's names for its panes, by pane id, as its app shows them, and the pane its caller placed each agent
   *  with none of that adapter's at, by agent id. */
  private readonly paneNames = new Map<string, { names: ReadonlyMap<string, PaneName>; placed: ReadonlyMap<string, string> }>()
  private scanning: Promise<void> | null = null
  /** The scan asked for by scanAfter that has not begun. */
  private next: Promise<void> | null = null
  /** The Muse Code conversations a hook told of that are not listed: the hooks that wait for the look, or the
   *  process a look that found none was for. */
  private readonly museLooks = new Map<string, ObservedHookEvent[] | number>()
  private checking: Promise<void> | null = null
  /** Each transcript's stamp read still out: one that hangs is waited on again, never started again, so reads of a
   *  stalled share do not pile up. */
  private readonly stamping = new Map<string, Promise<{ mtime: number } | null>>()
  /** Each tap and rest here, in turn: past its wait for a fresh place (waitFresh) a rest acts only while no later tap or
   *  rest came, so it shows nothing the person left meanwhile (PM, 2026-11-24: last action wins). A tap asks the dial's
   *  own count (focus), as a later tap on another source's agent is none of these. */
  private acted = 0
  /** The dial's words on their way, by agent id, listed or not; the agent sent to longest ago first. */
  private readonly onTheirWay = new Map<string, WordsOut>()
  /** The starts heard, every session's and every turn's. */
  private begins = 0
  /** Each agent's turn of Clarify's (Diego, 2026-12-01): nothing rings in it, so every doubt ends it or keeps it from
   *  beginning. */
  private readonly clarifyTurns = new ClarifyTurns(() => this.deps.now())

  constructor(private readonly deps: ObservedDeps) {}

  list(): HostAgent[] {
    return [...this.entries.values()].map((e) => {
      // The keys a listing source knows its panes by (registry.ts). A held pane's would fold another agent's row there
      // into this one; until its maker is read, it may be this agent's own, and its key folds that source's row of it, so
      // the list shows no two rows in the first moments after a hook
      // (docs/plans/2026-11-21-dial-linux-followups-design.md, Decided).
      const paneKeys = e.panes.flatMap(({ adapter, pane }) =>
        (adapter.paneKey && (!pane.held || e.ptyOwner === undefined) ? [adapter.paneKey(pane)] : []))
      // A pane its caller placed it at is the listing source's own row of it (herdr's and cmux's, by its session or its
      // shell): its key folds that row into this one. It stays no pane of its own, so no words reach it (shownOnly).
      for (const [id, { placed }] of this.paneNames) {
        const at = placed.get(e.agent.id)
        const adapter = at === undefined ? undefined : this.deps.actions?.adapters.find((a) => a.id === id)
        if (adapter?.paneKey) paneKeys.push(adapter.paneKey({ adapter: id, id: at! }))
      }
      // An ended session gives its row to another source's live copy. It keeps its pane keys to find one whose session id
      // differs (the Claude app's store, before it names the new id): the registry folds nothing by an ended copy's keys.
      if (!this.live(e)) return { ...e.agent, ended: true, ...(paneKeys.length && { paneKeys }) }
      return paneKeys.length ? { ...e.agent, paneKeys } : { ...e.agent }
    })
  }

  /** Every listed agent's process, its latest hook's caller, and the client it is seen through, an ended one's too, as a
   *  process whose session ended may start the next: the dialog look reads none of them, so a listed agent costs no read
   *  of its screen (#5624). A session Codex's daemon runs names the daemon alone, so its client TUI, on the terminal, is
   *  its: the one TUI, the TUIs all in one app, one in tmux or herdr and the multiplexer's client it is seen through, or
   *  the TUIs that may be it, found with no app or running on once one exited (Entry.servedClients). */
  listedPids(): ReadonlySet<number> {
    const pids = new Set<number>()
    for (const e of this.entries.values()) {
      pids.add(e.pid)
      if (e.caller !== undefined) pids.add(e.caller)
      if (e.outer?.pid !== undefined) pids.add(e.outer.pid)
      for (const client of e.servedClients ?? []) pids.add(client.pid)
    }
    return pids
  }

  /** A Codex session whose caller's first served lookup runs: it may be one Codex's daemon runs, whose client TUI is not
   *  known yet, so any Codex on a terminal may be that listed agent, and the dialog look reads none while one is (#5624).
   *  Bound to the lookup: its answer gives the TUIs it found (codexServed), and an idle session may send no hook to ask
   *  again, so one that failed or found none is not waited on: its TUI may be read as an outside Codex then. */
  codexClientUnknown(): boolean {
    for (const e of this.entries.values()) if (e.served && e.served.is === undefined) return true
    return false
  }

  onChange(listener: () => void): () => void {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }

  /** An agent that died mid-turn, listed no more, kept while its place lives so a tap on its Needs you row reaches it
   *  (#5545). Never listed, sent words or given capabilities: its process is gone. */
  kept(agentId: string): HostAgent | undefined {
    const stop = this.stops.get(agentId)
    return stop && { ...stop.entry.agent }
  }

  /** A kept stop whose Needs you row the person opened or cleared (#5545): its place is watched no more and its end tells
   *  nothing, as the row is gone already. It goes at the next look, not now: the devices close a row as its tap comes,
   *  before that tap reaches it here (cableHost.ts openAgent). */
  forgetStop(agentId: string): void {
    const stop = this.stops.get(agentId)
    if (stop) stop.forgotten = true
  }

  /** Whether a stop is watched: the tick watches its place, with no agent listed too. */
  holdsStops(): boolean {
    return [...this.stops.values()].some((stop) => !stop.forgotten)
  }

  /** What a tap reaches: a listed agent whose session lives, or one kept for its stop. */
  private reachable(agentId: string): Entry | undefined {
    const e = this.entries.get(agentId)
    if (e) return this.live(e) ? e : undefined
    return this.stops.get(agentId)?.entry
  }

  capabilities(agent?: HostAgent): Caps {
    const e = agent && this.entries.get(agent.id)
    const actions = this.deps.actions
    if (!e || !actions) return { status: true, voice: false, focus: false, answer: false }
    // An ended session's terminal holds a shell now, where its words would run.
    const live = this.live(e)
    return {
      status: true,
      // Claude Code takes voice with no route too: with no v the dial says only "See it in <host>" and the daemon never
      // hears of it, so the start is taken and refused with how to reach the session (voiceRefusal). Nothing is read here:
      // caps are worked out for every list.
      voice: live && (e.agent.engine === 'claude' || this.routed(e, actions)),
      focus: live && actions.canOpen(e.agent.id, this.target(e)),
      // Its prompts are answered in its own app: the dial only shows them.
      answer: false,
    }
  }

  /** A live agent whose card's words reach its session (reaches), or a Claude Code they do not reach: its press waits for its
   *  mod, else is answered with the sentence that says how to reach it, the card kept (replySends.ts, deliver), where a card
   *  with no button said only "Answer in <app>" (#4829). Also in a pane that types, which takes no card's words without a
   *  hook's caller (cardTyper): the same session in Terminal or iTerm2 had that button (Diego, 2026-12-08). Nothing is read:
   *  a card's row asks it each second. */
  takesCard(agent: HostAgent): boolean {
    const e = this.entries.get(agent.id)
    const actions = this.deps.actions
    if (!e || !actions || !this.live(e)) return false
    return e.agent.engine === 'claude' || this.reaches(e, actions)
  }

  /** Never where no route reaches: Clarify's words go, and its turn begins, only where they reach the session. */
  takesClarify(agent: HostAgent): boolean {
    const e = this.entries.get(agent.id)
    const actions = this.deps.actions
    return e !== undefined && actions !== undefined && this.tellsTurn(e, actions) && this.live(e) && this.reaches(e, actions)
  }

  /** Whether a card's words reach the session that rang: Codex's queue, which names its thread, Claude Code's mod, or a
   *  pane cardTyper holds them to. */
  private reaches(e: Entry, actions: ObservedActions): boolean {
    return this.queueHome(e, actions, 'card') !== undefined || this.modReady(e, actions) || this.cardTyper(e) !== undefined
  }

  /** Whether its hooks tell Clarify's turn: Claude Code's and Codex's (clarifies), with a hook heard and Harness's plugin
   *  too, Claude Code's mod or either's Stop hook. With no plugin no hook tells of a prompt the person answered within 6 s,
   *  and what its agent does next is work. Codex's hooks tell its start (UserPromptSubmit, a queued message's too), its stop
   *  (Stop, which the plugin reports) and an abort (Interrupt), and its record is its rollout's tail (Diego, 2026-12-08). */
  private tellsTurn(e: Entry, actions: ObservedActions): boolean {
    return clarifies(e.agent.engine) && e.caller !== undefined && (this.modReady(e, actions) || e.secondLook.reported === true)
  }

  /** Whether the agent is in Clarify's turn, before its first Stop, as that or its report tells: past it the turn may go on, and
   *  is work (ClarifyTurns). Not while it reads as waiting on a prompt: the person may have answered, and its notice rings. */
  clarifyTurn(agentId: string): boolean {
    return this.entries.get(agentId)?.agent.state === 'working' && this.clarifyTurns.turn(agentId)
  }

  /** Whether the agent's last end told was that of Clarify's turn. */
  clarifyEnd(agentId: string): boolean {
    return this.clarifyTurns.end(agentId)
  }

  /** Whether the next report of a stop of the agent is of Clarify's turn's own: it may come after that turn's end. Not while it
   *  waits on a prompt: one that stops was answered, and what it did since is work. */
  clarifyLook(agentId: string): boolean {
    return this.entries.get(agentId)?.agent.state !== 'needs-you' && this.clarifyTurns.look(agentId)
  }

  /** Whether the prompt the agent waits on was asked in Clarify's turn: until that prompt is over, whatever the turn does. */
  askedQuietly(agentId: string): boolean {
    return this.entries.get(agentId)?.askedQuiet === true
  }

  /** How the 3 s check ended the agent's last wait, its approved command's process or its transcript, once: the mark goes
   *  as it is taken. None when a hook or its agent's leaving ended it. */
  takeCleared(agentId: string): DialWaitCleared | undefined {
    const entry = this.entries.get(agentId)
    const cleared = entry?.cleared
    if (entry) entry.cleared = undefined
    return cleared
  }

  /**
   * For a live agent no route takes words for: the first sentence its adapters give, in their order, as the sentence is
   * the app's; then, for Claude Code, how to reach it. Harness's plugin not on in the session's own home (claudeHomeOf)
   * says to enable it; on, its mod does not poll, so a restart starts
   * one. "Restart" also shows while a mod waits out its 60 s retry after a refused poll, or right after the devices
   * restarted: accepted, as a restart fixes those too and nothing here tells them from a session older than the plugin.
   * The settings are read here alone, at a voice start.
   *
   * Limit: the sentence is decided from the home's user settings.json alone. A project's or the managed settings that
   * turn the plugin off are not seen (it says "Restart"), nor is a user file past 1 MiB (it says to enable).
   */
  voiceRefusal(agent: HostAgent): string | undefined {
    const e = this.entries.get(agent.id)
    const actions = this.deps.actions
    if (!e || !actions || !this.live(e) || this.routed(e, actions)) return undefined
    return this.howToReach(e, actions)
  }

  /** HostSource.way. A Claude Code's mod is waited for as a card's press waits (routeSoon). Words are typed blind only at a prompt: a dialog
   *  that nobody told of would take their Enter as its answer. */
  async way(agent: HostAgent): Promise<'none' | 'unsure' | undefined> {
    const e = this.entries.get(agent.id), actions = this.deps.actions
    if (!e || !actions || !this.live(e) || e.agent.state === 'needs-you') return undefined
    if (!this.routed(e, actions) && !await this.routeSoon(agent)) return 'none'
    if (this.modReady(e, actions) || this.queueHome(e, actions, 'plain') !== undefined || this.idleKnown(e)) return undefined
    return e.agent.state === 'working' && TELLS_END.has(e.agent.engine) ? undefined : 'unsure'
  }

  /** voiceRefusal's sentence, whatever routes there are: an adapter's, else Claude Code's, from Harness's plugin's [state] in
   *  the session's home, read here when not given. */
  private howToReach(e: Entry, actions: ObservedActions, state?: PluginState): string | undefined {
    const place = this.placeOf(e)
    for (const adapter of actions.adapters) {
      const sentence = adapter.voiceRefusal?.(place)
      if (sentence) return sentence
    }
    if (e.agent.engine !== 'claude') return undefined
    return (state ?? this.pluginState(e, actions)) !== 'on' ? CLAUDE_PLUGIN_OFF : CLAUDE_RESTART
  }

  /** Harness's plugin's state in the session's own home (claudeHomeOf), read now. */
  private pluginState(e: Entry, actions: ObservedActions): PluginState {
    return actions.claudePluginState(join(this.claudeHomeOf(e, actions), 'settings.json'))
  }

  /**
   * For a live Claude Code agent no route reaches, whose mod may still poll: whether it does within 5 s. Its first poll after
   * the devices started, or its session's first, comes within moments, and a card's press before it was told the enable
   * sentence for a plugin that was on (#4829, the e2e's restart: 135 ms). The press waits, as words wait for the mod's next
   * poll (docs/plans/2026-11-30-notice-reply-design.md, "Routes"), and only then says voiceRefusal's sentence, an Orca
   * chat's too, whose Claude Code runs the mod. None while Harness's plugin is off in the session's home: the mod asks that
   * same entry before each poll (deviceClaude/plugin.ts claudePluginOn), so none comes, heard of before or not, and the
   * press is told at once how to turn it on. Asked only of a press refused, so the settings are read at a press alone.
   * Codex has no route that comes later: its queue is known at once (queueHome).
   */
  routeSoon(agent: HostAgent): Promise<boolean> | undefined {
    if (!this.routeMayCome(agent)) return undefined
    return this.deps.actions!.modPolled(this.entries.get(agent.id)!.agent.sessionId!, MOD_WAIT_MS)
  }

  /** Whether routeSoon would wait, with no wait begun: a card's press on the dial is let record by it, and its send waits
   *  (#4829, the e2e's restart: refused at the voice start 140 ms after the list). Reads the settings as voiceRefusal does. */
  routeMayCome(agent: HostAgent): boolean {
    const un = this.unreachedClaude(agent)
    return un !== undefined && this.pluginState(un.e, un.actions) !== 'off'
  }

  /** voiceRefusal's sentence while Harness's plugin is off in the session's home, when routeSoon says none will come: a
   *  card's press on a window's tab, which asks no machine list, recorded and was told it only after the transcription.
   *  None while the plugin may be on, so the send still waits for its mod (#4829). Reads the settings once. */
  lastingRefusal(agent: HostAgent): string | undefined {
    const un = this.unreachedClaude(agent)
    if (!un) return undefined
    const state = this.pluginState(un.e, un.actions)
    return state === 'off' ? this.howToReach(un.e, un.actions, state) : undefined
  }

  /** A live Claude Code agent's entry that no route reaches now, with the actions its settings are read by. */
  private unreachedClaude(agent: HostAgent): { e: Entry; actions: ObservedActions } | undefined {
    const e = this.entries.get(agent.id)
    const actions = this.deps.actions
    if (!e || !actions || !this.live(e) || e.agent.engine !== 'claude' || this.routed(e, actions)) return undefined
    return { e, actions }
  }

  /**
   * The session's Claude Code home: the one its transcript path plainly names, when that path's projects folder is one
   * of Claude Code's own (deps.claudeRoots), by name, else the default. A hook can name any path, and its settings are
   * read synchronously: one on a network share (/net/<host>/..., \\host\share\...) would hold the devices, and every
   * dial. Not merely inside one: a `projects` folder deeper in it names a home that could be a link to such a share.
   */
  private claudeHomeOf(e: Entry, actions: ObservedActions): string {
    const home = homeOf(e.transcriptPath)
    if (home === undefined) return actions.claudeHome
    const projects = dirname(dirname(e.transcriptPath!))
    return this.deps.claudeRoots?.().some((root) => resolve(root) === projects) ? home : actions.claudeHome
  }

  /** Whether a route takes the agent's words: a pane whose app types, its mod, or Codex's queue. */
  private routed(e: Entry, actions: ObservedActions): boolean {
    return !!this.typing(e) || this.modReady(e, actions) || this.queueHome(e, actions, 'plain') !== undefined
  }

  /** Only Claude Code runs the mod; another engine's session id is no poll. */
  private modReady(e: Entry, actions: ObservedActions): boolean {
    return e.agent.engine === 'claude' && actions.modReady(e.agent.sessionId!)
  }

  /** The first of its panes whose adapter can do it. */
  private first(e: Entry, can: (adapter: HostAdapter, pane: Pane) => boolean): Located | undefined {
    return e.panes.find(({ adapter, pane }) => can(adapter, pane))
  }

  /** The pane its words are typed into. Muse Code's go by its own way in alone, which looks that its box stands empty
   *  (museConsole.ts): no terminal does, and its questions tell no hook. */
  private typing(e: Entry): Located | undefined {
    return this.first(e, e.agent.engine === 'muse' ? (adapter, pane) => adapter.id === MUSE_CONSOLE && types(adapter, pane) : types)
  }

  /** The pane a card's words are typed into: where plain words go, if its adapter holds them to the session (`pins`) and a
   *  hook of that session named its caller, whatever its engine, Codex as Claude Code (Diego, 2026-12-08, #4829). No
   *  terminal says which conversation it holds: the hook's caller ties the pane to the one that rang, and for a session the
   *  scan found nothing tells that it has any. Never a session its Codex daemon serves: that caller is the daemon, run with
   *  the first TUI's environment, and its place a Codex TUI found by its folder (codexServed.ts), whose pane may hold
   *  another thread. Limit: Codex says no word of `/new` until the new thread's first turn (its SessionStart), so a pane
   *  where the person began one since the card rang takes the words as that thread's first. */
  private cardTyper(e: Entry): Located | undefined {
    const typer = this.typing(e)
    if (!typer || e.caller === undefined || this.servedBy(e)) return undefined
    const { pins } = typer.adapter
    return (typeof pins === 'function' ? pins(typer.pane) : pins) ? typer : undefined
  }

  /** The sessions listed that that one's latest start replaced in their process (replaced): Claude Code's `/clear` or
   *  `/resume` there. */
  replacedBy(agentId: string): string[] {
    const e = this.entries.get(agentId)
    return e ? [...this.entries.values()].filter((old) => this.replaces(e, old)).map(({ agent }) => agent.sessionId!) : []
  }

  /** Whether another session started or took a prompt in its process, or in [pane], since it last did: its own conversation
   *  is over there (`/clear`, `/resume`), though its session-end was lost or is still to come. An ended one counts until it is
   *  dropped. Any other hook of its own is no word of where it is: one of the turn before can come late. */
  private replaced(e: Entry, pane?: Pane): boolean {
    for (const other of this.entries.values()) if (this.replaces(other, e, pane)) return true
    return false
  }

  /** Whether [other] started or took a prompt in [e]'s process, or in [pane], since [e] last did (replaced). */
  private replaces(other: Entry, e: Entry, pane?: Pane): boolean {
    if (other === e || other.begun <= e.begun) return false
    return other.caller === (e.caller ?? e.pid)
      || (pane !== undefined && other.panes.some(({ pane: { adapter, id } }) => adapter === pane.adapter && id === pane.id))
  }

  /**
   * The Codex home a live session's words are queued under, when Codex's queue takes them: a Codex session whose rollout
   * is in a home Harness trusts, its session id the thread id. The home comes only from Harness's lists, and the hook's
   * own home, or else the path, only picks among them: the first listed whose sessions folder holds the rollout, the deepest (a home may lie
   * inside another's sessions folder), and the spelling that matched the one codex runs under. Whether codex is there is
   * asked last: it looks for the binary.
   *
   * An Orca account's home only where no pane types [what] into the session: an Orca chat, or a session its Codex daemon
   * serves, whose client's tab is a place to show (cardTyper). Orca types into its own terminals as it did before its homes
   * were trusted (the PM's decision A, 2026-12-08, #4829: tier A's O10 lost its typed path to the queue).
   */
  private queueHome(e: Entry, actions: ObservedActions, what: SendKind): string | undefined {
    const rollout = e.transcriptPath
    if (e.agent.engine !== 'codex' || !rollout || !CODEX_THREAD.test(e.agent.sessionId!)) return undefined
    // An added account's conversations are System default's by a link (#5900), so a rollout's path names no account: the
    // hook's own CODEX_HOME does, and with none named, a folder several homes share is no home's to queue under.
    const named = e.codexHome, homes = actions.codexHomes()
    const trusted = typeof named === 'string' ? homes.find(({ home }) => home === named) : homes.find(({ sessions }) => within(sessions, rollout))
    if (trusted === undefined || (trusted.orca && !this.servedBy(e) && this.typerFor(e, what))) return undefined
    if (named === undefined && trusted.shared) return undefined
    return actions.codexQueue.can(this.inCodexApp(e)) ? trusted.home : undefined
  }

  /** The pane [what] would be typed into: plain words the first whose app types, a card's where cardTyper holds them. */
  private typerFor(e: Entry, what: SendKind): Located | undefined {
    return what === 'plain' ? this.typing(e) : this.cardTyper(e)
  }

  /**
   * A session of the ChatGPT app, whose own codex queues into its threads (codexQueue.ts): the test codexApp.ts `paneOf`
   * uses. One whose app is not known yet is not: it takes the other codex until its next hook names the app.
   */
  private inCodexApp(e: Entry): boolean {
    return e.agent.app === 'codex' && e.agent.engine === 'codex'
  }

  /** The dial's words for the agent (deliver), on their way to it from here (wordsOut). */
  async send(agent: HostAgent, text: string, what: SendKind = 'plain', message?: string): Promise<SendResult> {
    const answered = this.wordsOut(agent.id, what)
    // Only an answer that says so is a refusal: after a throw, as after a timeout, they may have reached it.
    let refused = false
    let recorded = false
    try {
      let lost = false
      const result = await this.deliver(agent, text, what, () => { lost = true }, message)
      refused = !result.ok && !lost
      recorded = result.ok
      return result
    } finally {
      answered(refused, recorded)
    }
  }

  /**
   * The dial's words go to that agent, on this source's list or not: they are on their way from now until every send to
   * it is answered and it rested WORDS_SETTLE_MS after the latest. In that time a turn's start may be theirs or the
   * person's, as theirs are known only by being next in line (promptSource): what closes a card asks first (Diego,
   * 2026-11-30). In memory only. The result takes the send's answer, once: [refused] when they definitely did not reach
   * it, which takes back this send's mark alone; [recorded] when a record in line tells their start. With none, as when
   * the answer was lost or a wake sent them, that rest is one after a start heard since, or DIAL_PROMPT_TTL_MS passed
   * from the send.
   */
  wordsOut(agentId: string, what: SendKind): (refused: boolean, recorded?: boolean) => void {
    this.dropRested(agentId)
    const out: WordsOut = this.onTheirWay.get(agentId) ?? { open: new Set() }
    const mark: Sending = { what, at: this.deps.now() }
    out.open.add(mark)
    // Set again, so the first stays the one sent to longest ago.
    this.onTheirWay.delete(agentId)
    this.onTheirWay.set(agentId, out)
    if (this.onTheirWay.size > WORDS_KEPT) this.onTheirWay.delete(this.onTheirWay.keys().next().value!)
    return (refused, recorded) => {
      out.open.delete(mark)
      if (!refused) {
        out.answeredAt = this.deps.now()
        if (what !== 'plain') out.cardAt = Math.max(out.cardAt ?? 0, mark.at)
        if (!recorded && !mark.started) out.unstartedAt = Math.max(out.unstartedAt ?? 0, mark.at)
      } else if (!out.open.size && out.answeredAt === undefined && this.onTheirWay.get(agentId) === out) {
        this.onTheirWay.delete(agentId)
      }
    }
  }

  /** Whether words of a card, Voice's or Clarify's, are on their way to that agent, or next in line there: a turn can start
   *  for them long after it rested (`/compact`, a cold wake, a long Stop hook). Once answered, for DIAL_PROMPT_TTL_MS from
   *  the send at most: an agent that keeps working never rests, and the person's next words answer its other card again. */
  cardWordsOut(agentId: string): boolean {
    this.dropRested(agentId)
    const lately = (at: number): boolean => this.deps.now() - at < DIAL_PROMPT_TTL_MS
    const next = this.entries.get(agentId)?.dialPrompts.find(({ at }) => lately(at))
    if (next && next.what !== 'plain') return true
    const out = this.onTheirWay.get(agentId)
    if (!out) return false
    return (out.cardAt !== undefined && lately(out.cardAt)) || [...out.open].some(({ what }) => what !== 'plain')
  }

  /** Forgets the agent's words once it rested after them. With no timer: asked before each read of them, and before its
   *  state changes or it leaves the list, or words that were over would be on their way again. One not listed says
   *  nothing of its rest. */
  private dropRested(agentId: string): void {
    const out = this.onTheirWay.get(agentId)
    const e = this.entries.get(agentId)
    if (!out || out.open.size || !e || e.agent.state === 'working' || e.agent.state === 'needs-you') return
    const now = this.deps.now()
    if (out.unstartedAt !== undefined && now - out.unstartedAt < DIAL_PROMPT_TTL_MS) return
    if (now - Math.max(e.since, out.answeredAt ?? 0) >= WORDS_SETTLE_MS) this.onTheirWay.delete(agentId)
  }

  /** A start that may be the turn of the words on their way to it. */
  private wordsStarted(agentId: string): void {
    const out = this.onTheirWay.get(agentId)
    if (!out) return
    out.unstartedAt = undefined
    for (const mark of out.open) mark.started = true
  }

  /**
   * The dial's words for the agent, and nothing is held here. A Codex session's in a Codex home Harness trusts go to Codex's
   * own queue first, in every state: a queued message types nothing and answers no approval, and runs once the turn is over
   * (docs/specs/2026-11-15-device-codex.md, the spike). An Orca account's home is no queue where a pane types them
   * (queueHome): they are typed there, as before. Claude Code's go to its mod in every state, as a Harness agent's
   * are (lib/sessionInput.ts), whose `$.prompt.submit` types nothing and starts them once the turn is over. Else, and
   * after a queue that definitely failed, they are typed into the first of its panes whose app types (a herdr pane, an
   * Orca terminal), only at its prompt. A queue whose codex failed, for a session with no such pane, says what helps: a
   * session in the ChatGPT app is told `Update ChatGPT, then try again.` (an older app's codex has no queue), another
   * `Codex could not take it. Try again.`; "did not answer" names nothing a person can do
   * (docs/plans/2026-11-18-dial-chatgpt-pick-and-voice-design.md, cause 2). Words its mod did not ask for in 5 s, for a
   * session with no such pane, are told `<name> is not listening yet. Try again in a moment.`
   *
   * A card's words, which are not plain, go only where their own conversation is known: to Codex by its queue, which names
   * the thread, to Claude Code by its mod, or, for any engine, typed where cardTyper says. A Codex queue that was tried is
   * their only way: one that timed out may have queued them, and typed too they would run twice.
   * [lost] is told of a refusal whose words may have reached it.
   *
   * Clarify's words go in any state, as a card's do (Diego, 2026-12-03), and take what tells their start from any other with
   * them (clarifySent): nothing rings in their turn where that start is surely their own, and every other turn rings.
   */
  private async deliver(agent: HostAgent, text: string, what: SendKind, lost: () => void, message?: string): Promise<SendResult> {
    const e = this.entries.get(agent.id)
    const actions = this.deps.actions
    const refuse = (what: 'waiting' | 'busy' | 'pending' | 'too-long' | 'no-answer', reason: string): SendResult => {
      actions?.count(what)
      // Busy alone may wait for its prompt (#5177); `pending` may not, as words before them still wait in the queue or mod.
      return what === 'busy' ? { ok: false, reason, busy: true } : { ok: false, reason }
    }
    if (text.length > MAX_TEXT) return refuse('too-long', 'Too long. Say it shorter.')
    const name = (e?.agent ?? agent).name
    const noAnswer = (): SendResult => refuse('no-answer', `${name} did not answer.`)
    // Its session ended: its terminal holds a shell now, where these words would run.
    if (!e || !actions || !this.live(e)) return noAnswer()
    const busy = (): SendResult => refuse('busy', `${name} is busy. Say it when it is done.`)
    // Clarify's words alone wait, for what their agent's record says; the rest is read after it, in the tick of their route.
    const from = this.deps.now()
    const inTurn = what === 'clarify' ? await this.recordBusy(e) : undefined
    if (!this.live(e)) return noAnswer()
    const clarify = what === 'clarify' ? this.clarifySent(e, actions, inTurn, from) : undefined
    const waiting = (): SendResult => refuse('waiting', `${name} is waiting for your answer in ${agentPlaceName(e.agent)}.`)
    const notQueued = (): SendResult =>
      refuse('no-answer', this.inCodexApp(e) ? 'Update ChatGPT, then try again.' : 'Codex could not take it. Try again.')
    const typer = this.typerFor(e, what)
    const home = this.queueHome(e, actions, what)
    if (home !== undefined) {
      // Recorded first: an idle Codex starts the queued turn, and its hook can be heard, before `codex queue` has exited.
      // Clarify's mark goes with them, as with the mod's words and a pane's; a queue that then fails drops it.
      const record = this.dialPrompt(e, what, clarify)
      const queued = await actions.codexQueue.send(e.agent.sessionId!, text, this.inCodexApp(e), home)
      if (queued.outcome === 'queued') {
        if (clarify) clarify.at = this.deps.now()
        actions.count('codex')
        return { ok: true, late: true }
      }
      this.forgetDialPrompt(e, record)
      // The last words are still being queued: typed into Orca now, these would land before them.
      if (queued.outcome === 'busy') return refuse('pending', `${name} has not taken your last words yet.`)
      // A timeout: they may be queued, and typed too they would run twice. Only a definite failure goes on.
      if (queued.outcome !== 'failed') {
        lost()
        actions.count('codex-timeout')
        return { ok: false, reason: `${name} did not answer.` }
      }
      if (queued.reason === 'refused') actions.count('codex-failed (refused)')
      else {
        actions.count(`codex-failed (${queued.reason} · ${queued.ran})`)
        if (!typer) return notQueued()
      }
      // A card's words go by a queue that was tried and by nothing else: what failed says nothing of where they went, and
      // the person is told the queue's own sentence (Diego, 2026-12-08, #4829). Plain words go on to a pane, as before.
      if (what !== 'plain') return notQueued()
    }
    // With no queue, a pane whose hook named its caller, which its adapter holds them to (cardTyper), takes a card's words
    // (#4829); else none does.
    if (what !== 'plain' && e.agent.engine === 'codex' && !typer) return notQueued()
    // Nor are they typed for a Claude Code with no mod polling and no such pane: one the scan found in Ghostty, an Orca or a
    // VS Code terminal, no hook of it heard, as nothing ties that pane to the conversation that rang. Its press is answered
    // as in a pane that does not type (replySends.ts): its mod waited for up to 5 s (routeSoon), none while Harness's plugin
    // is off in its home, then how to reach it, the card kept (Diego, 2026-12-08, #4829). Plain words are typed as before.
    if (what !== 'plain' && e.agent.engine === 'claude' && !typer && !this.modReady(e, actions)) {
      const state = this.pluginState(e, actions)
      if (state !== 'off') await actions.modPolled(e.agent.sessionId!, MOD_WAIT_MS)
      if (!this.live(e)) return noAnswer()
      if (!this.modReady(e, actions)) return { ok: false, reason: this.howToReach(e, actions, state)! }
    }
    if (this.modReady(e, actions)) {
      // A poll is held up to 25 s, and what it is given is submitted in the conversation its process is in by then.
      if (what !== 'plain' && this.replaced(e)) return noAnswer()
      const delivery = await actions.toMod(e.agent.sessionId!, text)
      if (delivery === 'taken') {
        if (clarify) clarify.at = this.deps.now()
        this.dialPrompt(e, what, clarify)
        actions.count('mod')
        return { ok: true }
      }
      // One before it still waits for the mod's next poll: typed into Orca now, this one would land before it.
      if (delivery === 'busy') return refuse('pending', `${name} has not taken your last words yet.`)
      // Its mod did not ask in 5 s, and no terminal takes them: a mod asks again within moments of a poll closing.
      if (!typer) return refuse('no-answer', `${name} is not listening yet. Try again in a moment.`)
    }
    // In that wait the session may also have ended, moved to another terminal or gone: the old one holds something else.
    // Each event names its panes afresh, so the same pane is known by its adapter and id, and a tab's by its proof too:
    // another process on the same tty has the same id.
    if (!typer) return noAnswer()
    const there = (): boolean => {
      const still = this.typing(e)
      return this.live(e) && still?.pane.adapter === typer.pane.adapter && still.pane.id === typer.pane.id
        && still.pane.proof?.pid === typer.pane.proof?.pid && still.pane.proof?.start === typer.pane.proof?.start
        // A card's words are for the session that rang: its entry is that one's for good, so only another that began there
        // since says it left.
        && (what === 'plain' || !this.replaced(e, typer.pane))
    }
    if (!there()) return noAnswer()
    // A prompt open in the terminal takes what is typed as its answer: Enter there would allow what the dial only shows,
    // as the core never types into a Harness pane that shows one (lib/messageHolds.ts `permission_open`).
    if (e.agent.state === 'needs-you') return waiting()
    // A working turn may show a prompt not yet heard of: Codex's approval overlay, which takes `y` or Enter, has no hook, and
    // Claude Code's comes a few hundred ms after its prompt opens.
    if (e.agent.state === 'working' || !this.idleKnown(e)) return busy()
    // The same checks, asked again by an adapter that waits before its words or their Enter: a turn that started, a
    // prompt that opened or a pane that moved meanwhile gets nothing more.
    const atPrompt = (): boolean => there() && e.agent.state !== 'needs-you' && e.agent.state !== 'working' && this.idleKnown(e)
    // Recorded first: `orca terminal send` returns once the prompt is submitted, and its turn's hook can be heard before.
    const record = this.dialPrompt(e, what, clarify)
    let typed: TypeResult
    try {
      typed = await typer.adapter.type!(typer.pane, text, e.agent.engine, atPrompt,
        ...(what !== 'plain' || message ? [what === 'plain' ? undefined : e.agent.sessionId] : []), ...(message ? [message] : []))
    } catch (error) {
      // Not known to be sent: the next start would be taken for it.
      if (clarify) this.forgetDialPrompt(e, record)
      throw error
    }
    // Only `true` was sent: a refusal is an object, and truthy.
    if (typed !== true) {
      this.forgetDialPrompt(e, record)
      // Orca's and cmux's answer too for a card's session that is no longer there, which will not be done there.
      if (typed === 'busy') return what !== 'plain' && !there() ? noAnswer() : busy()
      if (typed === 'waiting') return waiting()
      // `false`, or an answer outside the type, says nothing: a refusal, or a reason not to send, is read only off an
      // object that holds one, and a reason only when it is a word of the list, so fixed words alone reach the log.
      const saysNothing = (): SendResult => {
        // Nor whether it was before the write: an adapter says `false` after a write that failed, too.
        lost()
        return noAnswer()
      }
      if (!typed || typeof typed !== 'object') return saysNothing()
      if ('notSent' in typed) {
        if (!isTabsReason(typed.notSent)) return saysNothing()
        if (MAYBE_TYPED.includes(typed.notSent)) lost()
        actions.count({ notSent: typer.adapter, reason: typed.notSent })
        return { ok: false, reason: `${name} did not answer.` }
      }
      // Only a sentence of the adapters' list: words beyond it may be an app's own, and they would reach the device.
      if (!isAdapterRefusal(typed.refused)) return saysNothing()
      actions.count({ refused: typer.adapter })
      return { ok: false, reason: typed.refused }
    }
    if (clarify) clarify.at = this.deps.now()
    actions.count(typer.adapter)
    return { ok: true }
  }

  /** The dial's words reached the session: its next turn is theirs, not a person's. */
  private dialPrompt(e: Entry, what: SendKind, clarify?: ClarifySent): DialPrompt {
    const record = { at: this.deps.now(), what, clarify }
    if (e.dialPrompts.push(record) > MAX_DIAL_PROMPTS) e.dialPrompts.shift()
    return record
  }

  /** Words that did not reach it: their own record only, if no turn took it meanwhile. An earlier one is the mod's, or
   *  the queue's, for words still to come. */
  private forgetDialPrompt(e: Entry, record: DialPrompt): void {
    const i = e.dialPrompts.indexOf(record)
    if (i >= 0) e.dialPrompts.splice(i, 1)
    else if (record.clarify) this.notClarify(e)
  }

  /** The start that took Clarify's record was another's: its words were refused, or are not known to be sent. */
  private notClarify(e: Entry): void {
    this.clarifyTurns.over(e.agent.id)
    e.askedQuiet = undefined
    this.emit()
  }

  /** What its record says of a turn, for a Clarify: none where that is not known STAMP_WAIT_MS later, with no owner, by one in
   *  another process, whose look at the machine may be seconds old, and by a read that failed. OpenSessions itself counts a
   *  record that is missing or half written as no turn, as its own callers ask of an agent they are about to stop. */
  private recordBusy(e: Entry): Promise<boolean | undefined> {
    const read = async (): Promise<boolean | undefined> => {
      const owner = (await this.deps.openSessions.owners()).get(e.agent.sessionId!)
      if (owner?.pid !== e.pid) return undefined
      const busy = await externalEvidence(() => this.deps.openSessions.busy(owner), true)
      return busy.ok ? busy.value : undefined
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      read().catch(() => undefined),
      new Promise<undefined>((resolve) => {
        timer = setTimeout(() => resolve(undefined), STAMP_WAIT_MS)
        timer.unref()
      }),
    ]).finally(() => { clearTimeout(timer) })
  }

  /** Whether it rested at [from], as far as its hooks say, and since: they run before its record says that its turn is
   *  over, or goes on. By a clock that went back when it moved is not known: it may have been now, so it does not. */
  private atRest(e: Entry, from: number): boolean {
    if (e.agent.state === 'working' || e.agent.state === 'needs-you' || e.heldStop !== undefined) return false
    return from - e.movedAt >= TURN_SETTLE_MS
  }

  /**
   * What tells Clarify's start from any other, as its words go; [busy] is what its record says, and [from] when they were
   * sent. Only words sent to an agent at rest by its hooks and by its record are sure: queued behind a turn, their start
   * could not be told from a cron's round, a message of the person's or a turn another plugin's hook goes on with, and that
   * turn rings (Diego, 2026-12-03). Where its record does not say, nothing is sure: no hook is a word that its turn is the
   * only one. A stop is none (another plugin's Stop hook keeps one going), nor is a failure (Claude Code goes on with one its
   * quota stopped) or Esc (a message may be queued behind the turn it stopped).
   */
  private clarifySent(e: Entry, actions: ObservedActions, busy: boolean | undefined, from: number): ClarifySent {
    const sure = busy === false && this.atRest(e, from) && this.tellsTurn(e, actions) && !this.otherWords(e)
    return { sure, heard: e.heard, at: this.deps.now() }
  }

  /** Whether words of the dial that are not Clarify's may start a turn there: in line, not answered yet, or with no record.
   *  Asked as Clarify's go and as a start is heard, ahead of them or behind: nothing says which of its mod's prompts goes
   *  first. */
  private otherWords(e: Entry): boolean {
    const lately = (at: number): boolean => this.deps.now() - at < DIAL_PROMPT_TTL_MS
    const out = this.onTheirWay.get(e.agent.id)
    return e.dialPrompts.some(({ at, what }) => what !== 'clarify' && lately(at))
      || [...out?.open ?? []].some(({ what }) => what !== 'clarify')
      || (out?.unstartedAt !== undefined && lately(out.unstartedAt))
  }

  /**
   * Claude Code's, Codex's and Muse Code's idle is their turn state, as the scan and checkWorking read it. Nothing reads another
   * engine's turn for its state (the scan reads Cursor's for its answer alone): it reads idle only as it was listed,
   * before any hook told of a turn, so it is at its prompt only once a hook said its turn ended, done or errored.
   * cursor-agent is also at its prompt from a heard session-start until a turn starts
   * (docs/plans/2026-11-22-dial-vscode-cursor-voice-design.md, "cursor-agent's idle"): its turn under way stays busy, as
   * its approval prompt sends no hook and a typed Enter would answer it. Unverified: that cursor-agent sends
   * `sessionStart` as its screen opens rather than at its first submit; either way the turn-start after that submit
   * clears it.
   */
  private idleKnown(e: Entry): boolean {
    return e.agent.engine === 'claude' || e.agent.engine === 'codex' || e.agent.engine === 'muse' || e.agent.state === 'done' || e.agent.state === 'error'
      || (e.agent.engine === 'cursor' && e.startedAtPrompt === true)
  }

  /** Still listed, and its session has not ended. */
  private live(e: Entry): boolean {
    return this.entries.get(e.agent.id) === e && e.endAt === undefined
  }

  async focus(agent: HostAgent, latest: () => boolean): Promise<boolean | 'superseded'> {
    ++this.acted
    const e = this.reachable(agent.id)
    const actions = this.deps.actions
    if (!e || !actions) return false
    const waiting = this.waitFresh(e)
    if (waiting) {
      await waiting
      if (!latest()) return 'superseded'
      if (this.reachable(agent.id) !== e) return false
    }
    const target = this.target(e)
    if (!actions.canOpen(e.agent.id, target)) return false
    const tab = this.placedTab(e, target)
    if (tab) {
      // One that did not come still leaves the open its multiplexer's pane and the app, on the tab the app showed: the
      // line says so, by the adapter's fixed id alone. A refusal its adapter has logged.
      if ((await tab.adapter.focus(tab.pane)) === false) this.deps.log(`[observed] open · ${tab.adapter.id} · placed pane not shown`)
      if (!latest()) return 'superseded'
      if (this.reachable(agent.id) !== e) return false
    }
    const opened = await actions.open(e.agent.id, target)
    if (opened) await this.raiseAfter(agent)
    return opened
  }

  /** The pane a nested agent was placed at in an app that switches before its own open, other than the tapped pane's:
   *  the tab its multiplexer's client runs in, which the open never brings, as it names one pane (eval O11, 2026-11-25:
   *  the app came forward on the tab it showed). Never one of its own panes nor a held one, and only a focus: a place
   *  is a guess, shown wrong it costs a look (shownOnly). */
  private placedTab(e: Entry, target: OpenTarget): Located | undefined {
    if (!e.agent.nest) return undefined
    return this.shownOnly(e).find(({ adapter, pane }) => adapter.tap === 'before' && adapter.id !== target.pane?.adapter
      && !pane.held && !e.panes.some((own) => own.pane === pane) && adapter.canFocus(pane))
  }

  /** `open -b` brings the app forward on whichever tab it had: a pane that comes after its app (a tab) is raised once it
   *  came, also when the tapped pane was the multiplexer's inside that tab. Read after the open, as an agent that ended
   *  or moved meanwhile has no such pane to raise. A nested agent's is raised without asking whether a rest could show
   *  it: one shown only while its app is in front would be skipped while the front report lags the open. Its placed tab
   *  in an app that switches before its own was switched to before the open (placedTab). */
  private async raiseAfter(agent: HostAgent): Promise<void> {
    const e = this.reachable(agent.id)
    if (!e) return
    if (e.outer) {
      const tab = this.shownOnly(e).find(({ adapter, pane }) => adapter.tap === 'after' && adapter.canFocus(pane))
      if (tab) await tab.adapter.focus(tab.pane)
      return
    }
    const tab = this.restPanes(e).find(({ adapter }) => adapter.tap === 'after')
    if (tab?.adapter.canFocus(tab.pane)) await tab.adapter.focus(tab.pane)
  }

  /** A tap and a rest wait for its client's place read afresh (askAfresh), at most OUTER_FRESH_WAIT_MS: past it they act
   *  on what it holds, and the late answer still lands. None when nothing is asked: a tap or rest on an agent in no
   *  multiplexer acts in the same tick, as one that had no wait. */
  private waitFresh(entry: Entry): Promise<void> | undefined {
    const landing = this.askAfresh(entry)
    if (!landing) return undefined
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      landing.then(() => false),
      new Promise<true>((resolve) => { timer = setTimeout(() => resolve(true), OUTER_FRESH_WAIT_MS) }),
    ]).then((late) => {
      if (late) this.deps.log('[observed] outer · late')
      else clearTimeout(timer)
    })
  }

  /**
   * Its client's place read afresh for a tap or a rest (eval I13, PM 2026-11-24): a hook asks only at a session's or a
   * turn's start, and the scan once, so a person who attached its multiplexer from another tab since, and typed nothing,
   * would be shown the old tab. One landing an agent, shared while it runs and for FRESH_WITHIN_MS after: a burst of
   * taps and rests runs one lookup. None when there is nothing to ask (readAfresh). The landing always settles: a
   * lookup never rejects, yet one that did, or threw, would hold it unsettled, and every later tap and rest on the agent
   * would fail with it and never ask again.
   */
  private askAfresh(entry: Entry): Promise<void> | undefined {
    const held = entry.fresh
    if (held && (held.settledAt === undefined || this.deps.now() - held.settledAt < FRESH_WITHIN_MS)) return held.landing
    let read: Promise<void> | undefined
    try {
      read = this.readAfresh(entry)
    } catch (error) {
      read = Promise.reject(error)
    }
    if (!read) return undefined
    const fresh: NonNullable<Entry['fresh']> = {
      landing: read.catch((error: unknown) => {
        // Its kind, no error text: a path in it holds the account's name. The tap acts on what it holds.
        this.deps.log(`[observed] outer · lookup not read · ${errorKind(error)}`)
      }).then(() => { fresh.settledAt = this.deps.now() }),
    }
    entry.fresh = fresh
    return fresh.landing
  }

  /**
   * Its client's place, read afresh and landed. A hooked agent's is asked for its latest hook's ask, and lands as that
   * hook's answer does: a hook since then that asked anew wins (landOuter). One with no app and no client's process
   * (detached, not attached again, or failed) changes nothing, so a tap never moves its row to another page. A session
   * the scan placed, no hook told of yet, is asked by process as the scan asked it, over a table read now (a client
   * started since is in no older one), and lands as the scan's answer does (landNested): only one that names an app,
   * while no hook came. A table that cannot be read changes nothing. None when it is not nested, or its lookup has no
   * answer here (Windows).
   */
  private readAfresh(entry: Entry): Promise<void> | undefined {
    const ask = entry.outerAsk
    if (ask) {
      return this.deps.outer?.(ask.hints, ask.pid, undefined, { fresh: true })?.then((place) => {
        if (place.app || clientPid(place.pid)) this.landOuter(entry, ask, place.nest, place)
      })
    }
    const found = entry.scanNested
    const nested = this.deps.nested
    if (!found || !entry.scanPlaced || !this.unhooked(entry) || !this.deps.table || !nested) return undefined
    return this.deps.table().then(async (rows) => {
      const place = await nested({ ...found, rows }, { fresh: true })
      if (place) this.landNested(entry, place)
    }, (error: unknown) => {
      // Its kind, no error text: a path in it holds the account's name.
      this.deps.log(`[observed] outer · processes not read · ${errorKind(error)}`)
    })
  }

  /** Only a pane whose app can show it now (an Orca terminal, a Claude app session while that app is in front, a tab a
   *  watch can select) is shown without its app coming forward. */
  hasPane(agent: HostAgent): boolean {
    return this.shown(agent).length > 0
  }

  /** Each pane a rest shows, in turn: a tab first, as the pane inside it is seen only once its tab is. Busy if one was
   *  busy, failed only if every one failed. */
  async showPane(agent: HostAgent, tell?: PaneTell): Promise<PaneSwitch | 'superseded'> {
    const mine = ++this.acted
    const e = this.entries.get(agent.id)
    const waiting = e && this.live(e) ? this.waitFresh(e) : undefined
    if (waiting) {
      await waiting
      if (this.acted !== mine) return 'superseded'
    }
    const said: PaneSwitch[] = []
    for (const { adapter, pane } of this.shown(agent)) said.push(await adapter.show!(pane, agent.id, tell))
    return said.includes('busy') ? 'busy' : said.includes('ok') ? 'ok' : 'failed'
  }

  /** The panes a rest shows, from its latest event, while it lives: one it left, or an ended session's, holds something
   *  else now. An agent nested in a multiplexer is seen in the tab holding the multiplexer's client (a pane that comes
   *  after its app) and in its pane there: the first a rest can show of each. Any other is shown in its first such pane
   *  alone: an Orca terminal its handle names comes before the tab its tty is. Asked at each look: the front moves, and
   *  a watch comes and goes. */
  private shown(agent: HostAgent): Located[] {
    const e = this.entries.get(agent.id)
    return e && this.live(e) ? this.restPanes(e) : []
  }

  /** shown's panes of [e], whether it lives or not. */
  private restPanes(e: Entry): Located[] {
    const panes = this.shownOnly(e).filter(({ adapter, pane }) => rest(adapter, pane))
    if (!e.outer) return panes.slice(0, 1)
    const tab = panes.find(({ adapter }) => adapter.tap === 'after')
    const inTab = panes.find(({ adapter }) => adapter.tap !== 'after')
    return [tab, inTab].filter((located) => located !== undefined)
  }

  /** What a tap opens: its app, and the first of its panes the opener brings forward. Asked at each look, as a rest's.
   *  An agent placed by its caller, or found by the scan, has had no hook to name its app: its pane's adapter names it.
   *  Muse Code's hooks never do: with no such pane it is the app the scan read from its parents. For any other that app
   *  is a guess where its place is not clear, and opens nothing.
   *  A nested agent's placed tab in another app that switches first is not the target: focus switches to it before the
   *  open (placedTab). */
  private target(e: Entry): OpenTarget {
    const panes = this.shownOnly(e)
    // The pane of the host that made its terminal is where it is: one before it in the adapters' order only holds it
    // (tmux inside a Zellij pane). A held pane comes after its others: switched to, it shows the terminal, editor or
    // multiplexer the agent was started from, not the one it runs in.
    const near = panes.find(({ adapter, pane }) => adapter.id === e.ptyOwner && tapped(adapter, pane))
      ?? panes.find(({ adapter, pane }) => !pane.held && tapped(adapter, pane))
      ?? panes.find(({ adapter, pane }) => tapped(adapter, pane))
    const bundle = e.bundle ?? (near ? near.adapter.bundle : e.agent.engine === 'muse' ? APP_BUNDLES[e.agent.app] : undefined)
    return { ...(bundle ? { bundle } : {}), ...(near ? { pane: near.pane } : {}) }
  }

  /** What a rest and a tap may show: its panes, and in an adapter where it has none of its own, the pane the scan's
   *  lookup or its caller placed it at (placeIn). A place is a guess: showing the wrong terminal costs a look, while
   *  words typed there would run at another's prompt. So only these two, its name and Orca's scope (shownAt) read it,
   *  never words, `byPane` or `paneOf`. */
  private shownOnly(e: Entry): readonly Located[] {
    return (this.deps.actions?.adapters ?? []).flatMap((adapter) => {
      const pane = this.placeIn(e, adapter.id)
      return pane ? [{ adapter, pane }] : []
    })
  }

  /** Its pane in that adapter as a rest, a tap and its name read it: its own; else the one the scan's lookup placed it
   *  at (Entry.placed); else the one its caller placed it at; else its held one; else the one its kept hints name
   *  (Entry.kept), as whatever is known now is newer. A held pane counts as none for paneOf,
   *  which the devices read to place the agent where it runs, while the held pane shows only where it was started from. */
  private placeIn(e: Entry, adapter: string): Pane | undefined {
    const own = e.panes.find(({ pane }) => pane.adapter === adapter)?.pane
    if (own && !own.held) return own
    if (e.placed?.adapter === adapter) return e.placed
    const at = this.paneNames.get(adapter)?.placed.get(e.agent.id)
    return at === undefined ? own ?? e.kept?.find((pane) => pane.adapter === adapter) : { adapter, id: at }
  }

  /** Every pane its adapters know it by, afresh: a session resumed elsewhere keeps none it left. One paired with an hc
   *  terminal is where that terminal's hook would place it. A session the scan found has no caller until its first hook:
   *  its own process (the engine's record's, or the rollout's owner) places it. */
  private locate(entry: Entry): void {
    const place = this.placeOf(entry)
    entry.panes = (this.deps.actions?.adapters ?? []).flatMap((adapter) => {
      const pane = adapter.paneOf(place)
      return pane ? [{ adapter, pane }] : []
    })
  }

  /** Where it runs, as its adapters read it: a proof only where its own tty and its process's start were read. A Codex
   *  server's session names no process, by pid or proof: the server is under whichever TUI started it, and its client
   *  was found by its folder, a place to show, never one whose words a process proves (askServed). A start read for the
   *  TUI that ran it before its daemon did is that TUI's. */
  private placeOf(entry: Entry): Place {
    const hints = entry.paired ? { HC_TERMINAL_ID: entry.paired.address } : entry.hints
    const served = this.servedBy(entry)
    const proof = entry.ttyStart === undefined || served ? undefined : { pid: entry.ttyPid!, start: entry.ttyStart }
    return { host: entry.agent.host, app: entry.agent.app, hints, tty: entry.tty, proof, hostSession: entry.hostSession,
      pid: served ? undefined : entry.caller ?? entry.pid, sessionId: entry.agent.sessionId,
      engine: entry.agent.engine, cwd: entry.agent.cwd, outer: entry.outer, ptyOwner: entry.ptyOwner }
  }

  /** The live agent in that app's tab: of two that read the same tty, the one heard from last. */
  byTab(app: string, tty: string): HostAgent | undefined {
    let found: Entry | undefined
    for (const e of this.entries.values()) {
      if (e.tty !== tty || e.agent.app !== app || !this.live(e)) continue
      if (!found || e.agent.lastActivityAt > found.agent.lastActivityAt) found = e
    }
    return found && { ...found.agent }
  }

  /** Whether another live agent reads that tty of [app] than the one in process [pid]: one whose tty was read for
   *  another process, a nested one, whose tty is its client's tab, or one in that app whose tty read has not answered or
   *  failed: it may be on any of the app's tabs. Words typed there could reach either. A codex exec takes its app from
   *  the environment of the agent that ran it, so an unread one in another app is on none of these tabs, and one failed
   *  read there does not refuse every tab here. */
  othersOnTty(app: string, tty: string, pid: number): boolean {
    for (const e of this.entries.values()) {
      if (e.ttyPid === pid || !this.live(e)) continue
      if (e.tty === tty || (e.ttyPid !== undefined && !e.ttyRead && e.agent.app === app)) return true
    }
    return false
  }

  /** The live agent with that adapter's pane of that id: of two, the one heard from last. A held pane is not its own, as
   *  for paneOf. */
  byPane(adapter: string, id: string): HostAgent | undefined {
    let found: Entry | undefined
    for (const e of this.entries.values()) {
      if (!this.live(e) || !e.panes.some(({ pane }) => pane.adapter === adapter && pane.id === id && !pane.held)) continue
      if (!found || e.agent.lastActivityAt > found.agent.lastActivityAt) found = e
    }
    return found && { ...found.agent }
  }

  /** A live agent's pane id in that adapter; none when it has no pane there, or its session ended. A held pane is not
   *  its own: the devices' paths that read this (Orca's ring order, the scroll) take it for none. */
  paneOf(agentId: string, adapter: string): string | undefined {
    const e = this.entries.get(agentId)
    return e && this.live(e) ? e.panes.find(({ pane }) => pane.adapter === adapter && !pane.held)?.pane.id : undefined
  }

  /** Whether a live agent holds a pane its adapter keys [key] (Pane.held) and the asker's row folds into it: that
   *  agent's maker is not read yet, so the pane may be its own, or the asker carries its session, the same agent another
   *  source lists. A source that types into panes asks it first, so what folds with a held pane takes no words there by
   *  that source's route either. */
  holds(key: string, asker: { engine: string; sessionId?: string }): boolean {
    for (const e of this.entries.values()) {
      if (!this.live(e) || !e.panes.some(({ adapter, pane }) => pane.held && adapter.paneKey?.(pane) === key)) continue
      if (e.ptyOwner === undefined) return true
      if (asker.sessionId !== undefined && asker.engine === e.agent.engine && asker.sessionId === e.agent.sessionId) return true
    }
    return false
  }

  /** Each live agent the scan found on a terminal [host]'s server made, no hook told of yet, with its parents below that
   *  server: the devices find the herdr pane of one whose herdr row names no session by that pane's shell
   *  (services/devices.ts placeInHerdr). */
  foundNested(host: string): { agentId: string; parents: readonly number[] }[] {
    return [...this.entries.values()].flatMap((e) =>
      (e.nestParents && e.agent.nest === host && this.unhooked(e) ? [{ agentId: e.agent.id, parents: e.nestParents }] : []))
  }

  /** A live agent's latest process, the one whose window a raise brings forward, and its app; none once its session
   *  ended, as its window holds something else now. Nested in a multiplexer, the process is the client its app holds:
   *  the agent's own is under the multiplexer's server, which owns no window. A client in a terminal with no page is
   *  that client too (Entry.outerPid), or on Windows the terminal whose window holds it (herdrOuter.ts). `outer` says
   *  the pid is the outer answer's: only such a pid is raised on Windows (open.ts), as the agent's own process there is
   *  under herdr's server. */
  windowOf(agentId: string): { pid: number; app: string; outer?: true } | undefined {
    const e = this.reachable(agentId)
    if (!e) return undefined
    const client = e.outer?.pid ?? e.outerPid
    if (client !== undefined) return { pid: client, app: e.agent.app, outer: true }
    // A Codex server's window is whichever TUI's started it, or none: never its session's.
    if (this.servedBy(e)) return undefined
    // A kept stop's process is gone: the window is the one holding the place it ran in.
    return { pid: this.entries.has(agentId) ? e.caller ?? e.pid : this.stops.get(agentId)!.place.pid, app: e.agent.app }
  }

  /** A live agent's tab, the tty byTab reads: its own in a tab app, its multiplexer client's when nested (a hook's
   *  outer answer, or the scan's place); none when it has none, or its session ended. */
  tabTty(agentId: string): string | undefined {
    const e = this.entries.get(agentId)
    return e && this.live(e) ? e.tty : undefined
  }

  /** A live agent's pane id in that adapter as a rest, a tap and its name read it (placeIn), a held one too, which
   *  only a tap shows; none once its session ended. Orca's ring for the worktree on screen reads this, not paneOf: a
   *  held terminal is still in the worktree the agent was started from, while words and the focus watch keep to its
   *  own panes. */
  shownAt(agentId: string, adapter: string): string | undefined {
    const e = this.entries.get(agentId)
    return e && this.live(e) ? this.placeIn(e, adapter)?.id : undefined
  }

  /**
   * Its tty, read once per process in the background: a session resumed in another tab runs in a process of its own, and
   * the old tab holds something else now, so its tty goes at once. An answer lands only on its own entry, and only while
   * that process is still its latest. A read that fails said nothing of the tty: a later event reads it again, `??` never.
   */
  private learnTty(entry: Entry, pid: number): void {
    const now = this.deps.now()
    if (entry.ttyPid === pid && (entry.ttyFailedAt === undefined || now - entry.ttyFailedAt < TTY_RETRY_MS)) return
    entry.ttyPid = undefined
    entry.tty = undefined
    entry.ttyStart = undefined
    entry.ttyRead = undefined
    entry.ttyFailedAt = undefined
    this.locate(entry)
    if (!this.deps.tty || !isTabApp(entry.agent.app)) return
    entry.ttyPid = pid
    this.deps.tty(pid).then((read) => {
      if (entry.ttyPid !== pid) return
      entry.tty = read?.tty
      entry.ttyStart = read?.start
      entry.ttyRead = true
      this.locate(entry)
    }, (error) => {
      if (entry.ttyPid === pid) entry.ttyFailedAt = now
      // Its kind only: never the pid or the session.
      this.deps.log(`[observed] tty · not read · ${errorKind(error)}`)
    })
  }

  /**
   * The app of a caller whose hints leave it to its parents (walked), from its parents as the open scan reads them:
   * walked once per process, as its tty is read, and one walk at a time. Until the walk answers, the session keeps the app
   * it had. The answer lands only while that process is still its caller, its latest hook still leaves the app to it, no
   * outer place holds it and it is live, and a nested one's tty is not read for it; a caller it moved to is walked next.
   * An ended session keeps the answer for its caller, for a resume from it. A session no longer listed is walked no more.
   * One that names no listed app, or fails, leaves the app the hints [named]: the unknown one when they name none.
   */
  private learnApp(entry: Entry, pid: number, named: string): string {
    if (entry.appPid === pid) return entry.appWalking ? entry.agent.app : entry.callerApp ?? named
    if (entry.appWalking) return entry.agent.app
    entry.appPid = pid
    entry.callerApp = undefined
    entry.callerOther = undefined
    entry.appWalking = true
    const others = new Map<number, DialOtherApp>()
    this.looksUp(entry, this.deps.apps!([pid], undefined, others).then((apps) => apps.get(pid), (error) => {
      // Its kind only: no error text, as a path in it holds the account's name.
      this.deps.log(`[observed] app · not read · ${errorKind(error)}`)
      others.set(pid, 'unknown')
      return undefined
    }).then((app) => {
      entry.appWalking = false
      entry.callerApp = app
      entry.callerOther = others.get(pid)
      // Its latest hook named its app, or it is seen in the app holding its multiplexer's client (askOuter), which a walk
      // that ends at the multiplexer's server cannot name: that stands. An ended one is on no app's page, and a Codex
      // server's session on its client's (askServed).
      if (!walked(entry.hints, this.deps.platform) || entry.outer || !this.live(entry) || this.servedBy(entry)) return
      // It moved to another process during the walk: that one is walked now.
      if (entry.caller !== pid) {
        this.learnApp(entry, entry.caller!, detectApp(entry.hints))
        return
      }
      const had = entry.agent.app
      // Placed again for its app's bundle too: the editor its parents named is the one a tap opens.
      this.placeApp(entry, entry.hints, pid)
      // Nested, its caller's tty is the multiplexer's pane's, which no tab holds: never read (askOuter).
      if (entry.agent.app === had || entry.outerAsk) this.locate(entry)
      else {
        // Its tty was read for the app it had: one in a tab app now has its tab read, and one that left it has none.
        entry.ttyPid = undefined
        this.learnTty(entry, pid)
      }
      this.emit()
    }))
    return entry.agent.app
  }

  /**
   * The host that made its caller's terminal (Place.ptyOwner), read once per process in the background, as its tty is,
   * and only for a Muse Code or a caller whose hints name a pane that asks it (PTY_HINTS): until it lands, a terminal's or a
   * multiplexer's pane only holds the agent, and takes no words. An answer lands only while that process is still its
   * caller, null when it named no host: placed again, its adapters know the read landed, and may say so. A host named is
   * told; none is told only when a held pane's key goes, as the list showed it while the read ran (list), and every pane
   * stays held as it was. A read that failed said nothing of the host: a later event reads it again, no sooner than
   * TTY_RETRY_MS.
   */
  private learnPtyOwner(entry: Entry, pid: number): void {
    // Muse Code's hooks carry none of its terminal's variables; on Windows its words need no terminal (museConsole.ts).
    const asks = entry.agent.engine === 'muse' ? this.deps.platform !== 'win32' : PTY_HINTS.some((key) => entry.hints[key] !== undefined)
    if (!this.deps.ptyOwner || !asks) return
    const now = this.deps.now()
    if (entry.ptyPid === pid && (entry.ptyFailedAt === undefined || now - entry.ptyFailedAt < TTY_RETRY_MS)) return
    entry.ptyPid = pid
    entry.ptyOwner = undefined
    entry.ptyFailedAt = undefined
    this.looksUp(entry, this.deps.ptyOwner(pid).then((owner) => {
      if (entry.ptyPid !== pid) return
      entry.ptyOwner = owner ?? null
      if (!this.live(entry)) return
      this.locate(entry)
      if (owner !== undefined || entry.panes.some(({ adapter, pane }) => pane.held && adapter.paneKey)) this.emit()
    }, (error) => {
      if (entry.ptyPid === pid) entry.ptyFailedAt = now
      // Its kind only: never the pid or the session.
      this.deps.log(`[observed] pty · not read · ${errorKind(error)}`)
    }))
  }

  /**
   * Where an agent nested in a multiplexer whose own pty is no tab is seen (ObservedDeps.outer): an agent in Diego's tmux
   * sat on a "tmux" page while the dial followed Terminal, whose page was empty (2026-11-19), and one in the herdr his
   * Terminal tab ran sat on a "herdr" page the same way (2026-11-19). Asked at its session's start and
   * at each turn's, as the person may have attached from another app since, and at an event whose caller or hints the
   * last ask was not for. Another caller or pane drops the client's place (its tab and process) at once, so no tap or
   * rest uses the old tab; a new ask keeps it until its answer, so the agent does not leave its page meanwhile. The
   * scan's place, or the multiplexer its maker read gave with no place, counts as such an ask at the first hook, when
   * that hook is nested too and comes from the process the scan found:
   * Diego's idle agent placed on iTerm2's page by the scan (2026-11-22) must not drop to tmux's page while its first
   * hook's own lookup runs, while a resume in another pane holds another client; nor one the scan put on tmux's page
   * drop to the page of the app its pane's bundle id names. Only the latest ask's answer lands, while the session
   * lives. Its multiplexer (HostAgent.nest) stays where the place stays, and the answer gives the answer's, its host with
   * it: an agent is on tmux's or herdr's page only while that lookup confirms its own terminal is the pane (Diego,
   * 2026-11-23). Where the place goes at once, its multiplexer goes with it, unless a lookup was asked and the hook's
   * hints carry that multiplexer's own variable (NEST_VARIABLE): the last confirmation then stands until the new ask
   * answers, as for the same caller, since a resume's new caller in the same herdr left herdr's ring for its lookup's
   * length and came back at its end, and two at once emptied herdr's page, the dial falling back to the app in front
   * (eval I14, 2026-11-25). An answer that could not read whether the multiplexer made the caller's terminal (`unread`:
   * tmux not answering, the process table or a tty not read) leaves a confirmed multiplexer and its place as they were:
   * a tmux that did not answer at a turn's start took an agent off tmux's page (backlog 2026-11-30, pro-app-swipe
   * point 5). With none confirmed yet it lands as an answer that found none.
   * Whether it is nested: its caller's tty is then the multiplexer's pane's, which no tab holds, so it is never read and
   * an old one goes.
   */
  private askOuter(entry: Entry, e: ObservedHookEvent): boolean {
    const last = entry.outerAsk
    const same = last !== undefined && last.pid === e.callerPid && sameHints(last.hints, e.hostHints)
    const scanned = entry.scanPlaced
    entry.scanPlaced = undefined
    entry.scanNested = undefined
    if (same && e.event !== 'session-start' && e.event !== 'turn-start') return true
    // The same caller's new ask keeps what the last one landed, a client in no listed app too (placeApp): a detached
    // agent asked again at its next turn stays off its hints' app's page until the answer.
    const ask: NonNullable<Entry['outerAsk']> = same && last.landed
      ? { pid: e.callerPid, hints: e.hostHints, landed: true }
      : { pid: e.callerPid, hints: e.hostHints }
    // Its multiplexer lands as soon as the maker's read confirms it, before the client's steps end (OuterLookup's made).
    const answer = this.deps.outer?.(e.hostHints, e.callerPid, (nest) => this.landOuter(entry, ask, nest))
    if (!same && !(scanned && answer && e.callerPid === entry.pid)) {
      entry.outer = undefined
      entry.outerPid = undefined
      // A caller whose hints still say the multiplexer it was confirmed in keeps it until its own ask answers (eval I14).
      const nest = entry.agent.nest
      if (!answer || !nest || !e.hostHints[NEST_VARIABLE[nest]]) delete entry.agent.nest
    }
    if (!answer) {
      entry.outerAsk = undefined
      return false
    }
    entry.outerAsk = ask
    entry.ttyPid = undefined
    entry.ttyFailedAt = undefined
    entry.tty = entry.outer?.tty
    entry.ttyStart = undefined
    this.looksUp(entry, answer.then((place) => this.landOuter(entry, ask, place.nest, place)))
    return true
  }

  /** What [ask] learnt lands while it is the latest ask and the session lives: its multiplexer [nest] (none: its hints'
   *  host), and the client's [place] once its steps end. A multiplexer told with nothing new changes nothing, nor does a
   *  place `unread` with no multiplexer while one is confirmed: its lookup could not tell (backlog 2026-11-30,
   *  pro-app-swipe point 5). */
  private landOuter(
    entry: Entry, ask: NonNullable<Entry['outerAsk']>, nest: Nest | undefined, place?: Awaited<NonNullable<ReturnType<OuterLookup>>>,
  ): void {
    if (entry.outerAsk !== ask || !this.live(entry)) return
    if (place?.unread && !nest && entry.agent.nest) return
    if (place) {
      ask.landed = true
      entry.outer = place.app ? { app: place.app, tty: place.tty, pid: place.pid } : undefined
      entry.outerPid = !place.app && clientPid(place.pid) ? place.pid : undefined
      entry.tty = entry.outer?.tty
      entry.ttyStart = undefined
    } else if (entry.agent.nest === nest && !entry.agent.appPending) return
    if (nest) entry.agent.nest = nest
    else delete entry.agent.nest
    entry.agent.host = nest ?? detectHost(ask.hints)
    this.placeApp(entry, ask.hints, ask.pid)
    // Its first hook's ask held it pending (ingest): placed now.
    delete entry.agent.appPending
    this.locate(entry)
    this.emit()
  }

  /** Its app, and the one a tap brings forward: the app it is seen in when nested, else the one its hints name; hints
   *  that name none, or only a word Cursor says too (walked), learn it from the caller's parents. */
  private placeApp(entry: Entry, hints: Readonly<Record<string, string>>, pid: number): void {
    // On Windows a herdr pane's hints are those of the client that started herdr's server: the hook names its app from
    // its own environment (notify.mjs lookUpWindowsApp), which the pane inherits from the server, and the server from
    // that first client (spec 2026-11-25-dial-herdr-windows-app-design.md, "What Windows does today"). Once herdr's
    // lookup confirmed the pane, only its answer names the app, and a client in no listed app is the unknown one, never
    // the hint's (decision 4, PM 2026-11-26). No walk either: the caller's parents end at herdr's server.
    if (this.deps.platform === 'win32' && entry.agent.nest === 'herdr') {
      entry.agent.app = entry.outer?.app ?? UNKNOWN_APP
      entry.bundle = entry.outer ? APP_BUNDLES[entry.outer.app] : undefined
      return
    }
    const named = detectApp(hints)
    const walk = walked(hints, this.deps.platform)
    // A pane inherits the bundle id of the terminal that started its multiplexer's server: once its lookup landed with no
    // client in a listed app (detached, or in a terminal with no page), it has no app, never the hint's, which holds no
    // client of it (final review, 2026-11-26). While the lookup runs, the hint's app stands.
    const clientless = entry.agent.nest && entry.outerAsk?.landed
    entry.agent.app = entry.outer?.app
      ?? (clientless ? UNKNOWN_APP : walk && this.deps.apps ? this.learnApp(entry, pid, named) : named)
    // An app named by a word another app says too (walked: VS Code's TERM_PROGRAM, which Cursor says) has the bundle of
    // the app its parents named, else a tap on Cursor started from Terminal (`cursor .`) opened VS Code. So has the
    // extension's tab, whose word names no app: a walk that names none leaves it none, never a guessed editor's.
    const byApp = walk && (named !== UNKNOWN_APP || hints.CLAUDE_CODE_ENTRYPOINT === EXTENSION_TAB)
    entry.bundle = entry.outer ? APP_BUNDLES[entry.outer.app] : bundleOf(byApp ? entry.agent.app : entry.agent.host, hints)
  }

  /** Places a session by its own hook. Whether where it is seen is still to be learnt, or is no terminal of its own: its
   *  caller's tty is then not read. */
  private placeByHook(entry: Entry, e: ObservedHookEvent): boolean {
    const a = entry.agent
    // Its own hook places it now, and with a caller it is never paired again. The pairing's Herdr is given back first:
    // no hook said it, so until the caller's parents answer it keeps the app the scan gave it, and until its lookup
    // answers the multiplexer (askOuter).
    if (entry.paired) {
      a.app = entry.paired.app
      if (entry.paired.nest) a.nest = entry.paired.nest
    }
    entry.paired = undefined
    entry.hostSession = undefined
    // From its first hook, its panes are the hook's: the scan's pane goes, as the hook names the pane it runs in.
    entry.placed = undefined
    entry.kept = undefined
    const served = this.askServed(entry, e)
    return served || this.placeHooked(entry, e)
  }

  /** Its place from a hook's hints and its caller, and that hook's hints, caller and pane maker kept. Whether it is
   *  nested. */
  private placeHooked(entry: Entry, e: ObservedHookEvent): boolean {
    const a = entry.agent
    // A hook says where a session runs: one the open scan found is not known yet until its first, unless its parent
    // processes named its app. A hook whose hints name no app (the Codex app's own Codex) learns it from its caller's
    // parents. Its host is the multiplexer askOuter keeps, else the nearest its hints name.
    const nested = this.askOuter(entry, e)
    a.host = a.nest ?? detectHost(e.hostHints)
    this.placeApp(entry, e.hostHints, e.callerPid)
    // One nested with no multiplexer known stays pending until its lookup answers: its hints' bundle id is the one its
    // multiplexer's server started with (iTerm2's for a tmux started there), which may hold no client of it, so that app
    // in front must not show its page for it before the answer names the app holding its client, if any (placeApp). One
    // the scan's maker read put on its multiplexer's page, kept there (askOuter), is placed: it counts on that page while
    // its lookup runs.
    if (!nested || a.nest) delete a.appPending
    // Every event's own: a session resumed elsewhere must not be typed into the terminal it left.
    entry.hints = e.hostHints
    // Claude Code's word on how it was started, which another engine run from its shell inherits, is no word on that one.
    const { CLAUDE_CODE_ENTRYPOINT: _entrypoint, ...others } = e.hostHints
    entry.otherApp = otherProduct(e.engine === 'claude' ? e.hostHints : others)
    entry.caller = e.callerPid
    this.learnPtyOwner(entry, e.callerPid)
    return nested
  }

  /**
   * Whether a Codex hook is placed by its served lookup (ObservedDeps.served) rather than its hints: Codex 0.167+ runs a
   * `codex` typed in a terminal as a client of one daemon, which runs every hook with the first TUI's environment and no
   * terminal, so its hints, its tty and its parents are another tab's (Diego, CLI 0.6.90, 2026-11-26: a Codex in
   * Terminal on no page). Asked once a caller, before any hint is read: until the answer the session is on no app's page,
   * as a guess could be the wrong one. A caller that is no server is placed by its hints then, and from then on at once.
   * A server's session is asked again at its start, as it may have been resumed in another TUI, and at a turn's while no
   * client is known, or only its app: several TUIs in one app, its tab comes once one is left (Ken's VM, 2026-11-27,
   * #4663 step 10); it keeps its place until the answer. Only the latest ask's answer lands. An ask that could not read
   * the machine says nothing: a server's session keeps its place, and any other stays on no page until its next hook
   * asks again, as the hints of a daemon's hook are another session's, its tmux pane or Orca terminal among them.
   */
  private askServed(entry: Entry, e: ObservedHookEvent): boolean {
    if (!this.deps.served || e.engine !== 'codex') return false
    const last = entry.served
    const same = last?.pid === e.callerPid
    if (same && last.is === false) return false
    const again = same && (last.is === null
      || (last.is === true && (e.event === 'session-start' || (e.event === 'turn-start' && entry.outer?.pid === undefined))))
    if (same && !again) last.hook = e
    else {
      const ask: ServedState = { pid: e.callerPid, ...(same && last.is ? { is: true } : {}), hook: e }
      entry.served = ask
      // Until this ask's answer: the last one's may be of another terminal.
      entry.servedUnread = true
      this.looksUp(entry, this.deps.served([{ pid: e.callerPid, cwd: e.cwd ?? entry.agent.cwd }]).then(
        ([answer]) => { this.landServed(entry, ask, answer) },
        (error: unknown) => {
          // Its kind only: no error text, as a path in it holds the account's name.
          this.deps.log(`[observed] served · not read · ${errorKind(error)}`)
          if (entry.served === ask && ask.is === undefined) ask.is = null
        },
      ))
    }
    // Its hints and its tty are the first TUI's, and its multiplexer that TUI's: none is kept, nor what the scan's nested
    // lookup placed.
    const a = entry.agent
    entry.scanPlaced = undefined
    entry.scanNested = undefined
    entry.outerAsk = undefined
    entry.outerPid = undefined
    entry.ttyPid = undefined
    entry.hints = {}
    entry.otherApp = undefined
    entry.caller = e.callerPid
    // A daemon already answered keeps the host, nest and pane its answer placed (placeServed): it is not asked again at
    // a turn, and a host reset here said `terminal` for a Codex TUI in Ghostty from its second hook on.
    if (entry.served!.is) {
      entry.placed = entry.servedPane
      return true
    }
    delete a.nest
    a.host = detectHost(entry.hints)
    entry.outer = undefined
    entry.servedClients = undefined
    entry.servedPane = undefined
    entry.tty = undefined
    entry.bundle = undefined
    a.app = UNKNOWN_APP
    a.appPending = true
    return true
  }

  /** What [ask] learnt lands while it is the latest ask and the session lives: no server, and the hook that waited is
   *  placed by its hints; a server, and its client's app, tab and process place it, or none is known and it is on no
   *  app's page. Named again, as a hook names it once placed: a pane its place gives may name it (nameOf). */
  private landServed(entry: Entry, ask: ServedState, answer: Served | undefined): void {
    if (entry.served !== ask || !this.live(entry)) return
    ask.is = answer !== undefined
    if (answer) this.placeServed(entry, answer)
    else {
      const nested = this.placeHooked(entry, ask.hook)
      this.locate(entry)
      this.keepPlace(entry)
      if (!nested) this.learnTty(entry, ask.pid)
    }
    entry.agent.name = this.nameOf(entry)
    this.emit()
  }

  /** A Codex server's session at its client: that TUI's app, tab and process, or that app alone for several TUIs there,
   *  or, for a TUI in tmux or herdr, the app holding the multiplexer's client, nested at its pane, or no app's page when
   *  none is known. */
  private placeServed(entry: Entry, { client, clients, nest, pane, unread }: Served): void {
    entry.outer = client
    entry.servedClients = clients
    entry.servedUnread = unread
    entry.tty = client?.tty
    entry.agent.app = client?.app ?? UNKNOWN_APP
    if (nest) entry.agent.nest = nest
    else delete entry.agent.nest
    // The dial's row, the usage counts and the notice's place ("In Terminal", devices.ts) read the host: a Claude row's
    // is its multiplexer when nested, else its app, and so is this one's.
    entry.agent.host = nest ?? client?.app ?? UNKNOWN_APP
    entry.placed = entry.servedPane = pane
    delete entry.agent.appPending
    entry.bundle = client && APP_BUNDLES[client.app]
    this.locate(entry)
  }

  /**
   * Keeps its latest hook's hints for the next start of the daemon (keptPlaces.ts), once a look gave its process's start:
   * at each hook, and at that look (tick). Only hints of the very process it runs in: none before its first hook, nor of
   * a caller that is not that process. A Codex server runs every hook with the first TUI's hints, so askServed leaves it
   * none, and none kept.
   */
  private keepPlace(entry: Entry): void {
    if (entry.generation === undefined || entry.caller !== entry.pid) return
    // For the counts alone: kept, a row of it would place nothing.
    const { SSH_CONNECTION: _ssh, ...hints } = entry.hints
    this.deps.kept?.keep(entry.agent.engine, entry.pid, entry.generation, hints)
  }

  /** The panes the hints kept of its very process name, in the adapters' order, each held to its form as a hook's is. */
  private keptPanes(entry: Entry, starts: Starts): readonly Pane[] | undefined {
    const start = starts.get(entry.pid)
    const hints = start === undefined ? undefined : this.deps.kept?.hintsOf(entry.agent.engine, entry.pid, start)
    if (!hints) return undefined
    const place = { ...this.placeOf(entry), host: detectHost(hints), hints }
    return (this.deps.actions?.adapters ?? []).flatMap((adapter) => adapter.paneOf(place) ?? [])
  }

  /** When each of the look's processes started, asked only when hints of one of [pids] are kept. */
  private async startsOf(pids: readonly number[]): Promise<Starts> {
    if (!this.deps.starts || !this.deps.kept?.names(pids)) return new Map()
    try {
      return await this.deps.starts()
    } catch (error) {
      // Its kind only: each waits for its next hook.
      this.deps.log(`[observed] scan · starts not read · ${errorKind(error)}`)
      return new Map()
    }
  }

  /** Its latest hook's caller is a Codex server, or may be while its first ask runs (askServed). */
  private servedBy(entry: Entry): boolean {
    return entry.served !== undefined && entry.served.is !== false
  }

  private emit(): void {
    for (const l of [...this.listeners]) l()
  }

  /** Replaces that adapter's names for its panes whole, and the panes its caller placed agents with none of its at, and
   *  names every live agent again: the change is told once. A place names an agent, and a rest and a tap show it
   *  (shownOnly); it is never one of its panes, so no words reach it. A place that came or went is told too: what a tap
   *  can reach changed. */
  setPaneNames(adapter: string, names: ReadonlyMap<string, PaneName>, placed: ReadonlyMap<string, string>): void {
    const was = this.paneNames.get(adapter)?.placed
    this.paneNames.set(adapter, { names, placed })
    let changed = false
    for (const e of this.entries.values()) {
      if (!this.live(e)) continue
      if (was?.get(e.agent.id) !== placed.get(e.agent.id)) changed = true
      const name = this.nameOf(e)
      if (name === e.agent.name) continue
      e.agent.name = name
      changed = true
    }
    if (changed) this.emit()
  }

  /** A pane name the person set wins; else the name they gave the session; else its pane's name, else its folder's. */
  private nameOf(e: Entry): string {
    const pane = this.paneName(e)
    // A pane's name is its app's whole text, uncut: masked whole.
    if (pane?.renamed) return maskSecrets(pane.title).text
    return e.title ?? (pane ? maskSecrets(pane.title).text : folderName(e.agent.cwd, e.agent.engine))
  }

  /** The name of its pane in the first adapter that names one, the pane a rest and a tap show there (placeIn). */
  private paneName(e: Entry): PaneName | undefined {
    for (const [adapter, { names }] of this.paneNames) {
      const id = this.placeIn(e, adapter)?.id
      const name = id === undefined ? undefined : names.get(id)
      if (name) return name
    }
    return undefined
  }

  /** What the permission prompt the agent waits on asks, while it waits; '' for a prompt that names nothing. */
  waitingOn(agentId: string): string | undefined {
    return this.entries.get(agentId)?.asked
  }

  /** Whether the agent waits on a question Codex queued (#5621): its ring counts as a pane's queued question's. */
  waitsOnQueued(agentId: string): boolean {
    return this.entries.get(agentId)?.askedTool === QUEUED_ASK
  }

  /** The error an outside Codex's rollout ended its turn on, masked, while that agent is listed error by it (Entry.failure). */
  failureOf(agentId: string): string | undefined {
    const e = this.entries.get(agentId)
    return e?.agent.state === 'error' ? e.failure : undefined
  }

  /** How many prompts the agent's hook asked; 0 for an agent it does not list. */
  promptsAsked(agentId: string): number {
    return this.entries.get(agentId)?.prompts ?? 0
  }

  /** What the prompt the agent waits on is for, and which of its prompts it is, the same for as long as it waits: none of its
   *  words. Undefined while it waits on none, and where no hook named the tool. */
  waitsFor(agentId: string): { kind: 'leave' | 'question'; nth: number } | undefined {
    const e = this.entries.get(agentId)
    if (e?.askedTool === undefined) return undefined
    return { kind: QUESTION_TOOLS.has(e.askedTool) ? 'question' : 'leave', nth: e.askedTool === QUEUED_ASK ? e.queuedNth! : e.prompts }
  }

  /** The TUIs of which one shows a Codex conversation that the TUIs' daemon runs, none while that isn't known (codexServed.ts).
   *  Undefined: no daemon runs it, and its process is its own. */
  servedIn(agentId: string): readonly ServedClient[] | undefined {
    const e = this.entries.get(agentId)
    if (!e || !this.servedBy(e)) return undefined
    if (e.servedClients?.length) return e.servedClients
    return e.outer?.pid === undefined ? [] : [{ pid: e.outer.pid }]
  }

  /** The transcript path the agent's latest hook or the scan gave, as given; none when neither gave one. Its user
   *  settings' home for the page guard (claudeRenderer.ts judges the path). */
  transcriptOf(agentId: string): string | undefined {
    return this.entries.get(agentId)?.transcriptPath
  }

  /** The agent's transcript's last change (wall clock ms), by the same bounded read the turn pass uses (stampBefore,
   *  STAMP_WAIT_MS); none when no hook or scan named a transcript, the read lost or failed, or the path is one it does
   *  not look up. Read only at the Codex plugin's turn check (devices/codexRunning.ts codexTurnAges). */
  async transcriptMtime(agentId: string): Promise<number | null> {
    const path = this.entries.get(agentId)?.transcriptPath
    if (!path) return null
    return (await this.stampBefore(path, this.deps.now() + STAMP_WAIT_MS))?.mtime ?? null
  }

  /** The folder the agent's session started in (Entry.startedIn); none when no event named one. The project settings'
   *  folder for the page guard. */
  startedIn(agentId: string): string | undefined {
    return this.entries.get(agentId)?.startedIn
  }

  /** Whether every pane it has only holds it (Pane.held): the dial's counts tell a voice refused there as held by
   *  design, not failed. False for an agent with no pane, which no pane holds, and for one it does not know. */
  heldOnly(agentId: string): boolean {
    const panes = this.entries.get(agentId)?.panes ?? []
    return panes.length > 0 && panes.every(({ pane }) => pane.held)
  }

  /** What is behind the Other page it is on: a product or how it was started, from its latest hook's hints (otherProduct);
   *  the product its caller's parents name when the hints name none; else whether it has a terminal (learnTerminal). None
   *  while its app is known. Read at each call, as a walk of its parents or its outer place can name its app after the
   *  hook. A Codex its daemon runs has no hints of its own (askServed): with its TUI found but no app for it, or a read of
   *  its TUIs failed, it is unknown. So is an editor's tab until its parents were read, which may name VS Code itself. */
  otherApp(agentId: string): DialOtherApp | undefined {
    const e = this.entries.get(agentId)
    if (e?.agent.app !== UNKNOWN_APP) return undefined
    if (e.served?.is) return e.servedClients?.length || e.servedUnread ? 'unknown' : 'codex_no_client'
    if (e.otherApp !== 'unknown' && e.otherApp !== 'ssh' && e.otherApp !== 'vscode_fork') return e.otherApp
    const product = e.appPid === e.caller ? e.callerOther : undefined
    if (product && product !== 'unknown') return product
    if (e.otherApp === 'vscode_fork' && (e.appWalking || product)) return 'unknown'
    return e.otherApp === 'unknown' && e.terminalPid === e.caller ? e.terminal ?? 'unknown' : e.otherApp
  }

  /** Whether a caller nothing names (otherApp) has a terminal, for the dial's counts: read once a process, in the
   *  background, and only as a count asks where the agent is (placing), once every other lookup landed. Its parents
   *  or the app of one unread, it stays unknown: that may be its app. */
  private learnTerminal(entry: Entry): void {
    const pid = entry.caller
    if (!this.deps.terminal || entry.lookups || pid === undefined || entry.terminalPid === pid || !this.live(entry)
      || (entry.appPid === pid && entry.callerOther === 'unknown') || this.otherApp(entry.agent.id) !== 'unknown' || this.servedBy(entry)) return
    entry.terminalPid = pid
    entry.terminal = undefined
    this.looksUp(entry, this.deps.terminal(pid).then((tty) => {
      if (entry.terminalPid === pid) entry.terminal = tty === undefined ? 'background' : 'terminal_unnamed'
    }, (error) => {
      // Its kind only: never the pid or the session.
      this.deps.log(`[observed] terminal · not read · ${errorKind(error)}`)
    }))
  }

  /** Settles once no lookup of where it runs is left, one that starts as another lands too, the read of its terminal last
   *  (learnTerminal); none when none runs. Never rejects, and has no bound of its own. */
  placing(agentId: string): Promise<void> | undefined {
    const entry = this.entries.get(agentId)
    if (!entry) return undefined
    this.learnTerminal(entry)
    if (!entry.lookups) return undefined
    return (async () => {
      while (entry.lookups) {
        await entry.lookups
        this.learnTerminal(entry)
      }
    })()
  }

  /** [lookup] is one placing waits for, beside those that run. */
  private looksUp(entry: Entry, lookup: Promise<void>): void {
    const landed = lookup.catch((error: unknown) => {
      // Its kind only: a listener's error may quote what it was told.
      this.deps.log(`[observed] place · not landed · ${errorKind(error)}`)
    })
    const running = Promise.all([entry.lookups, landed]).then(() => {
      if (entry.lookups === running) entry.lookups = undefined
    })
    entry.lookups = running
  }

  /** The session each agent a hook told of runs, by the Orca session id its hints named (ORCA_AGENT_SESSION_ID): how
   *  Orca's list of its chats (orcaChatSource.ts) gives a chat the hooked copy's id, so the two are one card. An ended
   *  copy's too: Orca still holds the chat under that session, and its resting row keeps the card's id. An agent in an
   *  Orca terminal may name one as well; Orca lists it as a terminal, which the chat source skips. */
  orcaSessions(): Map<string, { engine: string; sessionId: string }> {
    const sessions = new Map<string, { engine: string; sessionId: string }>()
    for (const { agent, hints } of this.entries.values()) {
      const orcaId = hints.ORCA_AGENT_SESSION_ID
      if (orcaId && agent.sessionId) sessions.set(orcaId, { engine: agent.engine, sessionId: agent.sessionId })
    }
    return sessions
  }

  /**
   * Whether a Muse Code's hook ends here: one of a conversation not listed, or that waits for the look that lists it, which
   * then takes them all in the order they came. Muse runs its hooks without its terminal's variables, a Harness pane's too,
   * so one says nothing of which it is or where: only the scan lists and places a Muse, which tells Harness's own by their
   * terminals, and its hooks move one listed. Looked for at its start, and at a turn's once: Harness's own stays unlisted.
   */
  private museHeard(e: ObservedHookEvent): boolean {
    const id = observedAgentId('muse', e.sessionId)
    // The end says nothing of the process: `/clear` ends one there and the next goes on in it.
    const shown = e.event === 'session-end' || this.deps.museTold?.(e.sessionId, e.callerPid, this.deps.now()) !== false
    const waiting = this.museLooks.get(id)
    if (typeof waiting === 'object') {
      waiting.push(e)
      return true
    }
    const entry = this.bySession('muse', e.sessionId)
    // Taken up again in another process (`muse resume`): where that one runs is the look's to say.
    if (entry && e.callerPid !== entry.pid && (e.event === 'session-start' || !this.deps.alive(entry.pid))) this.remove(entry)
    else if (entry) return false
    if (!shown || (e.event !== 'session-start' && (e.event !== 'turn-start' || waiting === e.callerPid))) return true
    const heard = [e]
    this.museLooks.set(id, heard)
    void this.lookFor(e.sessionId).then(() => {
      const listed = this.bySession('muse', e.sessionId) !== undefined
      this.museLooks.delete(id)
      if (listed) for (const each of heard) this.ingest(each, true)
      else {
        this.museLooks.set(id, e.callerPid)
        if (this.museLooks.size > MAX_MUSE_LOOKS) this.museLooks.delete(this.museLooks.keys().next().value!)
        // Gone from where it was, and found nowhere.
        if (entry) this.emit()
        // Those that came meanwhile may say more than the one looked for.
        for (const each of heard.slice(1)) this.ingest(each)
      }
    }, (error: unknown) => {
      // Its next turn looks again.
      this.museLooks.delete(id)
      // Its kind only: an error can hold a path.
      this.deps.log(`[observed] muse · not looked for · ${errorKind(error)}`)
    })
    return true
  }

  /** Takes the event; for a turn's start of a session it lists, answers what started it. A Muse Code's that waited for its
   *  look is [looked] for. */
  ingest(e: ObservedEvent, looked = false): PromptSource | undefined {
    if (e.event === 'asked') {
      this.asked(e)
      return
    }
    // Once, here: every reader after it, the place and the tap, sees the editor's own hints (eval V11). On every platform:
    // the extension's tab copies the editor's environment, which from another terminal carries that terminal's
    // TERM_PROGRAM and pane ids.
    e = { ...e, hostHints: ownHints(e.hostHints, this.deps.platform) }
    if (e.engine === 'muse' && !looked && this.museHeard(e)) return
    const known = this.bySession(e.engine, e.sessionId)
    // The look alone says which process a Muse Code runs in: on Windows a hook can name one that ends with it.
    if (e.engine === 'muse' && known) e = { ...e, callerPid: known.pid }
    // The end of a session never listed (one of the 50 dropped when full, or ended before the devices started) lists none.
    if (e.event === 'session-end' && !known) return
    // Each hook is a process of its own, and a subagent stopped as its lead exits still sends SubagentStop: one that comes
    // after the lead's SessionEnd is no resume, and the ended session's terminal holds a shell now.
    if ((e.event === 'subagent-start' || e.event === 'subagent-stop') && known?.endAt !== undefined) return
    const now = this.deps.now()
    const entry = this.entry(e.engine, e.sessionId, now, {
      cwd: e.cwd, transcriptPath: e.transcriptPath, pid: e.callerPid,
    })
    if (!entry) return
    const heard = entry.heard++
    const a = entry.agent
    a.lastActivityAt = now
    // A Muse Code whose hook says nothing of where it runs, as Muse gives it none of its terminal's variables, stays where
    // the look placed it; SSH's is for the counts alone. On Windows the hook reads the app from its parents.
    const placed = (e.engine !== 'muse' || Object.keys(e.hostHints).some((hint) => hint !== 'SSH_CONNECTION')) && this.placeByHook(entry, e)
    // No hint names its terminal's maker: one that was not read is asked again here.
    if (e.engine === 'muse' && !placed) this.learnPtyOwner(entry, e.callerPid)
    // Before locate: learnTty returns early for a caller it already read, so nothing places the session again at this
    // hook, and a pane by folder must see the one this hook names.
    if (e.cwd) {
      a.cwd = e.cwd
      entry.startedIn ??= e.cwd
    }
    this.locate(entry)
    if (e.event === 'session-start' || e.event === 'turn-start') {
      // The hook cut it to MAX_TITLE and masks nothing (it ships alone), so a title that long may end in part of a key.
      // One that is all such a part leaves the name to the pane or the folder.
      if (e.title !== undefined) entry.title = maskCut(e.title, { tail: e.title.length >= MAX_TITLE }).text || undefined
      else if (e.engine === 'claude') entry.title = undefined
    }
    a.name = this.nameOf(entry)
    if (e.transcriptPath) entry.transcriptPath = e.transcriptPath
    // Each hook says its own: a resume can run under another account.
    if (e.engine === 'codex') entry.codexHome = e.codexHome
    if (e.event === 'session-end') {
      entry.endAt = now
      entry.turnUnderWay = undefined
      entry.failure = undefined
      // No turn goes on in an ended session: one whose Stop waits out the grace (`claude -p` ends at once), a lead's whose
      // subagents ran, or one cut short, at its prompt too, is over, told as nothing. One left waiting would read working
      // once the interrupt reached its transcript (checkWorking).
      if (entry.agent.state === 'working' || entry.agent.state === 'needs-you') this.setState(entry, 'idle', now)
      this.dropStop(entry)
      this.clearAsked(entry)
      this.clarifyTurns.over(a.id)
      entry.codexAsks = undefined
      this.emit()
      return
    }
    // A session that comes back after its end (a resume) is a live one again.
    entry.endAt = undefined
    // And it runs in the process that took it up: an app that restarts brings its sessions back in new processes, and
    // the old one's pid would have the next tick remove them (Orca quit and relaunched, its agents dropped off the dial
    // until the next 30 s scan, dial eval O12, 2026-11-23). A new process says so by its session-start, or is the one
    // left once the old one is gone. Another hook may come from a process passing by: a late one of the process it
    // left, or on Windows the PowerShell or cmd a failed climb names, which exits with its hook (hook/notify.mjs
    // hookCallerPid); moved there, a live session would go at the next tick. That tick notes the new generation.
    if (e.callerPid !== entry.pid && (e.event === 'session-start' || !this.deps.alive(entry.pid))) {
      entry.pid = e.callerPid
      a.callerPid = e.callerPid
      entry.generation = undefined
      // The place the old one ran in is not this one's: read again with its generation.
      entry.place = undefined
    }
    this.keepPlace(entry)
    // A Muse Code's hook without hints says nothing of a multiplexer either: one in a pane keeps the tab that shows it.
    if (!placed && !(e.engine === 'muse' && (a.nest || entry.outer || entry.scanNested || entry.paired))) this.learnTty(entry, e.callerPid)
    let source: PromptSource | undefined
    switch (e.event) {
      case 'session-start':
        this.clarifyTurns.over(a.id)
        entry.begun = ++this.begins
        entry.startSeq = entry.begun
        // Where cursor-agent's idle is read until a turn starts (idleKnown); a turn already under way stays busy by its
        // state.
        entry.startedAtPrompt = true
        // A start must not undo a state a faster event already set.
        break
      case 'turn-start':
        entry.begun = ++this.begins
        entry.startedAtPrompt = undefined
        entry.turnUnderWay = true
        entry.failure = undefined
        this.dropStop(entry)
        this.setState(entry, 'working', now)
        a.unseenDone = false
        // The last turn's answer is not this one's: cleared, the same answer at this turn's end is a change the dial hears.
        a.lastAnswer = undefined
        entry.subagents.prompt()
        this.clarifyTurns.over(a.id)
        source = this.promptSource(entry, e, now, heard)
        if (source !== 'relayed') this.wordsStarted(a.id)
        break
      case 'needs-input':
        // In every state: the hook hears a prompt only (hook/notify.mjs, never the idle notice), and one can open in any.
        // An agent the open scan found reads idle until its next hook though its turn may run, the quota's resume asks
        // after its turn stopped, and a turn another Stop hook keeps going asks after its Stop.
        this.dropStop(entry)
        this.setState(entry, 'needs-you', now)
        break
      case 'turn-error':
        // Claude Code sends it in a Stop's place, which nothing reports: one after Clarify's Stop is of what came since.
        this.clarifyTurns.wentOn(a.id)
        this.clarifyTurns.reported(a.id)
        entry.turnUnderWay = undefined
        this.dropStop(entry)
        this.setState(entry, 'error', now)
        break
      case 'turn-aborted':
        // Codex's Interrupt: the person stopped the turn, and nothing is told as done, as a Claude turn stopped with Esc.
        entry.turnUnderWay = undefined
        this.dropStop(entry)
        this.setState(entry, 'idle', now)
        a.unseenDone = false
        break
      case 'turn-stop':
        // Codex runs no Stop for a turn that fails, and its rollout already ended this one as error (checkOnce): one for it
        // is no second end, to be told done.
        if (entry.failure !== undefined) break
        // Its end heard, though the Stop may yet be held (its grace, its report, a yes) or a lead's subagents run.
        entry.turnUnderWay = undefined
        entry.sentStop = true
        entry.movedAt = now
        this.clarifyTurns.stopped(a.id)
        if (e.running) entry.subagents.list(e.running, e.firedAt)
        this.stopHeard(entry, now)
        break
      case 'subagent-start':
        // One that starts after a stop says the turn goes on (finish).
        this.clarifyTurns.wentOn(a.id)
        // Fixed words: never the session.
        if (!entry.subagents.start(e.subagentId, e.firedAt)) this.deps.log(`[observed] subagent not counted · ${SUBAGENTS_MAX} running`)
        break
      case 'subagent-stop':
        entry.subagents.stop(e.subagentId, e.firedAt)
        break
    }
    this.emit()
    return source
  }

  /**
   * The plugin's Stop hook reported a stop of this session (Part 5, devices.ts `nudge`); `goesOn` when the devices said
   * yes, so the engine goes on with the turn. False, and nothing changed, for no listed live Claude Code or Codex session;
   * false too for a yes that holds nothing: the turn's end was told, or the lead's subagents run.
   *
   * Every report marks the session, and a marked session's turn-stop waits for its report (stopHeard): the engine runs
   * Harness's native hook and the plugin's side by side, so their requests race, and on Windows the plugin's PowerShell
   * hook takes seconds, past the grace (decision 18). A no releases the stop no sooner than the grace's end, which still
   * guards the transcript's lag behind the Stop. A session's first stop cannot wait, as nothing says yet that its hook
   * reports: it rests on the grace. Both holds keep heldStop set, since checkWorking and every turn event already read a
   * held stop as the turn going on.
   */
  stopReported(agentId: string, goesOn: boolean): boolean {
    const entry = this.entries.get(agentId)
    if (!entry || !this.live(entry) || (entry.agent.engine !== 'claude' && entry.agent.engine !== 'codex')) return false
    const look = entry.secondLook
    const now = this.deps.now()
    if (goesOn) {
      // Its stop is blocked, and its turn goes on.
      entry.heard++
      this.clarifyTurns.over(agentId)
      // A no is nothing heard of it: it may come late, of a stop before Clarify's words went.
    } else this.clarifyTurns.reported(agentId)
    look.reported = true
    // A stop in its grace or waiting for its report.
    const held = entry.heldStop !== undefined && !look.continuing
    if (goesOn) {
      // A second yes moves neither the hold's start nor its last activity.
      if (look.continuing) return true
      if (!held && (entry.agent.state !== 'working' || entry.subagents.size)) return false
      this.dropStop(entry)
      this.holdOn(entry, { phase: held ? 'heard' : 'awaited', since: now, lastActive: now, counts: true })
      return true
    }
    if (look.stopWait) {
      const left = look.stopWait.at + ANSWER_GRACE_MS - now
      this.dropStop(entry)
      if (left > 0) this.holdStop(entry, left, () => { this.finish(entry) })
      else this.finish(entry)
    } else if (!held && !entry.subagents.size) look.earlyReport = now
    return true
  }

  /**
   * A notice of this agent rang (Part 5's counts): the engine whose yes holds its turn, the first time only, else null.
   * The mark lives on the hold, so a ring counts only in the continuation the yes started, and goes when that ends (its
   * next stop, the hold's expiry, a turn event, the entry's removal).
   */
  rangInHold(agentId: string): 'claude' | 'codex' | null {
    const entry = this.entries.get(agentId)
    const hold = entry?.secondLook.continuing
    if (!entry || !hold?.counts) return null
    hold.counts = false
    // Only a Claude Code or Codex session is held (stopReported).
    return entry.agent.engine as 'claude' | 'codex'
  }

  /** Its turn-stop: told done once the grace passed with no word of the turn going on, and a marked session's once its
   *  report came too (stopReported). */
  private stopHeard(entry: Entry, now: number): void {
    const look = entry.secondLook
    // The stop a yes came before: the hold waited for it, and goes on.
    if (look.continuing?.phase === 'awaited') {
      look.continuing.phase = 'heard'
      return
    }
    // A no that came before this stop is its report. A hold `heard` ends here: this is the continuation's own stop.
    const early = look.earlyReport
    this.dropStop(entry)
    // A lead whose subagents run has not finished, though they stop within the grace: its wrap-up after the last one
    // is still to come, and its own Stop ends the turn, as a pane's does (engines/kit/stopHook.ts).
    if (entry.subagents.size) return
    if (look.reported && (early === undefined || now - early >= REPORT_WAIT_MS)) {
      look.stopWait = { at: now }
      this.holdStop(entry, REPORT_WAIT_MS, () => { this.reportMissed(entry) })
    } else this.holdStop(entry, ANSWER_GRACE_MS, () => { if (entry.agent.engine === 'muse') void this.finishMuse(entry); else this.finish(entry) })
  }

  /** A Muse Code's held Stop: it came with the answer, and the turn goes on while Muse checks that its task is finished
   *  ("Double checking"), with no hook at its end. Its log says that end, read each second of the check. */
  private async finishMuse(entry: Entry): Promise<void> {
    const held = entry.heldStop
    const over = await this.deps.museOver?.(entry.agent.sessionId!).catch(() => true) ?? true
    // A turn event or a removal ended the hold meanwhile.
    if (entry.heldStop !== held) return
    if (over) this.finish(entry)
    else this.holdStop(entry, MUSE_CHECK_MS, () => { void this.finishMuse(entry) })
  }

  /** No report came: the plugin was turned off or its hook timed out, so the session's stops wait no longer. */
  private reportMissed(entry: Entry): void {
    entry.secondLook.reported = undefined
    // Fixed words: never the session.
    this.deps.log('[observed] stop report missed')
    this.finish(entry)
  }

  /**
   * Holds the turn a yes keeps going (decision 12) until its next stop, or until it was quiet for CONTINUE_QUIET_MS, at
   * most CONTINUE_MAX_MS from the yes. Its activity is its hooks and its transcript growing: outside a pane Harness hears
   * no tool events, and the transcript grows with every step of a continuation (Part 5's spike saw it quiet 2 s at most).
   * The cap tells the turn's end even when the transcript keeps growing and no stop comes.
   */
  private holdOn(entry: Entry, hold: Continuing): void {
    entry.secondLook.continuing = hold
    const due = Math.min(hold.lastActive + CONTINUE_QUIET_MS, hold.since + CONTINUE_MAX_MS)
    this.holdStop(entry, due - this.deps.now(), () => { void this.holdDue(entry, hold) })
  }

  /** The hold's timer: held again when the turn showed activity since, else over, and the blocked stop told done. */
  private async holdDue(entry: Entry, hold: Continuing): Promise<void> {
    const cap = hold.since + CONTINUE_MAX_MS
    if (this.deps.now() < cap) {
      // heldStop stays set while the stamp is read, so checkWorking and the turn events still see the turn held.
      const stamp = entry.transcriptPath ? await this.stampBefore(entry.transcriptPath, cap) : null
      // A stop, a turn event or a removal ended it meanwhile.
      if (entry.secondLook.continuing !== hold) return
      hold.lastActive = Math.max(hold.lastActive, entry.agent.lastActivityAt, stamp?.mtime ?? 0)
      if (this.deps.now() - hold.lastActive < CONTINUE_QUIET_MS) {
        this.holdOn(entry, hold)
        return
      }
    }
    // No stop ended it: the continuation went quiet or reached the cap with no Stop of its own, or the stop the yes came
    // before never came. Fixed words: never the session.
    const why = hold.phase === 'awaited' ? 'unheard' : this.deps.now() < cap ? 'quiet' : 'cap'
    this.deps.log(`[observed] held stop · ${why}`)
    if (hold.phase === 'heard') {
      this.finish(entry)
      return
    }
    // The stop it waited for never came: nothing to tell, and the turn is its hooks' and checkWorking's again.
    entry.heldStop = undefined
    entry.secondLook.continuing = undefined
  }

  /** A transcript's stamp, or none once `by` passed first: a stat can hang on a stalled network share, and a hold ends
   *  by its cap and a turn pass goes on whatever the read does. On Windows a path that is neither on a drive nor on a
   *  share has none, and is not looked up: a hook can name any path. */
  private stampBefore(path: string, by: number): Promise<{ mtime: number } | null> {
    const shape = windowsShape(path, this.deps.platform)
    if (shape && shape !== 'share') return Promise.resolve(null)
    let read = this.stamping.get(path)
    if (!read) {
      read = this.deps.fileStamp(path).finally(() => { this.stamping.delete(path) })
      this.stamping.set(path, read)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    return Promise.race([
      read,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), by - this.deps.now())
        timer.unref()
      }),
    ]).finally(() => { clearTimeout(timer) })
  }

  private holdStop(entry: Entry, ms: number, then: () => void): void {
    entry.heldStop = setTimeout(then, ms)
    entry.heldStop.unref()
  }

  /** Its turn ended at its held Stop: the grace passed with no word of the turn going on (stopHeard), a no released it
   *  (stopReported), no report came (reportMissed), or the turn a yes kept going went quiet or reached its cap after that
   *  Stop (holdDue). Done, unless its subagents still run. */
  private finish(entry: Entry): void {
    entry.heldStop = undefined
    entry.secondLook.stopWait = undefined
    entry.secondLook.continuing = undefined
    if (entry.subagents.size) return
    this.setState(entry, 'done', this.deps.now())
    entry.agent.unseenDone = true
    this.emit()
    void this.readAnswer(entry)
  }

  /** Its turn goes on, or is over without a Finished: the Stop it held is not told, and a report that came before its
   *  Stop goes with it. The session stays marked. */
  private dropStop(entry: Entry): void {
    clearTimeout(entry.heldStop)
    entry.heldStop = undefined
    const look = entry.secondLook
    look.stopWait = undefined
    look.earlyReport = undefined
    look.continuing = undefined
  }

  /** No longer listed: a Stop it held is told of nothing. */
  /** The row of [engine]'s [sessionId]: its own, or the one of its process that it joined. */
  private bySession(engine: string, sessionId: string): Entry | undefined {
    const id = observedAgentId(engine, sessionId)
    return this.entries.get(id) ?? this.entries.get(this.joined.get(id) ?? '')
  }

  private remove(entry: Entry): void {
    for (const [from, to] of this.joined) if (to === entry.agent.id) this.joined.delete(from)
    this.dropStop(entry)
    this.dropRested(entry.agent.id)
    this.clarifyTurns.over(entry.agent.id)
    this.entries.delete(entry.agent.id)
  }

  /** What that start is, and Clarify's turn begins where it is surely its own. [heard] is how much was heard of it ahead of this
   *  start. */
  private promptSource(entry: Entry, e: ObservedHookEvent, now: number, heard: number): PromptSource | undefined {
    // Their turn starts on a model call or a tool call (hook/notify.mjs, observedEvent): no prompt at all.
    if (e.engine === 'agy' || e.engine === 'commandcode') return undefined
    // Another session's message is not the dial's words: their turn is still to come.
    if (e.relayed === true) return 'relayed'
    entry.dialPrompts = entry.dialPrompts.filter((p) => now - p.at < DIAL_PROMPT_TTL_MS)
    const next = entry.dialPrompts.shift()
    if (!next) return 'person'
    if (next.what !== 'clarify') return 'dial'
    // Not surely its own, it is no prompt of the person's either: they would be taken to be there, and its ring kept quiet.
    if (next.clarify && !this.otherWords(entry) && isClarifyStart(next.clarify, { heard, now })) this.clarifyTurns.begin(entry.agent.id)
    return 'clarify'
  }

  /**
   * A permission prompt the session waits on: the agent waits, and the dial's line says for what. Only on an agent the
   * session's own hooks listed: the plugin's hook runs in a Harness pane too, whose agent is Harness's, and says nothing
   * of where a session runs.
   */
  private asked(e: ObservedAsked): void {
    const entry = this.bySession(e.engine, e.sessionId)
    if (!entry || !this.live(entry)) return
    if (this.codexAskedBefore(entry, e)) return
    // The first question queued keeps its place, as in a pane (#5583): one queued after it in the turn changes nothing,
    // while an ask over the first holds the row too.
    if (e.tool === QUEUED_ASK && entry.queued !== undefined) return
    const now = this.deps.now()
    entry.heard++
    entry.prompts++
    // It waited on another, which may be answered (its Notification alone is another's: Claude Code says it 6 s after its
    // prompt opened, the plugin's hook of that one over), or its turn goes on past its stop: what came between is work.
    const quiet = this.clarifyTurn(entry.agent.id)
    this.dropStop(entry)
    this.setState(entry, 'needs-you', now)
    entry.askedQuiet = quiet || undefined
    // A new prompt, though the agent may still read needs-you for the last one: what was written before is not its answer.
    entry.since = now
    entry.agent.lastActivityAt = now
    // Only the newer prompt is kept: an earlier one still waiting may be the one the person answers. Not a question Codex
    // queued, which it works on past: the newer one is what it waits on (#5621).
    entry.askedOverOpen = (entry.asked !== undefined && entry.askedTool !== QUEUED_ASK) || undefined
    entry.asked = e.summary || e.tool || ''
    entry.askedTool = e.tool
    if (e.tool === QUEUED_ASK) {
      entry.queued = entry.asked
      entry.queuedNth = entry.prompts
    }
    // A new wait: how an earlier one ended is not this one's.
    entry.cleared = undefined
    // Counts only: never the prompt, the tool or the session.
    this.deps.log('[observed] waiting prompt · shown')
    this.emit()
  }

  /** Whether Codex hooked this permission ask in the session before; kept for the next time if not. A question form is
   *  asked anew each time, as no answer stops Codex asking it, and so is a queued question, whose row its turn holds. */
  private codexAskedBefore(entry: Entry, e: ObservedAsked): boolean {
    if (e.engine !== 'codex' || e.tool === 'request_user_input' || e.tool === QUEUED_ASK) return false
    const ask = `${e.tool ?? ''}\n${e.summary ?? ''}`
    entry.codexAsks ??= new Set()
    if (entry.codexAsks.has(ask)) return true
    entry.codexAsks.add(ask)
    if (entry.codexAsks.size > CODEX_ASKS_KEPT) entry.codexAsks.delete(entry.codexAsks.values().next().value!)
    return false
  }

  /** An ask over a queued question was answered, by its transcript or its approved command's process, and Codex holds that
   *  question until its turn ends: it is the row again, as a pane's queued row comes back once the dialog over it closes
   *  (#5583). The wait goes on: no clear. */
  private queuedAgain(e: Entry): void {
    e.asked = e.queued
    e.askedTool = QUEUED_ASK
    e.askedOverOpen = undefined
  }

  /** The prompt it waited on is over; [byProcess] when its approved command's process said so (clearByProcess). */
  private clearAsked(entry: Entry, byProcess = false): void {
    if (entry.asked === undefined) return
    entry.asked = undefined
    entry.askedTool = undefined
    entry.askedOverOpen = undefined
    entry.askedQuiet = undefined
    entry.queued = undefined
    // Fixed words: never the prompt, its command or its process.
    this.deps.log(byProcess ? '[observed] waiting prompt · cleared · by process' : '[observed] waiting prompt · cleared')
  }

  private setState(entry: Entry, state: HostAgentState, now: number): void {
    this.dropRested(entry.agent.id)
    this.clarifyMoves(entry, state)
    entry.movedAt = now
    if (entry.agent.state !== state || state === 'working') entry.since = now
    entry.agent.state = state
    if (state !== 'needs-you') this.clearAsked(entry)
  }

  /** Clarify's turn as its agent's state moves: its end is told of a turn alone, done or failed. Esc, whatever comes of an agent
   *  that waits on a prompt, which may be over, and of one in no turn (no start of that was heard) end it untold. */
  private clarifyMoves({ agent: { id, state: from } }: Entry, to: HostAgentState): void {
    if (from === 'working' && (to === 'done' || to === 'error')) this.clarifyTurns.ended(id)
    else if (from !== 'working' || to === 'idle') this.clarifyTurns.over(id)
  }

  /** The existing entry, or a new one if there is room. */
  private entry(
    engine: string, sessionId: string, now: number,
    init: { cwd?: string; transcriptPath?: string | null; pid: number },
  ): Entry | undefined {
    const id = observedAgentId(engine, sessionId)
    // Harness's own session (the voice router's Claude Code runs in the data folder, outside a pane) is never an agent
    // outside it: one first heard of without its folder (a hook cut to its bound) goes once the folder is known.
    const have = this.bySession(engine, sessionId)
    if (init.cwd && this.deps.excluded.some((dir) => within(dir, init.cwd!))) {
      if (have) {
        this.remove(have)
        this.emit()
      }
      return undefined
    }
    if (have) return have
    if (this.entries.size >= MAX_SESSIONS && !this.evict()) {
      this.deps.log(`[observed] full; dropped ${engine} session`)
      return undefined
    }
    const entry: Entry = {
      agent: {
        id, engine, sessionId, cwd: init.cwd,
        name: folderName(init.cwd, engine),
        host: 'terminal',
        app: UNKNOWN_APP,
        appPending: true,
        state: 'idle', lastActivityAt: now, unseenDone: false, callerPid: init.pid,
      },
      since: now,
      pid: init.pid,
      hints: {},
      panes: [],
      begun: 0,
      heard: 0,
      prompts: 0,
      movedAt: 0,
      dialPrompts: [],
      subagents: new RunningSubagents(this.deps.now),
      secondLook: {},
      ...(init.transcriptPath ? { transcriptPath: init.transcriptPath } : {}),
      ...(init.cwd ? { startedIn: init.cwd } : {}),
    }
    this.entries.set(id, entry)
    return entry
  }

  /** Drops the oldest idle session; failing that the oldest finished one. False when every session is busy. */
  private evict(): boolean {
    const oldest = (states: HostAgentState[]): Entry | undefined =>
      [...this.entries.values()]
        .filter((e) => states.includes(e.agent.state))
        .sort((x, y) => x.agent.lastActivityAt - y.agent.lastActivityAt)[0]
    const victim = oldest(['idle']) ?? oldest(['done', 'error'])
    if (!victim) return false
    this.remove(victim)
    return true
  }

  private async readAnswer(entry: Entry): Promise<void> {
    const { engine } = entry.agent
    if (!answerEngine(engine)) return
    if (engine === 'muse') entry.transcriptPath ??= await this.deps.museLog?.(entry.agent.sessionId!).catch(() => null) ?? undefined
    if (!entry.transcriptPath) return
    let text: string | undefined
    try {
      text = await this.deps.lastAnswer(engine, entry.transcriptPath)
    } catch (error) {
      // Its kind only, never its text: that can hold the transcript's path, and so the account's name.
      this.deps.log(`[observed] last answer · not read · ${errorKind(error)}`)
      return
    }
    if (!text || this.entries.get(entry.agent.id) !== entry) return
    // A newer turn began while the file was read; its answer is not this one's.
    if (entry.agent.state !== 'done') return
    entry.agent.lastAnswer = cutAnswer(text)
    this.emit()
  }

  /** Lists [sessionId], which its engine just said is open: looked for now, never in a look's answer from before it. */
  async lookFor(sessionId: string): Promise<void> {
    const { openSessions } = this.deps
    // The first may join a look that began before it opened.
    const owner = await openSessions.owner(sessionId) ?? await openSessions.owner(sessionId)
    if (!owner || owner.harness) return
    await this.scanning
    await this.scanOpen()
  }

  /** A scan of its own for a process that just started, which one under way, or its answer, may be from before. The starts
   *  told until it begins share it. */
  scanAfter(): Promise<void> {
    this.next ??= (async () => {
      do {
        await this.scanning?.catch(() => {})
      } while (this.scanning)
      this.next = null
      this.scanning = this.scanOnce(true).finally(() => { this.scanning = null })
      await this.scanning
    })()
    return this.next
  }

  /** Adds the sessions found open in a terminal or app, idle or in a turn, until their next hook event. One look at a time. */
  scanOpen(): Promise<void> {
    this.scanning ??= this.scanOnce().finally(() => { this.scanning = null })
    return this.scanning
  }

  private async scanOnce(anew = false): Promise<void> {
    // One fresh look at the machine's processes for every session, each of its reads under a timeout
    // (externals/support.ts): the cached answer is empty before the first look, so the scan a dial's attach runs would
    // find nothing until the next one, 60 s later. Then the rows of only the sessions it found, from their own stores.
    const { openSessions } = this.deps
    const owners = await (anew ? openSessions.ownersNow() : openSessions.owners())
    // Before any filter: an owner with no row, or Harness's own, still holds its session.
    this.deps.scanned?.(owners)
    const open = new Map<string, ExternalEngine>()
    for (const [sessionId, owner] of owners) {
      if (!owner.harness && !this.bySession(owner.engine, sessionId)) open.set(sessionId, owner.engine)
    }
    if (!open.size) return
    const rows = await this.deps.sessionRows.find(open)
    // The sessions this look lists, each read once as it is first listed: a listed session is never looked at again, and
    // its next hook is the next word on where it runs and what it is called. No row, no folder to tell Harness's own from a
    // person's (the voice router's transcript is a program's, in the data folder) or to name it by.
    const listing = [...open].filter(([sessionId, engine]) => rows.has(sessionId) && !this.bySession(engine, sessionId))
      .slice(0, MAX_SESSIONS)
    // Every read of the look runs before any session of it is listed, and nothing is awaited from the first entry to the
    // emit: the dial reads list() every second and its restore marks an agent restored before reading its recap, so a
    // session listed before its answer was read would never be restored. The loop's own check then sees a session a hook
    // told of during the reads, which keeps what it said.
    const learning = this.deps.now()
    const pids = listing.map(([sessionId]) => owners.get(sessionId)!.pid)
    const table = await this.tableOf(pids)
    const apps = table === null ? new Map<number, string>() : await this.appsOf(pids, table)
    const nests = table ? await this.nestsOf(pids, table) : new Map<number, Nested>()
    const served = await this.servedOf(listing, owners, rows)
    const records = await this.recordsOf(listing, owners)
    const busy = await this.busyOf(listing, owners)
    const answers = await this.answersOf(listing, rows, busy, owners)
    const starts = await this.startsOf(pids)
    let listed = 0
    let known = 0
    let named = 0
    let answered = 0
    let paired = 0
    // The sessions on a terminal a multiplexer made, asked where the person sees them once every session is listed.
    const asks: [Entry, Nested][] = []
    // The look's table by pid, built at its first nested session.
    let byPid: ReadonlyMap<number, ProcessName> | undefined
    const now = this.deps.now()
    for (const [sessionId, engine] of listing) {
      // A hook may have told of it while the reads ran: it said more.
      if (this.bySession(engine, sessionId)) continue
      const row = rows.get(sessionId)!
      const owner = owners.get(sessionId)!
      // The first conversation of a Muse listed by its process before any prompt: that row, under its id.
      const unprompted = engine === 'muse'
        ? [...this.entries.values()].find((old) => old.agent.engine === 'muse' && old.pid === owner.pid && old.agent.sessionId?.startsWith('process:'))
        : undefined
      if (unprompted) {
        this.joined.set(observedAgentId(engine, sessionId), unprompted.agent.id)
        unprompted.agent.sessionId = sessionId
        unprompted.transcriptPath = row.transcriptPath ?? undefined
        if (busy.has(sessionId)) this.setState(unprompted, 'working', now)
        listed++
        continue
      }
      const entry = this.entry(engine, sessionId, now, { cwd: row.cwd, transcriptPath: row.transcriptPath, pid: owner.pid })
      if (!entry) continue
      listed++
      // A Muse has one conversation at a time: this one replaced the one before in its process (`/clear`, `/resume`).
      if (engine === 'muse') {
        for (const old of this.entries.values()) if (old !== entry && old.agent.engine === 'muse' && old.pid === owner.pid) this.remove(old)
      }
      const record = records.get(sessionId)
      if (record?.name) {
        entry.title = record.name
        named++
      }
      // The app alone: its host and what a tap opens stay unknown until its first hook. A Codex daemon's session is at its
      // client's, never where the daemon's parents are (askServed), and one that may be the daemon's, its lookup unread,
      // at none.
      const serving = served?.get(sessionId)
      const unread = served === null && engine === 'codex' && owner.tty === null
      const app = serving ? serving.client?.app : unread ? undefined : apps.get(owner.pid)
      if (app) {
        entry.agent.app = app
        delete entry.agent.appPending
        known++
      }
      // The Claude app's id of it: with its app, it places it until its first hook (claudeApp.ts).
      if (record?.hostSession) entry.hostSession = record.hostSession
      if (this.pair(entry)) paired++
      // What the lookup told, or a holder on a terminal, which the daemon never is, is kept for the first hook from that
      // holder: one no daemon holds is placed by its hints at once, never off its page while it is asked again, as a
      // prompt's follow reads its app as the hook lands (devices.ts followPrompt).
      if (engine === 'codex' && this.deps.served && !unread) entry.served = { pid: owner.pid, is: serving !== undefined }
      const nest = nests.get(owner.pid)
      // No hook of a Muse Code's says where it runs.
      if (engine === 'muse') this.learnPtyOwner(entry, owner.pid)
      if (serving) {
        this.placeServed(entry, serving)
      // Its tty is the multiplexer pane's pty, which on macOS has a tab's form: never read, as askOuter never reads a
      // nested caller's. Paired, it is in an hc terminal, whose pane is its own.
      } else if (nest && !entry.paired) {
        // The maker's read confirmed its own terminal is that multiplexer's pane: on its page from here, whatever the
        // lookup answers, as its first hook's lookup would put it (Diego, 2026-11-23), and kept there by a nested first
        // hook from this process while that hook's own lookup runs (askOuter). Zellij keeps its app's.
        if (nest.host === 'tmux' || nest.host === 'herdr') {
          entry.agent.nest = nest.host
          entry.agent.host = nest.host
          entry.scanPlaced = true
        }
        byPid ??= new Map(nest.rows.map((p) => [p.pid, p]))
        const parents = parentChain(owner.pid, byPid).slice(1).map(({ pid }) => pid)
        const server = parents.indexOf(nest.maker)
        entry.nestParents = server < 0 ? parents : parents.slice(0, server)
        this.locate(entry)
        asks.push([entry, nest])
      } else {
        this.learnTty(entry, owner.pid)
        // One that may be a Codex server's is at its client's, wherever its process started.
        if (!unread) entry.kept = this.keptPanes(entry, starts)
      }
      // Once its panes are known.
      entry.agent.name = this.nameOf(entry)
      // A turn it is in when found reads working, as checkWorking reads it, which ends it once its owner reads idle: listed
      // idle, its compaction's SessionStart (which moves no state) would give a running turn a handle to type into.
      if (busy.has(sessionId)) this.setState(entry, 'working', now)
      // Its last turn's answer, from before the dial: history, not news, so it stays idle with nothing unseen, and the
      // dial's restore shows it.
      const answer = answers.get(sessionId)
      if (answer) {
        entry.agent.lastAnswer = cutAnswer(answer)
        answered++
      }
    }
    if (!listed) return
    // Listed before any lookup is asked: each may take its own timeout, and the dial's restore reads list().
    this.emit()
    // One at a time: a busy machine is not handed fifty lookups at once.
    let placed = 0
    const nested = (async () => { for (const [entry, nest] of asks) if (await this.placeNested(entry, nest)) placed++ })()
    for (const [entry] of asks) this.looksUp(entry, nested)
    await nested
    // Every read of the look and every nested lookup, so a slow one shows in the line, in its one count: the line's
    // readers match its form.
    const ms = this.deps.now() - learning
    // Counts only: an app, a pid or a path would say whose session runs where, and a name or an answer is the person's own.
    this.deps.log(`[observed] scan · ${listed} found · ${known} app known · ${named} named · ${answered} answered · ${ms} ms`
      + ` · ${placed} nested placed`)
    this.logPaired(paired)
  }

  /**
   * Where the person sees a session the scan found on a terminal a multiplexer made, before its first hook
   * (ObservedDeps.nested): Diego's idle nested agents in iTerm2 sat on Other's page after the devices started again,
   * each until it was next hooked (2026-11-22). Asked, and its answer landing, only while it lives, no hook told of it
   * and no hc terminal holds it: a hook's word is newer. An answer that names an app places it there, known, with its
   * client's tab and process (landNested); one that names none, or fails, leaves what the walk gave it: a failed one
   * must not stop the look's next. Whether it was placed.
   */
  private async placeNested(entry: Entry, nest: Nested): Promise<boolean> {
    if (!this.unhooked(entry)) return false
    let place: NestedPlace | undefined
    try {
      const asked = this.deps.nested?.(nest)
      // Placed or not, a tap or a rest asks it again (askAfresh, eval I13). A lookup with no answer for it here (a tty out
      // of its platform's form) has none then either, as it is asked the same facts: no table is read for it at a tap.
      if (asked) entry.scanNested = { host: nest.host, pid: nest.pid, tty: nest.tty, maker: nest.maker }
      place = await asked
    } catch (error) {
      // Its kind, no error text: a path in it holds the account's name.
      this.deps.log(`[observed] scan · lookup not read · ${errorKind(error)}`)
      return false
    }
    return place !== undefined && this.landNested(entry, place)
  }

  /** A nested lookup's answer for a session the scan found (placeNested, readAfresh), landed while it lives, no hook told
   *  of it and no hc terminal holds it: one that names an app places it there, known, with its client's tab and process,
   *  as a hook's outer answer does, and at the multiplexer's pane it names, for a rest and a tap alone (Entry.placed).
   *  Whether it was placed. */
  private landNested(entry: Entry, place: NestedPlace): boolean {
    if (!place.app || !this.unhooked(entry)) return false
    entry.outer = { app: place.app, tty: place.tty, pid: place.pid }
    entry.scanPlaced = true
    entry.placed = place.pane
    entry.tty = place.tty
    entry.ttyStart = undefined
    entry.agent.app = place.app
    delete entry.agent.appPending
    entry.bundle = APP_BUNDLES[place.app]
    this.locate(entry)
    this.emit()
    return true
  }

  /** It lives, and neither a hook nor an hc terminal has said where it runs: the scan's word is the newest. */
  private unhooked(entry: Entry): boolean {
    return this.live(entry) && entry.caller === undefined && !entry.paired
  }

  /** Each session the scan found that no hook has told of yet, placed again in the hc terminal it runs in: Herdr's list
   *  can come after the scan, and a terminal's foreground moves. Called on each change of the hc source. */
  placeHerdr(): void {
    let changed = false
    let paired = 0
    for (const e of this.entries.values()) {
      if (!this.pair(e)) continue
      changed = true
      // Paired anew or moved; one taken back is not counted.
      if (e.paired) paired++
    }
    this.logPaired(paired)
    if (changed) this.emit()
  }

  /**
   * Places a session the scan found, which no hook has told of, in the hc terminal whose foreground is its process. hc's
   * own foreground pid, equal to the pid the scan lists it by and named by one terminal only, is a certain place (the
   * addendum of docs/plans/2026-11-17-dial-recap-after-restart-design.md, decision 5, and the PM's decision of
   * 2026-11-17), so it is placed as a hook from that terminal would place it: its pane, words and tap follow Herdr's own
   * rules. It writes no hook state: a hook's hints and caller are what later code and the next hook read, and the next
   * hook wins. A pairing that no longer holds gives back what the scan gave it. Whether anything changed.
   */
  private pair(entry: Entry): boolean {
    if (!this.deps.herdrTerminal || entry.caller !== undefined) return false
    const address = this.deps.herdrTerminal(entry.pid)
    if (address === entry.paired?.address) return false
    const a = entry.agent
    if (address !== undefined) {
      // A move keeps what the scan gave it, not the Herdr it was placed in.
      const { app, appPending, nest } = entry.paired ?? a
      entry.paired = { address, app, ...(appPending ? { appPending } : {}), ...(nest ? { nest } : {}) }
      a.host = 'herdr'
      a.app = 'herdr'
      delete a.appPending
      // On Herdr's page alone: a multiplexer would add its own page (pagesOf).
      delete a.nest
      entry.bundle = APP_BUNDLES.herdr
    } else {
      const { app, appPending, nest } = entry.paired!
      a.host = nest ?? 'terminal'
      a.app = app
      if (appPending) a.appPending = appPending
      if (nest) a.nest = nest
      entry.bundle = undefined
      entry.paired = undefined
    }
    this.locate(entry)
    return true
  }

  /** A count only: a pid or a terminal's address would say whose session runs where. */
  private logPaired(paired: number): void {
    if (paired) this.deps.log(`[observed] herdr · ${paired} paired`)
  }

  /** The Claude Code, Codex and Muse Code sessions in a turn, by session id, read one at a time. One that cannot say counts as busy,
   *  as OpenSessions.busy counts an engine whose store cannot say. */
  private async busyOf(
    listing: readonly [string, ExternalEngine][], owners: ReadonlyMap<string, SessionOwner>,
  ): Promise<ReadonlySet<string>> {
    const busy = new Set<string>()
    for (const [sessionId, engine] of listing) {
      if (engine !== 'claude' && engine !== 'codex' && engine !== 'muse') continue
      if (await this.deps.openSessions.busy(owners.get(sessionId)!).catch(() => true)) busy.add(sessionId)
    }
    return busy
  }

  /** The last answer of each idle Claude Code, Codex, Cursor or Muse Code session, by session id, with the Stop hook's reader, one at
   *  a time. Harness's own session is not read: it is never listed. A read that fails gives none and logs nothing: its
   *  error can hold a path. */
  private async answersOf(
    listing: readonly [string, ExternalEngine][],
    rows: ReadonlyMap<string, { cwd?: string; transcriptPath?: string | null }>,
    busy: ReadonlySet<string>,
    owners: ReadonlyMap<string, SessionOwner>,
  ): Promise<ReadonlyMap<string, string>> {
    const answers = new Map<string, string>()
    for (const [sessionId, engine] of listing) {
      const { cwd, transcriptPath } = rows.get(sessionId)!
      if (!answerEngine(engine) || busy.has(sessionId) || !transcriptPath) continue
      if (cwd && this.deps.excluded.some((dir) => within(dir, cwd))) continue
      // Cursor's turn is read for its answer alone: one under way holds that turn's words so far, no answer, and its state
      // stays as listed (idleKnown). One that cannot be told counts as under way, as busyOf counts it.
      if (engine === 'cursor' && await this.deps.openSessions.busy(owners.get(sessionId)!).catch(() => true)) continue
      const answer = await this.deps.lastAnswer(engine, transcriptPath).catch(() => undefined)
      if (answer) answers.set(sessionId, answer)
    }
    return answers
  }

  /** What the served lookup says of each Codex session a process on no terminal holds (a daemon, or a Codex on none), by
   *  session id, in one ask: only those may be the daemon's. Those whose holder is no daemon are left out, as are all of
   *  them with no lookup: each is placed as before. Null when the lookup failed: none of them is told apart. */
  private async servedOf(
    listing: readonly [string, ExternalEngine][], owners: ReadonlyMap<string, SessionOwner>,
    rows: ReadonlyMap<string, { cwd?: string }>,
  ): Promise<ReadonlyMap<string, Served> | null> {
    const asked = listing.filter(([sessionId, engine]) => engine === 'codex' && owners.get(sessionId)!.tty === null)
    if (!this.deps.served || !asked.length) return new Map()
    try {
      const answers = await this.deps.served(asked.map(([sessionId]) => ({ pid: owners.get(sessionId)!.pid, cwd: rows.get(sessionId)!.cwd })))
      return new Map(asked.flatMap(([sessionId], i) => (answers[i] ? [[sessionId, answers[i]!] as const] : [])))
    } catch (error) {
      // Its kind, no error text: a path in it holds the account's name.
      this.deps.log(`[observed] scan · served not read · ${errorKind(error)}`)
      return null
    }
  }

  /** What each Claude Code session's own record gives, by session id, read one at a time; none when there is no reader.
   *  A read that fails gives nothing and logs nothing: its error can hold a path, and the session keeps its folder and
   *  its app's place. */
  private async recordsOf(
    listing: readonly [string, ExternalEngine][], owners: ReadonlyMap<string, SessionOwner>,
  ): Promise<ReadonlyMap<string, SessionRecord>> {
    const records = new Map<string, SessionRecord>()
    if (!this.deps.record) return records
    for (const [sessionId, engine] of listing) {
      if (engine !== 'claude') continue
      try {
        const { pid, record } = owners.get(sessionId)!
        const read = await this.deps.record({ pid, record, sessionId })
        if (read.name !== undefined || read.hostSession !== undefined) records.set(sessionId, read)
      } catch {
        // Named by its folder, as a session with no name is.
      }
    }
    return records
  }

  /** The look's process table, read once for its walk, its makers and its nested lookups, as one read per session would
   *  cost a busy machine a `ps` each: none with no reader, null when it could not be read, and then every session is
   *  still listed, not known yet. */
  private async tableOf(pids: readonly number[]): Promise<readonly ProcessName[] | null | undefined> {
    if (!this.deps.table || !pids.length) return undefined
    try {
      return await this.deps.table()
    } catch (error) {
      // Its kind, no error text: a path in it holds the account's name. The table feeds the walk, the makers and the
      // lookups alike.
      this.deps.log(`[observed] scan · processes not read · ${errorKind(error)}`)
      return null
    }
  }

  /** None when there is no reader or it failed: every session is still listed, not known yet. Walked over the look's
   *  table when there is one. */
  private async appsOf(pids: readonly number[], rows: readonly ProcessName[] | undefined): Promise<ReadonlyMap<number, string>> {
    if (!this.deps.apps || !pids.length) return new Map()
    try {
      return await (rows ? this.deps.apps(pids, rows) : this.deps.apps(pids))
    } catch (error) {
      // Its kind, no error text: a path in it holds the account's name.
      this.deps.log(`[observed] scan · apps not read · ${errorKind(error)}`)
      return new Map()
    }
  }

  /** What each nested lookup is asked, by pid: none with no maker reader or no lookup to ask, or when the read failed,
   *  and then each session has its tty read as before. */
  private async nestsOf(pids: readonly number[], rows: readonly ProcessName[]): Promise<ReadonlyMap<number, Nested>> {
    if (!this.deps.madeBy || !this.deps.nested) return new Map()
    const made = await this.deps.madeBy(pids, rows).catch((error: unknown) => {
      // Its kind, no error text: a path in it holds the account's name.
      this.deps.log(`[observed] scan · makers not read · ${errorKind(error)}`)
      return new Map<number, Omit<Nested, 'pid' | 'rows'>>()
    })
    return new Map([...made].map(([pid, maker]) => [pid, { ...maker, pid, rows }]))
  }

  /** Removals: ended sessions, dead or reused pids, and sessions with no generation silent for 12 h; and a Codex daemon's
   *  session whose client exited leaves that client's tab, which holds a shell or another program now, for no page until
   *  it is asked again (askServed), as the daemon runs on. One placed at an app by several TUIs there leaves that app
   *  once one of them exited, as that one may have been its client (Entry.servedClients). One whose TUI runs in tmux or
   *  herdr leaves its app once either the TUI or the multiplexer's client exited: a detach, or a re-attach in another
   *  app, is seen, not left on the app's page with a dead tty. A Claude Code or Codex whose process died mid-turn while the
   *  place it ran in lives is told as stopped and kept unlisted (#5545), and each stop kept is watched for its place's
   *  end. Called every 30 s by the owner, and as each open scan begins ([withScan]), whose process list it shares. */
  async tick(withScan = false): Promise<void> {
    for (const [id, stop] of this.stops) if (stop.forgotten) this.stops.delete(id)
    if (!this.entries.size && !this.stops.size) return
    // Only the sessions known as the read begins, each in the process it ran in then, and at the client it had then: one
    // first heard of, brought back in a new process (ingest) or at a client found while `ps` runs may have a process it
    // did not see.
    const judged = [...this.entries].map(([id, e]) =>
      [id, e, e.pid, e.outer, [...(e.outer?.pid !== undefined ? [{ pid: e.outer.pid }] : []), ...(e.servedClients ?? [])]] as const)
    // At idle every process judged still runs, and all a table would add is that one of them is another by now, its pid
    // reused: every other look reads it for that, and any look that misses a process (45 ms a `ps`, #5683).
    const settled = !this.stops.size && judged.every(([, e, pid, , clients]) => e.generation !== undefined && e.endAt === undefined
      && this.deps.alive(pid) && clients.every((client) => this.deps.alive(client.pid)))
    if (!withScan && settled && this.deps.now() - this.tableAt < TABLE_FRESH_MS) return
    this.tableAt = this.deps.now()
    // One read of the machine's processes for every session: a `ps` each blocked the loop for seconds with 50 of them.
    // A table that cannot be read is empty: it always holds the process reading it.
    const table = new Map((await this.deps.processes()).map((p) => [p.pid, p]))
    // A kept place is its process's, not its session's: it goes with the process, whichever session ran there last.
    if (table.size) this.deps.kept?.prune(new Map([...table].map(([pid, row]) => [pid, row.generation])))
    const now = this.deps.now()
    // The starts heard as the table was read: one heard while PATH is read may have a process it did not see.
    const seen = this.begins
    const died: Stop[] = []
    let changed = false
    // The engines on PATH, which a place's walk tells the launchers by: read once a look, and only when a place is to be
    // read, as each read walks PATH (7.7 ms on a Mac, 2026-12-16: 50 sessions first seen at once blocked the loop 385 ms).
    // Only then is anything waited for: an agent gone leaves the dial's list at once.
    const unplaced = judged.some(([, e, pid]) => e.generation === undefined && placed(e.agent.engine) && table.get(pid)?.generation)
    let ownership = unplaced ? await this.deps.ownership?.() : undefined
    for (const [id, e, pid, outer, clients] of judged) {
      if (this.entries.get(id) !== e || e.pid !== pid) continue
      // Its process's generation, and the place it runs in, noted at the first look that sees one; the starts heard, at
      // each look that sees it run.
      const gen = table.get(e.pid)?.generation
      if (gen && e.generation === undefined) {
        e.generation = gen
        if (placed(e.agent.engine)) {
          e.place = enginePlace(e.pid, table, e.agent.engine, ownership ??= agentCommandOwnershipSnapshot())
        }
        this.keepPlace(e)
      }
      if (gen && gen === e.generation) e.seenSeq = seen
      let gone: boolean
      // Its process's end seen in the table: only such an end may be a stop mid-turn.
      let dead = false
      let over = e.endAt !== undefined && now - e.endAt >= END_DELAY_MS
      // A Muse goes on past the conversation `/clear` ended, and its next one takes this one's place (scanOnce): with its
      // process alone it goes.
      if (over && e.agent.engine === 'muse') {
        over = false
        e.endAt = undefined
        changed = true
      }
      if (over) gone = true
      else if (table.size && !table.has(e.pid)) gone = dead = true
      else if (gen) gone = dead = gen !== e.generation
      // No generation to tell a reused pid by: running, and heard from in the last 12 h.
      else gone = !this.deps.alive(e.pid) || now - e.agent.lastActivityAt >= NO_GENERATION_TTL_MS
      if (gone) {
        // Judged by the table its death was seen in, before its Stop held is dropped with it.
        // seenSeq is noted at the look that noted its place.
        if (dead && this.diedMidTurn(e, table)) died.push({ entry: e, place: e.place!, seq: e.seenSeq! })
        this.remove(e)
        changed = true
      } else if (outer && e.outer === outer && this.servedBy(e) && table.size && clients.some((client) => !running(client, table))) {
        // Those still running may be its client yet: kept, so the dialog look reads none of them (#5624).
        this.placeServed(e, { clients: clients.filter((client) => running(client, table)) })
        changed = true
      }
    }
    if (changed) this.emit()
    // A table that cannot be read is empty, and says nothing of a place.
    if (table.size && this.stops.size) this.closeStops(table)
    // One read at a time: each may read up to 4 MiB of a transcript.
    for (const stop of died) await this.tellStop(stop)
  }

  /**
   * Whether a session whose process the table saw end was mid-turn, with the place it ran in still running (#5545). By
   * its hooks a turn was under way (session-end clears it), no Stop of it held (its grace, its report, a yes before
   * it), and its owner's record did not read it over (checkWorking): it works or waits on a prompt. Only Claude Code and
   * Codex have a place; one with no transcript to read last, or no read to ask, is no stop. Nor is a Codex session its
   * daemon serves, or may serve while its ask runs (servedBy): the process judged is the daemon, whose parents are the
   * first TUI's, any of its sessions' place. Nor is one whose place a session took since a look last saw it run: the
   * person went on in that shell between its death and the look that sees it.
   */
  private diedMidTurn(e: Entry, table: ReadonlyMap<number, PlaceRow>): boolean {
    const { state } = e.agent
    return this.deps.turnOpen !== undefined && e.turnUnderWay === true && e.heldStop === undefined
      && (state === 'working' || state === 'needs-you') && e.transcriptPath !== undefined && !this.servedBy(e)
      && e.place !== undefined && running(e.place, table) && !this.takenSince(e.place, e.seenSeq!, table)
  }

  /** Whether a session started under [place] once [seq] starts were heard (Entry.startSeq): the place is taken again. */
  private takenSince(place: RanIn, seq: number, table: ReadonlyMap<number, PlaceRow>): boolean {
    return [...this.entries.values()].some((e) => e.startSeq !== undefined && e.startSeq > seq && underPlace(e.pid, table, place))
  }

  /** Each kept stop whose place closed, or was taken again by a session started under it since the stop, is over. */
  private closeStops(table: ReadonlyMap<number, PlaceRow>): void {
    for (const [id, { place, seq }] of this.stops) {
      if (running(place, table) && !this.takenSince(place, seq, table)) continue
      this.stops.delete(id)
      this.deps.stopClosed?.(id, 'place')
    }
  }

  /** One last read of its transcript, as its hooks may not tell its turn's end (Codex sends none for Ctrl-C twice): a turn
   *  it shows open is told and kept, unless the session was listed again meanwhile, resumed in a new process. A read that
   *  could not tell tells nothing, and says why in the log. */
  private async tellStop(stop: Stop): Promise<void> {
    const { agent, transcriptPath } = stop.entry
    // Only Claude Code's and Codex's sessions have a place (tick).
    const open = await this.deps.turnOpen!(agent.engine as 'claude' | 'codex', transcriptPath!).catch((): TurnUnread => 'unread')
    if (typeof open === 'string') {
      // Fixed words alone: never the path, the session or the error, whose text names the account.
      this.deps.log(`[observed] stop · not told · ${open}`)
      return
    }
    if (!open || this.entries.has(agent.id)) return
    this.stops.delete(agent.id)
    this.stops.set(agent.id, stop)
    // The oldest's row goes with it: kept, it would stay with nothing a tap reaches and no place's end to close it. Before
    // the new one is told, so Needs you has its room and drops no other row for it.
    if (this.stops.size > STOPS_KEPT) {
      const oldest = this.stops.keys().next().value!
      this.stops.delete(oldest)
      this.deps.stopClosed?.(oldest, 'kept')
    }
    this.deps.stopped?.({ ...agent })
  }

  /**
   * The turns no hook moves, every 3 s. A person who answers a prompt in their own terminal sends no hook: the approved
   * shell command's process starting (clearByProcess), or the transcript growing past the moment the agent began waiting,
   * says the turn goes on. An older Codex sends no end-of-turn hook, and a turn stopped with Esc gets no Stop: the
   * owner's record reading idle says each is over. A Stop held (its grace, its report, a yes's hold), and a lead's
   * subagents, are the hooks' word that the turn goes on, whatever the record reads. One pass at a time.
   */
  checkWorking(): Promise<void> {
    this.checking ??= this.checkOnce().finally(() => { this.checking = null })
    return this.checking
  }

  private async checkOnce(): Promise<void> {
    const all = [...this.entries.values()]
    await this.clearByProcess(all)
    // A prompt its hook told of writes a line of its own as it asks.
    const answeredAfter = (e: Entry): number => e.since + (e.asked === undefined ? 0 : ASK_SETTLE_MS)
    const by = this.deps.now() + STAMP_WAIT_MS
    for (const e of all) {
      // A queued question's turn writes on as it works: its own end closes the wait.
      if (e.agent.state !== 'needs-you' || !e.transcriptPath || e.askedTool === QUEUED_ASK) continue
      // A read that lost is no stamp: the next pass reads again.
      const stamp = await this.stampBefore(e.transcriptPath, by)
      if (!stamp || stamp.mtime <= answeredAfter(e) || e.agent.state !== 'needs-you' || this.entries.get(e.agent.id) !== e) continue
      const now = this.deps.now()
      if (e.queued !== undefined) this.queuedAgain(e)
      else {
        // A prompt its hook told of: its transcript ended that wait (a needs-input alone opens none).
        if (e.asked !== undefined) e.cleared = 'transcript'
        this.setState(e, 'working', now)
      }
      e.agent.lastActivityAt = now
      this.emit()
    }
    const at = this.deps.now()
    for (const e of all) {
      const { transcriptPath: path, heard } = e, { lastActivityAt } = e.agent, wroteAt = this.deps.subagentsWroteAt
      if (!e.subagents.size || at - lastActivityAt < SUBAGENT_TIMEOUT_MS) continue
      e.subagents.atLimit(path && wroteAt ? (ids) => wroteAt(path, ids) : undefined, (wrote) => {
        // Heard of during the read: what it found is older than that.
        if (e.heard !== heard || e.agent.lastActivityAt !== lastActivityAt) return
        if (wrote !== undefined) { e.agent.lastActivityAt = Math.max(lastActivityAt, wrote); return }
        e.subagents.clear()
        // Fixed words: never the session.
        this.deps.log('[observed] subagent count reset · no event in 10 min')
      })
    }
    // A queued question waits only within its turn, and a turn that fails runs no Stop: its owner reading idle ends it, and
    // the question with it, or its row stood until the next prompt and the failure never rang (#5621).
    const ownerEnds = (e: Entry): boolean => (e.agent.state === 'working' || e.askedTool === QUEUED_ASK)
      && e.heldStop === undefined && !e.subagents.size
    // Each with its latest start as the reads begin: a start heard while they run is the next turn's, left to it.
    const turns = all.filter((e) => (e.agent.engine === 'codex' || e.agent.engine === 'claude' || e.agent.engine === 'muse')
      && ownerEnds(e) && at - e.since >= TURN_SETTLE_MS).map((e) => ({ e, begun: e.begun }))
    if (!turns.length) return
    const owners = await this.deps.openSessions.owners()
    for (const { e, begun } of turns) {
      const still = (): boolean => ownerEnds(e) && this.entries.get(e.agent.id) === e && e.begun === begun
      // Not found says nothing (a process read that timed out finds nobody): only an owner that reads idle ends a turn.
      const owner = owners.get(e.agent.sessionId ?? '')
      if (!owner || await this.deps.openSessions.busy(owner) || !still()) continue
      const failure = await this.failureRead(e)
      if (!still()) continue
      const now = this.deps.now()
      e.agent.lastActivityAt = now
      if (failure && failure.turn !== e.toldFailure) {
        // Ended as a turn-error ends one: no answer to read, nothing told as done. Masked whole before the cut: a key the
        // cut fell in would match no shape. Cut by character, never inside a `[secret]`.
        e.toldFailure = failure.turn
        e.failure = cutMasked(maskSecrets(failure.failure).text, QUOTA_TEXT_MAX + 1, '…')
        e.turnUnderWay = undefined
        this.setState(e, 'error', now)
        this.emit()
        continue
      }
      // A failure told already is the last turn's: this one ends as one with none. Only an older Codex, which sends no
      // Stop, is told done here.
      if (e.agent.engine === 'claude' || e.agent.engine === 'muse' || e.sentStop) {
        // Stopped with Esc: no answer, nothing to tell as done.
        this.setState(e, 'idle', now)
        this.emit()
        continue
      }
      this.setState(e, 'done', now)
      e.agent.unseenDone = true
      this.emit()
      await this.readAnswer(e)
    }
  }

  /** The error a Codex turn its owner read over ended on, by its rollout, with its turn; null for none, or for a read that
   *  could not tell, which ends the turn as one with none and says why in fixed words. */
  private async failureRead(e: Entry): Promise<CodexFailure | null> {
    if (e.agent.engine !== 'codex' || !e.transcriptPath || !this.deps.turnFailure) return null
    const read = await this.deps.turnFailure(e.transcriptPath).catch((): TurnUnread => 'unread')
    if (typeof read === 'string') {
      // Never the path or the error, whose text may name the account.
      this.deps.log(`[observed] turn failure · not read · ${read}`)
      return null
    }
    return read
  }

  /**
   * A shell prompt its hook told of, answered yes in the person's own terminal: the engine starts the approved command
   * as a child of its process about 1 s later, while its transcript says nothing until that command ends, minutes on for
   * a long one (#5548). That child, matched exactly (approvedCommand.ts), ends the wait as the transcript would. The table
   * is read once for every such wait, and only while one is open; nothing read is kept or logged.
   */
  private async clearByProcess(all: readonly Entry[]): Promise<void> {
    const waits = this.processWaits(all).map((e) => ({ e, pid: e.pid, asked: e.asked!, since: e.since }))
    if (!waits.length) return
    let table: Awaited<ReturnType<ObservedDeps['processes']>>
    try {
      table = await this.deps.processes()
    } catch {
      // Nothing is cleared: the transcript pass runs, and the next check reads again.
      return
    }
    // A direct child alone: every captured command is one. Deeper processes may repeat its line (a pipeline's subshells,
    // Git Bash's launcher fork), and one under another child is no answer to this prompt.
    const pids = new Set(waits.map(({ pid }) => pid))
    const children = table.filter((row) => pids.has(row.ppid))
    // Each wait as it is now: during the read a hook may have asked a new prompt (the first's child is no answer to it),
    // ended it, or moved the session, or another session may have come to its process.
    const still = new Set(this.processWaits(this.entries.values()))
    for (const { e, pid, asked, since } of waits) {
      if (!still.has(e) || e.pid !== pid || e.asked !== asked || e.since !== since) continue
      // Started surely at or after the prompt: a child started before it answered an earlier one. `ps` gives a start as
      // its second's first moment, so a child of the prompt's own second may be before it, an earlier approval's
      // process of the same words; Windows gives the millisecond.
      if (!children.some((row) => row.ppid === pid && row.started !== undefined && row.started >= since
        && approves(e.agent.engine, this.deps.platform, row, asked))) continue
      const now = this.deps.now()
      if (e.queued !== undefined) this.queuedAgain(e)
      else {
        e.cleared = 'process'
        this.clearAsked(e, true)
        this.setState(e, 'working', now)
      }
      e.agent.lastActivityAt = now
      this.emit()
    }
  }

  /** The live entries waiting on a whole shell prompt their hook told of, its session's one prompt open, of an engine
   *  and platform whose approved command's line was captured, each in a process of its own: a session a server runs,
   *  or may (servedBy), and two live sessions in one process cannot tell their children from another session's. */
  private processWaits(entries: Iterable<Entry>): Entry[] {
    const live = [...entries].filter((e) => this.live(e))
    return live.filter((e) => e.agent.state === 'needs-you' && e.askedTool === 'Bash' && e.asked !== undefined
      && !e.askedOverOpen && wholeSummary(e.asked) && hasCapturedForm(e.agent.engine, this.deps.platform)
      && !this.servedBy(e)
      && !live.some((other) => other !== e && other.pid === e.pid))
  }

  markSeen(agentId: string): void {
    const e = this.entries.get(agentId)
    if (!e?.agent.unseenDone) return
    e.agent.unseenDone = false
    this.emit()
  }
}
