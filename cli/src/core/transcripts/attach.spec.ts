import { liveFor } from '../../engines/live.js'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { RegisteredSession, RegistryAuthority } from '../../lib/registry.js'
import type { TerminalBackend } from '../../lib/terminalBackend.js'
import { Watcher, type TailHold } from '../../watcher/watcher.js'
import { createIngest } from './ingest.js'
import { createCancel } from '../turns/cancel.js'
import type { StopOver } from '../../lib/sessionInput.js'
import { createAttach, type AttachDeps } from './attach.js'
import { loadEngine } from '../../engines/inProcess.js'
import { createSessionNormalizers } from './normalizers.js'
import { STREAM_VERSION } from '../../engines/worker/otherStreamProtocol.js'
import { createOtherStreams } from '../engines/otherStreams.js'
import { inProcessOtherStreams } from '../../testing/otherStreamsInProcess.js'
import { createRelaunchMarks, type RelaunchMark } from './relaunch.js'
import type { PreparedLive } from '../engines/liveSessions.js'
import type { LiveFrame } from '../../engines/worker/liveProtocol.js'
import { TranscriptDiscovery } from '../../engines/kit/transcriptDiscovery.js'
import { createBinding, type BindDeps } from '../agents/bind.js'
import { createDiscoveryHandlers, type DiscoveryDeps } from '../agents/discovery.js'
import type { DiscoveredTerminalAgent } from '../../lib/terminalAgentDiscovery.js'
import { findLiveSession } from '../../lib/sessionRepair.js'
import { transcriptRealpath } from '../../engines/kit/transcriptOpen.js'

/** A Stop that pressed its key and read nothing of the screen. */
const stopOver = async (_id: string, over?: (stop: StopOver) => Promise<void>): Promise<boolean> => { await over?.({ read: false }); return true }

vi.mock('../../lib/deletedSessions.js', () => ({ isRecentlyDeleted: () => false }))
// The repair's look for a process's conversation, which binding asks (agents/bind.ts).
/** Each real-path look of a transcript: one a case of a file named another way (#6088) makes fail. */
vi.mock('../../engines/kit/transcriptOpen.js', async (real) => {
  const actual = await real<typeof import('../../engines/kit/transcriptOpen.js')>()
  return { ...actual, transcriptRealpath: vi.fn(actual.transcriptRealpath) }
})
vi.mock('../../lib/sessionRepair.js', async (real) => ({ ...await real<object>(), findLiveSession: vi.fn(async () => null) }))

/**
 * The engines' own normalizers and readers are tested with each engine. Here each is a fake that
 * reads JSON lines: `{"events":[…]}` is what a line yields, `{"open":true}` / `{"close":true}` move
 * its turn. Transcript reading, folding and the attach tracker are the real ones.
 */
const fakes = vi.hoisted(() => {
  const made: Array<{ kind: string; args: unknown[]; instance: Record<string, any> }> = []
  const normalizer = (kind: string) => class {
    turnOpen = false
    turnRevision = 0
    thinkingPrefix = ''
    args: unknown[]
    constructor(...args: unknown[]) { this.args = args; made.push({ kind, args, instance: this as Record<string, any> }) }
    ingest(line: string) {
      this.turnRevision++
      const record = JSON.parse(line || '{}') as { events?: unknown[]; open?: boolean; close?: boolean }
      if (record.open) this.turnOpen = true
      if (record.close) this.turnOpen = false
      return record.events ?? []
    }
    closeTurn() { this.turnRevision++; this.turnOpen = false; return [] }
  }
  const reader = (kind: string) => class {
    turnOpen = false
    opts: Record<string, any>
    start = async () => { this.turnOpen = fakes.storeOpen.value }
    stop() {}
    closeTurn() { this.turnOpen = false }
    constructor(opts: Record<string, any>) { this.opts = opts; made.push({ kind, args: [opts], instance: this as Record<string, any> }) }
  }
  return { made, normalizer, reader, copilotOpen: { value: true }, storeOpen: { value: false } }
})
vi.mock('../../engines/codex/normalizer.js', async (real) => ({ ...await real<object>(), CodexNormalizer: fakes.normalizer('codex') }))
vi.mock('../../engines/cursor/normalizer.js', async (real) => ({ ...await real<object>(), CursorNormalizer: fakes.normalizer('cursor') }))
vi.mock('../../engines/muse/normalizer.js', async (real) => ({ ...await real<object>(), MuseNormalizer: fakes.normalizer('muse') }))
vi.mock('../../engines/amp/normalizer.js', async (real) => ({ ...await real<object>(), AmpNormalizer: fakes.normalizer('amp') }))
vi.mock('../../engines/grok/normalizer.js', async (real) => ({ ...await real<object>(), GrokNormalizer: fakes.normalizer('grok') }))
vi.mock('../../engines/agy/normalizer.js', async (real) => ({ ...await real<object>(), AgyNormalizer: fakes.normalizer('agy') }))
vi.mock('../../engines/pi/normalizer.js', async (real) => ({ ...await real<object>(), PiNormalizer: fakes.normalizer('pi') }))
vi.mock('../../engines/omp/normalizer.js', async (real) => ({ ...await real<object>(), OmpNormalizer: fakes.normalizer('omp') }))
vi.mock('../../engines/commandcode/normalizer.js', async (real) => ({ ...await real<object>(), CommandCodeNormalizer: fakes.normalizer('commandcode') }))
vi.mock('../../engines/copilot/normalizer.js', async (real) => ({
  ...await real<object>(),
  CopilotNormalizer: fakes.normalizer('copilot'),
  copilotHistoryTurnOpen: () => fakes.copilotOpen.value,
}))
vi.mock('../../engines/opencode/reader.js', async (real) => ({ ...await real<object>(), OpencodeReader: fakes.reader('opencode') }))
vi.mock('../../engines/kilo/reader.js', async (real) => ({ ...await real<object>(), KiloReader: fakes.reader('kilo') }))
vi.mock('../../engines/hermes/reader.js', async (real) => ({ ...await real<object>(), HermesReader: fakes.reader('hermes') }))
vi.mock('../../engines/devin/reader.js', async (real) => ({ ...await real<object>(), DevinReader: fakes.reader('devin') }))

const dirs: string[] = []
const bindings = new Map<string, RegisteredSession>()
const transcript = (lines: unknown[] = []): string => {
  const dir = mkdtempSync(join(tmpdir(), 'core-attach-'))
  dirs.push(dir)
  const file = join(dir, 'session.jsonl')
  writeFileSync(file, lines.map((line) => typeof line === 'string' ? line : JSON.stringify(line)).join('\n') + (lines.length ? '\n' : ''))
  return file
}
const session = (engine: string, transcriptPath?: string, over: Partial<RegisteredSession> = {}): RegisteredSession => {
  const value = { agentId: `${engine}-agent`, sessionId: `${engine}-s`, engine, transcriptPath, ...over } as RegisteredSession
  bindings.set(value.agentId, value)
  return value
}

// Each engine's code is loaded in this process before an attach folds; a test may say it could not be.
vi.mock('../../engines/inProcess.js', async (real) => {
  const actual = await real<typeof import('../../engines/inProcess.js')>()
  return { ...actual, loadEngine: vi.fn(actual.loadEngine) }
})

const IDLE_AGY = 'done\n\n  ? for shortcuts'
const started = (userMessage = 'go') => ({ type: 'turn_started' as const, payload: { userMessage } })
const CLAUDE_PROMPT = { type: 'user', message: { role: 'user', content: 'hello' }, uuid: 'u1' }

/** Their worker's streams, in this process: its tail is the spec's watcher, which a test reads and moves. */
const stops: Array<() => Promise<void>> = []
function streamsFor(deps: () => AttachDeps, emit: () => AttachDeps['emit']) {
  const listeners = new Map<string, (event: unknown) => void>()
  const others = inProcessOtherStreams({ bySession: (id) => [...bindings.values()].find((row) => row.sessionId === id),
    frame: (_session, frame) => { if (frame.events.length) emit()(_session.sessionId, frame.events) },
    watcher: {
      on: (name: string, listener: (event: unknown) => void) => { listeners.set(name, listener); return {} as never },
      addSession: (session, options) => deps().watcher.addSession(session as never, options),
      removeSession: (id) => deps().watcher.removeSession(id),
      pollSession: (id) => deps().watcher.pollSession(id),
    } })
  stops.push(others.stop)
  /** A line the session's engine wrote, as the worker's tail hands it over. */
  const line = (sessionId: string, engine: string, record: unknown) => listeners.get('line')?.({ sessionId, engine, text: JSON.stringify(record) })
  return { ...others, line }
}
afterEach(async () => { for (const stop of stops.splice(0)) await stop() })
/** A session's stream in the worker, with the fake normalizer or reader it made. */
const inWorker = (run: { others: ReturnType<typeof streamsFor> }, sessionId: string) =>
  run.others.worker.all().find((stream) => stream.session.sessionId === sessionId) as { normalizer: Record<string, any> | null; reader: Record<string, any> | null } | undefined

function setup(over: Partial<AttachDeps> = {}) {
  let deps!: AttachDeps
  const others = streamsFor(() => deps, () => deps.emit)
  const normalizers = createSessionNormalizers(over.others as never ?? others.streams, { open: () => false, closed: () => {}, forget: () => {} })
  const service = { needsTranscript: vi.fn(() => false), observeTranscript: vi.fn() }
  const profile = { ingest: vi.fn(), commit: vi.fn() }
  deps = {
    liveFor,
    announceSession: vi.fn(),
    others: others.streams,
    setInterpretationHold: (id, revision, reason, create) => {
      const row = bindings.get(id)
      if (!row || row.evidenceRevision !== revision || row.identityHold || (!row.interpretationHold && !(create && reason))) return false
      if (!row.interpretationHold) row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
      if (reason) row.interpretationHold = reason.slice(0, 1024)
      else delete row.interpretationHold
      return true
    },
    resolve: id => bindings.get(id),
    terminalGone: vi.fn(async () => false),
    normalizers,
    watcher: { addSession: vi.fn(async () => {}), removeSession: vi.fn(async () => {}), pollSession: vi.fn(async () => {}), hold: vi.fn(async () => null), tails: vi.fn(() => false) },
    cursorDiscovery: { add: vi.fn(async () => {}) },
    device: () => service,
    runtimeProfiles: {
      transcriptFields: vi.fn(() => []),
      beginHydrate: vi.fn(() => profile),
      hydrate: vi.fn(),
      hydrateEvidence: vi.fn(),
      ingest: vi.fn(() => false),
      ingestConfig: vi.fn(async () => false),
      ingestPane: vi.fn(() => false),
      capturePane: vi.fn(async (session, capture, lines, silent) => {
        const text = await capture(session.agentId, lines)
        if (text) await deps.runtimeProfiles.ingestPane(session, text, silent)
        return text
      }),
    } as AttachDeps['runtimeProfiles'],
    captureTerminal: vi.fn(async () => 'pane'),
    emit: vi.fn(),
    tokenUsage: { changed: vi.fn() }, questionWatcher: { linger: vi.fn() },
    terminalLabel: () => 'tmux:%0',
    storeOf: async (s) => ({ opencode: '/db/opencode.db', kilo: '/db/kilo.db', devin: '/db/devin.db', hermes: `/db/hermes-${s.agentId}.db` } as Record<string, string>)[s.engine] ?? null,
    concurrency: 2,
    ...over,
  }
  return { deps, normalizers, service, profile, others, attach: createAttach(deps) }
}

const made = (kind: string) => fakes.made.filter((entry) => entry.kind === kind).map((entry) => entry.instance)

function remoteSetup(open = false, over: Partial<AttachDeps> = {}) {
  const turn = { identity: 'worker:turn', turnOpen: open, continued: false }
  const handle = { engine: 'claude', turnOpen: open, snapshot: () => ({ ...turn }), closeTurn: vi.fn() }
  const candidate = { state: { handle }, page: { cursor: { offset: 20 }, lastStarted: open ? started() : null },
    records: 1, content: true } as unknown as PreparedLive
  const frames: LiveFrame[] = [
    { raw: 'metadata', profile: true, observe: false, events: [], replay: false, turn },
    { raw: 'record', profile: false, observe: true, events: [], replay: false, turn },
  ]
  const remote: NonNullable<AttachDeps['remoteLive']> = {
    handles: engine => engine === 'claude', current: vi.fn(() => true),
    prepare: vi.fn(async (_session, _options, observe, observePage) => { await observePage?.(frames); frames.forEach(observe); return candidate }),
    install: vi.fn(() => true), discard: vi.fn(), retry: vi.fn(),
  }
  const p = setup({ remoteLive: remote, liveFor: vi.fn(() => { throw new Error('isolated parser must stay in its worker') }), ...over })
  return { ...p, remote, candidate, handle }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.mocked(loadEngine).mockReset()
  vi.useRealTimers()
  fakes.made.length = 0
  fakes.copilotOpen.value = true
  bindings.clear()
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true })
})

it.each(['same', 'repaired'] as const)('composes discovery, retry and inline attachment after %s binding recovery', async outcome => {
  const run = setup({ settled: vi.fn() })
  const savedPath = transcript([{ events: [started('unconfirmed')], open: true }])
  const verifiedPath = outcome === 'same' ? savedPath : transcript([{ events: [started('verified')], open: true }, { close: true }])
  const runtime = { backend: 'tmux' as const, paneId: '%0' }
  const processIdentity = { pid: 42, startMarker: 'fixture', executable: 'codex' }
  const backend = { rootProcess: vi.fn(async () => processIdentity.pid) } as unknown as TerminalBackend
  const row = session('codex', savedPath, { active: false, registeredAt: 1, boundAt: 2, permissionMode: 'default',
    runtimes: [runtime], primaryRuntimeKey: 'tmux:%0', processIdentity })
  let previous: unknown
  if (outcome === 'repaired') {
    await run.attach.attachSession(row)
    previous = run.normalizers.liveParsers.get(row.sessionId)
    expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(true)
  }
  row.identityHold = 'header incomplete'
  let available = false
  const registry = {
    byAgent: (id: string) => bindings.get(id), byProcess: () => row, byRuntimeTerminal: () => undefined,
    updateRuntimes: vi.fn(), updateProcessIdentity: () => { row.active = true },
    setBypassPermission: vi.fn(), setLaunch: vi.fn(), terminalAvailable: () => true,
    revalidateBinding: vi.fn(async (_id: string, { current }: RegistryAuthority) => {
      expect(current?.()).toBe(true)
      if (!available) throw new Error('header incomplete')
      row.transcriptPath = verifiedPath; delete row.identityHold; return structuredClone(row)
    }),
    setIdentityHold: (_id: string, reason: string) => { row.identityHold = reason; return false },
    bySession: () => row,
  }
  const bind = createBinding({ registry, attachSession: run.attach.attachSession,
    announceSession: vi.fn(), stoppedAgents: { save: vi.fn() }, syncRecapPool: vi.fn(), followsLive: () => false,
  } as unknown as BindDeps)
  const discover = createDiscoveryHandlers({ registry, bindObservedAgent: bind.bindObservedAgent,
    attachSession: run.attach.attachSession, announceSession: vi.fn(), syncRecapPool: vi.fn(), attach: vi.fn(), taken: vi.fn(),
    terminals: { backendFor: vi.fn(() => backend) },
  } as unknown as DiscoveryDeps)
  const seen = { engine: 'codex', processIdentity, args: 'codex', runtimes: [runtime], primaryRuntimeKey: 'tmux:%0' } as DiscoveredTerminalAgent
  vi.clearAllMocks()
  await discover.onObserved(seen, row)
  expect(registry.revalidateBinding).toHaveBeenCalledOnce()
  expect(backend.rootProcess).not.toHaveBeenCalled()
  expect(run.deps.terminalGone).not.toHaveBeenCalled()
  expect(run.deps.runtimeProfiles.beginHydrate).not.toHaveBeenCalled()
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
  expect(row).toMatchObject({ active: true, identityHold: 'header incomplete', transcriptPath: savedPath })
  if (outcome === 'same') writeFileSync(savedPath, JSON.stringify({ events: [started('verified')], open: true }) + '\n' + JSON.stringify({ close: true }) + '\n')
  available = true
  await discover.onObserved(seen, row)
  await vi.waitFor(() => expect(run.deps.watcher.addSession).toHaveBeenCalledOnce())
  expect(row).not.toHaveProperty('identityHold')
  expect(run.normalizers.liveParsers.get(row.sessionId)).not.toBe(previous)
  expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
  expect(run.profile.commit).toHaveBeenCalledOnce()
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(run.deps.settled).toHaveBeenCalledWith(row.sessionId)
})

// A new agent's first turn reached no window when discovery's plain attach read it before the binding's own
// (#6073): folded as history, then the binding's attach found it replayed and told nothing.
describe('a conversation discovery binds itself', () => {
  const SID = 'claude-bound'
  const ANSWER = { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }, uuid: 'a1' }
  const runtime = { backend: 'tmux' as const, paneId: '%0' }
  const processIdentity = { pid: 42, startMarker: new Date(Date.now() - 5_000).toISOString(), executable: 'claude' }
  const seen = { engine: 'claude', cwd: '/work', processIdentity, args: 'claude', resumeSessionId: null, runtimes: [runtime],
    primaryRuntimeKey: 'tmux:%0' } as unknown as DiscoveredTerminalAgent
  const starting = (over: Partial<RegisteredSession>): Partial<RegisteredSession> => ({ registeredAt: Date.now() - 60_000,
    launch: { state: 'starting' }, active: true, cwd: '/work', runtimes: [runtime], primaryRuntimeKey: 'tmux:%0', processIdentity, ...over })
  type Attach = (row: RegisteredSession, reset?: boolean, cursor?: boolean, fromStart?: boolean) => Promise<boolean>

  /** Real discovery, binding and attach over one row, as the core composes them (core/main.ts). */
  function compose(row: RegisteredSession, attachSession: Attach, over: { stopped?: RegisteredSession;
    beforeBind?: (bind: ReturnType<typeof createBinding>) => void } = {}) {
    const store = (next: RegisteredSession) => { bindings.set(next.agentId, next); return next }
    const backend = {} as TerminalBackend
    const registry = {
      byAgent: (id: string) => bindings.get(id),
      byProcess: () => bindings.get(row.agentId),
      bySession: (id: string) => [...bindings.values()].find((entry) => entry.sessionId === id),
      has: (id: string) => [...bindings.values()].some((entry) => entry.sessionId === id),
      byRuntimeTerminal: () => undefined,
      confirmLaunch: vi.fn(async (id: string, input: { processIdentity: RegisteredSession['processIdentity'] }) => ({ state: 'confirmed',
        entry: structuredClone(store({ ...bindings.get(id)!, processIdentity: input.processIdentity, active: true, launch: { state: 'ready' } })) })),
      // A registration takes `launch` off the row (registry.ts `register`).
      register: vi.fn(async (input: { sessionId: string; transcriptPath?: string }) => {
        const { launch: _launch, ...was } = bindings.get(row.agentId)!
        const entry = store({ ...was, sessionId: input.sessionId, transcriptPath: input.transcriptPath ?? null, boundAt: Date.now() })
        return { entry: structuredClone(entry), isNew: true, evicted: null, rebound: null, orphaned: null }
      }),
      inheritName: vi.fn(), updateRuntimes: vi.fn(), updateProcessIdentity: vi.fn(), setBypassPermission: vi.fn(), setPermissionMode: vi.fn(),
      setCodexHome: vi.fn(), setHermesHome: vi.fn(), setActive: vi.fn(), setIdentityHold: vi.fn(), terminalAvailable: () => true,
    }
    const bind = createBinding({ registry, attachSession, announceSession: vi.fn(), syncRecapPool: vi.fn(), followsLive: () => false,
      stoppedAgents: { save: vi.fn(), get: () => over.stopped ?? null, finishResume: vi.fn() }, clients: { send: vi.fn() },
    } as unknown as BindDeps)
    const discover = createDiscoveryHandlers({ registry, attachSession, announceSession: vi.fn(), syncRecapPool: vi.fn(), attach: vi.fn(),
      taken: vi.fn(), terminals: { backendFor: () => backend },
      bindObservedAgent: (observed: DiscoveredTerminalAgent) => { over.beforeBind?.(bind); return bind.bindObservedAgent(observed) },
    } as unknown as DiscoveryDeps)
    return { discover, store }
  }

  it('is attached once, by its binding, which tells a first turn already on disk live', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const transcriptPath = transcript([CLAUDE_PROMPT, ANSWER])
    vi.mocked(findLiveSession).mockResolvedValueOnce({ sessionId: SID, transcriptPath })
    // As on the busy computer: the plain attach is in the terminal probe until the binding's own attach has been asked.
    let asked!: (flagged: { done: Promise<boolean> }) => void
    const flaggedAsked = new Promise<{ done: Promise<boolean> }>((resolve) => { asked = resolve })
    const run = setup({ settled: vi.fn(), terminalGone: vi.fn(async () => { await flaggedAsked; return false }) })
    const spy = vi.fn<Attach>((row, reset, cursor, fromStart) => {
      const done = run.attach.attachSession(row, reset, cursor, fromStart)
      if (fromStart === true) asked({ done })
      return done
    })
    const row = session('claude', undefined, starting({ sessionId: '', boundAt: null }))
    const { discover } = compose(row, spy)
    await discover.onObserved(seen, row)
    await (await flaggedAsked).done
    expect.soft(run.deps.emit).toHaveBeenCalledExactlyOnceWith(SID, expect.arrayContaining([expect.objectContaining({ type: 'turn_started' }),
      expect.objectContaining({ type: 'turn_ended' })]), { over: true })
    expect.soft(run.deps.settled).not.toHaveBeenCalled()
    expect.soft(spy.mock.calls).toEqual([[expect.objectContaining({ sessionId: SID }), true, false, true]])
  })

  it.each(['with no hook', 'with its SessionStart landing while discovery looks'] as const)(
    'a resumed conversation stays history %s: read once, told never', async (hook) => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      // The resume marked its conversation before its engine started (lib/resumeAgentService.ts): what is there is history.
      const marks = createRelaunchMarks(), transcriptPath = transcript([CLAUDE_PROMPT, ANSWER])
      marks.note(SID, statSync(transcriptPath).size, true)
      const run = setup({ settled: vi.fn(), relaunchMarks: marks })
      const spy = vi.fn<Attach>((row, reset, cursor, fromStart) => run.attach.attachSession(row, reset, cursor, fromStart))
      const row = session('claude', transcriptPath, starting({ sessionId: SID, boundAt: null, resumeOnly: true }))
      let followed: Promise<void> | undefined
      const { discover, store } = compose(row, spy, { stopped: { sessionId: SID } as RegisteredSession,
        // What the hook server does with the resume's SessionStart (hookServer.ts → bind.ts `handleRegistered`).
        beforeBind: hook === 'with no hook' ? undefined : (bind) => {
          const stored = store({ ...bindings.get(row.agentId)!, boundAt: Date.now(), launch: { state: 'ready' } })
          followed = bind.handleRegistered(structuredClone(stored), { isNew: false, evicted: null, rebound: null, hookEvent: 'SessionStart' })
        } })
      await discover.onObserved(seen, row)
      await followed
      await Promise.all(spy.mock.results.map((result) => result.value))
      expect.soft(run.deps.emit).not.toHaveBeenCalled()
      expect.soft(run.deps.settled).toHaveBeenCalledExactlyOnceWith(SID)
      expect.soft(spy.mock.calls).toEqual(hook === 'with no hook' ? [[expect.objectContaining({ sessionId: SID })]]
        : [[expect.objectContaining({ sessionId: SID }), true, false, false]])
    })
})

it('keeps an already held binding without starting a terminal probe or reader', async () => {
  const run = setup()
  expect(await run.attach.attachSession(session('codex', transcript([]), { identityHold: 'waiting' }))).toBe(true)
  expect(run.deps.terminalGone).not.toHaveBeenCalled()
  expect(run.deps.runtimeProfiles.beginHydrate).not.toHaveBeenCalled()
})

it.each(['terminal', 'config', 'watcher'] as const)('revokes inline attachment when identity becomes held during %s', async phase => {
  const run = setup(), row = session('codex', transcript([{ events: [started()], open: true }]))
  const hold = () => { row.identityHold = 'identity unavailable' }
  if (phase === 'terminal') vi.mocked(run.deps.terminalGone).mockImplementationOnce(async () => { hold(); return false })
  if (phase === 'config') vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { hold(); return false })
  if (phase === 'watcher') vi.mocked(run.deps.watcher.addSession).mockImplementationOnce(async () => { hold() })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.deps.emit).not.toHaveBeenCalled()
  if (phase !== 'watcher') {
    expect(run.profile.commit).not.toHaveBeenCalled()
    expect(run.normalizers.hasState(row.sessionId)).toBe(false)
  }
})

it.each(['prepare', 'config'] as const)('discards worker history when identity becomes held during %s', async phase => {
  const run = remoteSetup(true), row = session('claude', '/fixture/transcript')
  if (phase === 'prepare') vi.mocked(run.remote.prepare).mockImplementationOnce(async () => { row.identityHold = 'waiting'; return run.candidate })
  else vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { row.identityHold = 'waiting'; return false })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.remote.discard).toHaveBeenCalledWith(run.candidate)
  expect(run.remote.install).not.toHaveBeenCalled()
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
})

it('discards an inline fold held during its file read, without observing it on a device', async () => {
  const run = setup(), row = session('codex', transcript([{ events: [started()], open: true }]))
  run.service.needsTranscript.mockReturnValue(true)
  run.profile.ingest.mockImplementation(() => { row.identityHold = 'header changed' })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.service.observeTranscript).not.toHaveBeenCalled()
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.normalizers.hasState(row.sessionId)).toBe(false)
  expect(run.deps.emit).not.toHaveBeenCalled()
})

it('discards a whole-file read when identity becomes held before hydration', async () => {
  const row = session('terminal', transcript([{}]))
  const run = setup({ liveFor: engine => {
    queueMicrotask(() => { row.identityHold = 'path changed' })
    return liveFor(engine)
  } })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.deps.runtimeProfiles.hydrate).not.toHaveBeenCalled()
  expect(run.normalizers.hasState(row.sessionId)).toBe(false)
})

it('defers history publication if identity becomes held during pane hydration', async () => {
  const row = session('cursor', transcript([{ events: [started()], open: true }]))
  const run = setup({ captureTerminal: async () => { row.identityHold = 'path changed'; return null } })
  expect(await run.attach.attachSession(row)).toBe(true)
  // Its tail is the worker's, started as it folded; what the attach would say of it, it does not.
  expect(run.deps.emit).not.toHaveBeenCalled()
})

// A hookless Hermes resume is attached with its row unbound, and its terminal record's confirmation binds the row
// (agents/bind.ts): the attach that gives up on it leaves the attach after it a session to open, not a stream to find.
it.each([['hermes', 'profile'], ['opencode', 'pane']] as const)('leaves its %s stream to the next attach when the binding moves on while its %s is read', async (engine, read) => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const run = setup(), row = session(engine, undefined, { boundAt: null })
  const moveOn = () => { bindings.set(row.agentId, { ...row, boundAt: 1 }) }
  if (read === 'profile') vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { moveOn(); return false })
  else vi.mocked(run.deps.captureTerminal).mockImplementationOnce(async () => { moveOn(); return 'pane' })
  expect(await run.attach.attachSession(row)).toBe(false)
  expect(run.normalizers.hasState(row.sessionId)).toBe(false)
  expect(await run.attach.attachSession(bindings.get(row.agentId)!)).toBe(true)
  // The next attach read the conversation itself, and watches it for a question.
  expect(made(engine)).toHaveLength(2)
  expect(run.deps.questionWatcher.linger).toHaveBeenCalledExactlyOnceWith(row.sessionId, 'attach')
  run.attach.forget(row.sessionId)
})

describe('the order of an attach of another engine\'s session', () => {
  it('loads the engine\'s code, then folds, then starts the tail: no line can come before its normalizer', async () => {
    let loaded!: () => void
    const real = await loadEngine('muse')
    vi.mocked(loadEngine).mockImplementationOnce(() => new Promise((settle) => { loaded = () => settle(real as never) }) as never)
    const run = setup()
    const path = transcript([{ any: 'line' }])
    const attaching = run.attach.attachSession(session('muse', path))
    await new Promise((settle) => setTimeout(settle, 20))
    expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
    expect(run.normalizers.hasState('muse-s')).toBe(false)
    loaded()
    expect(await attaching).toBe(true)
    expect(!!inWorker(run, 'muse-s')?.normalizer).toBe(true)
    expect(run.deps.watcher.addSession).toHaveBeenCalledTimes(1)
    // Claude Code and Codex never ask for it.
    vi.mocked(loadEngine).mockClear()
    await setup().attach.attachSession(session('codex', transcript([])))
    expect(loadEngine).not.toHaveBeenCalled()
  })
})

it('starts core transcript discovery before an optional Cursor module can stall attachment', async () => {
  let release!: () => void
  vi.mocked(loadEngine).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(null) }))
  const run = setup()
  const attaching = run.attach.attachSession(session('cursor'))
  try {
    await vi.waitFor(() => expect(run.deps.cursorDiscovery.add).toHaveBeenCalledWith('cursor-s'))
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
  } finally { release(); await attaching; vi.clearAllMocks() }
})

it('locates a fifth Cursor session while four optional readers occupy the entire attach pool', async () => {
  const releases: Array<() => void> = []
  const real = vi.mocked(loadEngine).getMockImplementation()!
  vi.mocked(loadEngine).mockImplementation(() => new Promise(resolve => { releases.push(() => resolve(null)) }))
  const run = setup({ concurrency: 4 })
  const pending = Array.from({ length: 4 }, (_, i) => run.attach.attachSession(session('copilot', undefined, { agentId: `a${i}`, sessionId: `s${i}` })))
  await vi.waitFor(() => expect(releases).toHaveLength(4))
  expect(run.attach.attaches.attaching()).toHaveLength(4)
  const fifth = run.attach.attachSession(session('cursor'))
  expect(run.attach.attaches.queued()).toBe(1)
  expect(run.deps.cursorDiscovery.add).toHaveBeenCalledWith('cursor-s')
  releases.forEach(release => release())
  await vi.waitFor(() => expect(releases).toHaveLength(5))
  releases.forEach(release => release())
  await Promise.all([...pending, fifth])
  vi.mocked(loadEngine).mockImplementation(real)
})

it.each(['terminal probe', 'optional module'] as const)('does not restore a forgotten Cursor while its %s completes', async phase => {
  const run = setup()
  let release!: () => void
  if (phase === 'terminal probe') vi.mocked(run.deps.terminalGone).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(false) }))
  else vi.mocked(loadEngine).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(null) }))
  const s = session('cursor')
  const pending = run.attach.attachSession(s)
  await vi.waitFor(() => expect(release).toBeTypeOf('function'))
  expect(run.deps.cursorDiscovery.add).toHaveBeenCalledOnce()
  bindings.delete(s.agentId)
  vi.mocked(run.deps.cursorDiscovery.add).mockClear()
  release()
  expect(await pending).toBe(false)
  expect(run.deps.cursorDiscovery.add).not.toHaveBeenCalled()
  expect(run.normalizers.hasState(s.sessionId)).toBe(false)
  expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
})

it('rejects a stale attach before scheduling its locator or taking a slot', async () => {
  const run = setup()
  const stale = session('cursor')
  bindings.delete(stale.agentId)
  expect(await run.attach.attachSession(stale)).toBe(false)
  expect(run.deps.cursorDiscovery.add).not.toHaveBeenCalled()
  expect(run.deps.terminalGone).not.toHaveBeenCalled()
})

it('discards a queued attach whose binding was forgotten while every reader slot was occupied', async () => {
  const run = setup({ concurrency: 1 })
  let release!: () => void
  vi.mocked(run.deps.terminalGone).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(true) }))
  const first = run.attach.attachSession(session('pi'))
  const stale = session('cursor')
  const pending = run.attach.attachSession(stale)
  bindings.delete(stale.agentId)
  release()
  await first
  expect(await pending).toBe(false)
  expect(run.deps.terminalGone).toHaveBeenCalledOnce()
})

it.each([[new Error('unavailable'), 'Error'], ['unavailable', 'string']])('contains a failed core locator without rejecting the binding: %s', async (error, kind) => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const run = setup({ cursorDiscovery: { add: vi.fn(async () => { throw error }) } })
  expect(await run.attach.attachSession(session('cursor'))).toBe(true)
  expect(log).toHaveBeenCalledWith(`[cursor-discovery] lookup failed: ${kind}`)
})

it.each(['terminal probe', 'optional module'] as const)('attaches a newly located Cursor file after its pathless %s was superseded', async phase => {
  const code = await loadEngine('cursor')
  const home = mkdtempSync(join(tmpdir(), 'attach-locator-')); dirs.push(home)
  const s = session('cursor')
  let replacement: Promise<boolean> | undefined, release!: () => void
  const discovery = new TranscriptDiscovery(home, { kind: 'direct', root: '', id: /^cursor-s$/, file: ['cursor.jsonl'] }, (_id, path) => {
    s.transcriptPath = path
    replacement = run.attach.attachSession(s, false, true)
  }, () => true, 10)
  const run = setup({ cursorDiscovery: discovery })
  if (phase === 'terminal probe') vi.mocked(run.deps.terminalGone).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(false) }))
  else vi.mocked(loadEngine).mockImplementationOnce(() => new Promise(resolve => { release = () => resolve(code) }))
  await discovery.start()
  try {
    const first = run.attach.attachSession(s)
    await vi.waitFor(() => expect(release).toBeTypeOf('function'))
    mkdirSync(join(home, s.sessionId))
    const path = join(home, s.sessionId, 'cursor.jsonl'); writeFileSync(path, '{}\n')
    await vi.waitFor(() => expect(replacement).toBeDefined())
    release()
    expect(await first).toBe(false)
    expect(await replacement).toBe(true)
    expect(run.deps.watcher.addSession).toHaveBeenCalledOnce()
    expect(run.deps.watcher.addSession).toHaveBeenCalledWith(expect.objectContaining({ transcriptPath: path }), expect.objectContaining({ fromOffset: 3 }))
  } finally { await discovery.stop() }
})

describe('attaching a session whose engine\'s code could not be loaded', () => {
  it('holds interpretation without a normalizer or tail, says why, and preserves the binding', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.mocked(loadEngine).mockResolvedValueOnce(null as never).mockResolvedValueOnce(null as never)
    const file = setup()
    const path = transcript([{ any: 'line' }])
    expect(await file.attach.attachSession(session('grok', path))).toBe(true)
    expect(file.normalizers.hasState('grok-s')).toBe(false)
    expect(file.deps.watcher.addSession).not.toHaveBeenCalled()
    expect(file.deps.runtimeProfiles.hydrate).not.toHaveBeenCalled()
    expect(file.deps.emit).not.toHaveBeenCalled()
    const store = setup()
    expect(await store.attach.attachSession(session('opencode'))).toBe(true)
    expect(store.normalizers.hasState('opencode-s')).toBe(false)
    expect(warn).toHaveBeenCalledWith('[agent] grok-age transcript held · engine=grok · its live stream is unavailable')
    expect(warn).toHaveBeenCalledWith('[agent] opencode transcript held · engine=opencode · its live stream is unavailable')
    warn.mockRestore()
  })
})

it.each([
  ['ENGINE_TRANSCRIPT_REFUSED', false], ['ENGINE_TRANSCRIPT_REFUSED', true], ['ENGINE_UNAVAILABLE', false], ['ENGINE_UNAVAILABLE', true],
])('says each stream that was not opened, a Stop owning its row or not, but one whose refusal holds the row: %s, a Stop %s', async (error, stop) => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  let job: Promise<void> | undefined, settle = () => {}
  const stopping = () => job
  const s = session('grok', transcript([{ any: 'line' }]))
  const refused = vi.fn(() => { s.identityHold = 'held' }), reattach = vi.fn()
  const others = createOtherStreams({ stopping, refused, reattach, bySession: () => s, frame: vi.fn(), log: () => {},
    // The Stop takes the row while the worker answers its open.
    call: async () => { if (stop) job ??= new Promise(done => { settle = done }); return { version: STREAM_VERSION, error } } })
  const run = setup({ others }), line = ['[agent] grok-age transcript held · engine=grok · its live stream is unavailable']
  expect(await run.attach.attachSession(s)).toBe(true)
  const deferred = stop
  if (stop) {
    expect(refused).not.toHaveBeenCalled()
    expect(warn.mock.calls).toEqual([line])
    stop = false; job = undefined; settle()
    await vi.waitFor(() => expect(reattach).toHaveBeenCalledOnce())
    expect(await run.attach.attachSession(s, true)).toBe(true)
  }
  const refuses = error === 'ENGINE_TRANSCRIPT_REFUSED'
  expect(refused).toHaveBeenCalledTimes(refuses ? 1 : 0)
  expect(warn.mock.calls).toEqual([...(deferred ? [line] : []), ...(refuses ? [] : [line])])
  others.stop()
  warn.mockRestore()
})

it.skipIf(process.platform === 'win32').each([true, false])('a refused read is told only for the row it was begun on: still current %s', async current => {
  const row = session('claude', mkdtempSync(join(tmpdir(), 'core-attach-')))
  dirs.push(row.transcriptPath!)
  const refused = vi.fn<(told: RegisteredSession) => void>()
  // The device is asked last before the read: the row has moved on when the read is refused.
  const run = setup({ refused, device: () => { if (!current) row.evidenceRevision = (row.evidenceRevision ?? 0) + 1; return undefined } })
  await run.attach.attachSession(row)
  expect(refused.mock.calls.map(([told]) => told.sessionId)).toEqual(current ? ['claude-s'] : [])
})

describe('attaching a session', () => {

  it('installs worker state after hydration, keeps device/profile observations and reuses only a current binding', async () => {
    const p = remoteSetup(true), s = session('claude', '/private/transcript')
    p.service.needsTranscript.mockReturnValue(true)
    expect(await p.attach.attachSession(s)).toBe(true)
    expect(p.deps.liveFor).not.toHaveBeenCalled()
    expect(p.remote.prepare).toHaveBeenCalledWith(s, { live: false, end: undefined }, expect.any(Function), undefined)
    expect(p.profile.ingest).toHaveBeenCalledExactlyOnceWith('metadata')
    expect(p.service.observeTranscript).toHaveBeenCalledExactlyOnceWith(s.agentId, s.sessionId, s.engine, 'record')
    expect(p.profile.commit).toHaveBeenCalledOnce()
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(p.handle)
    expect(p.remote.install).toHaveBeenCalledWith(p.candidate)
    await p.attach.attachSession(s)
    expect(p.remote.prepare).toHaveBeenCalledOnce()
    vi.mocked(p.remote.current).mockReturnValue(false)
    await p.attach.attachSession(s)
    expect(p.remote.prepare).toHaveBeenCalledTimes(2)
  })

  it('activates a first live worker stream without reading locally, including a session whose path is not announced yet', async () => {
    const p = remoteSetup(), s = session('claude')
    expect(await p.attach.attachSession(s, false, false, true)).toBe(true)
    expect(p.remote.prepare).toHaveBeenCalledWith(s, { live: true, end: undefined }, expect.any(Function), undefined)
    expect(p.deps.watcher.hold).not.toHaveBeenCalled()
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(p.handle)
  })

  it.each(['begin', 'prepare', 'config', 'commit', 'install'])('keeps the crash-resume boundary after a failed %s until an attach commits', async phase => {
    let now = 0
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const marks = createRelaunchMarks()
    const p = remoteSetup(true, { relaunchMarks: marks }), s = session('claude', '/fixture/transcript')
    marks.note(s.sessionId, 20, true)
    const unavailable = () => { throw new Error('ENGINE_STALE_REPLY') }
    if (phase === 'begin') vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockImplementationOnce(unavailable)
    if (phase === 'prepare') vi.mocked(p.remote.prepare).mockImplementationOnce(unavailable)
    if (phase === 'config') vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...p.profile, config: async () => unavailable() })
    if (phase === 'commit') vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...p.profile, commitWith: () => false })
    if (phase === 'install') vi.mocked(p.remote.install).mockReturnValueOnce(false)
    await p.attach.attachSession(s).catch(() => {})
    expect(p.deps.emit).not.toHaveBeenCalled()
    expect(p.remote.retry).toHaveBeenCalledWith(s)
    expect(marks.size).toBe(1)
    // Worker availability cannot age a confirmed resume back into an interrupted live turn.
    now = 60 * 60_000
    await p.attach.attachSession(s, true)
    expect(p.remote.prepare).toHaveBeenLastCalledWith(s, { live: false, end: 20 }, expect.any(Function), undefined)
    expect(p.handle.closeTurn).toHaveBeenCalledExactlyOnceWith('abandoned')
    expect(p.deps.emit).not.toHaveBeenCalled()
    expect(marks.size).toBe(0)
  })

  it('closes the interrupted history before the resumed engine can deliver a new live turn', async () => {
    const marks = createRelaunchMarks()
    const p = remoteSetup(true, { relaunchMarks: marks }), s = session('claude', '/fixture/transcript')
    marks.note(s.sessionId, 20, true)
    vi.mocked(p.deps.watcher.addSession).mockImplementationOnce(async () => {
      expect(p.handle.closeTurn).toHaveBeenCalledExactlyOnceWith('abandoned')
      p.deps.emit(s.sessionId, [started('after the crash')])
      p.handle.closeTurn.mockClear()
    })
    await p.attach.attachSession(s)
    expect(p.deps.emit).toHaveBeenCalledExactlyOnceWith(s.sessionId, [started('after the crash')])
    expect(p.handle.closeTurn).not.toHaveBeenCalled()
  })

  it.each([false, true])('uses a held tail from the old engine only when the engine survived: restarted %s', async restarted => {
    const marks = createRelaunchMarks()
    const p = remoteSetup(true, { relaunchMarks: marks }), s = session('claude', '/fixture/transcript')
    const old = { ...p.handle }
    p.normalizers.liveParsers.set(s.sessionId, old)
    const hold: TailHold = { offset: 12, expired: false, release: vi.fn() }
    vi.mocked(p.deps.watcher.hold).mockResolvedValue(hold)
    vi.mocked(p.deps.watcher.tails).mockReturnValue(true)
    marks.note(s.sessionId, 20, restarted)
    await p.attach.attachSession(s)
    expect(p.remote.prepare).toHaveBeenCalledWith(s, { live: false, end: restarted ? 20 : 12 }, expect.any(Function), undefined)
    expect(p.handle.closeTurn).toHaveBeenCalledTimes(restarted ? 1 : 0)
    expect(p.deps.emit).not.toHaveBeenCalled()
    expect(hold.release).toHaveBeenCalled()
    expect(marks.size).toBe(0)
  })

  it.each(['prepare', 'config'])('retries a resumed attach whose tail hold expires during %s', async stage => {
    const marks = createRelaunchMarks()
    const p = remoteSetup(true, { relaunchMarks: marks }), s = session('claude', '/fixture/transcript')
    let expired = stage === 'prepare'
    const hold: TailHold = { offset: 12, get expired() { return expired }, release: vi.fn() }
    vi.mocked(p.deps.watcher.hold).mockResolvedValue(hold)
    if (stage === 'config') vi.mocked(p.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { expired = true; return false })
    marks.note(s.sessionId, 20, true)
    await p.attach.attachSession(s)
    expect(p.remote.retry).toHaveBeenCalledWith(s)
    expect(p.remote.install).not.toHaveBeenCalled()
    expect(p.deps.emit).not.toHaveBeenCalled()
    expect(marks.read(s.sessionId)).toEqual({ offset: 20, engineStarted: true, at: expect.any(Number) })
  })

  it.each([false, true])('retains a binding and retries a failed worker prepare, with an existing tail: %s', async held => {
    const p = remoteSetup(), s = session('claude', '/private/transcript')
    const old = { ...p.handle }
    p.normalizers.liveParsers.set(s.sessionId, old)
    const hold: TailHold = { offset: 12, expired: false, release: vi.fn() }
    if (held) vi.mocked(p.deps.watcher.hold).mockResolvedValue(hold)
    vi.mocked(p.remote.prepare).mockRejectedValueOnce(new Error('ENGINE_UNAVAILABLE'))
    expect(await p.attach.attachSession(s, true)).toBe(true)
    expect(p.remote.retry).toHaveBeenCalledWith(s)
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(old)
    expect(p.profile.commit).not.toHaveBeenCalled()
    expect(p.remote.install).not.toHaveBeenCalled()
    if (held) expect(hold.release).toHaveBeenCalled()
    expect(await p.attach.attachSession(s, true)).toBe(true)
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(p.handle)
  })

  it.each(['prepare', 'config', 'install'])('discards a superseded candidate during %s and keeps the live state', async stage => {
    const p = remoteSetup(), s = session('claude', '/private/transcript')
    const old = { ...p.handle }
    p.normalizers.liveParsers.set(s.sessionId, old)
    let expired = stage === 'prepare'
    const hold: TailHold = { offset: 12, get expired() { return expired }, release: vi.fn() }
    vi.mocked(p.deps.watcher.hold).mockResolvedValue(hold)
    if (stage === 'config') vi.mocked(p.deps.runtimeProfiles.ingestConfig).mockImplementation(async () => { expired = true; return false })
    if (stage === 'install') vi.mocked(p.remote.install).mockReturnValue(false)
    expect(await p.attach.attachSession(s, true)).toBe(true)
    expect(p.remote.discard).toHaveBeenCalledWith(p.candidate)
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(old)
    expect(hold.release).toHaveBeenCalled()
  })

  it('uses the worker only for engines it handles', async () => {
    const p = remoteSetup()
    const local = setup({ remoteLive: p.remote })
    expect(await local.attach.attachSession(session('pi', transcript([])))).toBe(true)
    expect(p.remote.prepare).not.toHaveBeenCalled()
  })

  it('commits staged worker profile state with parser installation and never parses its raw records', async () => {
    const p = remoteSetup(), s = session('claude', '/private/transcript')
    const order: string[] = []
    const ingestFrames = vi.fn(async () => { order.push('evidence') })
    const config = vi.fn(async () => { order.push('config') })
    const commitWith = vi.fn((install: () => boolean) => { order.push('commit'); return install() })
    vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...p.profile, ingestFrames, config, commitWith })
    vi.mocked(p.remote.install).mockImplementation(() => { order.push('install'); return true })
    expect(await p.attach.attachSession(s)).toBe(true)
    expect(order).toEqual(['evidence', 'config', 'commit', 'install'])
    expect(ingestFrames).toHaveBeenCalledOnce()
    expect(p.profile.ingest).not.toHaveBeenCalled()
    expect(p.profile.commit).not.toHaveBeenCalled()
    expect(p.deps.runtimeProfiles.ingestConfig).not.toHaveBeenCalled()
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(p.handle)
  })

  it.each(['config', 'commit'])('discards and retries a worker profile %s failure without replacing live state', async phase => {
    const p = remoteSetup(), s = session('claude', '/private/transcript'), old = { ...p.handle }
    p.normalizers.liveParsers.set(s.sessionId, old)
    vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...p.profile,
      ingestFrames: async () => {}, config: async () => { if (phase === 'config') throw new Error('worker failed') },
      commitWith: () => false })
    expect(await p.attach.attachSession(s, true)).toBe(true)
    expect(p.remote.install).not.toHaveBeenCalled()
    expect(p.remote.discard).toHaveBeenCalledWith(p.candidate)
    expect(p.remote.retry).toHaveBeenCalledWith(s)
    expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(old)
  })

  it('refuses a session whose pane is gone', async () => {
    const { attach, deps } = setup({ terminalGone: vi.fn(async () => true) })
    expect(await attach.attachSession(session('pi', transcript()))).toBe(false)
    expect(deps.watcher.addSession).not.toHaveBeenCalled()
  })

  describe('a session it already follows', () => {
    it('only makes sure the tail runs — from the start for one that never folded anything', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const s = session('pi', '/t/pi.jsonl')
      // Its stream is open in the worker: a later attach only makes sure its tail runs there.
      await run.attach.attachSession(s)
      vi.mocked(run.deps.watcher.addSession).mockClear()
      expect(await run.attach.attachSession(s)).toBe(true)
      run.attach.neverFoldedHistory.add(s.sessionId)
      await run.attach.attachSession(s)
      await run.attach.attachSession(s, false, false, true)
      expect(vi.mocked(run.deps.watcher.addSession).mock.calls.map((call) => call[1])).toEqual([
        { fromStart: false, stamp: expect.any(Function), current: expect.any(Function) }, { fromStart: true, stamp: expect.any(Function), current: expect.any(Function) }, { fromStart: true, stamp: expect.any(Function), current: expect.any(Function) },
      ])
      expect(run.attach.neverFoldedHistory.has(s.sessionId)).toBe(false)
    })

    it('replays Cursor from the start when asked, and asks discovery when Cursor has no transcript yet', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const withFile = session('cursor', '/t/cursor.jsonl')
      await run.attach.attachSession(withFile)
      vi.mocked(run.deps.watcher.addSession).mockClear()
      await run.attach.attachSession(withFile, false, true)
      expect(vi.mocked(run.deps.watcher.addSession).mock.calls[0][1]).toEqual({ fromStart: true, stamp: expect.any(Function), current: expect.any(Function) })
      const noFile = session('cursor', undefined, { sessionId: 'cursor-2' })
      await run.attach.attachSession(noFile)
      await run.attach.attachSession(noFile)
      expect(run.deps.cursorDiscovery.add).toHaveBeenCalledWith('cursor-2')
      const opencode = session('opencode')
      await run.attach.attachSession(opencode)
      expect(await run.attach.attachSession(opencode)).toBe(true)
      expect(made('opencode')).toHaveLength(1)
    })
  })

  describe('a first attach', () => {
    it('keeps an unknown engine registered without inventing a Claude parser for its file', async () => {
      const run = setup()
      const s = session('future-engine', transcript([CLAUDE_PROMPT]))
      expect(await run.attach.attachSession(s)).toBe(true)
      expect(run.normalizers.hasState(s.sessionId)).toBe(false)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.deps.watcher.addSession).toHaveBeenCalledWith(s, {})
    })

    it('reads Claude Code from the end, hands the tail the byte it stopped at, and replays a turn left open', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const s = session('claude', transcript([CLAUDE_PROMPT]))
      expect(await run.attach.attachSession(s)).toBe(true)
      const [, from] = vi.mocked(run.deps.watcher.addSession).mock.calls[0]
      expect(from).toEqual({ fromOffset: expect.any(Number) })
      expect(run.normalizers.liveParsers.get(s.sessionId)?.turnOpen).toBe(true)
      expect(run.profile.commit).toHaveBeenCalled()
      expect(run.deps.emit).toHaveBeenCalledWith(s.sessionId, [expect.objectContaining({ type: 'turn_started' })], { resumed: true })
      expect(run.attach.replayedFirstTurn.has(s.sessionId)).toBe(true)
      // Watched for a while from the attach: the turn this attach picked back up is watched until it ends (funnel.ts).
      expect(run.deps.questionWatcher.linger).toHaveBeenCalledWith(s.sessionId, 'attach')
      expect(log.mock.calls.map(([line]) => String(line)).some((line) => line.includes('read the transcript from its end'))).toBe(true)
    })

    it('reads Codex from the end through its own normalizer, and lets each window name its thinking ids', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const s = session('codex', transcript([{ type: 'event_msg', payload: { type: 'user_message', message: 'go' } }]))
      await run.attach.attachSession(s)
      const [codex] = made('codex')
      expect(run.normalizers.liveParsers.get(s.sessionId)?.turnOpen).toBe(codex.turnOpen)
      codex.turnOpen = true
      expect(run.normalizers.liveParsers.get(s.sessionId)?.snapshot().turnOpen).toBe(true)
      expect(codex.thinkingPrefix).toMatch(/^thinking-codex-/)
    })

    it('attaches a Codex session before its rollout exists, ready for its first line', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      expect(await run.attach.attachSession(session('codex'))).toBe(true)
      expect(run.normalizers.liveParsers.get('codex-s')?.turnOpen).toBe(made('codex')[0].turnOpen)
      expect(run.attach.neverFoldedHistory.has('codex-s')).toBe(true)
    })

    it('shows the device the raw lines it subscribed to, on either path', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      run.service.needsTranscript.mockReturnValue(true)
      await run.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT])))
      await run.attach.attachSession(session('terminal', transcript([{ events: [] }])))
      expect(run.service.observeTranscript).toHaveBeenCalledWith('claude-agent', 'claude-s', 'claude', expect.any(String))
      expect(run.service.observeTranscript).toHaveBeenCalledWith('terminal-agent', 'terminal-s', 'terminal', '{"events":[]}')
      const none = setup({ device: () => undefined })
      expect(await none.attach.attachSession(session('terminal', transcript([{}])))).toBe(true)
    })

    it('attaches a session whose device or runtime profile cannot take in its lines, on either path', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      // Asking the device whether it watches the session throws: the attach goes on without it.
      const asking = setup()
      asking.service.needsTranscript.mockImplementation(() => { throw new Error('device state unreadable') })
      expect(await asking.attach.attachSession(session('terminal', transcript([{ events: [] }])))).toBe(true)
      expect(asking.normalizers.liveParsers.has('terminal-s')).toBe(true)
      expect(asking.service.observeTranscript).not.toHaveBeenCalled()
      // The device watches, but cannot take a line in; the profile cannot be hydrated either.
      const run = setup()
      run.service.needsTranscript.mockReturnValue(true)
      run.service.observeTranscript.mockImplementation(() => { throw new Error('evidence unreadable') })
      vi.mocked(run.deps.runtimeProfiles.hydrate).mockImplementation(() => { throw 'profile unreadable' })
      expect(await run.attach.attachSession(session('terminal', transcript([{ events: [] }, { events: [] }])))).toBe(true)
      expect(await run.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT])))).toBe(true)
      expect(run.normalizers.liveParsers.has('terminal-s')).toBe(true)
      expect(run.service.observeTranscript).toHaveBeenCalledWith('claude-agent', 'claude-s', 'claude', expect.any(String))
      expect(run.profile.commit).toHaveBeenCalled()
      expect(error.mock.calls).toEqual([
        ['[transcripts] the device could not take in a line of terminal; the line goes on to its engine: Error'],
        ['[transcripts] the device could not take in a line of terminal; the line goes on to its engine: Error'],
        ['[transcripts] the runtime profile could not take in a line of terminal; the line goes on to its engine: string'],
        ['[transcripts] the device could not take in a line of claude-s; the line goes on to its engine: Error'],
      ])
    })

    it('folds a resumed conversation only up to where its relaunched engine began, and tails the rest live', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const read = vi.fn((_sessionId: string): RelaunchMark | undefined => undefined)
      const run = setup({ relaunchMarks: { read, complete: vi.fn() } })
      const history = JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'before' })
      // The relaunched engine answered a message before this attach: a whole turn after the mark.
      const s = session('claude', transcript([history, { ...CLAUDE_PROMPT, uuid: 'after' }, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }, uuid: 'a1' }]))
      const mark = Buffer.byteLength(history) + 1
      read.mockReturnValueOnce({ offset: mark, engineStarted: true, at: Date.now() })
      expect(await run.attach.attachSession(s)).toBe(true)
      expect(read).toHaveBeenCalledWith(s.sessionId)
      // The tail starts where the engine's own writing began, so its turn reaches every window live.
      expect(vi.mocked(run.deps.watcher.addSession).mock.calls[0][1]).toEqual({ fromOffset: mark })
      // A mark is for the next attach only: taken even by an attach that only makes sure the tail runs.
      read.mockReturnValueOnce({ offset: mark, engineStarted: true, at: Date.now() })
      expect(await run.attach.attachSession(s)).toBe(true)
      expect(read).toHaveBeenCalledTimes(2)
    })

    it('takes over a tail it holds for a reset, resuming it where the read stopped', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const s = session('claude', transcript([CLAUDE_PROMPT]))
      const hold: TailHold = { offset: 1_000_000, expired: false, release: vi.fn() }
      vi.mocked(run.deps.watcher.hold).mockResolvedValue(hold)
      vi.mocked(run.deps.watcher.tails).mockReturnValue(true)
      expect(await run.attach.attachSession(s, true)).toBe(true)
      expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
      expect(hold.release).toHaveBeenCalledWith(expect.any(Number))
      // A hold whose tail is gone by then: the tail is started from the read's end instead.
      vi.mocked(run.deps.watcher.tails).mockReturnValue(false)
      await run.attach.attachSession(s, true)
      expect(run.deps.watcher.addSession).toHaveBeenCalledTimes(1)
      // The prompt left a turn open, but the held tail had delivered its start already: never again.
      expect(run.deps.emit).not.toHaveBeenCalledWith(s.sessionId, [expect.objectContaining({ type: 'turn_started' })], { resumed: true })
    })

    it('keeps the live normalizer when the re-read fails or outlasts its hold', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const expired: TailHold = { offset: 10, expired: true, release: vi.fn() }
      vi.mocked(run.deps.watcher.hold).mockResolvedValueOnce(expired)
      expect(await run.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT])), true)).toBe(true)
      expect(expired.release).toHaveBeenCalledWith()
      // The file is gone under the read: it cannot be read through.
      const missing: TailHold = { offset: 10, expired: false, release: vi.fn() }
      vi.mocked(run.deps.watcher.hold).mockResolvedValueOnce(missing)
      await run.attach.attachSession(session('claude', '/nowhere/session.jsonl', { sessionId: 'gone' }), true)
      // Expiring after the read, while the profile's config is read.
      const late = { offset: 1_000_000, expired: false, release: vi.fn() }
      vi.mocked(run.deps.watcher.hold).mockResolvedValueOnce(late as TailHold)
      vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { late.expired = true; return true })
      await run.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT]), { sessionId: 'late' }), true)
      expect(warn.mock.calls.map(([line]) => String(line)).filter((line) => line.includes('kept its live normalizer'))).toEqual([
        expect.stringContaining('the re-read outlasted its hold on the tail'),
        expect.stringContaining('the re-read could not read the transcript'),
        expect.stringContaining('the re-read outlasted its hold on the tail'),
      ])
      expect(run.normalizers.liveParsers.has('late')).toBe(false)
    })

    it('replays a first turn already on disk when the transcript was born after its agent', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      const s = session('pi', transcript([{ events: [started('first')] }, { events: [{ type: 'text_delta', payload: { content: 'hi' } }] }]))
      await run.attach.attachSession(s, false, false, true)
      // Read whole after it ran: an end in it goes on at once, never held for a Stop that came already (core/turns/turnHooks.ts).
      expect(run.deps.emit).toHaveBeenCalledWith(s.sessionId, [expect.objectContaining({ type: 'turn_started' }), expect.objectContaining({ type: 'text_delta' })],
        { over: true })
      expect(log.mock.calls.map(([line]) => String(line)).some((line) => line.includes('replayed the first turn'))).toBe(true)
      // Once replayed, never again.
      run.normalizers.forget(s.sessionId)
      vi.mocked(run.deps.emit).mockClear()
      await run.attach.attachSession(s, true, false, true)
      expect(run.deps.emit).not.toHaveBeenCalled()
    })

    it('never replays a conversation its engine was relaunched on, however new its transcript', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      // A restore after a restart: the transcript is minutes old and was born after its agent, which is
      // what the first-turn rule asks, but its engine was relaunched on it, so it is history.
      const lines = [CLAUDE_PROMPT, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'hi' }], stop_reason: 'end_turn' }, uuid: 'a1' }]
      const s = session('claude', transcript(lines))
      const read = vi.fn((_sessionId: string): RelaunchMark | undefined => ({ offset: statSync(s.transcriptPath!).size, engineStarted: true, at: Date.now() }))
      const run = setup({ relaunchMarks: { read, complete: vi.fn() } })
      await run.attach.attachSession(s, false, false, true)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(log.mock.calls.map(([line]) => String(line)).some((line) => line.includes('replayed the first turn'))).toBe(false)
      // Cursor's own replay from the start is held to the same rule.
      const cursor = session('cursor', undefined, { sessionId: 'cursor-relaunched' })
      await run.attach.attachSession(cursor, false, true)
      expect(run.deps.emit).not.toHaveBeenCalled()
    })

    it('announces a turn open at attach while its engine may still be running, never one a new engine left behind', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      // The engine was killed mid-turn (the tmux server died): the prompt is in, its answer never came.
      const s = session('claude', transcript([CLAUDE_PROMPT]))
      const size = statSync(s.transcriptPath!).size
      // A daemon restart marks every conversation, and an engine that kept running is still in that turn.
      const survived = setup({ relaunchMarks: { complete: vi.fn(), read: () => ({ offset: size, engineStarted: false, at: Date.now() }) } })
      await survived.attach.attachSession(s)
      expect(vi.mocked(survived.deps.emit).mock.calls.some((call) => call[2]?.resumed)).toBe(true)
      // A resume, or a restore that rebuilt the pane, started a new engine: that turn died with the old one.
      const restarted = setup({ relaunchMarks: { complete: vi.fn(), read: () => ({ offset: size, engineStarted: true, at: Date.now() }) } })
      await restarted.attach.attachSession(s)
      expect(restarted.deps.emit).not.toHaveBeenCalled()
      expect(log.mock.calls.some(([line]) => String(line).includes('left the turn open at attach as history'))).toBe(true)
      // Closed where the next message is read, too: its start must not first end a turn nobody saw start.
      expect(restarted.normalizers.liveParsers.get(s.sessionId)?.turnOpen).toBe(false)
      expect(survived.normalizers.liveParsers.get(s.sessionId)?.turnOpen).toBe(true)
      // Codex's own normalizer, likewise.
      const codex = session('codex', transcript([{ open: true }]))
      const resumed = setup({ relaunchMarks: { complete: vi.fn(), read: () => ({ offset: statSync(codex.transcriptPath!).size, engineStarted: true, at: Date.now() }) } })
      await resumed.attach.attachSession(codex)
      expect(resumed.normalizers.liveParsers.get(codex.sessionId)?.turnOpen).toBe(false)
    })

    it('replays a Claude Code first turn live when born after its agent, unless a held tail already delivered it', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      await run.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT])), false, false, true)
      expect(vi.mocked(run.deps.emit).mock.calls[0][2]).toEqual({ over: true })
      const held = setup()
      vi.mocked(held.deps.watcher.hold).mockResolvedValue({ offset: 1_000_000, expired: false, release: vi.fn() })
      await held.attach.attachSession(session('claude', transcript([CLAUDE_PROMPT])), true, false, true)
      expect(vi.mocked(held.deps.emit).mock.calls.every((call) => call[2]?.resumed)).toBe(true)
    })

    it('marks a session with no transcript yet, so its first content is read whole', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      await run.attach.attachSession(session('pi'))
      expect(run.attach.neverFoldedHistory.has('pi-s')).toBe(true)
      await run.attach.attachSession(session('cursor'))
      expect(run.deps.cursorDiscovery.add).toHaveBeenCalledWith('cursor-s')
      expect(run.attach.neverFoldedHistory.has('cursor-s')).toBe(false)
    })

    it('folds each file engine into its own normalizer, reading the pane where the chips live there', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      for (const engine of ['cursor', 'muse', 'amp', 'grok', 'agy', 'copilot', 'pi', 'omp', 'commandcode']) {
        await run.attach.attachSession(session(engine, transcript([{}])))
        expect(inWorker(run, `${engine}-s`)?.normalizer, engine).toBe(made(engine)[0])
      }
      expect(vi.mocked(run.deps.captureTerminal).mock.calls).toEqual([['cursor-agent', 100], ['grok-agent', 60], ['agy-agent', 60]])
      expect(run.deps.runtimeProfiles.ingestPane).toHaveBeenCalledTimes(3)
      // A pane that cannot be read leaves the chips to the next look.
      vi.mocked(run.deps.captureTerminal).mockResolvedValue(null)
      for (const engine of ['cursor', 'grok', 'agy']) await run.attach.attachSession(session(engine, transcript([{}]), { sessionId: `${engine}-2` }))
      expect(run.deps.runtimeProfiles.ingestPane).toHaveBeenCalledTimes(3)
    })

    it('closes an agy turn its pane shows finished, and a Copilot turn its records show over', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      vi.mocked(run.deps.captureTerminal).mockResolvedValue(IDLE_AGY)
      await run.attach.attachSession(session('agy', transcript([{ events: [started()], open: true }])))
      expect(made('agy')[0].turnOpen).toBe(false)
      fakes.copilotOpen.value = false
      await run.attach.attachSession(session('copilot', transcript([{ events: [started()], open: true }])))
      expect(made('copilot')[0].turnOpen).toBe(false)
      // Still running by the pane, and by the records: left open, and replayed as a resumed turn.
      vi.mocked(run.deps.captureTerminal).mockResolvedValue('working\n  esc to cancel')
      await run.attach.attachSession(session('agy', transcript([{ events: [started()], open: true }]), { sessionId: 'agy-2' }))
      fakes.copilotOpen.value = true
      await run.attach.attachSession(session('copilot', transcript([{ events: [started()], open: true }]), { sessionId: 'copilot-2' }))
      expect(made('agy')[1].turnOpen).toBe(true)
      expect(made('copilot')[1].turnOpen).toBe(true)
      expect(vi.mocked(run.deps.emit).mock.calls.filter((call) => call[2]?.resumed).map((call) => call[0])).toEqual(['agy-2', 'copilot-2'])
    })

    it('closes an idle agy history turn even when newer profile evidence discards the chip update', async () => {
      const run = setup({ settled: vi.fn() })
      vi.mocked(run.deps.captureTerminal).mockResolvedValue(IDLE_AGY)
      vi.mocked(run.deps.runtimeProfiles.capturePane).mockImplementationOnce(async (_session, capture, lines) => {
        await capture('agy-agent', lines)
        return null
      })
      await run.attach.attachSession(session('agy', transcript([{ events: [started()], open: true }])))
      expect(made('agy')[0].turnOpen).toBe(false)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.deps.settled).toHaveBeenCalledExactlyOnceWith('agy-s')
    })

    it.each(['binding', 'forgotten', 'new turn', 'later binding', 'later normalizer', 'later turn'] as const)(
      'does not close or replay agy history after %s supersedes its capture', async change => {
        const run = setup({ settled: vi.fn() }), s = session('agy', transcript([{ events: [started()], open: true }]))
        let finish!: (value: string) => void
        vi.mocked(run.deps.captureTerminal).mockReturnValueOnce(new Promise<string>(resolve => { finish = resolve }))
        const mutate = () => {
          if (change.includes('binding')) bindings.set(s.agentId, { ...s, boundAt: 2 })
          if (change === 'forgotten' || change === 'later normalizer') run.normalizers.forget(s.sessionId)
          // A record of a new turn, as the worker's tail hands it over: its stream's turn moves on.
          if (change.includes('turn')) run.others.line(s.sessionId, 'agy', { close: true })
        }
        if (change.startsWith('later')) vi.mocked(run.deps.runtimeProfiles.capturePane).mockImplementationOnce(async (_s, capture) => {
          await capture(s.agentId)
          queueMicrotask(mutate)
          return null
        })
        const pending = run.attach.attachSession(s)
        await vi.waitFor(() => expect(run.deps.captureTerminal).toHaveBeenCalled())
        const normalizer = made('agy')[0], close = vi.spyOn(normalizer, 'closeTurn')
        if (!change.startsWith('later')) mutate()
        finish(change.startsWith('later') ? 'working\n  esc to cancel' : IDLE_AGY)
        await pending
        expect(close).not.toHaveBeenCalled()
        expect(run.deps.emit).not.toHaveBeenCalled()
        expect(run.deps.settled).not.toHaveBeenCalled()
        run.attach.forget(s.sessionId)
      },
    )

    it('leaves its agy stream to the next attach when the binding moves on while its pane is read', async () => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup(), row = session('agy', transcript([{ events: [started()], open: true }]), { boundAt: null })
      vi.mocked(run.deps.captureTerminal).mockImplementationOnce(async () => { bindings.set(row.agentId, { ...row, boundAt: 1 }); return 'pane' })
      expect(await run.attach.attachSession(row)).toBe(false)
      expect(run.normalizers.hasState(row.sessionId)).toBe(false)
      expect(await run.attach.attachSession(bindings.get(row.agentId)!)).toBe(true)
      // The next attach read the conversation itself.
      expect(made('agy')).toHaveLength(2)
      expect(log.mock.calls.some(([line]) => String(line).includes('attached · engine=agy'))).toBe(true)
      run.attach.forget(row.sessionId)
    })

    it('tells the recaps when the last turn was already over at attach, never for one open or killed', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const settled = vi.fn()
      const run = setup({ settled })
      const ended = (payload = {}) => ({ type: 'turn_ended', payload })
      // It ended while the daemon was stopped: its end is history, and only the recaps can still recap it.
      await run.attach.attachSession(session('pi', transcript([{ events: [started()], open: true }, { events: [ended()], close: true }])))
      await run.attach.attachSession(session('pi', transcript([{ events: [started()], open: true }]), { sessionId: 'open' }))
      await run.attach.attachSession(session('pi', transcript([{ events: [started()], open: true }, { events: [ended({ aborted: true })], close: true }]), { sessionId: 'killed' }))
      await run.attach.attachSession(session('pi', transcript([{}]), { sessionId: 'none' }))
      // Read from the end (Claude Code, Codex), only the last turn's start is history: closed, it ended.
      await run.attach.attachSession(session('pi', transcript([{ events: [started()], open: true }, { close: true }]), { sessionId: 'from-end' }))
      await run.attach.attachSession(session('codex', transcript([{ events: [started()], open: true }, { close: true }])))
      await run.attach.attachSession(session('codex', transcript([{ events: [started()], open: true }]), { sessionId: 'codex-open' }))
      expect(settled.mock.calls).toEqual([['pi-s'], ['from-end'], ['codex-s']])
    })

    // A lead a subagent's end woke works on in a turn its transcript ended before (core/turns/turnHooks.ts): that end is its
    // last word here, so a daemon restarted meanwhile tells it as history, once, and holds nothing open for a Stop.
    it('tells a Claude Code turn over that its lead worked on past, and leaves nothing open', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const says = (content: unknown[], stop_reason: string) => ({ type: 'assistant', message: { role: 'assistant', content, stop_reason } })
      const user = (content: unknown) => ({ type: 'user', message: { role: 'user', content } })
      const run = setup({ settled: vi.fn() }), row = session('claude', transcript([CLAUDE_PROMPT,
        says([{ type: 'tool_use', id: 'call-a', name: 'Agent', input: {} }], 'tool_use'), user([{ type: 'tool_result', tool_use_id: 'call-a', content: 'ok' }]),
        says([{ type: 'text', text: 'one runs' }], 'end_turn'),
        user('<task-notification>\n<tool-use-id>call-a</tool-use-id>\n<status>completed</status>\n</task-notification>'),
        says([{ type: 'tool_use', id: 'b1', name: 'Bash', input: {} }], 'tool_use')]))
      await run.attach.attachSession(row)
      expect(run.deps.settled).toHaveBeenCalledExactlyOnceWith(row.sessionId)
      expect(run.deps.emit).not.toHaveBeenCalled()
      expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
      run.attach.forget(row.sessionId)
    })

    it('does not resume a turn left open when its history holds no turn start', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      await run.attach.attachSession(session('pi', transcript([{ open: true }])))
      expect(run.deps.emit).not.toHaveBeenCalled()
    })

    it('polls each database engine through its reader, wired to the funnel', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      for (const engine of ['opencode', 'kilo', 'hermes', 'devin']) await run.attach.attachSession(session(engine))
      const [opencode] = made('opencode')
      const [kilo] = made('kilo')
      const [hermes] = made('hermes')
      const [devin] = made('devin')
      expect(opencode.opts).toMatchObject({ dbPath: '/db/opencode.db', sessionId: 'opencode-s' })
      expect(kilo.opts).toMatchObject({ dbPath: '/db/kilo.db', sessionId: 'kilo-s' })
      expect(hermes.opts).toMatchObject({ dbPath: '/db/hermes-hermes-agent.db', sessionId: 'hermes-s' })
      expect(devin.opts).toMatchObject({ dbPath: '/db/devin.db', devinHome: expect.any(String), sessionId: 'devin-s' })
      expect(inWorker(run, 'opencode-s')?.reader).toBe(opencode)
      expect(inWorker(run, 'kilo-s')?.reader).toBe(kilo)
      expect(inWorker(run, 'hermes-s')?.reader).toBe(hermes)
      expect(inWorker(run, 'devin-s')?.reader).toBe(devin)
      for (const reader of [opencode, kilo, hermes, devin]) {
        reader.opts.onEvents([started()])
        if (reader === devin) reader.opts.onTurnAborted('provider error')
        reader.opts.onFatal(new Error('store missing'))
      }
      await vi.waitFor(() => expect(vi.mocked(run.deps.emit).mock.calls.map((call) => call[0])).toEqual(['opencode-s', 'kilo-s', 'hermes-s', 'devin-s', 'devin-s']))
      expect(warn).toHaveBeenCalledTimes(4)
      expect(run.deps.emit).toHaveBeenLastCalledWith('devin-s', [{ type: 'turn_ended', payload: { error: true } }])
      devin.opts.onEvents([started('too late')])
      devin.opts.onTurnAborted('too late')
      await run.others.streams.drainAll()
      expect(run.deps.emit).toHaveBeenCalledTimes(5)
      // OpenCode and Devin name their model only in the pane.
      expect(vi.mocked(run.deps.captureTerminal).mock.calls).toEqual([['opencode-agent', 100], ['devin-agent', 60]])
      vi.mocked(run.deps.captureTerminal).mockResolvedValue(null)
      await run.attach.attachSession(session('opencode', undefined, { sessionId: 'opencode-2' }))
      await run.attach.attachSession(session('devin', undefined, { sessionId: 'devin-2' }))
      expect(run.deps.runtimeProfiles.ingestPane).toHaveBeenCalledTimes(2)
    })

    it('folds any other engine with a plain turn state', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const run = setup()
      await run.attach.attachSession(session('terminal', transcript(['{}'])))
      expect(run.normalizers.liveParsers.has('terminal-s')).toBe(true)
      expect(run.deps.questionWatcher.linger).not.toHaveBeenCalled()
    })

    it('folds only the newest part of a transcript over the cap, and says so', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const records = Array.from({ length: 20 }, (_, i) => JSON.stringify({ n: i, pad: 'x'.repeat(40) }))
      const capBytes = records.slice(-5).reduce((sum, record) => sum + Buffer.byteLength(record), 0)
      const run = setup({ wholeReadCapBytes: capBytes })
      await run.attach.attachSession(session('terminal', transcript(records)))
      expect(warn).toHaveBeenCalledWith('[agent] terminal transcript over 0 MB · folded from its newest 0 MB')
      // The profile was hydrated from what was read: the newest records that fit, in order.
      expect(run.deps.runtimeProfiles.hydrate).toHaveBeenCalledWith(expect.objectContaining({ agentId: 'terminal-agent' }), records.slice(-5))
      warn.mockClear()
      await run.attach.attachSession(session('terminal', transcript(records.slice(0, 3)), { agentId: 'small', sessionId: 'small-s' }))
      expect(warn).not.toHaveBeenCalled()
    })
  })

  it('says when an attach is slow', async () => {
    vi.useFakeTimers()
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const run = setup({ terminalGone: () => new Promise<boolean>(() => {}) })
    void run.attach.attachSession(session('pi', '/t/pi.jsonl'))
    await vi.advanceTimersByTimeAsync(15_000)
    expect(String(warn.mock.calls[0][0])).toMatch(/attach still running · engine=pi · session=.* · 15s/)
    expect(run.attach.attaches.attaching()).toHaveLength(1)
  })

  // The bind's attach read a new Codex rollout to byte 199 and was superseded by a write to the runtime profile before
  // it installed anything. The SessionStart hook's attach then folded the file to byte 385 and tailed from there, so the
  // `token_count` line written between the two reached nobody (e2e/usageProcess.e2e.ts, "explicit inline usage follows
  // the same aggregate boundary", CLI end to end runs 43672659842 shard 2 and 42225258676 shard 7).
  describe('after a read that was superseded before it installed a tail', () => {
    const ANSWER = { type: 'assistant', message: { id: 'usage-1', role: 'assistant', content: [{ type: 'text', text: 'done' }],
      stop_reason: 'end_turn', usage: { input_tokens: 100, output_tokens: 20 } } }
    /** The next inline attach reads its transcript, then finds its profile hydration no longer current. */
    const supersede = (run: ReturnType<typeof setup>) =>
      vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile, commitWith: () => false })
    /** What the worker was last asked to read up to. */
    const askedEnd = (p: ReturnType<typeof remoteSetup>) => vi.mocked(p.remote.prepare).mock.lastCall![1].end
    /** A profile config read that fails once the transcript was read. */
    const unreadable = async (): Promise<void> => { throw new Error('unreadable') }

    it.each(['whole', 'half written'] as const)('folds the next attach only to where that read stopped, and delivers what was written since as live lines: a record %s by then', async written => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const watcher = new Watcher(), add = vi.spyOn(watcher, 'addSession')
      const run = setup({ watcher })
      const file = transcript([CLAUDE_PROMPT]), row = session('claude', file), read = statSync(file).size
      const answer = JSON.stringify(ANSWER) + '\n'
      // The engine was in the middle of its answer when the first read ended: that record is the tail's, whole.
      if (written === 'half written') appendFileSync(file, answer.slice(0, 40))
      const emit = vi.fn(), usage = vi.fn()
      createIngest({ liveFor, has: () => true, bySession: () => row, device: () => undefined,
        runtimeProfiles: { ingest: vi.fn(), evidence: vi.fn() }, tokenUsage: { changed: usage }, normalizers: run.normalizers,
        announceTurnAborted: vi.fn(), setIdentityHold: vi.fn(), announceSession: vi.fn(), emit, attachSession: run.attach.attachSession }).wireWatcher(watcher)
      try {
        supersede(run)
        expect(await run.attach.attachSession(row)).toBe(true)
        expect(add).not.toHaveBeenCalled()
        expect(run.normalizers.hasState(row.sessionId)).toBe(false)
        appendFileSync(file, written === 'whole' ? answer : answer.slice(40))
        // The SessionStart hook's attach, queued behind the bind's.
        expect(await run.attach.attachSession(row, true)).toBe(true)
        expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: read })
        expect(log.mock.calls.map(([line]) => String(line)).filter(line => line.includes('read the transcript from its end'))).toEqual([
          expect.stringContaining(`· ${written === 'whole' ? read : read + 40} bytes`), expect.stringContaining(`· ${read} bytes`)])
        // History ends at the prompt: its turn is open, and nothing after it was folded.
        expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith(row.sessionId, [expect.objectContaining({ type: 'turn_started' })], { resumed: true })
        expect(usage).not.toHaveBeenCalled()
        await watcher.pollSession(row.sessionId)
        expect(usage).toHaveBeenCalledExactlyOnceWith(row)
        // A live line: the answer has no time and Claude's transcript never marks its own end, so only the closed turn goes on.
        expect(emit).toHaveBeenCalledExactlyOnceWith(row.sessionId, expect.arrayContaining([expect.objectContaining({ type: 'turn_ended' })]),
          { at: undefined, over: undefined, turn: expect.objectContaining({ turnOpen: false }) })
        expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
      } finally { await watcher.stop() }
    })

    it('starts the tail at the new end of a transcript rewritten shorter since', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup()
      const file = transcript([CLAUDE_PROMPT, ANSWER]), row = session('claude', file)
      supersede(run)
      await run.attach.attachSession(row)
      writeFileSync(file, JSON.stringify(CLAUDE_PROMPT) + '\n')
      expect(await run.attach.attachSession(row, true)).toBe(true)
      expect(run.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: statSync(file).size })
      expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(true)
    })

    it('asks the engine worker to read only that far when its candidate was superseded at install', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      expect(await p.attach.attachSession(s)).toBe(true)
      expect(p.remote.retry).toHaveBeenCalledWith(s)
      expect(p.deps.watcher.addSession).not.toHaveBeenCalled()
      // The engine link's retry: a reset attach a second later (core/engines/liveSessions.ts `retry`).
      expect(await p.attach.attachSession(s, true)).toBe(true)
      expect(p.remote.prepare).toHaveBeenLastCalledWith(s, { live: false, end: 20 }, expect.any(Function), undefined)
      expect(p.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: s.sessionId }), { fromOffset: 20 })
      expect(p.normalizers.liveParsers.get(s.sessionId)).toBe(p.handle)
    })

    it('uses what it remembered once: the attach after a tail is installed reads to the end again', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(20)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBeUndefined()
    })

    it('remembers a second superseded read\'s own end', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      vi.mocked(p.remote.prepare).mockResolvedValueOnce({ ...p.candidate, page: { cursor: { offset: 16 }, lastStarted: null } } as unknown as PreparedLive)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(20)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(16)
    })

    it('reads to a held tail\'s offset first, and forgets what it remembered once it takes that tail over', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      const hold: TailHold = { offset: 12, expired: false, release: vi.fn() }
      vi.mocked(p.deps.watcher.hold).mockResolvedValueOnce(hold)
      vi.mocked(p.deps.watcher.tails).mockReturnValueOnce(true)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(12)
      expect(p.deps.watcher.addSession).not.toHaveBeenCalled()
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBeUndefined()
    })

    it.each([false, true])('reads to it before a relaunch mark, unless a new engine was started on the conversation: %s', async restarted => {
      const marks = createRelaunchMarks()
      const p = remoteSetup(false, { relaunchMarks: marks }), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      marks.note(s.sessionId, 30, restarted)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(restarted ? 30 : 20)
    })

    it('forgets it with the session', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      p.attach.forget(s.sessionId)
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBeUndefined()
    })

    it('drops it for a conversation whose transcript is another file now', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      // An attach of the other file that reads nothing and installs nothing.
      vi.mocked(p.remote.prepare).mockRejectedValueOnce(new Error('ENGINE_UNAVAILABLE'))
      await p.attach.attachSession(session('claude', '/private/another'), true)
      await p.attach.attachSession(session('claude', '/private/transcript'), true)
      expect(vi.mocked(p.remote.prepare).mock.calls.map(call => call[1].end)).toEqual([undefined, undefined, undefined])
      // Neither is there: its look could not answer, and says so once, by its kind (#6088).
      expect(warn.mock.calls.map(([line]) => String(line)).filter(line => line.includes('named another way')))
        .toEqual(['[agent] claude-a named another way · could not look it up: ENOENT'])
    })

    // The restart's attach read it through an account's linked `sessions` folder; the hook's names its real path (#6088).
    it('keeps it for the same file named another way (#6088)', async () => {
      const dir = mkdtempSync(join(tmpdir(), 'core-attach-'))
      dirs.push(dir)
      mkdirSync(join(dir, 'default', 'sessions'), { recursive: true })
      mkdirSync(join(dir, 'account'))
      symlinkSync(join(dir, 'default', 'sessions'), join(dir, 'account', 'sessions'), process.platform === 'win32' ? 'junction' : 'dir')
      writeFileSync(join(dir, 'default', 'sessions', 'rollout.jsonl'), '')
      const p = remoteSetup()
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(session('claude', join(dir, 'account', 'sessions', 'rollout.jsonl')))
      await p.attach.attachSession(session('claude', join(dir, 'default', 'sessions', 'rollout.jsonl')), true)
      expect(askedEnd(p)).toBe(20)
      // Each an attach's hold: the look at the remembered read is not the attach's one look at the tail, its hold's.
      expect(vi.mocked(p.deps.watcher.hold).mock.calls.map(call => call[3])).toEqual([true, true])
    })

    it('drops it for a conversation that names no transcript now', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s)
      await p.attach.attachSession(session('claude', undefined, { transcriptPath: null }), true)
      await p.attach.attachSession(session('claude', '/private/transcript'), true)
      expect(vi.mocked(p.remote.prepare).mock.calls.map(call => call[1].end)).toEqual([undefined, undefined, undefined])
    })

    it('remembers nothing for a tail the session already has or held, a session with no transcript, or an interpretation recovery', async () => {
      const tailed = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(tailed.remote.install).mockReturnValueOnce(false)
      vi.mocked(tailed.deps.watcher.tails).mockReturnValueOnce(true)
      await tailed.attach.attachSession(s)
      await tailed.attach.attachSession(s, true)
      expect(askedEnd(tailed)).toBeUndefined()
      // A tail it held, gone by the time its candidate was refused: where delivery stopped is not where this read did.
      const gone = remoteSetup()
      vi.mocked(gone.remote.install).mockReturnValueOnce(false)
      vi.mocked(gone.deps.watcher.hold).mockResolvedValueOnce({ offset: 12, expired: false, release: vi.fn() })
      await gone.attach.attachSession(s, true)
      await gone.attach.attachSession(s, true)
      expect(askedEnd(gone)).toBeUndefined()
      const pathless = remoteSetup(), unannounced = session('claude')
      vi.mocked(pathless.remote.install).mockReturnValueOnce(false)
      await pathless.attach.attachSession(unannounced)
      await pathless.attach.attachSession(unannounced, true)
      expect(askedEnd(pathless)).toBeUndefined()
      const recovery = remoteSetup(), held = session('claude', '/private/transcript', { evidenceRevision: 2, interpretationHold: 'pending' })
      vi.mocked(recovery.remote.install).mockReturnValueOnce(false)
      await recovery.attach.attachSession(held)
      expect(held.interpretationHold).toContain('superseded while reading')
      vi.mocked(recovery.remote.prepare).mockClear()
      await recovery.attach.attachSession(held)
      expect(askedEnd(recovery)).toBeUndefined()
      recovery.attach.forget(held.sessionId)
    })

    it('forgets it when an attach only makes sure the tail runs', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      // A parser from before its transcript was announced, and no tail yet.
      p.normalizers.liveParsers.set(s.sessionId, { ...p.handle })
      vi.mocked(p.remote.install).mockReturnValueOnce(false)
      await p.attach.attachSession(s, true)
      await p.attach.attachSession(s)
      expect(p.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: s.sessionId }), { fromStart: false })
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBeUndefined()
    })

    it('remembers where a read stopped whose runtime profile could not be read afterwards', async () => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup()
      const file = transcript([CLAUDE_PROMPT]), row = session('claude', file), read = statSync(file).size
      vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile, config: unreadable })
      expect(await run.attach.attachSession(row)).toBe(true)
      expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
      appendFileSync(file, JSON.stringify(ANSWER) + '\n')
      expect(await run.attach.attachSession(row, true)).toBe(true)
      expect(run.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: read })
    })

    it('remembers where the engine worker read to when the runtime profile could not be read afterwards', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(p.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...p.profile, config: unreadable })
      expect(await p.attach.attachSession(s)).toBe(true)
      expect(p.remote.discard).toHaveBeenCalledExactlyOnceWith(p.candidate)
      expect(p.remote.retry).toHaveBeenCalledExactlyOnceWith(s)
      expect(p.deps.watcher.addSession).not.toHaveBeenCalled()
      await p.attach.attachSession(s, true)
      expect(askedEnd(p)).toBe(20)
    })

    it('remembers nothing of an engine worker that could not be reached, or of a failed profile read that held a tail or was a recovery', async () => {
      const unreached = remoteSetup(), s = session('claude', '/private/transcript')
      vi.mocked(unreached.remote.prepare).mockRejectedValueOnce(new Error('ENGINE_UNAVAILABLE'))
      expect(await unreached.attach.attachSession(s)).toBe(true)
      expect(unreached.remote.discard).not.toHaveBeenCalled()
      await unreached.attach.attachSession(s, true)
      expect(askedEnd(unreached)).toBeUndefined()
      const held = remoteSetup()
      vi.mocked(held.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...held.profile, config: unreadable })
      vi.mocked(held.deps.watcher.hold).mockResolvedValueOnce({ offset: 12, expired: false, release: vi.fn() })
      await held.attach.attachSession(s, true)
      await held.attach.attachSession(s, true)
      expect(askedEnd(held)).toBeUndefined()
      const recovery = remoteSetup(), pending = session('claude', '/private/transcript', { evidenceRevision: 2, interpretationHold: 'pending' })
      vi.mocked(recovery.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...recovery.profile, config: unreadable })
      await recovery.attach.attachSession(pending)
      await recovery.attach.attachSession(pending)
      expect(askedEnd(recovery)).toBeUndefined()
      recovery.attach.forget(pending.sessionId)
      // Inline, a tail it held: the hold's offset is where delivery stopped, and the tail goes on from there.
      const inline = setup(), file = transcript([CLAUDE_PROMPT]), row = session('claude', file)
      vi.mocked(inline.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...inline.profile, config: unreadable })
      vi.mocked(inline.deps.watcher.hold).mockResolvedValueOnce({ offset: statSync(file).size, expired: false, release: vi.fn() })
      await inline.attach.attachSession(row, true)
      appendFileSync(file, JSON.stringify(ANSWER) + '\n')
      await inline.attach.attachSession(row, true)
      expect(inline.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: statSync(file).size })
    })

    // A session forgotten and registered again under the same id inherits nothing of its earlier binding
    // (agents/forget.ts). An attach still reading its profile when the session was forgotten is no longer the
    // binding's: where it read to is not where the next binding's history ends, and nothing is left to try again.
    /** A profile whose config is read until the test says it cannot be. */
    const pendingConfig = (run: ReturnType<typeof setup>) => {
      const read: { fail?: (error: Error) => void } = {}
      vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile,
        config: () => new Promise<void>((_, reject) => { read.fail = reject }) })
      return async (during: () => void): Promise<void> => {
        do await new Promise(resolve => setImmediate(resolve)); while (!read.fail)
        during()
        read.fail(new Error('unreadable'))
      }
    }

    it('remembers nothing, and tries nothing again, for a read whose session was forgotten while its profile was read', async () => {
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup(), file = transcript([CLAUDE_PROMPT]), row = session('claude', file)
      const fail = pendingConfig(run)
      const first = run.attach.attachSession(row)
      await fail(() => run.attach.forget(row.sessionId))
      await first
      expect(vi.getTimerCount()).toBe(0)
      // The same conversation bound again: its first attach folds the whole file, as any first attach does.
      appendFileSync(file, JSON.stringify(ANSWER) + '\n')
      expect(await run.attach.attachSession(row)).toBe(true)
      expect(run.deps.watcher.addSession).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: statSync(file).size })
    })

    it('remembers nothing of an engine worker\'s read whose session was forgotten while its profile was read', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      const fail = pendingConfig(p)
      const first = p.attach.attachSession(s)
      await fail(() => p.attach.forget(s.sessionId))
      await first
      expect(p.remote.discard).toHaveBeenCalledExactlyOnceWith(p.candidate)
      await p.attach.attachSession(s)
      expect(askedEnd(p)).toBeUndefined()
    })

    it('remembers 256 reads at most: one more starts over', async () => {
      const p = remoteSetup()
      vi.mocked(p.remote.install).mockReturnValue(false)
      const rows = Array.from({ length: 257 }, (_, at) => session('claude', '/private/transcript', { agentId: `agent-${at}`, sessionId: `session-${at}` }))
      for (const row of rows) await p.attach.attachSession(row)
      vi.mocked(p.remote.install).mockReturnValue(true)
      await p.attach.attachSession(rows[0]!, true)
      expect(askedEnd(p)).toBeUndefined()
      await p.attach.attachSession(rows[256]!, true)
      expect(askedEnd(p)).toBe(20)
    })

    // Without an engine worker nothing asked again: in both runs only the SessionStart hook's attach, which happened to
    // follow, gave the agent a stream at all. The worker's path has its link's retry (core/engines/liveSessions.ts).
    describe('inline, it is attached again', () => {
      const fakeTimers = () => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      /** Lets a real read finish while the fake clock stands still. */
      const until = async (done: () => boolean): Promise<void> => { do await new Promise(resolve => setImmediate(resolve)); while (!done()) }
      const reads = (run: ReturnType<typeof setup>) => vi.mocked(run.deps.runtimeProfiles.beginHydrate).mock.calls.length
      /** The session has been read this many times, and no attach is still running. */
      const read = (run: ReturnType<typeof setup>, times: number) => until(() => reads(run) === times && !run.attach.attaches.attaching().length)
      const quiet = () => { vi.spyOn(console, 'log').mockImplementation(() => {}); return vi.spyOn(console, 'warn').mockImplementation(() => {}) }

      it('a second later, to where its read stopped: a line written meanwhile is delivered live', async () => {
        fakeTimers(); quiet()
        const watcher = new Watcher(), add = vi.spyOn(watcher, 'addSession')
        const run = setup({ watcher })
        const file = transcript([CLAUDE_PROMPT]), row = session('claude', file), end = statSync(file).size
        const emit = vi.fn(), usage = vi.fn()
        createIngest({ liveFor, has: () => true, bySession: () => row, device: () => undefined,
          runtimeProfiles: { ingest: vi.fn(), evidence: vi.fn() }, tokenUsage: { changed: usage }, normalizers: run.normalizers,
          announceTurnAborted: vi.fn(), setIdentityHold: vi.fn(), announceSession: vi.fn(), emit, attachSession: run.attach.attachSession }).wireWatcher(watcher)
        try {
          supersede(run)
          expect(await run.attach.attachSession(row)).toBe(true)
          appendFileSync(file, JSON.stringify(ANSWER) + '\n')
          expect(vi.getTimerCount()).toBe(1)
          await vi.advanceTimersByTimeAsync(999)
          expect(reads(run)).toBe(1)
          await vi.advanceTimersByTimeAsync(1)
          await read(run, 2)
          expect(add).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: row.sessionId }), { fromOffset: end })
          await watcher.pollSession(row.sessionId)
          expect(usage).toHaveBeenCalledExactlyOnceWith(row)
          expect(emit).toHaveBeenCalledExactlyOnceWith(row.sessionId, expect.arrayContaining([expect.objectContaining({ type: 'turn_ended' })]),
            { at: undefined, over: undefined, turn: expect.objectContaining({ turnOpen: false }) })
        } finally { await watcher.stop() }
      })

      it('with the replay flags of the attach it follows: a first turn born after its agent is replayed, once', async () => {
        fakeTimers(); quiet()
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
        supersede(run)
        await run.attach.attachSession(row, false, false, true)
        expect(run.deps.emit).not.toHaveBeenCalled()
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1_000)
        await read(run, 2)
        expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith(row.sessionId, [expect.objectContaining({ type: 'turn_started' })], { over: true })
        expect(run.attach.replayedFirstTurn.has(row.sessionId)).toBe(true)
      })

      it('five times at most, 1, 2, 4, 8 and 16 seconds apart, says so once, and starts over with the next attach', async () => {
        fakeTimers()
        const warn = quiet()
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
        vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, commitWith: () => false })
        const gaveUp = () => warn.mock.calls.filter(([line]) => line === '[agent] claude-a transcript not tailed · its attach was superseded 5 times')
        await run.attach.attachSession(row)
        for (const [retry, wait] of [1_000, 2_000, 4_000, 8_000, 16_000].entries()) {
          expect(gaveUp()).toHaveLength(0)
          expect(vi.getTimerCount()).toBe(1)
          await vi.advanceTimersByTimeAsync(wait - 1)
          expect(reads(run)).toBe(retry + 1)
          await vi.advanceTimersByTimeAsync(1)
          await read(run, retry + 2)
        }
        expect(gaveUp()).toHaveLength(1)
        expect(vi.getTimerCount()).toBe(0)
        // A hook's attach, or the reconcile's, superseded in its turn: the count starts again.
        await run.attach.attachSession(row)
        expect(reads(run)).toBe(7)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1_000)
        await read(run, 8)
        expect(gaveUp()).toHaveLength(1)
        run.attach.forget(row.sessionId)
        expect(vi.getTimerCount()).toBe(0)
      })

      it('one at a time for a session, and it joins an attach already reading', async () => {
        fakeTimers(); quiet()
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
        supersede(run); supersede(run)
        await run.attach.attachSession(row)
        // A hook's reset, superseded as well: the retry already waiting is the session's one.
        await run.attach.attachSession(row, true)
        expect(vi.getTimerCount()).toBe(1)
        let finish!: () => void
        vi.mocked(run.deps.terminalGone).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(false) }))
        const hooked = run.attach.attachSession(row)
        await vi.advanceTimersByTimeAsync(1_000)
        finish()
        expect(await hooked).toBe(true)
        await read(run, 3)
        expect(run.deps.watcher.addSession).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      })

      it.each(['tailed', 'rebound', 'forgotten'] as const)('never once the session is %s', async change => {
        fakeTimers(); quiet()
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
        supersede(run)
        await run.attach.attachSession(row)
        if (change === 'tailed') vi.mocked(run.deps.watcher.tails).mockReturnValue(true)
        if (change === 'rebound') bindings.set(row.agentId, { ...row, boundAt: 2 })
        if (change === 'forgotten') run.attach.forget(row.sessionId)
        expect(vi.getTimerCount()).toBe(change === 'forgotten' ? 0 : 1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(run.deps.terminalGone).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
      })

      // The count is the binding's whose attach was superseded. Kept for the next binding, its first superseded attach
      // waited two seconds, or after a fifth retry that found the session bound anew, gave up without trying at all.
      it('counts from one second again for the session bound anew while its retry waited', async () => {
        fakeTimers(); quiet()
        const run = setup(), file = transcript([CLAUDE_PROMPT]), row = session('claude', file)
        vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, commitWith: () => false })
        await run.attach.attachSession(row)
        const rebound = session('claude', file, { boundAt: 2 })
        await vi.advanceTimersByTimeAsync(1_000)
        expect(reads(run)).toBe(1)
        // The new binding's attach, superseded in its turn.
        await run.attach.attachSession(rebound)
        await vi.advanceTimersByTimeAsync(1_000)
        await until(() => !run.attach.attaches.attaching().length)
        expect(reads(run)).toBe(3)
        run.attach.forget(row.sessionId)
      })

      // The retry waiting was the earlier binding's: it finds the session bound anew and tries nothing, so the new
      // binding's superseded attach, which found one waiting and started none, was never tried again.
      it('tries again the attach of the session bound anew, superseded while the earlier binding\'s retry waited', async () => {
        fakeTimers(); quiet()
        const run = setup(), file = transcript([CLAUDE_PROMPT]), row = session('claude', file)
        vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, commitWith: () => false })
        await run.attach.attachSession(row)
        await run.attach.attachSession(session('claude', file, { boundAt: 2 }))
        expect(reads(run)).toBe(2)
        expect(vi.getTimerCount()).toBe(1)
        await vi.advanceTimersByTimeAsync(1_000)
        await until(() => !run.attach.attaches.attaching().length)
        expect(reads(run)).toBe(3)
        expect(vi.getTimerCount()).toBe(1)
        run.attach.forget(row.sessionId)
      })

      it('counts from one second again once a tail was installed, and waits no more once an attach made sure the tail runs', async () => {
        fakeTimers(); quiet()
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT])), add = vi.mocked(run.deps.watcher.addSession)
        supersede(run)
        await run.attach.attachSession(row)
        expect(vi.getTimerCount()).toBe(1)
        // The hook's attach installs the tail before the retry is due.
        await run.attach.attachSession(row, true)
        expect(add).toHaveBeenCalledOnce()
        expect(vi.getTimerCount()).toBe(0)
        // Later a reset is superseded with that tail gone. Its retry is one second away, not two; the session has its
        // parser, so the retry only makes sure the tail runs.
        supersede(run)
        await run.attach.attachSession(row, true)
        await vi.advanceTimersByTimeAsync(1_000)
        expect(vi.getTimerCount()).toBe(0)
        await until(() => add.mock.calls.length === 2)
        expect(add).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: row.sessionId }), { fromStart: false })
        expect(reads(run)).toBe(3)
        // Superseded once more, and a hook's attach makes sure the tail runs before the retry is due.
        supersede(run)
        await run.attach.attachSession(row, true)
        expect(vi.getTimerCount()).toBe(1)
        await run.attach.attachSession(row)
        expect(add).toHaveBeenCalledTimes(3)
        expect(vi.getTimerCount()).toBe(0)
      })

      it('never for an engine worker\'s attach, a tail it held, or an interpretation recovery', async () => {
        fakeTimers(); quiet()
        const worker = remoteSetup(), s = session('claude', '/private/transcript')
        vi.mocked(worker.remote.install).mockReturnValueOnce(false)
        await worker.attach.attachSession(s)
        expect(vi.getTimerCount()).toBe(0)
        const held = setup(), tailed = session('claude', transcript([CLAUDE_PROMPT]), { agentId: 'held', sessionId: 'held-s' })
        supersede(held)
        vi.mocked(held.deps.watcher.hold).mockResolvedValueOnce({ offset: 1_000_000, expired: false, release: vi.fn() })
        await held.attach.attachSession(tailed, true)
        expect(vi.getTimerCount()).toBe(0)
        const recovery = setup(), pending = session('claude', transcript([]), { agentId: 'recovery', sessionId: 'recovery-s', evidenceRevision: 2, interpretationHold: 'pending' })
        vi.mocked(recovery.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...recovery.profile, commitWith: () => false })
        await recovery.attach.attachSession(pending)
        expect(pending.interpretationHold).toContain('superseded during watcher installation')
        // The recovery's own retry, one per conversation, and no other.
        expect(vi.getTimerCount()).toBe(1)
        recovery.attach.forget(pending.sessionId)
        expect(vi.getTimerCount()).toBe(0)
      })

      it.each([[new Error('probe failed'), 'Error'], ['probe failed', 'string']])('says when it fails: %s', async (error, kind) => {
        fakeTimers(); quiet()
        const log = vi.spyOn(console, 'error').mockImplementation(() => {})
        const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
        supersede(run)
        await run.attach.attachSession(row)
        expect(vi.getTimerCount()).toBe(1)
        vi.mocked(run.deps.terminalGone).mockRejectedValueOnce(error)
        await vi.advanceTimersByTimeAsync(1_000)
        await until(() => log.mock.calls.length > 0)
        expect(log.mock.calls).toEqual([[`[agent] claude-a attach retry failed: ${kind}`]])
        expect(vi.getTimerCount()).toBe(0)
      })
    })
  })

  // Codex 0.177.4 names a resumed rollout by its real path: after a switch into an account Harness made, whose `sessions`
  // links to System default's, the restart follows `<account>/sessions/…` and the SessionStart hook names System default's
  // (measured 2026-12-24). A turn that ended between the two attaches was folded as history by the hook's, and its tail
  // replaced: the turn was never told live (#6088).
  describe('a transcript its hook names another way (#6088)', () => {
    const turn = (engine: 'codex' | 'claude', prompt: string, n: number): unknown[] => engine === 'codex'
      ? [{ events: [started(prompt)], open: true }, { events: [{ type: 'turn_ended', payload: {} }], close: true }]
      : [{ type: 'user', message: { role: 'user', content: prompt }, uuid: `u${n}` },
        { type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' }, uuid: `a${n}` }]
    const write = (file: string, lines: unknown[]): void => appendFileSync(file, lines.map((line) => `${JSON.stringify(line)}\n`).join(''))
    /** A conversation's folder and an account's link to it, with the transcript's history by its real path. */
    const folders = (engine: 'codex' | 'claude') => {
      const dir = mkdtempSync(join(tmpdir(), 'core-attach-'))
      dirs.push(dir)
      const real = join(dir, 'default', 'sessions')
      mkdirSync(real, { recursive: true })
      mkdirSync(join(dir, 'account'))
      symlinkSync(real, join(dir, 'account', 'sessions'), process.platform === 'win32' ? 'junction' : 'dir')
      const byRealPath = join(real, 'rollout.jsonl')
      write(byRealPath, turn(engine, 'first', 1))
      return { dir, byLink: join(dir, 'account', 'sessions', 'rollout.jsonl'), byRealPath }
    }
    /** The restart's attach on [restarted], the next turn written and left unread, then the hook's reset attach on [hooked]. */
    const restartThenHook = async (engine: 'codex' | 'claude', restarted: string, hooked: string, written: string) => {
      const log = vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const watcher = new Watcher(), run = setup({ watcher }), emit = vi.fn()
      const row = session(engine, restarted)
      createIngest({ liveFor, has: () => true, bySession: () => bindings.get(row.agentId), device: () => undefined,
        runtimeProfiles: { ingest: vi.fn(), evidence: vi.fn() }, tokenUsage: { changed: vi.fn() }, normalizers: run.normalizers,
        announceTurnAborted: vi.fn(), setIdentityHold: vi.fn(), announceSession: vi.fn(), emit, attachSession: run.attach.attachSession }).wireWatcher(watcher)
      try {
        expect(await run.attach.attachSession(row)).toBe(true)
        write(written, turn(engine, 'and now?', 2))
        // The registry took the hook's path for the same conversation: SessionStart attaches it again (agents/bind.ts).
        const bound = session(engine, hooked)
        expect(await run.attach.attachSession(bound, true)).toBe(true)
        await watcher.pollSession(bound.sessionId)
        const events = (calls: unknown[][]) => calls.flatMap(([, events]) => events as Array<{ type: string; payload?: { userMessage?: string } }>)
        return {
          live: events(emit.mock.calls), attached: events(vi.mocked(run.deps.emit).mock.calls),
          tails: log.mock.calls.filter(([line]) => /^\[watcher\] tail /.test(String(line))).length,
          // Whether the session's tail is the file by the hook's path, and by the restart's.
          tailed: [watcher.tails(bound.sessionId, hooked), watcher.tails(bound.sessionId, restarted)],
        }
      } finally { await watcher.stop() }
    }
    const asked = (prompt: string) => expect.objectContaining({ type: 'turn_started', payload: expect.objectContaining({ userMessage: prompt }) })

    it.each(['codex', 'claude'] as const)("%s: a turn that ended before the hook's attach is told live, once", async (engine) => {
      const { byLink, byRealPath } = folders(engine)
      const run = await restartThenHook(engine, byLink, byRealPath, byRealPath)
      expect(run.live.filter((event) => event.type === 'turn_started')).toEqual([asked('and now?')])
      expect(run.live.filter((event) => event.type === 'turn_ended')).toHaveLength(1)
      expect(run.attached).not.toContainEqual(asked('and now?'))
      expect(run.tails).toBe(1)
      expect(run.tailed).toEqual([true, true])
    })

    // A third spelling's attach came between: its hold could not look, its profile could not be read, and its read was
    // remembered while the tail delivered on. The look at that remembered read is not the hold's: the hook's hold still
    // looks, takes the tail over, and nothing the tail delivered is delivered again.
    it("a remembered read's look leaves the hold its own: the tail is held and no line is told twice", async () => {
      const { dir, byLink, byRealPath } = folders('codex')
      symlinkSync(join(dir, 'default', 'sessions'), join(dir, 'other'), process.platform === 'win32' ? 'junction' : 'dir')
      const byOther = join(dir, 'other', 'rollout.jsonl')
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const watcher = new Watcher(), run = setup({ watcher }), emit = vi.fn(), hold = vi.spyOn(watcher, 'hold')
      const row = session('codex', byLink)
      createIngest({ liveFor, has: () => true, bySession: () => bindings.get(row.agentId), device: () => undefined,
        runtimeProfiles: { ingest: vi.fn(), evidence: vi.fn() }, tokenUsage: { changed: vi.fn() }, normalizers: run.normalizers,
        announceTurnAborted: vi.fn(), setIdentityHold: vi.fn(), announceSession: vi.fn(), emit, attachSession: run.attach.attachSession }).wireWatcher(watcher)
      const told = () => emit.mock.calls.flatMap(([, events]) => events as Array<{ type: string }>).filter((event) => event.type === 'turn_started')
      try {
        expect(await run.attach.attachSession(row)).toBe(true)
        vi.mocked(transcriptRealpath).mockRejectedValueOnce(Object.assign(new Error('denied'), { code: 'EACCES' }))
        vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile, config: async () => { throw new Error('unreadable') } } as never)
        expect(await run.attach.attachSession(session('codex', byOther), true)).toBe(true)
        write(byRealPath, turn('codex', 'and now?', 2))
        await watcher.pollSession(row.sessionId)
        expect(told()).toEqual([asked('and now?')])
        const bound = session('codex', byRealPath)
        expect(await run.attach.attachSession(bound, true)).toBe(true)
        await watcher.pollSession(bound.sessionId)
        expect(await hold.mock.results.at(-1)!.value).not.toBeNull()
        expect(told()).toEqual([asked('and now?')])
      } finally { await watcher.stop() }
    })

    it('a hook naming another file is another conversation, as today', async () => {
      const { dir, byLink, byRealPath } = folders('codex')
      // A copy in another home: the same name, its own file.
      const copy = join(dir, 'other', 'sessions', 'rollout.jsonl')
      mkdirSync(join(dir, 'other', 'sessions'), { recursive: true })
      writeFileSync(copy, readFileSync(byRealPath))
      const run = await restartThenHook('codex', byLink, copy, copy)
      expect(run.tails).toBe(2)
      expect(run.tailed).toEqual([true, false])
      expect(run.live).not.toContainEqual(asked('and now?'))
    })
  })

  // An agent's usage is first read when its row is first listed, and again only when a line is delivered live
  // (ingest.ts). A line already in the transcript when the attach reads it is folded as history, so the usage stayed
  // as it was read before that line: unset, for good, in e2e/usageProcess.e2e.ts, "explicit inline usage follows the
  // same aggregate boundary", 6 runs of 6 on a loaded Mac (2026-11-15), where a session's first read came after the
  // test's write.
  describe('reading the usage again after it folded a transcript', () => {
    const asked = (run: { deps: AttachDeps }) => vi.mocked(run.deps.tokenUsage.changed)

    it.each(['claude', 'pi'] as const)('asks once for each attach that folded what a %s transcript held, and never for one that only makes sure the tail runs', async engine => {
      const run = setup(), row = session(engine, transcript([engine === 'claude' ? CLAUDE_PROMPT : { events: [started()], open: true }]))
      expect(await run.attach.attachSession(row)).toBe(true)
      expect(asked(run)).toHaveBeenCalledExactlyOnceWith(row)
      // The session has its normalizer now: this attach folds nothing.
      expect(await run.attach.attachSession(row)).toBe(true)
      expect(run.deps.watcher.addSession).toHaveBeenLastCalledWith(expect.objectContaining({ sessionId: row.sessionId }), { fromStart: false, ...(engine === 'pi' ? { stamp: expect.any(Function), current: expect.any(Function) } : {}) })
      expect(asked(run)).toHaveBeenCalledOnce()
      // A reset folds the transcript again.
      expect(await run.attach.attachSession(row, true)).toBe(true)
      expect(asked(run)).toHaveBeenCalledTimes(2)
    })

    it('asks once for an attach whose engine worker read content, and not for one whose worker read none', async () => {
      const p = remoteSetup(), s = session('claude', '/private/transcript')
      expect(await p.attach.attachSession(s)).toBe(true)
      expect(asked(p)).toHaveBeenCalledExactlyOnceWith(s)
      const none = remoteSetup()
      vi.mocked(none.remote.prepare).mockResolvedValueOnce({ ...none.candidate, records: 0, content: false } as PreparedLive)
      expect(await none.attach.attachSession(s, true)).toBe(true)
      expect(none.normalizers.liveParsers.get(s.sessionId)).toBe(none.handle)
      expect(asked(none)).not.toHaveBeenCalled()
    })

    it('does not ask for an attach that folded nothing: an empty transcript, even one replayed as a first turn, no transcript, or a store', async () => {
      const run = setup(), empty = session('claude', transcript([]))
      expect(await run.attach.attachSession(empty, false, false, true)).toBe(true)
      expect(run.attach.replayedFirstTurn.has(empty.sessionId)).toBe(true)
      expect(await run.attach.attachSession(session('pi'))).toBe(true)
      expect(await run.attach.attachSession(session('opencode'))).toBe(true)
      expect(run.normalizers.hasState('opencode-s')).toBe(true)
      expect(asked(run)).not.toHaveBeenCalled()
    })

    it.each(['a pane that is gone', 'a read that was superseded', 'a binding that changed while its tail was started'] as const)('does not ask for an attach that returns early: %s', async early => {
      vi.spyOn(console, 'log').mockImplementation(() => {})
      vi.spyOn(console, 'warn').mockImplementation(() => {})
      const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
      if (early === 'a pane that is gone') vi.mocked(run.deps.terminalGone).mockResolvedValueOnce(true)
      if (early === 'a read that was superseded') vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile, commitWith: () => false })
      // The transcript was folded and its parser installed by then: the attach is no longer the binding's, and says nothing for it.
      if (early === 'a binding that changed while its tail was started') vi.mocked(run.deps.watcher.addSession).mockImplementationOnce(async () => { bindings.set(row.agentId, { ...row, boundAt: 2 }) })
      expect(await run.attach.attachSession(row)).toBe(early === 'a read that was superseded')
      expect(asked(run)).not.toHaveBeenCalled()
      run.attach.forget(row.sessionId)
    })
  })
})


it.each(['terminal', 'config', 'worker'] as const)('discards a deferred %s result across a full same-path native hold/recovery', async phase => {
  const run = phase === 'worker' ? remoteSetup(true) : setup()
  const row = session('claude', transcript([CLAUDE_PROMPT]))
  let finish!: () => void
  const wait = new Promise<void>(resolve => { finish = resolve })
  const entered = vi.fn()
  if (phase === 'terminal') vi.mocked(run.deps.terminalGone).mockImplementationOnce(async () => { entered(); await wait; return false })
  else if (phase === 'config') vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { entered(); await wait; return false })
  else {
    const remote = (run as ReturnType<typeof remoteSetup>).remote
    const prepare = vi.mocked(remote.prepare).getMockImplementation()!
    vi.mocked(remote.prepare).mockImplementationOnce(async (...args) => { const value = await prepare(...args); entered(); await wait; return value })
  }
  const pending = run.attach.attachSession(row)
  await vi.waitFor(() => expect(entered).toHaveBeenCalled())
  row.identityHold = 'incomplete'; row.evidenceRevision = 1
  delete row.identityHold; row.evidenceRevision = 2; row.interpretationHold = 'replacement pending'
  finish(); expect(await pending).toBe(true)
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.normalizers.hasState(row.sessionId)).toBe(false)
  run.attach.forget(row.sessionId)
})

it.each(['config', 'watcher'] as const)('holds real watcher ingestion through deferred and failed replacement %s, then retries without another event', async phase => {
  const watcher = new Watcher()
  const run = setup({ watcher })
  const file = transcript([]), row = session('claude', file)
  const emit = vi.fn(), ingestProfile = vi.fn(), token = vi.fn()
  const ingest = createIngest({ liveFor, has: () => true, bySession: () => row, device: () => undefined,
    runtimeProfiles: { ingest: ingestProfile, evidence: vi.fn() }, tokenUsage: { changed: token }, normalizers: run.normalizers,
    announceTurnAborted: vi.fn(), setIdentityHold: vi.fn(), announceSession: vi.fn(), emit, attachSession: run.attach.attachSession })
  ingest.wireWatcher(watcher)
  try {
    await run.attach.attachSession(row)
    const old = run.normalizers.liveParsers.get(row.sessionId)
    row.identityHold = 'header incomplete'; row.evidenceRevision = 1
    appendFileSync(file, JSON.stringify(CLAUDE_PROMPT) + '\n')
    await watcher.pollSession(row.sessionId)
    expect(emit).not.toHaveBeenCalled(); expect(ingestProfile).not.toHaveBeenCalled()
    delete row.identityHold; row.evidenceRevision = 2; row.interpretationHold = 'replacement pending'
    const entered = vi.fn()
    let fail!: (error: Error) => void
    const pending = new Promise<void>((_resolve, reject) => { fail = reject })
    run.profile.commit.mockClear()
    if (phase === 'config') {
      vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, config: async () => { entered(); await pending } })
    } else {
      const add = watcher.addSession.bind(watcher)
      vi.spyOn(watcher, 'addSession').mockImplementationOnce(async (...args) => { await add(...args); entered(); await pending })
    }
    const attached = run.attach.attachSession(row) // ordinary caller must see the recovery obligation
    await vi.waitFor(() => expect(entered).toHaveBeenCalled())
    appendFileSync(file, JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'u2', message: { role: 'user', content: 'while installation waits' } }) + '\n')
    await watcher.pollSession(row.sessionId)
    expect(emit).not.toHaveBeenCalled(); expect(ingestProfile).not.toHaveBeenCalled(); expect(token).not.toHaveBeenCalled()
    expect(run.profile.commit).not.toHaveBeenCalled()
    expect(run.normalizers.liveParsers.get(row.sessionId)).not.toBe(old)
    fail(new Error('replacement unavailable')); expect(await attached).toBe(true)
    expect(row.interpretationHold).toContain(phase === 'config' ? 'runtime profile' : 'replacement unavailable')
    expect(run.profile.commit).not.toHaveBeenCalled()
    // On the next timer attempt the actual file is read again; stale held lines are history.
    vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue(run.profile)
    await vi.waitFor(() => expect(row.interpretationHold).toBeUndefined(), { timeout: 3_000 })
    expect(run.normalizers.liveParsers.get(row.sessionId)).not.toBe(old)
    expect(emit).not.toHaveBeenCalled()
    appendFileSync(file, JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }) + '\n')
    await watcher.pollSession(row.sessionId)
    expect(ingestProfile).toHaveBeenCalledTimes(1)
    expect(emit).toHaveBeenCalledTimes(1)
    // A completed installation gate is temporary. A later legitimate same-path restart must
    // hand the existing tail to its next parser without retaining the recovery's pane identity.
    row.tmuxPane = '%new'; row.boundAt = 99
    await run.attach.attachSession(row, true)
    appendFileSync(file, JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'after-reset' }) + '\n')
    await watcher.pollSession(row.sessionId)
    expect(ingestProfile).toHaveBeenCalledTimes(2)
    expect(emit).toHaveBeenCalledTimes(2)
  } finally { run.attach.forget(row.sessionId); await watcher.stop() }
})


it.each(['inline', 'worker'] as const)('retains the crash boundary across failed recovery installation and closes the staged %s turn', async mode => {
  const marks = createRelaunchMarks()
  const run = mode === 'worker' ? remoteSetup(true, { relaunchMarks: marks }) : setup({ relaunchMarks: marks })
  const file = transcript([CLAUDE_PROMPT]), row = session('claude', file, { evidenceRevision: 2, interpretationHold: 'replacement pending' })
  marks.note(row.sessionId, statSync(file).size, true)
  const mark = marks.read(row.sessionId)
  const commitWith = vi.fn((install: () => boolean) => install())
  vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, commitWith })
  vi.mocked(run.deps.watcher.addSession).mockRejectedValueOnce(new Error('tail unavailable'))
  await run.attach.attachSession(row)
  expect(marks.read(row.sessionId)).toBe(mark)
  expect(row.interpretationHold).toContain('tail unavailable')
  expect(commitWith).not.toHaveBeenCalled()
  expect(run.normalizers.liveParsers.get(row.sessionId)?.snapshot().identity).toMatch(/^held:/)
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(marks.read(row.sessionId)).toBeUndefined()
  if (mode === 'inline') expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
  else expect((run as ReturnType<typeof remoteSetup>).handle.closeTurn).toHaveBeenCalledWith('abandoned')
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

it('keeps a replacement obligation when the profile commit loses authority during watcher installation', async () => {
  const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  const commitWith = vi.fn(() => false)
  vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValue({ ...run.profile, commitWith })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(row.interpretationHold).toContain('superseded during watcher installation')
  expect(run.normalizers.liveParsers.get(row.sessionId)?.snapshot().identity).toMatch(/^held:/)
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

it.each([new Error('tail read failed'), 'tail read failed'])('contains a failed post-recovery drain: %s', async error => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const run = setup(), row = session('claude', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  vi.mocked(run.deps.watcher.pollSession).mockRejectedValueOnce(error)
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(warn).toHaveBeenCalledWith(expect.stringContaining('recovered tail read failed'))
  run.attach.forget(row.sessionId)
})

it.each(['queued', 'detaching', 'rejected', 'non-error', 'retry-stale'] as const)('fences recovery while %s and does not retire its binding', async phase => {
  const run = setup(), row = session('claude', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  let first: Promise<boolean> | undefined
  if (phase === 'queued') {
    const other = session('claude', row.transcriptPath!, { agentId: row.agentId, sessionId: row.sessionId, evidenceRevision: 2 })
    bindings.set(row.agentId, row)
    delete row.interpretationHold
    vi.mocked(run.deps.terminalGone).mockImplementationOnce(async () => { await waiting; return false })
    first = run.attach.attachSession(other)
    row.interpretationHold = 'pending'
  } else if (phase === 'detaching') vi.mocked(run.deps.watcher.removeSession).mockImplementationOnce(async () => { await waiting })
  else vi.mocked(run.deps.watcher.removeSession).mockImplementationOnce(async () => {
    if (phase === 'rejected') row.evidenceRevision = row.evidenceRevision! + 1
    throw phase === 'non-error' ? 'detachment failed' : new Error('detachment failed')
  })
  const pending = run.attach.attachSession(row)
  if (phase === 'queued' || phase === 'detaching') { row.evidenceRevision = row.evidenceRevision! + 1; finish() }
  await first; await pending
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.deps.emit).not.toHaveBeenCalled()
  if (phase === 'retry-stale') {
    row.evidenceRevision = row.evidenceRevision! + 1
    await new Promise(resolve => setTimeout(resolve, 1_100))
    expect(run.deps.watcher.removeSession).toHaveBeenCalledOnce()
  }
  run.attach.forget(row.sessionId)
})


it.each(['inline', 'worker'] as const)('preserves eager cancel while the %s recovery parser is staged', async mode => {
  const run = mode === 'worker' ? remoteSetup(true) : setup()
  const row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  if (mode === 'worker') (run as ReturnType<typeof remoteSetup>).candidate.page.cursor.offset = statSync(row.transcriptPath!).size
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  vi.mocked(run.deps.watcher.addSession).mockImplementationOnce(async () => { await waiting })
  const pending = run.attach.attachSession(row)
  await vi.waitFor(() => expect(run.deps.watcher.addSession).toHaveBeenCalledOnce())
  const cancel = createCancel({ resolve: () => row, normalizers: run.normalizers,
    input: { cancel: vi.fn(stopOver), cancelConfirmed: vi.fn(stopOver) },
    device: () => undefined, stopHeartbeat: vi.fn(), questionWatcher: { stop: vi.fn(), linger: vi.fn() }, mirror: { cancel: vi.fn() },
    turnActivity: { observe: vi.fn() }, turnStartedAt: new Map(), tell: vi.fn(), drain: async () => {}, emit: run.deps.emit,
  })
  await cancel(row.agentId)
  finish(); await pending
  expect(row.interpretationHold).toContain('turn control changed')
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  if (mode === 'inline') expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
  else expect((run as ReturnType<typeof remoteSetup>).remote.prepare).toHaveBeenLastCalledWith(
    expect.anything(), expect.objectContaining({ closes: [expect.objectContaining({ reason: 'cancel' })] }), expect.anything(), undefined)
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

it('coalesces a queued recovery after the first replacement completes', async () => {
  const run = setup(), row = session('claude', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  let finish!: () => void
  const waiting = new Promise<void>(resolve => { finish = resolve })
  vi.mocked(run.deps.terminalGone).mockImplementationOnce(async () => { await waiting; return false }).mockRejectedValueOnce(new Error('must not run a second read'))
  const first = run.attach.attachSession(row), second = run.attach.attachSession(row)
  finish(); expect(await first).toBe(true); expect(await second).toBe(true)
  expect(run.deps.terminalGone).toHaveBeenCalledOnce()
  expect(run.deps.watcher.removeSession).toHaveBeenCalledOnce()
  expect(row.interpretationHold).toBeUndefined()
  expect(run.normalizers.hasState(row.sessionId)).toBe(true)
  run.attach.forget(row.sessionId)
})

it('retries a still-current recovery after its pane route moves without another hook', async () => {
  const run = setup(), row = session('claude', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  vi.mocked(run.deps.watcher.addSession).mockImplementationOnce(async () => { row.tmuxPane = '%moved' })
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeTruthy()
  await vi.waitFor(() => expect(row.interpretationHold).toBeUndefined(), { timeout: 3_000 })
  expect(run.deps.watcher.addSession).toHaveBeenCalledTimes(2)
  run.attach.forget(row.sessionId)
})

it('revokes a recovery still detaching when its session is forgotten', async () => {
  const run = setup(), row = session('claude', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  let finish!: () => void
  vi.mocked(run.deps.watcher.removeSession).mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  const pending = run.attach.attachSession(row)
  run.attach.forget(row.sessionId); finish(); await pending
  expect(run.deps.terminalGone).not.toHaveBeenCalled()
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
})

describe('announcing a held row', () => {
  const WAITING = 'Waiting for transcript interpretation: '
  /** A setup whose announces record the row's words at that moment, with the recovery's retry under fake timers. */
  const held = () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const told: Array<string | undefined> = []
    const run = setup({ announceSession: vi.fn((s: RegisteredSession) => { told.push(s.interpretationHold) }) })
    const settle = async () => { do await new Promise(resolve => setImmediate(resolve)); while (run.attach.attaches.attaching().length) }
    /** The next retry, run to its end. */
    const next = async () => { await vi.advanceTimersByTimeAsync(1_000); await settle() }
    return { run, told, settle, next, removed: vi.mocked(run.deps.watcher.removeSession) }
  }

  it('a held row whose recovery keeps failing in the same words is announced once, and again each time its words change or the hold clears', async () => {
    const { run, told, next, removed } = held()
    const row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
    removed.mockRejectedValue(new Error('first'))
    await run.attach.attachSession(row)
    for (let i = 0; i < 5; i++) await next()
    expect(removed).toHaveBeenCalledTimes(6)
    expect(told).toEqual([`${WAITING}first`])
    removed.mockRejectedValue(new Error('second')); await next(); await next()
    removed.mockRejectedValue(new Error('first')); await next()
    expect(told).toEqual([`${WAITING}first`, `${WAITING}second`, `${WAITING}first`])
    removed.mockResolvedValue(undefined); await next()
    expect(row.interpretationHold).toBeUndefined()
    expect(told).toHaveLength(4)
    expect(told.at(-1)).toBeUndefined()
    const tries = removed.mock.calls.length
    await vi.advanceTimersByTimeAsync(5_000)
    expect(removed).toHaveBeenCalledTimes(tries)
    run.attach.forget(row.sessionId)
  })

  it('long words: a held row whose words are longer than the row keeps is announced once', async () => {
    const { run, told, next, removed } = held()
    const row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
    removed.mockRejectedValue(new Error('x'.repeat(2_000)))
    await run.attach.attachSession(row)
    for (let i = 0; i < 5; i++) await next()
    expect(removed).toHaveBeenCalledTimes(6)
    expect(told).toHaveLength(1)
    run.attach.forget(row.sessionId)
  })

  it('two rows: two held rows whose recoveries keep failing are each announced once', async () => {
    const { run, told, next, removed } = held()
    const a = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
    const b = session('claude', transcript([CLAUDE_PROMPT]), { agentId: 'b', sessionId: 'b-s', evidenceRevision: 2, interpretationHold: 'pending' })
    removed.mockRejectedValue(new Error('first'))
    await Promise.all([run.attach.attachSession(a), run.attach.attachSession(b)])
    for (let i = 0; i < 3; i++) await next()
    expect(removed).toHaveBeenCalledTimes(8)
    expect(told).toEqual([`${WAITING}first`, `${WAITING}first`])
    run.attach.forget(a.sessionId); run.attach.forget(b.sessionId)
  })

  it('a row held again in the same words starts its recovery again without announcing it again', async () => {
    const { run, told, settle, removed } = held()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    removed.mockImplementation(() => gate)
    const row = session('claude', transcript([CLAUDE_PROMPT]))
    expect(run.attach.holdStop(row, true)).toBe(true)
    expect(run.attach.holdStop(row, true)).toBe(true)
    release(); await settle()
    expect(told.filter(words => words?.startsWith('Stop could not be matched'))).toHaveLength(1)
    expect(told.some((words, i) => i > 0 && words === told[i - 1])).toBe(false)
    run.attach.forget(row.sessionId)
  })
})

it('keeps a recovered tail paused if clearing its obligation loses registry authority', async () => {
  const setInterpretationHold = vi.fn(() => false), run = setup({ setInterpretationHold })
  const row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBe('pending')
  expect(vi.mocked(run.deps.watcher.addSession).mock.calls[0][1]?.deliveryAllowed?.()).toBe(false)
  expect(run.deps.watcher.pollSession).not.toHaveBeenCalled()
  expect(run.deps.announceSession).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
it('does not reconstruct a retained cancellation when the new recovery obligation cannot be claimed', async () => {
  let claim = true
  const run = setup({ setInterpretationHold: (_id, _revision, reason) => {
    if (!claim) return false
    row.interpretationHold = reason
    return true
  } })
  const row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  claim = false
  vi.mocked(run.deps.watcher.addSession).mockClear()
  await run.attach.attachSession(row, true)
  expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
  expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
  run.attach.forget(row.sessionId)
})
it('keeps normal Stop on its existing path and contains a rejected recovery scheduler', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const run = setup(), row = session('claude', transcript([]))
  run.attach.beforeCancel(row)
  expect(run.attach.holdStop(row)).toBe(false)
  vi.spyOn(run.attach.attaches, 'attach').mockRejectedValueOnce(new Error('scheduler unavailable'))
  run.attach.holdInterpretation(row, 'waiting for evidence')
  await vi.waitFor(() => expect(warn).toHaveBeenCalledWith('[agent] recovery held: Error'))
  expect(row.interpretationHold).toBe('waiting for evidence')
  run.attach.forget(row.sessionId)
})
it.each(['cursor', 'commandcode'] as const)('holds a %s catch-hook completion before a missing parser can hydrate a newer turn', async engine => {
  const run = setup(), row = session(engine, transcript([{ open: true, events: [started('newer turn')] }]))
  expect(run.attach.holdAdmissionStop(row, false)).toBe(true)
  expect(row.interpretationHold).toContain('Stop could not be matched')
  await run.attach.attachSession(row, true)
  expect(row.interpretationHold).toContain('Stop could not be matched')
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
// Its subagents' hooks can come before any parser of a restarted daemon does (core/turns/turnHooks.ts `open`).
it('holds a completion before a missing parser though its turn reads open', () => {
  const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
  vi.spyOn(run.normalizers, 'sessionTurnState').mockReturnValue(true)
  expect(run.attach.holdAdmissionStop(row, false)).toBe(true)
  run.attach.forget(row.sessionId)
})
it('holds rebuilt admission interpretation even when a parser still exists, preserving normal immediate Stop', async () => {
  const run = setup(), row = session('commandcode', transcript([]))
  await run.attach.attachSession(row)
  expect(run.attach.holdAdmissionStop(row, false)).toBe(false)
  row.identityHold = 'native source unavailable'
  expect(run.attach.holdAdmissionStop(row, false)).toBe(true)
  delete row.identityHold
  row.interpretationHold = 'rebuilding interpretation'
  expect(run.attach.holdAdmissionStop(row, false)).toBe(true)
  delete row.interpretationHold
  expect(run.attach.holdAdmissionStop(row, true)).toBe(true)
  run.attach.forget(row.sessionId)
})
it.each(['queued', 'running', 'relaunch'] as const)('retains a Stop while existing interpretation has a %s replacement', async phase => {
  const marks = createRelaunchMarks(), run = setup({ relaunchMarks: marks, concurrency: 1 })
  const row = session('commandcode', transcript([{ open: true, events: [started('later turn')] }]))
  await run.attach.attachSession(row)
  vi.mocked(run.deps.emit).mockClear()
  let finish!: () => void
  let blocker: Promise<boolean> | undefined, reset: Promise<boolean> | undefined
  if (phase === 'relaunch') marks.note(row.sessionId, 0, true)
  else {
    vi.mocked(run.deps.terminalGone).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(false) }))
    if (phase === 'queued') blocker = run.attach.attachSession(session('claude', transcript([])))
    reset = run.attach.attachSession(row, true)
  }
  expect(run.attach.holdAdmissionStop(row, false)).toBe(true)
  expect(row.interpretationHold).toContain('Stop could not be matched')
  if (finish) finish()
  await blocker; await reset
  await run.attach.attachSession(row, true)
  expect(row.interpretationHold).toBeTruthy()
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
it('acknowledges retained Stop despite an announcement failure so later Cancel remains authoritative', async () => {
  const announceSession = vi.fn((): void => { throw new Error('fixture announcement failed') })
  const run = setup({ announceSession }), row = session('claude', transcript([CLAUDE_PROMPT]))
  expect(run.attach.holdAdmissionStop(row, true)).toBe(true)
  expect(row.interpretationHold).toContain('Stop could not be matched')
  announceSession.mockImplementation(() => {})
  run.attach.beforeCancel(row)
  run.normalizers.closeTurns(row.sessionId)
  await run.attach.attachSession(row, true)
  expect(row.interpretationHold).toBeUndefined()
  expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(false)
  run.attach.forget(row.sessionId)
})
it('revokes captured Stop admission on Cancel, a new conversation and forget without revoking a sibling', () => {
  const run = setup(), row = session('cursor'), sibling = session('commandcode')
  const first = run.attach.captureAdmissionStop(row), same = run.attach.captureAdmissionStop(row)
  const other = run.attach.captureAdmissionStop(sibling)
  expect(first()).toBe(true); expect(same()).toBe(true)
  run.attach.beforeCancel(row)
  expect(first()).toBe(false); expect(same()).toBe(false); expect(other()).toBe(true)
  const next = run.attach.captureAdmissionStop(row)
  expect(next()).toBe(true)
  const rebound = run.attach.captureAdmissionStop({ ...row, sessionId: 'new-conversation' })
  expect(next()).toBe(false); expect(rebound()).toBe(true)
  run.attach.forget(row.sessionId)
  expect(rebound()).toBe(true)
  run.attach.forget('new-conversation')
  expect(rebound()).toBe(false); expect(other()).toBe(true)
  run.attach.forget(sibling.sessionId)
  expect(other()).toBe(false)
})
it.each([false, true])('recovers a legacy reader without control cuts, and with one closes the turn its Cancel ended at its byte (a turn begun after it: %s)', async after => {
  const file = transcript([{ open: true, events: [started()] }])
  const run = setup(), row = session('muse', file, { evidenceRevision: 2, interpretationHold: 'pending' })
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(inWorker(run, row.sessionId)?.normalizer?.turnOpen).toBe(true)
  row.interpretationHold = 'pending'
  run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
  if (after) appendFileSync(file, JSON.stringify({ open: true, events: [started('next')] }) + '\n')
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(inWorker(run, row.sessionId)?.normalizer?.turnOpen).toBe(after)
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
it('lets an agy row with a kept Cancel go: its pane says whether its turn is over', async () => {
  const run = setup(), row = session('agy', transcript([]), { evidenceRevision: 2, interpretationHold: 'pending' })
  run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  run.attach.forget(row.sessionId)
})
it('abandons a legacy open turn at the relaunch boundary', async () => {
  const marks = createRelaunchMarks(), run = setup({ relaunchMarks: marks })
  const file = transcript([{ open: true, events: [started()] }]), row = session('muse', file)
  marks.note(row.sessionId, statSync(file).size, true)
  await run.attach.attachSession(row)
  expect(inWorker(run, row.sessionId)?.normalizer?.turnOpen).toBe(false)
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(marks.read(row.sessionId)).toBeUndefined()
})
it('holds a worker candidate that stops before its cancellation cutoff', async () => {
  const run = remoteSetup(), row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toContain('did not reach its cancellation boundary')
  expect(run.deps.watcher.pollSession).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
it('holds a recovery whose control proxy was replaced during watcher installation', async () => {
  const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]), { evidenceRevision: 2, interpretationHold: 'pending' })
  vi.mocked(run.deps.watcher.addSession).mockImplementationOnce(async () => { run.normalizers.liveParsers.delete(row.sessionId) })
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toContain('superseded during watcher installation')
  expect(run.profile.commit).not.toHaveBeenCalled()
  expect(run.deps.watcher.pollSession).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})
it('replays a crash boundary in order with a retained cancellation', async () => {
  const marks = createRelaunchMarks(), run = setup({ relaunchMarks: marks })
  const file = transcript([CLAUDE_PROMPT]), row = session('claude', file, { evidenceRevision: 2, interpretationHold: 'pending' })
  run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
  appendFileSync(file, JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'second' }) + '\n')
  marks.note(row.sessionId, statSync(file).size, true)
  appendFileSync(file, JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'third' }) + '\n')
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(run.normalizers.sessionTurnOpen(row.sessionId)).toBe(true)
  expect(marks.read(row.sessionId)).toBeUndefined()
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

it('leaves an ordinary database cancellation on its eager native control path', () => {
  const run = setup(), row = session('opencode')
  run.attach.beforeCancel(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(run.normalizers.liveParsers.has(row.sessionId)).toBe(false)
  expect(run.deps.terminalGone).not.toHaveBeenCalled()
  expect(run.deps.watcher.addSession).not.toHaveBeenCalled()
})

it.each(['opencode', 'kilo', 'hermes', 'devin'])('keeps %s Cancel eager after retaining a previous Stop without a file boundary', async engine => {
  const run = setup(), row = session(engine)
  await run.attach.attachSession(row)
  const reader = inWorker(run, row.sessionId)!.reader!
  run.attach.afterStop(row)
  reader.turnOpen = true
  run.attach.beforeCancel(row)
  run.normalizers.closeTurns(row.sessionId)
  // The cancel reaches the reader in the worker: its turn is closed there.
  await vi.waitFor(() => expect(reader.turnOpen).toBe(false))
  expect(row.interpretationHold).toBeUndefined()
  expect(run.normalizers.liveParsers.has(row.sessionId)).toBe(false)
  expect(run.deps.watcher.removeSession).not.toHaveBeenCalled()
  row.evidenceRevision = 1; row.interpretationHold = 'pending'
  await run.attach.attachSession(row)
  expect(row.interpretationHold).toBeUndefined()
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

// A known limit: a store's turn has no identity that outlives a reopen, so after a Cancel the core cannot tell the
// cancelled turn read again from a new one not yet polled, and a reset closes whatever turn its store shows open.
it.each(['opencode', 'devin'])('%s: a Cancel under a hold closes the turn its next reading leaves open, and the one a later reset reads first too', async engine => {
  fakes.storeOpen.value = true
  try {
    const run = setup(), row = session(engine)
    await run.attach.attachSession(row)
    row.evidenceRevision = 1; row.interpretationHold = 'pending'
    run.attach.beforeCancel(row); run.normalizers.closeTurns(row.sessionId)
    await run.attach.attachSession(row)
    expect([row.interpretationHold, run.normalizers.sessionTurnOpen(row.sessionId)]).toEqual([undefined, false])
    await run.attach.attachSession(row, true)
    expect([row.interpretationHold, run.normalizers.sessionTurnOpen(row.sessionId)]).toEqual([undefined, false])
    run.attach.forget(row.sessionId)
  } finally { fakes.storeOpen.value = false }
})

it.each(['missing', 'unavailable', 'rebound', 'failed-after-rebind'])('preserves the session when its store lookup is %s', async kind => {
  const row = session('opencode', undefined)
  const run = setup({ storeOf: async () => {
    if (kind === 'rebound' || kind === 'failed-after-rebind') row.evidenceRevision = 1
    if (kind === 'unavailable' || kind === 'failed-after-rebind') throw new Error('ENGINE_UNAVAILABLE')
    return kind === 'missing' ? null : '/db/store'
  } })
  const unavailable = vi.spyOn(run.others.streams, 'unavailable')
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const answer = await run.attach.attachSession(row)
  expect(answer).toBe(kind !== 'rebound')
  expect(unavailable).toHaveBeenCalledTimes(kind === 'unavailable' ? 1 : 0)
  if (kind === 'unavailable' || kind === 'failed-after-rebind') {
    expect(warn).toHaveBeenCalledWith('[agent] opencode transcript held · engine=opencode · its store reader is unavailable · Error')
  }
  expect(inWorker(run, row.sessionId)).toBeUndefined()
})

it('keeps the existing parser when its profile refuses the final inline commit', async () => {
  const run = setup(), row = session('claude', transcript([CLAUDE_PROMPT]))
  vi.mocked(run.deps.runtimeProfiles.beginHydrate).mockReturnValueOnce({ ...run.profile, commitWith: () => false })
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.normalizers.hasState(row.sessionId)).toBe(false)
  expect(run.deps.emit).not.toHaveBeenCalled()
  run.attach.forget(row.sessionId)
})

it.each(['accepted', 'superseded'])('closes relaunched agy history only when its worker close is %s', async result => {
  const marks = createRelaunchMarks()
  const run = setup({ relaunchMarks: marks, captureTerminal: async () => 'working\n esc to interrupt' })
  const row = session('agy', transcript([{ events: [started()], open: true }]))
  marks.note(row.sessionId, statSync(row.transcriptPath!).size, true)
  if (result === 'superseded') vi.spyOn(run.others.streams, 'closeIf').mockResolvedValueOnce(false)
  expect(await run.attach.attachSession(row)).toBe(true)
  expect(run.deps.emit).not.toHaveBeenCalled()
  expect(inWorker(run, row.sessionId)?.normalizer?.turnOpen).toBe(result === 'superseded')
  run.attach.forget(row.sessionId)
})

it.each(['store-hold', 'binding', 'removed'])('keeps an initial worker reader only for its own %s', async change => {
  const run = setup(), row = session('opencode', undefined)
  const original = run.others.streams.open.bind(run.others.streams)
  const forget = vi.spyOn(run.others.streams, 'forget')
  vi.spyOn(run.others.streams, 'open').mockImplementationOnce(async (session, options) => {
    const opened = await original(session, options)
    if (change === 'removed') bindings.delete(row.agentId)
    else row.identityHold = 'store unavailable'
    if (change === 'binding') row.boundAt = 99
    return { ...opened!, frames: change === 'removed' ? [] : [{ serial: 1, events: [], turn: opened!.turn, hold: 'store unavailable' }] }
  })
  await run.attach.attachSession(row)
  expect(forget).toHaveBeenCalledTimes(change === 'store-hold' ? 0 : 1)
  run.attach.forget(row.sessionId)
})

describe('a turn the core followed when Harness started a new engine under it', () => {
  const ABORTED = { type: 'turn_ended' as const, payload: { aborted: true as const } }
  /** Told by the time of the restart. */
  const THEN = { at: expect.any(Number) }
  /** The core's turn as the funnel keeps it, by when it opened: an end told ends it. */
  const following = () => {
    const turn: { startedAt?: number } = { startedAt: 1 }
    const emit = vi.fn<AttachDeps['emit']>((_id, events) => { if (events.some(event => event.type === 'turn_ended')) delete turn.startedAt })
    return { turn, emit, turnStarted: () => turn.startedAt }
  }
  /** A session at work when Harness replaced its engine (a restart, a retarget, a move): the old process is gone, and
   *  the mark is where the new one's writing begins. */
  const relaunched = (engine: string, lines: unknown[] = [{ events: [started('old')], open: true }], over: Partial<AttachDeps> = {}, engineStarted = true) => {
    const marks = createRelaunchMarks(), core = following()
    const run = setup({ relaunchMarks: marks, emit: core.emit, turnStarted: core.turnStarted, settled: vi.fn(), ...over })
    const s = session(engine, transcript(lines))
    marks.note(s.sessionId, statSync(s.transcriptPath!).size, engineStarted)
    const open = vi.spyOn(run.others.streams, 'open')
    return { run, s, marks, core, open }
  }
  const ends = (run: { deps: AttachDeps }) => vi.mocked(run.deps.emit).mock.calls.filter(([, events]) => events.some(event => event.type === 'turn_ended'))
  const logged = (log: { mock: { calls: unknown[][] } }, words: string) => log.mock.calls.filter(([line]) => String(line).includes(words))
  const FINISHED = [{ events: [started('earlier')], open: true }, { events: [{ type: 'turn_ended', payload: {} }], close: true }]

  it('ends once, as abandoned, a turn the core followed when Harness started a new engine under it, and never announces it again', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const pi = relaunched('pi')
    await pi.run.attach.attachSession(pi.s)
    expect(pi.open).toHaveBeenCalledWith(pi.s, expect.objectContaining({ abandonAt: expect.any(Number) }))
    expect(pi.run.deps.emit).toHaveBeenCalledExactlyOnceWith(pi.s.sessionId, [ABORTED], THEN)
    expect(logged(log, 'ended the turn its engine was replaced in · abandoned')).toHaveLength(1)
    await pi.run.attach.attachSession(pi.s)
    expect(vi.mocked(pi.run.deps.emit).mock.calls.some((call) => call[2]?.resumed)).toBe(false)
    expect(pi.run.deps.emit).toHaveBeenCalledOnce()
    // Command Code writes a turn only once it ends: its fold left no turn open, and the core's is still running.
    const cc = relaunched('commandcode', FINISHED)
    await cc.run.attach.attachSession(cc.s)
    expect(cc.run.deps.emit).toHaveBeenCalledExactlyOnceWith(cc.s.sessionId, [ABORTED], THEN)
    // A transcript that cannot be read has not grown: a row with no file yet, or none on disk.
    for (const transcriptPath of [undefined, '/nowhere/session.jsonl']) {
      const marks = createRelaunchMarks(), core = following()
      const run = setup({ relaunchMarks: marks, emit: core.emit, turnStarted: core.turnStarted })
      const s = session('grok', transcriptPath)
      marks.note(s.sessionId, 0, true)
      await run.attach.attachSession(s)
      expect(run.deps.emit, String(transcriptPath)).toHaveBeenCalledExactlyOnceWith(s.sessionId, [ABORTED], THEN)
    }
  })

  it('asks no catch-up recap of a turn it closed as abandoned', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const restart = relaunched('pi')
    await restart.run.attach.attachSession(restart.s)
    expect(restart.run.deps.settled).not.toHaveBeenCalled()
    // Told although its fold closed nothing: the turn the core followed is not recapped as one that ended unseen.
    const cc = relaunched('commandcode', FINISHED)
    await cc.run.attach.attachSession(cc.s)
    expect(cc.run.deps.settled).not.toHaveBeenCalled()
    // A resume follows a stop: no turn is running, and the worker closes the one its fold left open.
    const resume = relaunched('pi', undefined, { turnStarted: () => undefined })
    await resume.run.attach.attachSession(resume.s)
    expect(resume.open).toHaveBeenCalledWith(resume.s, expect.objectContaining({ abandonAt: expect.any(Number) }))
    expect(inWorker(resume.run, resume.s.sessionId)?.normalizer?.turnOpen).toBe(false)
    expect(resume.run.deps.emit).not.toHaveBeenCalled()
    expect(resume.run.deps.settled).not.toHaveBeenCalled()
  })

  it.each([['claude', CLAUDE_PROMPT], ['codex', { open: true }]] as const)('%s: a new engine under a running turn closes that turn once and tells its end once', async (engine, prompt) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const closes: Array<ReturnType<typeof vi.fn>> = []
    const wrapped: AttachDeps['liveFor'] = (name) => {
      const real = liveFor(name)!
      return { ...real, create: (s) => { const parser = real.create(s); closes.push(vi.spyOn(parser, 'closeTurn')); return parser } }
    }
    const { run, s, open } = relaunched(engine, [prompt], { liveFor: wrapped })
    await run.attach.attachSession(s)
    expect(open).not.toHaveBeenCalled()
    expect(closes).toHaveLength(1)
    expect(closes[0]).toHaveBeenCalledExactlyOnceWith('abandoned')
    expect(run.normalizers.liveParsers.get(s.sessionId)?.turnOpen).toBe(false)
    expect(run.deps.emit).toHaveBeenCalledExactlyOnceWith(s.sessionId, [ABORTED], THEN)
  })

  // A core restarted under a turn: its end reached the core while the attach still held the fold that had it open
  // (e2e/nodeFollowsPin.e2e.ts). Told again, that start showed a finished agent working.
  it('announces no start for a turn whose end came while it was attached', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const restored = relaunched('pi', undefined, {}, false)
    const original = restored.run.others.streams.open.bind(restored.run.others.streams)
    restored.open.mockImplementationOnce(async (session, options) => {
      const opened = await original(session, options)
      restored.run.others.streams.get(session.sessionId)!.closeTurn('hook')
      return opened
    })
    await restored.run.attach.attachSession(restored.s)
    expect(vi.mocked(restored.run.deps.emit).mock.calls.filter((call) => call[2]?.resumed)).toEqual([])
  })

  // Claude Code's, read in this process: its parser takes the end, or the end and the next prompt, while the attach
  // waits on the profile's config. Told, the old start went out after the new one's.
  it.each(['ended', 'ended, and the next prompt began'])('claude: announces no start for a turn that %s while it was attached', async (after) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    let parser: ReturnType<NonNullable<ReturnType<AttachDeps['liveFor']>>['create']> | undefined
    const wrapped: AttachDeps['liveFor'] = (name) => {
      const real = liveFor(name)!
      return { ...real, create: (s) => (parser = real.create(s)) }
    }
    const { run, s } = relaunched('claude', [CLAUDE_PROMPT], { liveFor: wrapped }, false)
    vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => {
      parser!.closeTurn('hook')
      if (after !== 'ended') expect(parser!.ingest(JSON.stringify({ ...CLAUDE_PROMPT, uuid: 'u2', message: { role: 'user', content: 'next' } })).events)
        .toContainEqual(expect.objectContaining({ type: 'turn_started' }))
      return false
    })
    await run.attach.attachSession(s)
    expect(vi.mocked(run.deps.emit).mock.calls.filter((call) => call[2]?.resumed)).toEqual([])
  })

  it('tells no end for a turn that ended before the restart, for an idle agent, a resume or a restore', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    for (const lines of [[{ events: [started('old')], open: true }], FINISHED]) {
      const { run, s, open } = relaunched('pi', lines, { turnStarted: () => undefined })
      await run.attach.attachSession(s)
      expect(open).toHaveBeenCalledWith(s, expect.objectContaining({ abandonAt: expect.any(Number) }))
      expect(inWorker(run, s.sessionId)?.normalizer?.turnOpen).toBe(false)
      expect(ends(run)).toEqual([])
    }
  })

  it('keeps a running turn when no new engine was started: a core restart, a SessionStart again, a compaction', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const restored = relaunched('pi', undefined, {}, false)
    await restored.run.attach.attachSession(restored.s)
    expect(restored.open.mock.calls[0][1]).not.toHaveProperty('abandonAt')
    expect(vi.mocked(restored.run.deps.emit).mock.calls).toEqual([[restored.s.sessionId, [started('old')], { resumed: true }]])
    // A reset with no mark: the engine announced its session again.
    const core = following()
    const run = setup({ emit: core.emit, turnStarted: core.turnStarted })
    const s = session('pi', transcript([{ events: [started('old')], open: true }]))
    await run.attach.attachSession(s)
    await run.attach.attachSession(s, true)
    expect(ends(run)).toEqual([])
    expect(core.turn.startedAt).toBe(1)
  })

  it('leaves the turn to what the new engine wrote after the restart, when it wrote before its attach', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s, open } = relaunched('pi')
    appendFileSync(s.transcriptPath!, JSON.stringify({ events: [{ type: 'text_delta', payload: { content: 'on' } }] }) + '\n')
    await run.attach.attachSession(s)
    expect(open.mock.calls[0][1]).not.toHaveProperty('abandonAt')
    expect(ends(run)).toEqual([])
    expect(logged(log, 'kept the turn open at attach · its new engine wrote after the restart')).toHaveLength(1)
    expect(logged(log, 'ended the turn its engine was replaced in')).toEqual([])
  })

  it('asks the other engines\' worker to stop its fold at the mark, and to close the turn there only when it abandons', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const restart = relaunched('pi'), mark = statSync(restart.s.transcriptPath!).size
    await restart.run.attach.attachSession(restart.s)
    expect(restart.open.mock.calls[0][1]).toMatchObject({ end: mark, abandonAt: mark })
    // Its new engine wrote on: the fold still ends at the mark, and what came after it is live.
    const grown = relaunched('pi'), at = statSync(grown.s.transcriptPath!).size
    appendFileSync(grown.s.transcriptPath!, JSON.stringify({ events: [{ type: 'text_delta', payload: { content: 'on' } }] }) + '\n')
    await grown.run.attach.attachSession(grown.s)
    expect(grown.open.mock.calls[0][1]).toMatchObject({ end: at })
    expect(grown.open.mock.calls[0][1]).not.toHaveProperty('abandonAt')
    // The core's own start started no engine: its fold goes on to the file's end, as before.
    const restored = relaunched('pi', undefined, {}, false)
    await restored.run.attach.attachSession(restored.s)
    expect(restored.open.mock.calls[0][1]).not.toHaveProperty('end')
    expect(restored.open.mock.calls[0][1]).not.toHaveProperty('abandonAt')
  })

  it('a SessionStart again after the close tells the turn not again', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s, marks } = relaunched('pi')
    await run.attach.attachSession(s)
    expect(ends(run)).toEqual([[s.sessionId, [ABORTED], THEN]])
    expect(marks.read(s.sessionId)).toBeUndefined()
    // The new engine announces its session again: a reset attach, with no mark, of a transcript that still ends in the
    // turn its old engine died in.
    await run.attach.attachSession(s, true)
    expect(vi.mocked(run.deps.emit).mock.calls.some((call) => call[2]?.resumed)).toBe(false)
    expect(logged(log, 'resumed the turn already open at attach')).toEqual([])
    expect(ends(run)).toHaveLength(1)
    expect(run.deps.settled).not.toHaveBeenCalled()
  })

  it('a SessionStart again once the new engine\'s own turn is over reads that turn as any finished one', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s } = relaunched('pi')
    await run.attach.attachSession(s)
    appendFileSync(s.transcriptPath!, FINISHED.map(line => `${JSON.stringify(line)}\n`).join(''))
    await run.attach.attachSession(s, true)
    // The first attach's close only: the turn the second one found last is the new engine's, and over.
    expect(logged(log, 'left the turn open at attach as history')).toHaveLength(1)
    expect(run.deps.settled).toHaveBeenCalledExactlyOnceWith(s.sessionId)
    expect(ends(run)).toHaveLength(1)
  })

  it('tells the end once however many attaches read the mark', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const core = following()
    const s = session('pi', transcript([{ events: [started('old')], open: true }]))
    const mark = { offset: statSync(s.transcriptPath!).size, engineStarted: true, at: Date.now() }
    const run = setup({ relaunchMarks: { read: () => mark, complete: vi.fn() }, emit: core.emit, turnStarted: core.turnStarted })
    await run.attach.attachSession(s)
    await run.attach.attachSession(s, true)
    expect(ends(run)).toEqual([[s.sessionId, [ABORTED], THEN]])
    // A second restart noted while the first one's attach still reads.
    const twice = relaunched('pi')
    let finish!: () => void
    vi.mocked(twice.run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(() => new Promise(resolve => { finish = () => resolve(false) }))
    const first = twice.run.attach.attachSession(twice.s)
    await vi.waitFor(() => expect(twice.run.deps.runtimeProfiles.ingestConfig).toHaveBeenCalled())
    twice.marks.note(twice.s.sessionId, statSync(twice.s.transcriptPath!).size, true)
    finish()
    await first
    await twice.run.attach.attachSession(twice.s, true)
    expect(ends(twice.run)).toEqual([[twice.s.sessionId, [ABORTED], THEN]])
    expect(twice.marks.size).toBe(0)
  })

  it('tells no end for a turn a Cancel ended while its attach read', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s, core } = relaunched('pi')
    vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { delete core.turn.startedAt; return false })
    await run.attach.attachSession(s)
    expect(ends(run)).toEqual([])
  })

  it('ends the turn it found open, never one the new engine began while its attach read', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s, core } = relaunched('pi')
    // The person typed into the new engine's terminal at once, and its start reached the core before this end.
    vi.mocked(run.deps.runtimeProfiles.ingestConfig).mockImplementationOnce(async () => { core.turn.startedAt = 2; return false })
    await run.attach.attachSession(s)
    expect(ends(run)).toEqual([])
    expect(core.turn.startedAt).toBe(2)
  })

  it('leaves the ends of a recovery attach to its replacement', async () => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s } = relaunched('pi')
    Object.assign(s, { evidenceRevision: 2, interpretationHold: 'pending' })
    await run.attach.attachSession(s)
    expect(s.interpretationHold).toBeUndefined()
    expect(ends(run)).toEqual([])
    run.attach.forget(s.sessionId)
  })

  it.each(['accepted', 'superseded'])('agy, whose pane says whether its turn is over: tells the end only when its worker close is %s', async result => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const { run, s } = relaunched('agy', undefined, { captureTerminal: async () => 'working\n esc to interrupt' })
    // Superseded: a record the new engine wrote reached the stream while its pane was read.
    if (result === 'superseded') vi.spyOn(run.others.streams, 'closeIf').mockResolvedValueOnce(false)
    await run.attach.attachSession(s)
    expect(ends(run)).toEqual(result === 'accepted' ? [[s.sessionId, [ABORTED], THEN]] : [])
    run.attach.forget(s.sessionId)
  })
})
