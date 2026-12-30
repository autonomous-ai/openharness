import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as nativeReads from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { OTHER_ENGINE_STATES } from '../../engines/otherEngines.js'
import { TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { liveFor } from '../../engines/live.js'
import { CopilotNormalizer } from '../../engines/copilot/normalizer.js'
import { LIVE_PREPARE, LIVE_READ, LIVE_VERSION } from '../../engines/worker/liveProtocol.js'
import { engineLiveRequests } from '../../engines/worker/liveRequests.js'
import { READER_SERVICES, type ReaderEngine } from '../../engines/worker/protocol.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { DONE_QUIET_MS } from '../../lib/agentNotifications.js'
import { builtinSqlite, closeSqliteHandles } from '../../lib/sqliteBuiltin.js'
import { TRANSCRIPT_BACK } from '../../lib/transcriptControls.js'
import { createRecaps } from '../../services/recaps.js'
import { fakeCore } from '../../testing/fakeCore.js'
import { Watcher } from '../../watcher/watcher.js'
import { createLiveTransport } from '../engines/liveTransport.js'
import { createLiveWatcher } from '../engines/liveWatcher.js'
import { createCancel } from '../turns/cancel.js'
import type { StopOver } from '../../lib/sessionInput.js'
import { createTurnHooks, STOP_HOOK_GRACE_MS, type TurnHooks } from '../turns/turnHooks.js'
import { createAttach, type AttachDeps } from './attach.js'
import { createIngest } from './ingest.js'
import { createRelaunchMarks } from './relaunch.js'
import { createSessionNormalizers } from './normalizers.js'
import { notAFile } from '../../testing/notAFile.js'
import { inProcessOtherStreams } from '../../testing/otherStreamsInProcess.js'

/** A Stop that pressed its key and read nothing of the screen. */
const stopOver = async (_id: string, over?: (stop: StopOver) => Promise<void>): Promise<boolean> => { await over?.({ read: false }); return true }

vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open) }
})

const win = process.platform === 'win32'
const prompt = (text: string) => JSON.stringify({ type: 'user', uuid: text, message: { role: 'user', content: text } }) + '\n'
const record = (text: string) => JSON.stringify({ type: 'user.message', data: { content: text }, id: text, parentId: '' }) + '\n'
const continuation = JSON.stringify({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'finish' } }) + '\n'
const done = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], stop_reason: 'end_turn' } }) + '\n'
const cleanups: Array<() => Promise<void>> = []
const realTimeout = setTimeout
/** Until it is so, and no longer than it can take, whatever timers are faked. */
const until = async (so: () => unknown, next = async () => {}) => {
  for (const from = performance.now(); !so();) {
    if (performance.now() - from > 20_000) throw new Error('it did not come to be so')
    await next()
    await new Promise(done => realTimeout(done, 1))
  }
}
afterEach(async () => {
  vi.useRealTimers()
  for (const clean of cleanups.splice(0)) await clean()
  vi.restoreAllMocks()
  vi.mocked(nativeReads.open).mockReset()
})
/** `holds`: whether a refused read can hold the row, and whether a Stop owns it. `store`: a database engine's. `pane`: what it shows.
 *  `hooked`: a turn is open as its hooks say too, and every read passes them on its way to `emit`, as in core/main.ts.
 *  `engine`: one its engine worker reads. */
function setup(mode: 'inline' | 'worker', content = prompt('T1'), holds: { on?: boolean; stopping?: boolean; store?: string; pane?: string; hooked?: boolean } = {},
  engine: ReaderEngine = 'claude') {
  const root = mkdtempSync(join(tmpdir(), 'attach-control-')), file = join(root, 'session.jsonl')
  writeFileSync(file, content)
  const row = { agentId: 'agent', sessionId: 'session', engine, transcriptPath: file,
    cwd: root, model: null, cliVersion: null, evidenceRevision: 0 } as RegisteredSession
  // The other engines' streams, their worker in this process (testing/otherStreamsInProcess.ts).
  const others = inProcessOtherStreams({ bySession: () => row, frame: (session, frame) => ingest.acceptStreamFrame(session, frame),
    refused: session => ingest.holdTranscript(session),
    // As the daemon's own wiring (core/main.ts): the reader's holds come and go, and no other cause's.
    held: (_session, held, rewritten) => {
      const states = OTHER_ENGINE_STATES, reason = rewritten === 'lost' ? states.lost : rewritten ? states.rewritten : states.unavailable
      if (row.identityHold && !(Object.values(states) as string[]).includes(row.identityHold)) return
      if (row.identityHold === (held ? reason : undefined)) return
      if (held) row.identityHold = reason; else delete row.identityHold
      row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
    },
    reattach: session => { void attach.attachSession(session, true) } })
  // The turn the core follows, by its start, as its funnel keeps it (core/turns/funnel.ts).
  let starts = 0
  const followed: { at?: number } = {}
  const follows = (_id: string, events: Array<{ type: string }>, _read?: { replay?: boolean; resumed?: boolean; over?: boolean }): void => {
    for (const { type } of events) if (type === 'turn_started') followed.at = ++starts; else if (type === 'turn_ended') followed.at = undefined
  }
  const normalizers = createSessionNormalizers(others.streams, holds.hooked
    ? { open: id => hooks.open(id), closed: id => hooks.closed(id), forget: id => hooks.forget(id) }
    : { open: () => false, closed: () => {}, forget: () => {} }), emit = vi.fn(follows), settled = vi.fn(), marks = createRelaunchMarks()
  const tell: TurnHooks['transcript'] = holds.hooked ? (id, events, read) => hooks.transcript(id, events, read) : emit
  let worker = engineLiveRequests(engine)
  const asking = new Set<{ type: string; at: number }>()
  const transport = createLiveTransport({ call: async (_service, type, payload) => {
    const ask = { type, at: performance.now() }
    asking.add(ask)
    try { return await worker[type](payload, { owner: true, local: true }) as Record<string, unknown> } finally { asking.delete(ask) }
  } })
  transport.connected(READER_SERVICES[engine])
  const local = new Watcher()
  const refused = vi.fn((session: RegisteredSession) => ingest.holdTranscript(session)), announce = vi.fn()
  const { watcher, live } = createLiveWatcher(local, { handles: () => mode === 'worker', transport,
    bySession: () => row, frame: (session, frame) => ingest.acceptFrame(session.sessionId, session.engine, frame),
    reattach: session => attach.attachSession(session, true), hold: (session, reason) => attach.holdInterpretation(session, reason),
    refused: session => ingest.holdTranscript(session) }, others.streams)
  const profile = { ingest: vi.fn(), commit: vi.fn(), config: vi.fn(async () => {}) }
  const attach = createAttach({ liveFor, normalizers, relaunchMarks: marks, turnStarted: id => cancels.turnStartedAt.get(id) ?? followed.at, turnOver: (id, until) => hooks.closed(id, until), turnGoesOn: id => hooks.goesOn(id), others: others.streams, remoteLive: live, watcher, resolve: () => row,
    setInterpretationHold: (_id, revision, reason, create) => {
      if (row.identityHold || row.evidenceRevision !== revision || (!row.interpretationHold && !(create && reason))) return false
      if (!row.interpretationHold) row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
      if (reason) row.interpretationHold = reason; else delete row.interpretationHold
      return true
    }, announceSession: vi.fn(), terminalGone: async () => false,
    runtimeProfiles: { transcriptFields: () => [], beginHydrate: () => profile, hydrate: vi.fn(), hydrateEvidence: vi.fn(), ingest: () => false,
      ingestConfig: async () => false, ingestPane: () => false, capturePane: async () => null },
    cursorDiscovery: { add: async () => {} }, device: () => undefined, captureTerminal: async () => holds.pane ?? null,
    emit: tell, settled, tokenUsage: { changed: () => {} }, questionWatcher: { linger: vi.fn() }, terminalLabel: () => 'private fixture',
    storeOf: async () => holds.store ?? null, concurrency: 1, refused })
  const ingest = createIngest({ liveFor, has: () => true, bySession: () => row, normalizers,
    tokenUsage: { changed: vi.fn() }, device: () => undefined, runtimeProfiles: { ingest: () => false, evidence: () => false },
    announceTurnAborted: vi.fn(), emit: tell, attachSession: attach.attachSession, announceSession: announce,
    stopping: () => holds.stopping ? Promise.resolve() : undefined,
    setIdentityHold: (_id, reason) => {
      if (!holds.on || row.identityHold === reason) return false
      row.identityHold = reason; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
      return true
    } })
  ingest.wireWatcher(watcher)
  const cancels = { input: { cancel: vi.fn(stopOver), cancelConfirmed: vi.fn(stopOver) }, device: { turnEnded: vi.fn() },
    stopHeartbeat: vi.fn(), questionWatcher: { stop: vi.fn(), linger: vi.fn() }, mirror: { cancel: vi.fn() }, turnActivity: { observe: vi.fn() },
    turnStartedAt: new Map<string, number>(), tell: vi.fn() }
  const cancel = createCancel({ ...cancels, drain: async () => watcher.pollSession(row.sessionId), emit, device: () => cancels.device, resolve: () => row, beforeCancel: attach.beforeCancel, normalizers })
  const stopLog = vi.fn()
  const hooks = createTurnHooks({ resolve: () => row, normalizers, others: others.streams, holdStop: attach.holdStop, afterStop: attach.afterStop,
    emit, drain: async () => watcher.pollSession(row.sessionId), announceTurnAborted: vi.fn(),
    armWaitWatch: vi.fn(), clearWaitWatch: vi.fn(), mirror: { noteEngineStopped: vi.fn() },
    turnActivity: { withdraw: vi.fn(), snapshot: vi.fn() }, tell: vi.fn(), awaitDialog: vi.fn(), startHeartbeat: vi.fn(), log: stopLog })
  const hold = () => { row.identityHold = 'native evidence unavailable'; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1 }
  const recover = (words = 'recovering') => { delete row.identityHold; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1; row.interpretationHold = words }
  cleanups.push(async () => { attach.forget(row.sessionId); await watcher.stop(); await others.stop(); rmSync(root, { recursive: true, force: true }) })
  return { row, file, normalizers, emit, followed, settled, marks, stopLog, attach, cancel, cancels, hooks, profile, watcher, live, hold, recover, others, refused, announce,
    /** The oldest request to its worker still waiting on its answer, under a deadline on whatever clock is faked. */
    asking: () => asking.values().next().value,
    restartWorker: () => { worker = engineLiveRequests(engine) },
    /** Harness started its engine again here: its next attach reads what came before as the old engine's. */
    relaunched: () => { marks.note(row.sessionId, statSync(file).size, true) },
    failReads: (error: string) => {
      const reply = async () => ({ version: LIVE_VERSION, error })
      worker = { ...worker, [LIVE_PREPARE]: reply, [LIVE_READ]: reply }
    } }
}

// Closed before the engine's own line was read, a stopped turn's end was told by nobody, and its row said working on (#6216).
it.each((['inline', 'worker'] as const).flatMap((mode) => ([['as it stops', 1], ['after the Stop told it', 2]] as const).map(([when, reads]) => [mode, when, reads] as const)))(
  '%s tells a stopped turn\'s end once, Claude Code writing its own line %s', async (mode, _when, reads) => {
    const t = setup(mode), interrupted = prompt('[Request interrupted by user]')
    await t.attach.attachSession(t.row)
    t.emit.mockClear()
    t.cancels.turnStartedAt.set(t.row.sessionId, 1)
    t.followed.at = undefined
    t.emit.mockImplementation((id: string, events: Array<{ type: string }>) => { if (events.some((event) => event.type === 'turn_ended')) t.cancels.turnStartedAt.delete(id) })
    t.cancels.input.cancel.mockImplementationOnce(async (id, over) => { if (reads === 1) appendFileSync(t.file, interrupted); return stopOver(id, over) })
    expect(await t.cancel(t.row.agentId)).toBe(true)
    if (reads === 2) { appendFileSync(t.file, interrupted); await t.watcher.pollSession(t.row.sessionId) }
    expect(t.emit.mock.calls.flatMap(([, events]) => events).filter((event: { type: string }) => event.type === 'turn_ended')).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  })

it.each(['inline', 'worker'] as const)('%s preserves Cancel → failed recovery → later prompt ordering', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  t.hold(); await t.cancel(t.row.agentId); t.recover()
  t.profile.config.mockRejectedValueOnce(new Error('configuration unavailable'))
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeTruthy()
  appendFileSync(t.file, prompt('T2'))
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  t.restartWorker(); await t.watcher.pollSession(t.row.sessionId)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
})
it.each(['inline', 'worker'] as const)('%s applies repeated cancellation before each goal continuation, including worker reconstruction', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  t.hold(); await t.cancel(t.row.agentId)
  appendFileSync(t.file, continuation)
  await t.cancel(t.row.agentId)
  appendFileSync(t.file, continuation)
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.liveParsers.get(t.row.sessionId)?.snapshot()).toMatchObject({ turnOpen: true, continued: true })
  t.restartWorker(); await t.watcher.pollSession(t.row.sessionId)
  appendFileSync(t.file, done); await t.watcher.pollSession(t.row.sessionId)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
})
it.each(['inline', 'worker'] as const)('%s keeps delayed and cold Stop intent held even with empty or older closed history', async mode => {
  const t = setup(mode, '')
  t.hold(); t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: 100 })
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  appendFileSync(t.file, prompt('T1') + done + prompt('T2'))
  t.hooks.onPromptHook(t.row.sessionId, 200) // Its delayed arrival cannot authorize the old Stop.
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  expect(t.emit).not.toHaveBeenCalled()
  await t.cancel(t.row.agentId) // Explicit current control safely supersedes the unknown completion.
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
})
it.each(['inline', 'worker'] as const)('%s holds a replaced file rather than moving its cancellation cutoff', async mode => {
  const t = setup(mode)
  t.hold(); await t.cancel(t.row.agentId)
  renameSync(t.file, t.file + '.old'); writeFileSync(t.file, prompt('T2'))
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('control boundary')
  expect(t.emit).not.toHaveBeenCalled()
})

it.each(['inline', 'worker'] as const)('%s retains cancellation across repeated recovery and never settles cancelled history', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  t.hold(); await t.cancel(t.row.agentId); t.recover()
  await t.attach.attachSession(t.row)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  expect(t.settled).not.toHaveBeenCalled()
  await t.attach.attachSession(t.row, true) // Ordinary compact/reset must also keep the cancellation.
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  expect(t.settled).not.toHaveBeenCalled()
  appendFileSync(t.file, prompt('T2') + done)
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.settled).toHaveBeenCalledOnce()
})
it.each(['inline', 'worker'] as const)('%s preserves Stop and Cancel obligations across a repaired path', async mode => {
  const t = setup(mode)
  t.hold(); t.hooks.onTurnStop({ sessionId: t.row.sessionId })
  const repaired = t.file + '.repaired'; writeFileSync(repaired, prompt('T2'))
  t.row.transcriptPath = repaired
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  await t.cancel(t.row.agentId)
  const again = t.file + '.again'; writeFileSync(again, prompt('T3'))
  t.row.transcriptPath = again
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('control boundary')
  expect(t.emit).not.toHaveBeenCalled()
})
it.each(['inline', 'worker'] as const)('%s retains a Stop whose drain outlasts a complete hold and recovery cycle', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  let finish!: () => void
  vi.spyOn(t.watcher, 'pollSession').mockImplementationOnce(() => new Promise<void>(resolve => { finish = resolve }))
  t.hooks.onTurnStop({ sessionId: t.row.sessionId })
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  finish()
  await vi.waitFor(() => expect(t.row.interpretationHold).toContain('Stop could not be matched'))
})
it('holds rewritten worker evidence visibly and accepts a later explicit cancellation of the new incarnation', async () => {
  const t = setup('worker')
  t.hold(); await t.cancel(t.row.agentId); t.recover(); await t.attach.attachSession(t.row)
  // Recovery starts a detached tail read. Finish it before replacing the file so the assertion
  // below observes the restarted worker's request, not that earlier read during the rename.
  await t.watcher.pollSession(t.row.sessionId)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  renameSync(t.file, t.file + '.old'); writeFileSync(t.file, prompt('T2'))
  t.restartWorker()
  await expect(t.watcher.pollSession(t.row.sessionId)).rejects.toThrow('ENGINE_CONTROL_BOUNDARY_CHANGED')
  await vi.waitFor(() => expect(t.row.interpretationHold).toBeTruthy())
  await t.cancel(t.row.agentId)
  appendFileSync(t.file, prompt('T3'))
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
})
it.each(['inline', 'worker'] as const)('%s refuses a different replay descriptor even when the path verifies before and after', async mode => {
  const t = setup(mode)
  t.hold(); await t.cancel(t.row.agentId); t.recover()
  const other = t.file + '.other'; writeFileSync(other, prompt('T2'))
  const { open } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
  const verifyFile = vi.spyOn(await import('../../lib/transcriptBoundary.js'), 'verifyTranscriptHandle')
  const redirected = new Set<Awaited<ReturnType<typeof open>>>()
  vi.spyOn(nativeReads, 'open').mockImplementation(async (path, flags, access) => {
    const handle = await open(path === t.file ? other : path, flags, access)
    if (path === t.file) redirected.add(handle)
    return handle
  })
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeTruthy()
  expect(t.emit).not.toHaveBeenCalled()
  expect(t.settled).not.toHaveBeenCalled()
  expect(verifyFile).toHaveBeenCalled()
  // A watcher read already in flight can verify its original descriptor first.
  // Check the handles redirected by this test, independent of that scheduling.
  const redirectedChecks = verifyFile.mock.calls.flatMap(([handle], index) =>
    redirected.has(handle) ? [verifyFile.mock.results[index]?.value] : [])
  expect(redirectedChecks.length).toBeGreaterThan(0)
  for (const check of redirectedChecks) await expect(check).rejects.toThrow('ENGINE_CONTROL_BOUNDARY_CHANGED')
})

it.each(['inline', 'worker'] as const)('%s retains a later ordinary Cancel without replacing its live parser', async mode => {
  const t = setup(mode)
  t.hold(); await t.cancel(t.row.agentId); t.recover(); await t.attach.attachSession(t.row)
  appendFileSync(t.file, prompt('T2')); await t.watcher.pollSession(t.row.sessionId)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  const live = t.normalizers.liveParsers.get(t.row.sessionId)
  await t.cancel(t.row.agentId)
  expect(t.normalizers.liveParsers.get(t.row.sessionId)).toBe(live)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  expect(t.settled).not.toHaveBeenCalled()
})
it.each(['inline', 'worker'] as const)('%s preserves positive stale Stop evidence while held', async mode => {
  const t = setup(mode)
  t.hold()
  t.hooks.onPromptHook(t.row.sessionId, 200)
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: 100 })
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
})

it.each(['inline', 'worker'] as const)('%s holds a later ordinary cancellation whose file boundary is incomplete', async mode => {
  const t = setup(mode)
  t.hold(); await t.cancel(t.row.agentId); t.recover(); await t.attach.attachSession(t.row)
  appendFileSync(t.file, '{')
  await t.cancel(t.row.agentId)
  expect(t.row.interpretationHold).toBeTruthy()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  writeFileSync(t.file, prompt('T2'))
  await t.cancel(t.row.agentId)
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
})

it.each(['inline', 'worker'] as const)('%s preserves an ordinary Cancel through the first later binding recovery', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  const live = t.normalizers.liveParsers.get(t.row.sessionId)
  await t.cancel(t.row.agentId)
  expect(t.normalizers.liveParsers.get(t.row.sessionId)).toBe(live)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  expect(t.settled).not.toHaveBeenCalled()
})

it.each([
  ['inline', false], ['worker', false], ['inline', true], ['worker', true],
] as const)('%s retains an ordinary successful Stop through first recovery (later turn=%s)', async (mode, later) => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  const live = t.normalizers.liveParsers.get(t.row.sessionId)
  t.hooks.onTurnStop({ sessionId: t.row.sessionId })
  await vi.waitFor(() => expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false), { timeout: 3_000 })
  expect(t.normalizers.liveParsers.get(t.row.sessionId)).toBe(live)
  expect(t.row.interpretationHold).toBeUndefined()
  if (later) {
    appendFileSync(t.file, prompt('T2'))
    await t.watcher.pollSession(t.row.sessionId)
    expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  }
  const sent = t.emit.mock.calls.length
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(later)
  expect(t.emit).toHaveBeenCalledTimes(sent)
  await t.cancel(t.row.agentId)
  appendFileSync(t.file, prompt('T3'))
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
})


it.each([false, true])('preserves the known legacy open turn through a held Stop and recovery (retained=%s)', async retained => {
  const t = setup('inline', record('T1'))
  t.row.engine = 'copilot'
  // Its stream, in its worker: the fold of T1 leaves its turn open, as Copilot's records do until its agentStop.
  await t.attach.attachSession(t.row)
  const normalizer = t.others.worker.all()[0].normalizer!
  if (retained) {
    t.hooks.onTurnStop({ sessionId: t.row.sessionId })
    await vi.waitFor(() => expect(normalizer.turnOpen).toBe(false), { timeout: 3_000 })
    appendFileSync(t.file, record('T2'))
    await t.watcher.pollSession(t.row.sessionId)
    expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  }
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  const sent = t.emit.mock.calls.length
  t.hold(); t.hooks.onTurnStop({ sessionId: t.row.sessionId })
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  expect(normalizer.turnOpen).toBe(true)
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  expect(normalizer.turnOpen).toBe(true)
  expect(t.emit).toHaveBeenCalledTimes(sent)
  expect(t.settled).not.toHaveBeenCalled()
})

/** A Stop and a drain on a row whose recovery is held by an earlier Stop: nothing is told, its turn stays open, it stays held. */
async function heldStopAndDrain(mode: 'inline' | 'worker' | 'copilot') {
  const turn = mode === 'copilot' ? record : prompt
  const t = setup(mode === 'copilot' ? 'inline' : mode, turn('T1')), { sessionId } = t.row
  if (mode === 'copilot') t.row.engine = 'copilot'
  await t.attach.attachSession(t.row)
  t.hold(); t.hooks.onTurnStop({ sessionId })
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  if (mode === 'copilot') expect(t.others.worker.all().at(-1)!.held).toBe(true)
  const sent = t.emit.mock.calls.length
  appendFileSync(t.file, turn('T2'))
  t.hooks.onTurnStop({ sessionId })
  await t.attach.attachSession(t.row) // It joins the recovery that Stop starts.
  await t.watcher.pollSession(sessionId)
  expect(t.emit).toHaveBeenCalledTimes(sent)
  expect(t.normalizers.sessionTurnOpen(sessionId)).toBe(true)
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
  return { ...t, sessionId, sent, turn }
}

it.each(['inline', 'worker', 'copilot'] as const)('%s: a Stop and a drain while its recovery is held close no turn and tell nothing', async mode => {
  await heldStopAndDrain(mode)
})

it.each(['inline', 'worker', 'copilot'] as const)('%s: a Stop and a drain while its recovery is held close no turn and tell nothing, and after its Cancel the next turn is told once', async mode => {
  const t = await heldStopAndDrain(mode)
  await t.cancel(t.row.agentId)
  await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  appendFileSync(t.file, t.turn('T3'))
  // The core's own tailer reads when asked: this fixture never starts its file watch.
  await t.watcher.pollSession(t.sessionId)
  await vi.waitFor(() => expect(t.normalizers.sessionTurnOpen(t.sessionId)).toBe(true))
  const told = t.emit.mock.calls.slice(t.sent).flatMap(([, events]) => events as Array<{ type: string; payload: { aborted?: boolean } }>)
  expect(told.filter(event => event.type === 'turn_started')).toHaveLength(1)
  expect(told.filter(event => event.type === 'turn_ended' && !event.payload.aborted)).toEqual([])
})

it.each([
  ['ENGINE_TRANSCRIPT_REFUSED', undefined], ['ENGINE_TRANSCRIPT_REFUSED', 'recovering'],
  ['ENGINE_UNAVAILABLE', undefined], ['ENGINE_UNAVAILABLE', 'recovering'],
])('a refused re-read says nothing beside its row\'s hold, any other failure as before: %s, recovery %s', async (code, recovering) => {
  const t = setup('worker'); await t.attach.attachSession(t.row)
  const kept = t.normalizers.liveParsers.get(t.row.sessionId), said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const release = vi.fn(), retry = vi.spyOn(t.live, 'retry')
  vi.spyOn(t.watcher, 'hold').mockResolvedValue({ offset: 1, expired: false, release })
  t.failReads(code); if (recovering) t.row.interpretationHold = recovering
  const revision = t.row.evidenceRevision
  expect(await t.attach.attachSession(t.row, true)).toBe(true)
  const refused = code === 'ENGINE_TRANSCRIPT_REFUSED'
  expect(said.mock.calls.flat().filter(line => String(line).includes('the re-read'))).toHaveLength(refused ? 0 : 1)
  expect(t.row.interpretationHold).toBe(refused || !recovering ? recovering : 'Waiting for transcript interpretation: the re-read could not reach its engine worker.')
  expect(t.row.evidenceRevision).toBe(revision)
  expect(release).toHaveBeenCalled(); expect(retry).toHaveBeenCalledWith(expect.objectContaining({ sessionId: 'session' }))
  if (!recovering) expect(t.normalizers.liveParsers.get(t.row.sessionId)).toBe(kept)
})

it.skipIf(win).each([undefined, 'recovering'])('a refused re-read in this process says nothing either, recovery %s', async recovering => {
  const t = setup('inline'); await t.attach.attachSession(t.row)
  const kept = t.normalizers.liveParsers.get(t.row.sessionId), said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(t.file); mkdirSync(t.file)
  if (recovering) t.row.interpretationHold = recovering
  const revision = t.row.evidenceRevision
  expect(await t.attach.attachSession(t.row, true)).toBe(true)
  expect(said.mock.calls).toEqual([])
  expect(t.row.interpretationHold).toBe(recovering)
  expect(t.row.evidenceRevision).toBe(revision)
  if (!recovering) expect(t.normalizers.liveParsers.get(t.row.sessionId)).toBe(kept)
})

const refusedLine = '[transcript] refused · not-a-file · claude · session'

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Cancel of a transcript that is not a regular file holds its row in its words, and so does its recovery', async mode => {
  const t = setup(mode, prompt('T1'), { on: true }); await t.attach.attachSession(t.row)
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(t.file); mkdirSync(t.file)
  await t.cancel(t.row.agentId)
  expect([t.row.identityHold, t.row.interpretationHold]).toEqual([TRANSCRIPT_REPLACED, undefined])
  expect(t.announce).toHaveBeenCalledExactlyOnceWith(t.row)
  t.recover()
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect([t.row.identityHold, t.row.interpretationHold]).toEqual([TRANSCRIPT_REPLACED, 'recovering'])
  expect(said.mock.calls).toEqual([[refusedLine], [refusedLine]])
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Cancel of a transcript that is not a regular file, while its row recovers, holds it in its words too', async mode => {
  const t = setup(mode, prompt('T1'), { on: true }); await t.attach.attachSession(t.row)
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(t.file); mkdirSync(t.file)
  t.row.interpretationHold = 'recovering'
  await t.cancel(t.row.agentId)
  expect([t.row.identityHold, t.row.interpretationHold]).toEqual([TRANSCRIPT_REPLACED, 'recovering'])
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Cancel of a transcript that is not a regular file leaves another hold its row has', async mode => {
  const t = setup(mode, prompt('T1'), { on: true }); await t.attach.attachSession(t.row)
  t.hold(); rmSync(t.file); mkdirSync(t.file)
  await t.cancel(t.row.agentId)
  expect(t.row.identityHold).toBe('native evidence unavailable')
  expect(t.refused).not.toHaveBeenCalled()
})

it.skipIf(win).each([
  ['inline', false], ['worker', false], ['inline', true], ['worker', true],
] as const)('%s: a reset that applies a retained Cancel to a transcript that is not a regular file holds its row in its words, once; a Stop owns it: %s', async (mode, stopping) => {
  const holds = { on: true, stopping }
  const t = setup(mode, prompt('T1'), holds); await t.attach.attachSession(t.row)
  await t.cancel(t.row.agentId)
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {}), removed = vi.spyOn(t.watcher, 'removeSession')
  rmSync(t.file); mkdirSync(t.file)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  expect(await t.attach.attachSession(t.row, true)).toBe(true) // As a compaction asks.
  if (stopping) {
    expect([t.row.identityHold, t.row.interpretationHold]).toEqual([undefined, 'Reapplying retained turn control.'])
    await vi.advanceTimersByTimeAsync(1_000)
    await vi.waitFor(() => expect(t.refused.mock.calls.length).toBeGreaterThan(1))
    expect(said.mock.calls).toEqual([])
    holds.stopping = false
    await vi.waitFor(() => expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED), { interval: 100, timeout: 5_000 })
  }
  expect([t.row.identityHold, t.row.interpretationHold]).toEqual([TRANSCRIPT_REPLACED, 'Reapplying retained turn control.'])
  expect(said.mock.calls).toEqual([[refusedLine]])
  expect(t.announce).toHaveBeenCalledExactlyOnceWith(t.row)
  const tries = removed.mock.calls.length
  await vi.advanceTimersByTimeAsync(5_000)
  expect(removed).toHaveBeenCalledTimes(tries)
})

/** The recovery of a row whose transcript is not a regular file, with the words an earlier read left on it. */
async function refusedRecovery(mode: 'inline' | 'worker', holds: { on: boolean; stopping?: boolean }) {
  const t = setup(mode, prompt('T1'), holds); await t.attach.attachSession(t.row)
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {}), removed = vi.spyOn(t.watcher, 'removeSession')
  rmSync(t.file); mkdirSync(t.file)
  t.row.interpretationHold = 'Waiting for transcript interpretation: the re-read was superseded while reading.'
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  expect(await t.attach.attachSession(t.row, true)).toBe(true)
  return { ...t, said, removed, shown: () => t.row.identityHold || t.row.interpretationHold }
}

it.skipIf(win)('a recovery read refused in this process holds its row once, in its words, and is not asked again each second', async () => {
  const t = await refusedRecovery('inline', { on: true })
  expect(t.shown()).toBe(TRANSCRIPT_REPLACED)
  expect(t.refused).toHaveBeenCalledOnce()
  expect(t.said.mock.calls).toEqual([[refusedLine]])
  expect(t.announce).toHaveBeenCalledExactlyOnceWith(t.row)
  await vi.advanceTimersByTimeAsync(5_000)
  expect(t.removed).toHaveBeenCalledOnce()
})

it.skipIf(win)('a recovery read refused in this process while a Stop owns its row is asked again, and holds it once the Stop has settled', async () => {
  const holds = { on: true, stopping: true }
  const t = await refusedRecovery('inline', holds)
  await vi.advanceTimersByTimeAsync(1_000)
  await vi.waitFor(() => expect(t.refused.mock.calls.length).toBeGreaterThan(1))
  expect(t.row.identityHold).toBeUndefined()
  expect(t.said.mock.calls).toEqual([])
  holds.stopping = false
  await vi.waitFor(() => expect(t.shown()).toBe(TRANSCRIPT_REPLACED), { interval: 100, timeout: 5_000 })
  expect(t.said.mock.calls).toEqual([[refusedLine]])
  expect(t.announce).toHaveBeenCalledExactlyOnceWith(t.row)
})

it.skipIf(win)('a recovery read refused by its worker holds its row by the link\'s own word alone', async () => {
  const t = await refusedRecovery('worker', { on: true })
  expect(t.shown()).toBe(TRANSCRIPT_REPLACED)
  expect(t.refused).not.toHaveBeenCalled()
  expect(t.said.mock.calls).toEqual([[refusedLine]])
  expect(t.announce).toHaveBeenCalledExactlyOnceWith(t.row)
})

/** A row a Stop owns, whose transcript is not a regular file; `back` makes it one again, holding `content`. */
function refusedUnderStop(content: string) {
  const holds = { on: true, stopping: true }, t = setup('inline', content, holds)
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const replace = () => { rmSync(t.file); mkdirSync(t.file) }
  /** Its next attach, a second later, however long the read of it takes. */
  const next = async () => {
    await vi.advanceTimersByTimeAsync(1_000)
    do await new Promise(done => setImmediate(done)); while (t.attach.attaches.attaching().length)
  }
  return { ...t, holds, said, replace, next, back: (now: string) => { rmSync(t.file, { recursive: true }); writeFileSync(t.file, now) } }
}
const userTurns = (t: { emit: ReturnType<typeof vi.fn> }) => t.emit.mock.calls.flatMap(([, events]) =>
  (events as Array<{ type: string; payload: { userMessage?: string } }>).filter(event => event.type === 'turn_started').map(event => event.payload.userMessage))

it.skipIf(win)('a first read refused while a Stop owns its row installs nothing, and once it is a transcript again only what is new is live', async () => {
  const t = refusedUnderStop(prompt('T1') + done)
  t.replace()
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.refused).toHaveBeenCalledOnce()
  expect([t.normalizers.liveParsers.has(t.row.sessionId), t.watcher.tails(t.row.sessionId, t.file)]).toEqual([false, false])
  t.back(prompt('T1') + done); t.holds.stopping = false
  await t.next()
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(true)
  appendFileSync(t.file, prompt('T2')); await t.watcher.pollSession(t.row.sessionId)
  expect(userTurns(t)).toEqual(['T2'])
  expect([t.row.identityHold, t.refused.mock.calls.length, t.said.mock.calls]).toEqual([undefined, 1, []])
})

it.skipIf(win)('a first read refused while a Stop owns its row holds it at the next one the Stop has settled by, and is then read no more', async () => {
  const t = refusedUnderStop(prompt('T1'))
  t.replace()
  await t.attach.attachSession(t.row)
  t.holds.stopping = false
  await t.next()
  expect([t.row.identityHold, t.refused.mock.calls.length, t.said.mock.calls]).toEqual([TRANSCRIPT_REPLACED, 2, [[refusedLine]]])
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(false)
  await vi.advanceTimersByTimeAsync(60_000)
  expect(t.refused).toHaveBeenCalledTimes(2)
})

it.skipIf(win).each([false, true])('a transcript refused between its read and its tail gets no tail, and once it is one again it goes on from where it was read, recovery %s', async recovery => {
  const t = refusedUnderStop(prompt('T1') + done)
  if (recovery) t.row.interpretationHold = 'recovering'
  t.profile.config.mockImplementationOnce(async () => t.replace())
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(false)
  expect(t.row.interpretationHold).toBe(recovery ? 'recovering' : undefined)
  if (!recovery) expect(t.normalizers.liveParsers.has(t.row.sessionId)).toBe(false)
  t.back(prompt('T1') + done + prompt('T2')); t.holds.stopping = false
  await t.next()
  expect([t.watcher.tails(t.row.sessionId, t.file), t.row.identityHold, t.row.interpretationHold]).toEqual([true, undefined, undefined])
  vi.useRealTimers()
  await t.watcher.pollSession(t.row.sessionId)
  // A recovery reads all that is there as history.
  expect(userTurns(t)).toEqual(recovery ? [] : ['T2'])
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  expect(t.said.mock.calls).toEqual([])
})

it.skipIf(win).each([true, false])('a transcript found later, and refused then, is tailed as it would have been once it is one; nothing read of it before: %s', async unseen => {
  const t = refusedUnderStop(prompt('T1') + done)
  t.row.transcriptPath = null
  await t.attach.attachSession(t.row)
  expect(t.attach.neverFoldedHistory.has(t.row.sessionId)).toBe(true)
  if (!unseen) t.attach.neverFoldedHistory.clear()
  t.row.transcriptPath = t.file; t.replace()
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(false)
  t.back(prompt('T1') + done); t.holds.stopping = false
  await t.next()
  await t.watcher.pollSession(t.row.sessionId)
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(true)
  expect(userTurns(t)).toEqual(unseen ? ['T1'] : [])
})

it.skipIf(win)('a transcript found later whose refusal holds its row is not attached again', async () => {
  const t = refusedUnderStop(prompt('T1'))
  t.row.transcriptPath = null
  await t.attach.attachSession(t.row)
  t.row.transcriptPath = t.file; t.replace(); t.holds.stopping = false
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
  expect(vi.getTimerCount()).toBe(0)
})

const recordDone = JSON.stringify({ type: 'assistant.turn_end', data: {}, id: 'end', parentId: '' }) + '\n'
/** A row whose transcript, read and tailed, is replaced by what is not a regular file, and held in its words by the
 *  next read. `back` makes it one again, as a new file holding `content`, and the row recovers as a discovery pass asks. */
async function replacedRow(mode: 'inline' | 'worker' | 'copilot', content: string) {
  const t = setup(mode === 'copilot' ? 'inline' : mode, content, { on: true })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const failed = vi.spyOn(console, 'error').mockImplementation(() => {})
  if (mode === 'copilot') t.row.engine = 'copilot'
  await t.attach.attachSession(t.row)
  t.emit.mockClear()
  const replace = () => { renameSync(t.file, `${t.file}.was`); mkdirSync(t.file) }
  const read = async () => { await t.watcher.pollSession(t.row.sessionId).catch(() => {}) }
  const back = async (now: string) => {
    // Made while what was there still is: Linux may give a removed file's inode to the next one, which is then that file.
    writeFileSync(`${t.file}.new`, now)
    rmSync(t.file, { recursive: true, force: true }); renameSync(`${t.file}.new`, t.file)
    t.recover(t.row.identityHold === TRANSCRIPT_REPLACED ? TRANSCRIPT_BACK : 'recovering')
    await t.attach.attachSession(t.row, true)
  }
  /** What is written from now on is live. */
  const later = async (line: string) => {
    appendFileSync(t.file, line); await t.watcher.pollSession(t.row.sessionId)
    return userTurns(t)
  }
  return { ...t, failed, replace, read, back, later }
}
/** It goes on: no hold is left, its turn is as the transcript says, and the next one is live. */
async function goesOn(t: Awaited<ReturnType<typeof replacedRow>>, open: boolean, next: string) {
  expect([t.row.identityHold, t.row.interpretationHold]).toEqual([undefined, undefined])
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(open)
  expect(await t.later(next)).toEqual(['next'])
}

const replacedModes = [['inline', prompt, done], ['worker', prompt, done], ['copilot', record, recordDone]] as const
it.skipIf(win).each(replacedModes)('%s: a Stop of a row held so is about history, and its turn is read back once the transcript is one again', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace(); await t.read()
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  await t.back(turn('T1') + end)
  expect(t.settled).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  await goesOn(t, false, turn('next'))
})

it.skipIf(win).each(replacedModes)('%s: two turns ended while a row is held so are both history', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace(); await t.read()
  for (let turns = 0; turns < 2; turns++) t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  await t.back(turn('T1') + end + turn('T2') + end)
  expect(t.settled).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  await goesOn(t, false, turn('next'))
})

it.skipIf(win).each(replacedModes)('%s: a Stop whose own read holds its row so is about history too', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace()
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  await vi.waitFor(() => expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED))
  // Claude Code's, refused by its worker, says so and ends; the others' find their row held.
  await vi.waitFor(() => expect(mode === 'worker' ? t.failed.mock.calls.length : 1).toBe(1))
  await t.back(turn('T1') + end)
  await goesOn(t, false, turn('next'))
})

it.skipIf(win).each(replacedModes.flatMap(([mode, turn, end]) => (['replaced', 'missing', 'a transcript again'] as const)
  .map(is => [mode, is, turn, end] as const)))('%s: a Cancel of a row held so does all a Cancel does, and leaves nothing to resolve: its transcript is %s', async (mode, is, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace(); await t.read()
  if (is !== 'replaced') rmSync(t.file, { recursive: true })
  if (is === 'a transcript again') writeFileSync(t.file, turn('T1'))
  t.cancels.turnStartedAt.set(t.row.sessionId, 1)
  expect(await t.cancel(t.row.agentId)).toBe(true)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  expect(t.cancels.input.cancel).toHaveBeenCalledExactlyOnceWith(t.row.agentId, expect.any(Function), 'app')
  expect(t.cancels.device.turnEnded).toHaveBeenCalledExactlyOnceWith(t.row.agentId, true)
  for (const told of [t.cancels.stopHeartbeat, t.cancels.mirror.cancel, t.cancels.tell]) {
    expect(told).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  }
  // Its key read nothing of the screen: a question asked is read as at a turn's end (#6141).
  expect(t.cancels.questionWatcher.linger).toHaveBeenCalledExactlyOnceWith(t.row.sessionId, 'turn')
  expect(t.cancels.turnActivity.observe).toHaveBeenCalledExactlyOnceWith(t.row.sessionId, 'turn_ended')
  expect(t.cancels.turnStartedAt.size).toBe(0)
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
  await t.back(turn('T1') + end)
  await goesOn(t, false, turn('next'))
})

// Its transcript may hold no end of the turn it ended: the engine wrote that elsewhere, or not at all.
it.skipIf(win).each((['inline', 'worker'] as const).flatMap(mode => ([
  ['open when it was made', -60_000, false], ['begun after it', 60_000, true], ['begun nobody says when', undefined, true],
] as const).map(([turn, at, open]) => [mode, turn, at, open] as const)))('%s: a Cancel of a row held so ends the turn %s, or leaves it', async (mode, _turn, at, open) => {
  const t = await replacedRow(mode, prompt('T1'))
  t.replace(); await t.read()
  await t.cancel(t.row.agentId)
  const line = JSON.stringify({ ...JSON.parse(prompt('T1')), ...(at === undefined ? {} : { timestamp: new Date(Date.now() + at).toISOString() }) }) + '\n'
  await t.back(line)
  expect(t.settled).not.toHaveBeenCalled()
  await goesOn(t, open, prompt('next'))
  t.restartWorker(); await t.watcher.pollSession(t.row.sessionId)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: the turn a Cancel of a row held so ended is over at each later reading too: a reset\'s, and another hold\'s recovery', async mode => {
  const t = await replacedRow(mode, prompt('T1'))
  t.replace(); await t.read()
  await t.cancel(t.row.agentId)
  await t.back(JSON.stringify({ ...JSON.parse(prompt('T1')), timestamp: new Date(Date.now() - 60_000).toISOString() }) + '\n')
  await t.attach.attachSession(t.row, true) // As a compaction asks.
  expect([t.row.interpretationHold, t.normalizers.sessionTurnOpen(t.row.sessionId)]).toEqual([undefined, false])
  t.hold(); t.recover(); await t.attach.attachSession(t.row, true)
  await goesOn(t, false, prompt('next'))
})

it.skipIf(win).each(replacedModes)('%s: a Cancel of a row held so resolves what an earlier Stop and Cancel left', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.attach.afterStop(t.row); await t.cancel(t.row.agentId); t.attach.afterStop(t.row)
  t.replace(); await t.read()
  await t.cancel(t.row.agentId)
  await t.back(turn('T1') + end)
  await goesOn(t, false, turn('next'))
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Cancel that itself finds the transcript replaced leaves nothing to resolve, held or while a Stop owns its row', async mode => {
  for (const stopping of [false, true]) {
    const holds = { on: true, stopping }, t = setup(mode, prompt('T1'), holds)
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    await t.attach.attachSession(t.row)
    renameSync(t.file, `${t.file}.was`); mkdirSync(t.file)
    await t.cancel(t.row.agentId)
    expect(t.row.identityHold).toBe(stopping ? undefined : TRANSCRIPT_REPLACED)
    rmSync(t.file, { recursive: true }); writeFileSync(t.file, prompt('T1') + done)
    holds.stopping = false
    t.recover(); await t.attach.attachSession(t.row, true)
    expect([t.row.identityHold, t.row.interpretationHold]).toEqual([undefined, undefined])
    t.attach.forget(t.row.sessionId)
  }
})

/** The ends of a turn an attach told, and how. */
const toldEnds = (t: { emit: ReturnType<typeof vi.fn> }) => t.emit.mock.calls.flatMap(([, events, read]) =>
  (events as Array<{ type: string; payload: unknown }>).filter(event => event.type === 'turn_ended').map(event => [event.payload, read]))

it.skipIf(win).each(replacedModes)('%s: a turn that ended while its row was held so is told over, as history, before anything new, and then settled', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace(); await t.read()
  t.profile.config.mockRejectedValueOnce(new Error('configuration unavailable'))
  await t.back(turn('T1') + end)
  if (mode !== 'copilot') { // Its first try failed.
    expect([toldEnds(t), typeof t.row.interpretationHold]).toEqual([[], 'string'])
    t.row.interpretationHold = 'Waiting for transcript interpretation: another failure.'
    await t.attach.attachSession(t.row, true)
  }
  expect(toldEnds(t)).toEqual([[{}, { replay: true }]])
  expect(t.settled).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  expect(t.settled.mock.invocationCallOrder[0]).toBeGreaterThan(t.emit.mock.invocationCallOrder[0])
  await goesOn(t, false, turn('next'))
})

it.skipIf(win).each(replacedModes)('%s: a Stop of a row held so has its turn told over, another cause holding the row by the time it recovers too', async (mode, turn, end) => {
  const t = await replacedRow(mode, turn('T1'))
  t.replace(); await t.read()
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  t.hold()
  await t.back(turn('T1') + end)
  expect(toldEnds(t)).toEqual([[{}, { replay: true }]])
  await goesOn(t, false, turn('next'))
})

it.skipIf(win)('copilot: a turn aborted while its row was held so is told aborted, and not settled', async () => {
  const t = await replacedRow('copilot', record('T1'))
  t.replace(); await t.read()
  await t.back(record('T1') + JSON.stringify({ type: 'abort', data: { reason: 'user_abort' }, id: 'abort', parentId: '' }) + '\n')
  expect(toldEnds(t)).toEqual([[{ aborted: true }, { replay: true }]])
  expect(t.settled).not.toHaveBeenCalled()
})

it.skipIf(win).each(replacedModes.flatMap(([mode, turn, end]) => ([
  ['it is still open', turn('T1'), false, true], ['a later one is open', turn('T1') + end + turn('T2'), false, true], ['it was cancelled', turn('T1') + end, true, true],
  ['it had ended before', turn('T1') + end, false, true], ['its row was held for another cause', turn('T1') + end, false, false],
] as const).map(([why, now, cancelled, replaced]) => [mode, why, now, cancelled, replaced, turn, end] as const)))('%s: no turn is told over when %s', async (mode, why, now, cancelled, replaced, turn, end) => {
  const t = await replacedRow(mode, why === 'it had ended before' ? turn('T1') + end : turn('T1'))
  if (replaced) { t.replace(); await t.read() } else t.hold()
  if (cancelled) await t.cancel(t.row.agentId)
  await t.back(now)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(t.emit).not.toHaveBeenCalled()
})

it.skipIf(win).each(replacedModes.flatMap(([mode, turn, end]) => (['begun before', 'begun and ended', 'begun before, and another'] as const)
  .map(when => [mode, when, turn, end] as const)))('%s: the recap of a turn %s while its row was held so reaches the person, as history', async (mode, when, turn, end) => {
  const before = when !== 'begun and ended', t = await replacedRow(mode, before ? turn('T1') : '')
  const core = fakeCore({ dataDir: mkdtempSync(join(tmpdir(), 'attach-recaps-')) })
  cleanups.push(async () => rmSync(core.dataDir, { recursive: true, force: true }))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.mocked(core.transcripts.lastTurn).mockResolvedValue({ assistantText: 'The fix is in.', userMessage: 'what is the fix?' } as never)
  const recaps = createRecaps(core, { recapForce: false, recapWithoutDevice: () => true, decideTier: async () => ({ tier: 'list', by: 'test', detail: '', ms: 0 }) })
  const about = { sessionId: t.row.sessionId, agentId: t.row.agentId, name: 'app', subagent: false }, watchers = { device: true, active: true }
  const told = (events: unknown, replay: boolean) => recaps.port.lifecycle({ kind: 'events', session: about, events: events as never, replay }, watchers)
  if (before) told([{ type: 'turn_started', payload: { userMessage: 'what is the fix?' } }], false)
  t.emit.mockImplementation((_id: string, events: unknown, read?: { replay?: boolean }) => told(events, !!read?.replay))
  t.settled.mockImplementation(() => recaps.port.lifecycle({ kind: 'settled', session: about }, watchers))
  t.replace(); await t.read()
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  await t.back(turn('T1') + end + (when === 'begun before, and another' ? turn('T2') + end : ''))
  await vi.waitFor(() => expect(recaps.port.recaps(t.row.sessionId)).toMatchObject({ busy: false, history: [expect.any(String)] }), { timeout: DONE_QUIET_MS + 5_000 })
  const cards = vi.mocked(core.clients.turnCard).mock.calls.map(([frame]) => frame.payload as { kind: string; text?: string; notification?: unknown })
  expect(cards.filter(card => card.kind === 'summary')).toEqual([expect.objectContaining({ text: 'The fix is in.', notification: null })])
})

// Every other hold is as it was.
it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Stop and a Cancel of a row held for another cause wait to be resolved, its transcript replaced or not', async mode => {
  for (const replaced of [false, true]) {
    for (const control of ['stop', 'cancel'] as const) {
      const t = await replacedRow(mode, prompt('T1'))
      if (replaced) t.replace()
      t.hold()
      if (control === 'stop') t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
      else await t.cancel(t.row.agentId)
      await t.back(prompt('T1') + done)
      const words = control === 'stop' ? 'Stop could not be matched' : replaced ? 'the transcript was replaced or truncated' : 'control boundary'
      expect(t.row.interpretationHold, `${control} ${replaced}`).toContain(words)
      t.attach.forget(t.row.sessionId)
    }
  }
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a Stop once the row recovers is matched as any', async mode => {
  const t = await replacedRow(mode, prompt('T1'))
  t.replace(); await t.read()
  rmSync(t.file, { recursive: true }); writeFileSync(t.file, prompt('T1'))
  t.recover()
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
  expect(t.row.interpretationHold).toContain('Stop could not be matched')
})

it.skipIf(win).each(['inline', 'worker'] as const)('%s: a row whose hold could not be announced is held, and its refused read is as any', async mode => {
  const t = setup(mode, prompt('T1'), { on: true })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t.announce.mockImplementation(() => { throw new Error('no one to tell') })
  rmSync(t.file); mkdirSync(t.file)
  if (mode === 'worker') await expect(t.live.prepare(t.row, { live: false }, () => {})).rejects.toMatchObject({ code: 'ENGINE_TRANSCRIPT_REFUSED' })
  else expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
})

// Its worker may connect again before a discovery pass finds the transcript regular, and then follows it: while the row
// is held nothing of that is taken, so it is history to the stream its recovery opens.
it.skipIf(win).each(['the same file', 'another file'])('what another engine\'s worker that connected again reads before its row recovers is history: %s at its path', async which => {
  const t = setup('inline', record('T1'), { on: true })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t.row.engine = 'copilot'
  await t.attach.attachSession(t.row)
  const sent = userTurns(t)
  renameSync(t.file, `${t.file}.was`); mkdirSync(t.file)
  await t.others.streams.drain(t.row.sessionId)
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
  t.others.streams.disconnected()
  rmSync(t.file, { recursive: true })
  if (which === 'the same file') renameSync(`${t.file}.was`, t.file)
  else writeFileSync(t.file, record('T1'))
  appendFileSync(t.file, record('T2'))
  const load = vi.spyOn(t.others.worker, 'open')
  t.others.streams.connected()
  await vi.waitFor(() => expect(load.mock.settledResults[0]?.type).toBe(which === 'the same file' ? 'fulfilled' : 'rejected'))
  appendFileSync(t.file, record('T3'))
  await t.others.streams.drain(t.row.sessionId)
  t.recover(); await t.attach.attachSession(t.row)
  expect(t.row.interpretationHold).toBeUndefined()
  expect(userTurns(t)).toEqual(sent)
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  appendFileSync(t.file, record('T4'))
  await t.others.streams.drain(t.row.sessionId)
  expect(userTurns(t)).toEqual([...sent, 'T4'])
})

it.skipIf(win)('a first read refused in this process holds its row and leaves nothing installed for it', async () => {
  const t = setup('inline', prompt('T1'), { on: true }), said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  rmSync(t.file); mkdirSync(t.file)
  expect(await t.attach.attachSession(t.row)).toBe(true)
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
  expect(said.mock.calls).toEqual([[refusedLine]])
  expect(t.normalizers.liveParsers.has(t.row.sessionId)).toBe(false)
  expect(t.watcher.tails(t.row.sessionId, t.file)).toBe(false)
})

// The engines whose Stop closes their turn, and those whose records alone do. None of these says that it is over.
const line = (value: unknown) => JSON.stringify(value) + '\n'
const ownRecords = {
  cursor: (text: string) => line({ role: 'user', message: { content: [{ type: 'text', text }] } }),
  copilot: record,
  agy: (text: string) => line({ step_index: 0, type: 'USER_INPUT', content: `<USER_REQUEST>${text}</USER_REQUEST>` }),
  commandcode: (text: string) => line({ type: 'message', id: text, message: { role: 'user', content: [{ type: 'text', text }], meta: { source: 'user' } } }),
  devin: (text: string) => line({ message_id: text, role: 'user', content: text }),
  opencode: (text: string) => text,
  kilo: (text: string) => text,
  grok: (text: string) => line({ params: { update: { sessionUpdate: 'user_message_chunk', content: { text } } } }),
  pi: (text: string) => line({ type: 'message', message: { role: 'user', content: text } }),
  omp: (text: string) => line({ type: 'message', message: { role: 'user', content: text } }),
  amp: (text: string) => line({ t: 'turn_start', message: text }),
  muse: (text: string) => line({ payload: { kind: 'run', event: { kind: 'started', prompt: text } } }),
} as const
type OwnEngine = keyof typeof ownRecords
const stopEngines = ['cursor', 'copilot', 'agy', 'commandcode', 'devin'] as const, noStopEngines = ['grok', 'pi', 'omp', 'amp', 'muse'] as const
const fileEngines = stopEngines.filter(engine => engine !== 'devin')

/** A row of theirs, followed, a turn begun in it. Devin's, OpenCode's and Kilo's have a store, and no transcript. */
async function ownRow(engine: OwnEngine, pane?: string) {
  const root = mkdtempSync(join(tmpdir(), 'attach-store-')), store = join(root, 'sessions.db')
  const turn = ownRecords[engine], t = setup('inline', '', { on: true, pane, ...(engine === 'devin' || engine === 'opencode' || engine === 'kilo' ? { store } : {}) })
  cleanups.push(async () => { closeSqliteHandles(); rmSync(root, { recursive: true, force: true }) })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  t.row.engine = engine
  const sql = (statement: string) => {
    const db = new (builtinSqlite()!)(store, { readOnly: false })
    try { db.exec(statement) } finally { db.close() }
  }
  if (engine === 'devin') {
    t.row.transcriptPath = null
    sql('CREATE TABLE message_nodes (row_id INTEGER PRIMARY KEY AUTOINCREMENT, session_id TEXT NOT NULL, chat_message TEXT NOT NULL)')
  }
  // OpenCode's and Kilo's store: a prompt is a user message with its text part, or a picture alone when it has no text;
  // DONE is an answer that finished.
  let rows = 0
  if (engine === 'opencode' || engine === 'kilo') {
    t.row.transcriptPath = null
    sql('CREATE TABLE message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, data TEXT)')
    sql('CREATE TABLE part (id TEXT PRIMARY KEY, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT)')
  }
  const message = (text: string) => {
    rows++
    const done = text === 'DONE', parts = done ? [{ type: 'text', text: 'ok' }, { type: 'step-finish', reason: 'stop' }]
      : text ? [{ type: 'text', text }] : [{ type: 'file', mime: 'image/png', filename: 'a.png' }]
    sql(`INSERT INTO message VALUES ('msg_${rows}', '${t.row.sessionId}', ${rows}, '${JSON.stringify({ role: done ? 'assistant' : 'user' })}')`)
    parts.forEach((part, i) => sql(`INSERT INTO part VALUES ('prt_${rows}_${i}', 'msg_${rows}', '${t.row.sessionId}', ${rows * 10 + i}, '${JSON.stringify(part)}')`))
  }
  const writes = (text: string) => engine === 'opencode' || engine === 'kilo' ? message(text) : engine === 'devin'
    ? sql(`INSERT INTO message_nodes (session_id, chat_message) VALUES ('${t.row.sessionId}', '${text.trim()}')`) : appendFileSync(t.file, text)
  const read = () => t.others.streams.drain(t.row.sessionId)
  const own = { ...t, writes, read, turn, startedAt: t.cancels.turnStartedAt,
    begins: async (text: string) => { writes(turn(text)); await read() },
    readsAgain: () => t.attach.attachSession(t.row, true),
    recovers: async (words?: string) => { t.recover(words); await t.attach.attachSession(t.row, true) },
    held: () => t.row.identityHold ?? t.row.interpretationHold,
    open: () => t.normalizers.sessionTurnOpen(t.row.sessionId),
    cancels: () => t.cancel(t.row.agentId),
    stop: async () => t.hooks.onTurnStop({ sessionId: t.row.sessionId }),
    /** Its Stop, until it has closed its turn. */
    stops: async () => {
      const closed = t.stopLog.mock.calls.length
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      await own.stop()
      await until(() => t.stopLog.mock.calls.length > closed, async () => { await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS) })
      vi.useRealTimers()
      expect(own.open()).toBe(false)
    } }
  await t.attach.attachSession(t.row)
  await own.begins('T1')
  expect([userTurns(t), own.open()]).toEqual([['T1'], true])
  return own
}
type OwnRow = Awaited<ReturnType<typeof ownRow>>
/** No attach of it is left. */
const settled = (t: { attach: ReturnType<typeof createAttach> }) => until(() => !t.attach.attaches.attaching().length)
/** Its transcript is replaced, and its row held so by the next read. */
const replaced = async (t: OwnRow) => {
  renameSync(t.file, `${t.file}.was`); notAFile(t.file)
  await t.read()
  expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
}
/** It is back, and its row recovers as a discovery pass asks. */
const isBack = async (t: OwnRow) => { renameSync(`${t.file}.was`, t.file); await t.recovers(TRANSCRIPT_BACK) }
/** It is back, and this comes once it is opened, before its row has recovered. */
const backAs = async (t: OwnRow, comes: () => Promise<unknown>) => {
  const { open } = t.others.streams
  vi.spyOn(t.others.streams, 'open').mockImplementationOnce(async (...args) => {
    const opened = await open(...args)
    await comes()
    return opened
  })
  await isBack(t)
}
/** It is back, its first read fails, and this comes then. */
const backUnread = async (t: OwnRow, comes: () => Promise<unknown>) => {
  vi.spyOn(t.others.streams, 'open').mockRejectedValueOnce(new Error('its reader failed'))
  await isBack(t)
  expect(t.row.interpretationHold).toBe('Waiting for transcript interpretation: its reader failed')
  await comes()
}
const controls: Record<string, (t: OwnRow) => Promise<unknown>> = {
  'its turn closed by its Stop': async t => { await t.stops(); await replaced(t); await isBack(t) },
  'its turn closed by its Stop, then a Cancel': async t => { await t.stops(); await t.cancels(); await replaced(t); await isBack(t) },
  'its turn cancelled': async t => { await t.cancels(); await replaced(t); await isBack(t) },
  'its turn closed by its Stop, and one as it is read again': async t => { await t.stops(); await replaced(t); await backAs(t, t.stop) },
  'its turn closed by its Stop, and one after a read that failed': async t => { await t.stops(); await replaced(t); await backUnread(t, t.stop) },
  'its turn closed by its Stop, and a Cancel as it is read again': async t => { await t.stops(); await replaced(t); await backAs(t, t.cancels) },
  'its turn closed by its Stop, and a Cancel after a read that failed': async t => { await t.stops(); await replaced(t); await backUnread(t, t.cancels) },
  'a Stop as it is read again': async t => { await replaced(t); await backAs(t, t.stop) },
  'a Stop after a read that failed': async t => { await replaced(t); await backUnread(t, t.stop) },
  'a Cancel as it is read again': async t => { await replaced(t); await backAs(t, t.cancels) },
  'a Cancel after a read that failed': async t => { await replaced(t); await backUnread(t, t.cancels) },
  'a Cancel as it is read again, half a record at its end': async t => {
    await replaced(t)
    await backAs(t, async () => { t.writes('{'); await t.cancels(); t.writes('}\n') })
  },
}
it.skipIf(win).each(fileEngines.flatMap(engine => Object.keys(controls).map(control => [engine, control] as const)))('%s: a transcript that was replaced, then is back, holds its row no more, and the next turn is live: %s', async (engine, control) => {
  const t = await ownRow(engine)
  await controls[control](t)
  // A Stop asks for another read itself, and any read that failed is tried again a second later.
  await settled(t)
  if (t.row.interpretationHold) await t.readsAgain()
  expect(t.held()).toBeUndefined()
  expect([userTurns(t), toldEnds(t).length]).toEqual([['T1'], control.startsWith('its turn closed') ? 1 : 0])
  expect(t.settled).not.toHaveBeenCalled()
  await t.begins('next')
  expect([t.open(), userTurns(t)]).toEqual([true, ['T1', 'next']])
  await t.stops()
})

it.skipIf(win).each(fileEngines.flatMap(engine => [[engine, 'its first'], [engine, 'the one after another its Stop closed']] as const))('%s: a turn running when its transcript was replaced is open once it is back, and ends by its Stop: %s', async (engine, which) => {
  const t = await ownRow(engine), turns = which === 'its first' ? ['T1'] : ['T1', 'T2']
  if (turns.length > 1) { await t.stops(); await t.begins('T2') }
  await replaced(t); await isBack(t)
  expect(t.held()).toBeUndefined()
  expect([t.open(), userTurns(t), toldEnds(t).length]).toEqual([true, turns, turns.length - 1])
  await t.stops()
  expect([userTurns(t), toldEnds(t).length]).toEqual([turns, turns.length])
})

it.skipIf(win).each(fileEngines)('%s: a Cancel while its row is held so leaves nothing held, and nothing of the turn is told again', async engine => {
  const t = await ownRow(engine)
  await replaced(t)
  await t.cancels()
  expect(t.open()).toBe(false)
  await isBack(t)
  // It is kept: no later reading of the row tells the turn as begun again either.
  for (let reads = 0; reads < 2; reads++) {
    expect([t.held(), t.open(), userTurns(t), toldEnds(t)]).toEqual([undefined, true, ['T1'], []])
    await t.readsAgain()
  }
  await t.begins('next')
  expect([t.open(), userTurns(t)]).toEqual([true, ['T1', 'next']])
})

it.skipIf(win).each(noStopEngines)('%s: a Cancel before its transcript was replaced holds its row no more once it is back', async engine => {
  const t = await ownRow(engine)
  await t.cancels()
  await replaced(t); await isBack(t)
  expect([t.held(), userTurns(t), toldEnds(t)]).toEqual([undefined, ['T1'], []])
  await t.begins('next')
  expect([t.open(), userTurns(t)]).toEqual([true, ['T1', 'next']])
})

const befores: Record<string, (t: OwnRow) => Promise<unknown>> = {
  'nothing before': async () => {},
  'its turn closed by its Stop': t => t.stops(),
  'a Cancel': t => t.cancels(),
}
it.skipIf(win).each(fileEngines.flatMap(engine => Object.keys(befores).map(before => [engine, before] as const)))('%s: a turn not read yet is told as begun when the row is read again, its transcript back: %s', async (engine, before) => {
  const t = await ownRow(engine)
  await befores[before](t)
  await replaced(t); await isBack(t)
  t.writes(t.turn('T2'))
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'T2']])
})

/** What says that a turn is over, once its transcript is back: its own record, or an idle pane. */
const ownEnds = { cursor: line({ type: 'turn_ended', status: 'success' }), copilot: recordDone, agy: '',
  commandcode: line({ type: 'message', id: 'a', message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stopReason: 'stop' } }) }
it.skipIf(win).each(fileEngines.flatMap(engine => (['Stop', 'Cancel'] as const).map(which => [engine, which] as const)))('%s: a turn that ended while its row was held so is told over once, as history, whatever an earlier %s left', async (engine, which) => {
  const t = await ownRow(engine, '? for shortcuts')
  await (which === 'Stop' ? t.stops() : t.cancels())
  await t.begins('T2')
  t.emit.mockClear()
  await replaced(t)
  appendFileSync(`${t.file}.was`, ownEnds[engine])
  await t.stop()
  await isBack(t)
  expect([t.held(), t.open(), userTurns(t), toldEnds(t)]).toEqual([undefined, false, [], [[{}, { replay: true }]]])
  expect(t.settled).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  await t.begins('next')
  expect([userTurns(t), toldEnds(t).length]).toEqual([['next'], 1])
})

it.skipIf(win).each(fileEngines)('%s: a Stop after its transcript was read again holds its row as any does, at its next recovery', async engine => {
  const t = await ownRow(engine)
  await replaced(t)
  // Kept, and what came before it with it.
  await t.cancels()
  await isBack(t)
  await t.begins('T2')
  await t.stops()
  await t.recovers(recovering)
  expect(t.held()).toBe(unmatched)
})

const waits = (why: string) => `Waiting for transcript interpretation: ${why}`
const unmatched = waits('Stop could not be matched to its turn; Cancel can resolve this hold')
/** Claude Code's keep what they had to resolve: its reader replays a Cancel where it came. */
const claudeModes = ['inline', 'worker'] as const
/** How long a Stop waits on its worker's answer, in real time: well within `until`'s own limit, so a stuck request is named. */
const ANSWER_MS = 10_000
async function claudeRow(mode: typeof claudeModes[number], stopped: boolean) {
  const t = setup(mode, prompt('T1'), { on: true })
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  await t.attach.attachSession(t.row)
  if (stopped) {
    // Its reads are slow, as on a loaded machine. The clock moves on only while its worker owes no answer: a read the
    // worker is still making would otherwise pass its deadline on this clock, and the worker would exit (#4992).
    const { open } = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')
    vi.mocked(nativeReads.open).mockImplementation(async (...args) => { await new Promise(done => realTimeout(done, 50)); return open(...args) })
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    t.hooks.onTurnStop({ sessionId: t.row.sessionId })
    await until(() => !t.normalizers.sessionTurnOpen(t.row.sessionId), async () => {
      const ask = t.asking()
      if (!ask) await vi.advanceTimersByTimeAsync(STOP_HOOK_GRACE_MS)
      else if (performance.now() - ask.at > ANSWER_MS) throw new Error(`its worker did not answer ${ask.type} in ${ANSWER_MS} ms`)
    })
    vi.useRealTimers()
    vi.mocked(nativeReads.open).mockReset()
  }
  return { ...t, held: () => t.row.identityHold ?? t.row.interpretationHold, open: () => t.normalizers.sessionTurnOpen(t.row.sessionId),
    replaced: async () => {
      renameSync(t.file, `${t.file}.was`); notAFile(t.file)
      await t.watcher.pollSession(t.row.sessionId).catch(() => {})
      expect(t.row.identityHold).toBe(TRANSCRIPT_REPLACED)
    },
    back: async () => { renameSync(`${t.file}.was`, t.file); t.recover(TRANSCRIPT_BACK); await t.attach.attachSession(t.row, true) } }
}
it.skipIf(win).each(claudeModes.flatMap(mode => (['before it was replaced', 'as it is read again', 'after a read of it that failed'] as const)
  .map(when => [mode, when] as const)))('%s: a Stop %s is kept as it was: the row is held for it, and a Cancel clears it', async (mode, when) => {
  const t = await claudeRow(mode, when === 'before it was replaced'), stop = () => t.hooks.onTurnStop({ sessionId: t.row.sessionId })
  await t.replaced()
  if (when === 'as it is read again') t.profile.config.mockImplementationOnce(async () => stop())
  if (when === 'after a read of it that failed') t.profile.config.mockRejectedValueOnce(new Error('configuration unavailable'))
  await t.back()
  if (when === 'after a read of it that failed') { expect(t.row.interpretationHold).toBeTruthy(); stop() }
  await settled(t)
  await t.attach.attachSession(t.row, true)
  expect(t.held()).toBe(unmatched)
  await t.cancel(t.row.agentId)
  await t.attach.attachSession(t.row, true)
  expect([t.held(), t.open()]).toEqual([undefined, false])
})
it.skipIf(win).each(claudeModes.flatMap(mode => (['before it was replaced', 'as it is read again', 'after a read of it that failed'] as const)
  .map(when => [mode, when] as const)))('%s: a Cancel %s is kept as it was: the turn it ended is over, at each later reading too', async (mode, when) => {
  const t = await claudeRow(mode, false), cancel = () => t.cancel(t.row.agentId)
  if (when === 'before it was replaced') await cancel()
  await t.replaced()
  if (when === 'as it is read again') t.profile.config.mockImplementationOnce(async () => { await cancel() })
  if (when === 'after a read of it that failed') t.profile.config.mockRejectedValueOnce(new Error('configuration unavailable'))
  await t.back()
  if (when === 'after a read of it that failed') { expect(t.row.interpretationHold).toBeTruthy(); await cancel() }
  for (let times = 0; times < 2; times++) {
    await t.attach.attachSession(t.row, true)
    expect([t.held(), t.open()]).toEqual([undefined, false])
  }
  expect(t.settled).not.toHaveBeenCalled()
})

/** Its reader's hold, kept until it goes: its reader tries again after a second. */
const readerHolds = async (t: OwnRow, state: keyof typeof OTHER_ENGINE_STATES, comes: () => unknown) => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  await comes()
  await until(() => t.row.identityHold === OTHER_ENGINE_STATES[state])
}
const readerBack = async (t: OwnRow) => {
  await vi.advanceTimersByTimeAsync(1_000)
  await until(() => !t.row.identityHold && !t.attach.attaches.attaching().length, async () => { await vi.advanceTimersByTimeAsync(10) })
  vi.useRealTimers()
}
/** What a row has unresolved when it recovers, and the words it is held in then: a transcript's, and Devin's. A Cancel
 *  lets the row go: it is replayed where it came, Devin's closes the turn its reading leaves open, and agy's pane says
 *  whether its turn is over. Nothing is kept of a Cancel of a row with no transcript while nothing holds it. */
const unresolved = {
  'a Stop before it': { before: (t: OwnRow) => t.stops(), words: unmatched, store: unmatched },
  'a Stop under it': { under: (t: OwnRow) => t.stop(), words: unmatched, store: unmatched },
  'a Cancel before it': { before: (t: OwnRow) => t.cancels(), words: undefined, store: undefined },
  'a Cancel under it': { under: (t: OwnRow) => t.cancels(), words: undefined, store: undefined },
}
type Unresolved = keyof typeof unresolved
type Words = Partial<Record<Unresolved, string | null>>
interface Cause { engines?: readonly OwnEngine[]; words?: Words; store?: Words; comes(t: OwnRow): unknown; goes(t: OwnRow): Promise<unknown> }
const recovering = 'Waiting for transcript interpretation to recover.', incomplete = waits('the transcript boundary is an incomplete record')
const none: Words = { 'a Stop before it': null, 'a Stop under it': null, 'a Cancel before it': null, 'a Cancel under it': null }
/** Every other cause that holds a row of theirs: as it comes, as it goes, and where its words are others (null: none). */
const causes: Record<string, Cause> = {
  'native evidence that cannot be read': { comes: t => t.hold(), goes: t => t.recovers(recovering) },
  'a binding another process wrote': { comes: t => { t.hold(); t.row.identityHold = 'Waiting for native evidence after a concurrent binding write.' },
    goes: t => t.recovers(recovering) },
  // It goes on from where it was taken: nothing is read again.
  'its reader, gone': { words: none, store: none,
    comes: t => readerHolds(t, 'unavailable', () => t.others.streams.disconnected()), goes: t => { t.others.streams.connected(); return readerBack(t) } },
  'its reader, gone as it was asked': { comes: t => readerHolds(t, 'unavailable', () => {
    vi.spyOn(t.others.worker, 'open').mockImplementationOnce(async () => null)
    return t.readsAgain()
  }), goes: readerBack },
  'its stream, lost by its reader': { comes: t => readerHolds(t, 'lost', () => {
    t.others.worker.forget(t.others.worker.all()[0].token)
    return t.read()
  }), goes: readerBack },
  'its transcript, changed while its reader was gone': { engines: fileEngines, words: { 'a Cancel before it': waits('the transcript no longer matches the control boundary') },
    comes: t => readerHolds(t, 'rewritten', () => {
      t.others.streams.disconnected()
      writeFileSync(t.file, t.turn('T0') + t.turn('T1'))
      t.others.streams.connected()
    }), goes: readerBack },
  'a recovery': { comes: t => t.recover(recovering), goes: t => t.readsAgain() },
  'a recovery that failed': { comes: async t => {
    vi.spyOn(t.others.streams, 'open').mockRejectedValueOnce(new Error('its reader failed'))
    await t.recovers(recovering)
  }, goes: t => t.readsAgain() },
  'a Cancel whose place cannot be read': { engines: fileEngines, words: { 'a Stop before it': incomplete, 'a Stop under it': incomplete, 'a Cancel before it': incomplete },
    comes: async t => {
      t.writes('{')
      await t.cancels()
      await settled(t)
      t.writes('}\n')
    }, goes: t => t.readsAgain() },
  'a Stop admitted late': { words: { 'a Cancel before it': unmatched }, store: { 'a Cancel before it': unmatched }, comes: t => expect(t.attach.holdAdmissionStop(t.row, true)).toBe(true), goes: t => t.readsAgain() },
}
it.each(Object.keys(causes).flatMap(cause => (causes[cause].engines ?? stopEngines).flatMap(engine => (Object.keys(unresolved) as Unresolved[])
  // A Cancel kept holds the row before its reader is asked.
  .filter(control => !(cause === 'its reader, gone as it was asked' && control === 'a Cancel before it' && engine !== 'devin'))
  .map(control => [engine, cause, control] as const))))('%s: a row held by %s is held as it was once it recovers, with %s', async (engine, cause, control) => {
  const t = await ownRow(engine), { comes, goes } = causes[cause], left: { before?(t: OwnRow): unknown; under?(t: OwnRow): unknown } = unresolved[control]
  await left.before?.(t)
  await comes(t)
  expect(t.held()).toBeTruthy()
  await left.under?.(t)
  await goes(t)
  await settled(t)
  const kept = engine === 'devin' ? 'store' : 'words', own = causes[cause][kept]?.[control]
  expect(t.held()).toBe(own === undefined ? unresolved[control][kept] : own ?? undefined)
})

/** As the funnel does (core/turns/funnel.ts): a turn told begun is the one a Cancel tells over, and told over it is no more. */
const funnel = (t: OwnRow) => {
  if (t.open()) t.startedAt.set(t.row.sessionId, Date.now())
  t.followed.at = undefined
  t.emit.mockImplementation((id: string, events: Array<{ type: string }>) => {
    for (const event of events) {
      if (event.type === 'turn_started') t.startedAt.set(id, Date.now())
      if (event.type === 'turn_ended') t.startedAt.delete(id)
    }
  })
}
/** The engine's own end of a turn, written after the Cancel: Devin's in its store. */
const lateEnds = { ...ownEnds, devin: line({ message_id: 'late', role: 'assistant', content: 'done', metadata: { finish_reason: 'stop' } }), opencode: 'DONE', kilo: 'DONE' }
/** What holds the row as its Cancel comes: an unmatched Stop, or its native evidence. Every other cause is in the table
 *  above. */
const holdsBefore: Record<string, Pick<Cause, 'comes' | 'goes'>> = {
  'an unmatched Stop': causes['a Stop admitted late'],
  'native evidence unavailable': causes['native evidence that cannot be read'],
}
const cancelEngines = ['cursor', 'commandcode', 'devin'] as const
it.each(cancelEngines.flatMap(engine => Object.keys(holdsBefore).map(before => [engine, before] as const)))('%s: a Cancel of a row held for %s lets it go: its turn is over, and the next is told once', async (engine, before) => {
  const t = await ownRow(engine)
  funnel(t)
  await holdsBefore[before].comes(t)
  await t.cancels()
  expect(t.open()).toBe(false)
  await holdsBefore[before].goes(t)
  await settled(t)
  expect([t.held(), t.open(), userTurns(t), toldEnds(t)]).toEqual([undefined, false, ['T1'], [[{ aborted: true }, undefined]]])
  await t.begins('next')
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'next']])
})
it.each(cancelEngines)('%s: a Cancel of a held row, then its turn\'s late end from the engine: its end is told once, and the turn opens no more', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await t.cancels()
  t.writes(lateEnds[engine])
  await t.read()
  for (let reads = 0; reads < 2; reads++) {
    await settled(t)
    await t.readsAgain()
    await settled(t)
    expect([t.held(), t.open(), userTurns(t), toldEnds(t)]).toEqual([undefined, false, ['T1'], [[{ aborted: true }, undefined]]])
  }
})
it.each(cancelEngines)('%s: a Cancel of a held row, the next prompt at once, before its recovery reads: the next turn is open and told once, the cancelled one over', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await t.cancels()
  await t.begins('next')
  for (let reads = 0; reads < 2; reads++) {
    await settled(t)
    await t.readsAgain()
    await settled(t)
    expect([t.held(), t.open(), toldEnds(t)]).toEqual([undefined, true, [[{ aborted: true }, undefined]]])
    // A prompt written while its row is held is folded into the recovery's history unannounced, for every engine,
    // Claude Code's too: that is not the Cancel's. What the Cancel owes is that nothing is told twice.
    expect(userTurns(t).filter(text => text === 'T1')).toEqual(['T1'])
    expect(userTurns(t).filter(text => text === 'next').length).toBeLessThanOrEqual(1)
  }
})
/** What becomes of the reading right after a Devin Cancel: its binding moves on as it reads, or it fails. */
const afterCancel: Record<string, (t: OwnRow) => void> = {
  'moves on': t => {
    const { open } = t.others.streams
    vi.spyOn(t.others.streams, 'open').mockImplementationOnce(async (...args) => {
      const opened = await open(...args)
      t.row.evidenceRevision = (t.row.evidenceRevision ?? 0) + 1
      return opened
    })
  },
  fails: t => { vi.spyOn(t.others.streams, 'open').mockRejectedValueOnce(new Error('its reader failed')) },
}
it.each(Object.keys(afterCancel))('devin: a Cancel of a held row whose next reading %s: the reading after it closes its turn, once', async how => {
  const t = await ownRow('devin')
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.cancels()
  afterCancel[how](t)
  await t.readsAgain()
  await settled(t)
  for (let reads = 0; reads < 2; reads++) {
    await t.readsAgain()
    await settled(t)
    expect([t.held(), t.open(), userTurns(t), toldEnds(t)]).toEqual([undefined, false, ['T1'], [[{ aborted: true }, undefined]]])
  }
  await t.begins('next')
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'next']])
})
it('devin: a Cancel of a held row while a reading waits, then a prompt told begun: that turn stays open', async () => {
  const t = await ownRow('devin')
  funnel(t)
  let release = () => {}, waiting = false
  const { open } = t.others.streams
  vi.spyOn(t.others.streams, 'open').mockImplementationOnce(async (...args) => {
    const opened = await open(...args)
    waiting = true
    await new Promise<void>(done => { release = done })
    return opened
  })
  const reading = t.readsAgain()
  await until(() => waiting)
  t.attach.holdAdmissionStop(t.row, true)
  await t.cancels()
  await t.begins('next')
  release(); await reading
  await settled(t)
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open(), userTurns(t), toldEnds(t).length]).toEqual([undefined, true, ['T1', 'next'], 1])
})
// A Cancel kept from an earlier turn, then that turn's engine started again under it: the dying engine's late end is
// told once, by the relaunch, as it is with no Cancel kept.
it.each(['cursor', 'commandcode'] as const)('%s: a kept Cancel, then a relaunch under the next turn and its late end while a reading waits: the end is told once', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  await t.cancels()
  await t.begins('T2')
  t.marks.note(t.row.sessionId, statSync(t.file).size, true)
  await t.attach.attachSession(t.row)
  let release = () => {}, waiting = false
  const { open } = t.others.streams
  vi.spyOn(t.others.streams, 'open').mockImplementationOnce(async (...args) => {
    const opened = await open(...args)
    waiting = true
    await new Promise<void>(done => { release = done })
    return opened
  })
  const reading = t.readsAgain()
  await until(() => waiting)
  t.writes(lateEnds[engine])
  release(); await reading
  await settled(t)
  await t.read()
  expect([t.held(), t.open(), userTurns(t), toldEnds(t).length]).toEqual([undefined, false, ['T1', 'T2'], 2])
})
// A turn that begins and ends between two readings after a Devin Cancel is newer than the cancelled one: a later turn
// is not the Cancel's to close, as for a file engine.
it.each(['devin', 'cursor'] as const)('%s: a Cancel under a hold, T2 begun and ended live, T3 written in a later hold: T3 is open once the row recovers', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.cancels()
  await t.readsAgain()
  await settled(t)
  await t.begins('T2')
  t.writes(lateEnds[engine])
  await t.read()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, ['T1', 'T2']])
  t.hold()
  t.writes(t.turn('T3'))
  await t.recovers('recovering')
  await settled(t)
  await t.readsAgain()
  await settled(t)
  await t.read()
  expect([t.held(), t.open()]).toEqual([undefined, true])
})
// After a Cancel, a turn told and ended is newer than the cancelled one: the next written, not yet polled when a reset
// comes, is not the Cancel's to close.
it('devin: a Cancel under a hold, the row let go, then T2 told and ended and T3 not yet polled when a reset comes: T3 is open', async () => {
  const t = await ownRow('devin')
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.cancels()
  await t.readsAgain()
  await settled(t)
  await t.begins('T2'); t.writes(lateEnds.devin); await t.read(); t.writes(t.turn('T3'))
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open()]).toEqual([undefined, true])
})
// A known limit: a store's turn has no identity that outlives a reopen, so after a Cancel the core cannot tell the
// cancelled turn read again from a new one not yet polled, and a reset closes the new one.
it('devin: a Cancel under a hold, the row let go, then T2 not yet polled when a reset comes: T2 is closed and its start not told', async () => {
  const t = await ownRow('devin')
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.cancels()
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open()]).toEqual([undefined, false])
  t.writes(t.turn('T2'))
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, ['T1']])
})
// agy's reader closes no turn at a byte: its pane says, at each reading, whether its turn is over.
it.each([['idle', '> \n  ? for shortcuts', false], ['busy with the next prompt', '> \n  esc to cancel', true]] as const)('agy: a Cancel of a held row, its pane %s: the row is let go', async (_how, pane, next) => {
  const t = await ownRow('agy', pane)
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.cancels()
  if (next) await t.begins('next')
  for (let reads = 0; reads < 2; reads++) {
    await t.readsAgain()
    await settled(t)
    expect([t.held(), t.open(), toldEnds(t).length]).toEqual([undefined, next, 1])
  }
})
// A relaunch under a hold, its mark later than a Cancel kept from before: what the new engine wrote after its mark is
// live, as with no Cancel kept.
it.each((['cursor', 'commandcode'] as const).flatMap(engine => [true, false].map(cancel => [engine, cancel] as const)))('%s: a relaunch under a hold, a Cancel kept before it: %s; the new engine\'s first prompt is told', async (engine, cancel) => {
  const t = await ownRow(engine)
  funnel(t)
  if (cancel) await t.cancels()
  else { t.writes(lateEnds[engine]); await t.read() }
  await t.begins('T2')
  t.writes(lateEnds[engine])
  await t.read()
  t.hold()
  t.marks.note(t.row.sessionId, statSync(t.file).size, true)
  t.writes(t.turn('T3'))
  await t.recovers('recovering')
  await settled(t)
  await t.read()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'T2', 'T3']])
})
it.each(cancelEngines)('%s: a Cancel with nothing holding its row closes its turn, and the next is told once', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  await t.cancels()
  expect([t.held(), t.open(), toldEnds(t).length]).toEqual([undefined, false, 1])
  await t.begins('next')
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'next']])
})
it.each(['cursor', 'commandcode'] as const)('%s: a Cancel with nothing holding its row, then a reset: the row is let go, and its turn stays over', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  await t.cancels()
  for (let reads = 0; reads < 2; reads++) {
    await t.readsAgain()
    await settled(t)
    expect([t.held(), t.open(), userTurns(t), toldEnds(t).length]).toEqual([undefined, false, ['T1'], 1])
  }
  await t.begins('next')
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T1', 'next']])
})
it.each(cancelEngines)('%s: an unmatched Stop with no Cancel keeps its row held', async engine => {
  const t = await ownRow(engine)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  await t.readsAgain()
  await settled(t)
  expect([t.held(), t.open()]).toEqual([unmatched, true])
})

const codexOpening = (text: string) => [{ type: 'session_meta', payload: { id: 'codex-1', cli_version: '0.144.4', cwd: '/tmp' } },
  { type: 'event_msg', payload: { type: 'task_started', turn_id: text } }, { type: 'event_msg', payload: { type: 'user_message', message: text } }]
  .map(record => JSON.stringify(record) + '\n').join('')
/** A row of each kind, a turn begun in it: Claude Code's inline and in its worker, Codex's, and Cursor's. */
const retryRows = {
  'claude inline': async () => { const t = setup('inline'); await t.attach.attachSession(t.row); return t },
  'claude worker': async () => { const t = setup('worker'); await t.attach.attachSession(t.row); return t },
  codex: async () => {
    const t = setup('inline', codexOpening('T1'))
    t.row.engine = 'codex'
    await t.attach.attachSession(t.row)
    return t
  },
  cursor: () => ownRow('cursor'),
}
// A held row tries its reading again a second after each that failed. Its evidence changed while a try waited, and the
// try that waited was for the old evidence: it did nothing, and the reading for the new set no try of its own while
// the old one was there. The row stopped trying for good, and a Cancel, which waits for the next try, freed nothing.
it.each(Object.keys(retryRows) as Array<keyof typeof retryRows>)('%s: an unmatched Stop, a recovery while its try waits, then a Cancel: the row is read again, and the Cancel resolves it', async kind => {
  const t = await retryRows[kind]()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  expect(t.attach.holdAdmissionStop(t.row, true)).toBe(true)
  await settled(t)
  t.recover('recovering')
  await t.attach.attachSession(t.row, true)
  expect(t.row.interpretationHold).toBe(unmatched)
  await t.cancel(t.row.agentId)
  for (let tries = 0; tries < 3; tries++) { await vi.advanceTimersByTimeAsync(1_000); await settled(t) }
  vi.useRealTimers()
  expect([t.row.interpretationHold, t.normalizers.sessionTurnOpen(t.row.sessionId)]).toEqual([undefined, false])
})

// Codex names a resumed rollout by its real path while its restart follows an account's linked `sessions`: a turn that
// ended between the restart's attach and the hook's was folded as history by the hook's, and never told (#6088). Under a
// master the engine worker tails Claude Code and Codex (core/engines/liveSessions.ts), and it takes the same rule.
it.each(['inline', 'worker'] as const)("%s: a turn that ended before the hook's attach, on the other spelling, is told live once (#6088)", async mode => {
  const answer = (id: string) => JSON.stringify({ type: 'assistant', uuid: id, message: { role: 'assistant', content: [{ type: 'text', text: 'done' }], stop_reason: 'end_turn' } }) + '\n'
  const t = setup(mode, prompt('first') + answer('a1'))
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const alias = join(t.file, '..', 'alias')
  symlinkSync(join(t.file, '..'), alias, win ? 'junction' : 'dir')
  const restarted = join(alias, 'session.jsonl')
  t.row.transcriptPath = restarted
  expect(await t.attach.attachSession(t.row)).toBe(true)
  appendFileSync(t.file, prompt('and now?') + answer('a2'))
  // The registry took the hook's path for the same conversation: SessionStart attaches it again (agents/bind.ts).
  t.row.transcriptPath = t.file
  expect(await t.attach.attachSession(t.row, true)).toBe(true)
  await t.watcher.pollSession(t.row.sessionId)
  const live = t.emit.mock.calls.filter(([, , read]) => !read?.replay && !read?.resumed && !read?.over)
    .flatMap(([, events]) => events as Array<{ type: string; payload: { userMessage?: string } }>)
  expect(live.filter(event => event.type === 'turn_started').map(event => event.payload.userMessage)).toEqual(['and now?'])
  expect(live.filter(event => event.type === 'turn_ended')).toHaveLength(1)
  expect(userTurns(t)).toEqual(['and now?'])
  expect([t.watcher.tails(t.row.sessionId, t.file), t.watcher.tails(t.row.sessionId, restarted)]).toEqual([true, true])
})

// A restart stops the engine whatever it does (#6398), and the turn it cut has no end in the transcript: read again as the
// new engine starts, it stood open, and its agent read as at work for a turn no engine was in any more. A plain restart is in
// the same home; a person's Now is one into another, whose reading goes by a mark of the new engine.
describe('a turn cut by a restart', () => {
  const BEGAN = Date.now() - 60_000
  /** A record Claude Code wrote [seconds] into the test's minute, as it writes them. */
  const wrote = (seconds: number, record: { type: string; content: unknown; stop?: string }) => JSON.stringify({ type: record.type, uuid: `u${seconds}`,
    timestamp: new Date(BEGAN + seconds * 1_000).toISOString(), message: { role: record.type, content: record.content, ...(record.stop ? { stop_reason: record.stop } : {}) } }) + '\n'
  const says = (seconds: number, content: string) => wrote(seconds, { type: 'user', content })
  const calls = (seconds: number, name: string) => wrote(seconds, { type: 'assistant', stop: 'tool_use', content: [{ type: 'tool_use', id: `t${seconds}`, name, input: {} }] })
  const answers = (seconds: number) => wrote(seconds, { type: 'assistant', stop: 'end_turn', content: [{ type: 'text', text: 'done' }] })
  const started = (userMessage: string) => ({ type: 'turn_started', payload: { userMessage } })

  /** Claude Code in the middle of the turn `cut`, its earlier one ended by its Stop, with a call of [tool] unanswered. */
  async function atWork(mode: 'inline' | 'worker', { tool = 'Bash', subagent = false } = {}) {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier') + answers(1), { hooked: true }), id = t.row.sessionId
    const reads = async (...records: string[]) => { appendFileSync(t.file, records.join('')); await t.watcher.pollSession(id) }
    await t.attach.attachSession(t.row)
    t.hooks.onTurnStop({ sessionId: id, firedAt: BEGAN + 2_000 })
    await t.watcher.pollSession(id)
    t.hooks.onPromptHook(id, BEGAN + 3_000)
    await reads(says(3, 'cut'))
    if (subagent) t.hooks.onSubagent({ sessionId: id, started: true, subagentId: 'sub-1', firedAt: BEGAN + 3_500 })
    await reads(calls(4, tool))
    expect(told(t)).toEqual([started('cut'), expect.objectContaining({ type: 'tool_start' })])
    expect(holding(t)).toEqual({ open: true, question: tool === 'AskUserQuestion', subagents: subagent })
    t.emit.mockClear(); t.settled.mockClear()
    return { ...t, id, reads,
      /** The restart: its new engine is marked where the old one's writing ends. A Now's row names the new home, whose
       *  conversations are the one folder both have, by a link. [first]: what the new engine wrote before this reading. */
      restarted: async (how: 'plain' | 'Now' = 'Now', first = '') => {
        t.marks.note(id, statSync(t.file).size, true)
        if (first) appendFileSync(t.file, first)
        if (how === 'Now') {
          const home = join(t.file, '..', 'another-home')
          symlinkSync(join(t.file, '..'), home, win ? 'junction' : 'dir')
          t.row.transcriptPath = join(home, 'session.jsonl')
        }
        expect(await t.attach.attachSession(t.row)).toBe(true)
        expect(t.marks.size).toBe(0)
      },
      /** Claude Code's SessionStart: a start of its engine, a compaction (core/agents/bind.ts). */
      sessionStart: async () => { expect(await t.attach.attachSession(t.row, true)).toBe(true) },
    }
  }
  const told = (t: Pick<ReturnType<typeof setup>, 'emit'>) => t.emit.mock.calls.flatMap(([, events]) => events as Array<{ type: string; payload: Record<string, unknown> }>)
  /** What still reads as at work: the agent, a question of its turn (core/questions.ts), its sub-agents. */
  const holding = (t: Pick<ReturnType<typeof setup>, 'normalizers' | 'hooks' | 'row'>) => {
    const turn = t.normalizers.liveParsers.get(t.row.sessionId)!.snapshot()
    return { open: t.normalizers.sessionTurnOpen(t.row.sessionId), question: turn.turnOpen && turn.question === true, subagents: t.hooks.atWork(t.row.sessionId) }
  }
  const NOTHING = { open: false, question: false, subagents: false }
  const modes = ['inline', 'worker'] as const

  /** The next turn, from its prompt to the Stop that ends it. */
  const nextTurn = async (t: Awaited<ReturnType<typeof atWork>>, words = 'next') => {
    t.hooks.onPromptHook(t.id, BEGAN + 10_000)
    await t.reads(says(10, words))
    expect(holding(t)).toEqual({ ...NOTHING, open: true })
    await t.reads(answers(11))
    t.hooks.onTurnStop({ sessionId: t.id, firedAt: BEGAN + 12_000 })
    await until(() => !t.normalizers.sessionTurnOpen(t.id))
  }
  const turns = (t: Pick<ReturnType<typeof setup>, 'emit'>) => told(t).filter(({ type }) => type === 'turn_started' || type === 'turn_ended')

  const hows = ['plain', 'Now'] as const
  it.each(modes.flatMap((mode) => hows.flatMap((how) => [[mode, how, 'a command running', {}], [mode, how, 'a question open', { tool: 'AskUserQuestion' }], [mode, how, 'a sub-agent at work', { subagent: true }]] as const)))(
    '%s, %s, %s: is over at the first reading and stays so at each later one, and the next turn is told', async (mode, how, _what, doing) => {
      const t = await atWork(mode, doing)
      await t.restarted(how)
      expect(holding(t)).toEqual(NOTHING)
      // As the new engine starts, and as it compacts.
      for (let again = 0; again < 2; again++) {
        await t.sessionStart()
        expect(holding(t)).toEqual(NOTHING)
      }
      expect(turns(t).filter(({ type }) => type === 'turn_started')).toEqual([])
      // Its engine was stopped: what it wrote is no answer to recap.
      expect(t.settled).not.toHaveBeenCalled()

      await nextTurn(t)
      const all = turns(t), next = all.findIndex(({ type }) => type === 'turn_started')
      expect(all.slice(next)).toEqual([started('next'), { type: 'turn_ended', payload: {} }])
    })

  // The windows, the dial and the messages that wait go by this end, told as a Stop's: nothing rings and nothing is recapped.
  it.each(modes.flatMap((mode) => hows.map((how) => [mode, how] as const)))('%s, %s: is told as ended once, aborted, as its new engine is read', async (mode, how) => {
    const t = await atWork(mode)
    // Claude Code writes as it starts: that goes on in no old turn.
    await t.restarted(how, JSON.stringify({ type: 'mode', mode: 'normal', sessionId: t.id }) + '\n')
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    await t.sessionStart()
    await nextTurn(t)
    expect(turns(t).map(({ type }) => type)).toEqual(['turn_ended', 'turn_started', 'turn_ended'])
  })

  // Its last words were written just before it was stopped, as its row named no engine any more: read by nothing then.
  it.each(modes.flatMap((mode) => hows.map((how) => [mode, how] as const)))('%s, %s: a turn that ended just before is told as ended, not as cut', async (mode, how) => {
    const t = await atWork(mode)
    appendFileSync(t.file, wrote(5, { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] }) + answers(6))
    await t.restarted(how)
    expect(holding(t)).toEqual(NOTHING)
    await t.sessionStart()
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: {} }])
    await nextTurn(t)
    expect(turns(t).slice(1)).toEqual([started('next'), { type: 'turn_ended', payload: {} }])
  })

  // Its lead had finished: the Stop that lets its end go went with its engine. With a sub-agent of it at work, that work was cut.
  it.each(modes.flatMap((mode) => hows.flatMap((how) => [[mode, how, 'its Stop', false, 'ended', {}], [mode, how, 'a sub-agent', true, 'cut', { aborted: true }]] as const)))(
    '%s, %s: a turn that ended and waits for %s is told as %s once, and holds nothing', async (mode, how, _what, subagent, _as, payload) => {
      const t = await atWork(mode, { subagent })
      await t.reads(wrote(5, { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] }), answers(6))
      expect(turns(t)).toEqual([])
      await t.restarted(how)
      expect(holding(t)).toEqual(NOTHING)
      expect(turns(t)).toEqual([{ type: 'turn_ended', payload }])
      await nextTurn(t)
      expect(turns(t).slice(1)).toEqual([started('next'), { type: 'turn_ended', payload: {} }])
    })

  // Claude Code wakes a lead with a sub-agent's end, in the turn whose end was read already.
  it.each(modes.flatMap((mode) => hows.flatMap((how) => [[mode, how, 'is yet to be told of a sub-agent', 0], [mode, how, 'was just woken by one', 1], [mode, how, 'went on after one', 2]] as const)))(
    '%s, %s: a turn whose lead %s is told as cut once', async (mode, how, _what, went) => {
    const t = await atWork(mode, { subagent: true })
    await t.reads(wrote(5, { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] }), answers(6))
    // Named by the Stop of its end before, as one in the background is.
    t.hooks.onTurnStop({ sessionId: t.id, firedAt: BEGAN + 6_500, running: { ids: ['sub-1'] } })
    t.hooks.onSubagent({ sessionId: t.id, started: false, subagentId: 'sub-1', firedAt: BEGAN + 7_000 })
    if (went) t.hooks.onPromptHook(t.id, BEGAN + 7_500)
    if (went > 1) await t.reads(calls(8, 'Bash'))
    expect(holding(t)).toEqual({ ...NOTHING, open: true })
    await t.restarted(how)
    expect(holding(t)).toEqual(NOTHING)
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    await nextTurn(t)
    expect(turns(t).slice(1)).toEqual([started('next'), { type: 'turn_ended', payload: {} }])
  })

  it.each(modes)('%s: what its cut turn had yet to be told is not of the next one, that ended and waits for its Stop', async (mode) => {
    const t = await atWork(mode, { subagent: true })
    await t.reads(wrote(5, { type: 'user', content: [{ type: 'tool_result', tool_use_id: 't4', content: 'ok' }] }), answers(6))
    t.hooks.onTurnStop({ sessionId: t.id, firedAt: BEGAN + 6_500, running: { ids: ['sub-1'] } })
    t.hooks.onSubagent({ sessionId: t.id, started: false, subagentId: 'sub-1', firedAt: BEGAN + 7_000 })
    await t.restarted('plain')
    t.hooks.onPromptHook(t.id, BEGAN + 10_000)
    await t.reads(says(10, 'next'), answers(11))
    await t.restarted('plain')
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }, started('next'), { type: 'turn_ended', payload: {} }])
  })

  // Its first words came before the restart's reading was over, as of a long conversation.
  it.each(modes)('%s: a sub-agent that the new engine started, and a question it asks, are its own', async (mode) => {
    const t = await atWork(mode, { subagent: true }), at = Date.now() + 1_000
    vi.spyOn(Date, 'now').mockReturnValue(at + 1_000)
    t.marks.note(t.id, statSync(t.file).size, true)
    vi.mocked(Date.now).mockReturnValue(at + 3_000)
    t.hooks.onSubagent({ sessionId: t.id, started: true, subagentId: 'sub-2', firedAt: at + 2_000 })
    t.hooks.onWait({ sessionId: t.id, firedAt: at + 2_000 })
    expect(await t.attach.attachSession(t.row)).toBe(true)
    expect([t.hooks.atWork(t.id), t.hooks.withheld(t.id)]).toEqual([true, true])
    t.hooks.onSubagent({ sessionId: t.id, started: false, subagentId: 'sub-2', firedAt: at + 2_500 })
    expect(t.hooks.atWork(t.id)).toBe(false)
  })

  // Whatever wrote it anew: a shorter file in its place, seen first by the tail or by the restart's reading.
  it.each(modes.flatMap((mode) => [[mode, 'the tail', true], [mode, "the restart's reading", false]] as const))(
    '%s: a conversation written anew before its engine starts, seen first by %s: the turn is over, and the next is told', async (mode, _by, tailFirst) => {
      const t = await atWork(mode)
      writeFileSync(`${t.file}.new`, says(3, 'cut') + calls(4, 'Bash'))
      renameSync(`${t.file}.new`, t.file)
      // The engine's worker refuses to read on in another file; the daemon's poll says so and goes on.
      if (tailFirst) await t.watcher.pollSession(t.id).catch((error: Error) => { expect(error.message).toBe('ENGINE_TRANSCRIPT_CHANGED') })
      await t.restarted('plain')
      await until(() => !t.normalizers.sessionTurnOpen(t.id))
      // A tail that reads it from its beginning tells the turn's start again, and by that an end before it, as on any such file.
      expect(turns(t).at(-1)).toEqual({ type: 'turn_ended', payload: { aborted: true } })
      expect(holding(t)).toEqual(NOTHING)
      await nextTurn(t)
      expect(turns(t).slice(-2)).toEqual([started('next'), { type: 'turn_ended', payload: {} }])
    })

  // Written as it was stopped, or by an Esc just before: no end of a turn that was done.
  it.each(modes.flatMap((mode) => hows.map((how) => [mode, how] as const)))('%s, %s: a turn whose own words say that it was interrupted is told as cut', async (mode, how) => {
    const t = await atWork(mode)
    appendFileSync(t.file, wrote(5, { type: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] }))
    await t.restarted(how)
    expect(t.settled).not.toHaveBeenCalled()
    await t.sessionStart()
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
  })

  // A Stop earlier in the conversation is kept, and has a SessionStart read it whole: that reading closes the cut turn itself.
  it.each(modes.flatMap((mode) => [[mode, 'the restart', false], [mode, 'its SessionStart', true]] as const))('%s: after an earlier Stop, a cut turn first read by %s is told as cut', async (mode, _what, bySessionStart) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier'), { hooked: true }), id = t.row.sessionId
    await t.attach.attachSession(t.row)
    await t.cancel(t.row.agentId)
    t.hooks.onPromptHook(id, BEGAN + 3_000)
    for (const words of [says(3, 'cut'), calls(4, 'Bash')]) { appendFileSync(t.file, words); await t.watcher.pollSession(id) }
    t.emit.mockClear(); t.settled.mockClear()
    t.marks.note(id, statSync(t.file).size, true)
    expect(await t.attach.attachSession(t.row, bySessionStart)).toBe(true)
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    expect(t.settled).not.toHaveBeenCalled()
    expect(holding(t)).toEqual(NOTHING)
  })

  // The reading waited for its engine's worker, and the tail told the new engine's first turn meanwhile.
  it.each(modes)('%s: what the tail told since the restart is told once, however late the reading', async (mode) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier') + answers(1), { hooked: true }), id = t.row.sessionId
    await t.attach.attachSession(t.row)
    t.marks.note(id, statSync(t.file).size, true)
    appendFileSync(t.file, says(6_000, 'next') + calls(6_001, 'Bash')); await t.watcher.pollSession(id)
    await t.attach.attachSession(t.row, true)
    await t.watcher.pollSession(id)
    expect(told(t).map(({ type }) => type)).toEqual(['turn_started', 'tool_start'])
    expect(holding(t)).toMatchObject({ open: true })
  })

  // Claude Code writes as it starts. Read by the tail before the reading, it leaves the cut turn the last one.
  it.each(modes)('%s: a cut turn ends as well where the tail is past the restart already', async (mode) => {
    const t = await atWork(mode)
    t.marks.note(t.id, statSync(t.file).size, true)
    await t.reads(JSON.stringify({ type: 'mode', mode: 'normal', sessionId: t.id }) + '\n')
    await t.attach.attachSession(t.row)
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    expect(holding(t)).toEqual(NOTHING)
    await nextTurn(t)
    expect(turns(t).map(({ type }) => type)).toEqual(['turn_ended', 'turn_started', 'turn_ended'])
  })

  it.each(modes.flatMap((mode) => [[mode, 'up to the restart', false], [mode, 'after a Cancel, whole', true]] as const))('%s: a turn that began after the restart is not told as cut, however late the reading, %s', async (mode, _what, cancelled) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier') + answers(1), { hooked: true }), id = t.row.sessionId
    expect(await t.attach.attachSession(t.row)).toBe(true)
    if (cancelled) await t.cancel(t.row.agentId)
    t.marks.note(id, statSync(t.file).size, true)
    appendFileSync(t.file, says(6_000, 'next')); await t.watcher.pollSession(id)
    expect(turns(t)).toEqual([started('next')])
    expect(await t.attach.attachSession(t.row, true)).toBe(true)
    await t.watcher.pollSession(id)
    expect(turns(t).filter(({ type }) => type === 'turn_ended')).toEqual([])
    expect(holding(t)).toMatchObject({ open: true })
  })

  it.each(modes)('%s: a row held for its interpretation tells the end as well', async (mode) => {
    const t = await atWork(mode)
    t.hold(); t.recover()
    await t.restarted('plain')
    expect(t.row.interpretationHold).toBeUndefined()
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: { aborted: true } }])
    expect(holding(t)).toEqual(NOTHING)
  })

  // SessionStart can be read after the first message the new engine took, and comes again with every compaction. The turn is
  // known by its own start, not by its words: a person says "go on" more than once.
  it.each(modes.flatMap((mode) => [[mode, 'other words', 'next'], [mode, 'the same words', 'cut']] as const))(
    '%s: a new turn of %s goes on through a later reading, and is told once', async (mode, _what, words) => {
      const t = await atWork(mode)
      await t.restarted()
      t.hooks.onPromptHook(t.id, BEGAN + 10_000)
      await t.reads(says(10, words))
      t.emit.mockClear()
      await t.sessionStart()
      expect(holding(t)).toEqual({ ...NOTHING, open: true })
      expect(told(t)).toEqual([])
      await t.reads(answers(11))
      t.hooks.onTurnStop({ sessionId: t.id, firedAt: BEGAN + 12_000 })
      await until(() => !t.normalizers.sessionTurnOpen(t.id))
      expect(turns(t)).toEqual([{ type: 'turn_ended', payload: {} }])
    })

  it.each(modes)('%s: a later reading with no restart leaves the turn to the next prompt and keeps its sub-agent', async (mode) => {
    const t = await atWork(mode, { subagent: true })
    await t.sessionStart()
    expect(holding(t)).toEqual({ ...NOTHING, open: true, subagents: true })
    expect(told(t)).toEqual([])
    await t.reads(says(10, 'next'))
    expect(turns(t)).toEqual([{ type: 'turn_ended', payload: {} }, started('next')])
    expect(holding(t)).toMatchObject({ subagents: true })
  })

  // Stopped or lost with its computer in the middle of a turn, then resumed: no restart told that turn's end, the first reading
  // closes it by its mark, and the new engine's SessionStart comes after that.
  it.each(modes)('%s: a resume of an engine that ended in it leaves it closed at each later reading, and the next turn is told', async (mode) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier') + answers(1) + says(3, 'cut') + calls(4, 'Bash'), { hooked: true }), id = t.row.sessionId
    t.marks.note(id, statSync(t.file).size, true)
    expect(await t.attach.attachSession(t.row)).toBe(true)
    for (let again = 0; again < 2; again++) {
      expect(await t.attach.attachSession(t.row, true)).toBe(true)
      expect(holding(t)).toEqual(NOTHING)
    }
    expect(told(t)).toEqual([])
    appendFileSync(t.file, says(10, 'next')); await t.watcher.pollSession(id)
    expect([turns(t), holding(t)]).toEqual([[started('next')], { ...NOTHING, open: true }])
  })

  it.each(modes)('%s: a daemon restart, whose engine runs on, picks the turn up once and keeps it with its sub-agent', async (mode) => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    const t = setup(mode, says(0, 'earlier') + answers(1) + says(3, 'cut') + calls(4, 'Bash'), { hooked: true }), id = t.row.sessionId
    t.marks.note(id, statSync(t.file).size)
    expect(await t.attach.attachSession(t.row)).toBe(true)
    expect(t.emit.mock.calls).toEqual([[id, [started('cut')], { resumed: true }]])
    t.hooks.onSubagent({ sessionId: id, started: true, subagentId: 'sub-1', firedAt: BEGAN + 5_000 })
    expect(await t.attach.attachSession(t.row, true)).toBe(true)
    expect(holding(t)).toEqual({ ...NOTHING, open: true, subagents: true })
    expect(t.emit).toHaveBeenCalledOnce()
  })
})

/** Codex's rollout records, with their time as Codex writes them: each a millisecond after the one before, as two
 *  records written in the same millisecond would not tell which turn opened first. */
let codexAt = Date.now()
const codexEvent = (payload: object) => line({ timestamp: new Date(++codexAt).toISOString(), type: 'event_msg', payload })
const codexTurn = (text: string) => codexEvent({ type: 'task_started' }) + codexEvent({ type: 'user_message', message: text })
const codexDone = codexEvent({ type: 'task_complete' })
// Codex's Interrupt closes its open turn before Codex writes turn_aborted, and Codex may stop before it writes it at all
// (core/turns/turnHooks.ts). The Interrupt ended its own turn: it leaves nothing to resolve when Codex is started again
// and its rollout read again (#6395).
it.each(['inline', 'worker'] as const)('%s: codex: an Interrupt that closed its own turn leaves nothing held after a restart', async mode => {
  const t = await codexInterrupted(mode, true)
  await t.restarts()
  expect([t.held(), t.open()]).toEqual([undefined, false])
  await t.goesOn()
})
it.each(['inline', 'worker'] as const)('%s: codex: an Interrupt whose turn_aborted was never written leaves that turn closed after a restart', async mode => {
  const t = await codexInterrupted(mode, false)
  await t.restarts()
  expect([t.held(), t.open()]).toEqual([undefined, false])
  await t.goesOn()
})
/** A Codex row whose turn its Interrupt closed, and turn_aborted written after it, or not. */
async function codexInterrupted(mode: 'inline' | 'worker', aborted: boolean) {
  const t = setup(mode, '', { on: true }, 'codex')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const read = () => t.watcher.pollSession(t.row.sessionId)
  const held = () => t.row.identityHold ?? t.row.interpretationHold, open = () => t.normalizers.sessionTurnOpen(t.row.sessionId)
  await t.attach.attachSession(t.row)
  appendFileSync(t.file, codexTurn('T1')); await read()
  expect([userTurns(t), open()]).toEqual([['T1'], true])
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, status: 'interrupted' })
  expect(open()).toBe(false)
  if (aborted) { appendFileSync(t.file, codexEvent({ type: 'turn_aborted', reason: 'interrupted' })); await read() }
  return { ...t, held, open, read,
    /** Started again, Codex announces its session again: its rollout is read again. */
    restarts: async () => { if (mode === 'worker') t.restartWorker(); await t.attach.attachSession(t.row, true); await settled(t) },
    /** A new turn after it is shown working, and then its end. */
    goesOn: async () => {
      t.emit.mockClear()
      appendFileSync(t.file, codexTurn('T2')); await read()
      expect([held(), open(), userTurns(t)]).toEqual([undefined, true, ['T2']])
      appendFileSync(t.file, codexDone); await read()
      expect([open(), toldEnds(t).map(([payload]) => payload)]).toEqual([false, [{}]])
    } }
}
// The Interrupt ended its own turn, and only that one: a turn Codex opened after it is Working once Codex is started again.
it.each(['inline', 'worker'] as const)('%s: codex: a turn opened after the interrupted one stays Working after a restart', async mode => {
  const t = await codexInterrupted(mode, true)
  appendFileSync(t.file, codexTurn('T2')); await t.read()
  expect(t.open()).toBe(true)
  await t.restarts()
  expect([t.held(), t.open()]).toEqual([undefined, true])
  t.emit.mockClear()
  appendFileSync(t.file, codexDone); await t.read()
  expect([t.open(), toldEnds(t).map(([payload]) => payload)]).toEqual([false, [{}]])
})
// A Stop the shared close kept, which no turn fit (core/turns/turnHooks.ts): an Interrupt after it does not resolve it,
// only a Cancel does.
it.each(['inline', 'worker'] as const)('%s: codex: an earlier Stop that fit no turn still holds after an Interrupt', async mode => {
  const t = await codexStoppedThenInterrupted(mode)
  await t.restarts()
  expect(t.held()).toBe(unmatched)
})
// A held row says so in the daemon's log, once for each new reason, with no id or path in it: a retry of the same
// recovery says nothing new. A Stop that fit no turn is said by its code, as a log line holds no error's words.
it.each(['inline', 'worker'] as const)('%s: codex: a held row logs its reason once', async mode => {
  const t = await codexStoppedThenInterrupted(mode)
  const said = vi.mocked(console.warn)
  said.mockClear()
  await t.restarts()
  await t.attach.attachSession(t.row); await settled(t)
  const lines = said.mock.calls.map(args => args.join(' ')).filter(words => words.startsWith('[transcripts]'))
  expect(lines).toEqual(['[transcripts] codex row held: STOP_UNMATCHED'])
  expect(lines.some(words => [t.row.sessionId, t.row.agentId, t.file].some(id => words.includes(id)))).toBe(false)
  expect(t.held()).toBe(unmatched)
})
// Export logs sends the log off the machine, and an fs error's words name a path in the person's home (lib/log.ts
// errorKind): a recovery that fails so logs the error's kind, and its row's hold keeps its words.
it.each(['inline', 'worker'] as const)('%s: a held row whose recovery fails with a path in its error logs no path', async mode => {
  const t = setup(mode)
  await t.attach.attachSession(t.row)
  const said = vi.spyOn(console, 'warn').mockImplementation(() => {})
  const words = `ENOENT: no such file or directory, open '${t.file}'`
  vi.spyOn(t.watcher, 'removeSession').mockRejectedValueOnce(Object.assign(new Error(words), { code: 'ENOENT' }))
  t.hold(); t.recover(); await t.attach.attachSession(t.row)
  const lines = said.mock.calls.map(args => args.join(' '))
  expect(lines.filter(line => line.startsWith('[transcripts]'))).toEqual(['[transcripts] claude row held: ENOENT'])
  expect(lines.some(line => line.includes(t.file))).toBe(false)
  expect(t.row.interpretationHold).toBe(waits(words))
})
// Codex is started again, and a new turn's start is written before its rollout is read again: the new one is Working, and
// is told so, and later its end.
it.each(['inline', 'worker'] as const)('%s: codex: a new turn read in the same reading as the interrupted one stays open and is told', async mode => {
  const t = await codexInterrupted(mode, false)
  t.emit.mockClear()
  appendFileSync(t.file, codexTurn('T2'))
  await t.restarts()
  // Its tail delivers what it had not yet as the reading began.
  await t.read()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T2']])
  t.emit.mockClear()
  appendFileSync(t.file, codexDone); await t.read()
  expect([t.open(), toldEnds(t).map(([payload]) => payload)]).toEqual([false, [{}]])
})
// Its row is held for another reason, and its rollout read again as that is over: the interrupted turn stays ended, and one
// Codex began meanwhile is Working, and is told so.
it.each((['inline', 'worker'] as const).flatMap(mode => [true, false].map(newer => [mode, newer] as const)))(
  '%s: codex: an interrupted turn read again after a hold stays ended, a new turn begun under it: %s', async (mode, newer) => {
    const t = await codexInterrupted(mode, false)
    t.emit.mockClear()
    t.hold()
    if (newer) appendFileSync(t.file, codexTurn('T2'))
    t.recover(); await t.attach.attachSession(t.row); await settled(t)
    expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, newer, newer ? ['T2'] : []])
    if (!newer) return t.goesOn()
    appendFileSync(t.file, codexDone); await t.read()
    expect([t.open(), toldEnds(t).map(([payload]) => payload)]).toEqual([false, [{}]])
  })
it.each(['inline', 'worker'] as const)('%s: codex: an Interrupt while a held row is read again ends its turn and holds nothing', async mode => {
  const t = await codexInterrupted(mode, true)
  appendFileSync(t.file, codexTurn('T2')); await t.read()
  t.hold(); t.recover()
  const reading = t.attach.attachSession(t.row)
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, status: 'interrupted' })
  await reading; await settled(t)
  expect([t.held(), t.open()]).toEqual([undefined, false])
  t.emit.mockClear()
  appendFileSync(t.file, codexTurn('T3')); await t.read()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T3']])
})
// Once a reading has gone past the turn an Interrupt ended, a reset reads as any reset does: one that comes with a new
// turn open, and an Interrupt of that turn while it reads, ends that turn and holds nothing, and the next turn is
// delivered. With turn_aborted never written, the reading still had to end the first turn, and the reset reads held.
it.each((['inline', 'worker'] as const).flatMap(mode => [true, false].map(aborted => [mode, aborted] as const)))(
  '%s: codex: an Interrupt during a later reset ends its turn and holds nothing, turn_aborted written: %s', async (mode, aborted) => {
    const t = await codexInterrupted(mode, aborted)
    await t.restarts()
    appendFileSync(t.file, codexTurn('T2')); await t.read()
    expect(t.open()).toBe(true)
    const reset = t.attach.attachSession(t.row, true)
    t.hooks.onTurnStop({ sessionId: t.row.sessionId, status: 'interrupted' })
    await reset; await settled(t)
    expect([t.held(), t.open()]).toEqual([undefined, false])
    t.emit.mockClear()
    appendFileSync(t.file, codexTurn('T3')); await t.read()
    expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, true, ['T3']])
  })
// A later restart does not open the interrupted turn again, whichever reading ended it.
it.each((['inline', 'worker'] as const).flatMap(mode => [true, false].map(aborted => [mode, aborted] as const)))(
  '%s: codex: a later restart leaves the interrupted turn ended, turn_aborted written: %s', async (mode, aborted) => {
    const t = await codexInterrupted(mode, aborted)
    await t.restarts(); await t.restarts()
    expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, ['T1']])
  })
// Its reading read turn_aborted: the Interrupt asks nothing of the resets after it, none of which reads held.
it.each(['inline', 'worker'] as const)('%s: codex: five resets after an Interrupt whose turn_aborted was read hold no reading', async mode => {
  const t = await codexInterrupted(mode, true)
  await t.restarts()
  for (let reset = 0; reset < 5; reset++) {
    if (mode === 'worker') t.restartWorker()
    const reading = t.attach.attachSession(t.row, true)
    expect(t.row.interpretationHold).toBeUndefined()
    await reading; await settled(t)
  }
  expect([t.held(), t.open()]).toEqual([undefined, false])
})
// Harness starts Codex again, and turn_aborted was never written: the held reading after it ends the interrupted turn as
// abandoned, which is no record of its end, so the resets after it still end it, and none shows it Working again.
it.each(['inline', 'worker'] as const)('%s: codex: a restart Harness made leaves the interrupted turn ended at the resets after it', async mode => {
  const t = await codexInterrupted(mode, false)
  t.relaunched()
  for (let reading = 0; reading < 3; reading++) {
    await t.restarts()
    expect([reading, t.held(), t.open(), userTurns(t)]).toEqual([reading, undefined, false, ['T1']])
  }
})
/** A Codex row with a Stop kept that fit no turn, and then an Interrupt that closed its open turn. */
async function codexStoppedThenInterrupted(mode: 'inline' | 'worker') {
  const t = setup(mode, '', { on: true }, 'codex')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const read = () => t.watcher.pollSession(t.row.sessionId)
  await t.attach.attachSession(t.row)
  appendFileSync(t.file, codexTurn('T1')); await read()
  t.attach.afterStop(t.row)
  t.hooks.onTurnStop({ sessionId: t.row.sessionId, status: 'interrupted' })
  expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(false)
  return { ...t, held: () => t.row.identityHold ?? t.row.interpretationHold,
    restarts: async () => { if (mode === 'worker') t.restartWorker(); await t.attach.attachSession(t.row, true); await settled(t) } }
}
/** A Codex row with a turn running, and Harness starting Codex again under it, with no Esc. */
async function codexRestartedMidTurn(mode: 'inline' | 'worker', unread = '') {
  const t = setup(mode, '', { on: true }, 'codex')
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const held = () => t.row.identityHold ?? t.row.interpretationHold, open = () => t.normalizers.sessionTurnOpen(t.row.sessionId)
  await t.attach.attachSession(t.row)
  appendFileSync(t.file, codexTurn('T1')); await t.watcher.pollSession(t.row.sessionId)
  expect([userTurns(t), open()]).toEqual([['T1'], true])
  if (unread) appendFileSync(t.file, unread)
  t.relaunched()
  return { ...t, held, open,
    restarts: async () => { if (mode === 'worker') t.restartWorker(); await t.attach.attachSession(t.row, true); await settled(t) } }
}
// The restart's reading closed the turn as abandoned: a close that was made, so the next reset, with no hold, leaves it
// closed (shown by a reviewer).
it.each(['inline', 'worker'] as const)('%s: codex: a turn closed as abandoned at a restart, with no Interrupt, is not opened again at the next reset', async mode => {
  const t = await codexRestartedMidTurn(mode)
  await t.restarts()
  expect([t.held(), t.open()]).toEqual([undefined, false])
  await t.restarts()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, ['T1']])
})
// Codex can write that its turn was aborted as it is stopped.
it.each(['inline', 'worker'] as const)('%s: codex: a turn it wrote as aborted before a restart is told so, not as done', async mode => {
  const t = await codexRestartedMidTurn(mode, codexEvent({ type: 'turn_aborted', reason: 'interrupted' }))
  await t.restarts()
  expect([t.held(), t.open(), toldEnds(t).map(([payload]) => payload)]).toEqual([undefined, false, [{ aborted: true }]])
})
// The killed turn is told ended, aborted, at the restart's reading: the row is not left Working with no turn open.
it.each(['inline', 'worker'] as const)('%s: codex: a restart in the middle of a turn tells that turn ended, aborted, at its reading', async mode => {
  const t = await codexRestartedMidTurn(mode)
  await t.restarts()
  expect([t.held(), t.open(), toldEnds(t).map(([payload]) => payload)]).toEqual([undefined, false, [{ aborted: true }]])
})
// A store with no end of the cancelled turn shows it open at every opening, and OpenCode's and Kilo's say it begun as
// they open: that is the cancelled turn read again, not a new prompt. (Their opening under the hold, before any Cancel,
// tells it begun once more, as it does with no Cancel at all.)
const storeRows = ['devin', 'opencode', 'kilo'] as const
const heldStoreRow = async (engine: typeof storeRows[number]) => {
  const t = await ownRow(engine)
  funnel(t)
  t.attach.holdAdmissionStop(t.row, true)
  await settled(t)
  return { t, told: userTurns(t) }
}
const readsOnce = async (t: OwnRow) => {
  await t.readsAgain()
  await settled(t)
  await t.read()
}
it.each(storeRows)('%s: a Cancel under a hold, then readings only: the cancelled turn stays closed and is not told again', async engine => {
  const { t, told } = await heldStoreRow(engine)
  await t.cancels()
  for (let reads = 0; reads < 4; reads++) {
    await readsOnce(t)
    expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, told])
  }
})
// Devin's opening says no turn begun: T3, written while its row was held, is open and was never told, as with no Cancel.
// OpenCode's and Kilo's say an open turn begun at every opening, with no Cancel too: what is checked is which were told.
it.each(storeRows)('%s: a Cancel under a hold, T2 begun and over live, T3 written in a later hold: T3 is open and told', async engine => {
  const { t, told } = await heldStoreRow(engine)
  await t.cancels()
  await readsOnce(t)
  await t.begins('T2')
  t.writes(lateEnds[engine])
  await t.read()
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, [...told, 'T2']])
  t.hold()
  t.writes(t.turn('T3'))
  await t.recovers('recovering')
  await settled(t)
  await readsOnce(t)
  expect([t.held(), t.open(), new Set(userTurns(t).slice(told.length))]).toEqual([undefined, true, new Set(engine === 'devin' ? ['T2'] : ['T2', 'T3'])])
})
// Nothing asked for the Cancel's mark: a prompt taken since is new. Devin's opening says none begun, as on its own.
it.each(storeRows)('%s: a Cancel with nothing holding, then T2 not yet polled when its row is read again: T2 is told', async engine => {
  const t = await ownRow(engine)
  funnel(t)
  await t.cancels()
  t.writes(t.turn('T2'))
  await readsOnce(t)
  expect([t.held(), userTurns(t)]).toEqual([undefined, engine === 'devin' ? ['T1'] : ['T1', 'T2']])
})
it.each(['opencode', 'kilo'] as const)('%s: a Cancel under a hold, the abort recorded by the engine: closed, not told again', async engine => {
  const { t, told } = await heldStoreRow(engine)
  await t.cancels()
  t.writes('DONE')
  for (let reads = 0; reads < 3; reads++) await readsOnce(t)
  expect([t.held(), t.open(), userTurns(t)]).toEqual([undefined, false, told])
})
// A prompt with no text, a picture alone, is a new turn as any other: the Cancel's mark goes with it.
it.each(storeRows)('%s: a Cancel under a hold, a prompt with no text begun and over live, T3 written in a later hold: T3 is open', async engine => {
  const { t, told } = await heldStoreRow(engine)
  await t.cancels()
  await readsOnce(t)
  await t.begins(engine === 'devin' ? 'T2' : '')
  t.writes(lateEnds[engine])
  await t.read()
  expect([t.held(), t.open()]).toEqual([undefined, false])
  t.hold()
  t.writes(t.turn('T3'))
  await t.recovers('recovering')
  await settled(t)
  await readsOnce(t)
  expect([t.held(), t.open(), engine === 'devin' || userTurns(t).slice(told.length).includes('T3')]).toEqual([undefined, true, true])
})

// Claude Code announces its conversation a moment after its new engine is up, and a message can have begun and ended a turn
// there by then. The row is read again at that, and the turn's Stop came under that reading.
/** [record] as written at [at]. */
const dated = (record: string, at: number) => JSON.stringify({ ...JSON.parse(record), timestamp: new Date(at).toISOString() }) + '\n'
describe.each(['inline', 'worker'] as const)('%s: a Stop while the row is read again at the new engine\'s SessionStart', mode => {
  it.each([['after a restart in the middle of a turn', true], ['after a restart at rest', false]] as const)('%s ends the turn it is of, and holds nothing', async (_, cut) => {
    const t = setup(mode, '', { on: true, hooked: true })
    vi.spyOn(console, 'warn').mockImplementation(() => {}); vi.spyOn(console, 'log').mockImplementation(() => {})
    const read = () => t.watcher.pollSession(t.row.sessionId), at = Date.now()
    await t.attach.attachSession(t.row)
    appendFileSync(t.file, dated(prompt('T1'), at - 5_000)); await read()
    if (!cut) { appendFileSync(t.file, dated(done, at - 4_000)); await read(); t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: at - 4_000 }); await settled(t) }
    t.relaunched()
    await t.attach.attachSession(t.row, true)
    t.hooks.onPromptHook(t.row.sessionId, Date.now())
    appendFileSync(t.file, dated(prompt('T2'), Date.now())); await read()
    expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true)
    appendFileSync(t.file, dated(done, Date.now()))
    const again = t.attach.attachSession(t.row, true)
    t.hooks.onTurnStop({ sessionId: t.row.sessionId, firedAt: Date.now() })
    await again; await settled(t)
    await vi.waitFor(() => expect([t.row.identityHold ?? t.row.interpretationHold, t.normalizers.sessionTurnOpen(t.row.sessionId), toldEnds(t).length]).toEqual([undefined, false, 2]), 4_000)
  })
})
