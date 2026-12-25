/**
 * Agent Messages (docs/design/2026-10-10-agent-messages.md): the account's harnesses in its tabs message each other with
 * `harness send`, whatever tab each is in (docs/plans/2026-12-10-account-agent-messages-design.md), and another
 * account's only in a tab shared with it, while the account has Agent Messages on (Settings ▸ Experimental, off by
 * default). This is the whole service,
 * on the core's API, in the core's process or in its own (services/messages.ts, services/messagesProcess.ts):
 * - `send`: from `harness send` in an agent's pane, over this machine's socket. The pane names the sender.
 * - `keys`: from `harness keys` in the pane of any harness of the account, the same way (keySend.ts); and `press_keys`,
 *   its keys for another harness of the account here, from another of the owner's machines over the paired relay, which
 *   must be the computer the relay's record names (keyPress.ts).
 * - `file_begin`, `file_chunk`: a file sent with a message (docs/plans/2026-12-09-send-file-design.md), from
 *   `harness send --file` in a pane here before its `send`, and from another machine before its `deliver`: the
 *   owner's over the paired relay, another account's through a tab shared with this one (`answerTab`).
 * - `deliver`, `status`, `status_changed`, `who`: from the owner's other machines, over the paired relay, a hand-over's
 *   sender on the machine the relay's record names (`fromAsker`); and from another account's
 *   machine in a tab shared with this one, through the tab's relay (sharedTabs.ts `request`, answered by `answerTab`),
 *   each checked against the tab's roster this computer holds (tabDelivery.ts). `status_changed` is a receiver's push
 *   of what became of this machine's messages there, taken only from the machine holding the recipient
 *   (`statusChanged`).
 * - `resolve`: from `harness show <Name-xxxx>` on this machine (agentClient/commands.ts `showCommand`), which harness of the
 *   account a name is and on which computer, for the CLI to read it there as `--machine` does.
 * - `history`: the windows' log of a tab.
 * - `started`: another machine's record of a harness it started here, for the agent client's limits and depth
 *   (agentClient/ledger.ts). It lets no one message anyone: only sharing a tab does.
 * - `starter_stopped`: from the owner's other machines, over the paired relay, that one of that machine's agents stopped
 *   (`fromAsker`): kept for the cleanup, which closes the harnesses here it started (lib/starterStops.ts, #5693).
 * - `starters_live`: from the owner's other machines, which of this machine's agents that started harnesses there have
 *   stopped: asked once as that machine's cleanup starts, and answered only for those agents (#5693).
 * - `children`: from the person's own CLI, window or phone (closeChildren.ts `personsOwn`), before a close, how many live
 *   harnesses the agents to close started here and on each other computer, which it asks with `children_live`, but those
 *   the same close closes (`closing`) (#5704).
 * - `children_live`: from the owner's other machines (`fromAsker`), which of the harnesses here it asks about that
 *   machine's agents started and are still live, never the person's own (closeChildren.ts, #5704).
 * - `keep_children`: from the person's own CLI, window or phone, as they close agents with "Only", their harnesses kept
 *   here and on each other computer with some, or, with `keep: false`, no longer kept; and with `from`, from the owner's
 *   other machines (`fromAsker`), that machine's agents' harnesses here kept for its cleanup (closeChildren.ts, #5704).
 * - `start_outcome`: from `harness new` on this machine, how it went with its tab, as one word for the log (startLog.ts).
 * - `shares` and `share_*`: tabs shared with other accounts (sharedTabs.ts), from the owner's windows, only while it is
 *   awake; `tab_pub`, this machine's key for a shared tab's roster, from the owner's other machines; `tab_pin`, a
 *   shared tab's owner key and roster as this machine holds them, and `tab_pin_changed`, that another machine took one,
 *   from the owner's other machines, only while it is awake; `tab_keychange`, this machine's signature over another's
 *   key for a tab it shares, which that machine is taking (`share_move`), from the owner's other machines only.
 * Deliveries to this machine's agents are the mailbox's (mailbox.ts); a message for another machine's agent is
 * handed to that machine's daemon, which owns its delivery, pushes what became of it to the sender's (`pushTo`), and is
 * asked too, at wake and then every 15 minutes, or every 15 s when it is older and does not push (statusAsks.ts): a
 * machine of this account over the paired relay, another account's through the shared tab they are in (`route`).
 *
 * Off costs nothing. It runs in the edge host on every computer, and only while this computer is signed in and has
 * Agent Messages on does it read the account's tabs (every 15 s), look at its deliveries (every 2 s) and at its notes,
 * its outbox and other machines' deliveries (every 5 s). Turned off, it withdraws the notes, holds what waits here out
 * of the hook's reach and fails it once it has waited HELD_OUTSIDE_MS, as while on, and then runs nothing until it is
 * turned on again: the core tells it when its copy of the account's switch changes (`settingsChanged`, from
 * core/experiments.ts `createAgentSettingsSync`), and a watch on the setting's file hears the same write
 * (settingWatch.ts); what this computer sent that waits for another machine is
 * handed over once it is on again. Signed out it runs nothing: there is no account to read tabs from, and signing in
 * starts a new core, which it reconnects to (`reconnected`). Its requests are answered either way, and read the switch
 * again as they come.
 */
import { createHash } from 'node:crypto'
import { hostname } from 'node:os'
import { basename, join } from 'node:path'
import { type Asker, SHARED_ACTIVITY_WINDOW_FRAME, SHARED_TABS_WINDOW_FRAME, type CoreApi, type ServiceRequests, type TabFrame, type TurnDelivery } from '../core/api.js'
import { failedAs } from '../accounts/stops.js'
import { tailOf } from '../accounts/switcher.js'
import { env } from '../config/env.js'
import { HourlyCounts } from '../lib/hourlyCounts.js'
import { lineOf, shownPart } from '../lib/knownLine.js'
import { agentProject } from '../lib/agentProject.js'
import { agentSettingsPath, readAgentSettings } from '../lib/agentSettings.js'
import type { AGENT_MESSAGES_REFUSALS } from '../lib/productUsageContract.js'
import type { RegisteredSession } from '../lib/registry.js'
import { primaryRuntime, sessionForPaneId, terminalRouteKey } from '../lib/terminalRuntime.js'
import { accountTabsOf, type Directory, type DirectoryTab, inAccount, keysTab, MessageDirectory, type Member, OUTSIDE_ANY_TAB } from './directory.js'
import { PaneInbox } from './inbox.js'
import { Mailbox, type MailboxAgent } from './mailbox.js'
import { accountList, CHUNK_BYTES, chunkCount, cleanEngine, deliveryLine, type DeliveryStatus, expiredReason, type FileHeader, fileLine, type FromTab, header, isMessageId, LIMITS, LONG_TEXT, longAdvice, type Message, MessageError, messageId, moreLine, NOT_FROM_ASKER, note, ownReason, parseFileHeader, parseMessage, type Recipient, rendered, SEND_TIMEOUT_MS, sentStatus, shown, shownReason, shownStatus, tabLabel, type TabNote, type Teammate, why, type Why } from './model.js'
import { type FailedTurn, failedReason } from './lastTurn.js'
import { type LogTab, logTabsFor } from './logTabs.js'
import { kindOfCode, MESSAGE_LINES, type MessageLineKind } from './messageLines.js'
import { FileSpool } from './fileSpool.js'
import { type FileFrom, type FileMessage, type FileProgress, ReceivedFiles, receivedRoot } from './fileReceive.js'
import { ByteBudget, FILE_FRAME_WINDOW_MS, FILE_FRAMES, FILE_IN_FLIGHT, FILE_REASONS, fileLog, FilePacer, unsupportedReason } from './files.js'
import { ambiguousRecipient, idStart, matchNamed, nameAll, type NameEntry, plainName, UNKNOWN_NAME } from './accountNames.js'
import { createKeyPress, type KeyDoor, localDoor } from './keyPress.js'
import { createKeySend } from './keySend.js'
import { checkKeys, KeyRate, keysError, keysLogLine, keysMessage, keysRefusal, parseKeyPress, type KeyPressResult, type KeysCode, type KeysEntry } from './keys.js'
import { TOLD_TAB, tellRefusal, toldText } from './tell.js'
import { PERSON_AGENT_ID, REPLIED_TAB, replyRefusal } from './replyLocal.js'
import { type MessagesLine, messagesRpc, openMessagesLine, RefusedError, type Rpc } from './rpc.js'
import { RequestStore } from './requestStore.js'
import type { Roster } from './roster.js'
import { consentKey, ConsentStore } from './consentStore.js'
import { NoticeStore } from './noticeStore.js'
import { RosterStore } from './rosterStore.js'
import { accountsIn, markerLabel, markerName, markerNameWithId, sharedTabsFor } from './sharedDirectory.js'
import { sharedTabIdOf } from './sharedTabsRoster.js'
import { SharedTabs } from './sharedTabs.js'
import { carries, checkHandedOver, cleanText, fitsRequest, RateCounter, statusCode, wireMessage, type TabContext } from './tabDelivery.js'
import { Ledger, ledgerPath, parseStarted } from '../agentClient/ledger.js'
import { openDaemon } from '../agentClient/daemon.js'
import { addStarterStop, STARTER_ID, starterStopOf } from '../lib/starterStops.js'
import { localCredentialHeaders } from '../lib/localCredential.js'
import { daemonFetch } from '../lib/localTransport.js'
import { type Computer, MACHINES_WAIT_MS } from './childrenWire.js'
import { createCloseChildren } from './closeChildren.js'
import { watchSettingFile } from './settingWatch.js'
import { isStartWord, startLogLine } from './startLog.js'
import { ActivityIn, ActivityOut, type ActivityNow, type ActivityState } from './tabActivity.js'
import { cleanSummary } from '../lib/activitySummary.js'
import { VERSION } from '../version.js'
import { createTaskReader, type TaskReader, type TaskResult } from './tasks.js'
import { PUSH_LIMIT, PUSH_LIMIT_MS, PUSH_MAX, type PushResult, StatusPush } from './statusPush.js'
import { REMOTE_STATUS_MS, StatusAsks } from './statusAsks.js'
import { type FileOutgoing, MessageStore, type Entry, type LocalDelivery, type Outgoing } from './store.js'
import { PTY_HOST_INSTANCE_SOURCE } from '../lib/ptyHost/instance.js'

/** What is read of an agent's row in the agents' list (lib/agentFrame.ts `AgentFrame`). */
interface OwnAgent { id: string; status: string; sessionId?: string; lastTurn?: 'failed' }

export interface MessagesOptions {
  /** Where its history and waiting deliveries are kept; an isolated fixture's own. */
  stateDir?: string
  /** The pane inboxes the messages hook reads (env.HARNESS_AGENT_MESSAGES_DIR); an isolated fixture's own. */
  inboxRoot?: string
  rpc?: Rpc
  /** How a file's push opens its one line to another machine of this account (rpc.ts `openMessagesLine`); a test's own. */
  openLine?: typeof openMessagesLine
  /** The local socket's folder (`ADAPTER_DATA_DIR`) the other machines are reached through. */
  dataDir?: string
  /** Where files sent to this machine's harnesses are written (fileReceive.ts `receivedRoot`); an isolated fixture's own. */
  receivedRoot?: string
  /** Who started which harness (agentClient/ledger.ts), where another machine's `started` is kept; an isolated
   *  fixture's own. */
  ledgerFile?: string
  /** Something that decides whether a typed delivery may be written changed: the process tells the core. */
  changed?: () => void
  /** How it hears the setting's file change while Agent Messages are off (settingWatch.ts); a test's own. */
  watchSetting?: (path: string, changed: () => void) => () => void
  /** What shared tabs' relay said (`GatewayEvents.tabFrame`), for its shared tabs to listen to while they run: the
   *  process it runs in hands each on (services/messagesProcess.ts). Returns how to stop listening. */
  onTabFrame?: (listener: (event: TabFrame) => void) => () => void
  /** Its shared tabs' file was saved (a pin, a roster, a tab forgotten): Share derives the observers each tab wants for
   *  this computer's harnesses again (core/messagesLink.ts `observers`). Told, never waited on. */
  observers?: () => void
  /** The branch a folder is on (lib/agentProject.ts, which runs Git); a test's own. */
  project?: (cwd: string) => Promise<{ branch: string | null } | null>
  /** The shared tabs' tasks (tasks.ts, which runs `gh`); a test's own, so no test starts the real one. */
  tasks?: TaskReader
  /** This computer's key door: `agent_keys` through its own local API as its owner's tool (keyPress.ts `localDoor`), the
   *  door every client presses keys by; a test's own. */
  pressKeys?: KeyDoor
  /** This computer's agents as its own local API lists them, stopped included: `agents_list { includeStopped: true }`
   *  through `openDaemon(at(self()))`, within 5 s; null when it cannot. For the last turns that failed, without the
   *  stopped. A test's own. */
  ownAgents?: (includeStopped: boolean) => Promise<OwnAgent[] | null>
  /** The account's machines, each by its name, else its host's name: `GET /api/machines` from this computer's own local
   *  API, within MACHINES_WAIT_MS; null when it cannot. For the names a close's warning gives (closeChildren.ts). A
   *  test's own. */
  machines?: () => Promise<Computer[] | null>
  /** How long `send` waits for each recipient's first word (SEND_ANSWER_MS); a test's own, none in the tests of anything
   *  else. */
  answerWaitMs?: number

  now?: () => number
}

export interface AgentMessages {
  requests: ServiceRequests
  /** Whether the core may write a typed delivery now: the mailbox's word, in line. */
  canWrite(deliveryId: string): boolean
  /** The service reached a core again, perhaps a new one: typed attempts in flight go back to the hook, and what
   *  runs follows whether this computer is signed in now. */
  reconnected?(): void
  /** The core's copy of the account's switch changed: it is read again, and it wakes if it is on now. */
  settingsChanged(): void
  start(): void
  stop(): void
}

/** How often the service looks at its notes, its outbox and other machines' deliveries. */
export const TICK_MS = 5_000
/** How long one of a file's requests to another machine waits for its answer before it counts as lost. */
const FILE_REQUEST_MS = 10_000
/** A file's push ends, to be tried again later, once this many of its requests failed in a row with no chunk taken
 *  meanwhile: the machine is away, rather than one frame lost. */
const PUSH_FAILURES = 3
/** How often one push begins its file: once, and again after the machine forgot it (its daemon restarted, or its sweep
 *  took the file) or first found it damaged. Past that the push waits for its next try. */
const PUSH_BEGINS = 3
/** The codes that end a machine's file for good: no try changes them. NOT_IN_TAB only as another account's machine's word
 *  that it never put its harness in the tab, as it fails a message for good (`deliverFromTab`): this computer's own, its
 *  roster no longer listing that machine, holds the file HELD_OUTSIDE_MS as it holds a message (`carriedNow`). NOT_YOURS:
 *  that machine's word that the relay names another computer than this one's, as it fails a message (`handOver`). */
const FILE_FINAL = new Set(['FILE_UNSUPPORTED', 'FILE_CORRUPT', 'RECEIVED_FULL', 'DISK_FULL', 'FILE_BUDGET', 'FILE_TOO_LARGE', 'INVALID_FILE', 'FILE_LOST', 'NOT_IN_TAB', 'NOT_YOURS'])
/** The most file frames that wait for their turn in one shared tab before another account's is refused (`answerFile`):
 *  those answered while their sender waits for them (FILE_REQUEST_MS). One more would come after its sender gave up on
 *  it, and a sender sending faster than it is answered would make the line grow for good. */
const ANSWERS_WAITING = FILE_FRAMES * Math.floor(FILE_REQUEST_MS / FILE_FRAME_WINDOW_MS)
/** How often a tab id this desk does not list may make the desk be read again (`tabActivity`). */
export const MISSED_TAB_READ_MS = 15_000
/** How long another machine's names for its agents are kept, and how often each machine is asked for them at most. */
export const WHO_MS = 60_000
/** The most agents one `who` names, asked or answered. */
const WHO_IDS = 64
/** The most ids one `starters_live` reads: as many as the asking cleanup asks of one computer (#5693). */
const STARTERS_LIVE_IDS = 64
/** How long `starters_live` waits for this computer's list of its agents: within the asking computer's 10 s, so a core
 *  still restoring its agents, or slow with hundreds, is answered with none rather than not at all (#5693). */
const OWN_AGENTS_MS = 5_000
/** The most a message waits, in all, while its receivers' last turns are looked up (`failedHere`). */
const LAST_TURNS_MS = 1_000
/** The most statuses of one `deliver` or `status` answer read (`applyRemote`): a status ask names at most 200 ids, each
 *  with at most LIMITS.recipients recipients. A push is cut sooner, at PUSH_MAX. */
const ANSWER_MAX = 200 * LIMITS.recipients
/** What another computer said of one of its harnesses in its answer to `who`, and when it was asked. */
type Told = { name: string; engine: string; project?: string; branch?: string; at: number }
/** Another account's refusal through a shared tab whose code's line says when to try again, said in the line that says
 *  it is handed over again by itself (`tabReason`, #5378). */
const HANDED_LATER = {
  MAILBOX_FULL: 'mailbox_full_later',
  DIRECTORY_UNAVAILABLE: 'directory_unavailable_later',
  FILE_INCOMPLETE: 'FILE_INCOMPLETE',
} as const satisfies Readonly<Record<string, MessageLineKind>>

/** The refusals of a message across the account (the spec's section 10), each logged by its code alone and counted by
 *  its reason. A key command's are logged and counted with its keys (keySend.ts, keyPress.ts). */
const ACCOUNT_REFUSALS = new Map<string, typeof AGENT_MESSAGES_REFUSALS[number]>([['UNKNOWN_RECIPIENT', 'unknown'],
  ['AMBIGUOUS_RECIPIENT', 'ambiguous'], ['OTHER_ACCOUNT', 'other_account'], ['NOT_YOURS', 'not_yours'], ['TOO_OLD', 'too_old']])
/** How old an inbox file nothing here waits on must be before a start sweeps it away. */
export const SWEEP_AFTER_MS = 10 * 60_000
/** The ids one `delivered` ask is read for (#6168): a chat's page is well under this. */
export const DELIVERED_IDS = 50
/** How long a delivery no tab carries (Agent Messages turned off, or the tab left) is held, given to no one, before
 *  it fails. */
export const HELD_OUTSIDE_MS = 5 * 60_000
/** Why one of this computer's messages waits, held, to be handed over to a recipient no tab carries now (`carriedNow`):
 *  NO_TAB_HELD's line, the words a receiving computer writes beside that code. */
export const HELD_LEFT_REASON = deliveryLine('NO_TAB_HELD')
/** The words the release before the account's rules refuses a delivery with by its tab rule, with no code: frozen, as
 *  that release no longer changes (`applyRemote`). */
const OLD_TAB_REFUSALS = new Set(['it is not in a tab with the sender', 'it is no longer in a tab with the sender'])
/** Why a message for another account's harness failed once it had waited HELD_OUTSIDE_MS outside every shared tab. */
export const LEFT_TAB_REASON = 'it is no longer in a shared tab with the sender'
/** Why a message already handed over to another account's harness failed once that harness had been outside every
 *  shared tab for HELD_OUTSIDE_MS: its computer can no longer be asked what became of it. */
export const LEFT_AFTER_HANDOVER_REASON = 'no longer in a shared tab with the sender; whether it was read is not known'
/** How long the Agent Messages setting, as this computer keeps it, is taken as read: the mailbox's pump asks
 *  every 2 s (mailbox.ts PUMP_MS), and a send or a hand-over asks too. */
export const SETTING_FRESH_MS = 2_000
/** How long another machine's key, as it reported it for a shared tab's roster, is taken as read. */
export const MACHINE_KEY_MS = 10 * 60_000
/** The requests about tabs shared with other accounts: answered only while it is awake. */
const ACTIVITY_STATES = new Set<ActivityState>(['working', 'idle', 'unknown'])
const SHARE_ACTIONS = ['shares', 'share_tab', 'share_invite', 'share_revoke', 'share_accept', 'share_add', 'share_remove',
  'share_remove_member', 'share_leave', 'share_stop', 'share_retrust_check', 'share_retrust', 'share_move', 'share_tasks', 'share_who', 'share_notice_dismiss']
/** How long People waits for a machine of the tab to say its harnesses' repo and branch. */
export const WHO_WAIT_MS = 4_000
/** How long `harness send` alone waits for the tasks before it gives the roster without them. */
export const TASKS_WAIT_MS = 4_000
/** How long `harness send` waits in all, once its message is handed over, for each recipient's first word: typed, or
 *  why it waits. A plain message waited 10-12 hours for an idle target on one reporter's computer while its sender read
 *  only `queued` (#5747). Never past SEND_BUDGET_MS. */
export const SEND_ANSWER_MS = 3_000
/** What `send` keeps clear of the command's own wait (SEND_TIMEOUT_MS): the command's line opening, the request and its
 *  answer through the core, and a busy machine's slow turns, none of which `send`'s own clock sees (#5747). */
export const SEND_MARGIN_MS = 5_000
/** How long a `send` may take, from when the service hears it, before it answers: the wait for first words ends at
 *  it, and a send whose tab list, names or hand-over took it all answers at once with what it knows (#5747). */
export const SEND_BUDGET_MS = SEND_TIMEOUT_MS - SEND_MARGIN_MS

/** How long the windows' `shared_tabs_changed` waits for more of the same change. */
export const SHARES_COALESCE_MS = 250
/** `harness send`'s pane: `$TMUX_PANE` (`%N`, a tmux pane only) or a pty host pane's `<instance>:%N` (`$HARNESS_PANE`). */
const PANE = new RegExp(`^(?:${PTY_HOST_INSTANCE_SOURCE}:)?%\\d{1,9}$`)
/** The most messages `harness send` alone gives an agent at once, unread ones first. */
const UNREAD_MAX = 20
/** What `harness send` says to a harness that reaches no other: alone, and NO_TEAMMATES's first sentence. */
const NOBODY_TEXT = 'No other harness is in a tab you reach.'
/** The signature of the note of a harness alone in its tabs (the plan's call 13), which is its count line alone: fixed,
 *  as the count's number is left out of every note's signature, so it is given once, and again only with a tabmate. */
const ALONE_SIGNATURE = createHash('sha256').update('[Harness] more in other tabs').digest('hex').slice(0, 12)
const key = (m: Member): string => `${m.machineId}/${m.agentId}`
const MiB = 1024 * 1024
/** What a file costs of its harness's budget (call 7), on the computer that sends it and on the one that takes it alike: a
 *  chunk at least. An empty file, whole at once, holds no room, and free it would let another account make folders here
 *  without end for as long as they are kept; counted by its bytes on the sender, a small file it let go was refused at its
 *  receiver (final review). */
const fileCost = (size: number): number => Math.max(size, CHUNK_BYTES)
/** The answer to a request this daemon does not know: a daemon from before files gives it to a file's, too. */
const unknownAction = (): never => { throw new MessageError('UNKNOWN_ACTION') }
/** The names a request from a pane gives its recipients: a list, or one string split at its commas. */
const recipientNames = (payload: Record<string, unknown>): string[] =>
  (Array.isArray(payload.to) ? payload.to : typeof payload.to === 'string' ? payload.to.split(',') : []).map((n) => String(n).trim()).filter(Boolean)
const isFile = (outgoing: Outgoing): outgoing is FileOutgoing => 'file' in outgoing
/** A tab an older release logged a message under outside any tab (directory.ts `OUTSIDE_ANY_TAB`). */
const outsideAnyTab = (tabId: string): boolean => OUTSIDE_ANY_TAB.has(tabId)
/** How much of a file of `total` chunks a machine says it holds: whole, or the highest chunk in order (-1 for none);
 *  null for anything else, which a push does not go on from. */
const progressOf = (answer: Record<string, unknown>, total: number): FileProgress | null =>
  answer.whole === true ? { whole: true }
    : Number.isInteger(answer.have) && (answer.have as number) >= -1 && (answer.have as number) < total ? { have: answer.have as number } : null

export function startAgentMessages(core: CoreApi, options: MessagesOptions = {}): AgentMessages {
  const now = options.now ?? Date.now
  const answerWaitMs = options.answerWaitMs ?? SEND_ANSWER_MS
  const rpc = options.rpc ?? messagesRpc
  const openLine = options.openLine ?? openMessagesLine
  const self = (): string => core.daemon.machineId()
  /**
   * Refuses a request from another computer whose named computer is not the one the relay names: the sending computer is
   * the relay's record (`Asker.machine`, set by the core from the pairing record), never the request's word for itself.
   * A pairing record that carries no machine names none, so it is refused the same way. Counted here, on the computer
   * that refused it: the asking one learns only that it failed.
   */
  function fromAsker(claimed: string, asker: Asker): void {
    if (asker.machine && asker.machine.machineId === claimed) return
    notYours()
  }
  function notYours(): never {
    core.count?.('agent_messages_refused_not_yours')
    throw new MessageError('NOT_YOURS')
  }
  /** Whether `machineId` sent the entry's message: the one test of which statuses a machine is told or may set (the
   *  `status` answer, the push, applyRemote). */
  const sentBy = (entry: Entry, machineId: string | undefined): boolean => !!machineId && entry.message.from.machineId === machineId
  /** The status pushes and asks of each hour, by kind alone, in one line: what the push saves (#5299).
   *  `pushes_refused`: this machine's, refused by an older release; `pushes_limited`: other machines', not read here
   *  past PUSH_LIMIT. */
  const counts = new HourlyCounts('[agent-messages] status hour',
    ['pushes_sent', 'pushes_received', 'pushes_refused', 'pushes_limited', 'asks_wake', 'asks_safety', 'asks_older'], now)
  /** What became of other machines' messages here, pushed to each sender in batches (`pushTo`). */
  const statusPush = new StatusPush({ send: pushTo, now })
  /** Which machines push, and when each is asked next (`remoteStatus`). */
  const asks = new StatusAsks(now)
  /** The pushes taken from each machine, for PUSH_LIMIT (`statusChanged`); bounded by the directory's machines
   *  (`forgetLeft`), as `asks` is. */
  const pushesTaken = new RateCounter()
  const at = (machineId: string) => ({ port: core.daemon.port, machineId, dataDir: options.dataDir ?? core.dataDir })
  // This process sees only the live agents (services/processCoreApi.ts), and a stopped starter is one the core keeps
  // the row of and does not run: its own local API lists both, to its owner's tool, as keyPress.ts `localDoor` asks it.
  const ownAgents = options.ownAgents ?? (async (includeStopped: boolean) => {
    const daemon = await openDaemon(at(self()))
    try {
      const answer = await daemon.request('agents_list', { includeStopped }, OWN_AGENTS_MS)
      return Array.isArray(answer.agents) ? answer.agents as OwnAgent[] : null
    } finally {
      daemon.close()
    }
  })
  // The core lends a service no read of the account's machines (core/api.ts MESSAGES_BACKEND_ROUTES), and a route for
  // one feature would grow it: its own local API lists them to its owner's tool, as `harness autonomous-device` reads them.
  const machines = options.machines ?? (async () => {
    const { port, dataDir } = at(self())
    try {
      const response = await daemonFetch(dataDir, port)(`http://127.0.0.1:${port}/api/machines`, {
        headers: { 'x-adapter-local': '1', ...localCredentialHeaders(dataDir) }, signal: AbortSignal.timeout(MACHINES_WAIT_MS) })
      if (!response.ok) return null
      const body = await response.json() as { data?: { machines?: unknown }; machines?: unknown }
      const rows = body.data?.machines ?? body.machines
      if (!Array.isArray(rows)) return null
      // The account's own: a machine shared with it is no computer its agents start harnesses on.
      return rows.flatMap((row: Record<string, unknown>) => typeof row?.machineId === 'string' && !row.isShared
        ? [{ machineId: row.machineId, name: shownPart(row.name || row.hostname) }] : [])
    } catch {
      return null
    }
  })
  const stateDir = options.stateDir ?? join(core.dataDir, 'agent-messages')
  const store = new MessageStore(stateDir)
  /** Files sent with a message (send-file design): this machine's harnesses' in the spool until every other machine
   *  holding a recipient has them; and those sent to this machine's harnesses, in the received folder. */
  const spool = new FileSpool(join(stateDir, 'outgoing'))
  // A file another machine was sending here whose folder the sweep, or the room for another file, took is forgotten:
  // its sender's next begin is a new file here, which another account's harness pays for from its budget again, and
  // its `received` line counts the seconds from then, not from the begin before.
  const received = new ReceivedFiles(options.receivedRoot ?? receivedRoot(core.dataDir), (messageId) => { arriving.delete(messageId) })
  /** The file bytes each sending harness here sent into each tab (call 7), a file counted once however many get it. */
  const fileBudget = new ByteBudget()
  /** The messages whose `send` made the spool's copy of their file and has not yet given it a hand-over: it waits on
   *  other machines for names meanwhile (up to 8 s for one away), and the sweep must not take that copy. */
  const sealing = new Set<string>()
  /** What became of a received file's message here (fileReceive.ts `FileMessage`): a file whose agents are still to
   *  be told where it is never goes; one whose message reached every recipient here it will reach may go for room; one
   *  with no message recorded is a file its sender made whole and never sent the message of, which goes once idle. */
  const fileMessage = (messageId: string): FileMessage =>
    store.state.local.some((d) => d.messageId === messageId && d.state === 'queued') ? 'waiting' : store.entry(messageId) ? 'reached' : 'none'
  /**
   * The files other machines of this account are sending here, by message id: from whom, the header each was begun
   * with, which its message must carry (fileReceive.ts takes a begin again without comparing headers, and names the
   * file by the header it is given), and when it began, for its `received` line. Each is a message about to wait here:
   * at most LIMITS.perSender from one harness and LIMITS.waiting from all, a file begun past either refused RATE_LIMITED,
   * which its sender tries again later. None is forgotten for another's: one forgotten for the next let another
   * account's harness, an empty file costing it a chunk of its budget, push every other sender's file out (final review).
   */
  const arriving = new Map<string, { from: FileFrom; file: FileHeader; at: number; way: 'relay' | 'tab' }>()
  // Who started which harness is the agent client's (limits, depth, who may close what), never a way to message: a
  // harness started by another reaches it only through a tab they share, like any teammate (owner, 2026-10-11, on
  // finding agents messaging each other with no tab turned on). The one use beyond that is `harness tell` (tell.ts):
  // one way, from the starter, behind a switch of its own the person turns on.
  const lineage = new Ledger(options.ledgerFile ?? ledgerPath(core.dataDir))
  // The cleanup's data folder, where it keeps the harnesses the person typed into: one folder for both, as one daemon's.
  const closeChildren = createCloseChildren({ self, dataDir: core.dataDir, ledger: lineage, live: () => core.agents.live(), now,
    log: (line) => console.log(line), ask: (machineId, payload, timeoutMs) => rpc(at(machineId), payload, timeoutMs), machines, fromAsker })
  const inbox = new PaneInbox(options.inboxRoot ?? env.HARNESS_AGENT_MESSAGES_DIR)
  /** Other machines' names for their agents, with when they were asked; a branch only for a harness in a shared tab. */
  const who = new Map<string, Told>()
  /**
   * The last name, engine and folder each of the account's other computers told for its harnesses, by computer, then
   * agent id: what the note shows of a harness while `who` holds no answer for it. A quiet computer's harnesses leave a
   * read of the tabs and come back, and `who` forgets them as they leave; shown as `harness-<id>` until that computer
   * answered again, they changed the note's signature and every tabmate was given it again, its placeholders and id
   * assignees and all (#5166). Dropped only once that computer answers without the harness (`learnNames`), or the account
   * no longer lists that computer (`forgetLeft`); at most WHO_IDS a computer. Never a reason to trust a harness: whether
   * it is heard from (`heard`) is `who`'s alone, which drops as before.
   */
  const lastTold = new Map<string, Map<string, Told>>()
  /** The account's other computers that answered `who`, or whose ask failed, since this service started or they were last
   *  in the directory: until one has, a note that names its harnesses only by placeholders is held (`notesPump`). */
  const answeredOnce = new Set<string>()
  /**
   * The branch each folder here is on, with when it was read, kept WHO_MS as another machine's answer is. Read only for a
   * harness in a tab shared with other accounts, the one note that shows a branch: no Git runs for any other tab.
   */
  const branches = new Map<string, { at: number; read: Promise<void>; branch?: string }>()
  const project = options.project ?? agentProject
  const tasks = options.tasks ?? createTaskReader(undefined, now)
  /** When each other machine was last asked for names, answering or not. */
  const asked = new Map<string, number>()
  /** Each ask for names under way to one of this account's machines: a caller that waits for names joins it. */
  const asking = new Map<string, Promise<void>>()
  /** What each of this account's other machines said of the account's rules in its last answer to `who` (`whoAre`): that
   *  it judges by them, or nothing, as a release from before them does (the spec's section 7). */
  const scopes = new Map<string, 'account' | 'old'>()
  /** The account's other machines' harnesses each started for a guest, by `${machineId}/${agentId}`, as that machine's
   *  last answer to `who` said (`whoAre`): the guest's, never the account's here either (directory.ts `account`). */
  const guestsThere = new Set<string>()
  /** The account's other machines' harnesses each working in another account's tab, by `${machineId}/${agentId}`, as that
   *  machine's last answer to `who` marked them (`whoAre`): only it knows what it asked for, and a roster held here is
   *  the other account's word (directory.ts `inTheirTabs`). Not the account's here either. */
  const theirTabsThere = new Set<string>()
  /** When each sender sent, for the rate limit. */
  const sent = new Map<string, number[]>()
  /** The shared tabs' limits (the spec's "Limits"): what this computer sent into each tab, and what it took from each
   *  tab and from each sender in one, through the tabs' relay. */
  const tabSent = new RateCounter()
  const tabTaken = new RateCounter()
  /** A shared tab's working state across accounts: what was last sent each tab's machines, and what they last said (tabActivity.ts). */
  const activityOut = new ActivityOut(), activityIn = new ActivityIn()
  const senderTaken = new RateCounter()
  /** Hand-overs under way: one a tick, an opened session and a send all reach is handed over once at a time; a file's
   *  for as long as its push runs. */
  const handing = new Set<Outgoing>()
  /** The pacers' waits for a frame's window, at most one a shared tab at a time: none holds the process up, and a stop
   *  ends them, where they had kept it up to FILE_FRAME_WINDOW_MS (final review). What waited on them a stop refuses. */
  const sleeps = new Set<ReturnType<typeof setTimeout>>()
  const pacerClock = {
    now,
    sleep: (ms: number) => new Promise<void>((done) => {
      const timer = setTimeout(() => { sleeps.delete(timer); done() }, ms)
      timer.unref?.()
      sleeps.add(timer)
    }),
  }
  /** The turns of the files' requests to each machine of this account: FILE_IN_FLIGHT at once, whatever files go to it
   *  (call 6). Frames a second bound only a shared tab's relay, so this pacer never sleeps. */
  const machinePacer = new FilePacer({ inFlight: FILE_IN_FLIGHT }, pacerClock)
  /** The turns of the files' requests into each shared tab, whatever machines of it they go to: FILE_IN_FLIGHT at once
   *  (call 6). Each also takes a frame of the tab's (`tabFrames`). */
  const tabPacer = new FilePacer({ inFlight: FILE_IN_FLIGHT }, pacerClock)
  /** The file frames this computer gives each shared tab's relay, its requests and its answers to other accounts' alike:
   *  FILE_FRAMES in any FILE_FRAME_WINDOW_MS, half of its one relay socket for the tab, so messages keep the rest (calls 6
   *  and 12). Each had a half of its own, and a file each way took the whole socket (final review). */
  const tabFrames = new FilePacer({ inFlight: Infinity, frames: FILE_FRAMES, windowMs: FILE_FRAME_WINDOW_MS }, pacerClock)
  /** The file bytes each harness of another account sent here through each shared tab (call 7), as `fileBudget` counts
   *  this computer's own: whatever its sender's daemon says of its own count. */
  const tabFiles = new ByteBudget()
  /** Aborted by `stop()`: a push asks nothing after it, and leaves its hand-over for the next start. */
  const stopping = new AbortController()
  /** When the shared tabs stopped carrying each hand-over to another account's machine (`messageId machineId`). */
  const outboxOutside = new Map<string, number>()
  let timer: ReturnType<typeof setInterval> | null = null
  let lastRemoteStatus = -Infinity
  /** Set as the service wakes: its next look asks every machine with messages waiting, once the directory is read. */
  let wakeAsk = false
  /** When the files' sweep last ran: at start, then from the tick once LIMITS.fileSweep has gone by. */
  let lastFileSweep = -Infinity
  /**
   * What runs (`wake`): everything while this computer is signed in and has Agent Messages on (`awake`); while they are
   * off, only the mailbox's look until what waited has settled, and the watch on the setting's file; signed out,
   * nothing. Null before it starts and once it stops.
   */
  let mode: 'awake' | 'off' | 'signedOut' | null = null
  const asleep = (): boolean => mode === 'off' || mode === 'signedOut'
  let running = false
  let unwatch: (() => void) | null = null
  const settingsFile = agentSettingsPath(options.dataDir ?? core.dataDir)

  // The account's experiment, kept by the core in the data folder (lib/agentSettings.ts) as it changes: a small file,
  // read again at most every SETTING_FRESH_MS, so a switch turned off takes effect at the next look; while off,
  // nothing looks, and the core's word (`settingsChanged`) or the file's watch wakes it (settingWatch.ts).
  let setting = { on: true, hide: false, at: -Infinity }
  const readSetting = (): boolean => {
    const saved = readAgentSettings(options.dataDir ?? core.dataDir)
    setting = { on: saved.agentMessages, hide: saved.agentMessagesHideSummary, at: now() }
    return setting.on
  }
  const messagingOn = (): boolean => {
    if (now() - setting.at >= SETTING_FRESH_MS) {
      const was = setting.on
      // Turned on or off since the last look: what runs follows, once whatever asked has its answer.
      if (readSetting() !== was) later()
    }
    return setting.on
  }
  /** Whether the account keeps the one-line summary from other accounts (Settings ▸ Experimental), read as `messagingOn` is. */
  const summaryHidden = (): boolean => { messagingOn(); return setting.hide }
  /** Whether a harness's starter may tell it more work (`agents-tell-agents`): read at each use, as few as they are, so
   *  a switch turned off stops what still waits at the mailbox's next look. */
  const tellOn = (): boolean => readAgentSettings(options.dataDir ?? core.dataDir).agentsTellAgents
  /** Whether a program acting for the person may reply to a harness here (`programs-reply`): read at each use, as `tellOn`. */
  const replyOn = (): boolean => readAgentSettings(options.dataDir ?? core.dataDir).programsReply

  let waking = false
  const later = (): void => {
    if (waking) return
    waking = true
    queueMicrotask(() => { waking = false; wake() })
  }

  const directory = new MessageDirectory({
    on: messagingOn,
    read: async () => {
      // The shares not read yet (the first read failed, or the account was not known then), each read of the tabs asks
      // again, one ask at a time: until then nothing is the account's (`accountKnown`), and no change of the desk may
      // come to ask.
      if (shared && !shared.memberTabs()) sharesAsked ??= shared.refresh().catch(() => {}).finally(() => { sharesAsked = null })
      const response = await core.account.backend('GET', '/api/agent-messages')
      if (response.status !== 200 || response.body.success !== true) throw new Error('directory unavailable')
      return response.body.data
    },
    // A first read, or a tab that now lists a machine, may be the way to a push kept for want of one.
    changed: () => { forgetLeft(); mailbox.refuseAll(); notesPump(); statusPush.flushSoon(); options.changed?.() },
    // The shared tabs this computer holds, once it knows its account: which rosters are its own depends on it, and which
    // machines are its own, this one always (as sharedTabs.ts `checkOwn` takes them). This machine's harnesses are in
    // another account's tab only as it asked (`consent`). Every tab of another account's it is in, as the shares read
    // lists it, held or not (`memberTabs`).
    extra: (desk, machines) => (rosters && account
      ? sharedTabsFor(rosters.all(), { accountId: account.accountId, machineId: self(), machineIds: new Set([self(), ...machines.keys()]), consent: consent?.keys() ?? new Set(),
        memberTabs: shared?.memberTabs() ?? new Set() }, (id) => shared?.deskTab(id) ?? null, desk)
      : desk),
    known: () => accountKnown(),
    self,
    outside: () => new Set([...live().flatMap((s) => (s.guest ? [key({ machineId: self(), agentId: s.agentId })] : [])), ...guestsThere, ...theirTabsThere]),
    now,
  })

  /**
   * Whether the account's part of the directory can be told (directory.ts `account`): once the shares were read since
   * shared tabs came up here, and the account signed in here is known, which tells the rosters held here and those tabs
   * apart (`extra`); with no roster held and no tab of another account's listed, there is nothing to tell apart. Before,
   * the desk tab its Desktop shows another account's tab in cannot be told from one of its own (sharedDirectory.ts
   * `theirs`), so nothing is the account's: no other tab is listed or counted, no message crosses tabs and no key is
   * pressed (security review, 2026-12-11). Awake with shared tabs down (their files unreadable), never. Not running,
   * nothing of the account is read, and the tabs as read decide: the daemon runs this service before its first request
   * (services/messagesProcess.ts).
   */
  const accountKnown = (): boolean => {
    if (!shared) return mode === null
    const members = shared.memberTabs()
    return members !== null && (!!account || (!members.size && !rosters?.all().length))
  }
  /** The tabs read fresh for a key command; none while the account's part of them is not known (`accountKnown`), from
   *  which alone the account's harnesses are judged: refused as tabs that could not be read. */
  const keysRead = async (): Promise<Directory | null> => {
    const read = await directory.refresh()
    return accountKnown() ? read : null
  }

  const live = (): RegisteredSession[] => core.agents.live().filter((s) => s.engine !== ('terminal' as string))
  /** Where a harness's inbox is: its pane by route key (inbox.ts), so equal `%N` ids on two backends never share
   *  one. None while it has no pane. */
  const inboxPane = (session: RegisteredSession): string => session.runtimes.length ? terminalRouteKey(primaryRuntime(session)) : ''
  const localAgent = (agentId: string): RegisteredSession | undefined => live().find((s) => s.agentId === agentId)
  /** Whether this computer started the harness under that id for a guest (its session's `guest`): the guest's harness,
   *  never the account's, whatever tab of the account it is in; a tab both share carries its messages as before. */
  const guestHere = (agentId: string): boolean => !!localAgent(agentId)?.guest
  /** Whether its computer started a harness for a guest: this one by its session's `guest`, another of the account's as
   *  its last answer to `who` said. */
  const guestOf = (member: Member): boolean => (member.machineId === self() ? guestHere(member.agentId) : guestsThere.has(key(member)))
  /** Whether its computer said whether it started a harness for a guest: this one knows its own; another of the account's
   *  says it in an answer to `who` that names the harness, by its name or its guest mark (`learnNames`). Until it has,
   *  the harness could be a guest's, and is not the account's beyond the tabs it is in: it presses no keys, and its
   *  message crosses no tab (security review, 2026-12-11). */
  const heard = (member: Member): boolean => member.machineId === self() || who.has(key(member)) || guestsThere.has(key(member))
  /** Whether a computer judges by the account's rules: this one, or another whose last answer to `who` carried the
   *  account mark (`scopes`). An older computer marks none of its harnesses as a guest's or as in another account's tab,
   *  so any of them could be one: its harnesses' messages reach only the tabs they are in, as by its own rule, and they
   *  press no keys (security review, 2026-12-11). */
  const accountRules = (machineId: string): boolean => machineId === self() || computerScope(machineId) === 'account'
  /** Whether a harness's message may cross the account's tabs: heard from (`heard`), on a computer that judges by the
   *  account's rules (`accountRules`). */
  const crosses = (member: Member): boolean => heard(member) && accountRules(member.machineId)
  const machineName = (machineId: string): string => directory.machineName(machineId) ?? (machineId === self() ? hostname().replace(/\.local$/, '') : idStart(machineId))

  const mailbox: Mailbox = new Mailbox({
    store, inbox, now,
    agent: (agentId): MailboxAgent | null => {
      const session = localAgent(agentId)
      if (!session) return null
      // The hook delivers only to this conversation: a Codex sub-agent runs its hooks from its parent's pane, and
      // a pane number tmux gives out again is another's. A Claude Code sub-agent says so itself (`agent_id`).
      return { pane: inboxPane(session), session: session.sessionId ?? '', available: session.active && core.agents.terminalAvailable(agentId),
        engine: session.engine }
    },
    deliver: (agentId, text, deliveryId) => {
      core.turns.deliver(agentId, text, deliveryId)
      options.changed?.()
    },
    refused: (delivery) => { const v = verdict(delivery); return v && 'refused' in v ? v.refused : null },
    held: (delivery) => { const v = verdict(delivery); return v && 'held' in v ? v.held : null },
    forbidden: (delivery) => forbidden(delivery),
    // Off, no tab carries a message, whatever the tabs say: known without reading them.
    ready: () => directory.current() !== null || !directory.on(),
    asleep,
    text: (delivery, message) => {
      // More work from its starter: no tab, so no roster note, which would invite it to message its teammates.
      if (message.tabId === TOLD_TAB) return toldText(message)

      // The person's words, as they would type them: no header, as `harness reply` to a cloud harness sends them.
      if (message.tabId === REPLIED_TAB) return message.text
      const roster = rosterOf(delivery.agentId)
      const text = rendered(message, account?.accountId, message.file && received.path(message.id, message.file), fromTabOf(message, delivery.agentId))
      return roster && store.state.noted[delivery.agentId] !== roster.signature && !noteHeld(delivery.agentId) ? `${roster.text}\n\n${text}` : text
    },
    changed: (status, delivery) => localChanged(status, delivery),
    writable: () => options.changed?.(),
    // Idle as this computer's windows are told it (core/turns/activity.ts): its turn ended, or none is open and no work is
    // claimed. Unknown is not closed.
    turnClosed: async (agentId) => (await core.agents.activity([agentId]))[agentId] === 'idle',
    log: (line) => console.log(line),
  })

  /**
   * Why a local delivery may never be made, whatever the tabs say, or null. Before 2026-10-11 a harness and one it
   * started messaged each other with no tab on, logged under `started`; only a tab carries a message, so what an
   * older version left waiting there is never delivered, even to two that share a tab now. Asked before
   * the directory is read too: the hook takes what waits in a pane's inbox without asking, and a directory that
   * cannot be read (signed out, the backend down) would otherwise leave it there to be taken.
   */
  function forbidden(delivery: LocalDelivery): Why | null {
    const tab = store.entry(delivery.messageId)?.message.tabId
    // No code: only a release from before 2026-10-11 sent a message outside any tab.
    return tab !== undefined && outsideAnyTab(tab) ? { reason: 'it was sent outside any tab' } : null
  }

  /** When the tabs stopped carrying each local delivery (`messageId agentId`), while they do not. */
  const outsideSince = new Map<string, number>()

  /**
   * Whether a message from `from` reaches `to` (the spec's section 3), the one rule of every receiving path here: a tab
   * the two share, as before (with `account`, one that lists `from` under that account: another account's harness, as
   * its shared tab's roster says it, reaches only there); or both are harnesses of this account, in its own tabs, on its
   * own machines, whichever tabs those are. None while Agent Messages are off here.
   */
  function carried(from: Member, to: Member, account?: string): boolean {
    if (directory.shared(from, to, account)) return true
    const scope = directory.account()
    // A sender on another computer only once that computer said it is no guest's, by the account's rules (`crosses`); a
    // recipient here is known.
    return account === undefined && inAccount(scope, from) && inAccount(scope, to) && crosses(from)
  }

  /**
   * The account's own tabs that list a harness, by id (logTabs.ts `tabsOf`): one of the account's, the tabs it is in;
   * another account's, the tabs shared from here whose roster lists it. Without the last, a message from that harness
   * in a tab shared from here would be marked `from` that very tab in its log. Another account's tab is in nobody's (the
   * plan's call 5): a message there is logged as before.
   */
  function ownTabIds(member: Member): string[] {
    return (foreign(member) ? directory.tabsOf(member, member.accountId).filter((t) => t.id !== t.sharedTabId)
      : accountTabsOf(directory.account(), member)).map((t) => t.id)
  }

  /** The tabs a message is logged under here (logTabs.ts `logTabsFor`): each end's that is on this computer, marked
   *  where the other end is not in it. */
  const logTabs = (message: Message): LogTab[] =>
    logTabsFor({ from: message.from, to: message.to, here: (m) => m.machineId === self(), primary: message.tabId, tabsOf: ownTabIds })

  /** The tab a message came from, for its header, when its recipient here is not in it (the spec's section 3), as this
   *  computer's tabs say; none before they are read, when nothing says where the recipient is. */
  function fromTabOf(message: Message, agentId: string): FromTab | undefined {
    const read = directory.current()
    if (!read || directory.tabsOf({ machineId: self(), agentId }).some((t) => t.id === message.tabId)) return undefined
    return read.tabs.find((t) => t.id === message.tabId) ?? { name: '', named: false }
  }

  /**
   * Whether a local delivery may be made: null; held, given to no one, while no tab carries it (Agent Messages are
   * off here, or the recipient left every tab of the account, or another account's tab it shared with its sender:
   * `carried`), for HELD_OUTSIDE_MS; refused after that, or at once when it may never
   * be made. Only what may never be made is refused before the directory is read. A tab's switch turned off by a slip
   * of the mouse and on again a minute later failed the message waiting in it (owner, 2026-10-12): held, it goes on
   * once it is carried again.
   */
  function verdict(delivery: LocalDelivery): { refused: Why } | { held: Why } | null {
    const entry = store.entry(delivery.messageId)
    // No code: its status is in no history any more, so no other computer is told it.
    if (!entry) return { refused: { reason: 'the message is no longer kept' } }
    const never = forbidden(delivery)
    if (never) return { refused: never }
    // Told by its starter: no tab carries it, so the tabs say nothing. The switch, and who started it as this machine
    // records it, are looked at again at each look: turned off meanwhile, it is refused at once. Whether the harness
    // runs was asked as it was told; a harness away for a moment (a restart) waits as a teammate's message does.
    if (entry.message.tabId === TOLD_TAB) {
      const refusal = tellRefusal({ on: tellOn(), lineage, self: self(), live: () => true }, entry.message.from, delivery.agentId)
      // No code: a told message is kept on this computer alone. A computer that told it keeps no record of it, so no
      // other computer reads its status (`applyRemote` takes only that computer's own messages').
      return refusal ? { refused: { reason: lineOf(MESSAGE_LINES, refusal.kind) } } : null
    }

    // A program's reply for the person: the switch is looked at again at each look, as a tell's is.
    if (entry.message.tabId === REPLIED_TAB) return replyOn() ? null : { refused: { reason: 'programs-reply was turned off' } }
    if (!directory.current() && directory.on()) return null
    const key = `${delivery.messageId} ${delivery.agentId}`
    const recipient = { machineId: self(), agentId: delivery.agentId }
    // The rule its hand-over was taken by (`carried`), at each look: one that moved to another tab of the account is
    // still carried; none while Agent Messages are off here.
    if (carried(entry.message.from, recipient)) { outsideSince.delete(key); return null }
    const off = !directory.on()
    const since = outsideSince.get(key) ?? now()
    if (now() - since < HELD_OUTSIDE_MS) {
      outsideSince.set(key, since)
      return { held: why(off ? 'OFF_HELD' : 'NO_TAB_HELD') }
    }
    outsideSince.delete(key)
    return { refused: why(off ? 'OFF_ENDED' : 'NO_TAB_ENDED') }
  }

  function localChanged(status: DeliveryStatus, delivery: LocalDelivery): void {
    const full = { ...status, machineId: self() }
    if (status.state === 'delivered') {
      const roster = rosterOf(delivery.agentId)
      // The note rode with this message: the agent has it. A note held rode with none (`noteHeld`).
      if (roster && !noteHeld(delivery.agentId)) { store.state.noted[delivery.agentId] = roster.signature; withdrawNote(delivery.agentId) }
    }
    if (store.status(full)) {
      tellWindows(full.messageId)
      // Another machine's message: its sender hears of the change now, where it asked every 15 s (#5299).
      const entry = store.entry(full.messageId)
      if (entry && !sentBy(entry, self())) statusPush.changed(entry.message.from.machineId, full)
    }
    options.changed?.()
  }

  function tellWindows(id: string): void {
    answerWaits.get(id)?.()
    const entry = store.entry(id)
    if (!entry) return
    const tabIds = store.tabsOf(entry)
    core.clients.windows({ type: 'messages_changed', payload: {
      tabId: entry.message.tabId, messageId: id, at: entry.message.at,
      from: { machineId: entry.message.from.machineId, agentId: entry.message.from.agentId },
      to: entry.message.to.map((r) => {
        const status = entry.statuses.find((s) => s.machineId === r.machineId && s.agentId === r.agentId)
        return { machineId: r.machineId, agentId: r.agentId, state: status?.state ?? 'queued' }
      }),
      // A key command's keys: Desktop marks the pane they went into `⌨ <sender>` (agent_messages.dart `_markKeys`).
      ...(entry.message.keys ? { keys: entry.message.keys } : {}),
      // Every tab the entry is under here, where that is not its message's tab alone (the plan's call 1): Desktop counts
      // its traffic in each, so each of those tabs' open logs reads again.
      ...(tabIds.length === 1 && tabIds[0] === entry.message.tabId ? {} : { tabIds }),
    } })
  }

  // ── names and the roster note ────────────────────────────────────────────────────────────────────

  /** Whether a harness is another account's, in a tab shared with it: named by the tab's roster, and never asked about
   *  over this account's relay, which reaches only this account's machines. So is a roster's entry under this account on
   *  a machine the account does not list: only the roster says it is the account's, and as the account's it would take
   *  an unprefixed name among its own, matched as one of them (security review, 2026-12-11). */
  const foreign = (member: Member): boolean => member.accountId !== undefined
    && (member.accountId !== account?.accountId || !directory.ownMachine(member.machineId))

  /** A harness's name as its computer told it, '' while none has: this machine's registry (`session`, its harness
   *  here), another machine's word (`learnNames`), or for another account's harness, its tab's roster. */
  const toldName = (member: Member, session: RegisteredSession | undefined): string => (member.machineId === self()
    ? (session ? core.agents.displayName(session) : '') : foreign(member) ? member.name ?? '' : toldThere(member)?.name ?? '')
  /** What its computer last said of one of the account's harnesses on another computer: its answer now, else the last
   *  one kept (`lastTold`). */
  const toldThere = (member: Member): Told | undefined => who.get(key(member)) ?? lastTold.get(member.machineId)?.get(member.agentId)

  /** A teammate as the note and the roster show them: from this machine's registry, another machine's word, or for
   *  another account's harness, its tab's roster (sharedDirectory.ts, which takes out what could redraw a terminal).
   *  `name` is the name told, or the start of its id while none is; `told`, the name told alone. */
  function teammate(member: Member): Teammate & { member: Member; known: boolean; told: string } {
    if (member.machineId === self()) {
      const session = localAgent(member.agentId)
      const told = toldName(member, session)
      const branch = session?.cwd ? branches.get(session.cwd)?.branch : undefined
      return { member, known: !!session, told, name: told || idStart(member.agentId),
        engine: session?.engine ?? 'agent', machine: machineName(member.machineId), ...(session?.cwd ? { where: basename(session.cwd) } : {}), ...(branch ? { branch } : {}) }
    }
    const told = toldName(member, undefined)
    if (foreign(member)) {
      // Named by its tab's roster; where it works, by its machine's answer (`learnNames`), which names nothing.
      const { project, branch } = who.get(key(member)) ?? {}
      return { member, known: true, told, name: told || idStart(member.agentId), engine: member.engine || 'agent', machine: machineName(member.machineId),
        ...(project ? { where: project } : {}), ...(branch ? { branch } : {}) }
    }
    // Known once its computer answered for it; shown meanwhile as that computer last told it.
    const last = toldThere(member)
    return { member, known: who.has(key(member)), told, name: told || idStart(member.agentId), engine: last?.engine ?? 'agent', machine: machineName(member.machineId),
      ...(last?.project ? { where: last.project } : {}), ...(last?.branch ? { branch: last.branch } : {}) }
  }

  /**
   * Every harness's one name, `Name-xxxx` (accountNames.ts `nameAll`), by `${machineId}/${agentId}`. Made over the whole
   * directory as it is now, so that a harness reads the same in every command, list and error whoever asks, and over
   * `extra`, harnesses read for this request that the directory may have dropped since. Made once a request and once a
   * note pass, never once a teammate: the directory holds up to 24 tabs of 128 panes.
   */
  function namesOf(extra: readonly Member[]): Map<string, string> {
    const here = new Map(live().map((s) => [s.agentId, s]))
    const accounts = accountsIn(rosters?.all() ?? [])
    const entries = new Map<string, NameEntry>()
    for (const m of [...(directory.current()?.tabs ?? []).flatMap((t) => t.panes), ...extra]) {
      if (entries.has(key(m))) continue
      entries.set(key(m), { member: m, name: toldName(m, here.get(m.agentId)),
        ...(foreign(m) ? { account: accounts.get(m.accountId!)?.label || idStart(m.accountId!) } : {}) })
    }
    return nameAll([...entries.values()])
  }

  /** A harness's name told, as a bare name is matched (accountNames.ts `matchNamed`): in lower case, `harness` while none
   *  is told. */
  const bareName = (told: string): string => (plainName(told) || UNKNOWN_NAME).toLowerCase()
  /** Whether a harness is one of the account's own on another of its computers that has not told its name: that computer
   *  gave no answer to `who` since it came into the directory (`scopes`), or its answers did not name this one (`who`:
   *  one that joined a tab within the minute, or past the WHO_IDS asked for at once). Its name may be one another
   *  account's harness also has (accountNames.ts `matchNamed`; security review, 2026-12-11). */
  const unheard = (member: Member): boolean => !foreign(member) && member.machineId !== self() && directory.ownMachine(member.machineId)
    && (!scopes.has(member.machineId) || !who.has(key(member)))

  /**
   * Teammates by their one name (`names`, from `namesOf`), with `bare`, the name told in lower case, which `harness send`
   * also takes while only one harness has it (accountNames.ts `matchNamed`). `harness` and `marker` name a teammate in a
   * task marker (`tabNote`) as before `Name-xxxx`: markers already in GitHub issues name harnesses so, and the desktop
   * maps them back by the same rule. There a session's title is the name, and two can share one: another account's
   * harness takes its account's label where its title is also another account's, and a title still shared gets the start
   * of its id (`api (1a2b3c4d)`).
   */
  function distinct(me: Member, members: Member[], names: ReadonlyMap<string, string>): Array<ReturnType<typeof teammate> & { bare: string; harness: string; marker?: string }> {
    const mates = members.map(teammate)
    const accounts = accountsIn(rosters?.all() ?? [])
    const accountOf = (m: Member): string => (foreign(m) ? m.accountId! : '')
    const holders = new Map<string, Set<string>>()
    for (const [name, holder] of [[teammate(me).name, ''], ...mates.map((m) => [m.name, accountOf(m.member)])]) {
      holders.set(name.toLowerCase(), (holders.get(name.toLowerCase()) ?? new Set<string>()).add(holder))
    }
    const label = (m: Member): string => accounts.get(m.accountId!)?.label || idStart(m.accountId!)
    const said = mates.map((m) => (foreign(m.member) && holders.get(m.name.toLowerCase())!.size > 1 ? `${label(m.member)}/${m.name}` : m.name))
    const counts = new Map<string, number>()
    for (const name of [teammate(me).name, ...said]) counts.set(name.toLowerCase(), (counts.get(name.toLowerCase()) ?? 0) + 1)
    return mates.map((m, i) => {
      const named = foreign(m.member) ? accounts.get(m.member.accountId!) : undefined
      return { ...m, name: names.get(key(m.member))!, bare: bareName(m.told), ...(unheard(m.member) ? { unheard: true } : {}),
        harness: (counts.get(said[i].toLowerCase()) ?? 0) > 1 ? `${m.name} (${idStart(m.member.agentId)})` : m.name,
        // A shared tab's note names its account (`Bob's account`), as a message's header does.
        ...(foreign(m.member) ? { account: named?.name || idStart(m.member.accountId!), marker: named?.marker ?? markerLabel(idStart(m.member.accountId!)) } : {}) }
    })
  }

  /**
   * Ask other machines for their agents' names, those not known or too old: each machine at most once in WHO_MS,
   * answering or not, however many requests need its names, for at most WHO_IDS of them. A harness no answer names (one
   * stopped there) had its machine asked again at every send and key command that needed it (Review Focus 4). One of
   * this account's machines is asked for every harness of the account on it, the ones asked for first: asked for some
   * alone, the look at the notes asking for a stopped tabmate every tick would take its one ask of the minute, and a
   * harness of it in another tab would go unnamed. A caller that waits for names joins an ask of this account's machine
   * still under way. The notes are looked at again only when a name or a guest mark changed: looked at on every answer,
   * a teammate no machine can name asked again at once, without end. Over this account's relay, the answer also says
   * whether that machine judges by the account's rules (`scopes`), which of its harnesses it started for a guest
   * (`guestsThere`), and which work in another account's tab (`theirTabsThere`). True when it asked a machine or joined an
   * ask: a name may have changed, and a request that waited reads its names again.
   */
  async function learnNames(members: Member[], wait: boolean): Promise<boolean> {
    const byMachine = new Map<string, { agentIds: string[]; tab: string | null }>()
    const joined = new Set<Promise<void>>()
    const due = (m: Member): boolean => { const known = who.get(key(m)); return !known || now() - known.at >= WHO_MS }
    for (const m of members) {
      if (m.machineId === self() || !due(m)) continue
      // Another account's computer is never waited for: it may be away for hours, and its roster already names it.
      const theirs = foreign(m)
      if (now() - (asked.get(m.machineId) ?? -Infinity) < WHO_MS) {
        const flying = wait && !theirs ? asking.get(m.machineId) : undefined
        if (flying) joined.add(flying)
        continue
      }
      const tab = theirs ? tabOf(m.machineId) : null
      if (theirs && !tab) continue
      const ask = byMachine.get(m.machineId) ?? { agentIds: [], tab }
      if (ask.agentIds.length < WHO_IDS && !ask.agentIds.includes(m.agentId)) ask.agentIds.push(m.agentId)
      byMachine.set(m.machineId, ask)
    }
    for (const m of directory.account().members) {
      const ask = byMachine.get(m.machineId)
      if (ask && !ask.tab && ask.agentIds.length < WHO_IDS && due(m) && !ask.agentIds.includes(m.agentId)) ask.agentIds.push(m.agentId)
    }
    let learned = false
    const listed = byMachine.size ? listedMachines() : new Set<string>()
    const asks = [...byMachine].map(([machineId, { agentIds, tab }]) => ({ machineId, tab, asked: (async () => {
      asked.set(machineId, now())
      try {
        const payload = { action: 'who', agentIds }
        const answer = tab ? await askTab(tab, machineId, payload, 8_000) : await rpc(at(machineId), payload, 8_000)
        const agents = Array.isArray(answer.agents) ? (answer.agents as Record<string, unknown>[]).slice(0, WHO_IDS) : []
        if (!tab) {
          scopes.set(machineId, answer.accountScope === true ? 'account' : 'old')
          // A change of who the account reaches. An older machine marks none, and judges its own by its own rules.
          for (const [mark, there] of [['guest', guestsThere], ['theirTab', theirTabsThere]] as const) {
            const marked = new Set(agents.flatMap((a) => (a[mark] === true ? [a.agentId] : [])))
            for (const agentId of agentIds) {
              const k = key({ machineId, agentId })
              if (marked.has(agentId) === there.has(k)) continue
              if (marked.has(agentId)) there.add(k)
              else there.delete(k)
              learned = true
            }
          }
        }
        // Only the harnesses asked for, of any computer: one of this account's answering for others would name them here
        // before they are in a tab, and keep them named for the minute it is not asked again.
        const named = new Set<string>()
        for (const a of agents) {
          if (typeof a.agentId !== 'string' || typeof a.name !== 'string' || !agentIds.includes(a.agentId)) continue
          named.add(a.agentId)
          const before = tab ? who.get(`${machineId}/${a.agentId}`) : toldThere({ machineId, agentId: a.agentId })
          // Another computer's word, cleaned as shown text (`cleanText`) and its engine an engine's id alone (`cleanEngine`):
          // the note and `harness send` show them. Another account's only for where its harness works: its name and engine
          // are its roster's.
          const project = cleanText(a.project, 200) || undefined
          const branch = cleanText(a.branch, 200) || undefined
          const next = { name: tab ? '' : a.name, engine: tab ? '' : typeof a.engine === 'string' ? cleanEngine(a.engine) : 'agent', ...(project ? { project } : {}),
            ...(branch ? { branch } : {}), at: now() }
          // A branch alone is no reason to look at the notes again: it is left out of their signature (`rosterOf`).
          if (!before || before.name !== next.name || before.engine !== next.engine || before.project !== next.project) learned = true
          who.set(`${machineId}/${a.agentId}`, next)
          if (!tab && directory.ownMachine(machineId)) keepTold(machineId, a.agentId, next)
        }
        // A harness of the account its computer answers without, asked for, is no longer named there: stopped, or gone.
        if (!tab) {
          for (const agentId of agentIds) {
            if (named.has(agentId)) continue
            const dropped = who.delete(key({ machineId, agentId }))
            if (lastTold.get(machineId)?.delete(agentId) || dropped) learned = true
          }
        }
      } catch { /* that machine is away: its agents keep the names they had */ }
      // Its first answer or failure since this service started lets the notes it held go (`notesPump`). One that left the
      // directory while asked is not marked, and that ask is forgotten as `forgetLeft` forgets it: back, it is asked at
      // once. Only one listed when asked: one never listed (a sender not read yet) keeps its one ask a minute.
      if (!tab && listed.has(machineId) && !listedMachines().has(machineId)) asked.delete(machineId)
      else if (!tab && !answeredOnce.has(machineId)) { answeredOnce.add(machineId); learned = true }
    })() }))
    for (const { machineId, tab, asked: ask } of asks) {
      if (tab) continue
      asking.set(machineId, ask)
      void ask.then(() => { if (asking.get(machineId) === ask) asking.delete(machineId) })
    }
    // The notes are looked at once this account's machines answered, and again once other accounts' did.
    const settled = (tab: boolean) => Promise.all(asks.filter((a) => !!a.tab === tab).map((a) => a.asked)).then(() => { if (learned) { learned = false; notesPump() } })
    const own = settled(false)
    void settled(true)
    if (wait) await Promise.all([own, ...joined])
    return asks.length > 0 || joined.size > 0
  }

  /**
   * Asks for the names a request that names harnesses (`wanted`) needs, matched over `mates`, the names known, and waits
   * for them. A name that finds one harness by its whole `Name-xxxx`, or by the start of its agent id (6 characters or
   * more, as `matchNamed` takes it), which the directory lists whether or not its computer told a name, waits only for
   * that harness's computer, which also says whether it knows the account's rules (`scopes`). Any other name waits for
   * every computer of `all`, as before: a bare name is one harness's only while no other has it, and the start of a name
   * may be one not told yet. Waiting for all of them, one computer of the account that never answers made the first
   * send of each minute to any other wait its 8 s (tester, 2026-12-10). True when names may have changed meanwhile.
   */
  function learnNamesFor(wanted: readonly string[], mates: ReadonlyArray<{ member: Member; name: string; bare?: string; account?: string }>, all: Member[]): Promise<boolean> {
    const found: Member[] = []
    for (const name of wanted) {
      const lower = name.toLowerCase(), [one, ...more] = matchNamed(name, mates)
      if (!one || more.length || (one.name.toLowerCase() !== lower && !(lower.length >= 6 && one.member.agentId.toLowerCase().startsWith(lower)))) return learnNames(all, true)
      found.push(one.member)
    }
    const listed = new Set(all.map(key))
    return learnNames(found.filter((m) => listed.has(key(m))), true)
  }

  /** What another of this account's machines said of the account's rules in its last answer to `who`: 'unknown' while it
   *  gave none since it was last in the directory or this service started (away, or never asked). */
  function computerScope(machineId: string): 'account' | 'old' | 'unknown' {
    return scopes.get(machineId) ?? 'unknown'
  }

  /** The spec's older-computer line (section 10), in the one copy `harness keys` says it in. */
  function tooOld(machineId: string): string {
    return keysRefusal('TOO_OLD', { computer: machineName(machineId) })
  }

  /** Keeps what a computer of the account last told of one of its harnesses (`lastTold`): at most WHO_IDS a computer,
   *  the one told longest ago going first. */
  function keepTold(machineId: string, agentId: string, told: Told): void {
    const kept = lastTold.get(machineId) ?? new Map<string, Told>()
    kept.delete(agentId)
    kept.set(agentId, told)
    if (kept.size > WHO_IDS) kept.delete(kept.keys().next().value!)
    lastTold.set(machineId, kept)
  }

  /** What left the directory is forgotten at each change (the spec's Design, 1): the answers and marks of the
   *  harnesses no tab lists now, and the mark of a machine neither the account nor a tab lists, which may come back
   *  updated. A name told stays while the account lists its computer (`lastTold`). */
  function forgetLeft(): void {
    const read = directory.current()
    if (!read) return
    const listed = new Set(read.tabs.flatMap((t) => t.panes).map(key))
    for (const k of who.keys()) if (!listed.has(k)) who.delete(k)
    for (const there of [guestsThere, theirTabsThere]) for (const k of there) if (!listed.has(k)) there.delete(k)
    const machines = listedMachines()
    for (const machineId of scopes.keys()) if (!machines.has(machineId)) scopes.delete(machineId)
    // One back is asked at once: a note held for it waits for that ask alone (`noteHeld`), not the minute of the last.
    for (const machineId of answeredOnce) if (!machines.has(machineId)) { answeredOnce.delete(machineId); asked.delete(machineId) }
    for (const machineId of lastTold.keys()) if (!directory.ownMachine(machineId)) lastTold.delete(machineId)
    asks.keepOnly(machines)
    pushesTaken.keepOnly(machines)
  }

  /** The machines the directory lists: the account's, and every one a tab has a harness on. None while it is not read. */
  function listedMachines(): Set<string> {
    const read = directory.current()
    return new Set(read ? [...read.machines.keys(), ...read.tabs.flatMap((t) => t.panes.map((p) => p.machineId))] : [])
  }

  /** The note a local agent should have read, or null when it reaches no other harness, or Agent Messages are off here.
   *  Alone in its tabs, with others in the account, it is the count line alone (the leader, 2026-12-10). */
  function rosterOf(agentId: string, names?: ReadonlyMap<string, string>): { text: string; signature: string } | null {
    const me = { machineId: self(), agentId }
    const peers = directory.peers(me)
    const more = elsewhere(me, peers).length
    if (!peers.length) return more ? { text: `[Harness] ${moreLine(more)}`, signature: ALONE_SIGNATURE } : null
    const tabs = directory.tabsOf(me)
    // Each tabmate under the first of this harness's tabs it is in: one pass over the tabs, not one a tabmate.
    const first = new Map<string, number>()
    tabs.forEach((tab, i) => { for (const p of tab.panes) if (!first.has(key(p))) first.set(key(p), i) })
    const mates = distinct(me, peers, names ?? namesOf([me])).map((m) => ({ ...m, tab: first.get(key(m.member)) ?? 0 }))
    const about = tabNote(me, tabs, mates)
    const text = note(tabs, mates, about, more)
    // The signature, which decides whether the agent is given the note again, leaves the branches out: an agent switches
    // branches many times in a task, and each switch would otherwise put the whole note in every teammate's context
    // again. `harness send` alone prints the branches as they are now. It leaves the count out too (the spec's section
    // 8): a harness put in any tab of the account would otherwise give every harness of it its note again. Whether there
    // is a count line is in it, signed as one: the first harness in another tab is news, the next ones are not.
    const signed = note(tabs, about.sharedTabId ? mates.map(({ branch: _branch, ...mate }) => mate) : mates, about, Math.min(more, 1))
    return { text, signature: createHash('sha256').update(signed).digest('hex').slice(0, 12) }
  }

  /** The account's harnesses that share no tab with `me` (the spec's section 8); none for a harness not in the account,
   *  which reaches nobody outside its tabs (the plan's call 14). */
  function elsewhere(me: Member, peers: readonly Member[]): Member[] {
    const scope = directory.account()
    if (!inAccount(scope, me)) return []
    const near = new Set([key(me), ...peers.map(key)])
    return scope.members.filter((m) => !near.has(key(m)) && listable(m))
  }

  /** Whether the account's list and count may name a harness outside its tabmates' tabs: not one on a computer whose last
   *  answer to `who` carried no account mark. Such an older computer marks none of its harnesses as started for a guest,
   *  so any of them could be a guest's (security review, 2026-12-11). One not heard from yet is named as before: asking
   *  it only for the list would be a background ask a minute, for good, of a computer that never answers. Each is still
   *  reached by name as the rules allow (`reach`). */
  const listable = (m: Member): boolean => computerScope(m.machineId) !== 'old'

  /**
   * `harness send` alone's list (the spec's section 8): every harness `me` reaches, by tab, its own tabs first and then
   * the account's others, each harness once, under the first tab it is in. A tab `me` is not in lists only the account's
   * own harnesses (`scope.tabs` holds no other: the plan's call 11), none of an older computer's (`listable`). Given
   * only with the note's count line, which says the list has them: without it every harness `me` reaches is in its
   * note already.
   */
  function listOf(me: Member, reach: readonly Member[], names: ReadonlyMap<string, string>): string | null {
    if (!elsewhere(me, directory.peers(me)).length) return null
    const own = directory.tabsOf(me)
    const reached = new Set(reach.map(key))
    const listed = new Set([key(me)])
    const groups = [...own.map((tab) => ({ tab, mine: true })),
      ...directory.account().tabs.filter((tab) => !own.some((t) => t.id === tab.id)).map((tab) => ({ tab, mine: false }))].flatMap(({ tab, mine }) => {
      const members = tab.panes.filter((p) => reached.has(key(p)) && !listed.has(key(p)) && (mine || listable(p)))
      for (const p of members) listed.add(key(p))
      return members.length ? [{ tab: tabLabel(tab), mine, names: members.map((p) => names.get(key(p))!) }] : []
    })
    const tabs = directory.current()?.tabs ?? []
    return accountList(groups, { panes: tabs.reduce((n, t) => n + t.panes.length, 0), tabs: tabs.length })
  }

  /**
   * What a harness's note says of its tab: for a tab shared with other accounts its id, and its tasks' marker. A harness
   * in a shared tab is told of the first one; any other of its first tab. It names no leader, though an older backend or
   * roster may list one (#5165).
   */
  function tabNote(me: Member, tabs: DirectoryTab[], mates: ReturnType<typeof distinct>): TabNote {
    const tab = tabs.find((t) => t.sharedTabId) ?? tabs[0]
    const sharedTabId = tab.sharedTabId
    // An unshared tab's tasks carry the id it would get if shared (`tabKey`), so a task made before sharing stays the tab's.
    // Unknown until the account is (`signedInAs`), and the note then changes once.
    const tabKey = !sharedTabId && account ? sharedTabIdOf(account.accountId, tab.id) : undefined
    const label = account ? markerLabel(account.email) : undefined
    // Each harness by what the marker takes (final review I2): its name as said, made marker-safe, under its account's label.
    // Two harnesses of one account whose marker names are the same (titles that differ only in what a marker drops, or
    // that have no letter) would be one assignee, and the desktop would give the task to the first: each gets the start
    // of its id, where the marker name collides in the tab, not only where the display names do. This harness's own, as
    // before `Name-xxxx` (`distinct`): its title, with the start of its id where a teammate of its account has that title.
    const mine = teammate(me).name
    const yours = mates.some((m) => !foreign(m.member) && (m.told || idStart(m.member.agentId)).toLowerCase() === mine.toLowerCase()) ? `${mine} (${idStart(me.agentId)})` : mine
    const entries = label ? [{ account: label, display: yours, agentId: me.agentId, name: '', you: true },
      ...mates.map((m) => ({ account: m.marker ?? label, display: m.harness, agentId: m.member.agentId, name: m.name, you: false }))] : []
    const taken = new Map<string, number>()
    for (const e of entries) taken.set(`${e.account}/${markerName(e.display)}`, (taken.get(`${e.account}/${markerName(e.display)}`) ?? 0) + 1)
    const assignees = entries.map((e) => ({ name: e.name, marker: `${e.account}/${(taken.get(`${e.account}/${markerName(e.display)}`) ?? 0) > 1
      ? markerNameWithId(e.display, e.agentId) : markerName(e.display)}`, ...(e.you ? { you: true } : {}) }))
    // One only in other accounts' tabs reaches its tabs alone (the plan's call 14): its note says so.
    return { ...(sharedTabId ? { sharedTabId } : tabKey ? { tabKey } : {}), ...(label ? { account: label, assignees } : {}),
      ...(inAccount(directory.account(), me) ? {} : { outside: true }) }
  }

  /** A tab's tasks for a request or a note, only for a roster this computer holds: `gh` is never run for any other id. */
  function tasksOf(sharedTabId: string): Promise<TaskResult> {
    if (!/^[a-f0-9]{24}$/.test(sharedTabId) || !rosters?.current(sharedTabId)) return Promise.reject(new MessageError('NOT_SHARED'))
    return tasks(sharedTabId)
  }

  /** The tasks of one of this account's desk tabs, shared or not, by the key shared tabs use (sharedTabs `sharedTabIdOf`):
   *  `gh` runs for it without a roster, since the key is derived and nothing another account sent is in it. A tab of another
   *  account's shared tab is not on this desk, and is refused. */
  async function tasksOfTab(tabId: string): Promise<TaskResult> {
    const me = await signedInAs()
    const key = sharedTabIdOf(me.accountId, tabId)
    // A tab of another account's has its share id for id, which is never the key derived from this account.
    const onDesk = (): boolean => !!directory.current()?.tabs.some((t) => t.id === tabId && (!t.sharedTabId || t.sharedTabId === key))
    // The listing at hand answers for a tab it has; only a tab it lacks may be new, and asks the backend again.
    if (!onDesk()) await directory.refresh()
    const tab = onDesk()
    if (!tab) throw new MessageError('NOT_A_TAB')
    return tasks(key)
  }

  /** What `harness send` alone adds: its tab's tasks, or the reason they cannot be read now (no `gh`, signed out): the
   *  roster is still given whole. In a tab shared with other accounts, from its held roster; in any other, from the key
   *  the tab would be shared with. */
  async function tasksSection(me: Member): Promise<TaskResult | { error: string; detail: string } | null> {
    const tabs = directory.tabsOf(me)
    const tab = tabs.find((t) => t.sharedTabId) ?? tabs[0]
    if (!tab || mode !== 'awake') return null
    const sharedTabId = tab.sharedTabId
    // The roster and the messages are never held back for GitHub: gh may take 8 s a run and several runs a refresh, and the
    // client waits 30 s in all. A slow refresh goes on and fills the cache for the next look.
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<{ error: string; detail: string }>((resolve) => {
      timer = setTimeout(() => resolve({ error: 'LOADING', detail: 'still loading: ask again in a moment' }), TASKS_WAIT_MS)
      timer.unref?.()
    })
    return Promise.race([sharedTabId ? tasksOf(sharedTabId) : tasksOfTab(tab.id), late]).finally(() => clearTimeout(timer)).catch((error: unknown) => error instanceof MessageError
      ? { error: error.code, detail: error.message }
      : { error: 'TASKS_UNAVAILABLE', detail: 'The tasks could not be read right now.' })
  }

  /** Read again the branches of the folders here not read in WHO_MS: a read under way is waited for, not repeated. */
  function readBranches(cwds: readonly string[]): Promise<void> {
    return Promise.all([...new Set(cwds)].map((cwd) => {
      const known = branches.get(cwd)
      if (known && now() - known.at < WHO_MS) return known.read
      // The branch read before is kept until the new one is in.
      const entry: { at: number; read: Promise<void>; branch?: string } = { at: now(), read: Promise.resolve(), ...(known?.branch ? { branch: known.branch } : {}) }
      entry.read = project(cwd).then((found) => {
        if (found?.branch) entry.branch = found.branch
        else delete entry.branch
      }, () => { /* the folder cannot be read now: no branch is shown */ })
      branches.set(cwd, entry)
      return entry.read
    })).then(() => {})
  }

  const inSharedTab = (member: Member): boolean => directory.tabsOf(member).some((t) => !!t.sharedTabId)

  /** The branches of a harness here and its teammates here, for its note, when it is in a shared tab. */
  function branchesFor(me: Member): Promise<void> {
    if (!inSharedTab(me)) return Promise.resolve()
    const cwds = [me, ...directory.peers(me)].filter((m) => m.machineId === self()).map((m) => localAgent(m.agentId)?.cwd)
    return readBranches(cwds.filter((cwd): cwd is string => !!cwd))
  }

  /**
   * Another of the owner's machines started a harness here for one of its agents (`harness new --machine <this machine>`): kept
   * in this machine's record too, so the new harness's depth and this machine's limits count it. Only that machine records
   * its own starts: the starter's computer is the relay's record.
   */
  function started(payload: Record<string, unknown>, asker: Asker): Record<string, unknown> {
    const row = parseStarted(JSON.stringify(payload.row ?? null))
    if (!row || row.child.machineId !== self() || row.by.machineId === self()) throw new MessageError('INVALID_RECORD')
    fromAsker(row.by.machineId, asker)
    if (!core.agents.live().some((s) => s.agentId === row.child.agentId)) throw new MessageError('UNKNOWN_HARNESS')
    lineage.append(row)
    return { recorded: true }
  }

  /**
   * Another of the owner's machines says one of its agents stopped (#5693): kept in the starters file, which this
   * machine's cleanup watches. Nothing is closed here: only the cleanup asks the core to close, and only it knows which
   * harnesses the person typed into. The stopped agent's machine is the relay's record, so no machine can close what
   * another machine's agents started.
   */
  function starterStopped(payload: Record<string, unknown>, asker: Asker): Record<string, unknown> {
    const from = (payload.from ?? {}) as { machineId?: unknown; agentId?: unknown }
    const stop = starterStopOf({ machineId: from.machineId, agentId: from.agentId, at: payload.at })
    if (!stop || stop.machineId === self()) throw new MessageError('INVALID_RECORD')
    fromAsker(stop.machineId, asker)
    addStarterStop(core.dataDir, stop, now())
    return { heard: true }
  }

  /**
   * Which of the asked agents here that this machine's record says started harnesses on the asking machine have stopped
   * (#5693): that machine was off as they stopped, and asks once as its cleanup starts. Only those agents, so it learns
   * nothing of the rest. Stopped means the core keeps the agent's stopped row and holds no live one: one it does not
   * know, or a list that cannot be had, says nothing, as an unknown is never closed.
   */
  async function startersLive(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    const machineId = asker.machine?.machineId
    if (!machineId) notYours()
    if (!Array.isArray(payload.agentIds)) throw new MessageError('INVALID_RECORD')
    const ids = new Set(payload.agentIds.slice(0, STARTERS_LIVE_IDS).filter((id) => typeof id === 'string' && STARTER_ID.test(id)))
    const starters = new Set(lineage.latestLines()
      .filter((line) => line.by.machineId === self() && line.child.machineId === machineId && ids.has(line.by.agentId))
      .map((line) => line.by.agentId))
    if (starters.size === 0) return { stopped: [] }
    const rows = await within(ownAgents(true), OWN_AGENTS_MS) ?? []
    // A row in any other state runs, or is being restored: only an agent whose every row is stopped has stopped. Every
    // agent also keeps the record it resumes from among the stopped ones, and the list shows only that one until its
    // terminal is back: as the core starts, an agent it is restoring. The core's own rows (`live`) hold it from the start.
    const runs = new Set([...core.agents.live().map((s) => s.agentId), ...rows.filter((row) => row.status !== 'stopped').map((row) => row.id)])
    const kept = new Set(rows.filter((row) => row.status === 'stopped').map((row) => row.id))
    const stoppedAt = now()
    return { stopped: [...starters].filter((id) => kept.has(id) && !runs.has(id)).map((agentId) => ({ agentId, at: stoppedAt })) }
  }

  /** When each starter told, for the rate limit: the same 30 in 10 minutes a `harness send` sender has. */
  const toldAt = new Map<string, number[]>()

  /**
   * `harness tell` (tell.ts): more work for a harness here from the harness that started it. From a pane on this
   * machine the starter is the pane's harness, never what the request says; from another of the owner's machines,
   * over the relay, its computer is the relay's record and its harness that computer's word. Either way this machine's
   * own record must say that starter started it. Queued in the mailbox, which types it once the harness's composer is
   * free, or gives it at its next tool call while it works.
   */
  async function tell(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    let from: Member
    if (asker.local) {
      const pane = typeof payload.pane === 'string' ? payload.pane : ''
      const caller = PANE.test(pane) ? sessionForPaneId(live(), pane) : undefined
      if (!caller) throw new MessageError('tell_not_a_pane')
      from = { machineId: self(), agentId: caller.agentId }
    } else {
      const claimed = payload.from as Record<string, unknown> | null | undefined
      if (typeof claimed?.machineId !== 'string' || !claimed.machineId || typeof claimed.agentId !== 'string' || !claimed.agentId) {
        throw new MessageError('tell_no_from')
      }
      // This machine's own harnesses tell from their pane.
      if (claimed.machineId === self()) throw new MessageError('tell_from_pane')
      fromAsker(claimed.machineId, asker)
      from = { machineId: claimed.machineId, agentId: claimed.agentId }
    }
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : ''
    const text = typeof payload.text === 'string' ? payload.text : ''
    if (!agentId) throw new MessageError('tell_no_name')
    if (!text.trim()) throw new MessageError('tell_no_work')
    if (text.length > LIMITS.text) throw new MessageError('too_long', { count: LIMITS.text })
    const refusal = tellRefusal({ on: tellOn(), lineage, self: self(), live: (id) => !!localAgent(id) }, from, agentId)
    if (refusal) throw new MessageError(refusal.kind)
    const key = `${from.machineId}/${from.agentId}`
    const times = (toldAt.get(key) ?? []).filter((t) => now() - t < LIMITS.window)
    if (times.length >= LIMITS.perSender) throw new MessageError('tell_rate_limited', { count: LIMITS.perSender })
    if (store.state.local.filter((d) => d.state === 'queued').length >= LIMITS.waiting) {
      throw new MessageError('MAILBOX_FULL')
    }
    // Named as it was started: who started it is this machine's record, not the request's.
    const started = lineage.parentOf({ machineId: self(), agentId })!
    // From a pane here, this machine's name as the starter's CLI reads it (`machine-name`), as a start's header names it:
    // Agent Messages' directory knows names only while it is on, and without it this one was headed with the host's name
    // ("Macbooks-MacBook-Pro-5" for "Mac Auto", 2026-10-26). From another computer, that computer as this one knows it,
    // never as its request says: the directory's name, else the label the relay's record gives it.
    const said = typeof payload.machine === 'string' && payload.machine.trim() ? payload.machine.trim().slice(0, 200) : ''
    const machine = asker.local ? said || machineName(from.machineId)
      : directory.machineName(from.machineId) ?? (asker.machine?.label?.slice(0, 200) || machineName(from.machineId))
    const message: Message = {
      id: messageId(), tabId: TOLD_TAB, text, at: now(),
      to: [{ machineId: self(), agentId, name: started.child.name || agentId.slice(0, 8) }],
      from: { ...from, name: started.by.name || from.agentId.slice(0, 8), engine: started.by.engine || 'claude', machine },
    }
    toldAt.set(key, [...times, now()])
    store.record(message)
    store.status({ messageId: message.id, machineId: self(), agentId, state: 'queued', at: now() })
    mailbox.accept(message, agentId)
    // Asleep (Agent Messages off), the mailbox looks only while something waits: this does now.
    mailbox.resume()
    saveQuietly()
    const status = store.entry(message.id)?.statuses.find((s) => s.machineId === self() && s.agentId === agentId)
    const reason = shownReason(status)
    return { id: message.id, state: status?.state ?? 'queued', ...(reason ? { reason } : {}) }
  }

  /** When programs replied to harnesses here, for the rate limit: the same 30 in 10 minutes a `tell` has. */
  const repliedAt: number[] = []

  /**
   * `harness reply` to a harness in a pane here (replyLocal.ts), from a program acting for the person: a process of the
   * owner's on this machine, or another of the owner's machines over the relay. Only an idle harness, only with the
   * person's switch on; queued in the mailbox, which types it once the composer is free.
   */
  async function replyLocal(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : ''
    const text = typeof payload.text === 'string' ? payload.text : ''
    if (!agentId) throw new MessageError('reply_no_name')
    if (!text.trim()) throw new MessageError('reply_no_words')
    if (text.length > LIMITS.text) throw new MessageError('too_long', { count: LIMITS.text })
    const session = localAgent(agentId)
    // A core that cannot say: not known, so not idle.
    const activity = session ? (await core.agents.activity([agentId]).catch((): Record<string, ActivityState> => ({})))[agentId] ?? 'unknown' : 'unknown'
    const refusal = replyRefusal({ on: replyOn(), live: !!session, activity })
    if (refusal) throw new MessageError(refusal.kind)
    while (repliedAt.length && now() - repliedAt[0] >= LIMITS.window) repliedAt.shift()
    if (repliedAt.length >= LIMITS.perSender) throw new MessageError('reply_rate_limited', { count: LIMITS.perSender })
    if (store.state.local.filter((d) => d.state === 'queued').length >= LIMITS.waiting) {
      throw new MessageError('MAILBOX_FULL')
    }
    const machine = typeof payload.machine === 'string' && payload.machine.trim() ? payload.machine.trim().slice(0, 200) : machineName(self())
    const message: Message = {
      id: messageId(), tabId: REPLIED_TAB, text, at: now(),
      to: [{ machineId: self(), agentId, name: core.agents.displayName(session!) || agentId.slice(0, 8) }],
      from: { machineId: self(), agentId: PERSON_AGENT_ID, name: 'the person', engine: '', machine },
    }
    repliedAt.push(now())
    store.record(message)
    store.status({ messageId: message.id, machineId: self(), agentId, state: 'queued', at: now() })
    mailbox.accept(message, agentId)
    mailbox.resume()
    saveQuietly()
    const status = store.entry(message.id)?.statuses.find((s) => s.machineId === self() && s.agentId === agentId)
    const reason = shownReason(status)
    return { id: message.id, state: status?.state ?? 'queued', ...(reason ? { reason } : {}) }
  }

  function withdrawNote(agentId: string): void {
    const pending = store.state.notes[agentId]
    if (!pending) return
    inbox.withdraw(pending.pane, pending.key)
    delete store.state.notes[agentId]
    saveQuietly()
  }

  /** Whether a harness is one of the account's own on another of its computers, named by no answer yet, whose computer
   *  has neither answered nor failed an ask since this service started (`answeredOnce`). */
  const awaited = (member: Member): boolean => member.machineId !== self() && !foreign(member) && directory.ownMachine(member.machineId)
    && !toldName(member, undefined) && !answeredOnce.has(member.machineId)
  /** Whether a noted harness's new note is held, by the pump and by the message it would ride with: while it names a
   *  tabmate only by its placeholder (`harness-<id>`) because that tabmate's computer has not answered since this service
   *  started (`awaited`). After a restart, a computer still away gave every harness its note again with placeholders and
   *  id assignees (#5166). Its first answer or failed ask, within its ask's 8 s, looks at the notes again (`learnNames`),
   *  and the note then goes as it is. */
  const noteHeld = (agentId: string): boolean => store.state.noted[agentId] !== undefined
    && directory.peers({ machineId: self(), agentId }).some(awaited)

  /** Give each local agent the roster note it has not read: through its hook only, never typed. Off, take each back. */
  function notesPump(): void {
    if (!directory.current() && directory.on()) return
    const unknown: Member[] = []
    const alive = new Set(live().map((s) => s.agentId))
    // A note for a harness that is gone or stopped is withdrawn: its pane number may be another's next.
    for (const agentId of Object.keys(store.state.notes)) if (!alive.has(agentId)) withdrawNote(agentId)
    // Every harness with a note is in the directory this pass reads: one map names them all.
    const names = namesOf([])
    for (const session of live()) {
      const pending = store.state.notes[session.agentId]
      if (pending && inbox.claimed(pending.pane, pending.key)) {
        store.state.noted[session.agentId] = pending.signature
        delete store.state.notes[session.agentId]
        saveQuietly()
      }
      const roster = rosterOf(session.agentId, names)
      if (!roster) { withdrawNote(session.agentId); continue }
      // Read for the next look and for `harness send` alone: a branch never changes the note's signature.
      void branchesFor({ machineId: self(), agentId: session.agentId })
      // Only another machine can name its agents: a teammate here with no harness is stopped, and has no name to ask.
      unknown.push(...directory.peers({ machineId: self(), agentId: session.agentId }).filter((m) => m.machineId !== self() && !teammate(m).known))
      if (store.state.noted[session.agentId] === roster.signature) { withdrawNote(session.agentId); continue }
      const current = store.state.notes[session.agentId]
      const pane = inboxPane(session)
      if (current?.signature === roster.signature && current.pane === pane && inbox.waiting(current.pane, current.key)) continue
      if (noteHeld(session.agentId)) continue
      withdrawNote(session.agentId)
      const noteKey = `0note-${roster.signature}`
      try {
        inbox.put(pane, noteKey, { session: session.sessionId ?? '', text: roster.text })
        store.state.notes[session.agentId] = { pane, key: noteKey, signature: roster.signature }
        saveQuietly()
      } catch { /* the next look puts it */ }
    }
    if (unknown.length) void learnNames(unknown, false)
  }

  // ── sending ──────────────────────────────────────────────────────────────────────────────────────

  /** The harness in the pane a request from this machine names: the sender, whatever else the request says. */
  function paneHarness(payload: Record<string, unknown>): RegisteredSession {
    const pane = typeof payload.pane === 'string' ? payload.pane : ''
    if (!PANE.test(pane)) throw new MessageError('send_not_a_pane')
    // A bare `%N` is `$TMUX_PANE`, a tmux pane only (`sessionForPaneId`).
    const session = sessionForPaneId(live(), pane)
    if (!session) throw new MessageError('send_unknown_pane')
    return session
  }

  /**
   * Every harness `me` reaches (the spec's section 3), once each: the account's, when `me` is one of them, whatever tab
   * each is in; and its teammates in any tab it is in, as before, another account's harness in a shared tab among them.
   * One of this account's harnesses working in another account's tab reaches its teammates alone, in every tab it is in.
   */
  function reach(me: Member): Member[] {
    const scope = directory.account()
    const out = inAccount(scope, me) ? scope.members.filter((m) => key(m) !== key(me)) : []
    const reached = new Set(out.map(key))
    for (const peer of directory.peers(me)) if (!reached.has(key(peer))) { reached.add(key(peer)); out.push(peer) }
    return out
  }

  /** The tab a message from `me` to `to` is logged under (the plan's call 4): a tab the two share, else the first of the
   *  account's tabs `me` is in; null when neither carries it. */
  function messageTab(me: Member, to: Member): DirectoryTab | null {
    return directory.shared(me, to) ?? (carried(me, to) ? accountTabsOf(directory.account(), me)[0] ?? null : null)
  }

  /** The tabs read fresh for a request from this computer, once Agent Messages are on. */
  async function freshDirectory(): Promise<void> {
    // Off is the person's word, answered before the tabs are read: a backend that cannot be reached is not the reason.
    if (!directory.on()) throw new MessageError('MESSAGES_OFF')
    if (!await directory.refresh()) throw new MessageError('DIRECTORY_UNAVAILABLE')
  }

  /** The spec's line for a name no harness has (section 10). Not every name it could have meant: the account may hold
   *  3,072 harnesses, and `harness send` alone lists them. */
  const unknownRecipient = (name: string): MessageError => new MessageError('unknown_recipient', { name: shownPart(name) })

  /** The pane's harness and every harness it reaches, once Agent Messages are on and the tabs read. */
  async function caller(payload: Record<string, unknown>): Promise<{ session: RegisteredSession; me: Member; peers: Member[] }> {
    const session = paneHarness(payload)
    await freshDirectory()
    const me = { machineId: self(), agentId: session.agentId }
    return { session, me, peers: reach(me) }
  }

  /** `peers`, the harnesses `me` reaches, named for a request that names `wanted` (`learnNamesFor`): one map of names for
   *  the request, read again only when a name may have changed while it waited, and the teammates by it. */
  async function namedFor(me: Member, peers: Member[], wanted: readonly string[]): Promise<{ names: Map<string, string>; mates: ReturnType<typeof distinct> }> {
    const read = () => { const names = namesOf([me, ...peers]); return { names, mates: distinct(me, peers, names) } }
    const known = read()
    return await learnNamesFor(wanted, known.mates, peers) ? read() : known
  }

  /**
   * Who a message from a pane here goes to: the harnesses its names find over all it reaches (`reach`), and the tab the
   * first one's message is logged under (`messageTab`). Asked by `send`, and by a file's `file_begin` before it, so that
   * a file is refused for what its message would be before any of it is spooled. `text`: `send`'s, checked where it
   * always was, once the names are there; a file's first request has none yet. `failed`: which of them, for a message,
   * failed their last turn (`failedHere`).
   */
  async function address(payload: Record<string, unknown>, text?: string): Promise<{ session: RegisteredSession; me: Member; myName: string; recipients: Recipient[]; tab: DirectoryTab; failed: FailedTurn[] }> {
    const { session, me, peers } = await caller(payload)
    const names = recipientNames(payload)
    // Alone in the account's tabs, or in none: a name it gives can be no one's, and the person is the one who can change that.
    if (!peers.length) throw new MessageError('NO_TEAMMATES')
    if (!names.length) throw new MessageError('send_no_name')
    if (text !== undefined) {
      if (!text.trim()) throw new MessageError('send_no_text')
      if (text.length > LIMITS.text) throw new MessageError('too_long', { count: LIMITS.text })
    }
    const { names: called, mates } = await namedFor(me, peers, names)
    const recipients: Recipient[] = []
    for (const name of names) {
      const found = matchNamed(name, mates)
      if (!found.length) throw unknownRecipient(name)
      if (found.length > 1) throw ambiguousRecipient(name, found)
      if (!recipients.some((r) => r.machineId === found[0].member.machineId && r.agentId === found[0].member.agentId)) {
        recipients.push({ ...found[0].member, name: found[0].name })
      }
    }
    if (recipients.length > LIMITS.recipients) throw new MessageError('too_many_recipients', { count: LIMITS.recipients })
    const failed = text === undefined ? [] : await failedHere(recipients)
    // The first recipient's tab names the message's log. The directory and the setting can change while other
    // machines are asked for names, or this one for its agents: Agent Messages turned off, or the tab left, meanwhile
    // leaves none, and nothing is sent.
    const tab = messageTab(me, recipients[0])
    if (!tab && !directory.on()) throw new MessageError('messages_off_not_sent')
    if (!tab) throw new MessageError('not_in_tab_not_sent', { name: shownPart(recipients[0].name) })
    // A machine whose last `who` said nothing of the account's rules judges by its tab rule alone, and would refuse it:
    // the person is told to update it rather than see the message fail. In a tab the two share it goes, as before, and
    // a machine not heard from yet is away, so it waits as before (the spec's section 7).
    const older = recipients.find((r) => r.machineId !== self() && directory.ownMachine(r.machineId) && !directory.shared(me, r) && computerScope(r.machineId) === 'old')
    if (older) throw new MessageError('too_old_not_sent', { name: shownPart(machineName(older.machineId)) })
    return { session, me, myName: called.get(key(me))!, recipients, tab, failed }
  }

  /**
   * `harness show <Name-xxxx>` (agentClient/commands.ts `showCommand`), asked on this computer only: the harness of the
   * account a name is, and its computer, which the CLI then reads as `--machine` reads it, through that computer's own
   * owner check (the spec's section 5). Matched over every harness the directory lists, so that another account's, or one
   * on a computer the account does not list (an own harness working in another account's tab among them, the plan's call
   * 8), is refused as another account's rather than not found: `show` never leaves the account. A computer without the
   * account mark is named all the same: that read is today's `--machine`, which it already answers (section 7).
   */
  async function resolve(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const wanted = typeof payload.name === 'string' ? payload.name.trim() : ''
    // A blank name begins every name: it would be refused as any harness of the directory.
    if (!wanted) throw new MessageError('show_no_name')
    await freshDirectory()
    const read = () => {
      const listed = new Map<string, Member>()
      for (const m of [...directory.account().members, ...(directory.current()?.tabs ?? []).flatMap((t) => t.panes)]) if (!listed.has(key(m))) listed.set(key(m), m)
      const names = namesOf([])
      const here = new Map(live().map((s) => [s.agentId, s]))
      return [...listed.values()].map((member) => ({ member, name: names.get(key(member))!,
        bare: bareName(toldName(member, here.get(member.agentId))), ...(foreign(member) ? { account: member.accountId } : {}), ...(unheard(member) ? { unheard: true } : {}) }))
    }
    const known = read()
    const learned = await learnNamesFor([wanted], known, directory.account().members)
    // Read once the names are in: the tabs may have changed while other computers were asked, and Agent Messages turned
    // off meanwhile leave no harness the account's, each of which would read as another account's. So does an account not
    // known yet (`accountKnown`): that is the tabs not read, which no name changes, and no refusal of the name.
    if (!directory.on()) throw new MessageError('MESSAGES_OFF')
    if (!accountKnown()) throw new MessageError('DIRECTORY_UNAVAILABLE')
    const scope = directory.account()
    const found = matchNamed(wanted, learned ? read() : known)
    if (!found.length) throw unknownRecipient(wanted)
    if (found.length > 1) throw ambiguousRecipient(wanted, found)
    const [{ member, name }] = found
    if (!inAccount(scope, member)) throw keysError('OTHER_ACCOUNT', { name })
    core.count?.('agent_messages_show_by_name')
    return { machineId: member.machineId, agentId: member.agentId, name, machine: machineName(member.machineId) }
  }

  async function send(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const names = recipientNames(payload)
    const text = typeof payload.text === 'string' ? payload.text : ''
    const started = now()
    // No recipient and no text: who is here, the rules, and this agent's last messages. An agent whose context
    // was compacted asks this to learn again what it was told: seen on a real team, one rebuilt it from its team
    // history in five commands.
    if (!names.length && !text) {
      const { session, me, peers } = await caller(payload)
      // Every harness it reaches is asked for, but only its tabmates' computers, which its note names, are waited for, as
      // before the account's reach: one computer of the account that never answers would hold the list its 8 s.
      void learnNames(peers, false)
      await learnNames(directory.peers(me), true)
      await branchesFor(me)
      // One map of names for the note and the list, made once its tabmates' computers were asked.
      const names = namesOf([me, ...peers])
      const list = listOf(me, peers, names)
      const roster = `${rosterOf(session.agentId, names)?.text ?? NOBODY_TEXT}${list ? `\n\n${list}` : ''}`
      const section = await tasksSection(me)
      return { roster, recent: recentFor(me), ...(section ? { tasks: section } : {}) }
    }
    const id = messageId()
    // The file the CLI streamed in first (`file_begin`, `file_chunk`) becomes this message's copy before anything else is
    // looked at: that proves it this pane's and whole, so that any refusal after deletes it, while one another pane
    // named is refused and left to that pane. A transfer that is none is refused too: the text never goes without its file.
    const file = payload.transfer === undefined ? undefined
      : spool.seal(typeof payload.transfer === 'string' ? payload.transfer : '', paneHarness(payload).agentId, id)
    if (file) sealing.add(id)
    failedTurns.set(id, new Map())
    try {
      return await sendMessage(id, payload, text, started, file)
    } catch (error) {
      if (file) spool.drop(id)
      throw error
    } finally {
      sealing.delete(id)
      failedTurns.delete(id)
    }
  }

  /** The ask of the agents' list under way, which all that look meanwhile share: one at a time, however many messages come. */
  let listing: Promise<OwnAgent[] | null> | null = null

  /**
   * The harnesses here among a message's receivers whose last turn failed, and why where their engine wrote it (#6228).
   * Looked up before the message is taken, as its text starts their next turn. Whether is the agents' list's word, asked
   * now: the agents this process holds don't carry it. Why is their conversation's. A list that can't be read names none.
   */
  async function failedHere(to: readonly Member[]): Promise<FailedTurn[]> {
    const here = new Set(to.filter((r) => r.machineId === self()).map((r) => r.agentId))
    if (!here.size) return []
    const failed = new Map<string, FailedTurn>()
    const look = async (): Promise<void> => {
      const rows = await (listing ??= within(ownAgents(false), LAST_TURNS_MS).finally(() => { listing = null }))
      await Promise.all((rows ?? []).filter((row) => row.lastTurn === 'failed' && here.has(row.id)).map(async ({ id, sessionId }) => {
        const session = localAgent(id)
        if (!session) return
        const { engine, transcriptPath } = session
        failed.set(id, { agentId: id, engine })
        // The list may name a later conversation than the one held here, whose lines say nothing of that turn.
        if ((engine !== 'claude' && engine !== 'codex') || session.sessionId !== sessionId || !transcriptPath) return
        const reason = failedAs(engine, await tailOf(transcriptPath).catch(() => []))?.reason
        if (reason) failed.set(id, { agentId: id, engine, reason })
      }))
    }
    await within(look(), LAST_TURNS_MS)
    return [...failed.values()]
  }

  /** The receivers whose last turn failed, each with why in this computer's words, by message id while its `send` runs: said in
   *  its answer and kept nowhere else. */
  const failedTurns = new Map<string, Map<string, string | undefined>>()

  /** Takes what [machineId] said of the last turns of its harnesses among a message's receivers: codes, never words. */
  function heardFailed(message: Message, machineId: string, said: unknown): void {
    for (const each of Array.isArray(said) ? (said as (Partial<FailedTurn> | null)[]).slice(0, LIMITS.recipients) : []) {
      const receiver = message.to.find((r) => r.machineId === machineId && r.agentId === each?.agentId)
      if (receiver) failedTurns.get(message.id)?.set(key(receiver), failedReason(each?.engine, each?.reason))
    }
  }

  /** A message from a pane here, with its file when it has one (the spool's copy `id`): checked, recorded, delivered to
   *  this machine's recipients and handed to the others' machines. */
  async function sendMessage(id: string, payload: Record<string, unknown>, text: string, started: number, file?: FileHeader): Promise<Record<string, unknown>> {
    const { session, me, myName, recipients, tab, failed } = await address(payload, text)
    const times = (sent.get(session.agentId) ?? []).filter((t) => now() - t < LIMITS.window)
    if (times.length >= LIMITS.perSender) {
      core.clients.windows({ type: 'messages_changed', payload: { limited: { machineId: self(), agentId: session.agentId } } })
      throw new MessageError('send_rate_limited', { count: LIMITS.perSender })
    }
    if (store.state.local.filter((d) => d.state === 'queued').length >= LIMITS.waiting) {
      throw new MessageError('mailbox_full_here')
    }
    const message: Message = {
      id, tabId: tab.id, to: recipients, text, at: now(), ...(payload.fyi === true ? { fyi: true as const } : {}),
      from: { ...me, name: myName, engine: session.engine, machine: machineName(self()) }, ...(file ? { file } : {}),
    }
    heardFailed(message, self(), failed)
    // How each other machine is reached, decided now and kept with its hand-over: another account's machine only
    // through a shared tab whose roster carries the message, in one frame, within the tab's limit.
    const ways = new Map<string, string | undefined>()
    for (const machineId of new Set(recipients.filter((r) => r.machineId !== self()).map((r) => r.machineId))) {
      const way = route(machineId, message)
      if (way === null || way === 'relay') { ways.set(machineId, undefined); continue }
      const roster = way.tab ? rosters?.current(way.tab)?.roster : undefined
      if (!roster || !carries(roster, message, machineId, account!.accountId)) {
        throw new MessageError('not_in_tab_not_sent', { name: shownPart(recipients.find((r) => r.machineId === machineId)!.name) })
      }
      // A file's message goes in its `file_begin` too, the larger of its two frames.
      if (!fitsRequest({ action: file ? 'file_begin' : 'deliver', message: wireMessage(message, roster) })) {
        throw new MessageError('too_large_not_sent')
      }
      ways.set(machineId, roster.sharedTabId)
    }
    const tabs = new Set([...ways.values()].filter((sharedTabId): sharedTabId is string => !!sharedTabId))
    for (const sharedTabId of tabs) {
      if (tabSent.room(sharedTabId, LIMITS.perTab, LIMITS.window, now())) continue
      core.clients.windows({ type: 'messages_changed', payload: { limited: { machineId: self(), agentId: session.agentId, sharedTabId } } })
      throw new MessageError('tab_rate_limited', { count: LIMITS.perTab })
    }
    const budget = `${session.agentId} ${tab.id}`
    if (file) checkFileBudget(budget, file.size)
    const here = recipients.filter((r) => r.machineId === self())
    // This machine's recipients share one copy in the received folder, checked as a file from another machine is. Where
    // only files still waiting fill it, they fail, and the message still goes to the other machines.
    let full = false
    if (file && here.length) {
      try { received.copyIn(id, file, spool.path(id)!, fileMessage, now()) } catch (error) {
        if (!(error instanceof MessageError && error.code === 'RECEIVED_FULL')) throw error
        full = true
      }
    }
    sent.set(session.agentId, [...times, now()])
    for (const sharedTabId of tabs) tabSent.take(sharedTabId, LIMITS.perTab, LIMITS.window, now())
    if (file) fileBudget.take(budget, fileCost(file.size), LIMITS.fileBudget, LIMITS.window, now())
    store.record(message, logTabs(message))
    // Once a message, whatever else it does: a recipient in no tab with its sender is what the account's reach added.
    if (recipients.some((r) => !directory.shared(me, r))) core.count?.('agent_messages_sent_across_tabs')
    for (const r of recipients) store.status({ messageId: id, machineId: r.machineId, agentId: r.agentId, state: 'queued', at: now() })
    for (const r of here) {
      if (full) store.status({ messageId: id, machineId: r.machineId, agentId: r.agentId, state: 'failed', code: 'RECEIVED_FULL', ...ownReason(FILE_REASONS.RECEIVED_FULL), at: now() })
      else mailbox.accept(message, r.agentId)
    }
    for (const [machineId, sharedTabId] of ways) {
      const outgoing = { messageId: id, machineId, nextTryAt: now(), tries: 0, ...(sharedTabId ? { sharedTabId } : {}) }
      // A file message's hand-overs are kept apart (store.ts): from the outbox, its text would go without its file.
      if (file) store.state.fileOutbox.push({ ...outgoing, file })
      else store.state.outbox.push(outgoing)
    }
    if (file) {
      // The spool's copy is only for the other machines, which are pushed it.
      if (!ways.size) spool.drop(id)
      console.log(fileLog({ kind: 'spooled', bytes: file.size, machines: ways.size + (here.length ? 1 : 0) }))
    }
    saveQuietly()
    await handOver(id)
    tellWindows(id)
    // Each recipient's state and why, once each has said its first word (`firstWords`); news at once, as it has its reason.
    if (!message.fyi) await firstWords(id, started + SEND_BUDGET_MS)
    const statuses = store.entry(id)?.statuses ?? []
    const lastTurns = failedTurns.get(id)
    return {
      id, tab: tab.name,
      recipients: recipients.map((r) => {
        const status = statuses.find((s) => s.machineId === r.machineId && s.agentId === r.agentId)
        const reason = shownReason(status), lastTurnReason = lastTurns?.get(key(r))
        return { name: r.name, state: status?.state ?? 'queued', ...(status?.via ? { via: status.via } : {}), ...(reason ? { reason } : {}),
          ...(status?.code ? { code: status.code } : {}),
          ...(lastTurns?.has(key(r)) ? { lastTurn: 'failed', ...(lastTurnReason ? { lastTurnReason } : {}) } : {}) }
      }),
      ...(text.length > LONG_TEXT ? { advice: longAdvice(text.length) } : {}),
    }
  }

  /** The sends waiting for their recipients' first words, by message id (`firstWords`): each heard as its message's
   *  statuses change (`tellWindows`). One a send under way, each for answerWaitMs at most. */
  const answerWaits = new Map<string, () => void>()

  /**
   * Waits until each recipient of a message just handed over has said its first word, or answerWaitMs in all, never past
   * [until], the send's budget (#5747): delivered or failed, or why it waits, from this computer's mailbox or the push of
   * the computer it waits on. Heard as its statuses change, never polled; its timer and its hearing go as it ends.
   */
  function firstWords(id: string, until: number): Promise<void> {
    const told = (): boolean => {
      const entry = store.entry(id)
      return !entry || entry.message.to.every((r) => {
        const status = entry.statuses.find((s) => s.machineId === r.machineId && s.agentId === r.agentId)
        return !!status && (status.state !== 'queued' || !!status.code || !!status.reason)
      })
    }
    const waitMs = Math.min(answerWaitMs, until - now())
    if (waitMs <= 0 || told()) return Promise.resolve()
    return new Promise((done) => {
      const end = (): void => {
        clearTimeout(timer)
        answerWaits.delete(id)
        done()
      }
      const timer = setTimeout(end, waitMs)
      timer.unref?.()
      answerWaits.set(id, () => { if (told()) end() })
    })
  }

  /** Refuses a file over its harness's budget in the message's tab (call 7), saying when it fits: at `file_begin`, and
   *  at `send` again, since two files begun together may each fit alone. */
  function checkFileBudget(key: string, size: number): void {
    const at = fileBudget.freeAt(key, fileCost(size), LIMITS.fileBudget, LIMITS.window, now())
    if (at === null) return
    throw new MessageError('file_budget', { count: LIMITS.fileBudget / MiB, wait: Math.ceil((at - now()) / 60_000) })
  }

  /**
   * The first request of `harness send --file` (command.ts): the file's name, size and SHA-256, never a path, checked
   * against what its message will be (its pane, recipients and tab), the harness's budget there and the spool's room;
   * then a transfer its chunks are written to.
   */
  async function fileBegin(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { session, tab } = await address(payload)
    if (typeof payload.size === 'number' && payload.size > LIMITS.fileBytes) throw new MessageError('file_too_large', { count: LIMITS.fileBytes / MiB })
    const header = parseFileHeader({ name: payload.name, size: payload.size, sha256: payload.sha256 })
    if (!header) throw new MessageError('invalid_file_not_sent')
    checkFileBudget(`${session.agentId} ${tab.id}`, header.size)
    return { transfer: spool.open(session.agentId, header, now()) }
  }

  /** The next chunk of a file `file_begin` opened, from the same pane: written to the spool in order (fileSpool.ts). */
  function fileChunk(payload: Record<string, unknown>): Record<string, unknown> {
    const session = paneHarness(payload)
    const data = Buffer.from(typeof payload.data === 'string' ? payload.data : '', 'base64')
    spool.write(typeof payload.transfer === 'string' ? payload.transfer : '', session.agentId, typeof payload.index === 'number' ? payload.index : -1, data, now())
    return { ok: true }
  }

  /**
   * What `harness send` alone gives an agent besides the roster: every message still waiting for it, which it has
   * now read, then its last few. An agent whose engine started before Agent Messages never runs the hook and, always
   * working, is never typed to: it read its messages this way, but only the last five, each still "queued", and a
   * restart would have given it all of them again (a Codex lead, 2026-10-12).
   */
  function recentFor(me: Member, count = 5): Array<Record<string, unknown>> {
    const mine = (m: Member) => m.machineId === me.machineId && m.agentId === me.agentId
    // A key command is no message: the sender's keys are the windows' to show, not words for an agent to read again.
    const involving = store.state.history.filter((e) => !e.message.keys && (mine(e.message.from) || e.message.to.some(mine)))
    const waiting = involving.filter((e) => !mine(e.message.from) && e.statuses.find((s) => mine(s))?.state === 'queued').slice(-UNREAD_MAX)
    const read = new Set(mailbox.read(me.agentId, waiting.map((e) => e.message.id)))
    const shown = [...new Set([...waiting, ...involving.slice(-count)])].sort((a, b) => a.message.at - b.message.at)
    return shown.map((e) => {
      const sent = mine(e.message.from)
      const status = sent ? e.statuses.find((s) => s.state !== 'delivered') ?? e.statuses[0] : e.statuses.find((s) => mine(s))
      // A file sent to it: where its copy is here, as a delivery's last line says. One that failed here has no copy.
      const file = !sent && e.message.file && status?.state !== 'failed' ? `\n${fileLine(received.path(e.message.id, e.message.file), e.message.file.size)}` : ''
      return { id: e.message.id, at: e.message.at, ...(sent ? { to: e.message.to.map((r) => r.name) } : { from: e.message.from.name }),
        text: `${e.message.text}${file}`, state: read.has(e.message.id) ? 'delivered' : status?.state ?? 'queued', ...(read.has(e.message.id) ? { unread: true } : {}) }
    })
  }

  // ── routes ───────────────────────────────────────────────────────────────────────────────────────

  /** The held tabs that list a harness of another account's on a machine; none for a machine of this account's, which a
   *  roster of another account's may list under its own (sharedDirectory.ts takes it out the same way). */
  function tabsWith(machineId: string): Roster[] {
    const mine = account?.accountId
    if (!mine || directory.ownMachine(machineId)) return []
    return (rosters?.all() ?? []).filter((r) => r.harnesses.some((h) => h.machineId === machineId && h.accountId !== mine))
  }
  const tabOf = (machineId: string): string | null => tabsWith(machineId)[0]?.sharedTabId ?? null

  /**
   * How a message reaches another machine: `'relay'`, this account's paired relay, as before shared tabs; `{ tab }`, the
   * shared tab whose relay carries it to another account's machine (one whose roster carries the message, when one
   * does), or `{ tab: null }` for another account's machine no held tab lists any more; null while it cannot be told
   * (the directory not read yet). `stored`: the tab chosen when it was sent, which stands. A message queued for another
   * account's harness before routes were kept (step 1b's B1) went to this account's relay, which only ever answered
   * that the machine was not paired, and was tried again for good: it goes through its tab now (review of B1).
   */
  function route(machineId: string, message: Message, stored?: string): 'relay' | { tab: string | null } | null {
    // Which machines are this account's is the directory's word: unread, nothing is decided, and nothing is sent.
    if (!directory.current()) return null
    // One of this account's machines goes over its own relay, whatever route was kept: a roster of another account's
    // listing it cannot pin it to a tab.
    if (directory.ownMachine(machineId)) return 'relay'
    if (stored) return { tab: stored }
    const held = rosters?.all() ?? []
    if (held.length && !account) return null
    const tabs = tabsWith(machineId)
    if (tabs.length) return { tab: (tabs.find((r) => carries(r, message, machineId, account!.accountId)) ?? tabs[0]).sharedTabId }
    // Not one of the account's machines, nor in a held tab: another account's machine that left, or one a message was
    // queued for before routes were kept. Held, then failed, never tried for good over this account's relay.
    return { tab: null }
  }

  /** An Agent Messages request to another account's machine through a shared tab (sharedTabs.ts `request`): its answer;
   *  its refusal as a RefusedError, told by its code alone in this computer's words, as its own are another account's
   *  (#5378); a MessageError when it could not be asked. */
  async function askTab(sharedTabId: string, machineId: string, payload: Record<string, unknown>, timeoutMs: number): Promise<Record<string, unknown>> {
    if (!shared) throw new MessageError('shared_tabs_not_running')
    const answer = await shared.request(sharedTabId, machineId, payload, timeoutMs)
    if (answer.error !== undefined) {
      const code = statusCode(answer.error) ?? 'REFUSED'
      throw new RefusedError(kindOfCode(code), { code })
    }
    return answer
  }

  let missedTabAt = -Infinity
  /** An answer within `ms`, or null: a machine that did not answer, or refused, is not waited for longer. */
  async function within<T>(asking: Promise<T>, ms: number): Promise<T | null> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const late = new Promise<null>((done) => { timer = setTimeout(() => done(null), ms); timer.unref?.() })
    return Promise.race([asking.catch(() => null), late]).finally(() => clearTimeout(timer))
  }

  /**
   * Each harness of a held tab with its repo and branch, asked of its machine as a tab's note does (`who`). A machine is
   * asked only for the roster's harnesses on it, and only the answers for those are kept, so People never names more than
   * `who` already does; a machine that does not answer within WHO_WAIT_MS is left out, not waited for.
   */
  async function sharedWho(sharedTabId: string): Promise<Record<string, unknown>> {
    const roster = rosters?.current(sharedTabId)?.roster
    if (!roster) throw new MessageError('no_shared_tab_with_id')
    const me = await signedInAs()
    const byMachine = new Map<string, string[]>()
    for (const h of roster.harnesses) byMachine.set(h.machineId, [...(byMachine.get(h.machineId) ?? []), h.agentId])
    const answers = await Promise.all([...byMachine].map(async ([machineId, agentIds]) => {
      const payload = { action: 'who', agentIds }
      const own = roster.harnesses.some((h) => h.machineId === machineId && h.accountId === me.accountId)
      const asking = machineId === self() ? whoAre(payload, undefined, false) : own ? rpc(at(machineId), payload, WHO_WAIT_MS) : askTab(sharedTabId, machineId, payload, WHO_WAIT_MS)
      const answer = await within(asking, WHO_WAIT_MS)
      const agents = Array.isArray(answer?.agents) ? answer.agents as Record<string, unknown>[] : []
      return agents.filter((a) => typeof a.agentId === 'string' && agentIds.includes(a.agentId)).map((a) => ({ machineId, agentId: a.agentId as string,
        ...(typeof a.project === 'string' ? { project: cleanText(a.project, 120) } : {}), ...(typeof a.branch === 'string' ? { branch: cleanText(a.branch, 200) } : {}) }))
    }))
    return { harnesses: answers.flat() }
  }

  /** The name of the account another account's machine is in, as the rosters held here name it (`Bob`). */
  function accountName(machineId: string): string {
    const all = rosters?.all() ?? []
    const accountId = all.flatMap((r) => r.harnesses).find((h) => h.machineId === machineId && h.accountId !== account?.accountId)?.accountId
    return (accountId && accountsIn(all).get(accountId)?.name) || 'Its owner'
  }

  /** Why a hand-over through a shared tab waits, as the person reads it: one sentence or more, ending in one full stop. */
  function tabReason(error: unknown, sharedTabId: string, machineId: string): string {
    // Another account's refusal is said by its code (#5378). A code in HANDED_LATER is said in this computer's line that
    // says it goes again by itself. Any other code is said in the general line: its own may say "Nothing was sent." or
    // "Try again in a moment.", which this hand-over, going again by itself, contradicts.
    if (error instanceof RefusedError) {
      const later = Object.hasOwn(HANDED_LATER, error.code) ? HANDED_LATER[error.code as keyof typeof HANDED_LATER] : undefined
      const line = later ? lineOf(MESSAGE_LINES, later) : `${lineOf(MESSAGE_LINES, 'REFUSED')} It is handed over again later.`
      return `${accountName(machineId)}'s computer did not take it: ${line}`
    }
    if (error instanceof MessageError && error.code === 'RELAY_TAKEN') {
      const roster = rosters?.current(sharedTabId)?.roster
      const owner = (roster && accountsIn([roster]).get(roster.owner.accountId)?.name) || 'The shared'
      return `${owner}'s tab is connected elsewhere on this computer: it is handed over once this computer has the tab again.`
    }
    return `${accountName(machineId)}'s computer is away: handed over once it is back.`
  }

  /** Sets the status of a message's recipients on machineId, its reason this computer's own words. */
  function setStatuses(entry: Entry, machineId: string, { reason, ...status }: Pick<DeliveryStatus, 'state' | 'reason' | 'code'>): void {
    for (const r of entry.message.to.filter((r) => r.machineId === machineId)) {
      if (store.status({ messageId: entry.message.id, machineId, agentId: r.agentId, ...status, ...ownReason(reason), at: now() })) tellWindows(entry.message.id)
    }
  }

  /** Fails a message's recipients on machineId that still wait, and no other: a push may have said one was delivered
   *  while a lost `deliver` answer kept the message in the outbox, and a final state is never replaced by its sender's
   *  guess (the plan's decision 5). True when one changed: the caller tells the windows, once for the message. Its reason
   *  is this computer's own words. */
  function failQueued(entry: Entry, machineId: string, { reason, code }: Pick<DeliveryStatus, 'reason' | 'code'>): boolean {
    let changed = false
    for (const r of entry.message.to.filter((r) => r.machineId === machineId)) {
      const prior = entry.statuses.find((s) => s.machineId === machineId && s.agentId === r.agentId)
      if (prior && prior.state !== 'queued') continue
      if (store.status({ messageId: entry.message.id, machineId, agentId: r.agentId, state: 'failed', ...(code ? { code } : {}), ...ownReason(reason), at: now() })) changed = true
    }
    return changed
  }

  /**
   * The shared tab's roster, as this computer holds it, when it still carries a hand-over to another account's machine,
   * which may then go now: its frame names only that roster's harnesses (`wireMessage`). One it no longer carries waits
   * HELD_OUTSIDE_MS, as a delivery here does when its tab stops carrying it (`verdict`), and then fails NOT_IN_TAB, never
   * lingering: a member removed while a message to them waited (the plan's Review Focus 2). Null while this computer's
   * account is not known: nothing is decided then.
   */
  function carriedNow(outgoing: Outgoing, entry: Entry, sharedTabId: string | null): Roster | null {
    if (sharedTabId && !account) return null
    const k = `${outgoing.messageId} ${outgoing.machineId}`
    const roster = sharedTabId ? rosters?.current(sharedTabId)?.roster : undefined
    if (roster && carries(roster, entry.message, outgoing.machineId, account!.accountId)) { outboxOutside.delete(k); return roster }
    const since = outboxOutside.get(k) ?? now()
    if (now() - since < HELD_OUTSIDE_MS) {
      outboxOutside.set(k, since)
      outgoing.reason = HELD_LEFT_REASON
      setStatuses(entry, outgoing.machineId, { state: 'queued', reason: HELD_LEFT_REASON })
      return null
    }
    outboxOutside.delete(k)
    endHandOver(outgoing)
    setStatuses(entry, outgoing.machineId, { state: 'failed', code: 'NOT_IN_TAB', reason: LEFT_TAB_REASON })
    saveQuietly()
    return null
  }

  /** Ends a hand-over, handed over or failed: out of its list, and once no other machine waits for its message's file,
   *  the spool's copy of that file deleted (call 2). */
  function endHandOver(outgoing: Outgoing): void {
    store.state.outbox = store.state.outbox.filter((o) => o !== outgoing)
    store.state.fileOutbox = store.state.fileOutbox.filter((o) => o !== outgoing)
    if (isFile(outgoing) && !store.state.fileOutbox.some((o) => o.messageId === outgoing.messageId)) spool.drop(outgoing.messageId)
  }

  /** A hand-over that did not go, tried again later: each try waits longer, up to 5 minutes, and a file's push that left
   *  its machine holding more of the file (`progressed`) starts the count again. Its reason is what the person reads
   *  meanwhile. */
  function tryLater(outgoing: Outgoing, entry: Entry, way: 'relay' | { tab: string | null }, error: unknown, progressed = false): void {
    outgoing.tries = progressed ? 0 : outgoing.tries + 1
    outgoing.nextTryAt = now() + Math.min(5 * 60_000, 5_000 * 2 ** Math.min(outgoing.tries, 6))
    outgoing.reason = way !== 'relay' ? tabReason(error, way.tab!, outgoing.machineId)
      : error instanceof MessageError && error.code === 'NO_PEER_LINK' ? 'that machine is not paired with this one' : 'that machine is away: it is handed over once it is back'
    setStatuses(entry, outgoing.machineId, { state: 'queued', reason: outgoing.reason })
  }

  /**
   * Hand what waits in the outbox and the file outbox to its machines: now for one message (`onlyId`, as it is sent) or
   * every one for one machine (`toMachine`, as a session with it opens), or else every one that is due. A file's
   * hand-over starts its push and does not wait for it (`push`): `send` returns once its file is spooled.
   */
  async function handOver(onlyId?: string, toMachine?: string): Promise<void> {
    const forced = onlyId !== undefined || toMachine !== undefined
    const looked = [...store.state.outbox, ...store.state.fileOutbox].filter((o) => !handing.has(o) && (onlyId ? o.messageId === onlyId : !toMachine || o.machineId === toMachine))
    let changed = false
    await Promise.all(looked.map(async (outgoing) => {
      const entry = store.entry(outgoing.messageId)
      if (!entry) { endHandOver(outgoing); changed = true; return }
      // A message waits 7 days for a machine that is away, then fails, whatever the route: this machine stops trying, so
      // it can never be typed later (#5299). A file keeps its own code and words, and its copy is deleted (call 8).
      if (now() - entry.message.at >= LIMITS.expiry) {
        endHandOver(outgoing)
        if (failQueued(entry, outgoing.machineId, isFile(outgoing) ? { code: 'FILE_EXPIRED', reason: FILE_REASONS.FILE_EXPIRED }
          : { code: 'EXPIRED', reason: expiredReason(outgoing.reason) })) tellWindows(entry.message.id)
        if (isFile(outgoing)) {
          console.log(fileLog({ kind: 'handed over', bytes: outgoing.file.size, way: outgoing.sharedTabId ? 'tab' : 'relay', chunks: 0, resent: 0,
            ms: now() - entry.message.at, code: 'FILE_EXPIRED' }))
        }
        changed = true
        return
      }
      const way = route(outgoing.machineId, entry.message, outgoing.sharedTabId)
      if (!way) return
      let roster: Roster | null = null
      if (way !== 'relay') {
        if (way.tab && outgoing.sharedTabId !== way.tab) { outgoing.sharedTabId = way.tab; changed = true }
        roster = carriedNow(outgoing, entry, way.tab)
        if (!roster) return
      }
      if (!forced && now() < outgoing.nextTryAt) return
      if (isFile(outgoing)) {
        handing.add(outgoing)
        // Only the spool's folder can fail it, unreadable as its copy is deleted: what the push set stands, and the
        // spool's sweep takes a copy left behind.
        void push(outgoing, entry, way, roster).catch(() => {}).finally(() => handing.delete(outgoing))
        return
      }
      changed = true
      handing.add(outgoing)
      try {
        const heard = asks.pushesHeard(outgoing.machineId)
        const answer = roster
          ? await askTab(roster.sharedTabId, outgoing.machineId, { action: 'deliver', message: wireMessage(entry.message, roster) }, 10_000)
          : await rpc(at(outgoing.machineId), { action: 'deliver', message: entry.message }, 10_000)
        endHandOver(outgoing)
        asks.answered(outgoing.machineId, answer.pushes === true)
        heardFailed(entry.message, outgoing.machineId, answer.lastTurns)
        applyRemote(outgoing.machineId, answer.statuses, heard)
      } catch (error) {
        // No try changes these, so they fail at once in this computer's words: a frame no relay carries, as `harness
        // send` refuses one now; and a machine's word that the relay names another computer than this one (the plan's
        // call 9), as a pairing record with no machine id does, which was tried again as "away" for good.
        const final = error instanceof MessageError && error.code === 'TOO_LARGE' ? lineOf(MESSAGE_LINES, 'TOO_LARGE')
          : error instanceof RefusedError && error.code === 'NOT_YOURS' ? NOT_FROM_ASKER : null
        if (final) {
          endHandOver(outgoing)
          setStatuses(entry, outgoing.machineId, { state: 'failed', code: (error as MessageError).code, reason: final })
          return
        }
        tryLater(outgoing, entry, way, error)
      } finally { handing.delete(outgoing) }
    }))
    if (changed) saveQuietly()
  }

  /**
   * Pushes a message's file to another machine, then hands the message over (send-file design, calls 2-4, 6, 8 and 10):
   * one of this account's over the paired relay, another account's through the shared tab (`way`) whose roster carries
   * it (`roster`, whose harnesses alone its frames name), with the tab's sealed requests, and this computer's answers to
   * files sent to it, at most half of its relay socket (`tabFrames`).
   * `file_begin` goes first: a daemon from before files does not know it (FILE_UNSUPPORTED, and nothing else goes, so
   * the text never arrives without its file), and one that does answers how much of the file it holds, whatever an
   * earlier push, or an earlier run of either daemon, got through. Then the chunks above that (`chunks`), and last
   * today's `deliver`, which that machine takes only once the file is whole and checked there. It ends handed over,
   * failed for good on a code no try changes, or left for a later try; a stop ends it with nothing changed, and the next
   * start goes on from what the machine holds.
   */
  async function push(outgoing: FileOutgoing, entry: Entry, way: 'relay' | { tab: string | null }, roster: Roster | null): Promise<void> {
    const { machineId, messageId, file } = outgoing
    const { signal } = stopping
    const tab = roster?.sharedTabId ?? null
    const message = roster ? wireMessage(entry.message, roster) : entry.message
    const by = tab ? 'tab' : 'relay'
    const total = chunkCount(file.size)
    const started = now()
    const measure = { chunks: 0, resent: 0 }
    const sentChunks = new Set<number>()
    /** How much of the file the machine holds, as it last said: its highest chunk in order, `total` once whole, -1 once
     *  it dropped the file; and as the try's first begin said. A try counts as getting further (`tryLater`) only when
     *  the machine ends it holding more than at its start: one that lost again what it took (forgotten, damaged, a
     *  chunk refused) went again every 5 s for 7 days (final review). */
    let holds = -1
    let began: number | null = null
    /** Over the relay, every request of this try goes on one line, opened at its first: a connection for each was
     *  hundreds for one file, and its chunks overtook each other on the way and were sent again. Closed as the push
     *  ends; a stop ends it at once. One that ends mid-push fails what waits on it, which ends this try; the next try
     *  opens its own. */
    let line = null as Promise<MessagesLine> | null
    const ask = (payload: Record<string, unknown>): Promise<Record<string, unknown>> => {
      if (signal.aborted) return Promise.reject(new MessageError('CANCELLED'))
      if (tab) return askTab(tab, machineId, payload, FILE_REQUEST_MS)
      line ??= openLine({ ...at(machineId), signal }, FILE_REQUEST_MS)
      return line.then((open) => open.request(payload, FILE_REQUEST_MS))
    }
    /** A request of the file's, in its turn among every file's to that machine, or into that tab and then among its file
     *  frames, its payload made once its turn comes. */
    const paced = async (payload: () => Record<string, unknown>): Promise<Record<string, unknown>> => {
      const end = await (tab ? tabPacer.turn(tab, signal) : machinePacer.turn(machineId, signal))
      try {
        if (tab) (await tabFrames.turn(tab, signal))()
        return await ask(payload())
      } finally { end() }
    }

    /**
     * The chunks above `have`, the highest the machine holds in order (go-back-N): those of the next FILE_IN_FLIGHT not in
     * flight go, each answered with how far the machine holds the file now, so a chunk lost on its way is sent again and
     * one whose answer was lost is not. One answered "not taken" while the chunk the machine needs next is still on its
     * way waits (`held`) until that one is taken or its request fails: sent again at once, it was answered the same,
     * 201 times each for the three after one lost chunk while that one's request waited out its 10 s (final review).
     * 'whole' once the machine holds the file; 'again' when it is to be begun again, the machine having forgotten it or
     * found it damaged the first time. A refusal, a final code, a stop, or PUSH_FAILURES requests failed in a row with
     * no chunk taken end the push; what is in flight is answered first.
     */
    const chunks = async (have: number): Promise<'whole' | 'again'> => {
      let top = have, whole = false, damaged = false, forgotten = false, dropped = false, failures = 0
      let failed: unknown = null
      const flying = new Map<number, Promise<void>>()
      // Only ever above the chunk needed next, which is always sent when it is not on its way: nothing here waits for good.
      const held = new Set<number>()
      const one = async (index: number): Promise<void> => {
        try {
          const got = progressOf(await paced(() => {
            const data = spool.chunk(messageId, index).toString('base64')
            measure.chunks++
            if (sentChunks.has(index)) measure.resent++
            sentChunks.add(index)
            return { action: 'file_chunk', messageId, index, data }
          }), total)
          if (got && 'whole' in got) whole = true
          else if (got && got.have > top) { top = got.have; failures = 0; held.clear() }
          // The chunk the machine needed next, answered but not taken: as good as lost.
          else if (!got || index === top + 1) { if (++failures >= PUSH_FAILURES) failed ??= new MessageError('file_not_taken') }
          else held.add(index)
        } catch (error) {
          if (whole) return
          const code = error instanceof MessageError ? error.code : null
          // A refused chunk drops what the machine held of the file (fileReceive.ts), or may have.
          if (error instanceof RefusedError) dropped = true
          if (error instanceof RefusedError && code === 'FILE_CORRUPT') damaged = true
          else if (error instanceof RefusedError && code === 'FILE_NOT_BEGUN') forgotten = true
          // A refusal, a final code, a stop or a disk error ends it; a request lost on its way once it keeps failing.
          else if (error instanceof RefusedError || !(error instanceof MessageError) || code === 'FILE_LOST' || code === 'CANCELLED' || ++failures >= PUSH_FAILURES) failed ??= error
          // The chunk needed next is lost: those held behind it go again with it.
          if (index === top + 1) held.clear()
        }
      }
      while (!whole && !failed && !damaged && !forgotten) {
        for (let index = top + 1; index < Math.min(top + 1 + FILE_IN_FLIGHT, total); index++) {
          if (!flying.has(index) && !held.has(index)) flying.set(index, one(index).finally(() => flying.delete(index)))
        }
        // Nothing left to send and the file not whole: the machine's answers cannot be gone on from.
        if (!flying.size) { failed = new MessageError('file_not_taken'); break }
        await Promise.race(flying.values())
      }
      await Promise.all(flying.values())
      holds = whole ? total : dropped ? -1 : top
      if (whole) return 'whole'
      if (failed) throw failed
      if (damaged) {
        // A file damaged on its way is sent again from its first chunk once (call 4); damaged again, it fails.
        if (outgoing.resent) throw new MessageError('file_damaged_twice')
        outgoing.resent = true
        saveQuietly()
      }
      return 'again'
    }

    try {
      for (let begins = 1; ; begins++) {
        const begun = progressOf(await paced(() => ({ action: 'file_begin', message })), total)
        if (!begun) throw new MessageError('not_file_progress')
        holds = 'whole' in begun ? total : begun.have
        began ??= holds
        if ('have' in begun && await chunks(begun.have) === 'again') {
          if (begins === PUSH_BEGINS) throw new MessageError('file_not_kept')
          continue
        }
        // Not paced: a message never waits behind a file's chunks. Its file not whole there after all (that daemon
        // restarted since its last chunk), it is begun again.
        const heard = asks.pushesHeard(machineId)
        const answer = await ask({ action: 'deliver', message }).catch((error: unknown) => {
          if (error instanceof RefusedError && error.code === 'FILE_INCOMPLETE' && begins < PUSH_BEGINS) return null
          throw error
        })
        if (!answer) continue
        asks.answered(machineId, answer.pushes === true)
        // Said only where its `send` still waits for its receivers' first words.
        heardFailed(entry.message, machineId, answer.lastTurns)
        applyRemote(machineId, answer.statuses, heard)
        endHandOver(outgoing)
        console.log(fileLog({ kind: 'handed over', bytes: file.size, way: by, ...measure, ms: now() - started, code: null }))
        saveQuietly()
        return
      }
    } catch (error) {
      if (signal.aborted) return
      const code = error instanceof RefusedError && error.code === 'UNKNOWN_ACTION' ? 'FILE_UNSUPPORTED'
        : error instanceof MessageError && FILE_FINAL.has(error.code) && (error.code !== 'NOT_IN_TAB' || error instanceof RefusedError) ? error.code : null
      if (code) {
        // This computer's words for each code it knows (call 10); any other final code in the table's line for that code,
        // never that machine's words (#5378).
        // Another account's machine by its owner, as `tabReason` names it: its name here would be the start of its id.
        const reason = code === 'FILE_UNSUPPORTED' ? (tab ? `${accountName(machineId)}'s computer's Harness cannot take files` : unsupportedReason(machineName(machineId)))
          : code === 'NOT_YOURS' ? NOT_FROM_ASKER : FILE_REASONS[code as keyof typeof FILE_REASONS] ?? lineOf(MESSAGE_LINES, kindOfCode(code))
        setStatuses(entry, machineId, { state: 'failed', code, reason })
        endHandOver(outgoing)
        console.log(fileLog({ kind: 'handed over', bytes: file.size, way: by, ...measure, ms: now() - started, code }))
      } else tryLater(outgoing, entry, way, error, began !== null && holds > began)
      saveQuietly()
    } finally {
      void line?.then((open) => open.close(), () => {})
    }
  }

  /**
   * What another machine said became of its agents' deliveries. Every way one arrives is kept: a message an agent
   * read with `harness send` came back as a bare "delivered" to the machine that sent it, so its sender never saw
   * that it was read (two machines, 2026-10-12). Only for a recipient of that message on that machine, and its words
   * never kept: another account's machine answers through a shared tab, and its reason would be shown to the person as
   * this computer's own; its code is, and told in this computer's line for it (#5446). And only for
   * a message this machine sent: the recipient check was enough while statuses came only as answers to this machine's
   * own asks, but a push comes unasked and names any message: without it, that machine could set the status of any
   * message here from another sender that names one of its agents, its own among them (#5299).
   * A status that names no recipient is that machine's word that it does not hold the message (`statusOf`): taken only
   * as `failed`, `EXPIRED`, for this machine's recipients there that still wait, in this machine's words.
   * The windows hear once of each message changed, however many of its statuses one answer or push carries: one
   * naming a recipient 200 times, its reason changing each time, sent 200 frames to every window (final review).
   * Past ANSWER_MAX, statuses are not read: another machine sized the list.
   * `heard`, for an answer: the pushes heard from that machine as its ask or hand-over went (`asks.pushesHeard`). One
   * heard since may be newer than the answer, which that machine made before it: such an answer's queued statuses are
   * not taken, so an older reason never comes back over a newer one (fix review); its final ones are, a final state
   * being final. That machine pushes every change, and is asked again at the next look (`asks.askSoon`): what was not
   * taken is known within REMOTE_STATUS_MS even when its next push is lost. The receiver's own `at` is not compared:
   * this machine stamps its own statuses for that recipient too (queued as it is sent, a hand-over's wait, an older
   * machine's), an answer's `at` is when the status last changed there, days back maybe, and the two clocks differ.
   */
  function applyRemote(machineId: string, statuses: unknown, heard?: number): boolean {
    const changed = new Set<string>()
    const overtaken = heard !== undefined && asks.pushesHeard(machineId) !== heard
    let skipped = false
    for (const s of Array.isArray(statuses) ? (statuses as Record<string, unknown>[]).slice(0, ANSWER_MAX) : []) {
      if (typeof s.messageId !== 'string' || !['queued', 'delivered', 'failed'].includes(String(s.state))) continue
      const entry = store.entry(s.messageId)
      if (!entry || !sentBy(entry, self())) continue
      if (typeof s.agentId !== 'string') {
        if (s.state === 'failed' && s.code === 'EXPIRED'
          && failQueued(entry, machineId, { code: 'EXPIRED', reason: `Not delivered: ${machineCalled(machineId)} no longer holds it` })) changed.add(entry.message.id)
        continue
      }
      if (!entry.message.to.some((r) => r.machineId === machineId && r.agentId === s.agentId)) continue
      if (overtaken && s.state === 'queued') {
        skipped = true
        continue
      }
      // That machine's code is kept, never its words: the person reads the code's line (`shownReason`), and a reason
      // only where this computer writes its own (#5446).
      let reason: string | undefined, code = statusCode(s.code)
      // A machine of this account that has not said it knows the account's rules, failing a recipient that shares no tab
      // with its sender in the older release's own words, refused it by that release's tab rule: the person is told what
      // changes that (the spec's section 7), not that the two share no tab. Any other refusal, an updated computer's
      // that was not asked yet among them, is its own. Those words are compared, never kept.
      if (s.state === 'failed' && !code && OLD_TAB_REFUSALS.has(cleanText(s.reason, 300)) && directory.ownMachine(machineId) && computerScope(machineId) !== 'account'
        && !directory.shared(entry.message.from, { machineId, agentId: s.agentId })) {
        code = 'TOO_OLD'
        reason = tooOld(machineId)
      }
      // A machine that does not push never ends a message (an older release): past LIMITS.expiry its "queued" says so,
      // not why it waits there, or each 15-minute ask would swap the two words back and forth.
      if (s.state === 'queued' && waitsOnOlder(entry, machineId)) reason = olderReason(machineId)
      const status: DeliveryStatus = { messageId: s.messageId, machineId, agentId: s.agentId, state: s.state as DeliveryStatus['state'],
        ...(s.via === 'hook' || s.via === 'prompt' || s.via === 'read' ? { via: s.via } : {}), ...ownReason(reason), ...(code ? { code } : {}), at: now() }
      if (store.status(status)) changed.add(status.messageId)
    }
    if (skipped) asks.askSoon(machineId)
    for (const id of changed) tellWindows(id)
    return changed.size > 0
  }

  /** A message of this machine's waiting LIMITS.expiry on a machine that said it does not push, which will never end
   *  it. One not heard from since this machine started is not taken for one (`asks.older`). */
  function waitsOnOlder(entry: Entry, machineId: string): boolean {
    return now() - entry.message.at >= LIMITS.expiry && asks.older(machineId)
  }

  /** What a message waiting on an older machine past LIMITS.expiry says: that machine must update for it to end. Only
   *  one of the account's own is the person's to update; another account's is its owner's (the leader, #5299 Q5). */
  function olderReason(machineId: string): string {
    const waiting = `Waiting on ${machineCalled(machineId)}; its Harness is too old to end this message.`
    return directory.ownMachine(machineId) ? `${waiting} Update it.` : waiting
  }

  /** Another machine, as this machine's own words about a message waiting there name it: one of the account's by its
   *  name, another account's as its owner's computer, never by a name that account gave it (the plan's decision 11). */
  function machineCalled(machineId: string): string {
    return directory.ownMachine(machineId) ? machineName(machineId) : `${accountName(machineId)}'s computer`
  }

  /**
   * Ask other machines what became of this machine's messages still waiting there, each by its route, when each is due
   * (`asks`): at wake, then every 15 minutes a machine that pushes, every 15 s one that does not. One waiting on
   * another account's machine that no held tab lists any more cannot be asked: once it has been so for
   * HELD_OUTSIDE_MS it fails NOT_IN_TAB, saying what is not known, rather than wait for good (review of B2).
   */
  async function remoteStatus(): Promise<void> {
    // Unread, no route is known, and the wake ask waits for the read.
    if (!directory.current()) return
    const wake = wakeAsk
    wakeAsk = false
    /** Per machine, its waiting messages and the ids to ask each of its routes about. */
    const waiting = new Map<string, { messages: Array<{ id: string; at: number }>; routes: Map<string, { tab?: string; ids: string[] }> }>()
    let changed = false
    for (const entry of store.state.history) {
      if (entry.message.from.machineId !== self()) continue
      for (const s of [...entry.statuses]) {
        // Not handed over yet: a file message's hand-over waits in `fileOutbox` until its file is there (store.ts).
        const unsent = (o: Outgoing): boolean => o.messageId === entry.message.id && o.machineId === s.machineId
        if (s.machineId === self() || s.state !== 'queued' || store.state.outbox.some(unsent) || store.state.fileOutbox.some(unsent)) continue
        const way = route(s.machineId, entry.message)
        if (!way) continue
        // The same key as the outbox's hold: a message is in the outbox or handed over, never both.
        const held = `${entry.message.id} ${s.machineId}`
        if (way !== 'relay' && !way.tab) {
          const since = outboxOutside.get(held) ?? now()
          if (now() - since < HELD_OUTSIDE_MS) { outboxOutside.set(held, since); continue }
          outboxOutside.delete(held)
          if (store.status({ ...s, state: 'failed', code: 'NOT_IN_TAB', ...ownReason(LEFT_AFTER_HANDOVER_REASON), at: now() })) { tellWindows(entry.message.id); changed = true }
          continue
        }
        outboxOutside.delete(held)
        // At wake this machine does not know yet which machines push: their answers to the wake ask say.
        if (!wake && waitsOnOlder(entry, s.machineId) && store.status({ ...s, ...ownReason(olderReason(s.machineId)), at: now() })) {
          tellWindows(entry.message.id)
          changed = true
        }
        const tab = way === 'relay' ? undefined : way.tab!
        let machine = waiting.get(s.machineId)
        if (!machine) waiting.set(s.machineId, machine = { messages: [], routes: new Map() })
        let ask = machine.routes.get(tab ?? '')
        if (!ask) machine.routes.set(tab ?? '', ask = { ...(tab ? { tab } : {}), ids: [] })
        if (!ask.ids.includes(entry.message.id)) ask.ids.push(entry.message.id)
        // One entry's statuses come together: a message already listed for this machine is the last one listed.
        if (machine.messages.at(-1)?.id !== entry.message.id) machine.messages.push({ id: entry.message.id, at: entry.message.at })
      }
    }
    await Promise.all([...waiting].flatMap(([machineId, { messages, routes }]) => {
      const due = asks.due(machineId, messages, wake)
      if (!due) return []
      const dueIds = new Set(due.ids)
      return [...routes.values()].map(async ({ tab, ids }) => {
        const asked = ids.filter((id) => dueIds.has(id)).slice(-200)
        if (!asked.length) return
        counts.count(`asks_${due.kind}`)
        const payload = { action: 'status', ids: asked }
        try {
          const heard = asks.pushesHeard(machineId)
          const answer = tab ? await askTab(tab, machineId, payload, 10_000) : await rpc(at(machineId), payload, 10_000)
          asks.answered(machineId, answer.pushes === true)
          if (applyRemote(machineId, answer.statuses, heard)) changed = true
        } catch { /* asked again when due */ }
      })
    }))
    if (changed) saveQuietly()
  }

  // ── keys from any harness of the account (`harness keys`) ────────────────────────────────────────

  /**
   * A key command's entry in the history, under the tabs it is logged under here (`entry.tabs`, logTabs.ts), with what
   * became of it for its one teammate, and the windows told once, already settled: Desktop marks a pane `⌨ <sender>` from
   * the first frame of an id only. Kept by the computer that judged it, and by the sender's when it asked another of the
   * person's computers.
   */
  function recordKeys(entry: KeysEntry, result: KeyPressResult, reason?: string): void {
    store.record(keysMessage(entry), entry.tabs)
    store.status({ messageId: entry.id, machineId: entry.to.machineId, agentId: entry.to.agentId, at: now(),
      ...('state' in result ? { state: 'delivered' as const } : { state: 'failed' as const, code: result.error, ...ownReason(reason) }) })
    saveQuietly()
    tellWindows(entry.id)
  }

  /** What became of a key command judged here, as its history entry says; null for one not judged here. */
  function keysResult(id: string): KeyPressResult | null {
    const entry = store.entry(id)
    const to = entry?.message.keys ? entry.message.to[0] : undefined
    const status = to && entry!.statuses.find((s) => s.machineId === to.machineId && s.agentId === to.agentId)
    if (status?.state === 'delivered') return { state: 'sent' }
    return status?.state === 'failed' && status.code ? { error: status.code as KeysCode } : null
  }

  /** A key command pressed here, from a harness on this computer (`keys`; `asker`, this computer) or on another of the
   *  person's (`press_keys`; `asker`, the relay's record of it). */
  const pressKeys = createKeyPress({
    self,
    on: () => directory.on(),
    refresh: keysRead,
    lastRead: () => directory.lastRead(),
    ownMachine: (machineId) => directory.ownMachine(machineId),
    live: (agentId) => {
      const session = localAgent(agentId)
      return session?.active && core.agents.terminalAvailable(agentId) ? { engine: session.engine } : null
    },
    outside: (member) => guestOf(member) || theirTabsThere.has(key(member)) || !heard(member),
    accountRules,
    learn: (member) => learnNames([member], true),
    // The machine id read at each press: it is the sign-in's, which can change while this service runs.
    door: options.pressKeys ?? ((agentId, keys, by) => localDoor(at(self()))(agentId, keys, by)),
    // As `deliverFromTab` refuses a message under an id another sender's holds.
    taken: (request) => {
      const known = store.entry(request.id)?.message
      return !!known && !(known.keys && key(known.from) === key(request.from))
    },
    recorded: keysResult,
    record: recordKeys,
    log: (line) => console.log(line),
    now,
    computer: () => machineName(self()),
    // Named from what this computer knows: a press is never held for its sender's computer to be asked its names.
    named: (member) => ({ name: namesOf([member]).get(key(member))!, machine: machineName(member.machineId) }),
  })

  const keySend = createKeySend({
    self,
    sender: (pane) => (PANE.test(pane) ? sessionForPaneId(live(), pane) ?? null : null),
    on: () => directory.on(),
    refresh: keysRead,
    // Every harness the sender reaches, as `harness send` names them, and the sender's own name, from one map of names
    // for the command (the plan's Global Constraints).
    mates: async (me, name) => {
      const { names, mates } = await namedFor(me, reach(me), [name])
      return { mates, myName: names.get(key(me))! }
    },
    match: matchNamed,
    // The command's tab, as the target's computer finds it (directory.ts `keysTab`). None for a sender in no tab of the
    // account (judged first, as the target's computer judges it), and none for a target in no tab of it: an own harness
    // working in another account's tab.
    logTabs: (me, mate) => {
      const scope = directory.account()
      const tab = keysTab(scope, me, mate)
      if (!tab) return 'NOT_IN_ACCOUNT'
      if (!inAccount(scope, mate)) return 'THEIR_TAB'
      return { tabId: tab.id, tabs: logTabsFor({ from: me, to: [mate], here: (m) => m.machineId === self(), primary: tab.id, tabsOf: ownTabIds }) }
    },
    scope: computerScope,
    computer: machineName,
    // A machine neither this one nor the account's is one shared with this account: its owner's, never the person's. A
    // harness its computer started for a guest is the guest's, as another account's is.
    way: (member) => (foreign(member) || guestOf(member) ? 'foreign'
      : member.machineId === self() ? 'here' : directory.ownMachine(member.machineId) ? 'relay' : 'shared'),
    pressHere: pressKeys,
    ask: (machineId, payload, timeoutMs) => rpc(at(machineId), payload, timeoutMs),
    rate: new KeyRate(),
    // Its computer is asked again on the next command, past the one ask a minute (`learnNames`): the harness would
    // otherwise be nameless there until the minute ends, and "changed, ask again" would find no one. Each such ask
    // follows a CHANGED answer to a command, which took keys of the sender's 60 a minute.
    forget: (member) => { who.delete(key(member)); asked.delete(member.machineId) },
    record: recordKeys,
    count: (metric) => core.count?.(metric),
    log: (line) => console.log(line),
    now,
    newId: messageId,
  })

  /** `press_keys`: a key command from a harness on another of the person's computers, over the paired relay, whose
   *  record of that computer (`asker`) the command must name (keyPress.ts). A refusal is answered in its own code, which
   *  the sender's computer says in its own words (keySend.ts): UNCONFIRMED stays UNCONFIRMED, as the keys may be in. */
  async function press(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    const request = parseKeyPress(payload)
    if (!request) {
      // A key not listed, C-c among them, is answered in a code every sender knows (Review Focus 5),
      // logged as the receiving computer logs a refusal (keyPress.ts), with no key: what was sent may be anything.
      const checked = checkKeys(payload.keys)
      if (!('keys' in checked) && checked.code === 'BAD_KEY') {
        console.log(keysLogLine('pressed', [], 'BAD_KEY'))
        throw keysError('BAD_KEY', {})
      }
      throw new MessageError('not_a_key_command')
    }
    // This machine's own harnesses press with `keys`, named by their pane: never as another machine's.
    if (request.from.machineId === self()) throw new MessageError('keys_from_here')
    const result = await pressKeys(request, asker.machine?.machineId ?? '')
    if (!('error' in result)) return { state: 'sent' }
    // Counted here, as `fromAsker` counts it for every other request: the asking computer learns only that it failed.
    if (result.error === 'NOT_YOURS') core.count?.('agent_messages_refused_not_yours')
    // Named as this computer names its harness, and only one it has: the name in the request is the asking computer's
    // word. One with no record here is keysFill's fixed word (#5378).
    const to = { machineId: self(), agentId: request.to.agentId }
    const name = localAgent(to.agentId) ? namesOf([to]).get(key(to)) : undefined
    throw keysError(result.error, { ...(name ? { name } : {}), computer: machineName(self()) })
  }

  // ── another machine's requests ───────────────────────────────────────────────────────────────────

  /** A message another of the owner's machines hands over (`deliver`, a file's `file_begin`), its sender checked to be a
   *  harness of the machine the relay names (`asker`): a computer of the account that names another as its sender would
   *  pass its message for that computer's harness, whatever tab each is in. */
  function handedOver(value: unknown, asker: Asker): Message {
    const parsed = parseMessage(value)
    if (!parsed) throw new MessageError('INVALID_MESSAGE')
    // This machine's own harnesses send through `send`, which names them by their pane: never as another's.
    if (parsed.from.machineId === self()) throw new MessageError('message_from_here')
    // Another account's harness speaks only through its shared tab, where the roster says whose it is: over this
    // account's relay it would pass for one of this account's, its header naming whatever account it wrote.
    if (tabsWith(parsed.from.machineId).length) throw new MessageError('message_from_other_account')
    fromAsker(parsed.from.machineId, asker)
    const { accountId: _id, account: _name, ...from } = parsed.from
    return { ...parsed, from }
  }

  /** A hand-over from another of the owner's machines, over the paired relay; one with a file, once the file is here.
   *  Its sender is named as this computer names it everywhere else, and its computer as the relay names it, never as
   *  the request says: that computer is asked its harnesses' names first, as `harness send` asks, since the header's
   *  name is the one its recipient replies to. */
  async function deliver(payload: Record<string, unknown>, asker: Asker): Promise<Record<string, unknown>> {
    const handed = handedOver(payload.message, asker)
    // Off here, it fails below whatever the tabs say: they are not read for it.
    if (directory.on() && !await directory.refresh()) throw new MessageError('directory_unavailable_later')
    const sender = { machineId: handed.from.machineId, agentId: handed.from.agentId }
    await learnNames([sender], true)
    const tabId = handedTab(handed)
    // A sender that reaches no tab here reaches no one here: its message fails, and is kept under no tab, as the only tab
    // it could be kept under is the one its computer chose (security review, 2026-12-11). One already kept is answered
    // from what became of it. Before the account is known here, or its computer said the sender is no guest's (`heard`),
    // none but a tab it shares with a recipient: it is handed over again later, as it may be the account's.
    if (tabId === null && !store.entry(handed.id)) {
      const unsure = !accountKnown() || (!heard(sender) && inAccount(directory.account(), sender))
      if (directory.on() && unsure) throw new MessageError('directory_unavailable_later')
      return unreached(handed)
    }
    // Its engine is the sending computer's word: an engine's id alone (`cleanEngine`).
    const message = { ...handed, tabId: tabId ?? handed.tabId,
      from: { ...handed.from, name: namesOf([sender]).get(key(sender))!, engine: cleanEngine(handed.from.engine), machine: machineName(sender.machineId) } }
    const failed = await failedBefore(message)
    fileHere(message)
    return withFailed(acceptHandedOver(message), failed)
  }

  /**
   * The tab a hand-over from another of the account's computers is logged and headed under: the one it names only where
   * that is one of its sender's own tabs or a tab its sender shares with a recipient here; else the first of those, its
   * sender's own first. The tab is the sender's word: it never names a tab its sender is not in, nor one this computer
   * keeps for its own words (`replied`, `told`). Null for a sender in none of those tabs, which reaches no one
   * here; and one an older release sent outside any tab never does, which fails under the tab it named.
   */
  function handedTab(message: Message): string | null {
    const here = message.to.filter((r) => r.machineId === self())
    const reaching = [...(crosses(message.from) ? accountTabsOf(directory.account(), message.from) : []),
      ...directory.tabsOf(message.from).filter((t) => here.some((r) => t.panes.some((p) => p.machineId === r.machineId && p.agentId === r.agentId)))]
    if (!reaching.length) return null
    if (outsideAnyTab(message.tabId)) return message.tabId
    return reaching.some((t) => t.id === message.tabId) ? message.tabId : reaching[0].id
  }

  /** Why a hand-over's recipient here is not carried to it: Agent Messages off here, or no tab its sender reaches. */
  const unreachedWhy = (): Why => why(directory.on() ? 'NO_TAB' : 'OFF_THERE')

  /** A hand-over that reaches no one here, answered as failed for each of its recipients here and kept nowhere; its file,
   *  begun or whole, is ended as a message taken ends it, and the sweep takes what stays. Only its own sender's: a file
   *  another harness begins under that id is that one's to go on with (security review, 2026-12-11). */
  function unreached(message: Message): Record<string, unknown> {
    const begun = arriving.get(message.id)
    if (message.file && begun && key(begun.from) === key(message.from)) {
      received.forget(message.id)
      arriving.delete(message.id)
    }
    const at = now()
    return { statuses: message.to.filter((r) => r.machineId === self())
      .map((r): DeliveryStatus => ({ messageId: message.id, machineId: self(), agentId: r.agentId, state: 'failed', ...unreachedWhy(), at })) }
  }

  /**
   * Refuses a message handed over with a file (`deliver`, `deliverFromTab`) until that file is whole and checked here
   * (`beginFile`), from its sender and under the header it was begun with: its text never goes alone (call 8), and its
   * `File:` line names the file its header does. One already here was checked as it came. Asked after the last wait, so
   * that nothing changes the file between the check and the message's acceptance.
   */
  function fileHere(message: Message): void {
    if (!message.file || store.entry(message.id)) return
    const begun = arriving.get(message.id)
    if (!begun || !sameFile(begun.file, message.file) || !received.whole(message.id, message.from)) {
      throw new MessageError('FILE_INCOMPLETE')
    }
  }

  const sameFile = (a: FileHeader, b: FileHeader): boolean => a.name === b.name && a.size === b.size && a.sha256 === b.sha256

  /** What a received file's sender is answered when this disk would not write it: a full disk by a code of its own, which
   *  no try changes, never RECEIVED_FULL, whose words tell of received files waiting to be read; any other failure by
   *  another, which a later try may not meet. Never MESSAGES_UNAVAILABLE, which said nothing of why. */
  function writeRefusal(error: unknown): unknown {
    if (error instanceof MessageError) return error
    const code = (error as NodeJS.ErrnoException | null)?.code
    return code === 'ENOSPC' || code === 'EDQUOT' ? new MessageError('DISK_FULL')
      : new MessageError('RECEIVED_UNWRITABLE')
  }

  /** A file's `received` line as it ends here, whole or refused (`error`): its bytes, seconds and code alone, since an
   *  error's own words can carry a path (files.ts `fileLog`). */
  function arrived(bytes: number, since: number, way: 'relay' | 'tab', error?: unknown): void {
    const code = error === undefined ? null : error instanceof MessageError ? error.code : String((error as NodeJS.ErrnoException | null)?.code ?? 'ERROR')
    console.log(fileLog({ kind: 'received', bytes, way, ms: now() - since, code }))
  }

  /** The header of a file another machine begins (`file_begin`), refused before anything else of it is read. */
  function checkFileHeader(payload: Record<string, unknown>): void {
    const header = (payload.message as { file?: { size?: unknown } } | null | undefined)?.file
    if (typeof header?.size === 'number' && header.size > LIMITS.fileBytes) throw new MessageError('file_too_large', { count: LIMITS.fileBytes / MiB })
    if (!parseFileHeader(header)) throw new MessageError('INVALID_FILE')
  }

  /** A file another of the owner's machines sends with its message, over the paired relay: its sender checked to be a
   *  harness of the machine the relay names, and the message for a harness here, before it is begun (`beginFile`). */
  function receiveFile(payload: Record<string, unknown>, asker: Asker): FileProgress {
    checkFileHeader(payload)
    const message = handedOver(payload.message, asker)
    if (!message.to.some((r) => r.machineId === self())) throw new MessageError('for_no_harness_here')
    return beginFile(message)
  }

  /**
   * A file another account's harness sends with its message through a shared tab: its sender and its recipients here
   * checked against the tab's roster and the relay's stamp as its message's are (`deliverFromTab`), before it is begun
   * against that sender's budget here (`beginFile`). A recipient this machine never put in the tab is NOT_IN_TAB, final,
   * as its message would be.
   */
  function receiveTabFile(ctx: TabContext, roster: Roster, accountId: string, payload: Record<string, unknown>): FileProgress {
    checkFileHeader(payload)
    const parsed = parseMessage(payload.message)
    if (!parsed) throw new MessageError('INVALID_MESSAGE')
    const checked = checkHandedOver(roster, ctx, parsed, { accountId, machineId: self(), machineName, consented: (agentId) => consented(ctx.sharedTabId, agentId) })
    if ('refused' in checked) throw new MessageError(checked.refused)
    const { from } = checked.message
    return beginFile(checked.message, `${ctx.sharedTabId} ${from.machineId}/${from.agentId}`)
  }

  /**
   * A file another machine sends with its message (`file_begin`, before its chunks and its `deliver`), its sender
   * checked (`receiveFile`, `receiveTabFile`). Answers how much of the file is here, which its sender goes on from: the
   * highest chunk held in order (`{ have }`), or `{ whole: true }`, as for a message from that sender already here.
   * Refused before anything is written: an id another sender's message or file, or a key command, holds, a header other
   * than the one its file was begun with; a file new here past the files arriving (`arriving`, RATE_LIMITED), or over its sender's budget,
   * for another account's harness (`budget`, its key: call 7); then by the received folder's room (`RECEIVED_FULL`,
   * fileReceive.ts).
   */
  function beginFile(message: Message, budget?: string): FileProgress {
    const file = message.file!
    const way = budget === undefined ? 'relay' : 'tab'
    const from: FileFrom = { machineId: message.from.machineId, agentId: message.from.agentId }
    if (keptForAnother(message.id, from)) throw new MessageError('id_taken')
    if (store.entry(message.id)) return { whole: true }
    const begun = arriving.get(message.id)
    if (begun && key(begun.from) !== key(from)) throw new MessageError('file_from_other_harness')
    if (begun && !sameFile(begun.file, file)) throw new MessageError('file_begun_as_other')
    const whole = received.whole(message.id, from)
    let answer: FileProgress
    try {
      if (!begun && [...arriving.values()].filter((a) => key(a.from) === key(from)).length >= LIMITS.perSender) {
        throw new MessageError('files_arriving_from_harness', { count: LIMITS.perSender })
      }
      if (!begun && arriving.size >= LIMITS.waiting) throw new MessageError('files_arriving', { count: LIMITS.waiting })
      if (budget !== undefined && !begun && !tabFiles.take(budget, fileCost(file.size), LIMITS.fileBudget, LIMITS.window, now())) {
        throw new MessageError('file_budget_received', { count: LIMITS.fileBudget / MiB })
      }
      answer = received.begin(message.id, from, file, fileMessage, now())
    } catch (error) {
      // Nothing of it is kept (fileReceive.ts): its sender begins it again, or fails it on a final code.
      arriving.delete(message.id)
      arrived(file.size, now(), way, error)
      throw writeRefusal(error)
    }
    if (!begun) arriving.set(message.id, { from, file, at: now(), way })
    if ('whole' in answer && !whole) arrived(file.size, arriving.get(message.id)!.at, way)
    return answer
  }

  /** The next chunk of a file another machine began here (`beginFile`), from that file's sender: written in order and
   *  checked at the last against its header (fileReceive.ts). Answered as `file_begin` is. Only from the machine that
   *  began it, as the relay names the machine that sends it, so no other machine writes in it: over this account's relay
   *  its pairing's record (`asker`, refused as a hand-over is), through a shared tab the tab's stamp (`stamped`). */
  function receiveChunk(payload: Record<string, unknown>, sender: { asker: Asker } | { stamped: string }): FileProgress {
    const id = typeof payload.messageId === 'string' ? payload.messageId : ''
    const begun = arriving.get(id)
    if (!begun) throw new MessageError('FILE_NOT_BEGUN')
    if ('asker' in sender) fromAsker(begun.from.machineId, sender.asker)
    else if (sender.stamped !== begun.from.machineId) throw new MessageError('file_from_other_machine')
    const whole = received.whole(id, begun.from)
    const data = Buffer.from(typeof payload.data === 'string' ? payload.data : '', 'base64')
    let answer: FileProgress
    try {
      answer = received.chunk(id, begun.from, typeof payload.index === 'number' ? payload.index : -1, data, now())
    } catch (error) {
      // A chunk that does not fit its header, or a disk that failed, drops the file here (fileReceive.ts): its sender
      // sends it again from chunk 0. One fileReceive.ts no longer held had ended before.
      arriving.delete(id)
      if (!(error instanceof MessageError && error.code === 'FILE_NOT_BEGUN')) arrived(begun.file.size, begun.at, begun.way, error)
      throw writeRefusal(error)
    }
    if ('whole' in answer && !whole) arrived(begun.file.size, begun.at, begun.way)
    return answer
  }

  /** Whether an id is kept here for another message than one `from` sends: another sender's, or a key command's, which
   *  shares the history's ids (`recordKeys`). */
  function keptForAnother(id: string, from: Member): boolean {
    const known = store.entry(id)?.message
    return !!known && (!!known.keys || key(known.from) !== key(from))
  }

  /**
   * A message another machine handed over, for this machine's agents, once its sender is known to be who it says
   * (`deliver`, `deliverFromTab`): each recipient here gets it once, while `carried` says it reaches it from the sender
   * (`account`: listed under that account, for another account's sender) and Agent Messages are on here; otherwise it
   * fails at once.
   * Taken again after a lost reply, it is the same delivery, never a second. Its file (`fileHere`) stays for its agents,
   * and nothing more of it is awaited.
   */
  function acceptHandedOver(handed: Message, account?: string): { statuses: Array<Omit<DeliveryStatus, 'ours'>> } {
    // An id kept here for another sender's message, or a key command's, is not this one's: answering would tell what
    // became of that one. Asked after the last wait, so that no entry kept meanwhile is answered either.
    if (keptForAnother(handed.id, handed.from)) throw new MessageError('id_taken')
    if (store.state.local.filter((d) => d.state === 'queued').length >= LIMITS.waiting) {
      throw new MessageError('mailbox_full_later')
    }
    // Its recipients as this computer names them, as it names its sender: never as the sending computer wrote them.
    const names = namesOf(handed.to.map(({ machineId, agentId }) => ({ machineId, agentId })))
    const message = { ...handed, to: handed.to.map((r) => ({ ...r, name: names.get(key(r))! })) }
    const known = store.entry(message.id)
    if (!known) store.record(message, logTabs(message))
    const statuses: Array<Omit<DeliveryStatus, 'ours'>> = []
    for (const r of message.to.filter((r) => r.machineId === self())) {
      if (!known && !store.state.local.some((d) => d.messageId === message.id && d.agentId === r.agentId)) {
        // Off here, a hand-over fails at once, as one to an agent outside the sender's tabs does: only what already
        // waits here is held through a switch turned off and on again.
        if (!carried(message.from, r, account)) {
          const { reason, code } = unreachedWhy()
          store.status({ messageId: message.id, machineId: self(), agentId: r.agentId, state: 'failed', ...ownReason(reason), code, at: now() })
        } else {
          store.status({ messageId: message.id, machineId: self(), agentId: r.agentId, state: 'queued', at: now() })
          mailbox.accept(message, r.agentId)
        }
      }
      const s = store.entry(message.id)!.statuses.find((x) => x.machineId === self() && x.agentId === r.agentId)
      if (s) statuses.push(sentStatus(s))
    }
    if (message.file) {
      received.forget(message.id)
      arriving.delete(message.id)
    }
    saveQuietly()
    tellWindows(message.id)
    return { statuses }
  }

  /** The last turns that failed before a hand-over (`failedHere`). One handed over again is not looked at: what failed by
   *  now may be the turn it began itself. */
  const failedBefore = async (message: Message): Promise<FailedTurn[]> => store.entry(message.id) ? [] : failedHere(message.to)

  /** A hand-over's answer with those last turns, of the harnesses it reached alone: its sender learns nothing of another. */
  function withFailed({ statuses }: { statuses: Array<Omit<DeliveryStatus, 'ours'>> }, failed: readonly FailedTurn[]): Record<string, unknown> {
    const lastTurns = failed.filter(({ agentId }) => statuses.some((s) => s.agentId === agentId && s.state !== 'failed'))
    return { statuses, ...(lastTurns.length ? { lastTurns } : {}) }
  }

  /**
   * Another account's machine's request, through a tab shared with this account (sharedTabs.ts `answer`): only
   * `deliver` with a file's `file_begin` and `file_chunk` before it, `status`, `status_changed`, `activity` and `who`,
   * each against the tab's roster as this computer holds it and the relay's stamp.
   */
  async function answerTab(ctx: TabContext, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const roster = rosters?.current(ctx.sharedTabId)?.roster
    if (!roster) throw new MessageError('NOT_SHARED')
    const me = await signedInAs()
    switch (payload.action) {
      // Saying this machine pushes what becomes of it, as `statusOf` does.
      case 'deliver': return { ...await deliverFromTab(ctx, roster, me.accountId, payload), pushes: true }
      // A file with its message: its frames are no messages, never counted toward the tab's limits (call 6).
      case 'file_begin': return answerFile(ctx.sharedTabId, () => receiveTabFile(ctx, roster, me.accountId, payload))
      case 'file_chunk': return answerFile(ctx.sharedTabId, () => receiveChunk(payload, { stamped: ctx.from.machineId }))
      // Only what that machine sent: what became of anyone else's messages is not its to know.
      case 'status': return statusOf(payload, ctx.from.machineId)
      // Only for this machine's messages to that machine's harnesses, as the relay stamped it.
      case 'status_changed': return statusChanged(payload, ctx.from.machineId)
      // Only this machine's harnesses the tab lists under this account, and in another account's tab only those this
      // machine asked for (consentStore.ts): an unshared one, or one taken out, is never named to another account.
      // Another account's machine says its harnesses work, to the windows (tabActivity.ts): not a message, so never counted
      // toward the limits, and bounded by the pace `take` keeps.
      case 'activity': {
        const listed = (agentId: string) => roster.harnesses.some((h) => h.machineId === ctx.from.machineId && h.agentId === agentId)
        for (const a of activityIn.take(ctx.sharedTabId, ctx.from.machineId, payload.agents, listed, now())) {
          core.clients.windows({ type: SHARED_ACTIVITY_WINDOW_FRAME, payload: { ...a } })
        }
        return { ok: true }
      }
      case 'who': return whoAre(payload, (agentId) => roster.harnesses.some((h) => h.machineId === self() && h.agentId === agentId && h.accountId === me.accountId)
        && (roster.owner.accountId === me.accountId || consented(ctx.sharedTabId, agentId)), false)
      default: return unknownAction()
    }
  }

  /**
   * Another account's file frame, answered in its turn among the shared tab's file frames (`tabFrames`, call 12), this
   * computer's own file requests into the tab included, a refusal's too, so files take at most half of this computer's
   * relay socket for the tab whoever sends them. One whose answer would wait longer than its sender waits for it
   * (ANSWERS_WAITING) is refused at once, unread.
   */
  async function answerFile(sharedTabId: string, answer: () => FileProgress): Promise<Record<string, unknown>> {
    if (tabFrames.load(sharedTabId).waiting >= ANSWERS_WAITING) {
      throw new MessageError('tab_frames_waiting')
    }
    const answered = ((): { ok: FileProgress } | { error: unknown } => { try { return { ok: answer() } } catch (error) { return { error } } })()
    const end = await tabFrames.turn(sharedTabId, stopping.signal)
    end()
    if ('error' in answered) throw answered.error
    return answered.ok
  }

  /**
   * A message another account's harness handed over through a shared tab. Refused before anything reaches a pane when
   * the roster does not list its sender under the account the relay stamped, or lists a recipient here under another
   * account (tabDelivery.ts `checkHandedOver`, the plan's Review Focus 3); with a file not whole here, FILE_INCOMPLETE
   * (`fileHere`); over the tab's limits, failed RATE_LIMITED. On the account that shares the tab, logged under the desk
   * tab it is shared from, as its windows show it. Its sender is named as this computer names it everywhere else.
   */
  async function deliverFromTab(ctx: TabContext, roster: Roster, accountId: string, payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const parsed = parseMessage(payload.message)
    if (!parsed) throw new MessageError('INVALID_MESSAGE')
    const checked = checkHandedOver(roster, ctx, parsed, { accountId, machineId: self(), machineName, consented: (agentId) => consented(ctx.sharedTabId, agentId) })
    // A recipient this machine never put in the tab, or took out of it, is failed for good: the sender's roster may list
    // it for as long as the owner does, and tried again it would be refused every time.
    if ('refused' in checked) {
      if (checked.code) return failAll(parsed, checked.code, lineOf(MESSAGE_LINES, checked.refused))
      throw new MessageError(checked.refused)
    }
    // The name its header and log give the sender is the one `harness send` lists here (`namesOf`, `<account>/<name>-<id4>`),
    // made from the roster's entry and the agent id alone, never a name the sender wrote (the leader's decision 4: one
    // name in every place).
    const from = checked.message.from
    let message: Message = { ...checked.message, from: { ...from, name: namesOf([from]).get(key(from))! } }
    if (roster.owner.accountId === accountId) {
      const desk = shared?.deskTab(ctx.sharedTabId)
      if (!desk) throw new MessageError('desk_tab_unknown')
      message = { ...message, tabId: desk }
    }
    if (directory.on() && !await directory.refresh()) throw new MessageError('directory_unavailable_later')
    const failed = await failedBefore(message)
    // Before the limits: a hand-over refused until its file is here is tried again, and is not another message.
    fileHere(message)
    // Counted once per message, after the last wait: a hand-over repeated after a lost reply is not another message.
    if (!store.entry(message.id)) {
      const limited = overTabLimit(ctx, message)
      if (limited) return failAll(message, 'RATE_LIMITED', limited)
    }
    return withFailed(acceptHandedOver(message, ctx.from.userId), failed)
  }

  /** Why a message through a shared tab is over the tab's limits on this side, or null, counting it when it is not. */
  function overTabLimit(ctx: TabContext, message: Message): string | null {
    const sender = `${ctx.sharedTabId} ${message.from.machineId}/${message.from.agentId}`
    if (!senderTaken.room(sender, LIMITS.perSender, LIMITS.window, now())) return `its sender sent ${LIMITS.perSender} messages in 10 minutes`
    if (!tabTaken.room(ctx.sharedTabId, LIMITS.perTab, LIMITS.window, now())) return `its shared tab carried ${LIMITS.perTab} messages in 10 minutes`
    senderTaken.take(sender, LIMITS.perSender, LIMITS.window, now())
    tabTaken.take(ctx.sharedTabId, LIMITS.perTab, LIMITS.window, now())
    return null
  }

  /**
   * Every recipient here failed, as the answer, with nothing kept: a message over a limit is never written to the log
   * or the disk, or a listed member flooding the tab would push this computer's real history out of it (review of B2).
   * Handed over again, it is checked again.
   */
  function failAll(message: Message, code: string, reason: string): Record<string, unknown> {
    return { statuses: message.to.filter((r) => r.machineId === self()).map((r) => ({ messageId: message.id, machineId: self(), agentId: r.agentId, state: 'failed', code, reason, at: now() })) }
  }

  /**
   * What became of messages here, for the machine that asks, `from` as the relay's pairing record or the tab's sealed
   * sender names it, never the request: only the messages that machine sent. An id this machine does not hold as one of
   * them is answered `failed`, `EXPIRED`, with no recipient and no reason: its history let the message go, or it never
   * came, and the asker would otherwise wait on it for good. The answer is the same when the id is another sender's
   * message here, so it never tells one machine whether another's message exists, nor anything of it (#5299, the
   * spec's section 4). An asker that names no machine is told of none. Only ids of a message's shape are answered: any
   * other string came back as asked, markup or as long as a frame holds (final review). `pushes`: this machine pushes
   * what changes (`pushTo`), as its `deliver` answers say too, so the asker may ask less often.
   */
  function statusOf(payload: Record<string, unknown>, from: string | undefined): Record<string, unknown> {
    const ids = from && Array.isArray(payload.ids) ? payload.ids.filter(isMessageId).slice(0, 200) : []
    return { statuses: ids.flatMap((id): Array<Omit<DeliveryStatus, 'agentId'>> => {
      const entry = store.entry(id)
      return entry && sentBy(entry, from) ? entry.statuses.filter((s) => s.machineId === self()).map(sentStatus)
        : [{ messageId: id, machineId: self(), state: 'failed', code: 'EXPIRED', at: now() }]
    }), pushes: true }
  }

  /**
   * One push of what became of messages `machineId` sent, to that machine by the way their hand-over came (`route`): one
   * of this account's over the paired relay, another account's through a shared tab that lists it, whichever of its
   * messages. None while no way is known yet (the tabs not read): 'later', kept for the directory's read, as the
   * mailbox ends what waited 7 days before it (`start`). None to a machine no tab lists: that machine's asks bring the
   * statuses. One that answers UNKNOWN_ACTION is a release from before the push, which StatusPush then leaves alone for
   * an hour.
   */
  async function pushTo(machineId: string, statuses: DeliveryStatus[]): Promise<PushResult> {
    const message = statuses.map((s) => store.entry(s.messageId)?.message).find((m) => m !== undefined)
    const way = message && route(machineId, message)
    if (way === null) return 'later'
    if (!way || (way !== 'relay' && !way.tab)) return 'failed'
    const payload = { action: 'status_changed', statuses: statuses.map(sentStatus) }
    try {
      await (way === 'relay' ? rpc(at(machineId), payload, 10_000) : askTab(way.tab!, machineId, payload, 10_000))
    } catch (error) {
      if (!(error instanceof RefusedError && error.code === 'UNKNOWN_ACTION')) return 'failed'
      counts.count('pushes_refused')
      return 'refused'
    }
    counts.count('pushes_sent')
    return 'sent'
  }

  /**
   * A receiver's push of what became of this machine's messages there (#5299), so this machine need not ask every
   * 15 s. The pushing machine is `machineId`, the relay's pairing record or the tab's sealed sender, never the
   * payload's word: applyRemote then takes a status only for a message this machine sent and a recipient on that
   * machine. An asker that names no machine is refused, as `fromAsker` refuses one. Past PUSH_MAX, a push's statuses
   * are not read: a receiver sends no more in one, and a longer one would have this machine walk a list another
   * machine sized. Past PUSH_LIMIT pushes in PUSH_LIMIT_MS from that machine, a push is answered as taken and not read,
   * counted limited: before the push, statuses came only as answers to this machine's own asks, and another account's
   * machine could otherwise make this one write its state and tell every window as often as it liked (final review).
   * That machine is asked at the next look, within REMOTE_STATUS_MS, which brings what such a push said: a receiver
   * never sends a push again, and the safety ask 15 minutes on left a dropped "delivered" showing queued until then.
   */
  function statusChanged(payload: Record<string, unknown>, machineId: string | undefined): Record<string, unknown> {
    if (!machineId) notYours()
    // That machine pushes: what it says waits is its own word, never "too old" (`waitsOnOlder`).
    asks.pushed(machineId)
    if (!pushesTaken.take(machineId, PUSH_LIMIT, PUSH_LIMIT_MS, now())) {
      asks.askSoon(machineId)
      counts.count('pushes_limited')
      return { ok: true }
    }
    const statuses = Array.isArray(payload.statuses) ? payload.statuses.slice(0, PUSH_MAX) : []
    if (applyRemote(machineId, statuses)) saveQuietly()
    counts.count('pushes_received')
    return { ok: true }
  }

  /** This machine's agents' names, for the machine that asks (`ownMachine`: one of the account's own, which is also told each
   *  harness's state and summary; another account's never is, it has `activity` for what it may know): with `listed`, only those it may name. A harness in a
   *  shared tab's branch too, for that tab's note on the asking machine; no Git runs for any other. One of the account's own
   *  is also told this machine judges by the account's rules (`accountScope`), for it to tell an older one apart (the
   *  spec's section 7); another account's never learns which rules a machine of this account keeps. A harness this
   *  machine started for a guest is told to one of the account's own by its mark and its state alone: that one keeps it
   *  out of the account as this one does (directory.ts `account`), and its windows still show what it does. So is one
   *  working in another account's tab marked (`theirTab`, directory.ts `theirTab`): only this machine knows which tabs it
   *  asked for, and that one would otherwise take another account's roster's word. One of the account's own is refused
   *  until this machine knows its account and has read its tabs (`accountKnown`): before, it can mark nothing, and the
   *  asker would keep its harnesses as the account's for the minute it does not ask again (security review,
   *  2026-12-11); refused, it counts this machine as not heard from (`unheard`, `heard`). */
  async function whoAre(payload: Record<string, unknown>, listed: (agentId: string) => boolean = () => true, ownMachine = true): Promise<Record<string, unknown>> {
    if (ownMachine && !((directory.current() ?? await directory.refresh()) && accountKnown())) {
      throw new MessageError('DIRECTORY_UNAVAILABLE')
    }
    const ids = Array.isArray(payload.agentIds) ? payload.agentIds.filter((id): id is string => typeof id === 'string').slice(0, WHO_IDS) : []
    const sessions = ids.filter(listed).flatMap((agentId) => { const session = localAgent(agentId); return session ? [session] : [] })
    const guest = (session: RegisteredSession): boolean => ownMachine && !!session.guest
    const shared = new Set(sessions.filter((s) => !guest(s) && s.cwd && inSharedTab({ machineId: self(), agentId: s.agentId })).map((s) => s.cwd!))
    const [, now] = await Promise.all([readBranches([...shared]), ownMachine ? activityNow(sessions.map((s) => s.agentId), true) : Promise.resolve<Record<string, ActivityNow>>({})])
    return { agents: sessions.map((session) => {
      const state = ownMachine ? now[session.agentId] ?? { state: 'unknown' } : {}
      if (guest(session)) return { agentId: session.agentId, guest: true, ...state }
      const branch = session.cwd && shared.has(session.cwd) ? branches.get(session.cwd)?.branch : undefined
      const theirTab = ownMachine && directory.theirTab({ machineId: self(), agentId: session.agentId })
      return { agentId: session.agentId, name: core.agents.displayName(session) || session.agentId.slice(0, 8), engine: session.engine,
        ...(session.cwd ? { project: basename(session.cwd) } : {}), ...(branch ? { branch } : {}), ...(theirTab ? { theirTab: true } : {}), ...state }
    }), ...(ownMachine ? { accountScope: true } : {}) }
  }

  /** What this machine's harnesses are doing now, as its core says: their state and, unless it is to be kept back, one
   *  line on what each does: only for the agents the core reports (it reports none that is not live). */
  async function activityNow(agentIds: string[], withSummary: boolean): Promise<Record<string, ActivityNow>> {
    if (!agentIds.length) return {}
    // A core that cannot say names none: each is then not known.
    const [states, lines] = await Promise.all([core.agents.activity(agentIds).catch((): Record<string, ActivityState> => ({})), withSummary ? core.agents.summaries(agentIds) : Promise.resolve<Record<string, string>>({})])
    return Object.fromEntries(Object.entries(states).map(([agentId, state]) => [agentId, { state, ...(lines[agentId] ? { summary: lines[agentId] } : {}) }]))
  }

  /**
   * Every harness of one of this account's desk tabs, shared or not, with what it does now (`tab_activity`, the sidebar's
   * rows): this machine's from the core; the account's other machines' by `who`, which they answer with state and summary,
   * `away` for one that does not answer within WHO_WAIT_MS; other accounts' from what their machines told
   * (tabActivity.ts), for a tab shared with them. Nothing here needs shared tabs to be running.
   */
  async function tabActivity(tabId: string): Promise<Record<string, unknown>> {
    if (!messagingOn()) throw new MessageError('MESSAGES_OFF')
    // The account, which tells another account's harness from its own (`foreign`).
    await signedInAs()
    const onDesk = (): DirectoryTab | undefined => directory.current()?.tabs.find((t) => t.id === tabId)
    // A tab it does not know may be new: the desk is read again for it, but not more than once in MISSED_TAB_READ_MS, so ids a window
    // makes up cannot drive reads of the backend.
    if (!onDesk() && now() - missedTabAt >= MISSED_TAB_READ_MS) { missedTabAt = now(); await directory.refresh() }
    const tab = onDesk()
    if (!tab) throw new MessageError('NOT_A_TAB')
    const byMachine = new Map<string, string[]>()
    for (const m of tab.panes.filter((p) => !foreign(p))) byMachine.set(m.machineId, [...(byMachine.get(m.machineId) ?? []), m.agentId])
    const known = new Map<string, ActivityNow & { away?: true }>()
    await Promise.all([...byMachine].map(async ([machineId, agentIds]) => {
      if (machineId === self()) {
        const now = await activityNow(agentIds, true)
        for (const agentId of agentIds) known.set(`${machineId} ${agentId}`, now[agentId] ?? { state: 'unknown' })
        return
      }
      const answer = await within(rpc(at(machineId), { action: 'who', agentIds }, WHO_WAIT_MS), WHO_WAIT_MS)
      // An answer that names no state is a daemon from before them: its harnesses are not away, only not known.
      const heard = new Map((Array.isArray(answer?.agents) ? answer.agents as Record<string, unknown>[] : []).map((a) => [a.agentId, a]))
      for (const agentId of agentIds) {
        const a = heard.get(agentId)
        const summary = cleanSummary(a?.summary)
        known.set(`${machineId} ${agentId}`, { state: ACTIVITY_STATES.has(a?.state as ActivityState) ? a!.state as ActivityState : 'unknown',
          ...(summary ? { summary } : {}), ...(answer ? {} : { away: true as const }) })
      }
    }))
    return { harnesses: tab.panes.map((m) => ({ machineId: m.machineId, agentId: m.agentId,
      ...(foreign(m) ? (tab.sharedTabId ? activityIn.of(tab.sharedTabId, m.machineId, m.agentId, now()) : undefined) ?? { state: 'unknown' }
        : known.get(`${m.machineId} ${m.agentId}`)) })) }
  }

  function history(payload: Record<string, unknown>): Record<string, unknown> {
    const tabId = typeof payload.tabId === 'string' && payload.tabId ? payload.tabId : null
    const limit = typeof payload.limit === 'number' && payload.limit > 0 ? Math.min(payload.limit, LIMITS.history) : 200
    // An entry once in each tab it is under here (store.ts `rows`), each row's `tabId` that tab, and `otherTabs` the
    // other end's where that end is not in it (the plan's call 1). A key command's entry has no words: its keys are what
    // the log shows (agent_messages.dart reads `keys` for its line).
    return { messages: store.rows(tabId).slice(-limit).map(({ entry: { message: { text, ...rest }, statuses }, tabId: under, other }) =>
      ({ ...rest, tabId: under, ...(rest.keys ? {} : { text }), statuses: statuses.map(shownStatus), ...(other ? { otherTabs: other } : {}) })) }
  }

  /**
   * Which of [payload]'s ids are messages this computer delivered to its agent `agentId`, for the owner's phone to tell a
   * row of that agent's chat as a teammate's (#6168): each with its head as it was drawn for that agent, its sender, and
   * the hash of the text typed into it, when it was typed; and in `others`, those it knows as messages that never went to
   * that agent, so a row heading one is the person's. At most `DELIVERED_IDS` an ask.
   */
  function delivered(payload: Record<string, unknown>): Record<string, unknown> {
    const agentId = typeof payload.agentId === 'string' ? payload.agentId : ''
    const ids = agentId && Array.isArray(payload.ids) ? payload.ids.filter(isMessageId).slice(0, DELIVERED_IDS) : []
    const messages: Array<Record<string, unknown>> = [], others: string[] = []
    for (const id of ids) {
      const entry = store.entry(id)
      if (!entry) continue
      const { message } = entry
      if (!message.to.some((to) => to.machineId === self() && to.agentId === agentId)) { others.push(id); continue }
      if (!entry.statuses.some((s) => s.machineId === self() && s.agentId === agentId && s.state === 'delivered')) continue
      const typed = entry.typed?.[agentId]
      messages.push({ id, head: header(message, account?.accountId, fromTabOf(message, agentId)), from: shown(message.from.name), fyi: !!message.fyi,
        ...(typed ? { typed } : {}) })
    }
    return { messages, others }
  }

  /**
   * Inbox files nothing here is waiting to deliver, from a service that stopped or a daemon long gone (the inboxes
   * are every daemon's on this computer): removed once they are old enough not to be another live daemon's
   * delivery in the making, which that daemon puts back anyway.
   */
  function sweep(): void {
    const ours = new Set([
      ...store.state.local.filter((d) => d.state === 'queued' && d.pane).map((d) => `${d.pane}/${d.key}`),
      ...Object.values(store.state.notes).map((n) => `${n.pane}/${n.key}`),
    ])
    for (const entry of inbox.entries()) {
      if (!ours.has(`${entry.pane}/${entry.key}`) && now() - entry.at > SWEEP_AFTER_MS) inbox.withdraw(entry.pane, entry.key)
    }
  }

  /**
   * The files' sweep (send-file design, "Sweep"): at start in every mode, then hourly from the tick, which runs only
   * while awake (off costs nothing: cli/AGENTS.md); its first tick after waking sweeps once the hour has gone by. The
   * spool keeps the copies a hand-over or a send holds; the received folder gives way only for files whose message
   * reached its panes here, or never came (`fileMessage`). Each rule that deleted anything is one `swept` line; a
   * folder it cannot read is one line with its code alone (an fs error's words carry the path), and the next sweep
   * tries again.
   */
  function fileSweep(): void {
    const at = lastFileSweep = now()
    try {
      // fileSpool.ts gives one total, for its idle parts and its copies no longer needed alike.
      const { count, bytes } = spool.sweep((id) => sealing.has(id) || store.state.fileOutbox.some((o) => o.messageId === id), at)
      if (count) console.log(fileLog({ kind: 'swept', where: 'spool', rule: 'done', files: count, bytes }))
    } catch (error) {
      sweepFailed('spool', error)
    }
    try {
      for (const { rule, count, bytes } of received.sweep(fileMessage, at)) console.log(fileLog({ kind: 'swept', where: 'received', rule, files: count, bytes }))
    } catch (error) {
      sweepFailed('received', error)
    }
  }

  function sweepFailed(where: 'spool' | 'received', error: unknown): void {
    console.log(`[agent-files] sweep failed · ${where} · ${String((error as NodeJS.ErrnoException | null)?.code ?? 'ERROR')}`)
  }

  function saveQuietly(): void {
    store.saveSoon()
  }

  // ── tabs shared with other accounts ──────────────────────────────────────────────────────────────

  /** The shared tabs this computer holds, read from its file once it first wakes; null until then, or when the file
   *  cannot be read, which leaves shared tabs unavailable and Agent Messages as they were. */
  let rosters: RosterStore | null = null
  /** The harnesses this account asked to have in a shared tab, from this machine (consentStore.ts), which Share reads. */
  let consent: ConsentStore | null = null
  /** The notices the person has not dismissed (noticeStore.ts), kept across sleep with the same writer. */
  let notices: NoticeStore | null = null
  /** Whether this machine asked for one of its harnesses in a tab (consentStore.ts). */
  const consented = (sharedTabId: string, agentId: string): boolean => !!consent?.keys().has(consentKey(sharedTabId, self(), agentId))
  /** Shared tabs, while awake only: asleep, no relay socket stays open and nothing about them runs. */
  let shared: SharedTabs | null = null
  /** A read of the shares the directory's read asked for while none had been read, until it settles. */
  let sharesAsked: Promise<void> | null = null
  let sharesRev = 0
  let sharesTimer: ReturnType<typeof setTimeout> | null = null
  let stopFrames: (() => void) | null = null
  let account: { accountId: string; email: string } | null = null
  const machineKeys = new Map<string, { pub: string; at: number }>()

  /** The account signed in here, as the core says it (`core.account.identity`): a sign-in to another account starts a
   *  new daemon, so it is asked once. Never read from the backend here: in its process this service may call only the
   *  routes the core allows it (core/api.ts `MESSAGES_BACKEND_ROUTES`). */
  async function signedInAs(): Promise<{ machineId: string; accountId: string; email: string }> {
    if (!account) {
      account = await core.account.identity()
      // Known at last: the tabs are merged again by it, which rosters are its own and which tabs another account's.
      if (account) directory.rebuild()
    }
    if (!account) throw new MessageError('ACCOUNT_UNAVAILABLE')
    return { machineId: self(), accountId: account.accountId, email: account.email }
  }

  /** An `agent_messages` request to another machine of this account, over the paired relay (an authenticated
   *  channel): its answer; its refusal as `{ error: { code } }`, which this computer words by its code alone (#5378);
   *  null when it cannot be asked. A forwarded add that machine refused was told as a machine away (review of A1,
   *  2026-10-15). */
  async function askMachine(machineId: string, payload: Record<string, unknown>): Promise<Record<string, unknown> | null> {
    try { return await rpc(at(machineId), payload, 8_000) } catch (error) {
      return error instanceof RefusedError ? { error: { code: error.code } } : null
    }
  }

  /** A machine of this account's key for a shared tab's roster: this one's from the gateway, another's as that machine
   *  reports it (`tab_pub`); null when it cannot be asked. */
  async function machineKey(machineId: string): Promise<string | null> {
    if (machineId === self()) return core.account.tabKey.publicKey().catch(() => null)
    const known = machineKeys.get(machineId)
    if (known && now() - known.at < MACHINE_KEY_MS) return known.pub
    const answer = await askMachine(machineId, { action: 'tab_pub' })
    if (typeof answer?.pub !== 'string') return null
    machineKeys.set(machineId, { pub: answer.pub, at: now() })
    return answer.pub
  }

  /** This account's machines, as its directory lists them; null while it cannot be read. */
  async function ownMachines(): Promise<string[] | null> {
    const read = await directory.refresh()
    return read && [...read.machines.keys()]
  }

  /** The owner's panes in a desk tab, named as its teammates see them; null while the tabs cannot be read. */
  async function ownPanes(tabId: string): Promise<Array<{ machineId: string; agentId: string; name: string; engine: string }> | null> {
    const tabs = await directory.refresh()
    if (!tabs) return null
    // Only the desk's own panes: the members' harnesses merged into the tab (sharedDirectory.ts) are theirs to add.
    const panes = (tabs.tabs.find((t) => t.id === tabId)?.panes ?? []).filter((p) => !p.accountId)
    await learnNames(panes, true)
    return panes.map((m) => { const t = teammate(m); return { machineId: m.machineId, agentId: m.agentId, name: t.name, engine: t.engine } })
  }

  /**
   * This computer's harnesses in each held tab, as working or not, to the tab's machines of other accounts; a peer
   * that does not know `activity` (a 1b daemon) is left alone for a while (tabActivity.ts).
   */
  async function shareActivity(): Promise<void> {
    if (!shared || !rosters) return
    const held = rosters.all()
    if (!held.length) return
    const me = await signedInAs().catch(() => null)
    if (!me) return
    for (const roster of held) {
      // The same harnesses `who` names: this account's here, and in another account's tab only those this machine asked for.
      const mine = roster.harnesses.filter((h) => h.machineId === self() && h.accountId === me.accountId
        && (roster.owner.accountId === me.accountId || consented(roster.sharedTabId, h.agentId)))
      const peers = [...new Set([...roster.harnesses.filter((h) => h.accountId !== me.accountId).map((h) => h.machineId),
        ...(roster.owner.accountId !== me.accountId ? [roster.owner.machineId] : [])])]
      if (!mine.length || !peers.length) continue
      // The account may keep the summary from other accounts: then it is not even read, and one sent before is replaced.
      const agents = activityOut.due(roster.sharedTabId, now(), await activityNow(mine.map((h) => h.agentId), !summaryHidden()))
      if (!agents.length) continue
      await Promise.all(peers.filter((m) => !activityOut.refusing(roster.sharedTabId, m, now())).map(async (machineId) => {
        try { await askTab(roster.sharedTabId, machineId, { action: 'activity', sharedTabId: roster.sharedTabId, agents }, 5_000) }
        catch (error) { if (error instanceof RefusedError && error.code === 'UNKNOWN_ACTION') activityOut.refused(roster.sharedTabId, machineId, now()) }
      }))
    }
  }

  /** The windows' `shared_tabs_changed`, once for a burst of changes: a refresh that takes a roster, alerts and announces
   *  sends one frame, not three. */
  function tellShares(): void {
    // Nothing is told while shared tabs are down: the rosters file outlives sleep, but the windows read `shares` as it wakes.
    if (!shared || sharesTimer) return
    sharesTimer = setTimeout(() => {
      sharesTimer = null
      core.clients.windows({ type: SHARED_TABS_WINDOW_FRAME, payload: { rev: ++sharesRev } })
    }, SHARES_COALESCE_MS)
    sharesTimer.unref?.()
  }

  function sharedUp(): void {
    if (shared) return
    // Each roster saved: the consent follows what the rosters list (a harness the owner took out needs asking again),
    // and Share derives its observers again from both. The consent changed, the directory is merged again: a harness
    // taken out leaves another account's tab here at once (sharedDirectory.ts), its note and its deliveries with it.
    try {
      // One writer for the file, kept across sleep: a closed SharedTabs that still adds a notice must not write a stale list over the new one's.
      notices ??= new NoticeStore(join(stateDir, 'shared-tabs-notices.json'), now)
      consent ??= new ConsentStore(join(stateDir, 'shared-tabs-consent.json'), now, () => { options.observers?.(); directory.rebuild() })
      rosters ??= new RosterStore(join(stateDir, 'shared-tabs.json'), now, (kind) => {
        if (kind === 'tabs') {
          if (rosters) consent?.reconcile((id) => rosters?.current(id)?.roster ?? null)
          // A tab left, removed or revoked takes what was sent and heard for it.
          const held = new Set((rosters?.all() ?? []).map((r) => r.sharedTabId))
          activityOut.prune(held)
          activityIn.prune(held)
          options.observers?.()
        }
        tellShares()
      })
    } catch { return }
    const tabs = new SharedTabs({ key: core.account.tabKey, relay: core.account.tabRelay, store: rosters,
      backend: (method, path, body) => core.account.backend(method, path, body), self: signedInAs, ownPanes, machineKey, askMachine, ownMachines, consent,
      requests: new RequestStore(join(stateDir, 'shared-tabs-requests.json'), now), changed: () => directory.rebuild(),
      ...(notices ? { notices } : {}), announce: tellShares, answer: answerTab,
      // A session with another account's machine opened: what waits for it goes now, not at its next try.
      opened: (_id, machineId) => { void handOver(undefined, machineId) }, now })
    shared = tabs
    stopFrames = options.onTabFrame?.((event) => { void tabs.onFrame(event).catch(() => {}) }) ?? null
    // Read once as it wakes, even holding no tab: a computer that was away when the person accepted a tab on another of
    // their computers missed that one's word (`tab_pin_changed`), and would otherwise take the pin only at the next
    // unrelated `desk_changed` (review of A2, 2026-10-15). One read, and no timer while nothing is held.
    void tabs.refresh().catch(() => {})
  }

  /** Read the shares again and open every held tab's relay, for a new core while awake. A computer that holds no tab
   *  reads nothing more for them: the next `desk_changed` would tell it. */
  function refreshShared(): void {
    if (shared && rosters?.all().length) void shared.refresh().catch(() => {})
  }

  function sharedDown(): void {
    // Down first: closing saves the rosters, and a save while asleep must not arm the windows' timer again.
    const tabs = shared
    shared = null
    if (sharesTimer) clearTimeout(sharesTimer)
    sharesTimer = null
    stopFrames?.()
    stopFrames = null
    tabs?.close()
  }

  /** Shared tabs, for a request: only while awake, and with their file read. */
  function awakeShares(): { shared: SharedTabs; rosters: RosterStore } {
    if (!messagingOn() || mode !== 'awake') throw new MessageError('MESSAGES_OFF')
    if (!shared || !rosters) throw new MessageError('shares_file_unreadable')
    return { shared, rosters }
  }

  async function shareAction(payload: Record<string, unknown>): Promise<Record<string, unknown>> {
    const { shared, rosters } = awakeShares()
    // The account first, for every action: each one acts as it, or reads what only it may (sharedTabs.ts `self`). Asked
    // first, a core from before shared tabs is told as the restart it needs (services/messagesProcess.ts), not as the
    // backend or a route that core refuses, which differ from one action to the next.
    await signedInAs()
    switch (payload.action) {
      case 'share_tab': return shared.share(String(payload.tabId), String(payload.name ?? ''))
      case 'share_invite': return shared.invite(String(payload.sharedTabId), payload.emails as string[], payload.days as 7 | 30 | 90)
      case 'share_revoke': return shared.revoke(String(payload.inviteId)).then(() => ({ ok: true }))
      case 'share_accept': return shared.accept(String(payload.inviteId), typeof payload.ownerPub === 'string' ? payload.ownerPub : undefined)
      case 'share_add': return shared.addHarness(String(payload.sharedTabId), payload.harness as { machineId: string; agentId: string; name: string; engine: string }, payload.forwarded === true)
      case 'share_remove': return shared.removeHarness(String(payload.sharedTabId), String(payload.machineId), String(payload.agentId), payload.forwarded === true)
      case 'share_remove_member': return shared.removeMember(String(payload.sharedTabId), String(payload.accountId)).then(() => ({ ok: true }))
      case 'share_notice_dismiss': {
        const id = String(payload.id ?? '')
        if (shared.dismissNotice(id) || rosters.dismiss(id)) return { ok: true }
        throw new MessageError('notice_gone')
      }
      case 'share_leave': return shared.leave(String(payload.sharedTabId)).then(() => ({ ok: true }))
      case 'share_stop': return shared.stop(String(payload.sharedTabId)).then(() => ({ ok: true }))
      // The tab's authority moves to this computer, with a key change the old one signs when it can be asked.
      case 'share_move': return shared.move(String(payload.sharedTabId))
      // Trust a tab's owner again without a new invitation: the check shows the fingerprint, the confirm pins that key.
      case 'share_retrust_check': return shared.retrustOffer(String(payload.sharedTabId))
      // The tasks of a tab this computer holds, found with this computer's own `gh` login (tasks.ts).
      // `tabId`: a desk tab of this account, shared or not (`tasksOfTab`); `sharedTabId`: a held one. Both: the shared tab's own
      // id wins, as the one a roster names; a desk id beside it is only the window's hint.
      case 'share_tasks': return (payload.sharedTabId === undefined && typeof payload.tabId === 'string' ? tasksOfTab(payload.tabId) : tasksOf(String(payload.sharedTabId))).then((result) => ({ ...result }))
      // Each harness of a held tab with its repo and branch, for People (sharedWho).
      case 'share_who': return sharedWho(String(payload.sharedTabId))
      case 'share_retrust': return shared.retrust(String(payload.sharedTabId), typeof payload.ownerPub === 'string' ? payload.ownerPub : '')
      default: /* shares */ {
        const me = await signedInAs()
        // `api: 2` tells a window this daemon sends `shared_tabs_changed`; `tabId` is the desk tab of a roster this account owns.
        const invites = await shared.invites(), untrusted = await shared.untrusted()
        // Left out when it is not known, never a list that only looks whole: `harness new --tab` then refuses (#5656).
        const deskTabs = shared.listedDeskTabs()
        // `pendingInvites` carries the ids that revoke an invitation, which only the owner's shares list.
        return { api: 2, version: VERSION, me: { accountId: me.accountId, email: me.email, machineId: me.machineId },
          rosters: shared.rosters().map((r) => {
            const own = r.owner.accountId === me.accountId
            return { ...r, tabId: own ? shared.deskTab(r.sharedTabId) : null, pendingInvites: own ? shared.pendingInvites(r.sharedTabId) : [] }
          }),
          invites, alerts: rosters.alerts(), pending: shared.pending(), notices: shared.notices(), untrusted, ...(deskTabs ? { deskTabs } : {}), activity: activityIn.snapshot(now()) }
      }
    }
  }

  const stopHearing = core.turns.onDelivery((event: TurnDelivery) => mailbox.observe(event))
  // Asleep, a changed desk is read when it wakes, not now. Shared tabs read theirs after the desk, whose panes they take.
  // A machine created, renamed or deleted changes the panes and names the directory lists, as a changed desk does.
  const stopNotices = core.account.onNotice((notice) => {
    if ((notice.type === 'desk_changed' || notice.type === 'machines_changed') && !asleep()) {
      void directory.refresh(true).then(() => shared?.refresh()).catch(() => {})
    }
  })

  // Started only as it wakes, when it is stopped: never twice.
  const startTick = (): void => {
    timer = setInterval(() => {
      notesPump()
      void shareActivity().catch(() => {})
      void handOver()
      if (wakeAsk || now() - lastRemoteStatus >= REMOTE_STATUS_MS) { lastRemoteStatus = now(); void remoteStatus() }
      if (now() - lastFileSweep >= LIMITS.fileSweep) fileSweep()
    }, TICK_MS)
    timer.unref?.()
  }
  const stopTick = (): void => {
    if (timer) clearInterval(timer)
    timer = null
  }

  /**
   * Run what this computer calls for now: everything while it is signed in with Agent Messages on; while they are off,
   * the notes withdrawn, what waits held and then failed by the mailbox's look, which stops once nothing waits, and
   * a watch on the setting's file to wake it; signed out, nothing. Every computer runs this service: one with it off,
   * or never signed in, paid a read of the account's tabs every 15 s and three timers for messages it could never
   * carry (2026-10-12).
   */
  function wake(): void {
    if (!running) return
    const next = !core.account.signedIn() ? 'signedOut' : readSetting() ? 'awake' : 'off'
    if (next === mode) return
    // The switch turned on or off here while this computer holds a shared tab: Share grants or takes back the tabs'
    // views at once (it reads the same switch), not at its next 30 s look. Never at start, nor without a tab: that
    // would start Share's process on every computer.
    const flipped = (mode === 'awake' && next === 'off') || (mode === 'off' && next === 'awake')
    const tellShare = (): void => { if (flipped && rosters?.all().length) options.observers?.() }
    mode = next
    if (next === 'awake') {
      wakeAsk = true
      unwatch?.()
      unwatch = null
      directory.start()
      // The account names an unshared tab's key in its agents' notes: they are looked at again once it is known.
      void signedInAs().then(() => notesPump(), () => {})
      mailbox.resume()
      startTick()
      sharedUp()
      tellShare()
      return
    }
    directory.stop()
    stopTick()
    sharedDown()
    tellShare()
    if (next === 'signedOut') {
      unwatch?.()
      unwatch = null
      mailbox.pause()
      return
    }
    // Never watching yet: it was awake, signed out or not running, and none of those watches.
    unwatch = (options.watchSetting ?? watchSettingFile)(settingsFile, later)
    mailbox.refuseAll()
    notesPump()
    // The mailbox looks on only while something here waits to be held and then failed; it stops itself after.
    if (mailbox.waiting()) mailbox.resume()
    else mailbox.pause()
  }

  return {
    requests: {
      agent_messages: (payload, asker) => Promise.resolve().then(async () => {
        if (!asker.owner) throw new MessageError('OWNER_REQUIRED')
        // A pane is only this machine's to name, and `show`'s name only this machine's CLI to resolve; a hand-over, its
        // status and its names are another machine's daemon's to ask, over the relay, never a process here's.
        const fromHere = ['send', 'keys', 'resolve', 'start_outcome'].includes(String(payload.action))
        if (['send', 'keys', 'resolve', 'start_outcome', 'deliver', 'press_keys', 'status', 'status_changed', 'who', 'started', 'starter_stopped', 'starters_live', 'children_live', 'tab_pub', 'tab_pin', 'tab_pin_changed', 'tab_keychange'].includes(String(payload.action)) && asker.local !== fromHere) {
          throw new MessageError(fromHere ? 'LOCAL_ONLY' : 'REMOTE_ONLY')
        }
        // The person's own windows, here or over the relay, manage shared tabs; another of the owner's machines asks
        // only `share_add` and `share_remove`, for a harness of this one, marked `forwarded` (sharedTabs.ts `addHarness`,
        // `removeHarness`).
        if (SHARE_ACTIONS.includes(String(payload.action))) return shareAction(payload)
        switch (payload.action) {
          case 'send': return send(payload)
          // `harness keys` from the pane of any harness of the account (keySend.ts); its keys for a harness here, from
          // another of the owner's machines (keyPress.ts). An older sender's `press` and `press_account`, which judged by
          // a tab's leader, are no requests: it hears UNKNOWN_ACTION, and nothing is pressed (#5165).
          case 'keys': return keySend(payload)
          // `harness show <Name-xxxx>`: which harness of the account that is, and on which computer.
          case 'resolve': return resolve(payload)
          // Saying this machine pushes what becomes of it, as `statusOf` does.
          case 'deliver': return { ...await deliver(payload, asker), pushes: true }
          case 'press_keys': return press(payload, asker)
          case 'status': return statusOf(payload, asker.machine?.machineId)
          case 'status_changed': return statusChanged(payload, asker.machine?.machineId)
          case 'who': return whoAre(payload)
          case 'started': return started(payload, asker)
          case 'starter_stopped': return starterStopped(payload, asker)
          case 'starters_live': return startersLive(payload, asker)
          // Before a close, from the person's own CLI, window or phone; and its ask of another computer (closeChildren.ts).
          case 'children': return closeChildren.children(payload, asker)
          case 'children_live': return closeChildren.childrenLive(payload, asker)
          // "Only" from the person, and its ask of another computer, which `from` tells apart (closeChildren.ts).
          case 'keep_children': return closeChildren.keep(payload, asker)
          // How a `harness new` here went with its tab, for this daemon's log: a word of its list, or nothing (startLog.ts).
          case 'start_outcome':
            if (!isStartWord(payload.word)) return unknownAction()
            console.log(startLogLine(payload.word))
            return { ok: true }
          // From a pane here, or another of the owner's machines over the relay: `tell` tells them apart.
          case 'tell': return tell(payload, asker)
          // A file sent with a message: from `harness send --file` in a pane here before its `send` (command.ts), or from
          // another of the owner's machines before its `deliver`, over the paired relay.
          case 'file_begin': return asker.local ? fileBegin(payload) : receiveFile(payload, asker)
          case 'file_chunk': return asker.local ? fileChunk(payload) : receiveChunk(payload, { asker })
          // A program acting for the person, here or on another of the owner's machines (replyLocal.ts).
          case 'reply_local': return replyLocal(payload)
          case 'history': return history(payload)
          case 'delivered': return delivered(payload)
          // The windows' sidebar: every harness of a desk tab, shared or not, with its state and one line on what it does.
          case 'tab_activity': return tabActivity(String(payload.tabId))
          case 'tab_pub': return { pub: await core.account.tabKey.publicKey() }
          // Only another machine of this account: the same trust as `tab_pub` (sharedTabs.ts `pull`).
          case 'tab_pin': return awakeShares().shared.pinOf(String(payload.sharedTabId))
          case 'tab_pin_changed': return awakeShares().shared.pinChanged(String(payload.sharedTabId)).then(() => ({ ok: true }))
          // Only another machine of this account, and answered only by the computer the tab is shared from: a window or a
          // process here never has this machine sign a key over to another (sharedTabs.ts `keyChange`).
          case 'tab_keychange': return awakeShares().shared.keyChange(String(payload.sharedTabId), payload.nextPub, payload.machineId)
          default: return unknownAction()
        }
      }).catch((error: unknown) => {
        // This computer's own clients (`harness send`, `tell`, `reply`) rebuild the line from its kind and parts (rpc.ts
        // `refusalOf`); another computer hears the code alone, so neither leaves it (#5378).
        // A failure not foreseen has a line of its own, with its kind for this computer's clients: with none, rpc.ts would
        // word it as no line of the table (#5378).
        const answer = error instanceof MessageError
          ? { error: error.code, detail: error.message, ...(asker.local ? { kind: error.kind, fill: error.fill } : {}) }
          : { error: 'MESSAGES_UNAVAILABLE', detail: lineOf(MESSAGE_LINES, 'MESSAGES_UNAVAILABLE'), ...(asker.local ? { kind: 'MESSAGES_UNAVAILABLE' } : {}) }
        // A file a pane here was refused to send: its measure, by its code alone (files.ts `fileLog`).
        const fileRefused = asker.local && (payload.action === 'file_begin' || payload.action === 'file_chunk' || (payload.action === 'send' && payload.transfer !== undefined))
        if (fileRefused) console.log(fileLog({ kind: 'refused', code: answer.error }))
        // Never the name asked for or the computer named: what a person or an agent wrote stays out of the log. One line a
        // refusal: a file's is its own line above. A `show` of a name no harness has is no refusal: the CLI shows by it
        // as before (agentClient/commands.ts).
        const refused = payload.action === 'resolve' && answer.error === 'UNKNOWN_RECIPIENT' ? undefined : ACCOUNT_REFUSALS.get(answer.error)
        if (refused && !fileRefused && !['keys', 'press_keys'].includes(String(payload.action))) console.log(`[agent-messages] refused · ${answer.error}`)
        // A `harness send` (a file's first request among them, refused for what its message would be) or `harness show`
        // refused for whom it names. NOT_YOURS is counted where it is found (`fromAsker`).
        if (refused && asker.local && (payload.action === 'send' || payload.action === 'file_begin' || payload.action === 'resolve')) {
          core.count?.(`agent_messages_refused_${refused}`)
        }
        return answer
      }),
    },
    canWrite: (deliveryId) => mailbox.canWrite(deliveryId),
    reconnected: () => {
      mailbox.takeBackAttempts()
      const was = mode
      wake()
      // The relay sockets were the old core's gateway's: a new one has none, and waking again (the mode unchanged)
      // would not open them. Waking from asleep has just done so.
      if (was === 'awake' && mode === 'awake') refreshShared()
    },
    settingsChanged: later,
    start: () => {
      running = true
      mailbox.start()
      sweep()
      fileSweep()
      wake()
    },
    stop: () => {
      running = false
      mode = null
      stopping.abort()
      for (const timer of sleeps) clearTimeout(timer)
      sleeps.clear()
      unwatch?.()
      unwatch = null
      stopTick()
      stopHearing()
      stopNotices()
      statusPush.stop()
      sharedDown()
      mailbox.stop()
      directory.stop()
    },
  }
}
