import { removeRegistryAgent } from '../testing/registryFixtures.js'
import { screenFor } from '../engines/screens.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CloseAgentService, inspectCloseActivity as inspectCloseReading, type CloseActivity, type CloseAgentServiceDeps, type AgentCloseRequest, type Inspected } from './closeAgentService.js'
import type { PersonDialog, ScreenReading } from '../engines/facets/screen.js'
import { teamHold } from '../engines/kit/screen.js'
import { submissionPolicy } from '../engines/submissionPolicies.js'
import { ENGINES } from '../engines/types.js'
import * as TAKEOVER from './__fixtures__/takeoverScreens.js'
import { registry, type RegisteredSession } from './registry.js'
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { env } from '../config/env.js'
import { SessionCheckpointStore } from './sessionCheckpoint.js'
import { IdentityReadUnavailable } from '../engines/kit/identityScan.js'
import { findResumedTranscript } from './sessionRepair.js'
import { showsBeforeConversation } from '../core/agents/close.js'
import { readInlineScreen } from '../testing/inlineScreen.js'
import { piSessionFolder } from '../engines/repairIdentities.js'
import { OPENCLAW_FIRST_TASK, OPENCLAW_STATES } from '../engines/openclaw/contract.js'
import { REGISTRY_WRITE_DEADLINE_MS } from './registryPersistence.js'

// A registry write the disk stalls past its deadline fails by design (the product's 5 s bound); no case here means it
// to. A loaded runner expired one (#5240): the deadline, and the clock a write checks it on, are held off the host's.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
const deadline = await vi.hoisted(() => import('../testing/registryDeadline.js'))
vi.mock('node:fs/promises', original => deadline.slowSyncFsPromises(original))
beforeEach(() => { deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS) })

let row: RegisteredSession
let service: CloseAgentService
let deps: CloseAgentServiceDeps
let time: number
/** What the close's read saw: the activity, and the dialog on screen that waits on the person (#5479). */
const seen = (activity: CloseActivity, dialog: PersonDialog | null = null): Inspected => ({ activity, dialog })
const request = (mode: AgentCloseRequest['mode'] = 'idle'): AgentCloseRequest => ({ agentId: row.agentId,
  sessionId: row.sessionId, createdAt: new Date(row.registeredAt).toISOString(), mode })
beforeEach(async () => {
  time = 10_000
  const pending = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%88' }], cwd: '/tmp' }))!
  row = registry.byAgent(pending.agentId)!
  Object.assign(row, { sessionId: 'history', processIdentity: { pid: 777, startMarker: 'born', executable: 'codex' } })
  const home = join(env.ADAPTER_DATA_DIR, 'close-history', row.agentId)
  mkdirSync(join(home, 'sessions'), { recursive: true })
  Object.assign(row, { codexHome: home, transcriptPath: join(home, 'sessions', 'history.jsonl') })
  writeFileSync(row.transcriptPath!, '{"history":"fixture"}\n')
  deps = { registry, now: () => time, activity: vi.fn(async (): Promise<Inspected> => seen('idle')), checkpoint: vi.fn(async () => {}),
    changed: vi.fn(), stop: vi.fn(async (id, options) => {
      await options.checkpoint?.(row, 'before')
      await options.beforeStop?.(row)
      if (options.current?.() === false) throw new Error('cancelled')
      ;(await removeRegistryAgent(registry, id))
    }) }
  service = new CloseAgentService(deps)
})
afterEach(async () => {
  service.dispose(); vi.useRealTimers(); vi.restoreAllMocks()
  // The restore ends the hold, and the cleanup writes the registry too.
  deadline.holdRegistryDeadline(REGISTRY_WRITE_DEADLINE_MS)
  for (const s of registry.list()) (await removeRegistryAgent(registry, s.agentId))
  await registry.flush()
})

it('backs up an idle session before stopping, without treating a tab switch as Close', async () => {
  service.start()
  expect(deps.activity).not.toHaveBeenCalled()
  expect(await service.request(request())).toEqual({ closed: true })
  expect(deps.checkpoint).toHaveBeenCalledOnce()
  expect(deps.activity).toHaveBeenCalledTimes(2)
})
it.each<CloseActivity>(['idle', 'working'])('an inspect of %s says that input is on its way, as it was before the activity was read', async activity => {
  let underWay = true
  deps.inputUnderWay = vi.fn(() => underWay)
  // It is taken as the activity is read.
  vi.mocked(deps.activity).mockImplementation(async () => { underWay = false; return seen(activity) })
  expect(await service.request(request('inspect'))).toEqual({ activity, inputUnderWay: true })
  expect(deps.inputUnderWay).toHaveBeenCalledWith(row.agentId)
  expect(await service.request(request('inspect'))).toEqual({ activity })
})
it.each<CloseActivity>(['working', 'needs_input', 'draft', 'unknown'])('leaves %s work alive until explicitly approved', async activity => {
  vi.mocked(deps.activity).mockResolvedValue(seen(activity))
  expect(await service.request(request('inspect'))).toEqual({ activity })
  expect(await service.request(request())).toEqual({ error: 'SESSION_NOT_IDLE', activity })
  expect(deps.stop).not.toHaveBeenCalled()
  expect(await service.request(request('now'))).toEqual({ closed: true })
  expect(deps.checkpoint).toHaveBeenCalledOnce()
})
it.each(['session', 'creation'] as const)('rejects an outdated %s before reading or stopping', async part => {
  const stale = request()
  if (part === 'session') row.sessionId = 'new'
  else row.registeredAt++
  expect(await service.request(stale)).toEqual({ error: 'AGENT_CHANGED' })
  expect(deps.activity).not.toHaveBeenCalled()
  expect(deps.stop).not.toHaveBeenCalled()
})
it('rechecks activity after the checkpoint so newly started work stays alive', async () => {
  vi.mocked(deps.activity).mockResolvedValueOnce(seen('idle')).mockResolvedValue(seen('working'))
  expect(await service.request(request())).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'working' })
  expect(registry.byAgent(row.agentId)).toBe(row)
})
it('checkpoint failure retains the session and reports the failure', async () => {
  vi.mocked(deps.checkpoint).mockRejectedValue(Object.assign(new Error('Disk full'), { code: 'HISTORY_NOT_SAVED' }))
  expect(await service.request(request())).toMatchObject({ error: 'HISTORY_NOT_SAVED', detail: 'Disk full' })
  expect(registry.byAgent(row.agentId)).toBe(row)
})
it('a queued Close preserves its intent and reason while native identity is unavailable, then retries', async () => {
  vi.mocked(deps.stop).mockRejectedValueOnce(new IdentityReadUnavailable('the process record is incomplete'))
  await expect(service.request(request('after_task'))).resolves.toEqual({ deferred: true })
  const plan = row.closePlan!
  await service.tick()
  time += 5_000
  await service.tick()
  expect(registry.byAgent(row.agentId)?.closePlan).toEqual({ ...plan,
    state: 'waiting', detail: 'Conversation identity is held: the process record is incomplete.' })
  expect(deps.checkpoint).not.toHaveBeenCalled()
  await service.tick()
  expect(deps.stop).toHaveBeenCalledTimes(2)
  expect(deps.checkpoint).toHaveBeenCalledOnce()
  expect(registry.byAgent(row.agentId)).toBeUndefined()
})
it.each(['capture', 'checkpoint'] as const)('a queued Pi Close retries real native evidence held during %s', async phase => {
  const previousHome = env.PI_HOME
  env.PI_HOME = join(env.ADAPTER_DATA_DIR, 'pi-close', row.agentId)
  const cwd = join(env.PI_HOME, 'workspace'), directory = join(env.PI_HOME, 'checkpoints')
  mkdirSync(cwd, { recursive: true })
  Object.assign(row, { engine: 'pi', sessionId: 'queued-conversation', transcriptPath: null, cwd, codexHome: undefined })
  const folder = join(env.PI_HOME, 'agent', 'sessions', piSessionFolder(cwd))
  mkdirSync(folder, { recursive: true }); mkdirSync(directory)
  const native = join(folder, `day_${row.sessionId}.jsonl`), duplicate = join(folder, `next_${row.sessionId}.jsonl`)
  const header = JSON.stringify({ type: 'session', id: row.sessionId, cwd }) + '\n'
  const store = new SessionCheckpointStore(directory)
  deps.checkpoint = vi.fn(s => store.save(s, { screen: 'The private terminal is idle' }))
  deps.stop = vi.fn(async (id, options) => {
    const captured = { ...row }
    if (phase === 'capture') captured.transcriptPath = await findResumedTranscript('pi', row.sessionId, { cwd })
    await options.checkpoint!(captured, 'before')
    await options.beforeStop!(captured)
    expect(options.current!()).toBe(true)
    ;(await removeRegistryAgent(registry, id))
  })
  try {
    writeFileSync(native, '{partial')
    expect(await service.request(request('after_task'))).toEqual({ deferred: true })
    const plan = row.closePlan!
    await service.tick(); time += 5_000; await service.tick()
    expect(registry.byAgent(row.agentId)?.closePlan).toMatchObject({ id: plan.id, state: 'waiting', detail: expect.stringContaining('could not be read') })
    expect(readdirSync(directory)).toEqual([])
    writeFileSync(native, header); writeFileSync(duplicate, header)
    await service.tick()
    expect(registry.byAgent(row.agentId)?.closePlan).toMatchObject({ id: plan.id, state: 'waiting', detail: 'More than one file matches this Pi conversation.' })
    expect(readdirSync(directory)).toEqual([])
    rmSync(duplicate)
    await service.tick()
    expect(registry.byAgent(row.agentId)).toBeUndefined()
    const saved = JSON.parse(readFileSync(join(directory, readdirSync(directory).find(file => /^[a-f0-9]{64}\.json$/.test(file))!), 'utf8'))
    expect(saved.source).toBe(native)
    expect(readFileSync(join(directory, saved.file), 'utf8')).toBe(header)
    expect(deps.stop).toHaveBeenCalledTimes(3)
  } finally { env.PI_HOME = previousHome }
})
it('cleanup requires open-tab support and checks again after history is saved', async () => {
  const close = { ...request('now'), onlyIfHidden: true }
  expect(await service.request(close)).toMatchObject({ error: 'UNSUPPORTED' })
  deps.openTabs = { isHidden: () => true, assertHidden: vi.fn().mockResolvedValueOnce(undefined)
    .mockRejectedValueOnce(Object.assign(new Error('Now in a tab'), { code: 'SESSION_IN_TAB' })) }
  expect(await service.request(close)).toMatchObject({ error: 'SESSION_IN_TAB' })
  expect(deps.checkpoint).toHaveBeenCalledOnce()
  expect(registry.byAgent(row.agentId)).toBe(row)
})
it('a new local tab cancels cleanup at the final process fence', async () => {
  let hidden = true
  deps.openTabs = { isHidden: () => hidden, assertHidden: vi.fn(async () => {}) }
  vi.mocked(deps.stop).mockImplementation(async (_id, options) => {
    await options.beforeStop?.(row)
    hidden = false
    expect(options.current?.()).toBe(false)
    throw new Error('Opened while closing')
  })
  expect(await service.request({ ...request('now'), onlyIfHidden: true })).toMatchObject({ error: 'CLOSE_FAILED' })
  expect(registry.byAgent(row.agentId)).toBe(row)
})
it('an explicitly reviewed cleanup closes unknown activity through the history checkpoint', async () => {
  deps.openTabs = { isHidden: () => true, assertHidden: vi.fn(async () => {}) }
  vi.mocked(deps.activity).mockResolvedValue(seen('unknown'))
  expect(await service.request({ ...request('now'), onlyIfHidden: true })).toEqual({ closed: true })
  expect(deps.checkpoint).toHaveBeenCalledOnce()
  expect(deps.openTabs.assertHidden).toHaveBeenCalledTimes(2)
})
it('joins repeated clicks and cancels a pending close when reopened during its backup', async () => {
  let finish!: () => void
  vi.mocked(deps.checkpoint).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const first = service.request(request())
  expect(service.request(request())).toBe(first)
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  await service.cancel(row.agentId)
  finish()
  expect((await first).error).toBeTruthy()
  expect(registry.byAgent(row.agentId)).toBe(row)
})
// Two windows on one agent (e2e/windows.e2e.ts): a request is answered by a job of its own kind only.
it('a close asked for while another window\'s inspect is still reading is carried out, and each is answered for itself', async () => {
  let read!: (seen: Inspected) => void
  vi.mocked(deps.activity).mockImplementationOnce(() => new Promise(resolve => { read = resolve }))
  const inspecting = service.request(request('inspect'))
  await vi.waitFor(() => expect(read).toBeTypeOf('function'))
  const closing = service.request(request('now'))
  expect(closing).not.toBe(inspecting)
  read(seen('idle'))
  expect(await inspecting).toEqual({ activity: 'idle' })
  expect(await closing).toEqual({ closed: true })
  expect(registry.byAgent(row.agentId)).toBeUndefined()
})
it('an inspect asked for while a close is saving waits for it, and is never answered as the close', async () => {
  let finish!: () => void
  vi.mocked(deps.checkpoint).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const closing = service.request(request('now'))
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  const inspecting = service.request(request('inspect'))
  finish()
  expect(await closing).toEqual({ closed: true })
  expect(await inspecting).toEqual({ error: 'AGENT_CHANGED' })
})
it('a close of one already closed, the same conversation, is closed: asked after it, or waiting behind the close that did it', async () => {
  // A window closing a tab closes its panes one at a time; the harnesses a pane's harness started close with it
  // (services/agentCleanup.ts), and the window's own close of one of them was answered AGENT_CHANGED.
  const asked = request()
  const closedAlready = vi.fn((r: AgentCloseRequest) => r.agentId === asked.agentId && r.sessionId === asked.sessionId && !registry.byAgent(r.agentId) ? row : null)
  service.dispose()
  service = new CloseAgentService({ ...deps, closedAlready })
  let finish!: () => void
  vi.mocked(deps.checkpoint).mockImplementationOnce(() => new Promise(resolve => { finish = resolve }))
  const cleanup = service.request(request('now'))
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  const window = service.request(request('idle'))
  finish()
  expect(await cleanup).toEqual({ closed: true })
  expect(await window).toEqual({ closed: true })
  expect(await service.request(request('now'))).toEqual({ closed: true })
  expect(deps.stop).toHaveBeenCalledOnce()
  // A close after its task is about a live one: it changed.
  expect(await service.request(request('after_task'))).toEqual({ error: 'AGENT_CHANGED' })
  // Another conversation by that id was not closed.
  expect(await service.request({ ...request('now'), sessionId: 'other' })).toEqual({ error: 'AGENT_CHANGED' })
})
it('an inspect of one already closed, the same conversation, is closed', async () => {
  // The terminal client inspects before every close: one asked again after a close it shows as unconfirmed (its
  // answer lost, or the harness bound a conversation meanwhile) was answered AGENT_CHANGED, "Stop not confirmed".
  const asked = request()
  const closedAlready = vi.fn((r: AgentCloseRequest) => r.agentId === asked.agentId && r.sessionId === asked.sessionId && !registry.byAgent(r.agentId) ? row : null)
  service.dispose()
  service = new CloseAgentService({ ...deps, closedAlready })
  expect(await service.request(request('now'))).toEqual({ closed: true })
  expect(await service.request(request('inspect'))).toEqual({ closed: true })
  expect(await service.request({ ...request('inspect'), sessionId: 'other' })).toEqual({ error: 'AGENT_CHANGED' })
  expect(deps.stop).toHaveBeenCalledOnce()
  expect(deps.activity).toHaveBeenCalledOnce()
})
it('a close now asked for while a close after the task is being planned closes now', async () => {
  let read!: (seen: Inspected) => void
  vi.mocked(deps.activity).mockImplementationOnce(() => new Promise(resolve => { read = resolve }))
  const deferring = service.request(request('after_task'))
  await vi.waitFor(() => expect(read).toBeTypeOf('function'))
  const closing = service.request(request('now'))
  read(seen('working'))
  expect(await deferring).toEqual({ deferred: true })
  expect(await closing).toEqual({ closed: true })
  expect(deps.stop).toHaveBeenCalledOnce()
})
it('a person\'s own close is not answered by a cleanup that finds the agent on screen again', async () => {
  let shown!: () => void
  deps.openTabs = { isHidden: () => false, assertHidden: vi.fn(() => new Promise<void>((_, reject) => {
    shown = () => reject(Object.assign(new Error('Now in a tab'), { code: 'SESSION_IN_TAB' }))
  })) }
  const cleanup = service.request({ ...request('now'), onlyIfHidden: true })
  await vi.waitFor(() => expect(shown).toBeTypeOf('function'))
  const closing = service.request(request('now'))
  shown()
  expect(await cleanup).toMatchObject({ error: 'SESSION_IN_TAB' })
  expect(await closing).toEqual({ closed: true })
})
it('persists a deferred close, survives a daemon restart and waits for sustained idle', async () => {
  vi.mocked(deps.activity).mockResolvedValue(seen('working'))
  expect(await service.request(request('after_task'))).toEqual({ deferred: true })
  const plan = row.closePlan!
  expect(plan.state).toBe('waiting')
  expect(deps.stop).not.toHaveBeenCalled()
  expect(await service.request(request('after_task'))).toEqual({ deferred: true })
  expect(row.closePlan?.id).toBe(plan.id)
  service.dispose()
  registry.load()
  row = registry.byAgent(row.agentId)!
  expect(row.closePlan?.id).toBe(plan.id)
  service = new CloseAgentService(deps)
  await service.tick()
  vi.mocked(deps.activity).mockResolvedValue(seen('idle'))
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  time += 5_000
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
})

it('durably records a deferred close that arrives during a registry discovery transaction', async () => {
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const transaction = registry.transaction(async () => { await hold })
  try {
    const closing = service.request(request('after_task'))
    await vi.waitFor(() => expect(deps.activity).toHaveBeenCalledOnce())
    await new Promise(resolve => setImmediate(resolve))
    expect(row.closePlan).toBeUndefined()
    finish()
    await transaction
    expect(await closing).toEqual({ deferred: true })
    expect(registry.byAgent(row.agentId)?.closePlan?.state).toBe('waiting')
    registry.load()
    expect(registry.byAgent(row.agentId)?.closePlan?.state).toBe('waiting')
  } finally { finish(); await transaction }
})

it('does not defer a close if its conversation changes before the discovery transaction commits', async () => {
  let finish!: () => void
  const hold = new Promise<void>(resolve => { finish = resolve })
  const transaction = registry.transaction(async () => { await hold })
  try {
    const closing = service.request(request('after_task'))
    await vi.waitFor(() => expect(deps.activity).toHaveBeenCalledOnce())
    row.sessionId = 'another-conversation'
    finish()
    await transaction
    expect(await closing).toEqual({ error: 'AGENT_CHANGED' })
    expect(row.closePlan).toBeUndefined()
  } finally { finish(); await transaction }
})

/** Settles once a write is left to wait for a registry transaction's commit (Registry.afterTransaction). */
const waitingForCommit = (): Promise<void> => new Promise(resolve => {
  const after = registry.afterTransaction.bind(registry)
  vi.spyOn(registry, 'afterTransaction').mockImplementation((action => { resolve(); return after(action) }) as typeof after)
})
/** A reconcile pass applying inside its registry transaction, awaiting its handlers (lib/terminalAgentReconciler.ts). */
function applyingPass() {
  let finish!: () => void
  const pass = registry.transaction(() => new Promise<void>(resolve => { finish = resolve }))
  return { commit: () => { finish(); return pass } }
}

// Opening an agent cancels its queued Close (core/agents/update.ts), and an app opens one whenever it likes: refused while
// a pass applied, the plan stayed, and the agent the person had just opened was closed after its task.
it('cancels a queued close while a reconcile pass applies', async () => {
  expect(await service.request(request('after_task'))).toEqual({ deferred: true })
  const waiting = waitingForCommit(), pass = applyingPass()
  const cancelled = service.request(request('cancel')).catch((error: Error) => error.message)
  try { await Promise.race([cancelled, waiting]) } finally { await pass.commit() }
  expect(await cancelled).toEqual({ cancelled: true })
  expect(registry.byAgent(row.agentId)?.closePlan).toBeUndefined()
  registry.load()
  expect(registry.byAgent(row.agentId)?.closePlan).toBeUndefined()
})

// The cleanup's timer comes due whenever it likes too: refused while a pass applied, a failed Close was not marked failed
// and went on being tried, and a reason was not shown.
it.each(['result-error', 'activity-error'] as const)('records a queued close\'s %s reason while a reconcile pass applies', async path => {
  await service.request(request('after_task'))
  await service.tick(); time += 5_000
  if (path === 'result-error') vi.mocked(deps.checkpoint).mockRejectedValue(new Error('Disk full'))
  else vi.mocked(deps.activity).mockRejectedValue(new Error('Activity unavailable'))
  const waiting = waitingForCommit(), pass = applyingPass()
  const ticked = service.tick()
  try { await Promise.race([ticked, waiting]) } finally { await pass.commit() }
  await ticked
  expect(registry.byAgent(row.agentId)?.closePlan).toMatchObject(path === 'result-error'
    ? { state: 'failed', detail: 'Disk full' } : { state: 'waiting', detail: 'Activity unavailable' })
})
it('keeps questions and subsequent turns alive during a deferred close', async () => {
  await service.request(request('after_task'))
  await service.tick()
  time += 5_000
  vi.mocked(deps.activity).mockResolvedValue(seen('needs_input'))
  await service.tick()
  vi.mocked(deps.activity).mockResolvedValue(seen('working'))
  await service.tick()
  vi.mocked(deps.activity).mockResolvedValue(seen('idle'))
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  time += 5_000
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
})
it.each(['cancel', 'new-process', 'new-conversation'] as const)('does not execute a queued close after %s', async action => {
  await service.request(request('after_task'))
  await service.tick()
  time += 5_000
  if (action === 'cancel') expect(await service.request(request('cancel'))).toEqual({ cancelled: true })
  else if (action === 'new-process') row.processIdentity!.startMarker = 'replacement'
  else row.sessionId = 'replacement'
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  expect(row.closePlan).toBeUndefined()
})
it('reports one deferred save failure instead of retrying forever', async () => {
  await service.request(request('after_task'))
  await service.tick()
  vi.mocked(deps.checkpoint).mockRejectedValue(new Error('Disk full'))
  time += 5_000
  await service.tick()
  expect(row.closePlan).toMatchObject({ state: 'failed', detail: 'Disk full' })
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
})
it('will not acknowledge a deferred close when durable storage fails', async () => {
  vi.spyOn(registry, 'setClosePlan').mockImplementation(() => { throw new Error('Disk full') })
  expect(await service.request(request('after_task'))).toMatchObject({ error: 'CLOSE_FAILED' })
  expect(deps.stop).not.toHaveBeenCalled()
})

it('uses a known empty composer, not inactivity, to establish idle', () => {
  const screen = '›\n\n  100% context left'
  expect(inspectCloseActivity(row, screen, false, false)).toBe('idle')
  expect(inspectCloseActivity(row, screen, undefined, false)).toBe('unknown')
  expect(inspectCloseActivity(row, screen, true, false)).toBe('working')
  expect(inspectCloseActivity(row, screen, false, true)).toBe('needs_input')
  expect(inspectCloseActivity(row, null, false, false)).toBe('unknown')
  expect(inspectCloseActivity(row, '› A draft\n  100% context left', false, false)).toBe('draft')
  expect(inspectCloseActivity(row, `${screen}\n  ◎ /goal active (41m)`, false, false)).toBe('working')
  expect(inspectCloseActivity({ ...row, engine: 'claude' }, '❯\n  2 background tasks', false, false)).toBe('working')
})
it('reads an idle agy as idle, and one with a background task as working', () => {
  const agy = (name: string) => inspectCloseActivity({ ...row, engine: 'agy' }, readFileSync(new URL(`../engines/agy/__fixtures__/${name}.txt`, import.meta.url), 'utf8'), false, false)
  expect(agy('idle-after-turn-1.6.3-110x32')).toBe('idle')
  expect(agy('idle-background-1.6.3-110x32')).toBe('working')
  expect(agy('background-focused-1.6.3-110x32')).toBe('working')
})

it('a dialog on screen is the person\'s, even inside an open turn (#5479)', () => {
  // Claude Code asks which account at a resume or at a turn's API call: the turn stays open, and nothing works until
  // the person answers in its terminal.
  expect(inspectCloseActivity({ ...row, engine: 'claude' }, TAKEOVER.CLAUDE_ACCOUNT_PROMPT, true, false)).toBe('needs_input')
})

it('an inspect of a harness at a dialog names its kind; a close of it is refused as not idle', async () => {
  vi.mocked(deps.activity).mockResolvedValue(seen('needs_input', 'account'))
  expect(await service.request(request('inspect'))).toEqual({ activity: 'needs_input', dialog: 'account' })
  expect(await service.request(request('idle'))).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'needs_input' })
  expect(deps.stop).not.toHaveBeenCalled()
})

// #4836: the team hold reads a Claude Code or Codex at work as open to typing, which is how it read `esc to interrupt`
// under a spinner it does not recognise. That line still says the pane works, here and in the purge's check.
it('reads a Claude Code or Codex showing esc to interrupt as working, its spinner not recognised', () => {
  expect(inspectCloseActivity(row, 'Working (esc to interrupt)\n›\n  100% context left', false, false)).toBe('working')
  const rule = '─'.repeat(60)
  expect(inspectCloseActivity({ ...row, engine: 'claude' }, [rule, '❯ ', rule,
    '  ⏵⏵ bypass permissions on (shift+tab to cycle) · esc to interrupt', ''].join('\n'), false, false)).toBe('working')
})

// #5661, a real run: Claude Code 2.1.354 at its weekly limit waits for the reset itself, under an empty prompt. Its hold of a
// teammate's message read as `unknown` here, and the account switch, the restart and Close took that for a harness not idle.
it('reads Claude Code\'s own wait for a limit\'s reset as idle, its turn closed or not known; an open turn or a dialog as before', () => {
  const claude = { ...row, engine: 'claude' as const }
  const fixture = (name: string) => readFileSync(join(import.meta.dirname, '..', 'engines', 'claude', '__fixtures__', name), 'utf8')
  for (const name of ['limit-wait-2.1.354-80x24.txt', 'limit-wait-2.1.353-transcribed.txt']) {
    const wait = fixture(name)
    expect(inspectCloseActivity(claude, wait, false, false), name).toBe('idle')
    expect(inspectCloseActivity(claude, wait, undefined, false), name).toBe('idle')
    expect(inspectCloseActivity(claude, wait, true, false), name).toBe('working')
    expect(inspectCloseActivity(claude, wait, false, true), name).toBe('needs_input')
    expect(inspectCloseActivity(claude, wait.replace('  ⚠ Usage limit reached', '✻ Pondering… (12s · esc to interrupt)\n  ⚠ Usage limit reached'),
      false, false), name).toBe('working')
  }
  expect(inspectCloseActivity(claude, fixture('question-2opt-2.1.339-60x13.txt'), false, false)).toBe('needs_input')
})

// Found end to end (e2e/openclawShow.e2e.ts row 5): an OpenClaw whose launch failed, its first task never taken over a
// history that never loaded, could be closed only with --now, though the person is told to close it and start again.
it('reads an OpenClaw whose first task was never taken as idle, unless a run shows on its screen or a turn is open', () => {
  const screen = (name: string) => readFileSync(join(import.meta.dirname, '..', 'engines', 'openclaw', '__fixtures__', `screen-${name}.txt`), 'utf8')
  const failed = { engine: 'openclaw', sessionId: 'agent:main:plain', transcriptPath: null, boundAt: 1,
    launch: { state: 'failed', ...OPENCLAW_FIRST_TASK } } as const
  expect(inspectCloseActivity(failed, screen('history-failed'), false, false)).toBe('idle')
  expect(inspectCloseActivity(failed, screen('history-failed'), undefined, false)).toBe('idle')
  expect(inspectCloseActivity(failed, screen('running-quiet'), false, false)).toBe('working')
  expect(inspectCloseActivity(failed, screen('history-failed'), true, false)).toBe('working')
  expect(inspectCloseActivity(failed, null, false, false)).toBe('unknown')
  // Any other launch that failed may have work of its own, an engine Harness lost track of: as before.
  expect(inspectCloseActivity({ ...failed, launch: { state: 'failed', error: 'START_FAILED' } }, screen('history-failed'), false, false)).toBe('unknown')
  expect(inspectCloseActivity({ ...failed, launch: undefined }, screen('history-failed'), false, false)).toBe('unknown')
})

it('reads an OpenClaw whose launch failed for a missing Gateway token as idle: its TUI exited before any work', () => {
  const noToken = readFileSync(join(import.meta.dirname, '..', 'engines', 'openclaw', '__fixtures__', 'screen-no-token.txt'), 'utf8')
  const failed = { engine: 'openclaw', sessionId: '', transcriptPath: null, boundAt: null,
    launch: { state: 'failed', error: 'OPENCLAW_NO_TOKEN', detail: OPENCLAW_STATES.noToken } } as const
  expect(inspectCloseActivity(failed, noToken, undefined, false)).toBe('idle')
  expect(inspectCloseActivity(failed, noToken, true, false)).toBe('working')
  expect(inspectCloseActivity(failed, null, undefined, false)).toBe('unknown')
})

it('reads Codex 0.160\'s goal indicator: pursuing one is working, every other state is not', () => {
  // As 0.160 draws it with its status line on: the composer empty with its dim placeholder, and the
  // goal in magenta at the right of the status line (tui/src/bottom_pane/footer.rs).
  const screen = (goal: string) => '\u001b[1m›\u001b[0m \u001b[2mAsk Codex to do anything\u001b[0m\n\n'
    + `  gpt-5.6-sol default · /tmp/project                      \u001b[35m${goal}\u001b[0m`
  expect(inspectCloseActivity(row, screen('Pursuing goal (41m)'), false, false)).toBe('working')
  expect(inspectCloseActivity(row, screen('Pursuing goal'), false, false)).toBe('working')
  for (const state of ['Goal paused (/goal resume)', 'Goal stalled (/goal resume)', 'Goal hit usage limits (/goal resume)',
    'Goal unmet (41m)', 'Goal abandoned', 'Goal achieved (41m)', 'Goal achieved']) {
    expect(inspectCloseActivity(row, screen(state), false, false), state).toBe('idle')
  }
})

it('reads Codex browsing its transcript as someone at the pane, not as idle', () => {
  const browsing = '\u001b[2m› Ask Codex to do anything\u001b[0m\n\n\u001b[36mBrowsing\u001b[0m · ↵ rewind · esc back'
  expect(inspectCloseActivity(row, browsing, false, false)).toBe('needs_input')
})

const agyScreen = (name: string) => readFileSync(join(import.meta.dirname, '..', 'engines', 'agy', '__fixtures__', `${name}.txt`), 'utf8')
const unusedScreens = {
  agy: agyScreen('idle-first-1.6.3-110x32'),
  // Prompt/footer styling observed in the unused Companions terminal; path redacted.
  codex: '\u001b[1m\u001b[38;5;215m›\u001b[0m\u001b[48;5;234m \u001b[2mAsk Codex to do anything\u001b[0m\n\n  GPT-6-Astra max · /tmp/companions\n  ? for shortcuts · 1 warning · f2 to view',
  claude: '────────────\n❯\u00a0\u001b[2mAsk about the codebase\u001b[0m\n────────────\n  ? for shortcuts',
}

it.each(['claude', 'codex', 'agy'] as const)('closes an unused %s chat only after saving its screen', async engine => {
  Object.assign(row, { engine, sessionId: '', transcriptPath: null, launch: { state: 'ready' } })
  const screen = unusedScreens[engine]
  const directory = join(env.ADAPTER_DATA_DIR, 'unused-checkpoints', row.agentId)
  const store = new SessionCheckpointStore(directory)
  deps.activity = vi.fn(async () => seen(inspectCloseActivity(row, screen, undefined, false)))
  deps.checkpoint = vi.fn((s, phase) => store.save(s, { screen: phase === 'before' ? screen : null }))
  deps.stop = vi.fn(async (id, options) => {
    await options.checkpoint!(row, 'before')
    await options.beforeStop!(row)
    const manifest = JSON.parse(readFileSync(join(directory, readdirSync(directory).find(f => /^[a-f0-9]{64}\.json$/.test(f))!), 'utf8'))
    expect(JSON.parse(readFileSync(join(directory, manifest.file), 'utf8')).screen).toBe(screen)
    expect(options.current!()).toBe(true)
    await options.checkpoint!(row, 'after')
    ;(await removeRegistryAgent(registry, id))
  })
  expect(await service.request(request('inspect'))).toEqual({ activity: 'idle' })
  expect(await service.request(request('idle'))).toEqual({ closed: true, withoutConversation: true })
  expect(deps.checkpoint).toHaveBeenNthCalledWith(1, row, 'before')
  expect(deps.checkpoint).toHaveBeenNthCalledWith(2, row, 'after')
  expect(registry.byAgent(row.agentId)).toBeUndefined()
})

it.each([
  [null, 'unknown'],
  ['Starting Codex…', 'unknown'],
  ['unrecognized terminal screen', 'unknown'],
  ['› Keep this draft\n  100% context left', 'draft'],
  ['›\n  a multiline draft\n  100% context left', 'draft'],
  ['›\nAllow this action', 'needs_input'],
  ['• Working (4s · esc to interrupt)\n›\n  100% context left', 'working'],
  [`${unusedScreens.codex}\n ◎ /goal active (41m)`, 'working'],
] as const)('does not treat an unused chat as idle with %j', (screen, activity) => {
  Object.assign(row, { sessionId: '', transcriptPath: null })
  expect(inspectCloseActivity(row, screen, undefined, false)).toBe(activity)
  expect(inspectCloseActivity(row, unusedScreens.codex, true, false)).toBe('working')
  expect(inspectCloseActivity(row, unusedScreens.codex, undefined, true)).toBe('needs_input')
})

it.each([
  { sessionId: 'existing-conversation' },
  { transcriptPath: '/tmp/existing-conversation.jsonl' },
  { boundAt: 1 },
  { resumeOnly: true as const },
  { launch: { state: 'starting' as const } },
  { launch: { state: 'failed' as const, error: 'START_FAILED' } },
  { engine: 'terminal' as const },
])('retains unknown turn state with %j', change => {
  const session = { ...row, sessionId: '', transcriptPath: null, ...change }
  expect(inspectCloseActivity(session, '›\n\n  100% context left', undefined, false)).toBe('unknown')
})

/** A screen with nothing on it that waits, works or holds a message; [idle]: whether its empty prompt was seen. */
const quiet = (idle: boolean, hold: string | null = null): ScreenReading => ({ activity: null, busy: false, stoppedGoal: false,
  pane: { idle, plan: false, dialog: false, draft: false }, question: null, messageHold: null, teamHold: hold, dialog: null })
const unused = { sessionId: '', transcriptPath: null, boundAt: null }

// An engine typed into while it works has no hold there, so no hold is not idle: only its prompt seen idle says it (#6050).
it('reads a screen with no hold and no idle prompt as unknown, its turn closed', () => {
  expect(inspectCloseReading(row, quiet(false), false, false)).toBe('unknown')
})

it('reads an unused chat with no hold and no idle prompt on its screen as unknown', () => {
  expect(inspectCloseReading({ ...unused, engine: 'claude' }, quiet(false), undefined, false)).toBe('unknown')
})

it('reads Claude Code\'s wait for a limit\'s reset as idle by its hold, before its prompt is asked (#5661)', () => {
  expect(inspectCloseReading({ ...row, engine: 'claude' }, quiet(false, 'team_waiting_limit'), false, false)).toBe('idle')
})

it.each(ENGINES)('reads an unused %s at its idle prompt as idle exactly when Harness reads its box', engine => {
  expect(inspectCloseReading({ ...unused, engine }, quiet(true), undefined, false)).toBe(submissionPolicy(engine) ? 'idle' : 'unknown')
  expect(inspectCloseReading({ ...unused, engine }, quiet(true), false, false)).toBe('idle')
})

// An unused agy read `unknown` whatever it showed, and could be closed only with --now (#6050).
it.each([
  ['idle-first-1.6.3-110x32', 'idle'],
  ['idle-first-1.6.3-42x18', 'idle'],
  ['trust-1.6.3-110x32', 'needs_input'],
  ['sign-in-1.6.3-110x32', 'needs_input'],
  ['draft-1.6.3-42x18', 'draft'],
  // The person's own status line in place of agy's idle hint: nothing says it is idle.
  ['idle-custom-statusline-1.6.3-90x20', 'unknown'],
] as const)('reads an unused agy showing %s as %s', (screen, activity) => {
  expect(inspectCloseActivity({ ...unused, engine: 'agy' }, agyScreen(screen), undefined, false)).toBe(activity)
})

it.each([{ sessionId: 'a-conversation' }, { launch: { state: 'starting' as const } }])('reads an idle agy with %j and no turn known as unknown', change => {
  expect(inspectCloseActivity({ ...unused, engine: 'agy', ...change }, unusedScreens.agy, undefined, false)).toBe('unknown')
})

/** Every screen the repository has: the engines' fixtures, and the panes the other engines' golden holds whole. */
const screens = (): Array<{ name: string; text: string }> => {
  const src = join(import.meta.dirname, '..')
  const golden = JSON.parse(readFileSync(join(src, 'engines', '__fixtures__', 'other-screens.golden.json'), 'utf8')) as { inputs: Array<{ id: string; text?: string }> }
  return [
    ...[...ENGINES.map(engine => join('engines', engine, '__fixtures__')), join('lib', '__fixtures__')].flatMap(folder =>
      existsSync(join(src, folder)) ? readdirSync(join(src, folder)).filter(name => name.endsWith('.txt'))
        .map(name => ({ name: join(folder, name), text: readFileSync(join(src, folder, name), 'utf8') })) : []),
    ...golden.inputs.flatMap(({ id, text }) => text === undefined ? [] : [{ name: id, text }]),
  ]
}

// What the test of the prompt must not change: an engine whose screen read idle still does. The kit holds every pane
// whose prompt is not idle, so none of them gets there without one.
it('leaves no engine\'s real idle screen unknown: a screen with no hold shows its idle prompt', () => {
  const all = screens()
  expect(all.length).toBeGreaterThan(500)
  const pane = { idle: false, plan: false, dialog: false, draft: false }
  for (const engine of ENGINES) {
    const holds = new Set(all.flatMap(({ text }) => [false, true].map(typesWhileBusy => teamHold(engine, text, pane, null, typesWhileBusy))))
    expect([...holds], engine).toEqual(['team_waiting_idle'])
    // agy's box may take a message with no idle prompt seen, so its idle screens are named below.
    if (engine === 'agy') continue
    const read = all.map(({ name, text }) => ({ name, reading: screenFor(engine).inspect(text) }))
    expect(read.filter(({ reading }) => reading.teamHold === null && !reading.pane.idle).map(({ name }) => name), engine).toEqual([])
  }
})

// The other `idle-*` screens show no idle hint Harness can read (a status line of the person's in its place), or a
// background task. A sub-agent's permission answered, denied or its agent killed leaves agy at its idle prompt, as does
// an answer quoting such a card (#6060).
it('reads agy\'s own screens as idle where its idle prompt can be read, and no other', () => {
  const folder = join(import.meta.dirname, '..', 'engines', 'agy', '__fixtures__')
  const idle = readdirSync(folder).sort().filter(name => name.endsWith('.txt')
    && inspectCloseActivity({ ...row, engine: 'agy' }, readFileSync(join(folder, name), 'utf8'), false, false) === 'idle')
  expect(idle).toEqual(['after-cancel-1.6.3-110x32', 'after-quote-1.6.3-110x46', 'after-skip-1.6.3-110x52',
    'after-turn-1.6.3-110x32', 'error-card-1.6.3-110x36', 'esc-hint-1.6.3-110x40', 'first-1.6.3-110x32', 'first-1.6.3-30x24',
    'first-1.6.3-42x18', 'gauge-1.6.3-110x30', 'plan-1.6.3-110x32', 'short-1.6.3-80x9', 'side-card-1.6.3-110x40',
    'stacked-statusline-1.6.3-110x30', 'vim-normal-1.6.3-110x30'].map(name => `idle-${name}.txt`).concat(
    ['approved-1.6.3-110x32', 'denied-1.6.3-110x32', 'killed-1.6.3-110x32', 'quoted-1.6.3-110x40'].map(name => `subagent-${name}.txt`)))
})

it.each(['working', 'draft', 'unknown'] as const)('retains an unused chat that becomes %s while saving', async activity => {
  Object.assign(row, { sessionId: '', transcriptPath: null })
  vi.mocked(deps.activity).mockResolvedValueOnce(seen('idle')).mockResolvedValue(seen(activity))
  expect(await service.request(request('idle'))).toEqual({ error: 'SESSION_NOT_IDLE', activity })
  expect(registry.byAgent(row.agentId)).toBe(row)
})

it('automatically stops only after two timer observations of sustained idle', async () => {
  vi.useFakeTimers()
  service.dispose()
  const { now: _now, ...realClock } = deps
  service = new CloseAgentService(realClock)
  await service.request(request('after_task'))
  await vi.advanceTimersByTimeAsync(5_000)
  expect(deps.stop).not.toHaveBeenCalled()
  await vi.advanceTimersByTimeAsync(5_000)
  expect(deps.stop).toHaveBeenCalledOnce()
  await vi.mocked(deps.stop).mock.results[0]!.value
  expect(registry.byAgent(row.agentId)).toBeUndefined()
  service.dispose()
  await service.tick()
})
it.each(['unavailable', 'untyped', 'cancelled', 'disposed'] as const)('keeps a queued Close visible through an activity read that is %s', async phase => {
  await service.request(request('after_task'))
  const plan = row.closePlan!
  vi.mocked(deps.activity).mockImplementationOnce(async () => {
    if (phase === 'cancelled') await service.cancel(row.agentId)
    if (phase === 'disposed') service.dispose()
    throw phase === 'untyped' ? null : new Error('The conversation reader is unavailable.')
  })
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  if (phase === 'cancelled') expect(row.closePlan).toBeUndefined()
  else if (phase === 'disposed') expect(row.closePlan).toEqual(plan)
  else {
    expect(row.closePlan).toMatchObject({ id: plan.id, state: 'waiting', detail: expect.any(String) })
    expect(deps.changed).toHaveBeenLastCalledWith(row)
    await service.tick()
    time += 5_000
    await service.tick()
    expect(deps.stop).toHaveBeenCalledOnce()
  }
})
it('resets a deferred idle observation after a failed read instead of stopping on stale evidence', async () => {
  await service.request(request('after_task'))
  await service.tick()
  time += 5_000
  vi.mocked(deps.activity).mockRejectedValueOnce(new Error('disconnected'))
  await service.tick()
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  time += 4_999
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
  time += 1
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
})
it.each(['persist', 'notify'] as const)('contains a failed Close reason %s and retries the existing intent', async stage => {
  await service.request(request('after_task'))
  const id = row.closePlan!.id
  vi.mocked(deps.activity).mockRejectedValueOnce(new Error('Reader unavailable'))
  if (stage === 'persist') vi.spyOn(registry, 'setClosePlan').mockImplementationOnce(() => { throw Error('Disk full') })
  else vi.mocked(deps.changed).mockImplementationOnce(() => { throw Error('Client disconnected') })
  await expect(service.tick()).resolves.toBeUndefined()
  expect(row.closePlan).toMatchObject({ id, state: 'waiting' })
  expect(deps.stop).not.toHaveBeenCalled()
  await service.tick()
  time += 5_000
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
})
it('rejects a disposed service and a target replaced while reading activity', async () => {
  service.dispose()
  expect(await service.request(request('inspect'))).toEqual({ error: 'AGENT_CHANGED' })
  service = new CloseAgentService(deps)
  vi.mocked(deps.activity).mockImplementation(async () => { row.processIdentity!.pid++; return seen('idle') })
  expect(await service.request(request('inspect'))).toEqual({ error: 'AGENT_CHANGED' })
  expect(deps.stop).not.toHaveBeenCalled()
})
it('never automatically closes a shell on an empty composer alone', async () => {
  row.engine = 'terminal'
  expect(await service.request(request('idle'))).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'unknown' })
  expect(deps.stop).not.toHaveBeenCalled()
})
it('retains the pane if cancellation arrives during the final activity check', async () => {
  vi.mocked(deps.activity).mockResolvedValueOnce(seen('idle')).mockImplementationOnce(async () => { await service.cancel(row.agentId); return seen('idle') })
  expect((await service.request(request())).error).toBe('CLOSE_FAILED')
  expect(registry.byAgent(row.agentId)).toBeTruthy()
})
it('returns a useful error when storage throws a non-Error value', async () => {
  vi.mocked(deps.checkpoint).mockRejectedValue('disk failure')
  expect(await service.request(request())).toMatchObject({ error: 'CLOSE_FAILED', detail: 'Could not close this session safely. Please try again.' })
})
it('does not stop a cancelled deferred plan after its activity read finishes', async () => {
  await service.request(request('after_task'))
  vi.mocked(deps.activity).mockImplementationOnce(async () => { await service.cancel(row.agentId); return seen('idle') })
  await service.tick()
  expect(deps.stop).not.toHaveBeenCalled()
})
it('a concurrent deferred tick never starts a second stop', async () => {
  await service.request(request('after_task'))
  let finish!: () => void
  vi.mocked(deps.checkpoint).mockImplementation(() => new Promise(resolve => { finish = resolve }))
  const closing = service.request(request())
  await vi.waitFor(() => expect(finish).toBeTypeOf('function'))
  await service.tick()
  expect(deps.stop).toHaveBeenCalledOnce()
  finish(); await closing
})

function inspectCloseActivity(session: Parameters<typeof inspectCloseReading>[0], capture: string | null, turnOpen: boolean | undefined, needsInput: boolean) {
  return inspectCloseReading(session, capture === null ? null : screenFor(session.engine).inspect(capture), turnOpen, needsInput)
}

// Codex 0.162.1 in a clean macOS VM (2026-10-12): `harness close --now` a second after its start was refused with
// "Conversation identity is held: the native control descriptor type is unavailable." and the harness kept working.
describe('a close of a harness still starting', () => {
  const held = () => new IdentityReadUnavailable('the native control descriptor type is unavailable')
  let slept: number[]
  beforeEach(() => {
    Object.assign(row, { sessionId: '', transcriptPath: null, boundAt: null })
    time = row.registeredAt + 1_000
    slept = []
    deps.sleep = vi.fn(async ms => { slept.push(ms); time += ms })
    service = new CloseAgentService(deps)
  })
  const stops = () => vi.mocked(deps.stop).mock.calls.map(([, options]) => options)
  /** As a hook binds it (registry.register): its first conversation, and no `launch` any more. */
  const bind = (extra: Partial<RegisteredSession> = {}) => { Object.assign(row, { sessionId: 'first', boundAt: time, ...extra }); delete row.launch }

  it('waits for its first conversation to bind, then closes it with that conversation', async () => {
    const asked = request('now')
    vi.mocked(deps.stop).mockRejectedValueOnce(held())
    vi.mocked(deps.sleep!).mockImplementationOnce(async ms => {
      time += ms
      bind({ transcriptPath: '/fixture/first.jsonl' })
    })
    expect(await service.request(asked)).toEqual({ closed: true })
    expect(stops()).toHaveLength(2)
    expect(stops()[1].withoutConversation).toBeUndefined()
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })
  it('never bound within the wait: stopped without a conversation, and says so', async () => {
    let unbound = 0
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (!options.withoutConversation) throw held()
      options.withoutConversation()
      unbound++
      ;(await removeRegistryAgent(registry, id))
    })
    expect(await service.request(request('now'))).toEqual({ closed: true, withoutConversation: true })
    expect(unbound).toBe(1)
    expect(slept.reduce((a, b) => a + b, 0)).toBe(8_000)
    expect(stops().at(-1)?.withoutConversation).toBeTypeOf('function')
    expect(stops().slice(0, -1).every(options => !options.withoutConversation)).toBe(true)
  })
  it('past its start, at a question its engine asks before any conversation, is closed now without one', async () => {
    // A Claude Code harness 18 minutes at "New MCP server found in this project" (2026-10-26): every close was refused.
    // Its engine was launched; nothing ever bound.
    time = row.registeredAt + 18 * 60_000
    Object.assign(row, { launch: { state: 'ready' } })
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (!options.withoutConversation) throw held()
      options.withoutConversation()
      ;(await removeRegistryAgent(registry, id))
    })
    expect(await service.request(request('now'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    deps.atStartupQuestion = vi.fn(async () => false)
    service = new CloseAgentService(deps)
    expect(await service.request(request('now'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    vi.mocked(deps.atStartupQuestion).mockResolvedValue(true)
    // Not on a close once idle: one at a question waits for the person.
    vi.mocked(deps.activity).mockResolvedValue(seen('needs_input'))
    expect(await service.request(request('idle'))).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'needs_input' })
    expect(await service.request(request('now'))).toEqual({ closed: true, withoutConversation: true })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })
  // Claude Code 2.1.351's screens drawn before any conversation, one of each kind, read from its pane as the core reads
  // it (#5640): a chat held at its bypass warning, say, was refused every close as the folder's trust alone was read.
  const startScreen = (file: string) => readFileSync(new URL(`../engines/claude/__fixtures__/${file}`, import.meta.url), 'utf8')
  const pastItsStart = (fixture: string) => {
    time = row.registeredAt + 18 * 60_000
    Object.assign(row, { engine: 'claude', launch: { state: 'ready' } })
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (!options.withoutConversation) throw held()
      options.withoutConversation()
      ;(await removeRegistryAgent(registry, id))
    })
    deps.atStartupQuestion = s => showsBeforeConversation(readInlineScreen, async () => fixture, s)
    service = new CloseAgentService(deps)
  }
  it.each([
    'trust-2.1.351-100x30.txt', 'bypass-warning-2.1.351-100x30.txt', 'apikey-approve-2.1.351-100x30.txt',
    'org-settings-2.1.351-from-source.txt', 'fullscreen-offer-2.1.351-100x30.txt',
  ])('past its start, held at %s, is closed now without one (#5640)', async file => {
    pastItsStart(startScreen(file))
    expect(await service.request(request('now'))).toEqual({ closed: true, withoutConversation: true })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })
  it('past its start, held at a message another session sent, is not closed that way (#5640)', async () => {
    pastItsStart(startScreen('cross-session-held-2.1.351-100x30.txt'))
    expect(await service.request(request('now'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    expect(registry.byAgent(row.agentId)).toBeDefined()
  })
  it('never lets a conversation go that way, whatever its screen shows', async () => {
    time = row.registeredAt + 18 * 60_000
    Object.assign(row, { sessionId: 'first', boundAt: time - 1 })
    delete row.launch
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (!options.withoutConversation) throw held()
      ;(await removeRegistryAgent(registry, id))
    })
    deps.atStartupQuestion = vi.fn(async () => true)
    service = new CloseAgentService(deps)
    expect(await service.request({ ...request('now'), sessionId: 'first' })).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    expect(deps.atStartupQuestion).not.toHaveBeenCalled()
  })
  it('a close that finds it idle stops it the same way; one that finds it working leaves it', async () => {
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (!options.withoutConversation) throw held()
      ;(await removeRegistryAgent(registry, id))
    })
    vi.mocked(deps.activity).mockResolvedValue(seen('working'))
    expect(await service.request(request('idle'))).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'working' })
    vi.mocked(deps.activity).mockResolvedValue(seen('idle'))
    // A stop that saved no record and never says it went without a conversation is answered as before.
    expect(await service.request(request('idle'))).toEqual({ closed: true })
  })
  it('a conversation bound while a try ran is closed with it at once, which that try read as a change', async () => {
    vi.mocked(deps.stop).mockImplementationOnce(async (_id, options) => {
      // That try saved its record before the hook bound it, with no conversation: what it saw says nothing of the next
      // try, which saves the bound one (docs/plans/2026-11-16-codex-help-race-design.md, "Failure cases").
      await options.checkpoint!({ ...row }, 'before')
      bind()
      throw Object.assign(new Error('Harness changed while saving its conversation. Try stopping again.'), { code: 'STOP_UNCONFIRMED' })
    })
    expect(await service.request(request('now'))).toEqual({ closed: true })
    expect(deps.sleep).not.toHaveBeenCalled()
    expect(stops()).toHaveLength(2)
  })
  it('bound by the last try of the wait: tried once more with its conversation, not let go', async () => {
    let calls = 0
    vi.mocked(deps.stop).mockImplementation(async (id, options) => {
      if (++calls === 9) bind()
      if (calls < 10) throw held()
      expect(options.withoutConversation).toBeUndefined()
      ;(await removeRegistryAgent(registry, id))
    })
    expect(await service.request(request('now'))).toEqual({ closed: true })
    expect(calls).toBe(10)
  })
  it('a refusal of its own is answered at once', async () => {
    vi.mocked(deps.stop).mockRejectedValue(Object.assign(new Error('Disk full'), { code: 'HISTORY_NOT_SAVED' }))
    expect(await service.request(request('now'))).toMatchObject({ error: 'HISTORY_NOT_SAVED', detail: 'Disk full' })
    expect(deps.sleep).not.toHaveBeenCalled()
  })
  it('a conversation that binds and still cannot be read is never stopped without it', async () => {
    vi.mocked(deps.stop).mockRejectedValue(held())
    vi.mocked(deps.sleep!).mockImplementationOnce(async ms => { time += ms; bind() })
    expect(await service.request(request('now'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE', detail: expect.stringContaining('descriptor') })
    expect(stops().every(options => !options.withoutConversation)).toBe(true)
    expect(registry.byAgent(row.agentId)).toBe(row)
  })
  it.each([
    ['launched over a minute ago', () => { time = row.registeredAt + 60_000 }],
    ['an engine typed into a terminal', () => { row.terminalHost = true }],
    ['a resume', () => { row.resumeOnly = true }],
    ['one discovery found', () => { delete row.launch }],
    ['a fork, which starts on a copy of another conversation', () => { row.forkedFrom = { agentId: 'parent', name: 'parent', sessionId: 'theirs' } }],
    ['whose engine started over a minute ago', () => { row.processIdentity!.startMarker = new Date(row.registeredAt - 1_000).toString(); time = row.registeredAt + 60_000 }],
    ['seen through a clock that went back', () => { time = row.registeredAt - 1 }],
  ] as const)('a harness %s is refused at once, as before', async (_, arrange) => {
    arrange()
    service = new CloseAgentService(deps)
    vi.mocked(deps.stop).mockRejectedValue(held())
    expect(await service.request(request('now'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    expect(deps.sleep).not.toHaveBeenCalled()
    expect(registry.byAgent(row.agentId)).toBe(row)
  })
  it('an inspect answers at once', async () => {
    vi.mocked(deps.activity).mockRejectedValue(held())
    expect(await service.request(request('inspect'))).toMatchObject({ error: 'IDENTITY_UNAVAILABLE' })
    expect(deps.sleep).not.toHaveBeenCalled()
  })
  it.each(['reopened', 'replaced', 'disposed', 'removed'] as const)('the wait ends when the harness is %s', async change => {
    vi.mocked(deps.stop).mockRejectedValue(held())
    vi.mocked(deps.sleep!).mockImplementationOnce(async ms => {
      time += ms
      if (change === 'reopened') await service.cancel(row.agentId)
      else if (change === 'replaced') row.processIdentity = { pid: 778, startMarker: 'reborn', executable: 'codex' }
      else if (change === 'disposed') service.dispose()
      else (await removeRegistryAgent(registry, row.agentId))
    })
    expect(await service.request(request('now'))).toEqual({ error: 'AGENT_CHANGED' })
    expect(stops()).toHaveLength(1)
  })
  it('the harness replaced as the wait ends is not stopped without a conversation', async () => {
    vi.mocked(deps.stop).mockRejectedValue(held())
    vi.mocked(deps.sleep!).mockImplementation(async ms => {
      time += ms
      if (slept.push(ms) === 8) row.processIdentity = { pid: 778, startMarker: 'reborn', executable: 'codex' }
    })
    expect(await service.request(request('now'))).toEqual({ error: 'AGENT_CHANGED' })
    expect(stops().every(options => !options.withoutConversation)).toBe(true)
  })
  it('a harness whose engine installed first is starting from its engine\'s own start', async () => {
    time = row.registeredAt + 5 * 60_000
    row.processIdentity!.startMarker = new Date(time - 2_000).toString()
    vi.mocked(deps.stop).mockImplementationOnce(async () => { throw held() })
    vi.mocked(deps.sleep!).mockImplementationOnce(async ms => { time += ms; bind() })
    expect(await service.request(request('now'))).toEqual({ closed: true })
    expect(deps.sleep).toHaveBeenCalledOnce()
  })
  it('a harness whose engine started after its row, by a Windows start marker, is young by that start', async () => {
    time = row.registeredAt + 5 * 60_000
    // A FILETIME: 100 ns intervals since 1601, two seconds before now.
    row.processIdentity!.startMarker = `w:${(BigInt(time - 2_000) + 11_644_473_600_000n) * 10_000n}`
    vi.mocked(deps.stop).mockImplementationOnce(async () => { throw held() })
    vi.mocked(deps.sleep!).mockImplementationOnce(async ms => { time += ms; bind() })
    expect(await service.request(request('now'))).toEqual({ closed: true })
    expect(deps.sleep).toHaveBeenCalledOnce()
  })
  it('a close asked of it before its first conversation bound still names it', async () => {
    const asked = request('now')
    bind()
    expect(await service.request(asked)).toEqual({ closed: true })
    // Not once it is past starting, nor for a conversation it moved on from.
    const later = (await registry.openPendingAgent({ engine: 'codex', runtimes: [{ backend: 'tmux', paneId: '%89' }], cwd: '/tmp' }))!
    Object.assign(registry.byAgent(later.agentId)!, { sessionId: 'second' })
    time = later.registeredAt + 60_000
    expect(await service.request({ agentId: later.agentId, sessionId: '', createdAt: new Date(later.registeredAt).toISOString(), mode: 'now' }))
      .toEqual({ error: 'AGENT_CHANGED' })
    time = later.registeredAt + 1_000
    expect(await service.request({ agentId: later.agentId, sessionId: 'first', createdAt: new Date(later.registeredAt).toISOString(), mode: 'now' }))
      .toEqual({ error: 'AGENT_CHANGED' })
  })
})
it('waits on a real timer when no sleep is given', async () => {
  vi.useFakeTimers()
  Object.assign(row, { sessionId: '', transcriptPath: null, boundAt: null })
  const start = Date.now()
  deps.now = () => Date.now()
  service = new CloseAgentService(deps)
  vi.mocked(deps.stop).mockRejectedValueOnce(new IdentityReadUnavailable('the native control descriptor type is unavailable'))
  const closing = service.request(request('now'))
  await vi.advanceTimersByTimeAsync(1_000)
  expect(await closing).toEqual({ closed: true, withoutConversation: true })
  expect(Date.now() - start).toBe(1_000)
})

// A close said "Its conversation is kept" of a Codex that never bound one: the process discovery had recorded for it had
// gone (the launch script's help probe; a first run the script ran again), so the stop saved a record with no
// conversation and went ahead (CLI end to end run 43746252131; docs/plans/2026-11-16-codex-help-race-design.md).
describe('what a close says of the conversation it kept', () => {
  /** A stop that saves [saved] over the row, as stopAgentService.ts saves its record before it signals anything. */
  const stopSaving = (saved: Partial<RegisteredSession> = {}) => vi.mocked(deps.stop).mockImplementation(async (id, options) => {
    await options.checkpoint!({ ...row, ...saved }, 'before')
    await removeRegistryAgent(registry, id)
  })
  beforeEach(() => { Object.assign(row, { sessionId: '', transcriptPath: null }) })

  it.each(['codex', 'claude', 'devin'] as const)('a %s whose saved record holds no conversation: none was kept', async engine => {
    row.engine = engine
    stopSaving()
    expect(await service.request(request('now'))).toEqual({ closed: true, withoutConversation: true })
    expect(registry.byAgent(row.agentId)).toBeUndefined()
  })
  it('the record the stop saved decides, not the row: a conversation read while saving is kept', async () => {
    stopSaving({ sessionId: 'read-while-saving' })
    expect(await service.request(request('now'))).toEqual({ closed: true })
  })
  it.each(['terminal', 'omp'] as const)('a %s has no conversation id to lose: answered as before', async engine => {
    row.engine = engine
    stopSaving()
    expect(await service.request(request('now'))).toEqual({ closed: true })
  })
  it('a stop that saved no record says nothing of one: an adoption cancelled, a row already gone, a stop already running', async () => {
    vi.mocked(deps.stop).mockImplementation(async id => { await removeRegistryAgent(registry, id) })
    expect(await service.request(request('now'))).toEqual({ closed: true })
  })
  it('a close once idle, past the ceiling, says it beside its count', async () => {
    stopSaving()
    const counted = new CloseAgentService({ ...deps, backgroundCommands: async () => 2 })
    expect(await counted.request({ ...request('idle'), background: 'count' })).toEqual({ closed: true, withoutConversation: true, backgroundCommands: 2 })
    counted.dispose()
  })
  it('a stop that failed after it saved answers its error, and nothing of the conversation', async () => {
    vi.mocked(deps.stop).mockImplementation(async (_id, options) => {
      await options.checkpoint!({ ...row }, 'before')
      throw Object.assign(new Error('Could not confirm that the harness stopped.'), { code: 'STOP_UNCONFIRMED' })
    })
    expect(await service.request(request('now'))).toEqual({ error: 'STOP_UNCONFIRMED', detail: 'Could not confirm that the harness stopped.' })
    expect(registry.byAgent(row.agentId)).toBe(row)
  })
  // Asked again once it is closed (a window's close behind the cleanup's, `harness close` beside a window's): the record
  // it was kept as says, as it does for the close that stopped it.
  it.each([
    ['no conversation', '', { closed: true, withoutConversation: true }],
    ['its conversation', 'kept', { closed: true }],
  ] as const)('a close of one already closed, kept with %s, says so', async (_, sessionId, said) => {
    const kept = { ...row, sessionId }
    service.dispose()
    service = new CloseAgentService({ ...deps, closedAlready: () => registry.byAgent(row.agentId) ? null : kept })
    await removeRegistryAgent(registry, row.agentId)
    for (const mode of ['now', 'idle', 'inspect'] as const) expect(await service.request(request(mode))).toEqual(said)
    expect(deps.stop).not.toHaveBeenCalled()
  })
  // An OpenClaw binds its key at launch, before it takes any task: its store, not the key, says whether a resume would
  // bring a conversation back (a launch given no task, one whose first task was never taken).
  describe('an OpenClaw bound to a key its store holds nothing for', () => {
    const reading = (answer: () => Promise<boolean>) => {
      const conversationEmpty = vi.fn(answer)
      service.dispose()
      service = new CloseAgentService({ ...deps, conversationEmpty })
      return conversationEmpty
    }
    const stores = [
      ['holds nothing', async (): Promise<boolean> => true, { closed: true, withoutConversation: true }],
      ['holds a conversation', async (): Promise<boolean> => false, { closed: true }],
      ['cannot be read', async (): Promise<boolean> => { throw new Error('store unreadable') }, { closed: true }],
    ] as const
    beforeEach(() => { Object.assign(row, { engine: 'openclaw', sessionId: 'agent:main:plain' }) })

    it.each(stores)('closed while its store %s, says so', async (_, answer, said) => {
      const conversationEmpty = reading(answer)
      stopSaving()
      expect(await service.request(request('now'))).toEqual(said)
      expect(conversationEmpty).toHaveBeenCalledWith(expect.objectContaining({ agentId: row.agentId, sessionId: 'agent:main:plain' }))
    })
    it.each(stores)('asked again once closed, while its store %s, says so', async (_, answer, said) => {
      const conversationEmpty = vi.fn(answer)
      const kept = { ...row }
      service.dispose()
      service = new CloseAgentService({ ...deps, conversationEmpty, closedAlready: () => registry.byAgent(row.agentId) ? null : kept })
      await removeRegistryAgent(registry, row.agentId)
      for (const mode of ['now', 'idle', 'inspect'] as const) expect(await service.request(request(mode))).toEqual(said)
      expect(conversationEmpty).toHaveBeenCalledWith(kept)
      expect(deps.stop).not.toHaveBeenCalled()
    })
  })
})

describe('background commands', () => {
  const withCount = (count: () => Promise<number | null>) => {
    const backgroundCommands = vi.fn(count)
    return { backgroundCommands, svc: new CloseAgentService({ ...deps, backgroundCommands }) }
  }

  it('an inspect of an idle harness says how many it runs, and of any other says nothing', async () => {
    const { svc, backgroundCommands } = withCount(async () => 2)
    expect(await svc.request(request('inspect'))).toEqual({ activity: 'idle', backgroundCommands: 2 })
    vi.mocked(deps.activity).mockResolvedValue(seen('working'))
    expect(await svc.request(request('inspect'))).toEqual({ activity: 'working' })
    expect(backgroundCommands).toHaveBeenCalledTimes(1)
    // No reader (a build without one), no field; a reader that fails is unknown.
    expect(await service.request(request('inspect'))).toEqual({ activity: 'working' })
    vi.mocked(deps.activity).mockResolvedValue(seen('idle'))
    expect(await service.request(request('inspect'))).toEqual({ activity: 'idle' })
    expect(await withCount(async () => { throw new Error('ps') }).svc.request(request('inspect'))).toEqual({ activity: 'idle', backgroundCommands: null })
  })

  it('the cleanup\'s idle close is refused while any runs, with the count, and nothing is stopped', async () => {
    const { svc } = withCount(async () => 2)
    expect(await svc.request({ ...request('idle'), background: 'refuse' })).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'idle', backgroundCommands: 2 })
    expect(deps.stop).not.toHaveBeenCalled()
    expect(registry.byAgent(row.agentId)).toBe(row)
  })

  it.each([0, null, 'throws'] as const)('none running, or not known (%s), never blocks it', async (count) => {
    const { svc } = withCount(async () => { if (count === 'throws') throw new Error('ps'); return count })
    expect(await svc.request({ ...request('idle'), background: 'refuse' })).toEqual({ closed: true })
  })

  it('past the ceiling it closes whatever runs, and says how many', async () => {
    expect(await withCount(async () => 2).svc.request({ ...request('idle'), background: 'count' })).toEqual({ closed: true, backgroundCommands: 2 })
  })

  it('every other close never reads the count: a window\'s idle, a close now, a close after the task', async () => {
    const { svc, backgroundCommands } = withCount(async () => 5)
    // Kept registered, so each close below finds the same harness.
    vi.mocked(deps.stop).mockImplementation(async () => {})
    expect(await svc.request(request('idle'))).toEqual({ closed: true })
    expect(await svc.request(request('now'))).toEqual({ closed: true })
    expect(await svc.request({ ...request('now'), background: 'refuse' })).toEqual({ closed: true })
    // The deferred close a tick carries out, after two observations of sustained idle.
    expect(await svc.request(request('after_task'))).toEqual({ deferred: true })
    await svc.tick()
    time += 5_000
    await svc.tick()
    expect(deps.stop).toHaveBeenCalledTimes(4)
    expect(backgroundCommands).not.toHaveBeenCalled()
    svc.dispose()
  })

  it('a window\'s idle close asked while the cleanup\'s reads the count is answered for itself', async () => {
    let release!: (n: number) => void
    const { svc } = withCount(() => new Promise<number>((done) => { release = done }))
    const cleanup = svc.request({ ...request('idle'), background: 'refuse' })
    const window = svc.request(request('idle'))
    await vi.waitFor(() => expect(release).toBeDefined())
    release(2)
    expect(await cleanup).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'idle', backgroundCommands: 2 })
    expect(await window).toEqual({ closed: true })
  })

  it('a harness replaced while the count was read is not closed', async () => {
    const { svc } = withCount(async () => { row.sessionId = 'another'; return 0 })
    expect(await svc.request({ ...request('idle'), background: 'refuse' })).toEqual({ error: 'AGENT_CHANGED' })
    expect(deps.stop).not.toHaveBeenCalled()
  })

  it('only an inspect asks what runs once the turn is over, and no close answers it', async () => {
    const { svc } = withCount(async () => 1)
    vi.mocked(deps.activity).mockResolvedValue({ ...seen('idle'), over: { screen: { busy: false, background: 1 } } })
    vi.mocked(deps.stop).mockImplementation(async (_id, options) => { await options.beforeStop?.(row) })
    expect(await svc.request({ ...request('idle'), background: 'refuse' })).toEqual({ error: 'SESSION_NOT_IDLE', activity: 'idle', backgroundCommands: 1 })
    expect(await svc.request(request('idle'))).toEqual({ closed: true })
    expect(await svc.request(request('now'))).toEqual({ closed: true })
    expect(await svc.request(request('after_task'))).toEqual({ deferred: true })
    await svc.tick()
    for (const asked of vi.mocked(deps.activity).mock.calls) expect(asked).toEqual([row])
    expect(await svc.request(request('inspect'))).toEqual({ activity: 'idle', backgroundCommands: 1, background: { count: 1 } })
    expect(deps.activity).toHaveBeenLastCalledWith(row, true)
    svc.dispose()
  })

  // The cleanup preview leaves a changing harness out of the batch it reviews by this answer (core/agents/close.ts).
  it('an inspect of a harness replaced while the count was read says it changed', async () => {
    const { svc } = withCount(async () => { row.sessionId = 'another'; return 2 })
    expect(await svc.request(request('inspect'))).toEqual({ error: 'AGENT_CHANGED' })
  })
})


it.each(['result-error', 'activity-error'] as const)('does not resurrect a cancelled close from a queued %s reason', async path => {
  await service.request(request('after_task'))
  await service.tick(); time += 5_000
  let release!: () => void, queued!: () => void
  const held = new Promise<void>(resolve => { release = resolve })
  const entered = new Promise<void>(resolve => { queued = resolve })
  const save = registry.setClosePlan.bind(registry)
  vi.spyOn(registry, 'setClosePlan').mockImplementation(async (id, plan, authority) => {
    if (plan) queued()
    await held
    return save(id, plan, authority)
  })
  let cancelled: Promise<void> | undefined
  if (path === 'result-error') vi.spyOn(service, 'request').mockImplementation(async () => {
    cancelled = service.cancel(row.agentId)
    return { error: 'CLOSE_FAILED', detail: 'fixture result failure' }
  })
  else vi.mocked(deps.activity).mockImplementation(async () => {
    cancelled = service.cancel(row.agentId)
    throw new Error('fixture activity failure')
  })
  const tick = service.tick()
  await Promise.race([entered, tick])
  release()
  await tick; await cancelled
  expect(registry.byAgent(row.agentId)?.closePlan).toBeUndefined()
})

it.each(['result-error', 'activity-error'] as const)('does not update a disposed close from a queued %s reason', async path => {
  await service.request(request('after_task'))
  await service.tick(); time += 5_000
  const before = structuredClone(row.closePlan)
  vi.mocked(deps.changed).mockClear()
  if (path === 'result-error') vi.spyOn(service, 'request').mockImplementation(async () => {
    service.dispose()
    return { error: 'CLOSE_FAILED', detail: 'fixture result failure' }
  })
  else vi.mocked(deps.activity).mockImplementation(async () => {
    service.dispose()
    throw new Error('fixture activity failure')
  })
  await service.tick()
  expect(registry.byAgent(row.agentId)?.closePlan).toEqual(before)
  expect(deps.changed).not.toHaveBeenCalled()
})
