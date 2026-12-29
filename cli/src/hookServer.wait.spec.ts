/**
 * A session's follow-up hooks that arrive while its admission is unsettled wait behind it, then run as they arrived
 * (docs/plans/2026-11-25-win-hook-admission-design.md, C): Claude Code on Windows sends SessionStart 2-3 s before its
 * transcript exists, and every Stop, tool and wait hook of those seconds was refused `UNBOUND_HOOK`, never sent again.
 * On the real registry and a real hook server: an agent bound to an old conversation, whose SessionStart for a new one
 * names a transcript not written yet, so it is held `DURABLE_ADMISSION_WAIT` until the test writes it and runs the 1 s
 * retry.
 */
import { request as httpRequest, type Server } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi, type Mock } from 'vitest'
import type { HookServerHandlers, TableRefusal } from './hookServer.js'
import type { SessionHookWaitBounds } from './core/engines/sessionHookWait.js'

// An evidence read's work budget is the host's clock: a loaded machine must not turn a read into a hold.
vi.mock('node:perf_hooks', async original => ({ ...await original<object>(), performance: { now: () => 0 } }))
vi.mock('./lib/bootId.js', async original => ({ ...await original<object>(), currentBootId: () => 'fixture-boot', bootChanged: () => false }))
// Loads the module graph once, warm for each test's fresh import (vi.resetModules).
await import('./lib/registry.js'); await import('./hookServer.js')

const OLD = 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb'
const NEW = 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', N = 'aaaaaaaa'
const CURSOR = 'cccccccc-3333-4333-8333-cccccccccccc'

let root: string, server: Server | undefined, agentId: string
let registry: typeof import('./lib/registry.js')['registry']
let lines: string[]
let wakers: Array<() => void> = []
/** Something was logged or a handler was called: whoever waits looks again. */
const wake = () => { for (const waker of wakers.splice(0)) waker() }
/** Until [done], looked at each time something was logged or a handler was called. */
async function until(done: () => boolean): Promise<void> {
  while (!done()) await new Promise<void>(resolve => wakers.push(resolve))
}
/** One turn of the loop: a drain starts by `setImmediate` after the call that settled its admission. */
const turn = () => new Promise<void>(resolve => setImmediate(resolve))
/** A step the test lets go on by hand. */
function gate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => { open = resolve })
  return { promise, open }
}
const firedAt = (at: number) => ({ 'x-harness-hook-fired-at': String(at) })
const transcript = (sessionId: string) => join(root, `${sessionId}.jsonl`)
const session = (sessionId: string, hookEvent = 'SessionStart', pane = '%1') => ({ engine: 'claude', sessionId,
  transcriptPath: transcript(sessionId), tmuxPane: pane, cwd: root, hookEvent })
const followUp = (extra: Record<string, unknown> = {}) => ({ engine: 'claude', sessionId: NEW, tmuxPane: '%1', cwd: root, ...extra })
const held = { status: 200, body: { pending: true } }
const unboundLine = (route: string) => `[hooks] ${N} ${route} refused · unbound`

beforeEach(async () => {
  // setImmediate stays real: replies flow, and a drain starts on it.
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  lines = []; wakers = []
  const say = (...parts: unknown[]) => { lines.push(parts.map(String).join(' ')); wake() }
  vi.spyOn(console, 'log').mockImplementation(say)
  vi.spyOn(console, 'warn').mockImplementation(say)
  vi.resetModules()
  root = mkdtempSync(join(tmpdir(), 'hook-wait-'))
  vi.stubEnv('ADAPTER_DATA_DIR', root)
  vi.stubEnv('CLAUDE_PROJECTS_DIR', root)
  ;({ registry } = await import('./lib/registry.js'))
  agentId = (await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%1', cwd: root,
    processIdentity: { pid: 5101, startMarker: 'fixture-start', executable: '<claude>' } }))!.entry.agentId
  writeFileSync(transcript(OLD), '{}\n')
  await registry.flush()
})
afterEach(async () => {
  vi.useRealTimers()
  if (server) await new Promise<void>(done => server!.close(() => done()))
  server = undefined
  await registry.flush().catch(() => {})
  vi.restoreAllMocks(); vi.unstubAllEnvs()
  rmSync(root, { recursive: true, force: true })
})

type Handlers = HookServerHandlers & Record<'onRegistered' | 'onSessionEnd' | 'onTurnStop' | 'onPersonWait' | 'onSubagent'
  | 'onToolStart' | 'onTurnStart' | 'onPromptHook', Mock>

/** A hook server whose agent is bound to OLD, as its engine's first SessionStart binds it. */
async function start(overrides: Partial<HookServerHandlers> = {}, hookWait?: Partial<SessionHookWaitBounds>) {
  const handlers = {
    onRegistered: vi.fn(wake), onSessionEnd: vi.fn(wake), onTurnStop: vi.fn(wake), onPersonWait: vi.fn(wake),
    onSubagent: vi.fn(wake), onToolStart: vi.fn(wake), onTurnStart: vi.fn(wake), onPromptHook: vi.fn(wake), ...overrides,
  } as Handlers
  const { startHookServer } = await import('./hookServer.js')
  const { readHookCredential } = await import('./lib/hookAuth.js')
  const started = await startHookServer(0, handlers, { peerAccount: async () => true, hookWait })
  server = started.server
  const token = readHookCredential(root)!
  // Posts through node:http, the hook client's own transport (hook/notify.mjs), not fetch: undici 8 (Node 26) waits on
  // setTimeout(0) before it reuses a keep-alive socket, and this spec fakes setTimeout, so each reuse stalled.
  const post = (route: string, body: Record<string, unknown>, headers: Record<string, string> = {}) =>
    new Promise<{ status: number; body: unknown }>((resolve, reject) => {
      const request = httpRequest({ host: '127.0.0.1', port: started.port, path: `/api/hook/${route}`, method: 'POST',
        headers: { 'content-type': 'application/json', 'x-harness-hook-token': token, ...headers } }, response => {
        let data = ''
        response.setEncoding('utf8')
        response.on('data', chunk => { data += chunk })
        // A reply that is not JSON fails this post, as fetch's json() did, not the process.
        response.on('end', () => {
          try { resolve({ status: response.statusCode!, body: JSON.parse(data) as unknown }) } catch (error) { reject(error) }
        })
        response.on('error', reject)
      })
      request.on('error', reject)
      request.end(JSON.stringify(body))
    })
  expect(await post('session-start', session(OLD), firedAt(100))).toEqual({ status: 200, body: { ok: true } })
  handlers.onRegistered.mockClear()
  return { handlers, post }
}

type Post = Awaited<ReturnType<typeof start>>['post']

/** The new conversation's SessionStart, held until its transcript is written. */
async function holdStart(post: Post, headers: Record<string, string> = {}) {
  expect(await post('session-start', session(NEW), { ...firedAt(500), ...headers })).toEqual(held)
  expect(lines).toContain(`[hooks] ${N} SessionStart held · DURABLE_ADMISSION_WAIT · IdentityReadUnavailable IDENTITY_UNAVAILABLE`)
}

/** Drops the agent's admission receipts, as they are when its process changes, here changed and changed back: a delivery
 *  sent again then reaches the queue instead of its pending receipt. */
async function dropReceipts(post: Post) {
  await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', cwd: root,
    processIdentity: { pid: 5102, startMarker: 'fixture-start', executable: '<claude>' } })
  const other = 'dddddddd-4444-4444-8444-dddddddddddd'
  writeFileSync(transcript(other), '{}\n')
  const real = registry.byAgent.bind(registry)
  const changed = vi.spyOn(registry, 'byAgent').mockImplementation(id => {
    const row = real(id)
    return id === agentId && row ? { ...row, processIdentity: { ...row.processIdentity!, pid: 9_999 } } : row
  })
  // Another agent's hook while this one's process reads as another: this one's receipts go.
  expect(await post('session-start', session(other, 'SessionStart', '%2'), firedAt(600))).toEqual({ status: 200, body: { ok: true } })
  changed.mockRestore()
}

/** The transcript is written and the held SessionStart's retry runs: the agent binds NEW. */
async function bind(handlers: Handlers) {
  writeFileSync(transcript(NEW), '{}\n')
  await vi.advanceTimersByTimeAsync(1_000)
  await until(() => handlers.onRegistered.mock.calls.some(([entry]) => entry.sessionId === NEW))
  expect(handlers.onRegistered).toHaveBeenCalledWith(expect.objectContaining({ sessionId: NEW }), expect.objectContaining({ rebound: OLD }))
}

const ROUTES = [
  ['turn-stop', { status: 'completed' }, 'onTurnStop',
    (at: number) => [{ sessionId: NEW, status: 'completed', transcriptPath: undefined, firedAt: at, arrivedAt: expect.any(Number) }]],
  ['wait', { hookEvent: 'PermissionRequest' }, 'onPersonWait', (at: number) => [{ sessionId: NEW, firedAt: at }]],
  ['subagent', { hookEvent: 'SubagentStart' }, 'onSubagent', (at: number) => [{ sessionId: NEW, started: true, firedAt: at }]],
  ['tool-start', { toolUseId: 'tool-1', toolName: 'Read', input: { file: '<file>' } }, 'onToolStart',
    () => [{ sessionId: NEW, toolUseId: 'tool-1', toolName: 'Read', input: { file: '<file>' } }]],
  ['turn-start', {}, 'onTurnStart', () => [{ sessionId: NEW }]],
  ['session-end', { reason: 'clear' }, 'onSessionEnd', () => [NEW, 'clear']],
] as const

describe('a follow-up hook of a session being admitted', () => {
  it.each(ROUTES)('a %s hook of a session whose SessionStart is held waits, then runs after the session is bound', async (route, extra, name, expected) => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post(route, followUp(extra), firedAt(1_000))).toEqual(held)
    await turn()
    expect(handlers[name]).not.toHaveBeenCalled()
    expect(lines).toContain(`[hooks] ${N} ${route} waits for its session's admission`)
    await bind(handlers)
    await until(() => handlers[name].mock.calls.length > 0)
    expect(handlers[name].mock.calls).toEqual([expected(1_000)])
    // After the bind's announcement: a Stop replayed while the old conversation is still being forgotten ends the new one.
    expect(handlers[name].mock.invocationCallOrder[0]).toBeGreaterThan(handlers.onRegistered.mock.invocationCallOrder[0]!)
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 1`))
  })

  it('waits during the process-record wait', async () => {
    let record: Promise<void> | undefined, recorded!: () => void
    const resolveHookAgent = vi.fn(async ({ onWait }: { onWait?: () => void }) => {
      if (onWait && record) { onWait(); await record }
      return registry.byPaneEngine('%1', 'claude') ?? null
    })
    const { handlers, post } = await start({ resolveHookAgent })
    writeFileSync(transcript(NEW), '{}\n')
    record = new Promise<void>(resolve => { recorded = resolve })
    const started = await post('session-start', session(NEW), firedAt(500))
    expect(started).toMatchObject({ status: 202, body: { pending: false, retry: true } })
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await turn()
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
    recorded()
    await until(() => handlers.onTurnStop.mock.calls.length > 0)
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: NEW, status: undefined, transcriptPath: undefined, firedAt: 1_000, arrivedAt: expect.any(Number) })
    expect(handlers.onTurnStop.mock.invocationCallOrder[0]).toBeGreaterThan(handlers.onRegistered.mock.invocationCallOrder[0]!)
  })

  it('runs a session\'s waiting hooks in arrival order, each with its own fired-at', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post('wait', followUp({ hookEvent: 'PermissionRequest' }), firedAt(1_000))).toEqual(held)
    expect(await post('subagent', followUp({ hookEvent: 'SubagentStop' }), firedAt(1_001))).toEqual(held)
    expect(await post('turn-stop', followUp(), firedAt(1_002))).toEqual(held)
    // One line for the three: they wait behind the same admission.
    expect(lines.filter(line => line.includes('waits for its session\'s admission'))).toEqual([`[hooks] ${N} wait waits for its session's admission`])
    await bind(handlers)
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 3`))
    expect(handlers.onPersonWait).toHaveBeenCalledWith({ sessionId: NEW, firedAt: 1_000 })
    expect(handlers.onSubagent).toHaveBeenCalledWith({ sessionId: NEW, started: false, firedAt: 1_001 })
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: NEW, status: undefined, transcriptPath: undefined, firedAt: 1_002, arrivedAt: expect.any(Number) })
    const order = [handlers.onPersonWait, handlers.onSubagent, handlers.onTurnStop].map(handler => handler.mock.invocationCallOrder[0]!)
    expect(order).toEqual([...order].sort((a, b) => a - b))
  })

  it('runs a hook sent once its session is bound after the hooks that waited for the bind', async () => {
    let replay: Promise<void> | undefined
    const resolveHookAgent = vi.fn(async ({ onWait }: { onWait?: () => void }) => {
      // The first waiting hook's replay is slow: its process lookup waits for the test.
      if (!onWait && replay) { const slow = replay; replay = undefined; wake(); await slow }
      return registry.byPaneEngine('%1', 'claude') ?? null
    })
    const { handlers, post } = await start({ resolveHookAgent })
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    const slow = gate()
    replay = slow.promise
    await bind(handlers)
    await until(() => replay === undefined)
    expect(await post('tool-start', followUp({ toolUseId: 'tool-1', toolName: 'Read' }), firedAt(2_000))).toEqual(held)
    expect(handlers.onToolStart).not.toHaveBeenCalled()
    slow.open()
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 2`))
    expect(handlers.onTurnStop.mock.invocationCallOrder[0]).toBeLessThan(handlers.onToolStart.mock.invocationCallOrder[0]!)
    // Nothing of it waiting or running: the next runs at once.
    expect(await post('turn-start', followUp(), firedAt(3_000))).toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onTurnStart).toHaveBeenCalledOnce()
  })

  // The hook posts an AskUserQuestion's words once the daemon took its wait (hook/notify.mjs), which is "taken" when
  // held too. The wait drops the last call's words when it runs (#4874): words that ran first would go with them.
  it('runs an AskUserQuestion\'s words after its wait that waits behind its session\'s hooks', async () => {
    let replay: Promise<void> | undefined
    const resolveHookAgent = vi.fn(async ({ onWait }: { onWait?: () => void }) => {
      if (!onWait && replay) { const slow = replay; replay = undefined; wake(); await slow }
      return registry.byPaneEngine('%1', 'claude') ?? null
    })
    const onHookQuestion = vi.fn(wake)
    const { handlers, post } = await start({ resolveHookAgent, onHookQuestion })
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    const slow = gate()
    replay = slow.promise
    await bind(handlers)
    await until(() => replay === undefined)
    expect(await post('wait', followUp({ hookEvent: 'PreToolUse', toolName: 'AskUserQuestion' }), firedAt(2_000))).toEqual(held)
    const questions = [{ question: 'Which region?', options: ['us-east-1', 'eu-west-1'] }]
    expect(await post('question', { engine: 'claude', sessionId: NEW, tmuxPane: '%1', questions })).toEqual(held)
    expect(onHookQuestion).not.toHaveBeenCalled()
    slow.open()
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 3`))
    expect(onHookQuestion.mock.calls).toEqual([[{ sessionId: NEW, questions: [] }], [{ sessionId: NEW, questions }]])
  })

  it('admits a later prompt while an earlier Stop waits', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    // Its own delivery: queued behind the SessionStart of its conversation, never behind the Stop.
    expect(await post('session-start', { ...session(NEW, 'UserPromptSubmit'), prompt: 'go on' }, firedAt(1_001))).toEqual(held)
    await bind(handlers)
    await until(() => handlers.onPromptHook.mock.calls.length > 0 && handlers.onTurnStop.mock.calls.length > 0)
    expect(handlers.onPromptHook).toHaveBeenCalledWith(NEW, 1_001)
    // The turn layer orders the two by when their engine ran them (core/turns/turnHooks.ts).
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: NEW, status: undefined, transcriptPath: undefined, firedAt: 1_000, arrivedAt: expect.any(Number) })
  })

  it('refuses the waiting hooks of a rejected admission with the once-a-minute line', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    expect(await post('wait', followUp({ hookEvent: 'PermissionRequest' }), firedAt(1_001))).toEqual(held)
    // The agent left: the held SessionStart's retry rejects it `stale_hook`, as a Codex subagent's child is rejected.
    registry.setActive(agentId, false)
    await vi.advanceTimersByTimeAsync(1_000)
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 2`))
    expect(lines).toContain(`[hooks] ${N} SessionStart ignored · stale_hook`)
    expect(lines.filter(line => line.includes('refused · unbound'))).toEqual([unboundLine('turn-stop')])
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
    expect(handlers.onPersonWait).not.toHaveBeenCalled()
  })

  it('runs at once over the session\'s bound, and says so', async () => {
    const { handlers, post } = await start({}, { perSession: 1 })
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    expect(await post('wait', followUp({ hookEvent: 'PermissionRequest' }), firedAt(1_001))).toEqual({ status: 403, body: { error: 'UNBOUND_HOOK' } })
    expect(lines).toContain(`[hooks] ${N} wait runs unheld · session_full · 1`)
    expect(lines).toContain(unboundLine('wait'))
    expect(handlers.onPersonWait).not.toHaveBeenCalled()
  })

  it('runs a hook past its time at once', async () => {
    const { handlers, post } = await start({}, { maxWaitMs: 2_000 })
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await vi.advanceTimersByTimeAsync(2_000)
    await until(() => lines.includes(unboundLine('turn-stop')))
    expect(lines).toContain(`[hooks] ${N} turn-stop runs unheld · timed_out · 1`)
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  it('runs a bound session\'s hook at once while its prompt is re-admitted', async () => {
    let blocked = false
    const { handlers, post } = await start({ hookAdmissionBlocked: () => blocked })
    blocked = true
    expect(await post('session-start', { ...session(OLD, 'UserPromptSubmit'), prompt: 'go on' }, firedAt(900))).toEqual(held)
    expect(lines).toContain('[hooks] bbbbbbbb UserPromptSubmit held · STOP_SETTLING')
    expect(await post('turn-stop', { ...followUp(), sessionId: OLD }, firedAt(1_000))).toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: OLD, status: undefined, transcriptPath: undefined, firedAt: 1_000, arrivedAt: expect.any(Number) })
    expect(lines.filter(line => line.includes('waits for'))).toEqual([])
  })

  it('refuses at once a hook of an unbound session with nothing being admitted', async () => {
    const { handlers, post } = await start()
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual({ status: 403, body: { error: 'UNBOUND_HOOK' } })
    expect(lines).toContain(unboundLine('turn-stop'))
    expect(lines.filter(line => line.includes('waits for'))).toEqual([])
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  it('treats a SessionStart sent again with the same delivery id as the same admission', async () => {
    const { handlers, post } = await start()
    const delivery = { 'x-harness-hook-delivery-id': 'fixture-delivery-0001' }
    await holdStart(post, delivery)
    // Answered from its pending receipt.
    expect(await post('session-start', session(NEW), { ...firedAt(500), ...delivery })).toEqual(held)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await turn()
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
    await bind(handlers)
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 1`))
    expect(handlers.onTurnStop).toHaveBeenCalledOnce()
    expect(handlers.onTurnStop.mock.invocationCallOrder[0]).toBeGreaterThan(handlers.onRegistered.mock.invocationCallOrder[0]!)
  })

  // pendingAdmission keeps a delivery's older job while it is current and drops the newer request, whose callbacks then
  // never run: the kept job's end settles the delivery.
  it('settles a SessionStart sent again whose older job was kept by that job\'s end', async () => {
    const { handlers, post } = await start()
    // The process change drops the queue's watermark too, so the next look orders against the binding's own time.
    const delivery = { ...firedAt(Date.now() + 60_000), 'x-harness-hook-delivery-id': 'fixture-delivery-0002' }
    await holdStart(post, delivery)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await dropReceipts(post)
    expect(await post('session-start', session(NEW), delivery)).toEqual(held)
    // Kept, not replaced: a new job would have been inspected and held on its own.
    expect(lines.filter(line => line.includes(`${N} SessionStart held`))).toHaveLength(1)
    await bind(handlers)
    await until(() => handlers.onTurnStop.mock.calls.length > 0)
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: NEW, status: undefined, transcriptPath: undefined, firedAt: 1_000, arrivedAt: expect.any(Number) })
  })

  // Rejected `stale_hook`, as a replaced job ends, it still ends its delivery: unsettled, every later unbound hook of the
  // session would wait out its time limit and be refused then.
  it('settles a SessionStart sent again whose kept older job ends stale_hook', async () => {
    const { handlers, post } = await start({}, { maxWaitMs: 60_000 })
    const delivery = { ...firedAt(Date.now() + 60_000), 'x-harness-hook-delivery-id': 'fixture-delivery-0002' }
    await holdStart(post, delivery)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await dropReceipts(post)
    expect(await post('session-start', session(NEW), delivery)).toEqual(held)
    expect(lines.filter(line => line.includes(`${N} SessionStart held`))).toHaveLength(1)
    // The agent left: the kept job's retry rejects it `stale_hook`.
    registry.setActive(agentId, false)
    await vi.advanceTimersByTimeAsync(1_000)
    await until(() => lines.includes(`[hooks] ${N} SessionStart ignored · stale_hook`))
    await turn(); await turn()
    // Refused at its replay, long before its time limit, and the next hook at once.
    expect(lines).toContain(unboundLine('turn-stop'))
    expect(lines.filter(line => line.includes('runs unheld'))).toEqual([])
    expect(await post('turn-stop', followUp(), firedAt(2_000))).toEqual({ status: 403, body: { error: 'UNBOUND_HOOK' } })
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  // Sent again with a later time while its job is in its registry write, the delivery's newer job replaces it: the
  // replaced job ends `stale_hook`, which is not the delivery's end.
  it('keeps the waiting hooks of a SessionStart sent again behind the job that replaced its running one', async () => {
    const { handlers, post } = await start()
    const writes = [gate(), gate()], gated = [...writes]
    const real = registry.register.bind(registry)
    const register = vi.spyOn(registry, 'register').mockImplementation(async (input, options) => {
      if (input.sessionId === NEW) { const write = gated.shift(); wake(); await write?.promise }
      return real(input, options)
    })
    writeFileSync(transcript(NEW), '{}\n')
    const at = Date.now() + 60_000, delivery = { 'x-harness-hook-delivery-id': 'fixture-delivery-0004' }
    const first = post('session-start', session(NEW), { ...firedAt(at), ...delivery })
    await until(() => gated.length === 1)
    // A write longer than its client waits: answered pending.
    await vi.advanceTimersByTimeAsync(250)
    expect(await first).toEqual(held)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    await dropReceipts(post)
    expect(await post('session-start', session(NEW), { ...firedAt(at + 1), ...delivery })).toEqual(held)
    writes[0]!.open()
    await until(() => lines.includes(`[hooks] ${N} SessionStart ignored · stale_hook`))
    await until(() => gated.length === 0)
    await turn(); await turn()
    expect(lines).not.toContain(unboundLine('turn-stop'))
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
    writes[1]!.open()
    await until(() => handlers.onTurnStop.mock.calls.length > 0)
    expect(handlers.onTurnStop).toHaveBeenCalledWith({ sessionId: NEW, status: undefined, transcriptPath: undefined, firedAt: 1_000, arrivedAt: expect.any(Number) })
    expect(handlers.onRegistered).toHaveBeenCalledWith(expect.objectContaining({ sessionId: NEW }), expect.objectContaining({ rebound: OLD }))
    expect(handlers.onTurnStop.mock.invocationCallOrder[0]).toBeGreaterThan(handlers.onRegistered.mock.invocationCallOrder[0]!)
    expect(register.mock.calls.filter(([input]) => input.sessionId === NEW)).toHaveLength(2)
  })

  it('settles a SessionStart refused for a full queue, and refuses its waiting hooks then', async () => {
    let record: Promise<void> | undefined, recorded!: () => void
    const resolveHookAgent = vi.fn(async ({ onWait }: { onWait?: () => void }) => {
      if (onWait && record) { onWait(); await record }
      return registry.byPaneEngine('%1', 'claude') ?? null
    })
    const { handlers, post } = await start({ resolveHookAgent })
    // 64 conversations of the agent pending, the queue's capacity.
    for (let i = 0; i < 64; i++) {
      const other = `eeeeeeee-5555-4555-8555-${i.toString(16).padStart(12, '0')}`
      expect(await post('session-start', session(other), firedAt(200 + i))).toEqual(held)
    }
    record = new Promise<void>(resolve => { recorded = resolve })
    expect(await post('session-start', session(NEW), firedAt(500))).toMatchObject({ status: 202 })
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    recorded()
    await until(() => lines.includes(`[hooks] ${N} held · HOOK_ADMISSION_BUSY`))
    await turn(); await turn()
    expect(lines).toContain(unboundLine('turn-stop'))
    expect(lines.filter(line => line.includes('runs unheld'))).toEqual([])
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  it('settles a SessionStart rejected as an invalid registration, and refuses its waiting hooks then', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    // The registry takes no row for it.
    vi.spyOn(registry, 'register').mockResolvedValue(null)
    writeFileSync(transcript(NEW), '{}\n')
    await vi.advanceTimersByTimeAsync(1_000)
    await until(() => lines.includes(`[hooks] ${N} SessionStart ignored · invalid_session_registration`))
    await turn(); await turn()
    expect(lines).toContain(unboundLine('turn-stop'))
    expect(lines.filter(line => line.includes('runs unheld'))).toEqual([])
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  it('keeps the Cursor linked Stop on its own path', async () => {
    let blocked = false
    const { post } = await start({ hookAdmissionBlocked: () => blocked })
    await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<cursor>' } })
    blocked = true
    const delivery = { 'x-harness-hook-delivery-id': 'fixture-delivery-0003' }
    const stop = { engine: 'cursor', sessionId: CURSOR, tmuxPane: '%3', cwd: root, status: 'completed' }
    expect(await post('session-start', { ...stop, hookEvent: 'stop' }, { ...firedAt(700), ...delivery })).toEqual(held)
    // Parked by its registration, which claims it once admitted.
    expect(await post('turn-stop', stop, { ...firedAt(700), ...delivery })).toEqual(held)
    expect(lines.filter(line => line.includes('waits for'))).toEqual([])
  })

  it('names no body text in its lines', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    expect(await post('tool-start', followUp({ toolUseId: 'tool-1', toolName: 'Bash', input: { command: 'cat sentinel-file' } }),
      firedAt(1_000))).toEqual(held)
    expect(await post('turn-stop', followUp({ transcriptPath: join(root, 'sentinel-dir', 'x.jsonl') }), firedAt(1_001))).toEqual(held)
    expect(await post('session-start', { ...session(NEW, 'UserPromptSubmit'), prompt: 'a sentinel prompt' }, firedAt(1_002))).toEqual(held)
    await bind(handlers)
    await until(() => lines.includes(`[hooks] ${N} waiting hooks ran · 2`) && handlers.onPromptHook.mock.calls.length > 0)
    expect(handlers.onToolStart).toHaveBeenCalledOnce()
    expect(lines.join('\n')).not.toContain('sentinel')
  })
})

// A process table that could not be read is "could not look", and a full wait for it is "too many look": each answered
// by its own name, apart from "no agent of ours", so a finished agent's Stop is not taken for a stranger's (#6395).
describe('a hook whose process table stays unread, or whose wait for it is full', () => {
  /** Each hook resolves to the row on its pane until the test answers for the table. */
  function resolver() {
    const state: { answer: 'row' | TableRefusal | null; waits: boolean } = { answer: 'row', waits: false }
    const resolveHookAgent: NonNullable<HookServerHandlers['resolveHookAgent']> = async ({ engine, tmuxPane, onTableWait }) => {
      if (state.answer === 'row') return registry.byPaneEngine(tmuxPane!, engine) ?? null
      if (state.waits) onTableWait?.()
      return state.answer
    }
    return { state, resolveHookAgent }
  }

  it.each([
    { refusal: 'unread', error: 'PROCESS_TABLE_UNREAD' },
    { refusal: 'full', error: 'PROCESS_TABLE_WAIT_FULL' },
  ] as const)('answers a follow-up, a linked Stop and a question 503 $error when its table is refused as $refusal, and 403 for none of ours', async ({ refusal, error }) => {
    const { state, resolveHookAgent } = resolver()
    const { handlers, post } = await start({ resolveHookAgent })
    // A Cursor agent whose Stop registration settled: its linked delivery asks again who sent it.
    const cursor = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<cursor>' } }))!.entry
    await registry.register({ engine: 'cursor', sessionId: CURSOR, tmuxPane: '%3', cwd: root, processIdentity: cursor.processIdentity! })
    const delivery = { 'x-harness-hook-delivery-id': 'fixture-delivery-0004' }
    const stop = { engine: 'cursor', sessionId: CURSOR, tmuxPane: '%3', cwd: root, status: 'completed' }
    expect(await post('session-start', { ...stop, hookEvent: 'stop' }, { ...firedAt(700), ...delivery })).toEqual({ status: 200, body: { ok: true } })
    const question = { engine: 'claude', sessionId: OLD, tmuxPane: '%1', questions: [{ question: 'Which one?', options: ['A', 'B'] }] }
    const refused = { status: 503, body: { error } }
    state.answer = refusal
    expect(await post('turn-stop', { ...followUp(), sessionId: OLD }, firedAt(1_000))).toEqual(refused)
    expect(await post('turn-stop', stop, { ...firedAt(700), ...delivery })).toEqual(refused)
    expect(await post('question', question)).toEqual(refused)
    state.answer = null
    const none = { status: 403, body: { error: 'UNBOUND_HOOK' } }
    expect(await post('turn-stop', { ...followUp(), sessionId: OLD }, firedAt(1_001))).toEqual(none)
    expect(await post('question', question)).toEqual(none)
    expect(handlers.onTurnStop).not.toHaveBeenCalled()
  })

  // A hook over the bound never waits, so it is never answered as waiting.
  it.each([
    { refusal: 'unread', reason: 'process_table_unread', waits: false },
    { refusal: 'unread', reason: 'process_table_unread', waits: true },
    { refusal: 'full', reason: 'process_table_wait_full', waits: false },
  ] as const)('ignores a registration whose table is refused as $refusal as $reason (answered while it waited: $waits)', async ({ refusal, reason, waits }) => {
    const { state, resolveHookAgent } = resolver()
    const { handlers, post } = await start({ resolveHookAgent })
    Object.assign(state, { answer: refusal, waits })
    expect(await post('session-start', session(NEW), firedAt(500))).toEqual({ status: waits ? 202 : 200, body: waits
      ? { pending: false, retry: true, detail: 'Waiting for the process table; admission is not queued yet.' }
      : { ignored: true, reason } })
    await until(() => lines.includes(`[hooks] ${N} SessionStart ignored · ${reason}`))
    expect(handlers.onRegistered).not.toHaveBeenCalled()
  })

  // Before the server closes, which waits for a blocked hook's reply.
  let openTable = () => {}
  afterEach(() => { openTable(); openTable = () => {} })

  /** OLD's tool start blocks in [wait] (the table wait or another) until the test opens it; every other hook resolves to
   *  its pane's row at once. A second agent is bound to its own session on %2. */
  async function blockFirst(wait: 'onTableWait' | 'onWait') {
    const table = gate()
    openTable = table.open
    let block = false, entered = false
    const resolveHookAgent: NonNullable<HookServerHandlers['resolveHookAgent']> = async query => {
      if (block) {
        block = false
        query[wait]?.(); entered = true; wake()
        await table.promise
      }
      return registry.byPaneEngine(query.tmuxPane!, query.engine) ?? null
    }
    const { handlers, post } = await start({ resolveHookAgent })
    await registry.openProcessAgent({ engine: 'claude', tmuxPane: '%2', cwd: root,
      processIdentity: { pid: 5102, startMarker: 'fixture-start', executable: '<claude>' } })
    const other = 'dddddddd-4444-4444-8444-dddddddddddd'
    writeFileSync(transcript(other), '{}\n')
    expect(await post('session-start', session(other, 'SessionStart', '%2'), firedAt(600))).toEqual({ status: 200, body: { ok: true } })
    block = true
    const first = post('tool-start', followUp({ sessionId: OLD, toolUseId: 'tool-1', toolName: 'Bash' }), firedAt(1_000))
    await until(() => entered)
    return { handlers, post, first, open: table.open, other }
  }

  it('holds the later hooks of a session behind its hook in the table wait, in order, and runs another session\'s at once', async () => {
    const { handlers, post, first, open, other } = await blockFirst('onTableWait')
    expect(await post('wait', followUp({ sessionId: OLD }), firedAt(1_001))).toEqual(held)
    expect(await post('turn-stop', followUp({ sessionId: OLD }), firedAt(1_002))).toEqual(held)
    expect(await post('turn-stop', { engine: 'claude', sessionId: other, tmuxPane: '%2', cwd: root }, firedAt(1_003)))
      .toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onTurnStop.mock.calls.map(([stop]) => stop.sessionId)).toEqual([other])
    expect(handlers.onToolStart).not.toHaveBeenCalled()
    open()
    expect(await first).toEqual({ status: 200, body: { ok: true } })
    await until(() => handlers.onTurnStop.mock.calls.length === 2)
    expect(handlers.onTurnStop.mock.calls[1]![0].sessionId).toBe(OLD)
    const [tool, wait, stop] = [handlers.onToolStart, handlers.onPersonWait, handlers.onTurnStop]
      .map((handler, i) => handler.mock.invocationCallOrder[i === 2 ? 1 : 0]!)
    expect(tool).toBeLessThan(wait!)
    expect(wait).toBeLessThan(stop!)
    expect(handlers.onToolStart).toHaveBeenCalledOnce()
    expect(handlers.onPersonWait).toHaveBeenCalledOnce()
  })

  // Decision B is narrow: a hook waiting for anything but the table marks nothing.
  it('runs a session\'s later hooks beside one that waits for anything but the table, as before', async () => {
    const { handlers, post, first, open } = await blockFirst('onWait')
    expect(await post('turn-stop', followUp({ sessionId: OLD }), firedAt(1_002))).toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onTurnStop).toHaveBeenCalledOnce()
    open()
    expect(await first).toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onToolStart).toHaveBeenCalledOnce()
  })
})

// A Stop of a Stop-rule engine that waited is judged against the turn the core showed since it arrived
// (core/turns/turnHooks.ts, #6395), both on the core's own clock: the stamp is when the request reached the daemon.
describe('a Stop stamped with when it reached the daemon', () => {
  // The daemon's wall clock is the test's: each step of a wait moves it on by hand.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
  let openTable = () => {}
  afterEach(() => { openTable(); openTable = () => {} })

  /** A resolver whose first hook once armed waits for the process table until the test opens it; the others read their
   *  pane's row. */
  function tableWait() {
    const table = gate()
    openTable = table.open
    let block = false, entered = false
    const resolveHookAgent: NonNullable<HookServerHandlers['resolveHookAgent']> = async query => {
      if (block) {
        block = false
        query.onTableWait?.(); entered = true; wake()
        await table.promise
      }
      return registry.byPaneEngine(query.tmuxPane!, query.engine) ?? null
    }
    return { resolveHookAgent, arm: () => { block = true }, entered: () => entered, open: table.open }
  }

  it('stamps a turn-stop with when it reached the daemon, and the turn then open, before it waited for the table', async () => {
    const wait = tableWait()
    let shown: string | undefined = 'turn-1'
    const turnShown = vi.fn((_sessionId: string) => shown)
    const { handlers, post } = await start({ resolveHookAgent: wait.resolveHookAgent, turnShown })
    turnShown.mockClear()
    wait.arm()
    const arrived = Date.now()
    const stop = post('turn-stop', followUp({ sessionId: OLD }), firedAt(1_000))
    await until(wait.entered)
    shown = 'turn-2'
    vi.setSystemTime(arrived + 5_000)
    wait.open()
    expect(await stop).toEqual({ status: 200, body: { ok: true } })
    expect(handlers.onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: OLD, status: undefined, transcriptPath: undefined,
      firedAt: 1_000, arrivedAt: arrived, arrivedTurn: 'turn-1' })
    // Asked of the session the hook claims, once.
    expect(turnShown).toHaveBeenCalledExactlyOnceWith(OLD)
  })

  it('stamps a turn-stop held behind its session\'s admission with when it reached the daemon', async () => {
    const { handlers, post } = await start()
    await holdStart(post)
    const arrived = Date.now()
    expect(await post('turn-stop', followUp(), firedAt(1_000))).toEqual(held)
    vi.setSystemTime(arrived + 5_000)
    await bind(handlers)
    await until(() => handlers.onTurnStop.mock.calls.length > 0)
    expect(handlers.onTurnStop).toHaveBeenCalledExactlyOnceWith({ sessionId: NEW, status: undefined, transcriptPath: undefined,
      firedAt: 1_000, arrivedAt: arrived })
  })

  /** A bound Cursor session whose Stops reach the core's real turn hooks, with its turn open and shown at [shownAt]. */
  async function cursorTurn(resolveHookAgent: HookServerHandlers['resolveHookAgent'], shownAt: () => number) {
    const { createTurnHooks } = await import('./core/turns/turnHooks.js')
    const { createSessionNormalizers } = await import('./core/transcripts/normalizers.js')
    const { noOtherStreams } = await import('./testing/otherStreams.js')
    const cursor = (await registry.openProcessAgent({ engine: 'cursor', tmuxPane: '%3', cwd: root,
      processIdentity: { pid: 5103, startMarker: 'fixture-start', executable: '<cursor>' } }))!.entry
    await registry.register({ engine: 'cursor', sessionId: CURSOR, tmuxPane: '%3', cwd: root, processIdentity: cursor.processIdentity! })
    // As the worker's stream: its turn's identity beside whether it is open.
    const parser = { turnOpen: true, identity: 'fixture-turn', get turn() { return { identity: parser.identity, turnOpen: parser.turnOpen } } }
    const close = vi.fn(async () => { parser.turnOpen = false; wake(); return [{ type: 'turn_ended' as const, payload: {} }] })
    const drain = vi.fn(async () => {})
    let hooks!: ReturnType<typeof createTurnHooks>
    const normalizers = createSessionNormalizers(noOtherStreams(), { open: id => hooks.open(id), closed: () => {}, forget: () => {} })
    hooks = createTurnHooks({
      resolve: id => registry.bySession(id), normalizers,
      others: { get: (id: string) => id === CURSOR ? parser : undefined, close, openTurn: async () => [], task: () => {} } as never,
      emit: vi.fn(), drain, announceTurnAborted: vi.fn(), armWaitWatch: vi.fn(), clearWaitWatch: vi.fn(),
      mirror: { noteEngineStopped: vi.fn() }, turnActivity: { withdraw: vi.fn(), snapshot: vi.fn() }, tell: vi.fn(),
      awaitDialog: vi.fn(), startHeartbeat: vi.fn(), turnStarted: id => id === CURSOR ? shownAt() : undefined,
      log: line => { lines.push(line); wake() },
    })
    const { post } = await start({ resolveHookAgent, onTurnStop: stop => hooks.onTurnStop(stop), turnShown: id => hooks.turnShown(id) })
    return { post, parser, close, drain }
  }
  const cursorStop = () => ({ engine: 'cursor', sessionId: CURSOR, tmuxPane: '%3', cwd: root, status: 'completed' })
  const leftOpen = '[turn] cccccccc Stop arrived before its open turn was shown: left open'

  it('leaves open a turn the core showed while a Stop that arrived before it waited for the table', async () => {
    const wait = tableWait()
    let shown = 0
    const { post, parser, close } = await cursorTurn(wait.resolveHookAgent, () => shown)
    wait.arm()
    const arrived = Date.now()
    const stop = post('turn-stop', cursorStop(), firedAt(1_000))
    await until(wait.entered)
    // The next turn starts and is shown while the Stop of the one before waits.
    shown = arrived + 1_000
    vi.setSystemTime(arrived + 2_000)
    wait.open()
    expect(await stop).toEqual({ status: 200, body: { ok: true } })
    // Judged as it is handed on, before its reply.
    expect(lines).toContain(leftOpen)
    expect(close).not.toHaveBeenCalled()
    expect(parser.turnOpen).toBe(true)
  })

  it('closes a turn the core showed before its Stop arrived, after that Stop waited for the table', async () => {
    const wait = tableWait()
    const shown = Date.now()
    const { post, parser, close } = await cursorTurn(wait.resolveHookAgent, () => shown)
    wait.arm()
    vi.setSystemTime(shown + 1_000)
    const stop = post('turn-stop', cursorStop(), firedAt(1_000))
    await until(wait.entered)
    vi.setSystemTime(shown + 2_000)
    wait.open()
    expect(await stop).toEqual({ status: 200, body: { ok: true } })
    await until(() => close.mock.calls.length > 0)
    expect(parser.turnOpen).toBe(false)
    expect(lines).not.toContain(leftOpen)
  })

  // #6395: turn 1's own end is read while its Stop waits for the table, and turn 2, typed then, is not yet
  // streamed. At its rule none is open; its drain reads turn 2, which the Stop of turn 1 must not close.
  it('leaves the turn its drain shows first once the turn open as its Stop arrived ended during the table wait', async () => {
    const wait = tableWait()
    const { post, parser, close, drain } = await cursorTurn(wait.resolveHookAgent, () => 0)
    wait.arm()
    const stop = post('turn-stop', cursorStop(), firedAt(1_000))
    await until(wait.entered)
    parser.turnOpen = false; parser.identity = 'turn-1-ended'
    drain.mockImplementationOnce(async () => { parser.turnOpen = true; parser.identity = 'turn-2' })
    wait.open()
    expect(await stop).toEqual({ status: 200, body: { ok: true } })
    const gaveWay = '[turn] cccccccc Stop is of a turn before the one its read showed: left open'
    await until(() => close.mock.calls.length > 0 || lines.includes(gaveWay))
    expect(close).not.toHaveBeenCalled()
    expect(parser.turnOpen).toBe(true)
    expect(lines).toContain(gaveWay)
  })
})
