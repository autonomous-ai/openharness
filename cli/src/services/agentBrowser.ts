/**
 * The agent browser: a sandboxed Chrome under Podman beside each agent whose Browser is on, set up by Harness when
 * Podman is missing (docs/superpowers/specs/2026-11-10-agent-browser-design.md). Its parts are in agentBrowser/; this
 * wires them to the core: the port the core tells an agent's start, stop and purge, and reads its frame's `browser`
 * through, and the requests the apps send.
 *
 * Its person turns its Browser on and off from its chat (`agent_browser_start`, `_stop`;
 * docs/superpowers/specs/2026-11-11-browser-from-chat-design.md), and so does the agent from its own pane: any of its
 * commands starts its own browser, and `harness browser stop` stops it. "The agent does it all, with no switch to turn on
 * first: it may start and stop **its own** browser." (Ken, #5080; docs/plans/2026-12-10-agent-browser-from-help-design.md.)
 * The person keeps the last word: their Stop holds the browser off, and their agent's commands answer `HELD`, until their
 * Start. Whose Browser is on, and whose is held, is this service's own, kept in its state file (`on`, `held`), and no
 * part of the core: the browser starts and stops in the order it was asked, and comes back with its agent while it is on.
 * What happens to agents it hears as every service that follows agents does (`CoreApi.agents.follow`): an agent here
 * starts its browser if it is on, one that ended stops it and keeps its profile, and one purged loses it. The agent
 * learns of it from two lines typed into it (agentBrowser/notices.ts): when its browser is ready, and at its person's
 * Stop.
 *
 * The browser moves with its pane (decision 19): when a new agent takes the pane its previous agent ended in, the core
 * says so (`taken`). The entry, its profile and whether it is on go to the new agent in both agents' queues
 * (agentBrowser/browsers.ts `move`), and the new agent's browser starts on the same volume once it runs, and it is
 * typed the ready line. Every name in Podman comes from the entry's profile, so the stream and the tool server exec
 * into the container the profile names.
 *
 * Until 2026-11-15 the core kept whose Browser was on, as a flag on each agent's row. Each agent seen running with that
 * flag still set has it taken in here once (`adopted`), which migrates them all as their agents run, and keeps a
 * Desktop from before Browser left New agent working: its create still sets the flag. Delete that on or after
 * 2026-12-18, with the row's field (lib/registry.ts `browser`).
 *
 * The agent drives it with `harness browser <command>` from its own pane (`agent_browser_run`, from this computer only):
 * the core proves the pane and names its agent, never an id the command sends, and the command runs on that agent's tool
 * server, which this service holds while the browser is ready (agentBrowser/toolServers.ts), one at a time. A command on
 * a browser that is off starts it, and one on a failure the agent can fix tries it again with Podman measured anew:
 * either waits for that measure and, when Podman is ready, for the start's look at what runs, at the machine's memory and
 * at the browser limit, `MEASURE_WAIT_MS` at most; never for the machine's start, the image or the container. It
 * answers what it found with what its fix needs. One while it readies answers its state at once, and none reads the
 * backend. The person's panel sizes Chrome's window through the same tool server (`agent_browser_window`).
 *
 * The settings are its person's before the first Start too: a proxy set then is the one the browser first connects
 * through, never the machine's own address.
 *
 * It looks at Podman only once it is used (an agent whose Browser is on, or a request), or at once when its state file
 * says it was used before: a computer whose person never started a browser never runs Podman for it.
 */
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { availableParallelism, totalmem } from 'node:os'
import { join, resolve } from 'node:path'
import { harnessPath, legacyHarnessPath, type HomeLook } from '../config/harnessHome.js'
import { accountHome } from '../lib/accountHome.js'
import { AGENT_BROWSER_REQUESTS, mayOpenBrowser, type AgentLife, type AgentView, type Asker, type CoreApi, type CorePorts, type ServiceRequests } from '../core/api.js'
import { sweepAgentTmpWhenDue } from '../lib/agentTmp.js'
import { codeOrLength, errorKind } from '../lib/log.js'
import { browserTools } from '../lib/browserToolsAsset.js'
import type { ProductUsageMetric } from '../lib/productUsageContract.js'
import { BROWSER_CHUNK_BYTES, encodeTerminalLocal } from '../lib/terminalBinary.js'
import type { RegisteredSession } from '../lib/registry.js'
import { resolveViaLoginShell } from '../lib/tmuxOnPath.js'
import { Browsers, type BrowserState } from './agentBrowser/browsers.js'
import { Containers } from './agentBrowser/containers.js'
import { watchEvents } from './agentBrowser/events.js'
import { exitZone, testProxy, type ExitLookupDeps } from './agentBrowser/exitLookup.js'
import { download, run, sha256 } from './agentBrowser/hostTools.js'
import { ensureImage } from './agentBrowser/image.js'
import { Notices } from './agentBrowser/notices.js'
import { createPodman, PodmanError, type Podman } from './agentBrowser/podman.js'
import { clampWindow, humanMode, parseSettings, publicSettings, screenSize, type BrowserHost } from './agentBrowser/settings.js'
import { canAskForPassword, Setup } from './agentBrowser/setup.js'
import { StateFile } from './agentBrowser/stateFile.js'
import { BROWSER_PACING_BYTES_PER_SECOND, BROWSER_WINDOW, BrowserStreamManager } from './agentBrowser/streams.js'
import { ToolServers, type ToolChild, type ToolReply } from './agentBrowser/toolServers.js'

export { AGENT_BROWSER_REQUESTS } from '../core/api.js'

type SetupDeps = ConstructorParameters<typeof Setup>[0]
type Reply = Record<string, unknown>

const LOCAL_ONLY = { error: 'LOCAL_ONLY' }
const INVALID_REQUEST = { error: 'INVALID_REQUEST' }
/** What a Start is answered while this service does not know whether its agent runs: asked again, it is answered. */
const UNANSWERED = { error: 'SERVICE_UNAVAILABLE', service: 'agentBrowser', retryable: true }
/** What the agent's command is answered while its person's Stop holds its browser off (#5080, decision 8). */
const HELD = { error: 'HELD' }
/** What the agent's other commands are answered once its own `harness browser stop` stopped them (#5080, decision 15). */
const STOPPED_BY_AGENT = { error: 'STOPPED_BY_AGENT' }
/**
 * The failures the agent fixes itself from the commands its reply names (#5080, decision 10): its next command tries
 * again, with Podman measured anew. Every other waits for its person's Retry or Start, so an image build never loops.
 */
const AGENT_FIXABLE: ReadonlySet<string> = new Set(['needs_setup', 'podman_manual', 'podman_install_failed', 'podman_old', 'podman_memory', 'podman_down', 'browser_limit'])
/**
 * How long the agent's command waits for Podman's measure (#5080) and, when Podman is ready, for the start's look at what
 * runs (`podman ps`), at the machine's memory (`podman info`) and at the browser limit (`Browsers.measured`). The measure
 * took 0.2-0.4 s on the Mac Studio (2026-12-10) and runs about 35 s at worst (`podman info`'s 5 s, then `machine list`'s
 * 30 s), and the look after it up to 35 s more (`podman ps`'s 30 s, `podman info`'s 5 s): past this the command says it
 * checks Podman, and the next reads what it found. Catch-up's 10 s and this fit in the 35 s `harness browser` waits.
 */
const MEASURE_WAIT_MS = 10_000
/** A measure that outlasted the command's wait. */
const CHECKING_PODMAN = { error: 'NOT_READY', state: 'starting', step: 'checking_podman' }
/** Setup's own failures whose Retry installs Podman again (agentBrowser/setup.ts); no start fails with them. */
const SETUP_INSTALL_FAILURES = new Set(['podman_install_failed', 'podman_manual'])
/** What a viewer's bytes are piped through inside a browser's container: to Xvnc, which listens on the container's own
 *  loopback and publishes no port. */
const VNC_PIPE = ['socat', 'STDIO', 'TCP:127.0.0.1:5900']
// The tool server in the image (cli/assets/browser/browser-tools.mjs), one JSON-RPC message per line on its stdio.
const TOOL_SERVER = ['node', '/opt/harness-browser/browser-tools.mjs']
/** Answered by name on Windows, so Desktop says Browser does not run there rather than "update Harness" (spec § Desktop),
 *  and an agent's `harness browser` that asks anyway reads the same. */
const NAMED_ON_WINDOWS: ReadonlySet<string> = new Set(['agent_browser_start', 'agent_browser_stop', 'agent_browser_run', 'agent_browser_window'])

export interface AgentBrowserOptions {
  /** Whether what it follows of the agents is caught up: in its own process, the core's first answer since it connected
   *  (services/followLink.ts `ready`); in the core's, at once. */
  followed?: () => Promise<boolean>
  /** Every agent here, live and stopped, read now; null when the core did not answer. */
  everyAgent?: () => Promise<RegisteredSession[] | null>
  /** Presence for settings only; an older core can name ids without supplying migration rows. Null is unknown. */
  hasAgent?: (agentId: string) => Promise<boolean | null>
  /** A core from before 2026-11-15 keeps Browser flags itself. Its move includes the destination row and on/off;
   *  the process completes that core's handshake after this move. Delete on or after 2026-12-18. */
  legacyMoves?: (move: (from: string, session: RegisteredSession, on: boolean) => Promise<boolean>) => () => void
  podman?: Podman
  platform?: NodeJS.Platform
  host?: BrowserHost
  /** What setup does on this computer, for a spec (agentBrowser/hostTools.ts by default). */
  setup?: Partial<Omit<SetupDeps, 'podman' | 'platform' | 'step'>>
  lookup?: ExitLookupDeps
  now?: () => Date
  /** For a spec: how long the agent's command waits for Podman's measure (`MEASURE_WAIT_MS`). */
  measureWaitMs?: number
}

/** The daemon's id on Podman's labels: a dev or test daemon beside the installed one never touches another's. The
 *  default data folder is labelled by its spelling before Harness's folder moved on Linux, so a browser started before
 *  the move stays this daemon's after it. */
export function daemonIdOf(dataDir: string, home = accountHome(), platform = process.platform, look?: HomeLook): string {
  const folder = resolve(dataDir)
  const labelled = folder === resolve(harnessPath('cli', home, platform, look), 'data') ? join(legacyHarnessPath('cli', home, platform), 'data') : folder
  return createHash('sha256').update(labelled).digest('hex').slice(0, 16)
}

/** The machine's zone and language, read once: a browser's defaults (spec § Settings per agent). Under launchd the
 *  locale may be plain `en-US`; the person changes it in the settings. */
function machineHost(): BrowserHost {
  const { timeZone, locale } = Intl.DateTimeFormat().resolvedOptions()
  return { timeZone, languages: locale }
}

/**
 * What a browser that is not ready is, as the agent reads it: `setup` with its step, `starting`, or its failure's name
 * with what its fix needs, the setup's cause and the machine its commands name (#5080). Never the platform: the agent's
 * CLI runs on the browser's computer. One that reads ready, or reads nothing, is coming back: its tool server ended with
 * its container before Podman's event said so.
 */
function notReady(shown: BrowserState | undefined): Reply {
  if (!shown || shown.state === 'ready') return { error: 'NOT_READY', state: 'starting' }
  const { state, step, error, cause, machine } = shown
  return { error: 'NOT_READY', state: error ?? state, ...(step ? { step } : {}), ...(cause ? { cause } : {}), ...(machine ? { machine } : {}) }
}

/** Whether [work] settles within [ms], and before [gone] aborts: an asker that went reads no answer. Its timer and its
 *  listener go either way. */
function settlesWithin(work: Promise<void>, ms: number, gone?: AbortSignal): Promise<boolean> {
  if (gone?.aborted) return Promise.resolve(false)
  return new Promise((resolve) => {
    const end = (settled: boolean) => {
      clearTimeout(timer)
      gone?.removeEventListener('abort', left)
      resolve(settled)
    }
    const left = () => end(false)
    const timer = setTimeout(left, ms)
    gone?.addEventListener('abort', left, { once: true })
    void work.then(() => end(true))
  })
}

/** A tool's answer as `harness browser` prints it: its words, its image, and whether the tool failed. */
function commandReply(reply: ToolReply): Reply {
  const text = reply.content.flatMap(part => (part.type === 'text' ? [part.text] : [])).join('\n')
  const image = reply.content.find(part => part.type === 'image')
  return { ok: true, text, ...(image ? { image: image.data } : {}), ...(reply.isError ? { failed: true } : {}) }
}

/** A failure the apps can act on, named; anything else is the service's own and counts against it. */
function named(error: unknown): Reply {
  if (error instanceof PodmanError) return { error: error.code }
  if (error instanceof Error && error.message.startsWith('invalid browser setting')) return { error: 'INVALID_SETTINGS', detail: error.message }
  throw error
}

/**
 * Windows is not in v1 (spec § Later: Windows): WSL 2 could not be tested on any runner or VM we have. Nothing here
 * runs Podman, the port tells the core no agent has a browser, and every request says so.
 */
function unsupported(ports: Pick<CorePorts, 'agentBrowser'>): ServiceRequests {
  ports.agentBrowser = {
    stream: () => false,
    streamInput: () => false,
    streamClosed: () => {},
    streamRoute: () => {},
    streamTransportError: () => {},
    streamRefused: () => {},
    stop: () => {},
  }
  return Object.fromEntries(AGENT_BROWSER_REQUESTS.map(type => [type, () => (type === 'agent_browser_available'
    ? { state: 'unsupported' }
    : { error: NAMED_ON_WINDOWS.has(type) ? 'NOT_ON_WINDOWS' : 'UNSUPPORTED' })]))
}

export function startAgentBrowser(core: CoreApi, ports: Pick<CorePorts, 'agentBrowser'>, options: AgentBrowserOptions = {}): ServiceRequests {
  const platform = options.platform ?? process.platform
  if (platform === 'win32') return unsupported(ports)
  const podman = options.podman ?? createPodman()
  const now = options.now ?? (() => new Date())
  const measureWaitMs = options.measureWaitMs ?? MEASURE_WAIT_MS
  const log = (line: string) => console.log(line)
  const count = (name: string) => core.count?.(name as ProductUsageMetric)
  const daemonId = daemonIdOf(core.dataDir)
  const statePath = join(core.dataDir, 'agent-browser.json')
  const state = new StateFile(statePath)

  const containers = new Containers(podman, daemonId, log)
  const notices = new Notices({ state, turns: core.turns, measure: count, log })
  // podman.spawn pipes all three: the child's stdin and stdout are there. Only a ready browser's is started, and a
  // ready browser has an entry, so a profile; a state file that cannot be read is a tool server that cannot start.
  const toolServers = new ToolServers({ spawn: agentId => podman.spawn(containers.execArgs(browsers.profile(agentId)!, TOOL_SERVER)) as ToolChild, log })
  /** The commands an agent may run: the tools of `browser-tools.json`, by the name `harness browser` gives them. */
  const tools: ReadonlySet<string> = new Set(browserTools().tools.map(tool => tool.name))
  const followed = options.followed ?? (async () => true)
  const everyAgent = options.everyAgent ?? (async () => core.agents.all())
  /** The folder `harness browser` keeps its screenshots and long output in where nothing sets a TMPDIR
   *  (agentClient/browserOutput.ts), swept of what nothing changed in for a week, at most once a day (lib/agentTmp.ts):
   *  as this service begins, and as an agent runs a command. The core swept it at each launch until 2026-11-15. */
  const sweepTmp = () => sweepAgentTmpWhenDue({ platform, dataDir: core.dataDir, log: line => log(`[agent-tmp] ${line}`), now: () => now().getTime() })
  /** Whether the agent's Browser is on: its person's Start or its own command, until a Stop. A state file that cannot be
   *  read has none on, and every browser that tries to start says so. */
  const isOn = (agentId: string): boolean => {
    try { return state.read().on?.[agentId] === true } catch { return false }
  }
  /** Whether the agent's person's Stop holds its browser off until their Start (`setOn`). A state file that cannot be
   *  read holds none: the start it lets through says the file cannot be read. */
  const isHeld = (agentId: string): boolean => {
    try { return state.read().held?.[agentId] === true } catch { return false }
  }
  // Built after setup, which tells it each step.
  let browsers: Browsers
  /** The frame's `browser` part: its state and the screen's size, which the Desktop's List draws the browser in. The
   *  screen stays out of BrowserState, whose fields are compared one by one. A state file that cannot be read, or a
   *  saved screen that is none of the settings', must not stop the frame: the part goes out without the screen, and the
   *  Desktop draws the default. */
  const browserPart = (agentId: string, shown: BrowserState | undefined) => {
    if (!shown) return {}
    try {
      const screen = screenSize(browsers.settings(agentId).screen)
      return { browser: screen ? { ...shown, screen } : shown }
    } catch (error) {
      // Only the state file's own failure, which `state_unreadable` says: anything else is a bug, for the logs.
      if (!(error instanceof PodmanError)) throw error
      return { browser: shown }
    }
  }
  /**
   * The viewers' streams of this machine's browsers (agentBrowser/streams.ts). Each is this service's own exec into a
   * ready browser's container; its answers and the screen's bytes go to the core, which holds each to the connection
   * that opened the stream (core/browserStreams.ts). Until the audit of 2026-11-12 the core ran these itself.
   */
  const streams = new BrowserStreamManager({
    exec: (agentId) => {
      const shown = browsers.state(agentId)
      if (!shown) return { error: 'NO_BROWSER' }
      if (shown.state !== 'ready') return { error: 'NOT_READY' }
      // A ready browser has an entry, so a profile; one whose state file cannot be read now has no stream to open.
      let profile: string
      try { profile = browsers.profile(agentId)! } catch { return { error: 'NOT_READY' } }
      // Ready means Podman was found: it started this container. Xvnc listens on 5900 inside the container only (no
      // published port), so a viewer's bytes reach it through this exec.
      return { spawn: () => podman.spawn(containers.execArgs(profile, VNC_PIPE)) }
    },
    sendTarget: (connId, type, payload) => core.clients.browserFrame?.(connId, type, payload) ?? false,
    // Framed once, here, as a window is sent it: the core sends it on as it is, to the connection it holds the stream
    // for, whichever this names.
    sendBinaryTarget: (_connId, frame) => {
      const encoded = encodeTerminalLocal(frame)
      return !!encoded && (core.clients.browserBytes?.(encoded) ?? false)
    },
    measure: count,
    // As a window: only a ready browser of a running service, so a text never starts a tool server for one that is not.
    typeText: (agentId, text, at, given) => stopped || browsers.state(agentId)?.state !== 'ready'
      ? Promise.resolve('refused' as const)
      : toolServers.typeText(agentId, text, at, given),
    pacing: { bytesPerSecond: BROWSER_PACING_BYTES_PER_SECOND },
    window: BROWSER_WINDOW,
    chunkBytes: BROWSER_CHUNK_BYTES,
  })
  const setup = new Setup({
    podman, platform, arch: process.arch,
    download, sha256, run, which: resolveViaLoginShell, interactive: canAskForPassword,
    hostMemoryBytes: totalmem(), hostCpus: availableParallelism(),
    ...options.setup,
    step: step => browsers.setupStep(step),
  })
  browsers = new Browsers({
    podman, setup, state, log,
    containers,
    image: byPerson => ensureImage(podman, now(), log, byPerson),
    host: options.host ?? machineHost(),
    exitZone: proxy => exitZone(proxy, options.lookup),
    changed: (agentId) => {
      const shown = browsers.state(agentId)
      // A browser that leaves ready takes its tool server with it: what runs or waits is answered the state now.
      if (shown?.state !== 'ready') toolServers.end(agentId, 'ENDED')
      if (shown?.state === 'ready') notices.ready(agentId)
      const session = live.get(agentId)
      if (session) core.agents.publishFrame?.(session, browserPart(agentId, shown))
    },
    closeViewers: agentId => streams.closeAgent(agentId),
    measure: count,
    podmanAnswered: () => events?.wake(),
  })

  /** The live agents, as the core told of them (`CoreApi.agents.follow`): each with its row as it began to run here. */
  const live = new Map<string, AgentView>()
  /** The agents whose browser this service started and has not stopped since. */
  const attached = new Set<string>()
  /** The starts still waiting for catch-up, the person's and the agent's: a later Stop, end or purge must win before that
   *  answer arrives. `done` once it is answered, for the agent's commands that joined it. */
  const pendingStarts = new Map<string, { done: Promise<void> }>()
  /** The pane moves still queued, by the agent each goes to (an agent takes one pane), with whether its person's last
   *  choice since was Start, and whether the agent's own stop already keeps off what it brings (`stopByAgent`). The move
   *  brings the previous agent's hold, which is older than that Start: lifted once the move is done (`move`). The agent's
   *  own start is asked again until then (`turnOn`). */
  const moving = new Map<string, { started: boolean; stopped: boolean }>()
  /** The agents whose own stop came after their last start, the person's or their own: a start of theirs it overtook is
   *  answered so. Read only then, and taken back at the next start, the person's Stop or the agent's purge. */
  const stoppedByAgent = new Set<string>()
  /**
   * The failure the agent's own stop turned off, when it is one the agent cannot fix: its next command answers it and
   * starts nothing, so an image that does not build is built at most once per its person's Start or Retry (decision 10).
   * Kept in memory until its person's Start, or its purge; a Retry needs a browser shown, and the agent's next stop of
   * one decides again.
   */
  const stoppedFailures = new Map<string, BrowserState>()
  /** Whether the state file lists the agent; null when the file cannot be read. */
  const listed = (agentId: string): boolean | null => {
    try { return Object.hasOwn(state.read().browsers, agentId) } catch { return null }
  }
  /** Whether the state file holds the agent at all: its entry, its Browser on, or its flag taken in; null when the file
   *  cannot be read. */
  const holds = (agentId: string): boolean | null => {
    try {
      const saved = state.read()
      return Object.hasOwn(saved.browsers, agentId) || saved.on?.[agentId] === true || saved.adopted?.[agentId] === true
    } catch { return null }
  }
  /** The agent a request names, as a log line says it: only one live here, never an id a client made up. */
  const loggedId = (agentId: string): string => (live.has(agentId) ? ` ${agentId}` : '')
  /**
   * Turn the agent's Browser on or off in the state file, for its person or its own command: whether that changed it.
   * The person's Stop holds it off until their Start, so their agent's commands never start what they stopped (#5080,
   * decision 8): the agent's own start is `held` then, and writes nothing. The agent's own stop holds nothing, and one of
   * a browser that is off writes nothing: a state file wakes this service, and Podman, at every start of the core
   * (`forget`). Throws when the file cannot be read or written, with nothing changed.
   */
  const setOn = (agentId: string, on: boolean, by: 'person' | 'agent'): 'changed' | 'same' | 'held' => {
    if (by === 'agent') {
      if (on && isHeld(agentId)) return 'held'
      // Read as the update reads it: a file that cannot be read is named to the agent, whose stop it did not keep.
      if (!on && state.read().on?.[agentId] !== true) return 'same'
    }
    let changed = false
    state.update(s => {
      changed = (s.on?.[agentId] === true) !== on
      if (on) {
        s.on = { ...s.on, [agentId]: true }
        delete s.held?.[agentId]
      } else {
        delete s.on?.[agentId]
        if (by === 'person') s.held = { ...s.held, [agentId]: true }
      }
      // The person's choice, or the agent's, is newer than a legacy row that catch-up may not have delivered yet.
      s.adopted = { ...s.adopted, [agentId]: true }
    })
    // Only the person's Start is newer than the hold a queued move brings: the agent's own start never runs during the
    // move, and its own stop holds nothing.
    const queued = by === 'person' ? moving.get(agentId) : undefined
    if (queued) queued.started = on
    return changed ? 'changed' : 'same'
  }
  /** The flag the core kept on the agent's row until 2026-11-15, taken in once for each agent: its person's Start, or an
   *  older Desktop's create. A person's Stop after it is never undone by the row, which keeps the flag as it was.
   *  Delete on or after 2026-12-18, with the row's field (lib/registry.ts `browser`). */
  const adopt = (session: Pick<RegisteredSession, 'agentId' | 'browser'>): void => {
    if (session.browser !== true) return
    try {
      state.update(s => {
        if (s.adopted?.[session.agentId]) return
        s.adopted = { ...s.adopted, [session.agentId]: true }
        s.on = { ...s.on, [session.agentId]: true }
      })
    } catch (error) {
      // The next time it runs, it is taken in then.
      log(`agent browser ${session.agentId}: its Browser flag was not taken in · ${errorKind(error)}`)
    }
  }
  /** Its browser, started: once each time it runs here, and not for a guest's (the machine's Podman, memory and network
   *  are its owner's). [byPerson]: by its person's Start, which alone builds again an image whose build failed. */
  const startFor = (session: RegisteredSession, byPerson = false): void => {
    if (session.guest || attached.has(session.agentId) || !isOn(session.agentId)) return
    begin()
    attached.add(session.agentId)
    // Once per agent: its settings are in the state file from its first start on.
    if (listed(session.agentId) === false) count('agent_browser_enabled')
    void browsers.start(session.agentId, { byPerson })
  }

  /**
   * [to] took the pane [from] ended in (decision 19). A move that fails is said once, by its name only: the state file
   * could not be read or written, and both agents are as they were. [to]'s browser starts once it runs, if [from]'s
   * was on: at once when it already does.
   */
  const move = async (from: string, to: string, legacyOn?: boolean): Promise<boolean> => {
    const queued = { started: false, stopped: false }
    moving.set(to, queued)
    // A stopped agent whose browser has an entry may still carry the flag from before on its saved row, never taken in
    // since it did not run under this build: taken in first, so its Browser being on goes with the pane. Delete on or
    // after 2026-12-18, with `adopt`.
    let moved: boolean
    try {
      moved = await browsers.move(from, to, async () => {
        // The lookup belongs inside both queues: a second pane move must not pass this one while it waits.
        const saved = state.read()
        if (!Object.hasOwn(saved.browsers, from) || saved.adopted?.[from] === true) return
        let row: Pick<RegisteredSession, 'agentId' | 'browser'> | undefined
        if (legacyOn === undefined) {
          const rows = await everyAgent().catch(() => null)
          // A person's choice or purge while the read waited is newer than the legacy flag.
          const current = state.read()
          if (!Object.hasOwn(current.browsers, from) || current.adopted?.[from] === true || current.deleting.includes(from)) return
          row = rows?.find(session => session.agentId === from)
          if (!row) throw new PodmanError('migration_unavailable', 'the core did not answer the legacy Browser flag')
        } else row = { agentId: from, browser: legacyOn ? true as const : undefined }
        adopt(row)
      })
    } catch (error) {
      log(`agent browser ${to}: browser_move_failed (${error instanceof PodmanError ? error.state : 'state_unwritable'})`)
      return false
    } finally {
      moving.delete(to)
    }
    // [to]'s person pressed Start while the move waited: the hold it brought from [from] is older, and their Start lifts
    // it, as it would have after the move.
    if (moved && queued.started) {
      try {
        state.update(s => { delete s.held?.[to] })
      } catch (error) {
        log(`agent browser ${to}: the hold that moved with its browser was not lifted · ${errorKind(error)}`)
      }
    }
    const session = live.get(to)
    if (moved && session) startFor(session)
    return moved
  }

  /** What happens to agents, as every service that follows them hears it. */
  const heard = (event: AgentLife): void => {
    if (event.kind === 'running') {
      const prior = live.get(event.session.agentId)
      if (prior && event.session.frameEpoch && prior.frameEpoch !== event.session.frameEpoch) {
        live.delete(event.session.agentId)
        if (attached.has(event.session.agentId)) void browsers.refresh(event.session.agentId)
      }
      live.set(event.session.agentId, event.session)
      const shown = browsers.state(event.session.agentId)
      core.agents.publishFrame?.(event.session, browserPart(event.session.agentId, shown))
      adopt(event.session)
      startFor(event.session)
    } else if (event.kind === 'ended') {
      pendingStarts.delete(event.agentId)
      live.delete(event.agentId)
      // Its own end takes back what waits for it; its profile stays, so the login survives a resume.
      notices.ended(event.agentId)
      if (attached.delete(event.agentId) || browsers.state(event.agentId)) void browsers.stop(event.agentId)
    } else if (event.kind === 'purged') {
      pendingStarts.delete(event.agentId)
      stoppedByAgent.delete(event.agentId)
      stoppedFailures.delete(event.agentId)
      live.delete(event.agentId)
      notices.ended(event.agentId)
      // One started and not yet in the file is deleted too, and so is one a file that cannot be read may hold: its delete
      // says why it could not be done.
      if (attached.delete(event.agentId) || listed(event.agentId) !== false || browsers.pending(event.agentId)) void browsers.delete(event.agentId)
      else forget(event.agentId)
    } else if (event.kind === 'taken') {
      // The agent that ended is typed nothing more, and keeps no browser. A guest's agent gets nothing of the owner's,
      // and one whose Browser is on keeps its own. A move never begins Podman's watch: with no state file there is no
      // entry, and it ends at one read.
      notices.ended(event.from)
      pendingStarts.delete(event.from)
      attached.delete(event.from)
      if (!event.guest && !isOn(event.to)) void move(event.from, event.to)
    }
  }
  const unlegacy = options.legacyMoves?.((from, session, on) => {
    notices.ended(from)
    pendingStarts.delete(from)
    attached.delete(from)
    if (session.guest || isOn(session.agentId)) return Promise.resolve(false)
    return move(from, session.agentId, on)
  })
  /** A purged agent with no entry may still have been turned on, held, or taken in: nothing of it stays. The file is
   *  written only when it holds something of it: a purge of an agent that never had a Browser makes no state file, which
   *  would start this service's process at every start of the core (core/agentBrowserLink.ts `wakeAgentBrowser`). */
  const forget = (agentId: string): void => {
    try {
      const saved = state.read()
      if (!saved.on?.[agentId] && !saved.held?.[agentId] && !saved.adopted?.[agentId]) return
      state.update(s => {
        delete s.on?.[agentId]
        delete s.held?.[agentId]
        delete s.adopted?.[agentId]
      })
    } catch { /* unreadable or unwritable: what is left names an agent that never runs again, and starts nothing */ }
  }

  let begun = false
  let stopped = false
  let events: { close(): void; wake(): void } | null = null
  /** The first use: one event stream for this daemon's exits, and the clean-up after whatever happened while it was down. */
  const begin = () => {
    if (begun) return
    begun = true
    sweepTmp()
    // Once looked for: a stream started before Podman's path is known fails and waits its backoff.
    void podman.path().catch(() => null).then(() => {
      if (stopped) return
      events = watchEvents(podman, daemonId, { exited: agentId => browsers.exited(agentId), reconnected: () => void browsers.reconcile(), log })
    })
    void (async () => {
      // A readable agent list omits corrupt archives: only a recorded purge authorizes deleting a profile.
      await browsers.resume()
      // A browser left running for an agent that is not here, or not on: its agent ended while this service could not
      // hear it (its process and the core both restarted). Only once what it follows is caught up.
      if (await followed()) await browsers.stopAllBut(agentId => attached.has(agentId) || (live.has(agentId) && isOn(agentId)))
    })()
  }
  if (existsSync(statePath)) begin()
  // What happens to agents: told at once every live agent, then each change (in its own process, once it connects).
  const unfollow = core.agents.follow?.(heard, { frames: true })

  ports.agentBrowser = {
    // A viewer's stream (agentBrowser/streams.ts). Who may open one is the core's word, with whether it is a window here.
    stream(connId, type, payload, asker) {
      // An open without who asked is no open: never a browser on a guess.
      if (type === 'agent_browser_open' && asker) streams.open(connId, payload, { allowed: mayOpenBrowser(asker), local: asker.local })
      else if (type === 'agent_browser_ack') streams.ack(connId, payload)
      else if (type === 'agent_browser_close') streams.close(connId, payload)
      else return false
      return true
    },
    // Taken, as the stream's own process: one that ended meanwhile hears its close come back.
    streamInput: (streamId, bytes) => { streams.input(streamId, bytes); return true },
    streamClosed: connId => streams.closeConnection(connId),
    streamRoute: (streamId, route) => (route ? streams.route(streamId, route) : streams.routeLost(streamId)),
    streamTransportError: () => streams.transportError(),
    streamRefused: streamId => streams.refused(streamId),
    stop() {
      stopped = true
      pendingStarts.clear()
      unfollow?.()
      unlegacy?.()
      events?.close()
      notices.close()
      toolServers.endAll()
      // Each viewer's exec ends with the service, and its panel is told: switched off in the core's process, nothing
      // else would end them.
      streams.closeAll()
    },
  }

  const idOf = (payload: Reply) => (typeof payload.agentId === 'string' ? payload.agentId : '')

  /**
   * A request for one agent's browser from its own person: the agent's id, or why not. `anyAgent`: an agent of this
   * machine, live or stopped, whether or not its browser is on, as the settings are; else only a browser it has.
   */
  const ownBrowser = (handler: (agentId: string, payload: Reply, asker: Asker) => Reply | Promise<Reply>, anyAgent = false) => async (payload: Reply, asker: Asker): Promise<Reply> => {
    if (!mayOpenBrowser(asker)) return { error: 'NOT_OWNER' }
    begin()
    const agentId = idOf(payload)
    if (!agentId) return { error: 'NO_BROWSER' }
    if (!browsers.state(agentId)) {
      if (!anyAgent) return { error: 'NO_BROWSER' }
      const here = await isHere(agentId)
      if (here === null) return UNANSWERED
      if (!here) return { error: 'NO_BROWSER' }
    }
    try { return await handler(agentId, payload, asker) } catch (error) { return named(error) }
  }
  /** Whether the core has the agent, live or stopped; an unavailable answer stays unknown. */
  const isHere = async (agentId: string): Promise<boolean | null> => {
    if (options.hasAgent) return options.hasAgent(agentId).catch(() => null)
    const every = await everyAgent().catch(() => null)
    return every?.some(session => session.agentId === agentId) ?? null
  }

  /** The agent of the pane a command runs in, and whether it is a guest's; null for a pane with no parents to hold it to. */
  const paneAgent = async (payload: Reply) => {
    const pane = typeof payload.pane === 'string' ? payload.pane : ''
    const ancestors = Array.isArray(payload.ancestors) ? payload.ancestors.filter((pid): pid is number => typeof pid === 'number') : null
    if (!pane || !ancestors || !core.agents.ofPane) return null
    return core.agents.ofPane(pane, ancestors).catch(() => null)
  }

  /** Retry, and the person's Start of a failed browser: it starts again from the agent's queue. */
  const retry = (agentId: string, asker: Asker): Reply => {
    // These come from setup alone, and their Retry runs the install again: its password dialog shows on this
    // computer, so, as Install, only this computer may ask (spec § Setup).
    if (!asker.local && SETUP_INSTALL_FAILURES.has(browsers.state(agentId)?.error ?? '')) return LOCAL_ONLY
    void browsers.retry(agentId)
    return { ok: true }
  }

  /** What the agent's start that left its browser off is told: its person's Stop holds it, or its own stop came since
   *  (decision 15); else, asked again, it is answered. */
  const leftOff = (agentId: string): Reply => (isHeld(agentId) ? HELD : stoppedByAgent.has(agentId) ? STOPPED_BY_AGENT : UNANSWERED)

  /**
   * The person's Start, or the agent's own by a command (#5080): turned on here, where whose Browser is on is kept, and
   * started once its agent runs: at once for one that does. Only a live agent that is not a guest's: the machine's
   * Podman, memory and network are its owner's. The agent's is `HELD` while its person's Stop holds it.
   */
  const turnOn = async (agentId: string, by: 'person' | 'agent'): Promise<Reply> => {
    stoppedByAgent.delete(agentId)
    // Not caught up with the core (it has not answered since this process connected) is not knowing whether the agent
    // runs: never read as an agent that does not.
    let answered!: () => void
    const intent = { done: new Promise<void>((resolve) => { answered = resolve }) }
    pendingStarts.set(agentId, intent)
    try {
      const caughtUp = await followed()
      // Superseded by a later request or an end: this start has no effect, even if catch-up failed. The agent is told
      // whether a stop came meanwhile; if none did, asked again, it starts.
      if (pendingStarts.get(agentId) !== intent) return by === 'person' ? { ok: true } : leftOff(agentId)
      if (!caughtUp) return UNANSWERED
      const session = live.get(agentId)
      if (!session) return { error: 'NOT_RUNNING' }
      if (session.guest) return { error: 'NOT_ALLOWED' }
      // A pane move to the agent still queued brings the hold of the browser it moves, which the agent's start must not
      // pass: asked again once it is done, it reads it. Not waited for: the move waits on the previous agent's queue, an
      // image build in it included, and a command answers at once.
      if (by === 'agent' && moving.has(agentId)) return UNANSWERED
      let changed: 'changed' | 'same' | 'held'
      try { changed = setOn(agentId, true, by) } catch (error) { return named(error) }
      if (changed === 'held') return HELD
      if (changed === 'changed') count(by === 'person' ? 'agent_browser_started' : 'agent_browser_agent_started')
      log(`agent browser ${agentId}: start by ${by}`)
      startFor(session, by === 'person')
      return { ok: true }
    } finally {
      if (pendingStarts.get(agentId) === intent) pendingStarts.delete(agentId)
      // A command that joined it reads what it did: started, or left off.
      answered()
    }
  }

  /** The person's Start: a failed browser is tried again, as Retry does. */
  const startByPerson = async (agentId: string, asker: Asker): Promise<Reply> => {
    if (!mayOpenBrowser(asker)) return { error: 'NOT_OWNER' }
    stoppedByAgent.delete(agentId)
    stoppedFailures.delete(agentId)
    const shown = browsers.state(agentId)
    if (shown) return shown.state === 'failed' ? retry(agentId, asker) : { ok: true }
    return turnOn(agentId, 'person')
  }

  /**
   * What the agent's command answers once its browser's start is on its way (#5080): what Podman's measure found, and
   * with Podman ready the browser limit, which names the fix in this one call, waited for [measureWaitMs] at most
   * (`MEASURE_WAIT_MS`). Never the machine's start, the image or the container, which take minutes: the browser shows
   * what it does then, and the next command reads it. A start that left the browser off was stopped, or never went on
   * (`leftOff`).
   */
  const measuredAnswer = async (agentId: string, closed?: AbortSignal): Promise<Reply> => {
    if (!(await settlesWithin(browsers.measured(agentId), measureWaitMs, closed))) return CHECKING_PODMAN
    if (!attached.has(agentId)) return leftOff(agentId)
    return notReady(browsers.state(agentId))
  }

  /**
   * A command of the agent's on its browser that is off starts it, unless its person's Stop holds it or its own stop
   * turned off a failure it cannot fix (`stoppedFailures`, answered as it was), and answers what Podman's measure found.
   * A start already on its way, the person's or another command's, is joined and never superseded, so the person's Start
   * is not lost to their agent's command: once it is past catch-up, this command waits for its measure too.
   */
  const startByAgent = async (agentId: string, closed?: AbortSignal): Promise<Reply> => {
    const joined = pendingStarts.get(agentId)
    if (joined) await joined.done
    const failure = stoppedFailures.get(agentId)
    const started: Reply = joined ? { ok: true } : isHeld(agentId) ? HELD : failure ? notReady(failure) : await turnOn(agentId, 'agent')
    return said(agentId, started.ok === true ? await measuredAnswer(agentId, closed) : started)
  }

  /**
   * The answer to the agent's start, said as its person's refusals are (#5080): a hold as `held`, any other refusal by
   * its code. What Podman's measure found is no refusal: the browser shows it. Kinds and the agent's own id only.
   */
  const said = (agentId: string, answer: Reply): Reply => {
    if (answer.error === HELD.error) log(`agent browser ${agentId}: held`)
    else if (answer.error !== 'NOT_READY') log(`agent browser ${agentId}: start refused ${String(answer.error)}`)
    return answer
  }

  /**
   * The agent's command on a failure it can fix from its reply (#5080, decision 10): the browser starts again with Podman
   * measured anew, and the command answers what that found. Never setup's Retry (`browsers.retry`), which installs Podman
   * or makes a machine: that is the person's Install. A start already queued is joined, so commands at once try it once.
   */
  const retryByAgent = async (agentId: string, failure: string, closed?: AbortSignal): Promise<Reply> => {
    if (!browsers.pending(agentId)) {
      log(`agent browser ${agentId}: retry by agent (${failure})`)
      void browsers.start(agentId, { fresh: true })
    }
    return said(agentId, await measuredAnswer(agentId, closed))
  }

  /**
   * The agent's own `harness browser stop`: off as its person's Stop turns it off, but it holds nothing and no stop line
   * is typed, since the agent asked (#5080, decision 8). Its other commands running or waiting are answered that it
   * stopped it. The browser stops even when the state file does not take it: the agent is told, and its next run starts
   * it again.
   */
  const stopByAgent = (agentId: string): Reply => {
    const superseded = pendingStarts.delete(agentId)
    const shown = browsers.state(agentId)
    // A failure the agent cannot fix stays its next command's answer: started again by a loop of stops and commands, an
    // image that does not build was built at each one (review, #5080). Any other browser it stops leaves none.
    if (shown?.state === 'failed' && !AGENT_FIXABLE.has(shown.error!)) stoppedFailures.set(agentId, shown)
    else if (shown) stoppedFailures.delete(agentId)
    // Stopped when it runs, readies or has failed, or when a pane move queued to it would turn it on (its first stop
    // keeps that off), never for a removal already queued: a loop of stops queued one each, without bound, behind a move
    // too (review, #5080).
    const queuedMove = moving.get(agentId)
    const running = attached.delete(agentId) || shown !== undefined || queuedMove?.stopped === false
    if (queuedMove) queuedMove.stopped = true
    // A stop that changes nothing is not said: such a loop would fill the log.
    if (superseded || running || isOn(agentId)) log(`agent browser ${agentId}: stop by agent`)
    stoppedByAgent.add(agentId)
    toolServers.end(agentId, 'STOPPED_BY_AGENT')
    notices.stoppedByAgent(agentId)
    if (running) void browsers.stop(agentId)
    let changed: 'changed' | 'same' | 'held'
    try { changed = setOn(agentId, false, 'agent') } catch (error) { return named(error) }
    if (changed === 'changed') count('agent_browser_agent_stopped')
    return { ok: true }
  }

  return {
    agent_browser_available: async () => {
      begin()
      try {
        const answer = await podman.available()
        // Any asker reads it: the state, and whether setup makes Harness's own machine, as before #5080. Why Podman needs
        // setup, and its machine, are the person's frame's and their agent's (plan Task 9).
        return { state: answer.state, ...(answer.state === 'needs_setup' && answer.ownMachine ? { ownMachine: true } : {}) }
      } catch (error) {
        // Installed and not answering: the form goes on, and the browser's panel names it.
        if (error instanceof PodmanError) return { state: error.state }
        throw error
      }
    },
    agent_browser_setup: (_payload, asker) => {
      if (!asker.local) return LOCAL_ONLY
      begin()
      void browsers.setUp()
      return { ok: true }
    },
    // The relay of an agent launched with the browser's MCP argument asks this for every call, and runs the code it
    // started with until its agent restarts. Delete on or after 2026-12-18: 30 days after the CLI release that took the
    // argument away (assumed by 2026-11-18; whoever releases later moves the date).
    agent_browser_state: async (payload, asker) => {
      if (!asker.local) return LOCAL_ONLY
      begin()
      const pane = typeof payload.pane === 'string' ? payload.pane : ''
      const agentId = pane && core.agents.ofPane ? (await core.agents.ofPane(pane).catch(() => null))?.agentId : undefined
      const shown = agentId ? browsers.state(agentId) : undefined
      if (!agentId || !shown) return { error: 'NO_BROWSER' }
      // The connection, when Harness runs its own machine: the relay's exec must reach the machine the browser is on.
      const connection = podman.connection()
      try {
        return { agentId, state: shown.state, ...(shown.error ? { error: shown.error } : {}), podman: (await podman.path()) ?? '', ...(connection ? { connection } : {}), human: humanMode(browsers.settings(agentId)) }
      } catch (error) {
        return named(error)
      }
    },
    agent_browser_retry: ownBrowser((agentId, _payload, asker) => retry(agentId, asker)),
    // Each refusal by its code: a person's Start that showed nothing left no line to say whether it reached the daemon
    // (#5080).
    agent_browser_start: async (payload, asker) => {
      const agentId = idOf(payload)
      const answer = await startByPerson(agentId, asker)
      if (typeof answer.error === 'string') log(`agent browser${loggedId(agentId)}: start refused ${answer.error}`)
      return answer
    },
    // The volume and the settings stay: the login is there at the next Start.
    agent_browser_stop: (payload, asker) => {
      if (!mayOpenBrowser(asker)) return { error: 'NOT_OWNER' }
      const agentId = idOf(payload)
      log(`agent browser${loggedId(agentId)}: stop by person`)
      pendingStarts.delete(agentId)
      stoppedByAgent.delete(agentId)
      // Every command running or waiting is answered the stop line: the agent has read it, and is typed nothing.
      if (attached.has(agentId)) notices.stopped(agentId, toolServers.end(agentId, 'STOPPED') > 0)
      // Off and held even when it was never on: a Stop of a browser that is off, or of an agent gone since, is done
      // already. Held only for an agent that runs here or that the state file already holds (spec § Data: the map is
      // bounded by this computer's agents), decided without the core: a Stop that waited for its answer held nothing when
      // none came, and a Start sent meanwhile was overtaken (review, #5080). Of an id the file does not hold, nothing is
      // written. A Stop the file does not take, or cannot be read for, still stops the browser, and is said here: one
      // not taken starts again at its agent's next run.
      let changed = false
      if (live.has(agentId) || holds(agentId) !== false) {
        try { changed = setOn(agentId, false, 'person') === 'changed' } catch (error) {
          log(`agent browser${loggedId(agentId)}: its Stop was not kept · ${errorKind(error)}`)
        }
      }
      if (attached.delete(agentId) || browsers.state(agentId) || browsers.pending(agentId)) void browsers.stop(agentId)
      if (changed) count('agent_browser_stopped')
      return { ok: true }
    },
    // One of the agent's commands, on its own browser and nothing else's: the agent is its pane's, never an id the payload
    // names. On a browser that is off it starts it, on a failure the agent can fix it tries again, and while the browser
    // readies it says what it is, at once (#5080).
    agent_browser_run: async (payload, asker, closed) => {
      if (!asker.local) return LOCAL_ONLY
      sweepTmp()
      const agent = await paneAgent(payload)
      if (!agent) return { error: 'NO_AGENT' }
      // The machine's Podman, memory and network are its owner's.
      if (agent.guest) return { error: 'NOT_ALLOWED' }
      const command = typeof payload.command === 'string' ? payload.command : ''
      const args = payload.args
      // `stop` is the one command that is no tool.
      if ((command !== 'stop' && !tools.has(`browser_${command}`)) || typeof args !== 'object' || args === null || Array.isArray(args)) return INVALID_REQUEST
      const { agentId } = agent
      if (command === 'stop') return stopByAgent(agentId)
      const shown = browsers.state(agentId)
      // Off, or turned on with its start still queued.
      if (!shown) return attached.has(agentId) ? notReady(undefined) : startByAgent(agentId, closed)
      // A failed browser has its failure's name.
      if (shown.state === 'failed' && AGENT_FIXABLE.has(shown.error!)) return retryByAgent(agentId, shown.error!, closed)
      if (shown.state !== 'ready') return notReady(shown)
      const result = await toolServers.call(agentId, `browser_${command}`, args as Reply, humanMode(browsers.settings(agentId)), closed)
      const answer = 'reply' in result ? commandReply(result.reply) : result.error === 'ENDED' ? notReady(browsers.state(agentId)) : { error: result.error }
      const done = answer.ok === true && answer.failed !== true
      count(done ? 'agent_browser_command_ok' : 'agent_browser_command_failed')
      // Its name and outcome only: its arguments and the page's words are the person's.
      log(`agent browser ${agentId}: ${command} ${done ? 'ok' : answer.ok ? 'failed' : codeOrLength(answer.error).toLowerCase()}`)
      return answer
    },
    // The panel's size, on Chrome's window: not stored, as Chrome keeps the window's last size in its profile.
    agent_browser_window: async (payload, asker) => {
      if (!mayOpenBrowser(asker)) return { error: 'NOT_OWNER' }
      const agentId = idOf(payload)
      const shown = browsers.state(agentId)
      if (!shown) return { error: 'NO_BROWSER' }
      if (shown.state !== 'ready') return { error: 'NOT_READY' }
      const size = clampWindow(payload.width, payload.height, browsers.settings(agentId).screen)
      if (!size) return INVALID_REQUEST
      const set = await toolServers.window(agentId, size.width, size.height)
      // The panel keeps scaling the whole screen, and asks again a few times, then at its next resize.
      if ('error' in set) log(`agent browser ${agentId}: window_failed`)
      return set
    },
    agent_browser_settings: ownBrowser(agentId => publicSettings(browsers.settings(agentId)), true),
    agent_browser_settings_save: ownBrowser(async (agentId, payload) => {
      const before = browsers.settings(agentId)
      const next = parseSettings(payload.settings, before)
      await browsers.saveSettings(agentId, next)
      // The frame carries the screen, and a browser in setup restarts on no save: its state does not change, so the
      // screen goes out here. The core skips a part that did not change.
      const session = live.get(agentId)
      if (session) core.agents.publishFrame?.(session, browserPart(agentId, browsers.state(agentId)))
      if (next.proxy && JSON.stringify(next.proxy) !== JSON.stringify(before.proxy)) count('agent_browser_proxy_set')
      else if (!next.proxy && before.proxy) count('agent_browser_proxy_removed')
      return publicSettings(browsers.settings(agentId))
    }, true),
    // A proxy sent without its password is tested with the stored one only when it is the stored proxy, as a save keeps it.
    agent_browser_proxy_test: ownBrowser(async (agentId, payload) => {
      const current = browsers.settings(agentId)
      const proxy = parseSettings({ ...current, proxy: payload.proxy }, current).proxy
      if (!proxy) return { error: 'INVALID_SETTINGS', detail: 'invalid browser setting: proxy' }
      const answer = await testProxy(proxy, options.lookup)
      count(answer.ok ? 'agent_browser_proxy_test_ok' : 'agent_browser_proxy_test_failed')
      return answer
    }, true),
  }
}
