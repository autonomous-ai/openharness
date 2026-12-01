import { appendFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import * as nativeReads from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { TRANSCRIPT_REPLACED } from '../../engines/kit/identityScan.js'
import { liveFor } from '../../engines/live.js'
import { CopilotNormalizer } from '../../engines/copilot/normalizer.js'
import { LIVE_PREPARE, LIVE_READ, LIVE_VERSION } from '../../engines/worker/liveProtocol.js'
import { engineLiveRequests } from '../../engines/worker/liveRequests.js'
import type { RegisteredSession } from '../../lib/registry.js'
import { DONE_QUIET_MS } from '../../lib/agentNotifications.js'
import { TRANSCRIPT_BACK } from '../../lib/transcriptControls.js'
import { createRecaps } from '../../services/recaps.js'
import { fakeCore } from '../../testing/fakeCore.js'
import { Watcher } from '../../watcher/watcher.js'
import { createLiveTransport } from '../engines/liveTransport.js'
import { createLiveWatcher } from '../engines/liveWatcher.js'
import { createCancel } from '../turns/cancel.js'
import { createTurnHooks } from '../turns/turnHooks.js'
import { createAttach } from './attach.js'
import { createIngest } from './ingest.js'
import { createSessionNormalizers } from './normalizers.js'
import { inProcessOtherStreams } from '../../testing/otherStreamsInProcess.js'

vi.mock('node:fs/promises', async original => {
  const actual = await original<typeof import('node:fs/promises')>()
  return { ...actual, open: vi.fn(actual.open) }
})

const win = process.platform === 'win32'
const prompt = (text: string) => JSON.stringify({ type: 'user', uuid: text, message: { role: 'user', content: text } }) + '\n'
const continuation = JSON.stringify({ type: 'attachment', attachment: { type: 'goal_status', met: false, condition: 'finish' } }) + '\n'
const done = JSON.stringify({ type: 'assistant', message: { role: 'assistant', content: [], stop_reason: 'end_turn' } }) + '\n'
const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
  vi.useRealTimers()
  for (const clean of cleanups.splice(0)) await clean()
  vi.restoreAllMocks()
  vi.mocked(nativeReads.open).mockReset()
})
/** `holds`: whether a refused read can hold the row, and whether a Stop owns it. */
function setup(mode: 'inline' | 'worker', content = prompt('T1'), holds: { on?: boolean; stopping?: boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'attach-control-')), file = join(root, 'session.jsonl')
  writeFileSync(file, content)
  const row = { agentId: 'agent', sessionId: 'session', engine: 'claude', transcriptPath: file,
    cwd: root, model: null, cliVersion: null, evidenceRevision: 0 } as RegisteredSession
  // The other engines' streams, their worker in this process (testing/otherStreamsInProcess.ts).
  const others = inProcessOtherStreams({ bySession: () => row, frame: (session, frame) => ingest.acceptStreamFrame(session, frame),
    refused: session => ingest.holdTranscript(session) })
  const normalizers = createSessionNormalizers(others.streams, { held: () => false, closed: () => {}, forget: () => {} }), emit = vi.fn(), settled = vi.fn()
  let worker = engineLiveRequests('claude')
  const transport = createLiveTransport({ call: async (_service, type, payload) =>
    await worker[type](payload, { owner: true, local: true }) as Record<string, unknown> })
  transport.connected('engine-claude')
  const local = new Watcher()
  const refused = vi.fn((session: RegisteredSession) => ingest.holdTranscript(session)), announce = vi.fn()
  const { watcher, live } = createLiveWatcher(local, { handles: () => mode === 'worker', transport,
    bySession: () => row, frame: (session, frame) => ingest.acceptFrame(session.sessionId, session.engine, frame),
    reattach: session => attach.attachSession(session, true), hold: (session, reason) => attach.holdInterpretation(session, reason),
    refused: session => ingest.holdTranscript(session) }, others.streams)
  const profile = { ingest: vi.fn(), commit: vi.fn(), config: vi.fn(async () => {}) }
  const attach = createAttach({ liveFor, normalizers, others: others.streams, remoteLive: live, watcher, resolve: () => row,
    setInterpretationHold: (_id, revision, reason, create) => {
      if (row.identityHold || row.evidenceRevision !== revision || (!row.interpretationHold && !(create && reason))) return false
      if (!row.interpretationHold) row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
      if (reason) row.interpretationHold = reason; else delete row.interpretationHold
      return true
    }, announceSession: vi.fn(), terminalGone: async () => false,
    runtimeProfiles: { transcriptFields: () => [], beginHydrate: () => profile, hydrate: vi.fn(), hydrateEvidence: vi.fn(), ingest: () => false,
      ingestConfig: async () => false, ingestPane: () => false, capturePane: async () => null },
    cursorDiscovery: { add: async () => {} }, device: () => undefined, captureTerminal: async () => null,
    emit, settled, tokenUsage: { changed: () => {} }, questionWatcher: { start: vi.fn() }, terminalLabel: () => 'private fixture',
    storeOf: async () => null, concurrency: 1, refused })
  const ingest = createIngest({ liveFor, has: () => true, bySession: () => row, normalizers,
    tokenUsage: { changed: vi.fn() }, device: () => undefined, runtimeProfiles: { ingest: () => false, evidence: () => false },
    announceTurnAborted: vi.fn(), emit, attachSession: attach.attachSession, announceSession: announce,
    stopping: () => holds.stopping ? Promise.resolve() : undefined,
    setIdentityHold: (_id, reason) => {
      if (!holds.on || row.identityHold === reason) return false
      row.identityHold = reason; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1
      return true
    } })
  ingest.wireWatcher(watcher)
  const cancels = { input: { cancel: vi.fn(), cancelConfirmed: vi.fn(async () => true) }, device: { turnEnded: vi.fn() },
    stopHeartbeat: vi.fn(), questionWatcher: { stop: vi.fn() }, mirror: { cancel: vi.fn() }, turnActivity: { observe: vi.fn() },
    turnStartedAt: new Map<string, number>(), tell: vi.fn() }
  const cancel = createCancel({ ...cancels, device: () => cancels.device, resolve: () => row, beforeCancel: attach.beforeCancel, normalizers })
  const hooks = createTurnHooks({ resolve: () => row, normalizers, others: others.streams, holdStop: attach.holdStop, afterStop: attach.afterStop,
    emit, drain: async () => watcher.pollSession(row.sessionId), announceTurnAborted: vi.fn(),
    armAgyIdleWatch: vi.fn(), clearAgyIdleWatch: vi.fn(), mirror: { noteEngineStopped: vi.fn() },
    turnActivity: { withdraw: vi.fn() }, tell: vi.fn(), awaitDialog: vi.fn(), log: () => {} })
  const hold = () => { row.identityHold = 'native evidence unavailable'; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1 }
  const recover = (words = 'recovering') => { delete row.identityHold; row.evidenceRevision = (row.evidenceRevision ?? 0) + 1; row.interpretationHold = words }
  cleanups.push(async () => { attach.forget(row.sessionId); await watcher.stop(); await others.stop(); rmSync(root, { recursive: true, force: true }) })
  return { row, file, normalizers, emit, settled, attach, cancel, cancels, hooks, profile, watcher, live, hold, recover, others, refused, announce,
    restartWorker: () => { worker = engineLiveRequests('claude') },
    failReads: (error: string) => {
      const reply = async () => ({ version: LIVE_VERSION, error })
      worker = { ...worker, [LIVE_PREPARE]: reply, [LIVE_READ]: reply }
    } }
}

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
  const record = (text: string) => JSON.stringify({ type: 'user.message', data: { content: text }, id: text, parentId: '' })
  const t = setup('inline', record('T1') + '\n')
  t.row.engine = 'copilot'
  // Its stream, in its worker: the fold of T1 leaves its turn open, as Copilot's records do until its agentStop.
  await t.attach.attachSession(t.row)
  const normalizer = t.others.worker.all()[0].normalizer!
  if (retained) {
    t.hooks.onTurnStop({ sessionId: t.row.sessionId })
    await vi.waitFor(() => expect(normalizer.turnOpen).toBe(false), { timeout: 3_000 })
    appendFileSync(t.file, record('T2') + '\n')
    await vi.waitFor(() => expect(t.normalizers.sessionTurnOpen(t.row.sessionId)).toBe(true), { timeout: 3_000 })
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

const record = (text: string) => JSON.stringify({ type: 'user.message', data: { content: text }, id: text, parentId: '' }) + '\n'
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
  expect(t.cancels.input.cancel).toHaveBeenCalledExactlyOnceWith(t.row.agentId)
  expect(t.cancels.device.turnEnded).toHaveBeenCalledExactlyOnceWith(t.row.agentId, true)
  for (const told of [t.cancels.stopHeartbeat, t.cancels.questionWatcher.stop, t.cancels.mirror.cancel, t.cancels.tell]) {
    expect(told).toHaveBeenCalledExactlyOnceWith(t.row.sessionId)
  }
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
