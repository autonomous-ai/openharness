// Everything the cable session needs from the rest of the daemon, in one place.
//
// The session owns the protocol and nothing else; this owns the answers. Keeping them apart is what lets
// the protocol be tested against a fake host — the alternative is a suite that needs tmux, a microphone
// and a network to prove that `hello` gets a `welcome`.
//
// Nothing here is new machinery. The agent list is the registry the web and the backend socket already
// read, the router is the one the backend already calls for remote machines, and the turn events arrive
// as the very `commander_event` cards the WiFi device receives — teed at the socket rather than emitted
// again here, so the two device surfaces cannot drift.
//
// Which machine an agent is on, and every turn, stop and answer sent to it, is the fleet's router
// (services/fleetRouter.ts), shared with ⌘K and the window's voice route. This host asks it through the
// core's port (`wiring.fleet`), never holding it (step D1): a dial in a process of its own asks the same
// port across the service link. It keeps a router of its own for this computer alone, and uses it
// whenever the fleet cannot answer — off, or its call failed — as the dial did before the fleet was a
// service. Its tests give it a bare fleet to route over by itself.
import { coreAnswer, coreReviewed, dialCommandCard } from './dialCommand.js'
import { join } from 'node:path'
import { accountHome } from '../lib/accountHome.js'
import { notificationReadToken, type UnreadNotification } from '../lib/notificationRead.js'

import type { RegisteredSession } from '../lib/registry.js'
import { loadImage, readRelease, shouldOffer, type FirmwareRelease, type ReleaseRead } from './fwPush.js'
import { routeVoiceTask, type RouterAgent, type RouterContinuity } from '../lib/voiceRouter.js'
import { env } from '../config/env.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { AuthSessionError } from '../lib/authSession.js'
import { DeviceLine } from './deviceLine.js'
import { maskSecrets } from '../lib/secretMask.js'
import { FleetRouter, when } from '../services/fleetRouter.js'
import type { ForkResult } from '../core/api.js'
import type { FleetRouting } from '../services/fleet.js'
import { ServiceUnavailableError } from '../core/serviceHost.js'

import { askCodex, ChiefCodex } from './chiefCodex.js'
import { checkDelivery } from './chiefDelivery.js'
import { ChiefPeers, type ProgressCard } from './chiefFeed.js'
import type { ChiefSignal } from './chiefSignal.js'
import { chiefCard, ChiefSupervisor } from './chiefSupervisor.js'
import { openProject } from './chiefThreads.js'
import { readPages } from './chiefPages.js'
import { chiefPassage } from './chiefPassage.js'
import { askChiefQuestion, chiefProvision } from './chief.js'
import { factFields } from './chiefFacts.js'
import { groups, projectEvidence } from './chiefProjects.js'
import { ChiefLearning, rewardWorker } from './chiefLearning.js'
import { ChiefPolicy, chiefFile } from './chiefPolicy.js'
import type { PlayerSession, PlayerStatus } from './playerLibrary.js'
import type { ActivitySnapshot, AppSwarms, CableAgent, CableHost, CableMachine, CableMachineSource, CableSwarm, CableTile, ClarifyOutcome, DialAgent, DialStatus, FollowCause, OpenReason, RouteDecision, SendOutcome } from './cableSession.js'
import type { TranscribeOptions, Transcription } from './voiceSegments.js'
import { VOICE_STREAM_PATH, type VoiceStreamDial } from './voiceStream.js'
import type { WindowRoute } from './windowRoute.js'
import type { SelectionCommand, SelectionResult } from './windowSelection.js'
import type { VisitCommand, VisitResult } from './windowVisit.js'
import type { FormCommand, FormResult } from './windowForm.js'
import type { VoiceEnd } from './dialUsage.js'
import type { MenuKey } from './limitMenu.js'
import type { DialRang } from './dialRangFile.js'
import type { NeedRow } from './needs.js'
import { hour24, localOffsetMin } from './dialClock.js'
import type { PinAnswer, ReplyPin } from './notices.js'
import type { PetStore } from './pets/store.js'
import { LANE_SESSION_OVER, LANE_TOKEN_UNAVAILABLE, type MachineFleet } from './machineFleet.js'
import type { ReviewedAnswer, AnswerReceipt } from './questionInbox.js'
import { isTier, type Tier } from '../lib/notifyTier.js'
import { notNewsOf, silentCard, type NotNews } from '../lib/agentNotifications.js'
import { DIAL_VOICE_SURFACE, DIAL_VOICE_SURFACE_HEADER, type DialOpenEnd } from '../lib/dialUsageContract.js'
import { HarnessSource } from './hosts/harness.js'
import { readTeam } from './chiefLive.js'
import type { PromptSource } from './chiefKeys.js'
import { AppFilter, type AppCounts } from './hosts/appFilter.js'
import { agentPlace, appDisplayName } from './hosts/hostDetect.js'
import { observedAgentId } from './hosts/observed.js'
import type { HostEntry, HostRegistry } from './hosts/registry.js'
import { OutsideHolds, type DeviceTell } from './outsideHolds.js'
import type { ToastLine } from './toastLine.js'
import { APP_LIMIT, AppRings, DialRing, pagesOf, type RingRank } from './hosts/select.js'
import { FRONT_NONE } from './hosts/frontApp.js'
import { deriveAnswerCard } from '../lib/deviceRecap.js'
import type { PersonDialog } from '../engines/facets/screen.js'
import { dialTakes, isPersonDialog } from './dialogLines.js'
import { capsLetters, type AppEntry, type AppList, type AppPick, type DialView, type HostAgent, type HostAgentState, type PaneSwitch, type PaneTell, type SendKind, type SwitchCause, type ViewCause } from './hosts/types.js'

/** Which of an app's agents its ring lists while that app is shown and settled in front (Orca's worktree on screen), on
 *  every dial that says `appFilter`: the Pro reads the scope as the round does (O19, #4862). */
export interface RingScope {
  inScope(agentId: string): boolean
}

/** One completed turn's recap, as the mirror keeps them. */

export interface RecentTurn {
  recap?: string
  text?: string
  /** What the USER asked on that turn. The topic lives here; the recap holds the answer. */
  ask?: string
  /** The turn's whole answer when the mirror still holds it: what a `recap: 'long-v1'` device reads. */
  fullText?: string
}

export interface CableHostWiring {
  /** The live agents the apps are shown, and the name they show for each: the router this host keeps for
   *  this computer reads them (the core's `agents.advertised` and `agents.displayName`). */
  sessions: () => RegisteredSession[]
  displayName: (session: RegisteredSession) => string
  /** Exact live terminal footer for a local agent; absent when no footer is visible. */
  activityText?: (agentId: string) => Promise<string | null>
  /** `activityText` plus the footer's timer and the assistant's latest paragraph. */
  activitySnapshot?: (agentId: string) => Promise<ActivitySnapshot | null>
  /** The person's own last questions to a LOCAL agent, newest first. */
  recentAsks: (agentId: string) => string[] | Promise<string[]>
  /** Read the agents again before a list is built from them (see FleetLocal.refresh). */
  refresh?: () => Promise<void>
  machineName: () => string
  /** This computer's machineId, or '' when the daemon has never resolved one (signed out). */
  machineId: () => string
  /** A stable id for this computer, used to name the local row when there is no machineId yet. */
  computerId: () => string
  /** Whether this computer holds an account. False → the dial serves THIS computer alone: the cloud
   *  lane (the other machines, and voice) is what an account buys, and it is not dialled without one. */
  signedIn?: () => boolean
  /** The account's sign-in, for the transcriber: the core's (`account.accessToken`), never one of this
   *  host's own. Absent, voice says to sign in. */
  accessToken?: (opts?: { force?: boolean; failedToken?: string }) => Promise<string>
  /** The account's environment, which the transcriber checks the upload against. */
  environment?: () => string
  /** For the devices' tests: the transcriber in place of the backend's, so a capture is turned to text with nothing posted. */
  transcribe?: (pcm: Buffer, sampleRate: number, lang: string, signal?: AbortSignal) => Promise<string>
  /** A dial is on the wire on this computer, or none is any more: the core streams the turn cards and
   *  makes the recaps for it, as for a device watching through the backend. An attach's promise ends once the reads
   *  it started have landed, which the greeting's push waits for (cableSession.ts). */
  watching?: (on: boolean) => void | Promise<void>
  /** Deliver text into an agent. The SAME path the web and the WiFi device use — see cli.ts. */
  sendTurn: (agentId: string, text: string) => void
  /** Words to a Harness agent by the core's delivery, which says whether they reached its pane (cable/paneDelivery.ts);
   *  undefined when it takes none, and the router sends them. Absent, the router sends every one. [tell]: the device told
   *  later what came of plain words it answered at once (#5497). */
  paneSend?: (agentId: string, text: string, what: SendKind, tell?: DeviceTell) => SendOutcome | Promise<SendOutcome> | undefined
  stopTurn: (agentId: string) => Promise<boolean>
  answer: (agentId: string, requestId: string, answers: Record<string, string>) => void
  answerReviewed?: (answer: ReviewedAnswer) => Promise<boolean>
  /** Recaps of an agent's last `n` completed turns — for routing, and for redrawing a reattached dial. */
  recent: (agentId: string, n: number) => RecentTurn[] | Promise<RecentTurn[]>
  /** The opaque runtime-v1 profile, which is where the dial's Model/Effort chips come from. */
  runtimeProfile?: (session: RegisteredSession) => string | null
  updateAgent?: (agentId: string, model?: string, effort?: string) => void
  /** The runtime catalog, from the same provider the web and the WiFi device read. */
  listModels?: (agentId: string) => Promise<Array<{ id: string }>>
  /** The dial moved to another agent — the desktop window should show that agent on its own machine. */
  focused?: (machineId: string, agentId: string) => void
  /** What came of a swipe that rested on an agent of another app, or was superseded before it rested: for the daemon's
   *  log, never a count.
   *  `opened`: a rest on tmux's or herdr's page brought the agent's app; `ok` there when it only focused the pane of one
   *  with no client app. */
  swiped?: (outcome: PaneSwitch | 'superseded' | 'opened') => void
  /** A hand turned a dial to an agent, of any app or none, as it turned: a settle of the app in front then follows
   *  nothing the dial has left. */
  turned?: () => void
  /** What came of a local follow, by its cause: the dial moved to its agent, its list had no tile for it, or it already
   *  showed it. */
  localFollowed?: (cause: FollowCause, outcome: 'moved' | 'no-tile' | 'shown') => void
  /** The agent the dial that moved last shows, or null once that dial shows none: Orca's Harness Device plugin. */
  dialShows?: (agent: DialAgent | null) => void
  /**
   * A notification was tapped: the window gives that agent a tile of its own. With `reason`
   * `'question'` it was a question screen instead, and the window only brings the agent forward.
   */
  opened?: (machineId: string, agentId: string, reason?: OpenReason) => void
  /** A person's tap opens an agent (an open with no reason), told as it is taken, before the open and whatever becomes
   *  of it: the dial's usage counts. `rowId` is the Needs you row tapped, on a dial that says `needs`. Never a question
   *  screen that came up by itself, nor a Pro's swipe (`swipe`), which opens a Harness agent as a tap does and is no
   *  tap. */
  tapped?: (agentId: string, rowId?: string) => void
  /** The agent a person's tap on [agentId] opens in its place, if another: the shell an engine left mid-turn in its
   *  Harness pane, while that stop's Needs you row is open (#5545). A dial older than `needs` knows that stop only by the
   *  agent that died. */
  tapOpens?: (agentId: string) => string | undefined
  /** The name of the other computer whose card that tap is on, its row's ([rowId]) or the one its agent shows: nothing here
   *  opens that computer's agent, so the tap says where the card is (#5597). Undefined for any other. */
  elsewhere?: (agentId: string, rowId?: string) => string | undefined
  /** Who sent a notice, for an agent no list holds: `describe` asks it last, after the outside agents and the fleet. */
  noticeFrom?: (agentId: string) => { name: string; engine: string; machine: string } | undefined
  /** A person's tap on an agent no list holds, which nothing here opens: the notice desk ends its card when its notice
   *  found no list for it either (a router that has read none knows no machine of a listed agent), as the dial has no
   *  face of that agent to ask on. `rowId` as in `tapped`. Never a question screen that came up by itself, nor a Pro's
   *  swipe. */
  tappedUnlisted?: (agentId: string, rowId?: string) => void
  /** The questions only the devices ask (an agent's notice, a prompt it waits on), as drawer rows: the dial keeps a
   *  question as a row of the drawer that what is unread replaces whole. Nothing else is among them: a dial that says
   *  `needs` is given none, as it shows each in a row of its own. */
  noticeRows?: () => UnreadNotification[]
  /** The Needs you rows of the dials that say `needs`, oldest first. */
  chiefChanged?: () => void
  needRows?: (scope?: 'walk') => NeedRow[]
  /** Which Harness pane request rang on which dial (dial-rang.json, CableHost.rang). */
  rang?: DialRang
  /** ✕ on a Needs you row (CableHost.needsIgnore). */
  needsIgnore?: (id: string, kind: NeedRow['kind']) => boolean
  /** Send on a usage-limit menu's row (CableHost.needsPick, #5326). */
  needsPick?: (id: string, key: MenuKey) => boolean
  /** Whether a window's finished-turn row of that agent stays in the drawer: Needs you keeps a failed turn's alone, but not
   *  a quota stop's, whose row or failed turn in the row's words stands for it (#5343). Absent, every row stays. */
  newsKept?: (agentId: string) => boolean
  /** The agents whose last turn failed and that the person has not opened since, newest first, with the error or the
   *  failed recap: the round dial's drawer carries them. Absent, it carries none. [needs]: for a dial that says it, which
   *  has a quota stop's row in place of that failure (#5343). */
  failedRows?: (needs: boolean) => Array<{ agentId: string; text: string }>
  /** Brings Harness Desktop forward, starting it when it is not running: a tap on one of this computer's agents with no
   *  window. False when it could not. Absent where a tap cannot start it (off macOS): its agents then take no tap. */
  launchDesktop?: () => Promise<boolean>
  /** No window came for a waiting open in HARNESS_OPEN_WAIT_MS: the open has ended. */
  desktopTimedOut?: () => void
  /** How a voice turn ended, once a turn: the dial's usage counts (docs/plans/2026-11-23-dial-usage-counts-design.md). A
   *  reviewed draft's send is told too, apart from its recording's `other`. */
  voiceEnded?: (end: VoiceEnd) => void
  /** The person's words from the dial reached that agent: its notice cards close (cable/notices.ts `spoken`). */
  spoke?: (agentId: string) => void
  /** Words go to that session, by its id in the observed source, from another source (ObservedSource.wordsOut). Absent, they
   *  are not marked. */
  wordsOut?: (agentId: string, what: SendKind) => (refused: boolean) => void
  /** Pins the card a voice answers (cable/notices.ts `pin`). Absent, no card is. */
  replyPin?: (id: string, agentId: string) => PinAnswer
  /** Sends the words that answer a pinned card (cable/replySends.ts). */
  sendReply?: (pin: ReplyPin, words: string, tell?: DeviceTell) => Promise<SendOutcome>
  /** Asks the agent that rang that card to say it again (cable/replySends.ts). */
  clarify?: (id: string, tell?: DeviceTell) => Promise<ClarifyOutcome>
  /** How a person's tap ended, once a tap, for the same counts. A question screen that came up by itself is no tap, nor
   *  is a Pro's swipe, however its open ends. */
  openEnded?: (agentId: string, end: DialOpenEnd) => void
  /** The dial answered a Harness agent's question, told once it is handed on, for the same counts: with the fleet
   *  on, the answer goes through the fleet's router and never through `answer` or `answerReviewed` here. */
  answered?: (agentId: string, requestId: string) => void
  notificationRead?: (machineId: string, agentId: string, readToken: string) => void
  /** A fork the dial asked for is open: the window puts it beside its source and focuses it. */
  forked?: (machineId: string, agentId: string, sourceAgentId: string) => void
  /** The dial asked for a fork of a LOCAL agent — see lib/forkAgent.ts. Resolves to the new agent's id. */
  forkAgent?: (agentId: string) => Promise<{ ok: true; agentId: string } | { ok: false; error: string; detail?: string }>
  /** The dial picked a swarm: the window switches to it. */
  swarmSelected?: (swarmId: string) => void
  /** A finger on the dial's glass, in pieces, while it is down. */
  scrolled?: (phase: 'down' | 'move' | 'up', dy: number, velocity: number) => void
  /** The dial came, went, or started taking an update — see CableSession's onDialStatus. */
  dialStatus?: (status: DialStatus) => void
  appFocus?: CableHost['appFocus']
  /** Offer a spoken task to the desktop window's palette. Omitted when there is no window plumbing. */
  routeInWindow?: (text: string, cmd?: string) => Promise<WindowRoute>
  selectPassage?: (command: SelectionCommand) => Promise<SelectionResult>
  clearSelection?: () => void
  visit?: (command: VisitCommand) => Promise<VisitResult>
  clearVisit?: () => void
  form?: (command: FormCommand) => Promise<FormResult>
  clearForm?: () => void
  log: (line: string) => void
  /**
   * Which machine an agent is on, and getting a turn, a stop or an answer there: the fleet service's
   * routing, through the core's port (core/api.ts `FleetRouting`). Read at every call, and null while the
   * fleet is off. Absent, this host routes by itself.
   */
  fleet?: () => FleetRouting | null
  /** The custom pets kept on this computer; the dial's session reads the mapping and packs from it. */
  pets?: () => PetStore | null
  /** The app a dial that says `appFilter` shows changed from one app to another, and why: its dials are told at once. */
  appSwitched?: (cause: SwitchCause) => void
  /** An app stayed in front for FRONT_SETTLE_MS, with or without a window, after any switch it caused: the Claude app's
   *  session and a tab report waiting on that app are followed then. */
  appSettled?: (app: string) => void
  /** A dial sent a pick from its list of apps, whatever came of it: the picker's measure. A notice's pick is none. */
  appPicked?: () => void
  /** A pick on the dial that switched nothing, and why: the shown app was picked again, or the pick was ignored. Never
   *  for a notice. */
  appPickKept?: (answer: 'same' | 'ignored') => void
  /** A pick on the dial switched the shown app, or with a window turned the view to Harness's tab: the devices bring
   *  that app to the front. Never for a notice, nor for Harness with no window. */
  appBrought?: (app: string) => void
  /** What came of a pick of tmux's or herdr's page bringing the landed agent's app (pickLanded): `none` when no agent
   *  there has a client in an app. Nothing for an open a later pick or rest superseded. */
  appPickBrought?: (outcome: 'ok' | 'failed' | 'none') => void
  /** The settle of an app the dial brought forward kept tmux's or herdr's page shown (dialBrings). */
  appDialFront?: () => void
  /** The view was set, and why: told on each change and on each window opening, never an app. */
  appView?: (view: DialView, cause: ViewCause) => void
  /** Runs `run` once after `ms` and returns its cancel: the settle of the app in front, the end of a waiting open
   *  (HARNESS_OPEN_WAIT_MS), and the earliest end of words held for a busy agent outside a pane (outsideHolds.ts). The
   *  devices always give theirs, which their stop cancels; absent (a test's host), an unref'd setTimeout. */
  appTimer?: (ms: number, run: () => void) => () => void
  /** In [0, 1): the draw between apps tied for the most agents. Absent, Math.random. */
  appRandom?: () => number
  /** Whether the open scan learns the app of nearly every agent it found (scannedApp.ts `scanLearnsApps`); where it
   *  does not, an agent it found with no app counts in the default app (select.ts `AppRings.counts`). Absent, true. */
  scanLearnsApps?: boolean
}

/** The settle of the app in front when no timer is wired (a test's host): never what keeps the process up. */
function unrefAfter(ms: number, run: () => void): () => void {
  const timer = setTimeout(run, ms)
  timer.unref()
  return () => clearTimeout(timer)
}

/**
 * How long a tap on a Harness agent waits for Desktop's window after starting it: room for a cold start, the sign-in
 * check and the window's first connect. Not measured on Diego's Mac, which this work does not touch.
 */
export const HARNESS_OPEN_WAIT_MS = 30_000

/** Whether these counts give the app any agent. */
const has = (counts: ReadonlyMap<string, number>, app: string): boolean => (counts.get(app) ?? 0) > 0

/** Whether an id is the router's placeholder for a machine with no id yet (`cable:` and the computer id;
 *  see services/fleetRouter.ts) rather than a machine the backend has heard of. */
function isPlaceholder(id: string): boolean {
  return id.startsWith('cable:')
}

/** A Harness agent's state, in the library's words. */
const LIBRARY_STATUS: Record<HostAgentState, PlayerStatus> = {
  idle: 'idle', working: 'working', 'needs-you': 'question', done: 'finished', error: 'failed',
}

/** How long a keepalive may be answered from the last manifest read — see firmwareFor. */
const RELEASE_KEEP_MS = 30 * 60_000
/**
 * How long a keepalive may be answered from a manifest read that had no entry for the key — see firmwareFor.
 * Bounded so a first image published for that key reaches a linked device within it, as RELEASE_KEEP_MS does
 * for a newer one.
 */
const MISSING_KEEP_MS = 30 * 60_000
/**
 * How long a release whose image could not be used (failed download, HTTP error, wrong size or sha256) is not
 * downloaded again — see firmwareFor. Each greeting used to download it again: up to 2.7 MB every 15 s per linked
 * device (#5171). Bounded so a fixed upload at the same URL reaches the device within it.
 */
const IMAGE_RETRY_HOLD_MS = 15 * 60_000

/** A failed image's hold, per key as well as sha256: two keys naming one image would otherwise end each other's hold. */
type ImageHold = { key: string; sha256: string; at: number; version: string; url: string; size: number }
const holdId = (key: string, sha256: string) => `${key} ${sha256}`

/** Whether a held failure is this very release of this key. */
function isRelease(hold: ImageHold, key: string, release: FirmwareRelease): boolean {
  return hold.key === key && hold.sha256 === release.sha256 && hold.version === release.version && hold.url === release.url
    && hold.size === release.size
}

/**
 * The wait before trying the plug-in's lane again, doubling to the cap: the same backoff as the lane's own reconnect
 * (deviceLink.ts reconnectLater). Diego, 11-01: a first open lost to a refresh that failed in a network blip was
 * never tried again, and the wheel had no other Mac until the dial was replugged.
 */
const LANE_RETRY_MS = 1_000
const LANE_RETRY_MAX_MS = 30_000

/** How a pick of a machine ended: `code` is the daemon's, `message` is shown to a person (CableHost.selectMachine). */
type MachinePick = { ok: true } | { ok: false; code: string; message: string }

/** A pick on its way; `replaced` when it took over from another still running. */
interface PendingPick { machineId: string; replaced: boolean; done: Promise<MachinePick> }

/** A pick's end that says no about that machine and nothing about the lane (deviceFleet.ts select and codeFor). */
const REFUSALS = new Set(['NEEDS_LINK', 'UNKNOWN_MACHINE', 'NOT_YOURS', 'BILLING'])

/** The sources whose own send marks its words on their way: the observed one, and the two apps' by their wake (appWake.ts). */
const MARKING_SOURCES: ReadonlySet<string> = new Set(['observed', 'claude-app', 'codex-app'])

export class DaemonCableHost implements CableHost {
  private personal?: {
    owner: string; policy: ChiefPolicy; training: boolean; thread: ChiefCodex
    supervisor: ChiefSupervisor; peers: ChiefPeers
  }
  readonly chiefSubscriptions = () => this.personal?.peers.coverage()
  chiefSession() { return this.personal?.thread }
  chiefTrace() {
    if (this.personal && this.wiring.signedIn?.() && this.personal.owner === this.wiring.machineId())
      return this.personal.supervisor.trace
  }
  closeChief() {
    this.readingChief?.abort()
    this.personal?.peers.close()
    this.personal?.supervisor.close()
    this.personal?.thread.close()
    this.personal?.policy.close()
    this.personal = undefined
  }

  chiefMachines(ids: string[]) {
    this.chiefPolicy()
    const active = this.personal
    if (!active) return
    const remote = ids.filter(id => id !== active.owner)
    active.supervisor.retain(new Set([active.owner, ...remote]))
    active.peers.sync(remote)
  }

  chiefCard(event: ProgressCard) {
    this.personal?.peers.card(event, () => this.describe(event.agentId)?.engine)
  }

  chiefEvents(events: ChiefSignal[]) {
    const active = this.personal
    active?.supervisor.receive(active.owner, events)
  }

  private watchChief(owner: string) {
    const thread = new ChiefCodex()
    const policy = new ChiefPolicy(chiefFile(join(accountHome(), '.config', 'harness'), owner))
    const log = (line: string) => this.wiring.log(line)
    const current = () => this.personal?.thread === thread && this.wiring.machineId() === owner && !!this.wiring.signedIn?.()
    let projects: ReturnType<typeof groups> = []
    const membership = new Map<string,string[]>()
    const supervisor: ChiefSupervisor = new ChiefSupervisor({
      policy, current, log,
      source: a => ({
        machine:this.describe(a.id)?.machine ?? '',
        feed:a.machineId === owner ? 'Local events' : peers.summaryOnly(a.machineId) ? 'Remote reports' : 'Live events',
      }),
      ask: async (system, data, signal) => {
        const provision = chiefProvision()
        if (!provision || !current()) throw Error('Chief unavailable')
        return askCodex(provision.key, system, data, signal, undefined, thread)
      },
      roster: async () => {
        const agents = await this.playerLibrary('chief')
        projects = groups({tabs: () => this.listSwarms().swarms}, agents)
        membership.clear()
        for (const { key, members } of projects) for (const a of members) {
          const keys = membership.get(a.id) ?? []
          if (keys.length < 8) keys.push(key)
          membership.set(a.id,keys)
        }
        return agents
      },
      bound: (a, session) => a.machineId === owner
        ? this.wiring.sessions().some(s => s.active && s.agentId === a.id && s.sessionId === session && s.engine === a.engine)
        : this.machineOf(a.id) === a.machineId,
      request: async (a, session, signal) => {
        const client = await openProject(a.machineId, signal)
        try {
          const pages = await readPages(client, a, signal, chiefPassage, { active:session })
          return pages?.passages.findLast(p => p.role === 'request')?.text
        } finally { client.close() }
      },
      verify: async (a, session, signal) => {
        if (a.machineId === owner) return true
        const client = await openProject(a.machineId, AbortSignal.any([signal,AbortSignal.timeout(4000)]))
        try {
          if (client.machineId !== a.machineId) return false
          const reply = await client.request('sessions_list', {agentId:a.id}, 2500)
          if (reply.error || !Array.isArray(reply.sessions) || reply.sessions.length !== 1) return false
          const source = reply.sessions[0]
          return source?.id === session && (source.engine === undefined || source.engine === a.engine) &&
            (source.agentId === undefined || source.agentId === a.id) && source.active !== false
        } finally { client.close() }
      },
      related: (agent, events) => {
        const keys = membership.get(agent.id) ?? []
        if (!events || projects.length < 2) return keys
        const latest = events.findLast(e => e.kind === 'progress' || e.kind === 'request')
        if (!latest || !/\b(?:waiting|blocked|depends?|needs?|requires?|handoff|shared)\b/i.test(latest.text)) return keys
        const mentioned = factFields(latest.text, projects).projects
        return [...new Set([...keys,...mentioned])].slice(0,8)
      },
      existing: () => this.wiring.needRows?.('walk') ?? [],
      changed: () => this.wiring.chiefChanged?.(),
      send: async (a, words) => this.sendTurn(a.id, words),
    })
    const peers = new ChiefPeers((machine, events) => supervisor.receive(machine, events), log)
    return { owner, thread, policy, supervisor, peers, training:false }
  }

  private readingChief?: AbortController
  readonly chiefPolicy = () => this.openChief(chiefProvision())
  private openChief(provision: ReturnType<typeof chiefProvision>) {
    const owner = this.wiring.signedIn?.() && this.wiring.machineId()
    if (!owner || !provision || this.personal?.owner !== owner) {
      this.closeChief()
    }
    if (!owner || !provision) return
    this.personal ??= this.watchChief(owner)
    const training = provision.training === true
    if (this.personal.training !== training) {
      const worker = training ? rewardWorker() : undefined
      this.personal.policy.setLearning(worker && new ChiefLearning(owner, async job => {
        // A scheduled job can be the first activity since the owner opted out.
        if (this.wiring.machineId() !== owner || !this.wiring.signedIn?.() || !chiefProvision()?.training) {
          worker.close()
          return { ok: false }
        }
        return worker.run(job)
      }, line => this.wiring.log(line), worker.close))
      this.personal.training = training
    }
    return this.personal.policy
  }
  readonly chiefDelivery = async (agent: PlayerSession, signal: AbortSignal) => {
    const find = () => {
      if (!this.wiring.signedIn?.() || agent.machineId !== this.wiring.machineId() || signal.aborted) return
      const matches = this.wiring.sessions().filter(s => s.active && s.agentId === agent.id && s.engine === agent.engine)
      if (matches.length === 1) return matches[0]
    }
    const before = find()
    if (!before?.sessionId || !before.cwd) return {}
    const { sessionId, cwd } = before
    const result = await checkDelivery(cwd, signal)
    const after = find()
    return after?.sessionId === sessionId && after.cwd === cwd ? result : {}
  }
  readonly askChief = async (text: string) => {
    const provision = chiefProvision()
    const policy = this.openChief(provision)
    if (!provision || !policy || this.readingChief) return
    const read = this.readingChief = new AbortController()
    const signal = AbortSignal.any([read.signal, AbortSignal.timeout(10500)])
    const current = () => !signal.aborted && policy === this.chiefPolicy()
    const expired = new Promise<undefined>(resolve => signal.addEventListener('abort', () => resolve(undefined), { once: true }))
    try {
      // A roster refresh may be waiting on another computer. It cannot hold
      // the next question hostage or ask the model once this turn is over.
      const agents = await Promise.race([this.playerLibrary('chief'), expired])
      if (!agents || !current()) return
      const turn = askChiefQuestion(provision.key, text, policy, agents.slice(0, 1000), {
        read: projectEvidence, delivery: this.chiefDelivery, subscriptions: this.chiefSubscriptions, appSession: this.chiefAppSession, machines: () => this.listMachines(), selected: () => this.listSwarms().selected, tabs: () => this.listSwarms().swarms,
        update: async id => (await this.activitySnapshot(id))?.action,
        reports: id => this.recentSummaries(id),
      }, this.needRows('walk').slice(0, 1000), signal, current, this.chiefSession())
      const answer = await Promise.race([turn, expired])
      if (current()) return answer
    } finally {
      read.abort()
      this.readingChief = undefined
    }
  }
  readonly chiefRead = readTeam
  /**
   * This host's own router: over the bare fleet it is given (its tests), or over none, for this computer
   * alone. Asked whenever the fleet service cannot answer — see route.
   */
  private readonly local: FleetRouter

  /**
   * The machine whose agents are on the dial right now. Defaults to — and falls back to — the local one:
   * it is the only machine that is certainly reachable, so it is the honest thing to land on.
   *
   * Held in memory only. The dial deliberately does not remember a selection across its own reboot (a
   * restored id is meaningless until you know whose computer the cable is in), and this side does not
   * remember across a daemon restart either — that is when the registry reloads anyway.
   */
  private selected = ''
  /**
   * The newest pick still on its way to a remote machine, until it settles. Only it may move `selected`: a pick waiting on
   * a slow machine lands up to 15 s later, by when the person may be elsewhere (Diego, 11-02). Which pick it is, not
   * just which machine: going away and back to one machine looks the same by name, and the first landing says nothing of
   * the last. The announce on plug-in names it rather than `selected`: announcing the older machine would replace the newer
   * choice at the lane (deviceLink.ts select).
   */
  private pending: PendingPick | null = null

  /** Counts plug-ins: a lane open that lands after an unplug or a replug belongs to an older one and does nothing. */
  private plugIn = 0
  /** The next try at the lane for this plug-in, after an open that failed; cleared by an unplug or a replug. */
  private laneRetry: NodeJS.Timeout | null = null
  private laneTries = 0

  /** The last good manifest read per OTA key, for keepalives; its release is null when it had no entry — see firmwareFor. */
  private readonly releases = new Map<string, { release: FirmwareRelease | null; at: number }>()
  /** Manifest reads started, and per OTA key the newest one whose answer `releases` holds — see firmwareFor. */
  private releaseReads = 0
  private readonly releaseApplied = new Map<string, number>()
  /** Per OTA key, the refused entry last logged (its JSON), so each bad entry is logged once — see firmwareFor. */
  private readonly refusedLogged = new Map<string, string>()
  /** Releases whose image could not be used, by key and sha256, not downloaded again for IMAGE_RETRY_HOLD_MS — see firmwareFor. */
  private readonly failedImages = new Map<string, ImageHold>()

  /**
   * `fleet` is a bare lane to the other machines for this host's own router — its tests give it one. A
   * daemon gives none: its dial reaches the fleet service's router through the core (`wiring.fleet`).
   * With neither, the wheel is the local row and nothing else.
   */
  constructor(private readonly wiring: CableHostWiring, fleet?: MachineFleet) {
    this.harness = new HarnessSource(Date.now, wiring.launchDesktop !== undefined)
    this.holds = new OutsideHolds({ now: Date.now, after: wiring.appTimer ?? unrefAfter, log: (line) => wiring.log(line),
      sending: (entry, what) => this.wordsOut(entry, what) })
    this.rings = new AppRings(wiring.scanLearnsApps)
    this.local = new FleetRouter({
      ...wiring,
      // The same set `agents_list` answers the apps with — see the router's localAgents.
      sessions: () => wiring.sessions(),
      displayName: (session) => wiring.displayName(session),
      desk: () => this.desk,
    }, fleet)
    this.filter = new AppFilter({
      after: wiring.appTimer ?? unrefAfter,
      random: wiring.appRandom ?? Math.random,
      // The registry's agents at each call, not the rings' last update: only a list read updates the rings (the machine
      // list's, or the tab's for a dial that says `appFilter`), so a settle between two reads or with the dials
      // unplugged, or a pick just after an app's last agent ended, would count the past. Harness's own agents still
      // count as the last machine list left them: that read feeds their source (machineSnapshot).
      counts: () => this.counts(),
      switched: (cause) => wiring.appSwitched?.(cause),
      settled: (app) => {
        this.viewOnSettle(app)
        wiring.appSettled?.(app)
      },
      dialFront: () => wiring.appDialFront?.(),
    })
  }

  /**
   * Ask the fleet service's router through the core's port, or this host's own when the fleet is off or
   * its call came back unavailable (a failing port's fallback, core/api.ts FLEET_FALLBACKS). Either way the
   * answer is a router's, refusals included: the dial never reads a made-up answer as the fleet's.
   */
  private viaFleet<T>(ask: (routing: FleetRouting) => T): T {
    const fleet = this.wiring.fleet?.()
    if (!fleet) return ask(this.local)
    const unavailable = (error: unknown): T => {
      if (error instanceof ServiceUnavailableError) return ask(this.local)
      throw error
    }
    let answer: T
    try {
      answer = ask(fleet)
    } catch (error) {
      return unavailable(error)
    }
    return answer instanceof Promise ? answer.catch(unavailable) as T : answer
  }

  /** The identity of the computer at the other end of the cable. */
  localMachine(): { id: string; name: string } {
    return { id: this.localId(), name: this.wiring.machineName() }
  }

  private localId(): string {
    return this.local.localId()
  }

  /** Whether the dial is looking at THIS computer. Everything forks on this one question. */
  isLocalSelected(): boolean {
    return this.selectedMachine() === this.localId()
  }

  selectedMachine(): string {
    return this.selected || this.localId()
  }

  /** The local row, then the fleet's — the router's list, which ⌘K reads too. */
  listMachines(): Promise<{ machines: CableMachine[]; source: CableMachineSource }> {
    return this.viaFleet((r) => r.listMachines())
  }

  /** The machine the newest pick is still on its way to, or '' when none is. */
  pendingPick(): string {
    return this.pending?.machineId ?? ''
  }

  async selectMachine(machineId: string): Promise<MachinePick> {
    if (machineId === this.localId()) {
      this.selected = machineId
      this.pending = null
      // Let go of the REMOTE machine after a linger, keeping the socket — then announce where the dial
      // actually is. `activeMachineId` on the account is then true for this machine too, instead of
      // silently going stale on whatever was selected last.
      this.viaFleet((r) => r.release())
      void this.announceSelection()
      return { ok: true }
    }
    if (!this.viaFleet((r) => r.hasLane())) {
      return { ok: false, code: 'UNAVAILABLE', message: 'Sign in on this computer to reach other machines' }
    }
    // A second pick of the machine already on its way shares its one answer, as the lane's select does. Each caller may be
    // the only one left to tell the dial: an app follow's answer is dropped once a newer focus arrives (reviews of #2504).
    if (this.pending?.machineId === machineId) return this.pending.done
    // Set before the select starts, so a fleet call that fails at once still finds it and clears it.
    const entry: PendingPick = { machineId, replaced: this.pending !== null, done: null as unknown as Promise<MachinePick> }
    this.pending = entry
    entry.done = this.pickMachine(entry)
    return entry.done
  }

  private async pickMachine(entry: PendingPick): Promise<MachinePick> {
    const { machineId } = entry
    let selected: Awaited<ReturnType<FleetRouting['select']>>
    let newest = false
    try {
      selected = await this.viaFleet((r) => r.select(machineId))
    } finally {
      newest = this.pending === entry
      if (newest) this.pending = null
    }
    if (!newest) {
      // Replaced, however it ended: a machine the person left failing late is no news to them. A newer pick of this same
      // machine (away and back) speaks for this one too: the dial waits on that machine, and an error would end its wait.
      if (this.pending?.machineId === machineId) return this.pending.done
      if (this.selected === machineId) return { ok: true }
      return { ok: false, code: 'SUPERSEDED', message: 'Another machine was chosen' }
    }
    if (!selected.ok) {
      // The lane may still be where the pick this one replaced took it: the fleet refuses an unlinked machine before asking
      // the lane, so the dial stayed here while the backend and any reconnect stayed on the machine the person left (reviews
      // of #2504). Said again now, as picking this machine again would not: it is already selected. Only for a refusal, and
      // only with a pick replaced: that one was still running, so the lane is up. Any other failure may be the lane's end (a
      // revoke, a 4403, an unplug), and telling it anything would dial straight back past what it decided.
      if (entry.replaced && REFUSALS.has(selected.code)) {
        void this.announceSelection().catch((err) => this.wiring.log(`cable: could not announce (${errorKind(err)})`))
      }
      return selected
    }
    this.selected = machineId
    return { ok: true }
  }

  /**
   * The dial is on the wire again.
   *
   * If it left looking at another machine, the cloud lane has to be back UP before the state push that
   * follows — that push calls listAgents(), which for a remote machine is an RPC over exactly this lane.
   * Awaiting it here would block the greeting, so it is fired and the push retries on the next tick if
   * it loses the race; a failure marks the machine unreachable rather than pretending it has no agents.
   * It returns the reads `watching` started, which the greeting does wait for, at most half a second.
   */
  onDialAttached(): void | Promise<void> {
    const reads = this.wiring.watching?.(true)
    this.stopLaneRetry()
    this.laneTries = 0
    this.openLane(++this.plugIn, 'cable: dial on the wire — opening the cloud lane')
    return reads
  }

  private openLane(plugIn: number, line: string): void {
    if (!this.viaFleet((r) => r.hasLane())) return
    // Signed out there is no lane to open: the socket is authenticated, so dialling it would fail once
    // per plug-in and log a failure for something nobody asked for. The dial still works — it is on the
    // cable, and everything it shows on this computer is served in-process. A retry stops here too.
    if (this.wiring.signedIn?.() === false) {
      this.wiring.log('cable: dial on the wire — this computer only (not signed in)')
      return
    }
    this.wiring.log(line)
    void (async () => {
      // The socket first, and unconditionally: it is what makes the machine wheel's dots live, and it is
      // held for as long as the dial is plugged in whether or not anything is selected. A router that throws is logged
      // by the catch below, by its kind.
      const online = await this.viaFleet((r) => r.online())
      if (!online.ok) {
        // The lane's code, or the failure's kind: a code that is not one is said by its length.
        const why = online.code === undefined ? online.kind : codeOrLength(online.code)
        // A session that is over is not tried again: each try would be a refused refresh and two log lines every 30 s
        // until someone signs in (security review 2 on #2483). The next sign-in and plug-in open it.
        if (online.code === LANE_SESSION_OVER) {
          this.wiring.log(`cable: could not open the lane (${why}) — other machines are unavailable until the next sign-in`)
          return
        }
        this.wiring.log(`cable: could not open the lane (${why})`)
        // Only a token that could not be read is tried again from here: it left the lane no socket, so nothing else
        // would (deviceLink.ts readToken). A socket that failed is the lane's own reconnect's, and trying it here too
        // ran two backoffs against a backend that is down (security review 2 on #2483).
        if (online.code === LANE_TOKEN_UNAVAILABLE) this.retryLane(plugIn)
        return
      }
      // Unplugged or replugged while it opened: the newer plug-in announces for itself, and an unplugged dial is
      // nowhere to announce.
      if (plugIn !== this.plugIn) return
      this.laneTries = 0
      await this.announceSelection()
    })().catch((err) => this.wiring.log(`cable: could not open the lane (${errorKind(err)})`))
  }

  private retryLane(plugIn: number): void {
    if (plugIn !== this.plugIn) return
    this.stopLaneRetry()
    const delay = Math.min(LANE_RETRY_MAX_MS, LANE_RETRY_MS * 2 ** Math.min(this.laneTries++, 5))
    this.laneRetry = setTimeout(() => {
      this.laneRetry = null
      if (plugIn === this.plugIn) this.openLane(plugIn, 'cable: trying the cloud lane again')
    }, delay)
  }

  private stopLaneRetry(): void {
    if (this.laneRetry) { clearTimeout(this.laneRetry); this.laneRetry = null }
  }

  /**
   * Tell the backend which machine the dial is on.
   *
   * Sent for the LOCAL machine too. It costs one frame and it is the only thing that makes
   * `DeviceBinding.activeMachineId` true rather than "whatever was selected last" — which is what the web
   * and the mobile app read to say where a dial is.
   *
   * Skipped only for the placeholder id, which is not a machineId and means nothing to the backend.
   */
  private async announceSelection(): Promise<void> {
    if (!this.viaFleet((r) => r.hasLane())) return
    const machineId = this.pendingPick() || this.selectedMachine()
    if (isPlaceholder(machineId)) return
    const selected = await this.viaFleet((r) => r.select(machineId))
    // Never fatal. The local machine in particular must stay usable with no backend at all — it is the
    // one machine the cable can vouch for on its own. Replaced by a newer select is not a failure: that
    // one tells the backend where the dial is.
    if (!selected.ok && selected.code !== 'SUPERSEDED') this.wiring.log(`cable: could not announce ${machineId} (${selected.code})`)
  }

  /**
   * The dial is gone — cable pulled, or the far end stopped answering.
   *
   * Drop the lane NOW rather than lingering. The daemon holds it on the dial's behalf and nothing else in
   * this process uses it, so keeping it open leaves the account showing a device attached to a machine
   * while the dial sits unplugged in a drawer — and every card that machine produces would be relayed to
   * a screen that is not there.
   */
  onDialGone(): void {
    this.plugIn++
    this.stopLaneRetry()
    this.wiring.watching?.(false)
    this.wiring.clearSelection?.()
    this.wiring.clearVisit?.()
    this.wiring.clearForm?.()
    this.viaFleet((r) => r.release(true))
  }

  /**
   * The last status the session reported, kept so a window that connects AFTER the dial was plugged
   * in can be told at once. Without this the row would say "no device" until the next unplug.
   */
  private dialStatusNow: DialStatus = { attached: false }

  onDialStatus(status: DialStatus): void {
    this.dialStatusNow = status
    this.wiring.dialStatus?.(status)
  }

  pets(): PetStore | null {
    return this.wiring.pets?.() ?? null
  }

  currentDialStatus(): DialStatus {
    return this.dialStatusNow
  }

  selectPassage(command: SelectionCommand): Promise<SelectionResult> {
    return this.wiring.selectPassage?.(command) ?? Promise.resolve({ ok: false, error: 'Update Harness to select text.' })
  }

  machineName(): string {
    return this.wiring.machineName()
  }

  appName(): string {
    return 'harness'
  }

  voiceLang(): string {
    // A PROPOSAL, not a decision. The dial keeps its own choice in NVS and states it on every capture —
    // the person holding it may well speak something other than this laptop is set to.
    const locale = process.env.LANG ?? ''
    return locale.startsWith('vi') ? 'vi' : 'en'
  }

  /** The window's focused agent. None for a dial on an app's ring: its words go to the agent on its face, as with no
   *  window. */
  appFocus(opts: { apps?: boolean } = {}): { machineId: string; agentId: string } | undefined {
    // The dial holds no tab of the open window: it is on an app's ring.
    if (this.windowOf(opts) !== this.swarms) return undefined
    return this.wiring.appFocus?.()
  }

  /**
   * The window's tiles on its active tab, in tile order. This IS the dial's list — see listAgents. A
   * router this host builds for itself reads it to hold a tile whose machine dropped out; the fleet
   * service's router reads the window's own report of it.
   */
  private desk: string[] = []

  /** Last logged shape of the tab's list, so the line prints on change only. */
  private deskShape = ''

  /**
   * The window changed which agents have a tile, or what order they are in.
   *
   * Order is the payload, not just membership: the dial walks the same grid the
   * eyes are on, so the tiles come first in the carousel and in their own order.
   */
  setDesk(agentIds: string[]): void {
    this.desk = [...agentIds]
  }

  /** The window's swarms, or null once it has gone — see setSwarms. */
  private swarms: AppSwarms | null = null

  /** The tab the last window showed as it closed, which the Harness ring lists while no window is open (#4860, decision
   *  3), in a ring of its own as a scope's: the Harness ring's 16 places may not hold every member. Replaced at the next
   *  window's close; in memory only, as `swarms`. */
  private lastTab: { ids: ReadonlySet<string>; ring: DialRing } | null = null

  /**
   * The window described its swarms (or, with null, went away).
   *
   * Null is what tells the dial the window is SHUT: an empty desk with a window behind it is an empty
   * tab, an empty desk with none is a closed app, and the two draw different screens — see listAgents.
   */
  setSwarms(swarms: AppSwarms | null): void {
    const opened = this.swarms === null && swarms !== null
    const closing = this.swarms
    this.swarms = swarms
    if (swarms === null) {
      // A null with no window before it (a reconnect, a second close) keeps the tab the last window closed on.
      const tab = closing?.swarms.find((s) => s.id === closing.active)
      if (tab) this.lastTab = { ids: new Set(tab.agentIds), ring: new DialRing() }
      // A closed window has no view, and the next one starts from the rule, not from a pick made on this one.
      this.view = undefined
      this.pickedOver = undefined
      return
    }
    if (opened) {
      const front = this.otherFront()
      this.setView(front !== undefined && has(this.counts().all, front) ? 'apps' : 'tabs', 'window')
    }
    const waiting = this.waiting
    if (!waiting) return
    // The window a tap started is here: it is handed the tap, or the swipe that took its wait over, as a window that was
    // open would have been, and logs it as such.
    this.endWaiting({ outcome: 'ok' })
    this.wiring.log(`cable: open ${waiting.machineId}/${waiting.agentId} (${waiting.counted ? 'notification' : 'swipe'})`)
    this.wiring.opened?.(waiting.machineId, waiting.agentId)
  }

  /**
   * What the dials that say `appFilter` hold while a window is open: its active tab, or the shown app's ring. Undefined
   * with no window. In memory only, as the filter: the next settle sets it again after a restart.
   */
  private view: DialView | undefined
  /** The app settled in front when Harness was picked on the dial: it settling again, or getting agents, leaves the tab
   *  held, as a pick holds the filter. Another app settling ends it. */
  private pickedOver: string | undefined

  /** A window is open and the dials that say `appFilter` hold its tab. */
  holdsTab(): boolean {
    return this.view === 'tabs'
  }

  private setView(view: DialView, cause: ViewCause): void {
    if (view === this.view) return
    this.view = view
    this.wiring.appView?.(view, cause)
  }

  /** The app settled in front when it is a listed app other than Harness: the only one the view may turn to. */
  private otherFront(): string | undefined {
    const app = this.filter.settledApp()
    return app === undefined || app === 'harness' || app === FRONT_NONE ? undefined : app
  }

  /** An app stayed in front with a window open: Harness brings the tab back, another app with agents its ring. */
  private viewOnSettle(app: string): void {
    // The same app settling again leaves a pick of Harness holding, as AppFilter.settle leaves a pick.
    if (this.swarms === null || app === this.pickedOver) return
    this.pickedOver = undefined
    if (app === 'harness') this.setView('tabs', 'front')
    else if (has(this.counts().all, app)) this.setView('apps', 'front')
  }

  /** The window whose tab a dial holds: none with no window, and none for a dial that says `appFilter` on an app's ring. */
  private windowOf(opts: { apps?: boolean }): AppSwarms | null {
    return opts.apps && this.view === 'apps' ? null : this.swarms
  }

  /**
   * On the tab, at a read by a dial that says `appFilter`, where the filter's own D1 is: the app in front getting known
   * or resting agents turns the view to its ring. Decided on the agents the tab read listed, so the read takes one
   * registry read. It reads what `viewOnRing` reads, or a window's view would turn back and forth.
   */
  private viewOnTab(listed: HostAgent[]): void {
    const front = this.otherFront()
    if (front !== undefined && front !== this.pickedOver && has(this.rings.counts(listed).inFront, front)) this.setView('apps', 'front')
  }

  /**
   * On a ring, at the read that built it, where the filter's own `empty` is: the shown app left as Harness or none turns
   * the view back to the tab. Whether it did.
   */
  private viewOnRing(shown: string): boolean {
    if (this.view !== 'apps' || (shown !== '' && shown !== 'harness')) return false
    this.setView('tabs', 'empty')
    // Harness shown while the app in front has known or resting agents is a pick of Harness made before the window
    // opened: it holds as one made with the window open, or the next read's D1 would turn the view straight back.
    const front = this.otherFront()
    if (front !== undefined && has(this.counts().inFront, front)) this.pickedOver = front
    return true
  }

  /** This computer's Harness agents, fed from the list this host reads; the devices put it in their registry. */
  readonly harness: HarnessSource

  /** A tap on a Harness agent that started Desktop, until its window comes (setSwarms), and its timer's cancel. One at
   *  a time: the last tap on any agent wins (openAgent), and so does a Pro's swipe openAgent is given; a swipe starts
   *  no wait, but takes over a tap's, and the wait is then `counted` no more. A Pro's swipe onto another app's agent
   *  is the round dial's focus (CableSession) and ends none, as the round dial's swipe, though it stops a tap still
   *  opening (supersedeTap). In memory only. */
  private waiting: { machineId: string; agentId: string; counted: boolean; cancel: () => void } | null = null

  /** The person's taps, and the Pro's swipes (openAgent, supersedeTap), in turn: a source that waits before it acts asks
   *  whether its tap is still the latest (openAgent). */
  private taps = 0

  /** A Pro's swipe onto another app's agent, which rests as the round dial's and never comes to openAgent: a tap still
   *  opening acts no more, and nothing is brought (PM 2026-12-07: a tap opening slowly brought its app forward after the
   *  person swiped to another app's agent). It ends no Desktop start, as the round dial's swipe (`waiting`), and moves
   *  no `brings`: a rest's or a pick's open stops at its own rest, when the agent has one (swipeEnded). */
  supersedeTap(): void {
    this.taps++
  }

  /** The person's rests, picks, taps and Clarifys, in turn: an open of a rest or a pick on tmux's or herdr's page, or of a
   *  Clarify, still reading its client asks whether a later one came (openOnPage), so the last wins (spec §4), a rest that
   *  only shows a pane too. A tap's open asks `taps` alone: none of them stops a tap. */
  private brings = 0

  /** Each agent's open under way, a tap's, a rest's or a pick's, and the `latest` of each that asked for it: a second
   *  one of that agent joins it and answers its outcome, running nothing more (PM decision 5, 2026-11-26: the double
   *  tap), as a second would read its client, switch its tab and bring its app forward again. It stops at its source's
   *  check only once none of them is the latest. Every source's open is asked here alone (openThrough). */
  private opening = new Map<string, { open: Promise<boolean | 'superseded'>; latest: Array<() => boolean> }>()

  /** [end] is how the waiting tap's open ended: every tap says one, and a wait a swipe took over none. */
  private endWaiting(end: DialOpenEnd): void {
    const waiting = this.waiting
    if (!waiting) return
    waiting.cancel()
    this.waiting = null
    if (waiting.counted) this.openEnded(waiting.agentId, end)
  }

  /** Every agent on this computer, by source; null when the devices have none. Read for the machine list, and on the
   *  window's tab only for a dial that says `appFilter` (its list of apps). */
  private registry: HostRegistry | null = null
  /** The machine list's ring: one for this host, so every dial here swipes through the same agents in the same order.
   *  In memory only: a restart of the devices process builds it again from the registry. */
  private readonly ring = new DialRing()
  /** For a dial that says `appFilter`: one ring per app, and which app is shown. One of each for this host, so every such
   *  dial here shows the same app and a pick on one turns them all. In memory only, as the ring. */
  private readonly rings: AppRings
  /** Each app's own order, by app id, for its ring alone; the single ring takes none. In memory only, as the rings. */
  private readonly ranks = new Map<string, RingRank>()
  /** Each app's scope and the ring of its own it lists in, apart from the app's ring so dropping the scope gives that
   *  ring back as it was. In memory only, as the ranks. */
  private readonly scopes = new Map<string, { scope: RingScope; ring: DialRing }>()
  private readonly filter: AppFilter
  /** Words for a busy agent outside a pane, held until its prompt shows (#5177). In memory only. */
  private readonly holds: OutsideHolds

  /** Its changes reach the dial on the session's next tick, which reads the list every second. */
  setRegistry(registry: HostRegistry | null): void {
    this.registry = registry
  }

  /** That app's own order, for its ring alone; undefined drops it. It reaches the dial on the session's next list, as
   *  any ring change. */
  setRank(app: string, rank: RingRank | undefined): void {
    if (rank) this.ranks.set(app, rank)
    else this.ranks.delete(app)
  }

  /** That app's ring lists only the agents in scope while the app is shown and settled in front, on the Pro as on the
   *  round dial (O19, #4862); undefined lists them all again. A new scope object is a new set of agents, so it starts a
   *  ring of its own; the same one keeps its ring. It reaches the dial on the session's next list, as a rank does. */
  setScope(app: string, scope: RingScope | undefined): void {
    if (!scope) this.scopes.delete(app)
    else if (this.scopes.get(app)?.scope !== scope) this.scopes.set(app, { scope, ring: new DialRing() })
  }

  /** An agent of the machine list and the source that holds it. A dial on a window's tab may do everything with its
   *  agents, so the registry is not asked. */
  private onMachine(agentId: string, opts: { apps?: boolean }): HostEntry | undefined {
    return this.windowOf(opts) === null ? this.registry?.entries().find((e) => e.agent.id === agentId) : undefined
  }

  /** An agent of another app or terminal, heard on this computer, or undefined. The fleet's router refuses it as no
   *  machine's (#5598), which the dial would show as "did not answer": each route here that names an agent answers for
   *  it first, with the line that sends the person to its app or with nothing. Asked with a window too: the dial may
   *  still hold it from the machine list. */
  private outside(agentId: string): HostAgent | undefined {
    return this.registry?.outside(agentId)
  }

  /** The machine list's copy, with the source a tap, a swipe or words act through. */
  private outsideEntry(agentId: string): HostEntry | undefined {
    const held = this.registry?.entries().find((e) => e.agent.id === agentId)
    return held && this.staysOutside(held) ? held : undefined
  }

  private staysOutside({ agent, source }: HostEntry): boolean {
    if (source.id === 'harness') return false
    // The Harness source learns which session each Harness agent runs only when a machine list is read, which a dial on a
    // window's tab never does: a session moved into a Harness pane since then is a Harness agent's, asked of the core now.
    const session = agent.sessionId
    return !session || !this.wiring.sessions().some((s) => s.sessionId === session)
  }

  /** Whether the dial's id is another app's agent: the test `focus`, a tap and a swipe already make. */
  isOutside(agentId: string): boolean {
    return this.outsideEntry(agentId) !== undefined
  }

  /** Whether sendTurn answers that agent as another app's: one another app's source holds, listed or not, whatever the
   *  dial's tab. Not isOutside, which a tap and a swipe ask of the machine list's copy alone. */
  runsOutside(agentId: string): boolean {
    return this.outside(agentId) !== undefined
  }

  capsOf(agentId: string, opts: { apps?: boolean } = {}): string | undefined {
    const on = this.onMachine(agentId, opts)
    return on && capsLetters(on.source.capabilities(on.agent))
  }

  /** The sentence the agent's source gives for words no route reaches, read as its caps are. On a window's tab, of its own
   *  entry as its send is (takesVoice), only the sentence no later route lifts: a card's press there recorded and was
   *  refused after the transcription, while one whose route may still come keeps the send's wait (#4829). */
  voiceRefusal(agentId: string, opts: { apps?: boolean } = {}): string | undefined {
    const on = this.onMachine(agentId, opts)
    if (on) return on.source.voiceRefusal?.(on.agent)
    const held = this.outsideEntry(agentId)
    return held?.source.lastingRefusal?.(held.agent)
  }

  /** Whether a route that voiceRefusal's sentence denies may still come to that agent (HostSource.routeMayCome). */
  routeMayCome(agentId: string, opts: { apps?: boolean } = {}): boolean {
    const on = this.onMachine(agentId, opts)
    return on?.source.routeMayCome?.(on.agent) === true
  }

  /** Whether a card's words would reach that agent, [on] the caller's merge of the list; none when no list holds it. Asked
   *  of its own entry, as `sendTurn` sends, on the dial's ring or not: with a window open on its tab an outside agent is on
   *  none, and its card still has Voice. An outside agent's alone: a Harness agent's card words go by the core's delivery,
   *  which the devices ask of the agent itself (cable/paneDelivery.ts `paneAgent`). */
  takesVoice(on: HostEntry | undefined): boolean {
    return on !== undefined && this.staysOutside(on) && on.source.takesCard?.(on.agent) === true
  }

  /** Whether Clarify's turn could be told for that agent, asked as its Voice is. */
  takesClarify(on: HostEntry | undefined): boolean {
    return on !== undefined && this.staysOutside(on) && on.source.takesClarify?.(on.agent) === true
  }

  hostOf(agentId: string, opts: { apps?: boolean } = {}): string | undefined {
    return this.onMachine(agentId, opts)?.agent.host
  }

  /** The page a tap turns the dial to: the page shown when the agent is on it, else the agent's first, its terminal app's
   *  for one nested in tmux or herdr, the multiplexer's for one with no app (pagesOf). The Pro says `agent.open` for a
   *  swipe too, so a tap that turned the page closed its room (2026-11-30). `dialBrings` holds tmux's and herdr's page
   *  over the settle of the app it brings. The name stays `appOf`, as the session asks it. */
  appOf(agentId: string, opts: { apps?: boolean } = {}): string | undefined {
    const on = this.onMachine(agentId, opts)
    if (!on) return undefined
    const pages = pagesOf(on.agent)
    return pages.find((page) => page === this.filter.showing()) ?? pages[0]
  }

  /** A pick from the dial's list of apps. With a window, on the tab another app with agents turns the dial to its ring;
   *  on an app's ring Harness is the window's tab, and any other app the filter's pick. */
  pickApp(app: string, cause: 'pick' | 'notice' = 'pick'): AppPick {
    if (cause === 'pick') {
      this.wiring.appPicked?.()
      this.brings++
    }
    const answer = this.answerPick(app, cause)
    if (cause === 'pick' && (answer === 'same' || answer === 'ignored')) this.wiring.appPickKept?.(answer)
    // A notice brings its own app with its open. Harness with no window is only its ring: no Desktop to bring. tmux's and
    // herdr's pages are no app: their pick brings the landed agent's (pickLanded).
    if (cause === 'pick' && (answer === 'tabs' || (answer === 'switched' && app !== 'harness' && app !== 'tmux' && app !== 'herdr'))) this.wiring.appBrought?.(app)
    return answer
  }

  /**
   * A pick of tmux's or herdr's page brings the app holding the client of the agent the dial landed on, and selects its
   * tab and pane there, also when that app is in front already (Diego's point 2, 2026-11-26). A landed agent with no
   * client app, off the page, or none: the page's agent heard from last that has one. Its open is a rest's (openOnPage),
   * on the same counter, so the last pick, rest or tap wins (Diego's point 3). Spec §5.
   */
  pickLanded(app: string, agentId: string | undefined): void {
    if (app !== 'tmux' && app !== 'herdr') return
    // One its source cannot open is never chosen: an ended agent stays listed 10 s after its end, heard from last.
    const placed = (e: HostEntry) =>
      pagesOf(e.agent).includes(app) && this.clientApp(e, app) && e.source.capabilities(e.agent).focus
    const landed = agentId === undefined ? undefined : this.outsideEntry(agentId)
    const entry = landed && placed(landed) ? landed : this.registry?.entries()
      .filter((e) => e.source.id !== 'harness' && placed(e))
      .reduce<HostEntry | undefined>((last, e) => !last || e.agent.lastActivityAt > last.agent.lastActivityAt ? e : last, undefined)
    if (!entry) { this.wiring.appPickBrought?.('none'); return }
    void this.openOnPage(entry, ++this.brings).catch(() => false).then((opened) => {
      if (opened !== 'superseded') this.wiring.appPickBrought?.(opened ? 'ok' : 'failed')
    })
  }

  /**
   * Whether an agent on tmux's or herdr's page has a client in an app the dial can bring: a page of its own besides the
   * multiplexer's, or a Herdr.app terminal (no nest) on herdr's. herdr's own rows that no hook or scan placed keep the
   * herdr source (the registry gives a hooked copy to the observed one) and have none, as a detached tmux agent has none.
   */
  private clientApp(entry: HostEntry, page: 'tmux' | 'herdr'): boolean {
    if (entry.source.id === 'herdr') return false
    return pagesOf(entry.agent).some((p) => p !== page) || (page === 'herdr' && entry.agent.app === 'herdr' && !entry.agent.nest)
  }

  private answerPick(app: string, cause: 'pick' | 'notice'): AppPick {
    if (this.swarms === null) return this.filter.pick(app, cause)
    if (this.view === 'tabs') {
      // A notice's pick on the tab is not the dial's switch. The filter holds the app even when it already shows it, or
      // the next read's D1 would show Harness again and turn the view straight back to the tab.
      if (cause !== 'pick' || app === 'harness' || !this.filter.hold(app)) return 'ignored'
      // Picked off the tab: the app Harness was picked over no longer holds the tab when it gets agents in front.
      this.pickedOver = undefined
      this.setView('apps', 'pick')
      return 'switched'
    }
    if (app !== 'harness') return this.filter.pick(app, cause)
    this.pickedOver = this.filter.settledApp()
    this.setView('tabs', 'pick')
    return 'tabs'
  }

  /** The app the person brought to the front. Followed with a window open too: it sets the view, and the app shown on
   *  an app's ring. */
  front(app: string): void {
    this.filter.front(app)
  }

  /** The opener is about to bring an app forward for a pick, a rest or a tap (`app`, when it knows it): the next
   *  front report is the dial's, and a later one of an app it named (two quick swipes across two apps, 2026-11-30), so
   *  the app it brings from tmux's or herdr's page keeps that page at its settle (spec §6). A dial on the window's tab
   *  shows no page to keep: there the app it brings settles as the person's would, and turns the view to its ring. */
  dialBrings(app?: string): void {
    if (this.swarms === null || this.view === 'apps') this.filter.dialBrings(app)
  }

  /** The app that settled in front, with or without a window. Not the shown app: the person may have picked another. */
  settledApp(): string | undefined {
    return this.filter.settledApp()
  }

  /** The app last reported in front, before it settles, with or without a window. */
  latestFront(): string | undefined {
    return this.filter.latestFront()
  }

  localFollowed(cause: FollowCause, outcome: 'moved' | 'no-tile' | 'shown'): void {
    this.wiring.localFollowed?.(cause, outcome)
  }

  voiceEnded(end: VoiceEnd): void {
    this.wiring.voiceEnded?.(end)
  }

  spoke(agentId: string): void {
    this.wiring.spoke?.(agentId)
  }

  /** How a person's tap ended, for the dial's usage counts. A count never changes what the tap does. */
  private openEnded(agentId: string, end: DialOpenEnd): void {
    try { this.wiring.openEnded?.(agentId, end) } catch (error) { this.wiring.log(`cable: open end not counted (${errorKind(error)})`) }
  }

  /** The dial that reported last and what it shows. One report for all dials: a none from another dial is dropped, so
   *  unplugging one of two does not blank the agent the other shows. */
  private shown: { dial: object; agent: DialAgent; agentId: string | null } | null = null

  dialShows(dial: object, agent: DialAgent | null, agentId: string | null): void {
    if (agent) this.shown = { dial, agent, agentId }
    else if (this.shown?.dial === dial) this.shown = null
    else return
    // The id stays here: the `dial` stream writes a name and an app only.
    this.wiring.dialShows?.(agent)
  }

  /** The id of the agent the dial that moved last shows; none once that dial shows none. */
  shownAgentId(): string | undefined {
    return this.shown?.agentId ?? undefined
  }

  markSeen(agentId: string, opts: { apps?: boolean } = {}): void {
    this.onMachine(agentId, opts)?.source.markSeen?.(agentId)
  }

  /** What the window still has unread, newest first. Empty until a window says otherwise. */
  private unread: UnreadNotification[] = []

  setUnread(items: UnreadNotification[]): void {
    // A question's row carries its words as the window has them, a pane question's as the agent asked it, and the dial's
    // drawer shows it for that question: masked whole here, before the drawer cuts it, as the inbox masks the question
    // (questionInbox.ts), so a key in it never reaches the dial and the row and the question read the same.
    this.unread = items.map((item) => item.text ? { ...item, text: maskSecrets(item.text).text } : item)
  }

  /** What is unread, the devices' own questions first: a drawer carries one row an agent, the first the dial is sent. A
   *  window's question always stays; its finished turn only as `newsKept` says. With `needs`, a dial that says it: none of
   *  the devices' own, left out before one displaces its agent's news, which that dial keeps (Diego, 2026-11-30). */
  listUnread(opts: { needs?: boolean } = {}): UnreadNotification[] {
    const asked = opts.needs ? [] : this.wiring.noticeRows?.() ?? []
    const agents = new Set(asked.map((row) => row.agentId))
    const kept = this.wiring.newsKept
    return [...asked, ...this.unread.filter((row) => !agents.has(row.agentId) && (row.question || !kept || kept(row.agentId)))]
  }

  get rang(): DialRang | undefined {
    return this.wiring.rang
  }

  needRows(scope?: 'walk'): NeedRow[] {
    const rows = this.wiring.needRows?.(scope) ?? []
    const extra = this.personal?.supervisor.rows()
    return extra?.length ? [...rows, ...extra] : rows
  }

  needsIgnore(id: string, kind: NeedRow['kind']): boolean {
    if (chiefCard(id)) return this.personal?.supervisor.ignore(id) ?? false
    return this.wiring.needsIgnore?.(id, kind) ?? false
  }

  needsPick(id: string, key: MenuKey): boolean {
    return this.wiring.needsPick?.(id, key) ?? false
  }

  /** The offset is read at each call, as a daylight-saving change or a move moves it; the hour cycle once, as the
   *  process's locale is fixed when it starts. */
  private readonly h24 = hour24()

  localClock(): { offsetMin: number; h24: boolean } {
    return { offsetMin: localOffsetMin(Date.now()), h24: this.h24 }
  }

  failedRows(opts: { needs?: boolean } = {}): Array<{ agentId: string; text: string }> {
    return this.wiring.failedRows?.(opts.needs === true) ?? []
  }

  readNotification(agentId: string, readToken: string): void {
    if (!notificationReadToken(readToken)) return
    const item = this.unread.find(n => n.agentId === agentId && n.readToken === readToken)
    if (!item?.machineId) return
    // Keep it until the window confirms through app_unread. Retrying is safe;
    // the window checks the same identity again, even across remote machines.
    this.wiring.notificationRead?.(item.machineId, agentId, readToken)
  }

  listSwarms(opts: { apps?: boolean } = {}): { selected: string; swarms: CableSwarm[]; tiles: CableTile[] } {
    const app = this.windowOf(opts)
    if (!app) return { selected: '', swarms: [], tiles: [] }
    return {
      selected: app.active,
      swarms: app.swarms.map((s) => ({ id: s.id, name: s.name, agents: s.agentIds.length, agentIds: s.agentIds, panes: s.panes })),
      tiles: app.tiles,
    }
  }

  selectSwarm(swarmId: string): void {
    if (!swarmId || !this.swarms?.swarms.some((s) => s.id === swarmId)) {
      this.wiring.log(`cable: ignored select for unknown swarm ${swarmId || '(empty)'}`)
      return
    }
    this.wiring.log(`cable: swarm → ${swarmId}`)
    this.wiring.swarmSelected?.(swarmId)
  }

  /**
   * THE DIAL HOLDS THE ACTIVE TAB'S PANES AND NOTHING ELSE.
   *
   * It used to get every agent on every machine — the window's tiles first as the ring, the rest tagged
   * "off-ring, still sent" for the overview count and the pull-down switcher. That is what let a
   * reconnect refill 78 agents into a screen that shows one: ten seconds under one display lock, the task
   * watchdog, a reboot (PR #79 painted it once; this stops sending it). The count now travels as a number
   * (`agentTotal`), the switcher is gone, and a notification for an agent the dial does not hold carries
   * its own name.
   *
   * Four answers, and each is a state the dial draws:
   *   - no window, and the devices have a registry → this computer's agents (Harness and any other app or
   *                                          terminal) with `host`, `caps` and `view: 'machine'`, in a fixed
   *                                          ring of at most sixteen where an agent keeps its place whatever its
   *                                          state does (hosts/select.ts); `total` is every agent here. Asked
   *                                          with `apps` (a dial that says `appFilter`), the shown app's ring
   *                                          instead, `total` its agents, and `apps`, the list it picks from. The
   *                                          same for such a dial with a window open while the view is `apps`.
   *                                          `apps` holds at most sixteen, the shown one among them (APP_LIMIT).
   *   - no window and no registry          → `[]`; the dial shows "Run OpenHarness on your computer".
   *   - a window with an empty tab         → `[]`; the dial shows "Nothing on this tab".
   *   - a window with panes                → those agents, in tile order; a tile whose machine dropped out
   *                                          is held from the router's `knownAgents` (see listAgentsFlat).
   * A dial that says `appFilter` is also sent, on the tab, the other apps it can switch to (see tabApps); with
   * `withHarness` (a device that says `appCards`), a Harness row first that counts the window's agents.
   */
  async listAgents(): Promise<CableAgent[]> {
    return (await this.listAgentSnapshot()).agents
  }

  async listAgentSnapshot(opts: { apps?: boolean; withHarness?: boolean } = {}): Promise<{ agents: CableAgent[]; tab: string; total: number; view?: 'machine'; apps?: AppList }> {
    // One registry read serves a tab read: the view's rule and the tab's list of apps.
    const listed = opts.apps && this.view === 'tabs' ? this.agentsNow() : undefined
    if (listed) this.viewOnTab(listed)
    const flat = await this.listAgentsFlat()
    this.harness.keepListed(flat)
    const byId = new Map(flat.map((a) => [a.id, a]))
    const registry = this.registry
    if (this.windowOf(opts) === null && registry) {
      const machine = await this.machineSnapshot(registry, flat, byId, opts.apps === true)
      // A ring left as Harness or none, with a window open, is the window's tab.
      if (!this.viewOnRing(machine.apps?.shown ?? '')) return machine
    }
    // app_panes and app_swarms are separate messages. Never label the new panes
    // with the previous tab (or vice versa) between those two arrivals. The
    // swarm announcement already contains membership in the same tile order.
    const app = this.swarms
    const tab = app?.active ?? ''
    const ids = app?.swarms.find(s => s.id === tab)?.agentIds ?? []
    const out = ids.map(id => byId.get(id)).filter((a): a is CableAgent => !!a)
    // One line per CHANGE. The failure this catches is silent by nature: tiles whose ids this daemon does
    // not know drop out of the list, which looks exactly like the window never having opened them.
    const shape = app === null
      ? '(no window)'
      : out.length ? out.map((a) => a.id.slice(0, 4)).join(' ') : '(empty tab)'
    if (shape !== this.deskShape) {
      this.deskShape = shape
      this.wiring.log(`cable: tab ${shape} · ${flat.length} in all`)
    }
    const total = this.viaFleet((r) => r.agentTotal())
    // A read that turned the view from a ring to the tab reads the registry once more.
    if (opts.apps && this.view === 'tabs') return { agents: out, tab, total, apps: this.tabApps(listed ?? this.agentsNow(), opts.withHarness ? this.windowAgents(byId) : undefined) }
    return { agents: out, tab, total }
  }

  /** The machine list: the registry's agents, bounded by the ring (the 78-agent reconnect above is not repeated); with
   *  `apps`, by the shown app's ring. */
  private async machineSnapshot(registry: HostRegistry, flat: CableAgent[], byId: Map<string, CableAgent>, apps: boolean): Promise<{ agents: CableAgent[]; tab: string; total: number; view: 'machine'; apps?: AppList }> {
    const local = this.localMachine()
    // The engine session bound to each agent, so one that moved into a Harness pane is not listed again as observed.
    const bound = new Map(this.wiring.sessions().map((s) => [s.agentId, s.sessionId]))
    const times = await this.viaFleet((r) => r.activityTimes())
    this.harness.update(flat.map((a) => bound.get(a.id) ? { ...a, sessionId: bound.get(a.id) } : a), local.id, times)
    const waiting = this.waiting
    if (waiting && !this.harness.list().some((a) => a.id === waiting.agentId)) {
      this.endWaiting({ outcome: 'failed', code: 'unknown_agent' })
    }
    // Read once: each read merges every source's whole list.
    const entries = registry.entries()
    const sourceOf = new Map(entries.map((e) => [e.agent, e.source]))
    const listed = entries.map((e) => e.agent)
    const list = apps ? this.appList(listed) : undefined
    // The single ring leaves resting rows to the app pages: sixteen recent resting threads would push live idle
    // agents out of its 16 places.
    const { rows, total } = list ? this.appRing(listed, list.shown) : this.ring.select(listed.filter((a) => !a.resting))
    const agents = rows.map((a): CableAgent => {
      // A Harness agent keeps the row the window would show (its chips too); another app's is drawn from what was heard.
      const row = byId.get(a.id) ?? { id: a.id, name: a.name, engine: a.engine, machineId: local.id, machine: local.name }
      // Every row is one of the entries. An app's ring says the page shown (§3,
      // docs/plans/2026-11-30-pro-app-swipe-design.md): the round dial draws it under the name, and the Pro's room lists
      // the rows whose host is the shown app, and a pick moves the record only once the dial's ring names the picked app
      // so (cableSession.ts `app.pick`). The single ring says the agent's own host.
      const host = list ? list.shown : a.host
      return { ...row, host, caps: capsLetters(sourceOf.get(a)!.capabilities(a)) }
    })
    return { agents, tab: '', total, view: 'machine', ...(list ? { apps: list } : {}) }
  }

  /** Each app's agents in the registry now: the filter and the view decide on these, never on the last read's. */
  private counts(): AppCounts {
    return this.rings.counts(this.agentsNow())
  }

  /** Every agent in the registry now, read once: each read merges every source's whole list. */
  private agentsNow(): HostAgent[] {
    return this.registry?.entries().map((e) => e.agent) ?? []
  }

  /** The shown app's ring, or `narrowed`'s: its scope's while that app is settled in front (a scope is what that app has
   *  on screen, which means nothing while the person looks at another app), or Harness's last tab with no window. Every
   *  dial reads the same one: the Pro's whole ring of the app it picked (2026-11-30) listed Orca's other worktrees beside
   *  the round's (O19, #4862). */
  private appRing(agents: HostAgent[], app: string): { rows: HostAgent[]; total: number } {
    const scoped = this.narrowed(app, agents)
    if (!scoped) return this.rings.ring(app)
    return scoped.ring.select(agents.filter((a) => pagesOf(a).includes(app) && scoped.scope.inScope(a.id)), this.ranks.get(app))
  }

  /** The scope an app's ring and its card read now, or undefined for the app's whole page: Orca's worktree on screen
   *  while Orca is settled in front, and, with no window, Harness's last tab while any of its agents is live (none live
   *  lists every Harness agent, as before a window ever opened). One rule for both, so the card counts what a swipe
   *  moves through (decision 7). */
  private narrowed(app: string, agents: readonly HostAgent[]): { scope: RingScope; ring: DialRing } | undefined {
    const last = this.lastTab
    if (app === 'harness' && this.swarms === null && last
      && agents.some((a) => last.ids.has(a.id) && pagesOf(a).includes(app))) {
      return { scope: { inScope: (id) => last.ids.has(id) }, ring: last.ring }
    }
    return this.filter.settledApp() === app ? this.scopes.get(app) : undefined
  }

  /** An app's card: its row's counts, or, while `narrowed` applies, those of the agents on its page the scope holds. */
  private appRow(row: { id: string; count: number; waiting: number; working: number }, agents: readonly HostAgent[]): AppEntry {
    const name = appDisplayName(row.id)
    const scoped = this.narrowed(row.id, agents)
    if (!scoped) return { id: row.id, name, count: row.count, waiting: row.waiting, working: row.working }
    const held = agents.filter((a) => pagesOf(a).includes(row.id) && scoped.scope.inScope(a.id))
    return {
      id: row.id,
      name,
      count: held.length,
      waiting: held.filter((a) => a.state === 'needs-you').length,
      working: held.filter((a) => a.state === 'working').length,
    }
  }

  /** The apps of the machine list, in the order they appeared, and the one shown over these agents. */
  private appList(agents: HostAgent[]): AppList {
    this.rings.update(agents, this.ranks)
    const shown = this.filter.shown() ?? ''
    const all = this.rings.apps()
    // The firmware keeps the first APP_LIMIT rows and drops the rest, which could be the shown app: past the bound, the
    // last row gives the shown app its place, so the rows before it never move.
    const at = all.findIndex((a) => a.id === shown)
    const rows = at < APP_LIMIT ? all.slice(0, APP_LIMIT) : [...all.slice(0, APP_LIMIT - 1), all[at]]
    return {
      shown,
      apps: rows.map((a) => this.appRow(a, agents)),
    }
  }

  /** The apps the window's tab can switch to: every app with agents but Harness, which the tab already is, in the order
   *  they appeared, as the machine view's list. It never asks `filter.shown()`, which can switch the filter and push
   *  every dial from a read that shows no app. With `window`, the window's agents, a Harness row goes first, counting
   *  them by the states their cards left, as the Pro's Harness card does: the Max's Apps page draws it as its first
   *  card, where the round dial draws every row it is sent (#5087). */
  private tabApps(agents: HostAgent[], window?: readonly string[]): AppList {
    this.rings.update(agents, this.ranks)
    const states = (window ?? []).map((id) => this.harness.stateOf(id))
    const harness: AppEntry[] = states.length ? [{
      id: 'harness', name: appDisplayName('harness'), count: states.length,
      waiting: states.filter((s) => s === 'needs-you').length, working: states.filter((s) => s === 'working').length,
    }] : []
    const others = this.rings.apps().filter((a) => a.id !== 'harness').slice(0, APP_LIMIT - harness.length)
    return { shown: 'harness', apps: [...harness, ...others.map((a) => this.appRow(a, agents))] }
  }

  /** The agents of every tab of the window, once each, that a machine lists: what Tabs and the Pro's Harness card show,
   *  across machines. */
  private windowAgents(byId: ReadonlyMap<string, CableAgent>): string[] {
    return [...new Set(this.swarms?.swarms.flatMap((s) => s.agentIds) ?? [])].filter((id) => byId.has(id))
  }

  /** How many agents the account has across every machine — the overview's number, sent beside the
   *  tab's list rather than as 70 rows the dial would hold for a digit. See the router's agentTotal. */
  agentTotal(): number {
    return this.viaFleet((r) => r.agentTotal())
  }

  /** The active tab's id, or '' with no window and for a dial on an app's ring. Travels on `agents.end` so the dial can
   *  tell an empty tab from a shut window — the two draw different screens. */
  activeSwarm(opts: { apps?: boolean } = {}): string {
    return this.windowOf(opts)?.active ?? ''
  }

  /**
   * Name, engine and machine of an agent this daemon has ever listed — for a `summary` or `question`
   * about one the dial no longer holds. See the router's describe. An agent outside Harness is only in the
   * registry, never in the router, and it runs on this computer.
   */
  describe(agentId: string): { name: string; engine: string; machine: string } | undefined {
    // A kept agent's Needs you row still names it on the dial (#5545).
    const outside = this.outside(agentId) ?? this.registry?.kept(agentId)?.agent
    if (outside) return { name: outside.name, engine: outside.engine, machine: this.wiring.machineName() }
    return this.viaFleet((r) => r.describe(agentId)) ?? this.wiring.noticeFrom?.(agentId)
  }

  async activityText(agentId: string): Promise<string | null> {
    if (!this.outside(agentId) && !this.viaFleet((r) => r.isLocalAgent(agentId))) return null
    if (this.wiring.activityText) return await this.wiring.activityText(agentId) ?? null
    return (await this.wiring.activitySnapshot?.(agentId))?.text ?? null
  }

  async activitySnapshot(agentId: string): Promise<ActivitySnapshot | null> {
    if (!this.outside(agentId) && !this.viaFleet((r) => r.isLocalAgent(agentId))) return null
    if (this.wiring.activitySnapshot) return await this.wiring.activitySnapshot(agentId)
    const text = await this.wiring.activityText?.(agentId)
    return text ? { text } : null
  }

  readonly chiefAppSession = (worker: PlayerSession) => {
    if (!this.wiring.signedIn?.() || worker.machineId !== this.wiring.machineId()) return
    const app = this.outside(worker.id)
    if (app?.sessionId && !app.ended && app.engine === worker.engine &&
        observedAgentId(app.engine, app.sessionId) === worker.id) return app.sessionId
  }

  chiefSessions(): ReadonlyMap<string, PromptSource> {
    const bindings = new Map<string, PromptSource>()
    const sessions = this.wiring.sessions().slice(0, 1000)
    const counts = new Map<string, number>()
    for (const s of sessions) {
      const key = s.engine + ':' + s.cwd
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    for (const s of sessions) {
      if (s.sessionId) bindings.set(s.agentId, { session: s.sessionId })
      else if (s.active && s.cwd && counts.get(s.engine + ':' + s.cwd) === 1)
        bindings.set(s.agentId, { cwd: s.cwd, since: s.registeredAt })
    }
    return bindings
  }

  /**
   * Every agent the router knows, as the library pages it. The desktop's closed sessions are not ported (cable.md, open
   * point 1). Each status is the one the agent's last device card left, the same the round dial shows: the page is sent
   * again at each change and every 10 s, and an `idle` there undid the Done the Pro had just been shown (2026-12-07).
   * Another machine's cards are noted too, as they reach the dial through the fleet. An agent with no card since the
   * devices started is `idle`. A local agent's age is its last activity, which the Pro's Recent list is ordered by;
   * another machine's is unknown.
   */
  async playerLibrary(scope?: 'chief'): Promise<PlayerSession[]> {
    const [agents, times] = await Promise.all([this.listAgentsFlat(), this.viaFleet((r) => r.activityTimes())])
    const library = agents.map((a) => ({ id: a.id, name: a.name, engine: a.engine ?? '', machineId: a.machineId ?? '',
      status: LIBRARY_STATUS[this.harness.stateOf(a.id) ?? 'idle'], lastActivityAt: times?.get(a.id) ?? null }))
    return scope === 'chief' ? this.chiefLibrary(library) : library
  }

  chiefLibrary(rows: PlayerSession[]): PlayerSession[] {
    const library = rows.slice(0, 1000)
    // Needs includes app sessions outside the player's Harness tabs. Only the registry can
    // bind such a decision to an actual session. A matching display name is insufficient.
    if (this.registry && library.length < 1000) {
      const ids = new Set(library.map(a => a.id))
      const sessions = new Set(this.wiring.sessions().map(s => s.sessionId))
      const machineId = this.wiring.machineId()
      for (const { agent, source } of this.registry.entries()) {
        if (library.length >= 1000) break
        if (source.id === 'harness' || agent.ended || ids.has(agent.id) || (agent.sessionId && sessions.has(agent.sessionId)) ||
            /^(terminal|shell|cmd|powershell|pwsh|bash|zsh)$/i.test(agent.engine)) continue
        ids.add(agent.id)
        library.push({ id: agent.id, name: agent.name, engine: agent.engine, machineId,
          status: LIBRARY_STATUS[agent.state], lastActivityAt: agent.lastActivityAt })
      }
    }
    return library
  }

  /** A card arrived from a machine for an agent — see the router's noteAgent. */
  noteAgent(machineId: string, agentId: string): void {
    this.viaFleet((r) => r.noteAgent(machineId, agentId))
  }

  /**
   * EVERY agent in LIST order — this computer first, then each machine in wheel order. The router's flat
   * list, the one ⌘K weighs a typed task against; `listAgents()` is the DIAL's view of the same snapshot,
   * re-cut around the tiles the window has open.
   */
  listAgentsFlat(): Promise<CableAgent[]> {
    return this.viaFleet((r) => r.listAgentsFlat())
  }

  /** Which machine an agent lives on, or '' — never a guess. See the router's machineOf. */
  private machineOf(agentId: string): string {
    return this.viaFleet((r) => r.machineOf(agentId))
  }

  openAgent(agentId: string, reason?: OpenReason, rowId?: string, swipe?: boolean): void | Promise<void | 'superseded' | { ok: false; line: ToastLine }> {
    // The last tap wins, whatever agent it is on: a tap still waiting for Desktop's window, or a rest's or a pick's open
    // still reading its client (brings), would open its agent over the app this one brings forward. A question screen
    // that came up by itself is no tap. A Pro's swipe opens a Harness agent as a tap does, but swiping past an agent is
    // neither using the dial again nor answering it there: it is told and counted as none.
    const counted = !reason && !swipe
    if (counted) agentId = this.wiring.tapOpens?.(agentId) ?? agentId
    if (!reason) {
      this.taps++
      this.brings++
      // A swipe onto one of this computer's agents while a tap's Desktop start waits for its window takes that wait over:
      // the window opens the swiped agent, so the Pro and Desktop show the same one. As the swipe, it counts no end, and
      // the tap it replaced none either. A wait means no window (setSwarms ends it when one comes).
      const waiting = this.waiting
      if (swipe && waiting && !this.outsideEntry(agentId) && this.machineOf(agentId) === this.localId()) {
        waiting.agentId = agentId
        waiting.counted = false
        this.wiring.log(`cable: open ${waiting.machineId}/${agentId} (swipe · no window)`)
        return
      }
      this.endWaiting({ outcome: 'failed', code: 'desktop_no_window' })
      if (counted) this.wiring.tapped?.(agentId, rowId)
    }
    // Another computer's card, tapped or its question opened: it opens nothing, and says where it is. A swipe only looks.
    // Saying so is the tap's answer, never a failed open.
    const elsewhere = swipe ? undefined : this.wiring.elsewhere?.(agentId, rowId)
    if (elsewhere !== undefined) {
      return Promise.resolve({ ok: false as const, line: { kind: 'on_machine' as const, name: elsewhere } })
    }
    // A Needs you row outlives its outside agent's listing (an engine stopped mid-turn, #5545): a person's tap on that row
    // still opens it, through the source that keeps its place. A swipe, a question screen or a tap with no row never does.
    const outside = this.outsideEntry(agentId)
      ?? (counted && rowId !== undefined ? this.registry?.kept(agentId) : undefined)
    if (outside) {
      // Only a person's tap switches the other app: a question screen that came up by itself never does, nor a Pro's
      // swipe, which rests on the agent as the round dial's does (CableSession). One still comes here from the window's
      // tab, where the session reads no agent outside Harness and a list the Pro still held may name one; by the tap's
      // path it brought that app forward (PR4, 2026-12-07).
      if (reason || swipe) return
      const tap = this.taps
      return this.openThrough(outside, () => this.taps === tap).then((opened) => {
        // A later tap replaced this one before it acted (eval I13, PM 2026-11-24): the later tap's end is the one counted.
        // A later Pro swipe, onto a Harness agent or another app's (supersedeTap), counts none, so that tap has no end
        // counted: a known limit of the spec
        // (docs/plans/2026-12-04-pro-swipe-not-answer-design.md).
        if (opened === 'superseded') return opened
        this.openEnded(agentId, opened ? { outcome: 'ok' } : { outcome: 'failed', code: 'not_opened' })
        return opened ? undefined : { ok: false as const, line: { kind: 'not_opened' as const, app: agentPlace(outside.agent) } }
      }, (error: unknown) => {
        this.openEnded(agentId, { outcome: 'failed', code: 'not_opened' })
        throw error
      })
    }
    const machineId = this.machineOf(agentId)
    if (!machineId) {
      // Same rule as focus: an agent id without its machine is not routable, and guessing is how a
      // remote move used to land on a local agent.
      this.wiring.log(`cable: ignored open for unknown agent ${agentId}`)
      if (counted) {
        this.wiring.tappedUnlisted?.(agentId, rowId)
        this.openEnded(agentId, { outcome: 'failed', code: 'unknown_agent' })
      }
      return
    }
    // With no window nothing could open a tap on one of this computer's agents: Desktop is started, and its window is
    // handed the tap once it comes. A question screen that came up by itself never starts it, nor does a Pro's swipe:
    // swiping past an agent is only looking at it, and starts no app, as on the round dial (it only takes over a start a
    // tap made, above).
    if (this.swarms === null && !reason && this.wiring.launchDesktop && machineId === this.localId()) {
      if (swipe) {
        this.wiring.log(`cable: open ${machineId}/${agentId} (swipe · no window)`)
        return
      }
      return this.startDesktop(machineId, agentId, this.wiring.launchDesktop)
    }
    this.wiring.log(`cable: open ${machineId}/${agentId} (${reason ?? (swipe ? 'swipe' : 'notification')})`)
    this.wiring.opened?.(machineId, agentId, reason)
    // With no window, nothing hears the open.
    if (counted) this.openEnded(agentId, this.swarms ? { outcome: 'ok' } : { outcome: 'failed', code: 'desktop_no_window' })
  }

  /** The tap waits from now, before Desktop is asked: a window that connects while it is still being started finds it. */
  private async startDesktop(machineId: string, agentId: string, launch: () => Promise<boolean>): Promise<void | { ok: false; line: ToastLine }> {
    const tap = {
      machineId, agentId, counted: true,
      // Ended through endWaiting: a swipe may have taken the wait over, and then it counts no end.
      cancel: (this.wiring.appTimer ?? unrefAfter)(HARNESS_OPEN_WAIT_MS, () => {
        this.endWaiting({ outcome: 'failed', code: 'desktop_no_window' })
        this.wiring.desktopTimedOut?.()
      }),
    }
    this.waiting = tap
    if (await launch().catch(() => false)) return
    // `open -b` failed or ran out its time: only a tap still waiting failed. A window that came meanwhile has the open,
    // and a later tap answers for itself.
    if (this.waiting !== tap) return
    this.endWaiting({ outcome: 'failed', code: 'desktop_not_started' })
    return { ok: false, line: { kind: 'not_opened', app: 'harness' } }
  }

  form(command: FormCommand): Promise<FormResult> {
    return this.wiring.form?.(command) ?? Promise.resolve({ ok: false, active: false, error: 'Update Harness for New Harness.' })
  }

  visit(command: VisitCommand): Promise<VisitResult> {
    const machineId = command.agentId ? this.machineOf(command.agentId) : undefined
    if ((command.op === 'open' || command.op === 'latest') && !machineId) return Promise.resolve({ ok: false, active: false, error: 'That harness is no longer available.' })
    return this.wiring.visit?.({ ...command, machineId }) ??
      Promise.resolve({ ok: false, active: false, error: 'Update Harness to visit an alert.' })
  }

  /**
   * Fork an agent from the dial: the same `agent_fork` the window sends, on the agent's own machine, and
   * then an `open` for the new agent so the window gives it a tile — the fork's whole point on the dial
   * is "this one, again, beside it", and the person's hand is on the dial, not the mouse.
   */
  forkAgent(agentId: string): Promise<ForkResult> {
    // On the agent's own machine, through the router, which notes the new agent there. A fork it
    // actually asked for is said, and opened in the window. A refusal, asked or not, is the session's to log, once.
    return this.viaFleet((r) => r.forkAgent(agentId)).then(({ result, machineId, asked }) => {
      if (!asked || !result.ok) return result
      this.wiring.log(`cable: fork ${machineId}/${agentId} → ${result.agentId}`)
      if (this.wiring.forked) this.wiring.forked(machineId, result.agentId, agentId)
      else this.wiring.opened?.(machineId, result.agentId)
      return result
    })
  }

  /** Whether this daemon's last list held that agent — see CableHost.knows. An agent outside Harness is the registry's,
   *  never the router's: without it, followApp's log line would say the dial has no tile for it. */
  knows(agentId: string): boolean {
    return this.outside(agentId) !== undefined || this.viaFleet((r) => r.knows(agentId))
  }

  /**
   * Deliver a turn, and SAY whether it could be — through the router, on the agent's own machine, with
   * the refusal for a machine whose last request did not come back. See the router's sendTurn. A Harness agent's words go
   * first to `paneSend`, the core's delivery, when it takes them. [what] the words are goes with them to another app's
   * source and to `paneSend`, never to the router. Words its source refused only as busy are held for its prompt and
   * answered queued (outsideHolds.ts); [tell] is the device told later what came of them.
   */
  sendTurn(agentId: string, text: string, what?: SendKind, tell?: DeviceTell): SendOutcome | Promise<SendOutcome> {
    // A Promise only when another app's source or the pane's delivery takes the words, which answer once they are typed,
    // reached or refused.
    // Whatever the view when they are delivered: words spoken on an app's ring still reach their agent after Harness
    // settles in front, as a tap (focus) and a swipe (swipeEnded) do.
    const on = this.outsideEntry(agentId)
    if (on?.source.send) {
      // Words held for it already are joined or replaced: these never go ahead of them. A prompt open in the terminal is
      // its source's to refuse, as with none held: Enter there would answer it, and it is never held.
      if (this.holds.has(agentId) && on.agent.state !== 'needs-you') return this.holds.hold(on, text, what, tell)
      const answered = this.wordsOut(on, what)
      return on.source.send(on.agent, text, what)
        .then((sent) => sent.ok ? sent : sent.busy ? this.holds.hold(on, text, what, tell)
          : { ok: false, machine: '', reason: sent.reason, message: sent.reason })
        .finally(answered)
    }
    if (this.outside(agentId)) return { ok: false, machine: this.wiring.machineName(), reason: 'it runs outside Harness' }
    // The router's send answers nothing of the pane, so a card could not close on "reached" (#4829). Plain words that go by
    // the delivery are told to the router as spoken to, as its own send tells it (#5497); a card's answer a question.
    const pane = this.wiring.paneSend?.(agentId, text, what ?? 'plain', tell)
    if (pane) {
      if ((what ?? 'plain') === 'plain') this.viaFleet((r) => r.spokeTo(agentId))
      return pane
    }
    return this.viaFleet((r) => r.sendTurn(agentId, text))
  }

  /** Marks words on their way to that agent's session where its source does not, as their start's hook, which the observed
   *  source may hear, reads as the person's. Never as refused: such a source says the same of words it refused before it
   *  typed them and of words it typed that were not answered, and nothing closes a card on a guess (Diego, 2026-11-30). */
  private wordsOut({ agent: { engine, sessionId }, source }: HostEntry, what: SendKind = 'plain'): () => void {
    const answered = sessionId && !MARKING_SOURCES.has(source.id)
      ? this.wiring.wordsOut?.(observedAgentId(engine, sessionId), what) : undefined
    return () => answered?.(false)
  }

  replyPin(id: string, agentId: string): { ok: true; pin: ReplyPin; name: string } | { ok: false; message: string } {
    if (chiefCard(id)) {
      const pin = this.personal?.supervisor.pin(id, agentId)
      return pin ? { ok:true, pin, name:this.describe(agentId)?.name ?? '' } : { ok:false, message:'Answered elsewhere.' }
    }
    const answer = this.wiring.replyPin?.(id, agentId)
    if (answer?.ok) return { ok: true, pin: answer.pin, name: this.describe(agentId)?.name ?? '' }
    return { ok: false, message: answer?.why === 'sending' ? 'Still sending.' : 'Answered elsewhere.' }
  }

  sendReply(pin: ReplyPin, words: string, tell?: DeviceTell): Promise<SendOutcome> {
    if (chiefCard(pin.id)) return this.personal?.supervisor.answer(pin, words) ?? Promise.resolve({ok:false})
    return this.wiring.sendReply?.(pin, words, tell) ?? Promise.resolve({ ok: false })
  }

  clarify(id: string, tell?: DeviceTell): Promise<ClarifyOutcome> {
    return this.wiring.clarify?.(id, tell) ?? Promise.resolve({ ok: false })
  }

  /** The open a tap runs and nothing else of a tap (O15): Clarify answers no card, and nobody turned a dial. On `brings`,
   *  as a rest's: a later rest, pick or tap wins over it, and it stops no tap. */
  async bringAgent(agentId: string): Promise<boolean | 'superseded'> {
    const entry = this.outsideEntry(agentId)
    return entry ? this.openOnPage(entry, ++this.brings) : false
  }

  /** Who the last delivered turn went to, and how long ago — by any of the router's callers. */
  lastRouted(): RouterContinuity | undefined {
    return this.viaFleet((r) => r.lastRouted())
  }

  /** False when the router refused it: its agent's machine is not known, has no lane, or did not answer its last
   *  request (#5598); or when it failed on its computer (#6216). True for an agent outside Harness, which nothing
   *  reaches: the dial has its in-app line for it, never "did not answer", which a dial on a window's tab, not
   *  knowing it is another app's, would show (#5598 review). */
  stopTurn(agentId: string): boolean | Promise<boolean> {
    return !!this.outside(agentId) || this.viaFleet((r) => r.stopTurn(agentId))
  }

  canSpeakQuestion(agentId: string): boolean {
    return !this.outside(agentId) && this.viaFleet((r) => r.canSpeakQuestion(agentId))
  }

  answerReviewed(reviewed: ReviewedAnswer): Promise<AnswerReceipt> {
    // In the words the core asked, which it checks the answer against: a command's card reached the dial in its own (#6063).
    const answer = coreReviewed(reviewed)
    if (this.outside(answer.agentId)) return Promise.resolve({ ok: false, error: 'Use the terminal to answer this question.' })
    // Told once at most: a fleet's router that told it and then failed is asked again here as this host's own, which
    // tells it again for the same answer (#5598 review).
    let counted = false
    return this.viaFleet((r) => r.answerReviewed(answer, () => {
      if (counted) return
      counted = true
      this.answered(answer.agentId, answer.requestId)
    }))
  }

  /** False when refused, and true for an agent outside Harness, as `stopTurn`. */
  answer(agentId: string, requestId: string, given: Record<string, string>): boolean | Promise<boolean> {
    if (this.outside(agentId)) return true
    const answers = coreAnswer(agentId, requestId, given)
    return when(this.viaFleet((r) => r.answer(agentId, requestId, answers)), (sent) => {
      if (sent) this.answered(agentId, requestId)
      return sent
    })
  }

  /** An answer on the dial, for the dial's usage counts, once it goes: a refused send is not an answer, and with the
   *  dial answering again it would count one answer twice (#5598). A count never changes where the answer goes. */
  private answered(agentId: string, requestId: string): void {
    try { this.wiring.answered?.(agentId, requestId) } catch (error) { this.wiring.log(`cable: answer not counted (${errorKind(error)})`) }
  }


  focus(agentId: string): void {
    // A statement about where the user is looking, and the desktop window follows it: turning the dial to
    // an agent switches the terminal on screen to the same one. The daemon still has no window of its own
    // — it forwards, and the app decides what following means for it.
    // FORWARDED FOR EVERY AGENT, including one running on another computer. That used to be refused on
    // the grounds that there was no window here to move — which stopped being true when the desktop app
    // grew panes for remote machines. The hand is still at THIS desk; the pane it wants in front of it
    // may simply belong to a machine somewhere else, and the app is the side that decides what it can do
    // about an agent it does not have.
    // Not for an agent of another app: the dial sends focus on every swipe, and only a tap brings that app forward.
    // A swipe that rests on it shows its pane inside the app (swipeEnded); here it is only seen.
    const outside = this.outsideEntry(agentId)
    if (outside) { outside.source.markSeen?.(agentId); return }
    const machineId = this.machineOf(agentId)
    if (!machineId) {
      // An agent id without its machine is not routable. Guessing the selected or local machine is how a
      // remote dial move used to yank the desktop back to a local agent.
      this.wiring.log(`cable: ignored focus for unknown agent ${agentId}`)
      return
    }
    // No edge to name any more: the carousel only walks agents the window already has a tile for, so a
    // focus arriving from the dial is always about a tile that exists. Which tile to REPLACE was the
    // only question the old arcs answered, and there is nothing left to replace.
    this.wiring.log(`cable: focus ${machineId}/${agentId}`)
    this.wiring.focused?.(machineId, agentId)
  }

  /** Whether a swipe that rests on the agent does anything: shows its pane, only for one of another app in a pane that
   *  app can show now; or, on tmux's or herdr's page, brings its app when its source can open it (spec §4). */
  swipeSwitches(agentId: string, opts: { apps?: boolean } = {}): boolean {
    const outside = this.outsideEntry(agentId)
    if (!outside) return false
    return (outside.source.hasPane?.(outside.agent) ?? false)
      || (this.muxPage(outside.agent, opts) !== undefined && outside.source.capabilities(outside.agent).focus)
  }

  turned(): void {
    this.wiring.turned?.()
  }

  /** A swipe that rested shows the agent's pane, and its app stays where it is; on tmux's or herdr's page with its app
   *  behind, it brings that app (spec §4). One superseded runs nothing. */
  swipeEnded(agentId: string, how: 'rest' | 'superseded', opts: { apps?: boolean } = {}, tell?: DeviceTell): void {
    if (how === 'superseded') { this.wiring.swiped?.('superseded'); return }
    const mine = ++this.brings
    // The agent may have gone, or left its pane, and the dial its page, since the dial turned to it: asked again here, so
    // no source brings forward an app the person has left.
    const outside = this.outsideEntry(agentId)
    const page = outside && this.muxPage(outside.agent, opts)
    // A pane its source can show says nothing of its app on tmux's or herdr's page: a tab app's watch selects a tab
    // behind too, so there its app must be the one in front (spec §4).
    const shows = outside?.source.hasPane?.(outside.agent) && (!page || this.filter.latestFront() === pagesOf(outside.agent)[0])
    let ended: Promise<PaneSwitch | 'superseded' | 'opened'> | undefined
    // The device that rested hears only a toast of the list, by the kind its pane's source names (#5345, #5364).
    const pane: PaneTell | undefined = tell && { line: (kind) => tell.say({ kind }) }
    if (shows) ended = outside?.source.showPane?.(outside.agent, pane)
    else if (outside && page) {
      // `opened` counts an app brought: one with no client app (detached, herdr's own row) has only its pane focused.
      const brings = this.clientApp(outside, page)
      ended = this.openOnPage(outside, mine)
        .then((opened) => opened === 'superseded' ? opened : !opened ? 'failed' : brings ? 'opened' : 'ok')
    }
    void (ended ?? Promise.resolve('failed' as const)).catch(() => 'failed' as const).then((outcome) => this.wiring.swiped?.(outcome))
  }

  /** tmux's or herdr's page, when this dial shows it and the agent is on it: a page with no app of its own to show a pane
   *  in. Only a dial on an app's ring has one, never the window's tab. `showing()` reads the page without switching it. */
  private muxPage(agent: HostAgent, opts: { apps?: boolean }): 'tmux' | 'herdr' | undefined {
    const page = opts.apps && this.windowOf(opts) === null ? this.filter.showing() : undefined
    return (page === 'tmux' || page === 'herdr') && pagesOf(agent).includes(page) ? page : undefined
  }

  /**
   * Brings an agent of tmux's or herdr's page through its source's tap path (a fresh read of its client, its tab, its app
   * or window, its pane), never `openAgent`, which counts a tap. A rest is a 400 ms pause (SWIPE_REST_MS), so browsing
   * the page opens at each pause, each after that read (up to 700 ms, at most one a second per agent): `latest` is whether
   * [mine], this open's turn in `brings`, is still the last, and one a later rest, pick or tap replaced stops at its check
   * (spec §4 Cost).
   */
  private openOnPage(entry: HostEntry, mine: number): Promise<boolean | 'superseded'> {
    return this.openThrough(entry, () => this.brings === mine)
  }

  /** The agent's open through its source's focus, or the one under way that this joins (opening). */
  private openThrough(entry: HostEntry, latest: () => boolean): Promise<boolean | 'superseded'> {
    const id = entry.agent.id
    const under = this.opening.get(id)
    if (under) {
      under.latest.push(latest)
      return under.open
    }
    const asked = [latest]
    const open = (entry.source.focus?.(entry.agent, () => asked.some((one) => one())) ?? Promise.resolve(false))
      .finally(() => this.opening.delete(id))
    this.opening.set(id, { open, latest: asked })
    return open
  }

  /**
   * One tick of the carousel, for a device that has no ring of its own: the paired Autonomous device
   * asks for "next"/"previous" and this picks the neighbour the USB dial's thumb would land on — the same
   * walk (`listAgents()`, the tab in tile order), the same wrap at either end, and the same `focus()`
   * forward to the app. With no current agent on the tab the walk starts at its first (next) or last
   * (previous) tile.
   */
  async stepFocus(direction: 'next' | 'previous', currentAgentId?: string): Promise<{ machineId: string; agentId: string } | 'no_agents'> {
    const walk = (await this.listAgents()).map((a) => a.id)
    if (walk.length === 0) return 'no_agents'
    const at = currentAgentId ? walk.indexOf(currentAgentId) : -1
    const agentId = at < 0
      ? walk[direction === 'next' ? 0 : walk.length - 1]
      : walk[(at + (direction === 'next' ? 1 : walk.length - 1)) % walk.length]
    this.focus(agentId)
    return { machineId: this.machineOf(agentId), agentId }
  }

  scrolled(phase: 'down' | 'move' | 'up', dy: number, velocity: number): void {
    // THE ENDS ARE LOGGED, THE MIDDLE IS NOT. A stroke is a `down`, a dozen `move`s and an `up`, several
    // times a second: logging the middle buries every other line in the file. But the failure this
    // protocol is most exposed to is a stroke that never CLOSES — the far side then holds a drag forever
    // and its list stops answering the mouse — and that failure is invisible without a matching pair to
    // look for. Two lines per swipe buys the one thing worth seeing.
    if (phase !== 'move') {

      this.wiring.log(phase === 'down' ? 'cable: scroll ↓' : `cable: scroll ↑ (v=${velocity})`)
    }
    this.wiring.scrolled?.(phase, dy, velocity)
  }

  updateAgent(agentId: string, model?: string, effort?: string): void {
    if (!this.outside(agentId)) this.viaFleet((r) => r.updateAgent(agentId, model, effort))
  }

  /** The last few turns, newest first, in the shape the dial's tile draws — from the agent's own machine. An agent
   *  outside Harness has only the end of its last turn, as heard here: the card it was sent live. */
  recentSummaries(agentId: string): Promise<Array<{ recap: string; text: string; ask: string; fullText?: string }>> {
    const outside = this.outside(agentId)
    if (outside) {
      // Cut as its live card was (devices.ts outsideTurn): the markdown gone from the headline and the text under it.
      const card = outside.lastAnswer ? deriveAnswerCard(outside.lastAnswer) : null
      return Promise.resolve(card ? [{ ...card, ask: '' }] : [])
    }
    return this.viaFleet((r) => r.recentSummaries(agentId))
  }

  /** The person's own last questions to an agent, newest first — what the router ranks on. */
  recentAsks(agentId: string): Promise<string[]> {
    return this.outside(agentId) ? Promise.resolve([]) : this.viaFleet((r) => r.recentAsks(agentId))
  }

  listModels(agentId: string): Promise<string[]> {
    return this.outside(agentId) ? Promise.resolve([]) : this.viaFleet((r) => r.listModels(agentId))
  }

  /**
   * The image to offer, or null for "nothing to do".
   *
   * Null covers four different situations on purpose, because the device reacts to all of them the same
   * way — by carrying on: it is current, it is running a dev build that must not be touched, the manifest
   * is unreachable, or WE DO NOT KNOW WHICH BOARD THIS IS. An update is an opportunity here, never a
   * condition of working.
   *
   * That fourth case is the one with teeth. The manifest has always been per-board, but this call used to
   * take the default key and so always resolved the round dial's entry — harmless while a dial was the
   * only thing that could plug in, and a brick the moment a Pro could: its ESP32-P4 cannot run an
   * ESP32-S3 image, and the cable that would let us put it right is the firmware that just stopped.
   */
  async firmwareFor(runningVersion: string, key: string, keepalive = false): Promise<{ version: string; image: Buffer; sha256: string } | null> {
    if (env.CABLE_FW_DISABLE) return null
    // A plugged-in dial greets every fifteen seconds, and each greeting read the manifest from GCS: 240 GETs
    // an hour per device, with the pets' sync waiting behind each one (2026-10-29). A keepalive is answered
    // from the last good read for half an hour, so a new image reaches a dial already plugged in within that;
    // a new dial, image or connection reads at once. A failed read is not kept, so the next greeting retries.
    // A read with no entry for the key is kept too, for MISSING_KEEP_MS: with no harness-max image published, a
    // linked Max's greetings each read the manifest again and found nothing, 240 times an hour (#5116).
    const kept = this.releases.get(key)
    const keep = kept?.release ? RELEASE_KEEP_MS : MISSING_KEEP_MS
    // A negative age is a wall clock set back since the read: kept, it would hold until the clock caught up.
    const age = kept ? Date.now() - kept.at : -1
    let release: FirmwareRelease | null
    if (keepalive && kept && age >= 0 && age < keep) {
      release = kept.release
    } else {
      // Greetings from several dials read at once, and an older read can finish last (#5171): what is kept is the
      // answer of the read that started last. This greeting still offers from its own read.
      const seq = ++this.releaseReads
      const read = await readRelease(env.CABLE_FW_MANIFEST_URL, key)
      release = read?.release ?? null
      if (seq > (this.releaseApplied.get(key) ?? 0)) {
        this.releaseApplied.set(key, seq)
        if (read) this.keepRead(key, read)
        else this.releases.delete(key)
      }
    }
    if (!release || !shouldOffer(runningVersion, release.version)) return null
    // An image that could not be used is not downloaded again at the next greeting, 15 s later (#5171).
    const id = holdId(key, release.sha256)
    const hold = this.failedImages.get(id)
    if (hold) {
      const since = Date.now() - hold.at
      // A negative age is a clock set back since the failure, as for the kept read above: tried again.
      if (isRelease(hold, key, release) && since >= 0 && since < IMAGE_RETRY_HOLD_MS) return null
      this.failedImages.delete(id)
    }
    const loaded = await loadImage(release, join(env.ADAPTER_DATA_DIR, 'firmware'), key)
    if (!loaded.image) {
      const { sha256, version, url, size } = release
      this.failedImages.set(id, { key, sha256, at: Date.now(), version, url, size })
      // No URL: its query can be a signature.
      this.wiring.log(`cable: firmware ${key} ${version} image unusable (${loaded.reason}); next try in ${IMAGE_RETRY_HOLD_MS / 60_000} min`)
      return null
    }
    return { version: release.version, image: loaded.image, sha256: release.sha256 }
  }

  /** Keep a manifest read that answered: the kept release, the holds it ends, and the log of a refused entry. */
  private keepRead(key: string, read: ReleaseRead): void {
    const { release } = read
    this.releases.set(key, { release, at: Date.now() })
    // A manifest that moved off a failed release ends its hold, so going back to it later tries it at once.
    for (const [id, hold] of this.failedImages) {
      if (hold.key === key && !(release && isRelease(hold, key, release))) this.failedImages.delete(id)
    }
    // Once per distinct entry: the same bad entry is read again every half hour and at every new connection.
    if (!read.refused) {
      this.refusedLogged.delete(key)
    } else if (this.refusedLogged.get(key) !== read.entry) {
      this.refusedLogged.set(key, read.entry ?? '')
      this.wiring.log(`cable: firmware ${key} entry refused (${read.refused})`)
    }
  }

  /**
   * Which agent the spoken words belong to.
   *
   * The daemon's own router: it scores by name and recent activity, and classifies with an engine CLI the
   * machine is ALREADY running when the score cannot separate the top two. No key, no relay, no network —
   * which is the whole reason voice on the cable does not inherit the hosted path's failure modes.
   */
  /**
   * Give the window first refusal on a spoken task.
   *
   * A pass-through by design: everything interesting — whether a window is even attached, the two-phase
   * wait, the deadlines — belongs to the router in windowRoute.ts, which is testable without a socket.
   * This exists so the session can ask through the same host it asks everything else through.
   */
  async routeInWindow(text: string, cmd?: string): Promise<WindowRoute> {
    if (!this.wiring.routeInWindow) return { t: 'unavailable' }
    try {
      return await this.wiring.routeInWindow(text, cmd)
    } catch (err) {
      // Never let a broken window path swallow a sentence a person spoke: fall back to routing here.
      this.wiring.log(`cable: the window route failed (${errorKind(err)}) — routing here`)
      return { t: 'unavailable' }
    }
  }

  async route(transcript: string, agents: CableAgent[]): Promise<RouteDecision> {
    // Each agent's recaps come from ITS OWN machine — recentSummaries routes by agentId. Scored against
    // the wrong machine's history, a spoken turn is routed by what some other computer's agents were last
    // doing, which is both wrong and completely invisible, because the router always answers with
    // something. The machine name travels too, so two agents with the same name on two computers are
    // distinguishable by the only thing that separates them.
    //
    // Never an agent outside Harness, whatever the caller passed: the backend is sent each candidate's id and name, and
    // nothing of such an agent leaves this computer.
    const candidates: RouterAgent[] = await Promise.all(agents.filter((a) => !this.outside(a.id)).map(async (a) => ({
      id: a.id,
      name: a.name,
      engine: a.engine,
      machine: a.machine,

      // THE QUESTION, not the answer. A recap summarises what the agent replied — "1945." is a correct
      // recap and a useless routing signal, and the next question about the same conversation matches
      // nothing in it.
      //
      // TWO FIELDS, because two routers read this. The backend is sent `prompts` and is told plainly
      // when an agent has none; the local ladder below it still reads `recentSummary`, where a recap
      // standing in for a missing ask is the best it has. Mixing the two into one field is what let a
      // summary of the agent's own replies reach a prompt that called them the person's questions.
      prompts: await this.recentAsks(a.id),
      recentSummary: (await this.recentSummaries(a.id))
        .map((r) => r.ask || r.recap || r.text || '')
        .filter(Boolean)
        .join(' · '),
    })))
    const decision = await routeVoiceTask(transcript, candidates, undefined, undefined, this.lastRouted())
    return { agentId: decision.agentId, confidence: decision.confidence, reason: decision.reason }
  }

  /**
   * Transcribe one capture.
   *
   * The dial records and the daemon transcribes. The device holds no cloud credential and never talks to
   * one; THIS side has an account — `harness login` leaves a real SSO session behind, and the endpoint is
   * gated by it like every other control-plane call.
   *
   * No shared secret, deliberately. This repository is public, so a key baked into it is a key everybody
   * has; a bearer token is issued per person, expires on its own and can be revoked.
   *
   * The 401 retry is not defensive padding. A token can expire between the moment the user pressed the
   * dial's button and the moment the upload finishes — a long dictation is minutes — and losing a spoken
   * sentence to a clock is the one failure the person cannot work around.
   *
   * `signal` reaches both posts, so a recording the person cancelled stops uploading instead of spending
   * their voice quota on words nobody will read.
   */
  async transcribe(pcm: Buffer, sampleRate: number, lang: string, signal?: AbortSignal, options?: TranscribeOptions): Promise<Transcription> {
    if (this.wiring.transcribe) {
      return { transcript: await this.wiring.transcribe(pcm, sampleRate, lang, signal), fallback: false }
    }
    // The text reaches the dial's glass as a toast, so it is addressed to the person holding it, not to
    // a terminal: signing in happens on the computer, and that is the one thing they need to know.
    const accessToken = this.wiring.accessToken
    if (!accessToken || this.wiring.signedIn?.() === false) throw new DeviceLine('signed_out')
    const autonomousEnv = this.wiring.environment?.() ?? ''

    const url = `${this.backendHttpBase()}${env.CABLE_STT_PATH}?lang=${encodeURIComponent(lang)}${options?.fallback ? '&fallback=1' : ''}`
    // The WAV is built ONCE: it is the same bytes on a retry, and re-encoding megabytes to say the same
    // thing twice is time taken out of a person's turn.
    const boundary = `harness-${Math.random().toString(36).slice(2)}`
    const body = multipart(wav(pcm, sampleRate), 'voice.wav', 'audio/wav', boundary)

    // Where the wait went, one line per upload, numbers only (#5340: a 12 s clip waited 12.4 s, and the log held only
    // the sum): the sign-in, the posts until their answer, and the backend's own parts of it.
    const spent = { token: 0, wait: 0, posts: 0 }
    const timed = async <T>(part: 'token' | 'wait', step: () => Promise<T>): Promise<T> => {
      const from = performance.now()
      try { return await step() } finally { spent[part] += performance.now() - from }
    }
    const said = (end: string) => this.wiring.log(`cable: stt token=${Math.round(spent.token)}ms ` +
      `wait=${Math.round(spent.wait)}ms posts=${spent.posts} · ${end}`)

    const post = async (token: string) => {
      spent.posts++
      return fetch(url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'x-autonomous-env': autonomousEnv,
          'content-type': `multipart/form-data; boundary=${boundary}`,
          // How the backend counts the dial's voice apart from the rest (Decision 4): a fixed value, never an id.
          [DIAL_VOICE_SURFACE_HEADER]: DIAL_VOICE_SURFACE,
        },
        body,
        signal,
      })
    }

    // An AuthSessionError's message carries the backend's or SSO's words inside a terminal sentence ("Run harness
    // login"): the device gets a fixed line by its code, and the log only the code (#5352).
    const signIn = (ask: () => Promise<string>) => ask().catch((err: unknown) => {
      const code = err instanceof AuthSessionError ? err.code : errorKind(err)
      this.wiring.log(`cable: stt token failed code=${code}`)
      throw SIGN_IN_TOKEN_CODES.has(code)
        ? new DeviceLine('sign_in')
        : new DeviceLine('voice_unavailable')
    })

    let res: Response
    try {
      let token = await timed('token', () => signIn(() => accessToken()))
      res = await timed('wait', () => post(token))
      if (res.status === 401) {
        // `failedToken` is what makes this one refresh rather than a loop: the manager only refreshes when
        // the token that failed is still the current one, so two callers racing a stale token do not each
        // burn a refresh.
        await res.body?.cancel()
        token = await timed('token', () => signIn(() => accessToken({ force: true, failedToken: token })))
        res = await timed('wait', () => post(token))
      }
    } catch (err) {
      said('failed')
      throw err
    }
    said(`server ${serverParts(res.headers.get('server-timing'))}`)
    if (!res.ok) {
      const failure = await transcriptionFailure(res)
      // Keep the backend error category and edge request id, never the audio, transcript, token or raw
      // response. A bare 403 previously disappeared into a device toast with no way to diagnose it.
      this.wiring.log(`cable: stt HTTP ${res.status} code=${failure.code} kind=${failure.kind} request=${failure.request}`)
      throw failure.line
    }

    const json = (await res.json()) as { success?: boolean; data?: { transcript?: string; fallback?: unknown }; error?: { code?: unknown } }
    if (!json.success) {
      // A 200 that says success:false comes from something in between (a proxy, an older backend): its message is that
      // program's words, so only its code is read, through the known list, and the line is fixed by it (#5352).
      const code = knownSttCode(json.error?.code)
      this.wiring.log(`cable: stt failed code=${code}`)
      throw SIGN_IN_STT_CODES.has(code)
        ? new DeviceLine('sign_in')
        : new DeviceLine('stt_failed')
    }
    // Only a true offers a fallback: an older backend sends no field, and a proxy's other value keeps today's rule (#5574).
    return { transcript: json.data?.transcript ?? '', fallback: json.data?.fallback === true }
  }

  /**
   * Where every dial's Talk turn or Reply streams, the Pro's, the Max's and the round dial's (#5666, #5804, #5916): the
   * backend's socket the daemon already talks to, with the turn's language and rate and the account's environment, and
   * the core's sign-in, which goes as the first subprotocol, never in the URL. None while signed out, whose segments
   * say to sign in, or with the devices' tests' transcriber; with none, or a stream that fails, the turn goes in
   * segments.
   */
  voiceStreamDial(lang: string, sampleRate: number): VoiceStreamDial | undefined {
    const accessToken = this.wiring.accessToken
    if (this.wiring.transcribe || !accessToken || this.wiring.signedIn?.() === false) return undefined
    const query = new URLSearchParams({ lang, sr: String(sampleRate), autonomousEnv: this.wiring.environment?.() ?? '' })
    return { url: `${env.BACKEND_WS_URL.replace(/\/$/, '')}${VOICE_STREAM_PATH}?${query}`, token: accessToken }
  }

  /** The control plane, derived from the socket URL the daemon already talks to. */
  private backendHttpBase(): string {
    return env.BACKEND_WS_URL.replace(/\/$/, '').replace(/^wss:/, 'https:').replace(/^ws:/, 'http:')
  }

  log(line: string): void {
    this.wiring.log(line)
  }
}

/** The backend's parts of an upload's time, from its Server-Timing (backend/src/routes/voice.ts): whole ms for the
 *  names it sends and nothing else, so no other service's entry and no text reaches the log; `none` from an older one. */
function serverParts(header: string | null): string {
  const parts = ['read', 'quota', 'stt', 'total'].flatMap((name) => {
    const dur = header?.match(new RegExp(`(?:^|,)\\s*${name};dur=(\\d{1,9})\\s*(?=,|$)`))?.[1]
    return dur ? [`${name}=${dur}ms`] : []
  })
  return parts.length > 0 ? parts.join(' ') : 'none'
}

/** The voice service's error codes this daemon reads; any other is `unknown`, so no other text reaches the log. */
const STT_CODES: ReadonlySet<string> = new Set([
  'AUTONOMOUS_ENV_MISMATCH', 'AUTONOMOUS_ENV_NOT_ALLOWED', 'UNAUTHORIZED',
  'AUTH_SERVICE_UNAVAILABLE', 'STT_FAILED', 'BAD_REQUEST', 'DAILY_VOICE_LIMIT_REACHED',
])
/** The voice service's codes that mean this computer's sign-in no longer works for voice. */
const SIGN_IN_STT_CODES: ReadonlySet<string> = new Set(['UNAUTHORIZED', 'AUTONOMOUS_ENV_MISMATCH', 'AUTONOMOUS_ENV_NOT_ALLOWED'])
/** The session's codes for a sign-in that is over; UNAVAILABLE is one that could not be renewed just now. */
const SIGN_IN_TOKEN_CODES: ReadonlySet<string> = new Set(['MISSING', 'INVALID_REFRESH', 'SIGN_IN_AGAIN'])

const knownSttCode = (candidate: unknown): string =>
  typeof candidate === 'string' && STT_CODES.has(candidate) ? candidate : 'unknown'

/** Turn known service failures into short device instructions without reflecting response contents. */
async function transcriptionFailure(res: Response): Promise<{ line: DeviceLine; code: string; kind: string; request: string }> {
  const contentType = res.headers.get('content-type') ?? ''
  const kind = res.headers.get('cf-mitigated') === 'challenge' ? 'challenge'
    : contentType.includes('application/json') ? 'json' : contentType.includes('text/html') ? 'html' : 'other'
  let code = 'unknown'
  if (contentType.includes('application/json')) {
    const body = await res.json().catch(() => null) as { error?: { code?: unknown } } | null
    code = knownSttCode(body?.error?.code)
  } else {
    await res.body?.cancel()
  }
  const ray = res.headers.get('cf-ray') ?? ''
  const request = /^[a-f0-9]{16}-[A-Z]{3,8}$/.test(ray) ? ray : 'unknown'
  const line = res.status === 401 || code === 'AUTONOMOUS_ENV_MISMATCH' || code === 'AUTONOMOUS_ENV_NOT_ALLOWED'
    ? new DeviceLine('sign_in')
    : res.status === 403 ? new DeviceLine('upload_refused')
    : res.status === 429 ? new DeviceLine(code === 'DAILY_VOICE_LIMIT_REACHED' ? 'voice_limit' : 'quota')
    : res.status >= 500 ? new DeviceLine('voice_unavailable')
    : new DeviceLine('stt_http', res.status)
  return { line, code, kind, request }
}

/**
 * Wrap raw 16-bit little-endian mono PCM in a WAV header.
 *
 * A self-describing container rather than raw samples, and the server depends on it: it forwards the file
 * under its own Content-Type with NO encoding or sample-rate hints, precisely so the container can state
 * its own rate. Headerless PCM would be read as if the first 44 bytes were audio.
 */
export function wav(pcm: Buffer, sampleRate: number): Buffer {
  const header = Buffer.alloc(44)
  header.write('RIFF', 0)
  header.writeUInt32LE(36 + pcm.length, 4)
  header.write('WAVE', 8)
  header.write('fmt ', 12)
  header.writeUInt32LE(16, 16) // fmt chunk size
  header.writeUInt16LE(1, 20) // PCM
  header.writeUInt16LE(1, 22) // mono
  header.writeUInt32LE(sampleRate, 24)
  header.writeUInt32LE(sampleRate * 2, 28) // byte rate: rate * channels * 2
  header.writeUInt16LE(2, 32) // block align
  header.writeUInt16LE(16, 34) // bits per sample
  header.write('data', 36)
  header.writeUInt32LE(pcm.length, 40)
  return Buffer.concat([header, pcm])
}

/**
 * One file as multipart/form-data, in the shape the endpoint's `req.file()` expects.
 *
 * Every newline is CRLF: the format requires it, and a bare \n produces a body some parsers accept and
 * Fastify's does not — surfacing as "Missing audio file" for a request that plainly contains one.
 */
export function multipart(file: Buffer, filename: string, mimeType: string, boundary: string): Buffer<ArrayBuffer> {
  const head = Buffer.from(
    `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
      `Content-Type: ${mimeType}\r\n\r\n`,
    'utf8',
  )
  return Buffer.concat([head, file, Buffer.from(`\r\n--${boundary}--\r\n`, 'utf8')])
}

/**
 * A tool card as one short step line ("Read · cableSession.ts") for a `steps-v1` device's working screen, or null.
 *
 * The working screen otherwise has only the assistant's prose to show, and a turn that is all tool calls
 * has none. A path argument keeps its last segment.
 */
export function cableStepFor(
  frame: { type?: string; agentId?: string; payload?: { kind?: string; text?: string; recap?: string } },
): { agentId: string; step: string } | null {
  if (frame.type !== 'commander_event' || !frame.agentId || frame.payload?.kind !== 'tool') return null
  const tool = (frame.payload.text ?? '').trim()
  if (!tool) return null
  let arg = (frame.payload.recap ?? '').replace(/[\r\n\t]+/g, ' ').trim()
  if (/^[~.]?\/\S+$/.test(arg)) arg = arg.replace(/\/+$/, '').split('/').at(-1) ?? arg
  const step = arg ? `${tool} \u00b7 ${arg}` : tool
  return { agentId: frame.agentId, step: [...step].slice(0, 120).join('') }
}

/**
 * Translate one device-bound `commander_event` into the cable's vocabulary.
 *
 * Returns null for cards the dial has no use for. The kinds are the WiFi device's own, unchanged: a new
 * kind reaches the cable the day it reaches the socket.
 */
export function cableEventFor(
  frame: { type?: string; agentId?: string; payload?: { kind?: string; text?: string; recap?: string; subagent?: unknown; restored?: unknown; notNews?: unknown; update?: unknown; fullText?: unknown; failed?: unknown; tier?: unknown } },
): { kind: 'processing' | 'done' | 'summary' | 'error'; agentId: string; text: string; recap: string; subagent: boolean; notNews?: NotNews; update?: string; fullText?: string; failed?: boolean; tier?: Tier } | null {
  if (frame.type !== 'commander_event' || !frame.agentId) return null
  const kind = frame.payload?.kind
  if (kind !== 'processing' && kind !== 'done' && kind !== 'summary' && kind !== 'error') return null
  // A sub-agent's turn end or a restored recap: the tile redraws, nobody is told (lib/agentNotifications.ts `silentCard`).
  const silent = silentCard(frame.payload ?? {})
  // `notNews`: why a silent card is not news (lib/agentNotifications.ts), for the devices' log; a word that is not one is dropped.
  const notNews = notNewsOf(frame.payload ?? {})
  const update = frame.payload?.update
  const fullText = frame.payload?.fullText
  // `tier`: how loudly the turn tells, decided once by the recaps (services/recaps.ts) for every screen.
  const tier = frame.payload?.tier
  // An error card carries the engine's own raw words (kept whole in the app); the other kinds come masked from the recaps.
  const text = frame.payload?.text ?? ''
  return { kind, agentId: frame.agentId, text: kind === 'error' ? maskSecrets(text).text : text, recap: frame.payload?.recap ?? '', subagent: silent,
    ...(notNews ? { notNews } : {}),
    ...(kind === 'processing' && typeof update === 'string' ? { update } : {}),
    ...(kind === 'summary' && frame.payload?.failed === true ? { failed: true } : {}),
    ...(kind === 'summary' && typeof fullText === 'string' && fullText ? { fullText } : {}),
    ...(kind === 'summary' && isTier(tier) ? { tier } : {}) }
}

/**
 * Translate one device-bound `commander_question` into the dial's `question`.
 *
 * A sibling of `cableEventFor` rather than a branch inside it, because the shapes have nothing in common
 * — this one carries a requestId and an option list, not a card. Until this existed the dial's whole
 * question screen was complete, wired and unreachable: nothing on this side ever produced the message.
 */
export function cableQuestionFor(
  frame: { type?: string; agentId?: string; payload?: { requestId?: string; questions?: unknown; dialog?: unknown; queued?: unknown; permission?: unknown } },
): { agentId: string; requestId: string; questions: unknown; dialog?: PersonDialog; queued?: true } | null {
  if (frame.type !== 'commander_question' || !frame.agentId) return null
  const requestId = frame.payload?.requestId
  const questions = frame.payload?.questions
  if (typeof requestId !== 'string' || !requestId || !Array.isArray(questions)) return null
  // A dialog the engine waits on (#5479): a code, which only the known ones the dial takes pass. Another is no question
  // with none to ask, so it is dropped whole rather than shown as an empty one.
  const dialog = frame.payload?.dialog
  // A question an agent queued while it works (#5520): the devices keep its agent's one ring through the next one.
  if (dialog === undefined) return { agentId: frame.agentId, requestId, questions: dialCommandCard(frame.agentId, requestId, questions, frame.payload?.permission),
    ...(frame.payload?.queued === true && { queued: true as const }) }
  return isPersonDialog(dialog) && dialTakes(dialog) ? { agentId: frame.agentId, requestId, questions, dialog } : null
}

/**
 * Translate one device-bound `commander_question_close` into the dial's `question.close`.
 *
 * The other half of `cableQuestionFor`. A question is a TUI dialog in a pane, not a server-side object,
 * so "somebody answered it" reaches this daemon as "the dialog is no longer on the pane" — and every
 * client still drawing it has to be told, or it sits waiting for an answer nobody can give any more.
 */
export function cableQuestionCloseFor(
  frame: { type?: string; agentId?: string; payload?: { requestId?: string } },
): { agentId: string; requestId: string } | null {
  if (frame.type !== 'commander_question_close' || !frame.agentId) return null
  const requestId = frame.payload?.requestId
  if (typeof requestId !== 'string' || !requestId) return null
  return { agentId: frame.agentId, requestId }
}
